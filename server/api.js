'use strict';
/* API: every route checks the session and the role on the server. */
const fs = require('node:fs');
const path = require('node:path');
const { db, audit, setting } = require('./db');
const { verifyPassword, hashPassword, newToken, passwordProblem } = require('./auth');
const { createBackup, listBackups, BACKUP_DIR } = require('./backup');

const ROLES = ['manager', 'receptionist', 'operations', 'deputy'];
/* The deputy manager controls finance but cannot manage staff accounts or settings. */
const FINANCE_ROLES = ['receptionist', 'deputy'];
const FINANCE_VIEW = ['manager', 'receptionist', 'deputy'];
const TZ_DEFAULT = 'Africa/Mogadishu';
/* Fixed worker registration fee. Staff cannot change or discount it. */
const REGISTRATION_FEE = 10;
const FINANCE_LOCKED = 'Finance records cannot be changed or deleted. Only the developer can correct a mistake.';
const FINANCE_SETTING_KEYS = ['currency', 'placement_fee_min', 'placement_fee_max'];
const MANAGER_FINANCE_LOCKED = 'The manager can view finance but cannot add or change finance records or settings.';

class HttpError extends Error {
  constructor(status, message, data){ super(message); this.status = status; this.data = data || null; }
}
const fail = (status, message, data) => { throw new HttpError(status, message, data); };

const nowISO = () => new Date().toISOString();

function businessTimezone(){
  const tz = setting('business_timezone', TZ_DEFAULT);
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return TZ_DEFAULT;
  }
}
/* The business calendar day, not the visitor's browser day and not UTC. */
function todayISO(){
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: businessTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}
function monthStartISO(){
  return todayISO().slice(0, 8) + '01';
}
function daysBetween(fromISO, toISO){
  const a = new Date(fromISO.slice(0, 10) + 'T00:00:00Z');
  const b = new Date(toISO.slice(0, 10) + 'T00:00:00Z');
  if (isNaN(a) || isNaN(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86400000));
}

/* ---------- small value helpers ---------- */
function s(v, max = 300){
  if (v === undefined || v === null) return null;
  const out = String(v).trim();
  return out === '' ? null : out.slice(0, max);
}
function n(v, fallback = null){
  if (v === undefined || v === null || v === '') return fallback;
  const x = Number(v);
  return Number.isFinite(x) ? x : fallback;
}
function money(v){
  const x = n(v, 0);
  return Math.round(x * 100) / 100;
}
function oneOf(v, list, fallback){
  return list.includes(v) ? v : fallback;
}
function phoneNorm(v){
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  return d;
}

/* ---------- paging ---------- */
function paged(ctx, { select, from, where, args, order, size }){
  const page = Math.max(1, parseInt(ctx.query.get('page') || '1', 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(ctx.query.get('pageSize') || String(size || 25), 10) || (size || 25)));
  const wh = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const total = db.prepare('SELECT COUNT(*) AS n FROM ' + from + wh).get(...args).n;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, pages);
  const rows = db.prepare('SELECT ' + select + ' FROM ' + from + wh + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?')
    .all(...args, pageSize, (safePage - 1) * pageSize);
  return { rows, total, page: safePage, pageSize, pages };
}
function listArgs(ctx, fields, extra){
  const q = (ctx.query.get('q') || '').trim();
  const from = ctx.query.get('from') || '';
  const to = ctx.query.get('to') || '';
  const where = [], args = [];
  if (q){
    where.push('(' + fields.map(f => f + ' LIKE ?').join(' OR ') + ')');
    for (const _ of fields) args.push('%' + q + '%');
  }
  if (from){ where.push((extra.dateCol || 'created_at') + ' >= ?'); args.push(from); }
  if (to){ where.push((extra.dateCol || 'created_at') + ' <= ?'); args.push(to + (to.length === 10 ? 'T23:59:59.999Z' : '')); }
  return { where, args };
}

/* ---------- sessions ---------- */
function idleMinutes(){
  const v = Number(setting('session_idle_minutes', '30'));
  return Number.isFinite(v) && v > 0 ? v : 30;
}

function createSession(staffId){
  const sid = newToken();
  const now = new Date();
  const expires = new Date(now.getTime() + idleMinutes() * 60000).toISOString();
  db.prepare('INSERT INTO sessions (sid, staff_id, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(sid, staffId, now.toISOString(), now.toISOString(), expires);
  return sid;
}

function destroySession(sid){
  if (sid) db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
}

function sessionUser(sid){
  if (!sid) return null;
  const row = db.prepare(`
    SELECT st.id, st.username, st.name, st.role, st.active, se.expires_at
    FROM sessions se JOIN staff st ON st.id = se.staff_id
    WHERE se.sid = ?`).get(sid);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now() || !row.active){
    destroySession(sid);
    return null;
  }
  const next = new Date(Date.now() + idleMinutes() * 60000).toISOString();
  db.prepare('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE sid = ?').run(nowISO(), next, sid);
  return { id: row.id, username: row.username, name: row.name, role: row.role };
}

/* ---------- login throttle: account + IP ---------- */
const attempts = new Map();
function blocked(key, limit){
  const rec = attempts.get(key);
  if (!rec) return false;
  if (Date.now() - rec.first > 15 * 60000){ attempts.delete(key); return false; }
  return rec.count >= limit;
}
function noteFailure(key){
  const rec = attempts.get(key);
  if (!rec || Date.now() - rec.first > 15 * 60000) attempts.set(key, { count: 1, first: Date.now() });
  else rec.count++;
}

/* ---------- router ---------- */
const routes = [];
function on(method, path, roles, handler){
  routes.push({ method, parts: path.split('/').filter(Boolean), roles, handler });
}
function match(method, pathname){
  const parts = pathname.split('/').filter(Boolean);
  for (const r of routes){
    if (r.method !== method) continue;
    if (r.parts.length !== parts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < r.parts.length; i++){
      const a = r.parts[i], b = parts[i];
      if (a.startsWith(':')) params[a.slice(1)] = decodeURIComponent(b);
      else if (a !== b){ ok = false; break; }
    }
    if (ok) return { route: r, params };
  }
  return null;
}

/* =========================================================
   Auth and own account
   ========================================================= */
on('POST', '/api/login', null, ctx => {
  const username = (s(ctx.body.username, 80) || '').toLowerCase();
  const password = typeof ctx.body.password === 'string' ? ctx.body.password : '';
  const key = username + '|' + ctx.ip;
  const ipKey = 'ip|' + ctx.ip;
  if (blocked(key, 10)) fail(429, 'Too many tries for this account. Wait 15 minutes and try again.');
  if (blocked(ipKey, 40)) fail(429, 'Too many tries from this connection. Wait 15 minutes and try again.');
  if (!username || !password) fail(400, 'Enter your username and password.');

  const staff = db.prepare('SELECT * FROM staff WHERE username = ?').get(username);
  if (!staff || !staff.active || !verifyPassword(password, staff.password_hash)){
    noteFailure(key);
    noteFailure(ipKey);
    fail(401, 'Wrong username or password.');
  }
  attempts.delete(key);
  db.prepare('UPDATE staff SET last_login = ? WHERE id = ?').run(nowISO(), staff.id);
  const sid = createSession(staff.id);
  audit(staff, 'login', 'staff', staff.id, 'signed in');
  return { user: { id: staff.id, username: staff.username, name: staff.name, role: staff.role }, cookie: sid };
});

on('POST', '/api/logout', ROLES, ctx => {
  destroySession(ctx.sid);
  audit(ctx.user, 'logout', 'staff', ctx.user.id, 'signed out');
  return { ok: true, clearCookie: true };
});

on('GET', '/api/me', ROLES, ctx => ({
  user: ctx.user,
  fees: {
    employee: REGISTRATION_FEE,
    placementMin: money(setting('placement_fee_min', '30')),
    placementMax: money(setting('placement_fee_max', '50')),
    currency: setting('currency', 'USD')
  },
  timezone: businessTimezone(),
  today: todayISO(),
  idleMinutes: idleMinutes()
}));

on('POST', '/api/me/password', ROLES, ctx => {
  const current = typeof ctx.body.current_password === 'string' ? ctx.body.current_password : '';
  const next = typeof ctx.body.new_password === 'string' ? ctx.body.new_password : '';
  const row = db.prepare('SELECT * FROM staff WHERE id = ?').get(ctx.user.id);
  if (!row || !verifyPassword(current, row.password_hash)) fail(400, 'The current password is not correct.');
  if (current === next) fail(400, 'Choose a password that is different from the old one.');
  const problem = passwordProblem(next);
  if (problem) fail(400, problem);
  db.prepare('UPDATE staff SET password_hash = ? WHERE id = ?').run(hashPassword(next), ctx.user.id);
  db.prepare('DELETE FROM sessions WHERE staff_id = ? AND sid != ?').run(ctx.user.id, ctx.sid);
  audit(ctx.user, 'password.change', 'staff', ctx.user.id, 'changed own password');
  return { ok: true };
});

on('GET', '/api/sessions', ['manager'], ctx => {
  const rows = db.prepare(`
    SELECT se.sid, se.created_at, se.last_seen, se.expires_at, st.id AS staff_id, st.name, st.username, st.role
    FROM sessions se JOIN staff st ON st.id = se.staff_id
    WHERE se.expires_at >= ?
    ORDER BY se.last_seen DESC`).all(nowISO()).map(r => ({ ...r, current: r.sid === ctx.sid }));
  return { rows };
});

on('DELETE', '/api/sessions/:sid', ['manager'], ctx => {
  const row = db.prepare('SELECT se.sid, st.username FROM sessions se JOIN staff st ON st.id = se.staff_id WHERE se.sid = ?').get(ctx.params.sid);
  if (!row) fail(404, 'That session is not active.');
  db.prepare('DELETE FROM sessions WHERE sid = ?').run(row.sid);
  audit(ctx.user, 'session.end', 'staff', null, 'ended session for ' + row.username);
  return { ok: true };
});

/* =========================================================
   Overview and follow-ups
   ========================================================= */
function scalar(sql, ...args){
  const row = db.prepare(sql).get(...args);
  return row ? Object.values(row)[0] : 0;
}

const FOLLOWUP_SQL = `
  SELECT q.id, q.name, q.phone, q.status, q.message, q.created_at, q.follow_up_at, q.follow_up_note,
         q.last_follow_up_at
  FROM enquiries q
  WHERE q.status != 'done'`;

function followupData(){
  const today = todayISO();
  const all = db.prepare(FOLLOWUP_SQL).all().map(r => ({ ...r, waiting_days: daysBetween(r.created_at, today) }));
  const overdue = all.filter(r => r.follow_up_at && r.follow_up_at.slice(0, 10) < today);
  const dueToday = all.filter(r => r.follow_up_at && r.follow_up_at.slice(0, 10) === today);
  const waiting = all.filter(r => r.waiting_days >= 2);
  const noDate = all.filter(r => !r.follow_up_at);
  return { today, overdue, dueToday, waiting, noDate,
    counts: { overdue: overdue.length, dueToday: dueToday.length, waiting: waiting.length, noDate: noDate.length } };
}

on('GET', '/api/overview', ROLES, ctx => {
  const role = ctx.user.role;
  const cards = [];
  const today = todayISO();
  const incomeSql = `SELECT COALESCE(SUM(p.amount),0) FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id
    WHERE p.voided = 0 AND (i.id IS NULL OR i.voided = 0)`;
  if (role === 'manager' || role === 'deputy'){
    const income = money(scalar(incomeSql));
    const spent = money(scalar('SELECT COALESCE(SUM(amount),0) FROM expenses WHERE voided = 0'));
    cards.push(
      { label: 'Workers registered', value: scalar('SELECT COUNT(*) FROM employees'), note: 'All job seekers on file' },
      { label: 'Available workers', value: scalar("SELECT COUNT(*) FROM employees WHERE status = 'available'"), note: 'Ready for work' },
      { label: 'Clients', value: scalar("SELECT COUNT(*) FROM employers WHERE status = 'active'"), note: 'Active employers and customers' },
      { label: 'Open job requests', value: scalar("SELECT COUNT(*) FROM job_requests WHERE status IN ('new','matching','interview')"), note: 'Waiting for workers' },
      { label: 'Active placements', value: scalar("SELECT COUNT(*) FROM placements WHERE status = 'active'"), note: 'Workers in a real assignment' },
      { label: 'Active projects', value: scalar("SELECT COUNT(*) FROM projects WHERE status IN ('team_assigned','in_progress','quality_check')"), note: 'Cleaning work running now' },
      { label: 'Website messages', value: scalar("SELECT COUNT(*) FROM enquiries WHERE status = 'new'"), note: 'New messages to answer' },
      { label: 'Low stock items', value: scalar('SELECT COUNT(*) FROM inventory WHERE quantity <= reorder_level'), note: 'Order supplies soon' },
      { label: 'Income', value: money(income), note: 'All payments received', money: true },
      { label: 'Balance', value: money(income - spent), note: 'Income minus expenses', money: true }
    );
  } else if (role === 'receptionist'){
    cards.push(
      { label: 'Applications today', value: scalar('SELECT COUNT(*) FROM employees WHERE substr(created_at,1,10) = ?', today), note: 'New job seekers' },
      { label: 'Documents pending', value: scalar("SELECT COUNT(*) FROM employees WHERE status IN ('documents_pending','verification_in_progress')"), note: 'Need ID or guarantor' },
      { label: 'Website messages', value: scalar("SELECT COUNT(*) FROM enquiries WHERE status = 'new'"), note: 'New messages to answer' },
      { label: 'Job requests', value: scalar("SELECT COUNT(*) FROM job_requests WHERE status = 'new'"), note: 'Employer requests to follow up' },
      { label: 'Unpaid invoices', value: scalar("SELECT COUNT(*) FROM invoices WHERE status IN ('unpaid','partial') AND voided = 0"), note: 'Remind the customer' },
      { label: 'Clients', value: scalar('SELECT COUNT(*) FROM employers'), note: 'Employers and customers' },
      { label: 'Workers on file', value: scalar('SELECT COUNT(*) FROM employees'), note: 'All job seekers' }
    );
  } else {
    cards.push(
      { label: 'Available workers', value: scalar("SELECT COUNT(*) FROM employees WHERE status = 'available'"), note: 'Can be assigned today' },
      { label: 'Jobs to fill', value: scalar("SELECT COUNT(*) FROM job_requests WHERE status IN ('new','matching')"), note: 'Match workers to these' },
      { label: 'Work running', value: scalar("SELECT COUNT(*) FROM projects WHERE status IN ('team_assigned','in_progress')"), note: 'Cleaning projects' },
      { label: 'Awaiting inspection', value: scalar("SELECT COUNT(*) FROM projects WHERE status = 'quality_check'"), note: 'Check before closing' },
      { label: 'Low stock items', value: scalar('SELECT COUNT(*) FROM inventory WHERE quantity <= reorder_level'), note: 'Order supplies soon' }
    );
  }
  const follow = role === 'operations' || role === 'deputy' ? null : followupData().counts;
  return { role, cards, followups: follow };
});

on('GET', '/api/followups', ['manager', 'receptionist'], ctx => {
  const d = followupData();
  const slim = rows => rows.slice(0, 12).map(r => ({
    id: r.id, name: r.name, phone: r.phone, status: r.status, created_at: r.created_at,
    follow_up_at: r.follow_up_at, follow_up_note: r.follow_up_note, waiting_days: r.waiting_days,
    message: String(r.message || '').slice(0, 120)
  }));
  return { today: d.today, counts: d.counts, overdue: slim(d.overdue), dueToday: slim(d.dueToday), waiting: slim(d.waiting), noDate: slim(d.noDate) };
});

/* =========================================================
   Employees (job seekers)
   ========================================================= */
const EMPLOYEE_STATUS = ['new_applicant', 'documents_pending', 'verification_in_progress', 'verified',
  'available', 'matched', 'interview', 'placed', 'working', 'unavailable', 'suspended', 'archived'];

on('GET', '/api/employees', ROLES, ctx => {
  const status = ctx.query.get('status') || '';
  const { where, args } = listArgs(ctx, ['full_name', 'phone', 'category', 'area'], { dateCol: 'created_at' });
  if (status && EMPLOYEE_STATUS.includes(status)){ where.push('status = ?'); args.push(status); }
  const out = paged(ctx, {
    select: '*', from: 'employees', where, args, order: 'created_at DESC', size: 25
  });
  if (ctx.user.role === 'operations'){
    for (const row of out.rows){
      delete row.id_number;
      delete row.date_of_birth;
      delete row.email;
    }
  }
  return { ...out, statuses: EMPLOYEE_STATUS };
});

on('POST', '/api/employees', ['receptionist'], ctx => {
  const b = ctx.body;
  const full_name = s(b.full_name, 120);
  const phone = s(b.phone, 40);
  if (!full_name) fail(400, 'Enter the full name.');
  if (!phone) fail(400, 'Enter a phone number.');
  const status = oneOf(s(b.status, 40), EMPLOYEE_STATUS, 'new_applicant');
  const method = s(b.registration_method, 30);
  if (!['cash', 'mobile_money', 'bank'].includes(method)){
    fail(400, 'Collect the registration fee (' + setting('currency', 'USD') + ' ' + REGISTRATION_FEE + ') and choose the payment method before you register this worker.');
  }
  const number = nextDocNumber('invoice');
  const out = tx(() => {
    const info = db.prepare(`INSERT INTO employees
      (full_name, phone, email, area, date_of_birth, id_type, id_number, category, skills, availability, status, notes, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(full_name, phone, s(b.email, 160), s(b.area, 120), s(b.date_of_birth, 20), s(b.id_type, 60), s(b.id_number, 80),
        s(b.category, 120), s(b.skills, 2000), oneOf(s(b.availability, 40), ['available', 'unavailable', 'notice'], 'available'),
        status, s(b.notes, 2000), ctx.user.id, nowISO());
    const id = Number(info.lastInsertRowid);
    const inv = db.prepare(`INSERT INTO invoices
      (number, doc_type, party_type, party_name, description, amount, status, issued_at, created_by)
      VALUES (?, 'invoice', 'employee', ?, 'Registration fee', ?, 'paid', ?, ?)`)
      .run(number, full_name, REGISTRATION_FEE, nowISO(), ctx.user.id);
    const invoiceId = Number(inv.lastInsertRowid);
    const pay = db.prepare('INSERT INTO payments (invoice_id, amount, method, note, paid_at, received_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(invoiceId, REGISTRATION_FEE, method, 'Registration fee', nowISO(), ctx.user.id);
    audit(ctx.user, 'employee.create', 'employees', id, full_name + ' (' + status + ', registration fee paid)');
    audit(ctx.user, 'invoice.create', 'invoices', invoiceId, number + ' Registration fee ' + REGISTRATION_FEE);
    audit(ctx.user, 'payment.create', 'payments', Number(pay.lastInsertRowid), REGISTRATION_FEE + ' ' + method);
    return { id, invoiceId, paymentId: Number(pay.lastInsertRowid) };
  });
  return { id: out.id, registration: { number, invoice_id: out.invoiceId, payment_id: out.paymentId, fee: REGISTRATION_FEE } };
});

on('PATCH', '/api/employees/:id', ['manager', 'receptionist', 'operations'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
  if (!row) fail(404, 'Worker not found.');
  const b = ctx.body;
  const ops = ctx.user.role === 'operations';
  const updates = {};
  if (ops){
    if (b.availability !== undefined) updates.availability = oneOf(s(b.availability, 40), ['available', 'unavailable', 'notice'], row.availability);
    if (b.status !== undefined) updates.status = oneOf(s(b.status, 40), EMPLOYEE_STATUS, row.status);
    if (b.notes !== undefined) updates.notes = s(b.notes, 2000);
    if (!Object.keys(updates).length) fail(403, 'Operations can only change availability, status and notes.');
  } else {
    for (const k of ['full_name', 'phone', 'email', 'area', 'date_of_birth', 'id_type', 'id_number', 'category', 'skills', 'notes']){
      if (b[k] !== undefined) updates[k] = s(b[k], k === 'skills' || k === 'notes' ? 2000 : 160);
    }
    if (b.status !== undefined) updates.status = oneOf(s(b.status, 40), EMPLOYEE_STATUS, row.status);
    if (b.availability !== undefined) updates.availability = oneOf(s(b.availability, 40), ['available', 'unavailable', 'notice'], row.availability);
    if (updates.full_name === null) fail(400, 'The full name cannot be empty.');
    if (updates.phone === null) fail(400, 'The phone number cannot be empty.');
    if (updates.full_name === undefined) delete updates.full_name;
    if (updates.phone === undefined) delete updates.phone;
  }
  const keys = Object.keys(updates);
  if (!keys.length) fail(400, 'Nothing to change.');
  db.prepare('UPDATE employees SET ' + keys.map(k => k + ' = ?').join(', ') + ', updated_at = ? WHERE id = ?')
    .run(...keys.map(k => updates[k] ?? null), nowISO(), id);
  audit(ctx.user, 'employee.update', 'employees', id, keys.join(', '));
  return { ok: true };
});

on('GET', '/api/employees/:id', ['manager', 'receptionist'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
  if (!row) fail(404, 'Worker not found.');
  const guarantor = db.prepare('SELECT * FROM guarantors WHERE employee_id = ?').get(id) || null;
  const placements = db.prepare(`
    SELECT pl.*, e.name AS employer_name, j.title AS job_title
    FROM placements pl LEFT JOIN employers e ON e.id = pl.employer_id
    LEFT JOIN job_requests j ON j.id = pl.job_id
    WHERE pl.employee_id = ? ORDER BY pl.created_at DESC`).all(id);
  return { employee: row, guarantor, placements };
});

on('POST', '/api/employees/:id/guarantor', ['manager', 'receptionist'], ctx => {
  const id = Number(ctx.params.id);
  if (!db.prepare('SELECT id FROM employees WHERE id = ?').get(id)) fail(404, 'Worker not found.');
  const b = ctx.body;
  const full_name = s(b.full_name, 120);
  const phone = s(b.phone, 40);
  if (!full_name || !phone) fail(400, 'Enter the guarantor name and phone.');
  const existing = db.prepare('SELECT id FROM guarantors WHERE employee_id = ?').get(id);
  const values = [full_name, phone, s(b.area, 120), s(b.relationship, 80),
    oneOf(s(b.id_status, 40), ['not_checked', 'pending', 'verified', 'rejected'], 'not_checked'),
    b.consent ? 1 : 0, s(b.agreement_date, 20), s(b.notes, 2000)];
  if (existing){
    db.prepare('UPDATE guarantors SET full_name = ?, phone = ?, area = ?, relationship = ?, id_status = ?, consent = ?, agreement_date = ?, notes = ? WHERE employee_id = ?')
      .run(...values, id);
  } else {
    db.prepare('INSERT INTO guarantors (full_name, phone, area, relationship, id_status, consent, agreement_date, notes, created_at, employee_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(...values, nowISO(), id);
  }
  audit(ctx.user, 'guarantor.save', 'employees', id, full_name);
  return { ok: true };
});

/* =========================================================
   Employers (clients) and duplicate check
   ========================================================= */
on('GET', '/api/employers', ROLES, ctx => {
  const status = ctx.query.get('status') || '';
  const { where, args } = listArgs(ctx, ['name', 'contact_name', 'phone', 'address', 'business_type'], { dateCol: 'created_at' });
  if (['active', 'paused', 'closed'].includes(status)){ where.push('status = ?'); args.push(status); }
  return paged(ctx, { select: '*', from: 'employers', where, args, order: 'created_at DESC', size: 25 });
});

on('GET', '/api/employers/check', FINANCE_VIEW, ctx => {
  const norm = phoneNorm(ctx.query.get('phone') || '');
  if (!norm) fail(400, 'Enter a phone number to check.');
  const tail = norm.slice(-9);
  const row = db.prepare(`SELECT id, name, phone, address, status FROM employers
    WHERE phone_norm = ? OR (length(phone_norm) >= 9 AND substr(phone_norm, -9) = ?)
    ORDER BY created_at DESC LIMIT 1`).get(norm, tail);
  return { match: row || null };
});

on('GET', '/api/employers/:id', FINANCE_VIEW, ctx => {
  const row = db.prepare('SELECT * FROM employers WHERE id = ?').get(Number(ctx.params.id));
  if (!row) fail(404, 'Client not found.');
  const jobs = db.prepare('SELECT id, title, status, created_at FROM job_requests WHERE employer_id = ? ORDER BY created_at DESC').all(row.id);
  const placements = db.prepare(`
    SELECT pl.*, w.full_name AS worker_name FROM placements pl
    JOIN employees w ON w.id = pl.employee_id WHERE pl.employer_id = ? ORDER BY pl.created_at DESC`).all(row.id);
  return { employer: row, jobs, placements };
});

on('POST', '/api/employers', ['manager', 'receptionist'], ctx => {
  const b = ctx.body;
  const name = s(b.name, 120);
  const phone = s(b.phone, 40);
  if (!name) fail(400, 'Enter the client name.');
  if (!phone) fail(400, 'Enter a phone number.');
  if (!b.force_duplicate){
    const norm = phoneNorm(phone);
    const tail = norm.slice(-9);
    const dup = db.prepare(`SELECT id, name, phone FROM employers
      WHERE phone_norm = ? OR (length(phone_norm) >= 9 AND substr(phone_norm, -9) = ?) LIMIT 1`).get(norm, tail);
    if (dup) fail(409, 'This phone number already belongs to ' + dup.name + '. Open that client instead.', { existing: dup });
  }
  const info = db.prepare(`INSERT INTO employers
    (name, contact_name, phone, phone_norm, email, address, business_type, workers_needed, categories, salary, schedule, contract_months, status, notes, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(name, s(b.contact_name, 120), phone, phoneNorm(phone), s(b.email, 160), s(b.address, 200), s(b.business_type, 120),
      n(b.workers_needed, 0), s(b.categories, 300), s(b.salary, 120), s(b.schedule, 120), n(b.contract_months, null),
      oneOf(s(b.status, 30), ['active', 'paused', 'closed'], 'active'), s(b.notes, 2000), ctx.user.id, nowISO());
  const id = Number(info.lastInsertRowid);
  audit(ctx.user, 'employer.create', 'employers', id, name);
  return { id };
});

on('PATCH', '/api/employers/:id', ['manager'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM employers WHERE id = ?').get(id);
  if (!row) fail(404, 'Client not found.');
  const b = ctx.body;
  const fields = {};
  for (const k of ['name', 'contact_name', 'phone', 'email', 'address', 'business_type', 'categories', 'salary', 'schedule', 'notes']){
    if (b[k] !== undefined) fields[k] = s(b[k], 200);
  }
  if (b.workers_needed !== undefined) fields.workers_needed = n(b.workers_needed, 0);
  if (b.contract_months !== undefined) fields.contract_months = n(b.contract_months, null);
  if (b.status !== undefined) fields.status = oneOf(s(b.status, 30), ['active', 'paused', 'closed'], row.status);
  if (fields.name === null || fields.phone === null) fail(400, 'Name and phone cannot be empty.');
  if (fields.phone !== undefined){
    fields.phone_norm = phoneNorm(fields.phone);
    const tail = fields.phone_norm.slice(-9);
    const dup = db.prepare(`SELECT id, name, phone FROM employers
      WHERE id <> ? AND (phone_norm = ? OR (length(phone_norm) >= 9 AND substr(phone_norm, -9) = ?)) LIMIT 1`).get(id, fields.phone_norm, tail);
    if (dup) fail(409, 'This phone number already belongs to ' + dup.name + '.', { existing: dup });
  }
  const keys = Object.keys(fields);
  if (!keys.length) fail(400, 'Nothing to change.');
  db.prepare('UPDATE employers SET ' + keys.map(k => k + ' = ?').join(', ') + ', updated_at = ? WHERE id = ?')
    .run(...keys.map(k => fields[k] ?? null), nowISO(), id);
  audit(ctx.user, 'employer.update', 'employers', id, keys.join(', '));
  return { ok: true };
});

/* =========================================================
   Job requests
   ========================================================= */
const JOB_STATUS = ['new', 'matching', 'interview', 'placed', 'cancelled'];

on('GET', '/api/jobs', ROLES, ctx => {
  const status = ctx.query.get('status') || '';
  const { where, args } = listArgs(ctx, ['j.title', 'j.category', 'e.name', 'j.assigned'], { dateCol: 'j.created_at' });
  if (JOB_STATUS.includes(status)){ where.push('j.status = ?'); args.push(status); }
  const out = paged(ctx, {
    select: `j.*, e.name AS employer_name,
      (SELECT COUNT(*) FROM placements pl WHERE pl.job_id = j.id AND pl.status = 'active') AS active_placements`,
    from: 'job_requests j LEFT JOIN employers e ON e.id = j.employer_id',
    where, args, order: 'j.created_at DESC', size: 25
  });
  return { ...out, statuses: JOB_STATUS };
});

on('GET', '/api/jobs/:id', ROLES, ctx => {
  const row = db.prepare(`
    SELECT j.*, e.name AS employer_name
    FROM job_requests j LEFT JOIN employers e ON e.id = j.employer_id
    WHERE j.id = ?`).get(Number(ctx.params.id));
  if (!row) fail(404, 'Job request not found.');
  const placements = db.prepare(`
    SELECT pl.*, w.full_name AS worker_name, w.phone AS worker_phone
    FROM placements pl JOIN employees w ON w.id = pl.employee_id
    WHERE pl.job_id = ? ORDER BY pl.created_at DESC`).all(row.id);
  return { job: row, placements };
});

on('POST', '/api/jobs', ['manager', 'receptionist', 'operations'], ctx => {
  const b = ctx.body;
  const title = s(b.title, 160);
  if (!title) fail(400, 'Describe the job (for example: 2 cleaners).');
  const employerId = n(b.employer_id, null);
  if (employerId && !db.prepare('SELECT id FROM employers WHERE id = ?').get(employerId)) fail(400, 'That client does not exist.');
  /* Only the manager sets the starting state. Job fees are developer-only. */
  const isManager = ctx.user.role === 'manager';
  if (isManager && b.fee !== undefined) fail(403, MANAGER_FINANCE_LOCKED);
  const status = isManager ? oneOf(s(b.status, 30), JOB_STATUS, 'new') : 'new';
  const fee = 0;
  const assigned = isManager ? s(b.assigned, 300) : null;
  const info = db.prepare(`INSERT INTO job_requests
    (employer_id, title, category, workers_needed, start_date, fee, status, assigned, notes, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(employerId, title, s(b.category, 120), n(b.workers_needed, 1), s(b.start_date, 20), fee,
      status, assigned, s(b.notes, 2000), ctx.user.id, nowISO());
  const id = Number(info.lastInsertRowid);
  audit(ctx.user, 'job.create', 'job_requests', id, title);
  return { id };
});

on('PATCH', '/api/jobs/:id', ['manager'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM job_requests WHERE id = ?').get(id);
  if (!row) fail(404, 'Job request not found.');
  const b = ctx.body;
  if (b.fee !== undefined) fail(403, MANAGER_FINANCE_LOCKED);
  const fields = {};
  if (b.status !== undefined) fields.status = oneOf(s(b.status, 30), JOB_STATUS, row.status);
  if (b.assigned !== undefined) fields.assigned = s(b.assigned, 300);
  if (b.notes !== undefined) fields.notes = s(b.notes, 2000);
  if (b.category !== undefined) fields.category = s(b.category, 120);
  if (b.title !== undefined){
    const title = s(b.title, 160);
    if (!title) fail(400, 'Describe the job (for example: 2 cleaners).');
    fields.title = title;
  }
  if (b.employer_id !== undefined){
    const employerId = n(b.employer_id, null);
    if (employerId && !db.prepare('SELECT id FROM employers WHERE id = ?').get(employerId)) fail(400, 'That client does not exist.');
    fields.employer_id = employerId;
  }
  if (b.workers_needed !== undefined) fields.workers_needed = Math.max(1, n(b.workers_needed, row.workers_needed));
  if (b.start_date !== undefined) fields.start_date = s(b.start_date, 20);
  const keys = Object.keys(fields);
  if (!keys.length) fail(400, 'Nothing to change.');
  db.prepare('UPDATE job_requests SET ' + keys.map(k => k + ' = ?').join(', ') + ', updated_at = ? WHERE id = ?')
    .run(...keys.map(k => fields[k] ?? null), nowISO(), id);
  audit(ctx.user, 'job.update', 'job_requests', id, keys.join(', '));
  return { ok: true };
});

/* =========================================================
   Cleaning projects
   ========================================================= */
const PROJECT_STATUS = ['new_enquiry', 'inspection', 'quotation', 'awaiting_approval', 'approved',
  'team_assigned', 'in_progress', 'quality_check', 'completed', 'payment_pending', 'closed', 'cancelled'];

on('GET', '/api/projects', ['manager', 'operations', 'deputy'], ctx => {
  const status = ctx.query.get('status') || '';
  const { where, args } = listArgs(ctx, ['p.project_name', 'p.service_type', 'p.location', 'e.name'], { dateCol: 'p.created_at' });
  if (PROJECT_STATUS.includes(status)){ where.push('p.status = ?'); args.push(status); }
  const out = paged(ctx, {
    select: `p.*, e.name AS employer_name, st.name AS coordinator_name,
      (SELECT COUNT(*) FROM project_materials pm WHERE pm.project_id = p.id) AS material_lines,
      (SELECT COALESCE(SUM(pm.quantity),0) FROM project_materials pm WHERE pm.project_id = p.id) AS material_total`,
    from: 'projects p LEFT JOIN employers e ON e.id = p.employer_id LEFT JOIN staff st ON st.id = p.coordinator_id',
    where, args, order: 'p.created_at DESC', size: 25
  });
  const counts = {};
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM projects GROUP BY status').all()) counts[r.status] = r.n;
  return { ...out, statuses: PROJECT_STATUS, counts };
});

on('GET', '/api/projects/:id', ['manager', 'operations', 'deputy'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare(`SELECT p.*, e.name AS employer_name, e.phone AS employer_phone, e.address AS employer_address, st.name AS coordinator_name
    FROM projects p LEFT JOIN employers e ON e.id = p.employer_id LEFT JOIN staff st ON st.id = p.coordinator_id
    WHERE p.id = ?`).get(id);
  if (!row) fail(404, 'Project not found.');
  const materials = db.prepare(`SELECT pm.*, i.name AS item_name, i.unit
    FROM project_materials pm JOIN inventory i ON i.id = pm.inventory_id
    WHERE pm.project_id = ? ORDER BY pm.created_at DESC`).all(id);
  const points = db.prepare(`SELECT a.*, st.name AS staff_name FROM audit a LEFT JOIN staff st ON st.id = a.staff_id
    WHERE a.entity = 'projects' AND a.entity_id = ? ORDER BY a.at DESC LIMIT 30`).all(id);
  return { project: row, materials, history: points };
});

on('POST', '/api/projects', ['manager', 'operations'], ctx => {
  const b = ctx.body;
  const service_type = s(b.service_type, 160);
  if (!service_type) fail(400, 'Choose the cleaning service.');
  const employerId = n(b.employer_id, null);
  if (employerId && !db.prepare('SELECT id FROM employers WHERE id = ?').get(employerId)) fail(400, 'That client does not exist.');
  const coordinatorId = n(b.coordinator_id, null);
  if (coordinatorId && !db.prepare("SELECT id FROM staff WHERE id = ? AND role IN ('manager','operations')").get(coordinatorId)) fail(400, 'That coordinator does not exist.');
  const info = db.prepare(`INSERT INTO projects
    (employer_id, project_name, service_type, description, services, location, building_type, price, team, coordinator_id,
     start_date, due_date, status, progress, notes, documents, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(employerId, s(b.project_name, 160), service_type, s(b.description, 2000), s(b.services, 500),
      s(b.location, 200), s(b.building_type, 120), money(b.price), s(b.team, 300), coordinatorId,
      s(b.start_date, 20), s(b.due_date, 20), oneOf(s(b.status, 40), PROJECT_STATUS, 'new_enquiry'),
      Math.max(0, Math.min(100, Math.round(n(b.progress, 0)))), s(b.notes, 2000), s(b.documents, 500),
      ctx.user.id, nowISO());
  const id = Number(info.lastInsertRowid);
  audit(ctx.user, 'project.create', 'projects', id, (s(b.project_name, 160) || service_type));
  return { id };
});

on('PATCH', '/api/projects/:id', ['manager', 'operations'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  if (!row) fail(404, 'Project not found.');
  const b = ctx.body;
  const fields = {};
  for (const k of ['project_name', 'description', 'services', 'location', 'building_type', 'team', 'start_date', 'due_date', 'notes', 'documents']){
    if (b[k] !== undefined) fields[k] = s(b[k], k === 'description' || k === 'notes' ? 2000 : 500);
  }
  if (b.service_type !== undefined){
    const st = s(b.service_type, 160);
    if (!st) fail(400, 'Choose the cleaning service.');
    fields.service_type = st;
  }
  if (b.status !== undefined) fields.status = oneOf(s(b.status, 40), PROJECT_STATUS, row.status);
  if (b.progress !== undefined) fields.progress = Math.max(0, Math.min(100, Math.round(n(b.progress, row.progress))));
  if (b.coordinator_id !== undefined){
    const cid = n(b.coordinator_id, null);
    if (cid && !db.prepare("SELECT id FROM staff WHERE id = ? AND role IN ('manager','operations') AND active = 1").get(cid)) fail(400, 'That coordinator does not exist.');
    fields.coordinator_id = cid;
  }
  if (b.price !== undefined){
    if (ctx.user.role !== 'manager') fail(403, 'Only the manager can change the price.');
    fields.price = money(b.price);
  }
  if (fields.status === 'completed' && !row.verified_at) fields.verified_at = nowISO();
  if (fields.status === 'closed' && !row.closed_at) fields.closed_at = nowISO();
  const keys = Object.keys(fields);
  if (!keys.length) fail(400, 'Nothing to change.');
  db.prepare('UPDATE projects SET ' + keys.map(k => k + ' = ?').join(', ') + ', updated_at = ? WHERE id = ?')
    .run(...keys.map(k => fields[k] ?? null), nowISO(), id);
  audit(ctx.user, 'project.update', 'projects', id, keys.join(', '));
  return { ok: true };
});

on('POST', '/api/projects/:id/materials', ['manager', 'operations'], ctx => {
  const id = Number(ctx.params.id);
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  if (!project) fail(404, 'Project not found.');
  const itemId = Number(ctx.body.inventory_id);
  const qty = Math.abs(n(ctx.body.quantity, 0));
  if (!itemId || !qty) fail(400, 'Choose an item and enter a quantity.');
  const note = s(ctx.body.note, 300);
  db.exec('BEGIN IMMEDIATE');
  try {
    const item = db.prepare('SELECT * FROM inventory WHERE id = ?').get(itemId);
    if (!item) fail(400, 'That stock item does not exist.');
    if (item.quantity < qty) fail(400, 'Only ' + item.quantity + ' ' + item.unit + ' of ' + item.name + ' is in stock.');
    db.prepare('UPDATE inventory SET quantity = quantity - ?, updated_at = ? WHERE id = ?').run(qty, nowISO(), itemId);
    db.prepare('INSERT INTO stock_movements (item_id, kind, quantity, note, project_id, staff_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(itemId, 'project_use', -qty, note || 'Used on project', id, ctx.user.id, nowISO());
    db.prepare('INSERT INTO project_materials (project_id, inventory_id, quantity, note, staff_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, itemId, qty, note, ctx.user.id, nowISO());
    db.exec('COMMIT');
  } catch (err){
    try { db.exec('ROLLBACK'); } catch { /* nothing */ }
    throw err;
  }
  audit(ctx.user, 'project.material', 'projects', id, qty + ' x item #' + itemId);
  return { ok: true };
});

on('GET', '/api/coordinators', ['manager', 'operations'], ctx => ({
  rows: db.prepare("SELECT id, name, role FROM staff WHERE role IN ('manager','operations') AND active = 1 ORDER BY role, name").all()
}));

/* =========================================================
   Placements (worker to real job assignment)
   ========================================================= */
const PLACEMENT_STATUS = ['active', 'ended', 'cancelled'];

on('GET', '/api/placements', ROLES, ctx => {
  const status = ctx.query.get('status') || '';
  const { where, args } = listArgs(ctx, ['w.full_name', 'w.phone', 'e.name', 'j.title'], { dateCol: 'pl.created_at' });
  if (PLACEMENT_STATUS.includes(status)){ where.push('pl.status = ?'); args.push(status); }
  const out = paged(ctx, {
    select: `pl.*, w.full_name AS worker_name, w.phone AS worker_phone,
      e.name AS employer_name, j.title AS job_title, i.number AS invoice_number, i.status AS invoice_status`,
    from: `placements pl JOIN employees w ON w.id = pl.employee_id
      LEFT JOIN employers e ON e.id = pl.employer_id
      LEFT JOIN job_requests j ON j.id = pl.job_id
      LEFT JOIN invoices i ON i.id = pl.fee_invoice_id`,
    where, args, order: 'pl.created_at DESC', size: 25
  });
  const counts = { active: 0, ended: 0, cancelled: 0 };
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM placements GROUP BY status').all()) counts[r.status] = r.n;
  if (ctx.user.role !== 'manager' && ctx.user.role !== 'deputy'){
    for (const row of out.rows) delete row.fee;
    return { ...out, statuses: PLACEMENT_STATUS, counts };
  }
  return { ...out, statuses: PLACEMENT_STATUS, counts,
    unpaidFees: money(scalar("SELECT COALESCE(SUM(i.amount),0) FROM invoices i WHERE i.voided = 0 AND i.status IN ('unpaid','partial') AND i.id IN (SELECT fee_invoice_id FROM placements WHERE fee_invoice_id IS NOT NULL)")),
    invoicedFees: money(scalar("SELECT COALESCE(SUM(amount),0) FROM invoices WHERE voided = 0 AND id IN (SELECT fee_invoice_id FROM placements WHERE fee_invoice_id IS NOT NULL)")) };
});

on('POST', '/api/placements', ['manager', 'operations'], ctx => {
  const b = ctx.body;
  if (b.fee !== undefined) fail(403, 'Only the developer can set the placement fee.');
  const employeeId = n(b.employee_id, null);
  if (!employeeId || !db.prepare('SELECT id FROM employees WHERE id = ?').get(employeeId)) fail(400, 'Choose a registered worker.');
  let jobId = n(b.job_id, null);
  let employerId = n(b.employer_id, null);
  let job = null;
  if (jobId){
    job = db.prepare('SELECT * FROM job_requests WHERE id = ?').get(jobId);
    if (!job) fail(400, 'That job does not exist.');
    employerId = job.employer_id;
  }
  if (employerId && !db.prepare('SELECT id FROM employers WHERE id = ?').get(employerId)) fail(400, 'That client does not exist.');
  if (!employerId && !jobId) fail(400, 'Choose a client or a job.');
  const dup = jobId
    ? db.prepare("SELECT id FROM placements WHERE employee_id = ? AND job_id = ? AND status = 'active'").get(employeeId, jobId)
    : db.prepare("SELECT id FROM placements WHERE employee_id = ? AND employer_id = ? AND status = 'active'").get(employeeId, employerId);
  if (dup) fail(409, 'This worker is already on an active placement for that job or client.');
  const placementFee = Math.max(0, money(setting('placement_fee_min', '30')));
  const info = db.prepare(`INSERT INTO placements
    (employee_id, employer_id, job_id, start_date, end_date, status, terms, fee, notes, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(employeeId, employerId, jobId, s(b.start_date, 20) || todayISO(), s(b.end_date, 20),
      oneOf(s(b.status, 20), PLACEMENT_STATUS, 'active'), s(b.terms, 2000), placementFee, s(b.notes, 2000),
      ctx.user.id, nowISO());
  const id = Number(info.lastInsertRowid);
  db.prepare("UPDATE employees SET status = 'placed', updated_at = ? WHERE id = ?").run(nowISO(), employeeId);
  audit(ctx.user, 'placement.create', 'placements', id, 'worker #' + employeeId + ' → client #' + (employerId || '-'));
  return { id };
});

on('PATCH', '/api/placements/:id', ['manager', 'operations'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM placements WHERE id = ?').get(id);
  if (!row) fail(404, 'Placement not found.');
  const b = ctx.body;
  if (b.fee !== undefined) fail(403, 'Only the developer can change the placement fee.');
  const fields = {};
  if (b.status !== undefined){
    fields.status = oneOf(s(b.status, 20), PLACEMENT_STATUS, row.status);
    if (fields.status !== 'active' && !row.end_date) fields.end_date = s(b.end_date, 20) || todayISO();
  }
  if (b.end_date !== undefined) fields.end_date = s(b.end_date, 20);
  if (b.start_date !== undefined) fields.start_date = s(b.start_date, 20);
  if (b.terms !== undefined) fields.terms = s(b.terms, 2000);
  if (b.notes !== undefined) fields.notes = s(b.notes, 2000);
  const keys = Object.keys(fields);
  if (!keys.length) fail(400, 'Nothing to change.');
  db.prepare('UPDATE placements SET ' + keys.map(k => k + ' = ?').join(', ') + ', updated_at = ? WHERE id = ?')
    .run(...keys.map(k => fields[k] ?? null), nowISO(), id);
  audit(ctx.user, 'placement.update', 'placements', id, keys.join(', '));
  return { ok: true };
});

on('POST', '/api/placements/:id/invoice', FINANCE_ROLES, ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare(`SELECT pl.*, e.name AS employer_name FROM placements pl
    LEFT JOIN employers e ON e.id = pl.employer_id WHERE pl.id = ?`).get(id);
  if (!row) fail(404, 'Placement not found.');
  if (row.fee_invoice_id) fail(409, 'This placement already has an invoice. Do not charge it twice.');
  if (!row.employer_id || !row.employer_name) fail(400, 'Link this placement to a client before you invoice the fee.');
  const fee = money(row.fee);
  if (fee <= 0) fail(400, 'Set the placement fee first.');
  const number = nextDocNumber('invoice');
  return tx(() => {
    const info = db.prepare(`INSERT INTO invoices (number, doc_type, party_type, party_name, employer_id, description, amount, status, issued_at, due_date, created_by)
      VALUES (?, 'invoice', 'employer', ?, ?, ?, ?, 'unpaid', ?, ?, ?)`)
      .run(number, row.employer_name, row.employer_id, 'Placement fee — placement #' + row.id, fee, nowISO(), null, ctx.user.id);
    const invId = Number(info.lastInsertRowid);
    db.prepare('UPDATE placements SET fee_invoice_id = ?, updated_at = ? WHERE id = ?').run(invId, nowISO(), id);
    audit(ctx.user, 'placement.invoice', 'placements', id, number + ' ' + fee);
    return { ok: true, invoice_id: invId, number };
  });
});

/* =========================================================
   Finance: invoices, payments, expenses, corrections
   ========================================================= */
/* One database transaction for a group of finance writes. */
function tx(fn){
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err){
    try { db.exec('ROLLBACK'); } catch { /* nothing */ }
    throw err;
  }
}

function nextDocNumber(docType){
  const year = todayISO().slice(0, 4);
  const prefix = (docType === 'quotation' ? 'QUO-' : 'INV-') + year + '-';
  const row = db.prepare("SELECT number FROM invoices WHERE number LIKE ? ORDER BY number DESC LIMIT 1").get(prefix + '%');
  const last = row ? Number(row.number.slice(prefix.length)) : 0;
  return prefix + String(last + 1).padStart(4, '0');
}

function invoicePaid(id){
  return money(db.prepare('SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE invoice_id = ? AND voided = 0').get(id).total);
}
function recalcInvoice(id){
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
  if (!inv) return;
  let status = inv.status;
  if (inv.voided) status = 'voided';
  else {
    const paid = invoicePaid(id);
    status = paid >= inv.amount - 0.005 ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
  }
  if (status !== inv.status) db.prepare('UPDATE invoices SET status = ? WHERE id = ?').run(status, id);
}

on('GET', '/api/invoices', FINANCE_VIEW, ctx => {
  const status = ctx.query.get('status') || '';
  const docType = ctx.query.get('doc_type') || '';
  const { where, args } = listArgs(ctx, ['i.number', 'i.party_name', 'i.description'], { dateCol: 'i.issued_at' });
  if (['unpaid', 'partial', 'paid', 'voided'].includes(status)){ where.push('i.status = ?'); args.push(status); }
  if (['invoice', 'quotation'].includes(docType)){ where.push('i.doc_type = ?'); args.push(docType); }
  const out = paged(ctx, {
    select: 'i.*, (SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.invoice_id = i.id AND p.voided = 0) AS paid',
    from: 'invoices i', where, args, order: 'i.issued_at DESC', size: 20
  });
  return out;
});

on('GET', '/api/invoices/:id', FINANCE_VIEW, ctx => {
  const row = db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(ctx.params.id));
  if (!row) fail(404, 'Invoice not found.');
  const payments = db.prepare('SELECT * FROM payments WHERE invoice_id = ? AND voided = 0 ORDER BY paid_at').all(row.id);
  return { invoice: { ...row, paid: invoicePaid(row.id), balance: money(row.amount - invoicePaid(row.id)) }, payments };
});

on('POST', '/api/invoices', FINANCE_ROLES, ctx => {
  const b = ctx.body;
  const party_name = s(b.party_name, 160);
  const amount = money(b.amount);
  if (!party_name) fail(400, 'Enter the name on the invoice.');
  if (amount <= 0) fail(400, 'Enter an amount above zero.');
  const docType = oneOf(s(b.doc_type, 20), ['invoice', 'quotation'], 'invoice');
  const number = nextDocNumber(docType);
  const info = db.prepare(`INSERT INTO invoices
    (number, doc_type, party_type, party_name, employer_id, description, amount, status, issued_at, due_date, valid_until, terms, notes, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(number, docType, oneOf(s(b.party_type, 20), ['employee', 'employer'], 'employer'), party_name,
      n(b.employer_id, null), s(b.description, 300), amount, 'unpaid', nowISO(),
      s(b.due_date, 20), s(b.valid_until, 20), s(b.terms, 500), s(b.notes, 500), ctx.user.id);
  const id = Number(info.lastInsertRowid);
  audit(ctx.user, 'invoice.create', 'invoices', id, number + ' ' + party_name + ' ' + amount);
  return { id, number };
});

/* Finance records are append-only. Corrections are for the developer only. */
on('PATCH', '/api/invoices/:id', ROLES, () => {
  fail(403, FINANCE_LOCKED);
});

on('POST', '/api/invoices/:id/void', ROLES, () => {
  fail(403, FINANCE_LOCKED);
});

on('POST', '/api/payments', FINANCE_ROLES, ctx => {
  const b = ctx.body;
  const amount = money(b.amount);
  if (amount <= 0) fail(400, 'Enter an amount above zero.');
  const invoiceId = n(b.invoice_id, null);
  if (invoiceId){
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    if (!inv) fail(400, 'That invoice does not exist.');
    if (inv.voided) fail(400, 'That invoice is cancelled. You cannot add a payment to it.');
  }
  const method = oneOf(s(b.method, 30), ['cash', 'mobile_money', 'bank'], 'cash');
  const id = tx(() => {
    const info = db.prepare('INSERT INTO payments (invoice_id, amount, method, note, paid_at, received_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(invoiceId, amount, method, s(b.note, 300), nowISO(), ctx.user.id);
    const pid = Number(info.lastInsertRowid);
    if (invoiceId) recalcInvoice(invoiceId);
    audit(ctx.user, 'payment.create', 'payments', pid, amount + ' ' + method);
    return pid;
  });
  return { id };
});

on('GET', '/api/payments', FINANCE_VIEW, ctx => {
  const status = ctx.query.get('status') || '';
  const { where, args } = listArgs(ctx, ['i.number', 'i.party_name', 'p.note', 'p.method'], { dateCol: 'p.paid_at' });
  if (status === 'voided') where.push('p.voided = 1');
  else if (status === 'active') where.push('p.voided = 0');
  return paged(ctx, {
    select: 'p.*, i.number AS invoice_number, i.party_name, i.status AS invoice_status, st.name AS received_by_name',
    from: 'payments p LEFT JOIN invoices i ON i.id = p.invoice_id LEFT JOIN staff st ON st.id = p.received_by',
    where, args, order: 'p.paid_at DESC', size: 20
  });
});

on('PATCH', '/api/payments/:id', ROLES, () => {
  fail(403, FINANCE_LOCKED);
});

on('POST', '/api/payments/:id/void', ROLES, () => {
  fail(403, FINANCE_LOCKED);
});

on('GET', '/api/expenses', FINANCE_VIEW, ctx => {
  const status = ctx.query.get('status') || '';
  const { where, args } = listArgs(ctx, ['category', 'description'], { dateCol: 'spent_at' });
  if (status === 'voided') where.push('voided = 1');
  else if (status === 'active') where.push('voided = 0');
  return paged(ctx, { select: '*', from: 'expenses', where, args, order: 'spent_at DESC', size: 20 });
});

on('POST', '/api/expenses', FINANCE_ROLES, ctx => {
  const b = ctx.body;
  const category = s(b.category, 80);
  const amount = money(b.amount);
  if (!category) fail(400, 'Enter the expense category.');
  if (amount <= 0) fail(400, 'Enter an amount above zero.');
  const info = db.prepare('INSERT INTO expenses (category, description, amount, spent_at, recorded_by) VALUES (?, ?, ?, ?, ?)')
    .run(category, s(b.description, 300), amount, s(b.spent_at, 20) || todayISO(), ctx.user.id);
  audit(ctx.user, 'expense.create', 'expenses', Number(info.lastInsertRowid), category + ' ' + amount);
  return { id: Number(info.lastInsertRowid) };
});

on('PATCH', '/api/expenses/:id', ROLES, () => {
  fail(403, FINANCE_LOCKED);
});

on('POST', '/api/expenses/:id/void', ROLES, () => {
  fail(403, FINANCE_LOCKED);
});

on('GET', '/api/finance/history', ['manager', 'deputy'], ctx => {
  const entity = s(ctx.query.get('entity'), 30);
  const id = n(ctx.query.get('id'), null);
  const where = [], args = [];
  if (entity){ where.push('entity = ?'); args.push(entity); }
  if (id){ where.push('entity_id = ?'); args.push(id); }
  return { rows: db.prepare('SELECT * FROM finance_history ' + (where.length ? 'WHERE ' + where.join(' AND ') : '') + ' ORDER BY at DESC LIMIT 200').all(...args) };
});

/* =========================================================
   Printable documents
   ========================================================= */
function businessInfo(){
  return {
    name: setting('business_name', 'Muhiim Facility Services'),
    phone: setting('business_phone', '+252 61 144 9738'),
    email: setting('business_email', 'info@muhiim.so'),
    address: setting('business_address', 'Mogadishu, Somalia'),
    currency: setting('currency', 'USD')
  };
}

on('GET', '/api/docs/:type/:id', FINANCE_VIEW, ctx => {
  const type = ctx.params.type;
  const id = Number(ctx.params.id);
  if (!['invoice', 'quotation', 'receipt'].includes(type)) fail(400, 'Unknown document type.');
  if (type === 'receipt'){
    const pay = db.prepare(`SELECT p.*, i.number AS invoice_number, i.party_name, i.amount AS invoice_amount, i.status AS invoice_status,
        st.name AS received_by_name, e.phone AS party_phone, e.address AS party_address, i.employer_id
      FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id
      LEFT JOIN staff st ON st.id = p.received_by
      LEFT JOIN employers e ON e.id = i.employer_id
      WHERE p.id = ?`).get(id);
    if (!pay) fail(404, 'Payment not found.');
    const paid = pay.invoice_id ? invoicePaid(pay.invoice_id) : 0;
    return {
      kind: 'receipt', business: businessInfo(),
      doc: {
        number: 'RCT-' + String(pay.paid_at || '').slice(0, 4) + '-' + String(pay.id).padStart(4, '0'),
        date: pay.paid_at, party_name: pay.party_name || pay.note || 'Walk-in payment',
        party_phone: pay.party_phone || null, party_address: pay.party_address || null,
        description: pay.note || 'Payment received', amount: pay.amount, method: pay.method,
        invoice_number: pay.invoice_number || null, received_by: pay.received_by_name || 'Muhiim staff',
        balance: pay.invoice_id ? money(pay.invoice_amount - paid) : null,
        invoice_total: pay.invoice_id ? pay.invoice_amount : null, voided: !!pay.voided, void_reason: pay.void_reason || null
      }
    };
  }
  const inv = db.prepare(`SELECT i.*, e.phone AS party_phone, e.address AS party_address, e.contact_name
    FROM invoices i LEFT JOIN employers e ON e.id = i.employer_id
    WHERE i.id = ? AND i.doc_type = ?`).get(id, type);
  if (!inv) fail(404, type === 'quotation' ? 'Quotation not found.' : 'Invoice not found.');
  const payments = type === 'invoice'
    ? db.prepare('SELECT * FROM payments WHERE invoice_id = ? AND voided = 0 ORDER BY paid_at').all(id)
    : [];
  const paid = type === 'invoice' ? invoicePaid(id) : 0;
  return {
    kind: type, business: businessInfo(),
    doc: {
      number: inv.number, date: inv.issued_at, due_date: inv.due_date, valid_until: inv.valid_until,
      party_name: inv.party_name, party_phone: inv.party_phone || null, party_address: inv.party_address || null,
      contact_name: inv.contact_name || null, description: inv.description, amount: inv.amount,
      status: inv.status, terms: inv.terms, notes: inv.notes,
      paid, balance: money(inv.amount - paid), voided: !!inv.voided, void_reason: inv.void_reason || null,
      payments: payments.map(p => ({ amount: p.amount, method: p.method, paid_at: p.paid_at, note: p.note }))
    }
  };
});

/* =========================================================
   Inventory and stock movements
   ========================================================= */
on('GET', '/api/inventory', ROLES, ctx => {
  const { where, args } = listArgs(ctx, ['name', 'category', 'supplier'], { dateCol: 'updated_at' });
  if (ctx.query.get('low') === '1') where.push('quantity <= reorder_level');
  const out = paged(ctx, { select: '*', from: 'inventory', where, args, order: 'name', size: 25 });
  const low = db.prepare('SELECT id, name, quantity, unit, reorder_level FROM inventory WHERE quantity <= reorder_level ORDER BY name').all();
  return { ...out, low };
});

on('POST', '/api/inventory', ['manager', 'operations'], ctx => {
  const b = ctx.body;
  const name = s(b.name, 140);
  if (!name) fail(400, 'Enter the item name.');
  const info = db.prepare(`INSERT INTO inventory (name, category, description, quantity, unit, purchase_price, supplier, reorder_level, condition, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(name, s(b.category, 80), s(b.description, 500), Math.abs(n(b.quantity, 0)), s(b.unit, 20) || 'pcs', money(b.purchase_price),
      s(b.supplier, 120), Math.abs(n(b.reorder_level, 0)), s(b.condition, 30) || 'good', s(b.notes, 300), nowISO());
  const id = Number(info.lastInsertRowid);
  if (Math.abs(n(b.quantity, 0)) > 0){
    db.prepare('INSERT INTO stock_movements (item_id, kind, quantity, note, staff_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, 'opening', Math.abs(n(b.quantity, 0)), 'Opening quantity', ctx.user.id, nowISO());
  }
  audit(ctx.user, 'inventory.create', 'inventory', id, name);
  return { id };
});

on('PATCH', '/api/inventory/:id', ['manager', 'operations'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM inventory WHERE id = ?').get(id);
  if (!row) fail(404, 'Item not found.');
  const b = ctx.body;
  const fields = {};
  for (const k of ['name', 'category', 'description', 'supplier', 'notes']){
    if (b[k] !== undefined) fields[k] = s(b[k], k === 'description' ? 500 : 300);
  }
  if (b.unit !== undefined) fields.unit = s(b.unit, 20) || row.unit;
  if (b.reorder_level !== undefined) fields.reorder_level = Math.abs(n(b.reorder_level, row.reorder_level));
  if (b.purchase_price !== undefined) fields.purchase_price = money(b.purchase_price);
  if (b.condition !== undefined) fields.condition = oneOf(s(b.condition, 30), ['good', 'fair', 'repair', 'retired'], row.condition);
  if (fields.name === null) fail(400, 'The item name cannot be empty.');
  const keys = Object.keys(fields);
  if (!keys.length) fail(400, 'Nothing to change.');
  db.prepare('UPDATE inventory SET ' + keys.map(k => k + ' = ?').join(', ') + ', updated_at = ? WHERE id = ?')
    .run(...keys.map(k => fields[k] ?? null), nowISO(), id);
  audit(ctx.user, 'inventory.update', 'inventory', id, keys.join(', '));
  return { ok: true };
});

on('POST', '/api/inventory/:id/move', ['manager', 'operations'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM inventory WHERE id = ?').get(id);
  if (!row) fail(404, 'Item not found.');
  const kind = oneOf(s(ctx.body.kind, 30), ['purchase', 'received', 'issued', 'project_use', 'adjust'], null);
  if (!kind) fail(400, 'Choose a movement type.');
  const qty = n(ctx.body.quantity, null);
  if (qty === null) fail(400, 'Enter a quantity.');
  const note = s(ctx.body.note, 300);
  const projectId = n(ctx.body.project_id, null);
  if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) fail(400, 'That project does not exist.');
  if (kind === 'project_use' && !projectId) fail(400, 'Choose the project that used this material.');
  let delta, nextQty, moved;
  if (kind === 'adjust'){
    nextQty = Math.max(0, money(qty));
    delta = money(nextQty - row.quantity);
    moved = delta;
  } else if (kind === 'purchase' || kind === 'received'){
    moved = Math.abs(qty);
    if (moved <= 0) fail(400, 'Enter an amount above zero.');
    delta = moved;
    nextQty = money(row.quantity + moved);
  } else {
    moved = Math.abs(qty);
    if (moved <= 0) fail(400, 'Enter an amount above zero.');
    if (moved > row.quantity) fail(400, 'Only ' + row.quantity + ' ' + row.unit + ' in stock.');
    delta = -moved;
    nextQty = money(row.quantity - moved);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE inventory SET quantity = ?, updated_at = ? WHERE id = ?').run(nextQty, nowISO(), id);
    db.prepare('INSERT INTO stock_movements (item_id, kind, quantity, note, project_id, staff_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, kind, delta, note, projectId, ctx.user.id, nowISO());
    if (kind === 'project_use' && projectId){
      db.prepare('INSERT INTO project_materials (project_id, inventory_id, quantity, note, staff_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(projectId, id, moved, note, ctx.user.id, nowISO());
    }
    db.exec('COMMIT');
  } catch (err){
    try { db.exec('ROLLBACK'); } catch { /* nothing */ }
    throw err;
  }
  audit(ctx.user, 'inventory.move', 'inventory', id, kind + ' ' + delta + ' ' + row.name);
  return { ok: true, quantity: nextQty };
});

on('GET', '/api/inventory/movements', ROLES, ctx => {
  const itemId = n(ctx.query.get('item_id'), null);
  const where = [], args = [];
  if (itemId){ where.push('m.item_id = ?'); args.push(itemId); }
  return paged(ctx, {
    select: 'm.*, i.name AS item_name, i.unit, st.name AS staff_name, p.project_name',
    from: 'stock_movements m JOIN inventory i ON i.id = m.item_id LEFT JOIN staff st ON st.id = m.staff_id LEFT JOIN projects p ON p.id = m.project_id',
    where, args, order: 'm.created_at DESC', size: 30
  });
});

/* =========================================================
   Reports
   ========================================================= */
const INCOME_SQL = `SELECT COALESCE(SUM(p.amount),0) FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id
  WHERE p.voided = 0 AND (i.id IS NULL OR i.voided = 0)`;
const EXPENSE_SQL = 'SELECT COALESCE(SUM(amount),0) FROM expenses WHERE voided = 0';

on('GET', '/api/reports/summary', ['manager', 'deputy'], ctx => {
  const sum = (sql, ...a) => money(scalar(sql, ...a));
  const income = sum(INCOME_SQL);
  const expenses = sum(EXPENSE_SQL);
  const outstanding = sum("SELECT COALESCE(SUM(amount),0) FROM invoices WHERE status IN ('unpaid','partial') AND voided = 0 AND doc_type = 'invoice'");
  const recruitment = sum(`SELECT COALESCE(SUM(p.amount),0) FROM payments p JOIN invoices i ON i.id = p.invoice_id
    WHERE p.voided = 0 AND i.voided = 0 AND i.party_type IN ('employee','employer')`);
  const today = todayISO();
  const monthStart = monthStartISO();
  const byMethod = db.prepare(`SELECT p.method, COALESCE(SUM(p.amount),0) AS total FROM payments p
    LEFT JOIN invoices i ON i.id = p.invoice_id WHERE p.voided = 0 AND (i.id IS NULL OR i.voided = 0)
    GROUP BY p.method`).all();
  const byCategory = db.prepare('SELECT category, COALESCE(SUM(amount),0) AS total FROM expenses WHERE voided = 0 GROUP BY category ORDER BY total DESC').all();
  const months = db.prepare(`SELECT substr(p.paid_at,1,7) AS month, COALESCE(SUM(p.amount),0) AS income FROM payments p
    LEFT JOIN invoices i ON i.id = p.invoice_id WHERE p.voided = 0 AND (i.id IS NULL OR i.voided = 0)
    GROUP BY month ORDER BY month DESC LIMIT 6`).all();
  const voided = {
    invoices: scalar('SELECT COUNT(*) FROM invoices WHERE voided = 1'),
    payments: scalar('SELECT COUNT(*) FROM payments WHERE voided = 1'),
    expenses: scalar('SELECT COUNT(*) FROM expenses WHERE voided = 1')
  };
  return {
    income, expenses, net: money(income - expenses), outstanding, recruitment,
    todayIncome: sum(INCOME_SQL + ' AND substr(p.paid_at,1,10) = ?', today),
    monthIncome: sum(INCOME_SQL + ' AND substr(p.paid_at,1,10) >= ?', monthStart),
    todayExpenses: sum(EXPENSE_SQL + ' AND substr(spent_at,1,10) = ?', today),
    monthExpenses: sum(EXPENSE_SQL + ' AND substr(spent_at,1,10) >= ?', monthStart),
    byMethod, byCategory, months: months.reverse(), voided,
    currency: setting('currency', 'USD'), timezone: businessTimezone(), today
  };
});

/* =========================================================
   Categories
   ========================================================= */
on('GET', '/api/categories', ROLES, ctx => ({ rows: db.prepare('SELECT * FROM categories ORDER BY group_name, name').all() }));

on('POST', '/api/categories', ['manager'], ctx => {
  const name = s(ctx.body.name, 120);
  const group = s(ctx.body.group_name, 120);
  if (!name || !group) fail(400, 'Enter the category name and group.');
  const info = db.prepare('INSERT INTO categories (name, group_name) VALUES (?, ?)').run(name, group);
  audit(ctx.user, 'category.create', 'categories', Number(info.lastInsertRowid), name);
  return { id: Number(info.lastInsertRowid) };
});

on('PATCH', '/api/categories/:id', ['manager'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  if (!row) fail(404, 'Category not found.');
  const active = ctx.body.active === undefined ? row.active : (ctx.body.active ? 1 : 0);
  db.prepare('UPDATE categories SET active = ? WHERE id = ?').run(active, id);
  audit(ctx.user, 'category.update', 'categories', id, active ? 'active' : 'inactive');
  return { ok: true };
});

/* =========================================================
   Staff accounts
   ========================================================= */
const PUBLIC_STAFF = 'id, username, name, role, active, created_at, last_login';

on('GET', '/api/staff', ['manager'], ctx => ({ rows: db.prepare('SELECT ' + PUBLIC_STAFF + ' FROM staff ORDER BY role').all() }));

on('POST', '/api/staff', ['manager'], ctx => {
  const b = ctx.body;
  const username = (s(b.username, 60) || '').toLowerCase();
  const name = s(b.name, 120);
  const role = oneOf(s(b.role, 30), ROLES, null);
  const password = typeof b.password === 'string' ? b.password : '';
  if (!username || !/^[a-z0-9._-]{4,60}$/.test(username)) fail(400, 'Use 4 to 60 letters, numbers, dots, dashes or underscores for the username.');
  if (!name) fail(400, 'Enter the staff name.');
  if (!role) fail(400, 'Choose a role.');
  const problem = passwordProblem(password);
  if (problem) fail(400, problem);
  if (db.prepare('SELECT id FROM staff WHERE username = ?').get(username)) fail(409, 'That username is already used.');
  const info = db.prepare('INSERT INTO staff (username, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(username, name, role, hashPassword(password), nowISO());
  const id = Number(info.lastInsertRowid);
  audit(ctx.user, 'staff.create', 'staff', id, username + ' (' + role + ')');
  return { id };
});

on('PATCH', '/api/staff/:id', ['manager'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM staff WHERE id = ?').get(id);
  if (!row) fail(404, 'Account not found.');
  const b = ctx.body;
  const fields = {};
  if (b.active !== undefined) fields.active = b.active ? 1 : 0;
  if (b.name !== undefined) fields.name = s(b.name, 120);
  if (b.password !== undefined){
    const problem = passwordProblem(String(b.password));
    if (problem) fail(400, problem);
    fields.password_hash = hashPassword(String(b.password));
    db.prepare('DELETE FROM sessions WHERE staff_id = ?').run(id);
  }
  const keys = Object.keys(fields);
  if (!keys.length) fail(400, 'Nothing to change.');
  if (fields.active === 0 && id === ctx.user.id) fail(400, 'You cannot switch off your own account.');
  db.prepare('UPDATE staff SET ' + keys.map(k => k + ' = ?').join(', ') + ' WHERE id = ?')
    .run(...keys.map(k => fields[k]), id);
  audit(ctx.user, 'staff.update', 'staff', id, keys.map(k => k === 'password_hash' ? 'password reset' : k).join(', '));
  return { ok: true };
});

/* =========================================================
   Website enquiries, follow-ups and conversion
   ========================================================= */
const ENQUIRY_STATUS = ['new', 'read', 'done'];
const WAITING_DAYS = 2;

const enquiryHits = new Map();
function enquiryBlocked(ip){
  const rec = enquiryHits.get(ip);
  if (!rec || Date.now() - rec.first > 10 * 60000) return false;
  return rec.count >= 8;
}
function noteEnquiry(ip){
  const rec = enquiryHits.get(ip);
  if (!rec || Date.now() - rec.first > 10 * 60000) enquiryHits.set(ip, { count: 1, first: Date.now() });
  else rec.count++;
}

on('POST', '/api/enquiries', null, ctx => {
  const ip = ctx.ip || 'unknown';
  if (enquiryBlocked(ip)) fail(429, 'Too many messages from this connection. Try again in a few minutes.');
  const b = ctx.body || {};
  const name = s(b.name, 120);
  const phone = s(b.phone, 40);
  const email = s(b.email, 160);
  const message = s(b.message, 2000);
  if (!name) fail(400, 'Enter your name.');
  if (!phone && !email) fail(400, 'Enter a phone number or an email address.');
  if (!message || message.length < 5) fail(400, 'Write a short message so we know what you need.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'That email address does not look right.');
  const info = db.prepare(`INSERT INTO enquiries
    (name, phone, email, request_type, preferred_date, message, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'new', ?)`)
    .run(name, phone, email, s(b.request_type, 80), s(b.preferred_date, 20), message, nowISO());
  const id = Number(info.lastInsertRowid);
  noteEnquiry(ip);
  audit(null, 'enquiry.create', 'enquiries', id, name + ' from the website');
  return { ok: true, id };
});

on('GET', '/api/enquiries', ['manager', 'receptionist'], ctx => {
  const status = ctx.query.get('status') || '';
  const { where, args } = listArgs(ctx, ['q.name', 'q.phone', 'q.email', 'q.request_type', 'q.message'], { dateCol: 'q.created_at' });
  if (ENQUIRY_STATUS.includes(status)){ where.push('q.status = ?'); args.push(status); }
  if (ctx.query.get('follow') === 'overdue') where.push("q.follow_up_at IS NOT NULL AND q.follow_up_at < ? AND q.status != 'done'"), args.push(todayISO());
  const out = paged(ctx, {
    select: `q.*, st.name AS handled_by_name, e.name AS employer_name, j.title AS job_title,
      (SELECT COUNT(*) FROM follow_ups f WHERE f.enquiry_id = q.id) AS follow_up_count`,
    from: `enquiries q LEFT JOIN staff st ON st.id = q.handled_by
      LEFT JOIN employers e ON e.id = q.employer_id
      LEFT JOIN job_requests j ON j.id = q.job_id`,
    where, args, order: 'q.created_at DESC', size: 20
  });
  const today = todayISO();
  out.rows = out.rows.map(r => ({ ...r, waiting_days: daysBetween(r.created_at, today) }));
  const counts = {};
  for (const c of db.prepare('SELECT status, COUNT(*) AS n FROM enquiries GROUP BY status').all()) counts[c.status] = c.n;
  return { ...out, statuses: ENQUIRY_STATUS, counts };
});

on('GET', '/api/enquiries/:id', ['manager', 'receptionist'], ctx => {
  const row = db.prepare(`SELECT q.*, st.name AS handled_by_name, e.name AS employer_name, j.title AS job_title
    FROM enquiries q LEFT JOIN staff st ON st.id = q.handled_by
    LEFT JOIN employers e ON e.id = q.employer_id
    LEFT JOIN job_requests j ON j.id = q.job_id WHERE q.id = ?`).get(Number(ctx.params.id));
  if (!row) fail(404, 'Message not found.');
  const history = db.prepare(`SELECT f.*, st.name AS staff_name FROM follow_ups f
    LEFT JOIN staff st ON st.id = f.staff_id WHERE f.enquiry_id = ? ORDER BY f.created_at DESC`).all(row.id);
  return { enquiry: row, history, waiting_days: daysBetween(row.created_at, todayISO()) };
});

on('PATCH', '/api/enquiries/:id', ['manager', 'receptionist'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM enquiries WHERE id = ?').get(id);
  if (!row) fail(404, 'Message not found.');
  const b = ctx.body;
  const fields = {};
  if (b.status !== undefined){
    fields.status = oneOf(s(b.status, 20), ENQUIRY_STATUS, row.status);
    fields.handled_by = ctx.user.id;
    fields.handled_at = nowISO();
  }
  if (b.notes !== undefined) fields.notes = s(b.notes, 2000);
  if (b.follow_up_note !== undefined) fields.follow_up_note = s(b.follow_up_note, 1000);
  const keys = Object.keys(fields);
  if (!keys.length) fail(400, 'Nothing to change.');
  db.prepare('UPDATE enquiries SET ' + keys.map(k => k + ' = ?').join(', ') + ' WHERE id = ?')
    .run(...keys.map(k => fields[k] ?? null), id);
  audit(ctx.user, 'enquiry.update', 'enquiries', id, keys.join(', '));
  return { ok: true };
});

on('POST', '/api/enquiries/:id/followup', ['manager', 'receptionist'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM enquiries WHERE id = ?').get(id);
  if (!row) fail(404, 'Message not found.');
  const note = s(ctx.body.note, 1000);
  const due = s(ctx.body.due_at, 20);
  if (!note) fail(400, 'Write what was said or what to do next.');
  if (!due) fail(400, 'Choose the next follow-up date.');
  const info = db.prepare('INSERT INTO follow_ups (enquiry_id, due_at, note, staff_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, due, note, ctx.user.id, nowISO());
  db.prepare('UPDATE enquiries SET follow_up_at = ?, follow_up_note = ?, last_follow_up_at = ?, follow_up_by = ? WHERE id = ?')
    .run(due, note, nowISO(), ctx.user.id, id);
  audit(ctx.user, 'enquiry.followup', 'enquiries', id, 'next ' + due);
  return { id: Number(info.lastInsertRowid) };
});

on('POST', '/api/enquiries/:id/followup/done', ['manager', 'receptionist'], ctx => {
  const id = Number(ctx.params.id);
  const row = db.prepare('SELECT * FROM enquiries WHERE id = ?').get(id);
  if (!row) fail(404, 'Message not found.');
  const note = s(ctx.body.note, 1000) || 'Follow-up completed';
  db.prepare('INSERT INTO follow_ups (enquiry_id, due_at, note, completed_at, staff_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, row.follow_up_at, note, nowISO(), ctx.user.id, nowISO());
  db.prepare('UPDATE enquiries SET follow_up_at = NULL, follow_up_note = ?, last_follow_up_at = ?, follow_up_by = ? WHERE id = ?')
    .run(note, nowISO(), ctx.user.id, id);
  audit(ctx.user, 'enquiry.followup_done', 'enquiries', id, note);
  return { ok: true };
});

/* One step: turn a website message into a client and a job request.
   If the phone number matches a client, attach to that client instead. */
on('POST', '/api/enquiries/:id/convert', ['manager', 'receptionist'], ctx => {
  const id = Number(ctx.params.id);
  const q = db.prepare('SELECT * FROM enquiries WHERE id = ?').get(id);
  if (!q) fail(404, 'Message not found.');
  if (q.job_id) fail(400, 'This message already made a client and a job.');
  const b = ctx.body || {};
  const name = s(b.name, 120) || q.name;
  const phone = s(b.phone, 40) || q.phone;
  if (!phone) fail(400, 'This message has no phone number. Add one and try again.');
  const workerCount = Math.max(1, Math.round(n(b.workers_needed, 1)));
  const title = s(b.job_title, 160) || s(q.request_type, 160)
    || s(String(q.message || '').split('\n')[0], 160) || 'Website request';
  const now = nowISO();

  let employerId = n(b.employer_id, null);
  if (employerId){
    if (!db.prepare('SELECT id FROM employers WHERE id = ?').get(employerId)) fail(400, 'That client does not exist.');
  } else if (!b.force_new_client){
    const norm = phoneNorm(phone);
    const tail = norm.slice(-9);
    const dup = db.prepare(`SELECT id, name, phone FROM employers
      WHERE phone_norm = ? OR (length(phone_norm) >= 9 AND substr(phone_norm, -9) = ?)
      ORDER BY created_at DESC LIMIT 1`).get(norm, tail);
    if (dup){
      fail(409, 'This phone number already belongs to the client "' + dup.name + '". Attach this message to that client, or choose a new client.', { existing: dup });
    }
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    if (!employerId){
      const emp = db.prepare(`INSERT INTO employers
        (name, contact_name, phone, phone_norm, email, business_type, status, notes, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`)
        .run(name, q.name, phone, phoneNorm(phone), s(b.email, 160) || q.email, s(q.request_type, 120), q.message, ctx.user.id, now);
      employerId = Number(emp.lastInsertRowid);
    }
    const job = db.prepare(`INSERT INTO job_requests
      (employer_id, title, category, workers_needed, start_date, fee, status, notes, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, 0, 'new', ?, ?, ?)`)
      .run(employerId, title, s(b.category, 120), workerCount, s(q.preferred_date, 20), q.message, ctx.user.id, now);
    const jobId = Number(job.lastInsertRowid);
    db.prepare(`UPDATE enquiries SET status = 'done', employer_id = ?, job_id = ?, handled_by = ?, handled_at = ? WHERE id = ?`)
      .run(employerId, jobId, ctx.user.id, now, id);
    db.exec('COMMIT');
    audit(ctx.user, 'enquiry.convert', 'enquiries', id, name + ' → client #' + employerId + ', job #' + jobId);
    return { ok: true, employer_id: employerId, job_id: jobId };
  } catch (err){
    try { db.exec('ROLLBACK'); } catch { /* nothing */ }
    throw err;
  }
});

/* =========================================================
   Audit, settings, notifications, backups, CSV export
   ========================================================= */
on('GET', '/api/audit', ['manager'], ctx => {
  const q = (ctx.query.get('q') || '').trim();
  const where = [], args = [];
  if (q){
    where.push('(action LIKE ? OR username LIKE ? OR detail LIKE ? OR entity LIKE ?)');
    args.push('%' + q + '%', '%' + q + '%', '%' + q + '%', '%' + q + '%');
  }
  return paged(ctx, {
    select: 'a.*, (SELECT 1) AS _flag', from: 'audit a', where, args, order: 'a.at DESC', size: 30
  });
});

on('GET', '/api/settings', ['manager'], ctx => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return { settings: out, timezone: businessTimezone() };
});

const SETTING_KEYS = ['business_name', 'business_phone', 'business_email', 'business_address', 'business_timezone', 'backup_retention_days', 'backup_hour'];

on('PATCH', '/api/settings', ['manager'], ctx => {
  if (FINANCE_SETTING_KEYS.some(k => ctx.body[k] !== undefined)) fail(403, MANAGER_FINANCE_LOCKED);
  const changed = [];
  for (const k of SETTING_KEYS){
    if (ctx.body[k] === undefined) continue;
    let value;
    if (k === 'business_timezone'){
      value = s(ctx.body[k], 60);
      try { new Intl.DateTimeFormat('en-CA', { timeZone: value }).format(new Date()); }
      catch { fail(400, 'That time zone is not valid. Use a name like Africa/Mogadishu.'); }
    } else if (k === 'backup_retention_days' || k === 'backup_hour'){
      const v = Math.round(n(ctx.body[k], NaN));
      if (!Number.isFinite(v)) fail(400, 'Enter a whole number.');
      if (k === 'backup_retention_days' && (v < 1 || v > 365)) fail(400, 'Keep backups for 1 to 365 days.');
      if (k === 'backup_hour' && (v < 0 || v > 23)) fail(400, 'Use an hour from 0 to 23.');
      value = String(v);
    } else {
      value = s(ctx.body[k], 200);
      if (!value) fail(400, 'This field cannot be empty.');
    }
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, value);
    changed.push(k);
  }
  if (!changed.length) fail(400, 'Nothing to change.');
  audit(ctx.user, 'settings.update', 'settings', null, changed.join(', '));
  return { ok: true };
});

on('GET', '/api/notifications', ROLES, ctx => {
  const items = [];
  if (ctx.user.role === 'manager' || ctx.user.role === 'receptionist'){
    const fresh = scalar("SELECT COUNT(*) FROM enquiries WHERE status = 'new'");
    if (fresh) items.push({ kind: 'message', text: fresh + ' new website message(s) to answer' });
    const f = followupData();
    if (f.counts.overdue) items.push({ kind: 'followup', text: f.counts.overdue + ' follow-up(s) are late' });
    if (f.counts.dueToday) items.push({ kind: 'followup', text: f.counts.dueToday + ' follow-up(s) are due today' });
    if (f.counts.waiting) items.push({ kind: 'followup', text: f.counts.waiting + ' message(s) waited 2 days or more' });
  }
  const unpaid = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS total FROM invoices WHERE status IN ('unpaid','partial') AND voided = 0").get();
  if (unpaid.n && ctx.user.role !== 'operations') items.push({ kind: 'money', text: unpaid.n + ' unpaid invoice(s), total ' + unpaid.total });
  const low = db.prepare('SELECT name, quantity, unit FROM inventory WHERE quantity <= reorder_level LIMIT 5').all();
  for (const l of low) items.push({ kind: 'stock', text: 'Low stock: ' + l.name + ' (' + l.quantity + ' ' + l.unit + ')' });
  const newJobs = scalar("SELECT COUNT(*) FROM job_requests WHERE status = 'new'");
  if (newJobs) items.push({ kind: 'job', text: newJobs + ' new job request(s) to review' });
  const pending = scalar("SELECT COUNT(*) FROM employees WHERE status IN ('documents_pending','verification_in_progress')");
  if (pending && (ctx.user.role === 'manager' || ctx.user.role === 'receptionist')) items.push({ kind: 'files', text: pending + ' worker file(s) waiting for documents' });
  const due = db.prepare("SELECT COUNT(*) AS n FROM projects WHERE due_date IS NOT NULL AND due_date <= ? AND status NOT IN ('completed','closed','cancelled')").get(todayISO());
  if (due.n) items.push({ kind: 'project', text: due.n + ' project(s) due today or late' });
  if (ctx.user.role === 'manager'){
    const last = setting('last_backup_at', '');
    const stale = !last || (Date.now() - new Date(last).getTime() > 36 * 60 * 60 * 1000);
    if (stale) items.push({ kind: 'backup', text: 'No recent database backup. Run one from Reports.' });
  }
  return { items, count: items.length };
});

on('GET', '/api/backups', ['manager'], ctx => ({
  rows: listBackups(),
  last: setting('last_backup_at', null),
  retentionDays: Number(setting('backup_retention_days', '14')) || 14,
  scheduledHour: Number(setting('backup_hour', '2')) || 2,
  timezone: businessTimezone(),
  dir: 'data/backups'
}));

on('POST', '/api/backups/run', ['manager'], ctx => {
  try {
    const out = createBackup('manual');
    return { ok: true, name: out.name, size: out.size, at: out.at };
  } catch (err){
    audit(ctx.user, 'backup.fail', 'backups', null, err.message);
    fail(500, 'The backup failed: ' + err.message);
  }
});

on('GET', '/api/backups/download', ['manager'], ctx => {
  const name = ctx.query.get('name') || '';
  if (!/^muhiim-[\w.-]+\.db$/.test(name)) fail(400, 'That backup name is not valid.');
  const file = path.join(BACKUP_DIR, name);
  if (path.dirname(file) !== BACKUP_DIR) fail(400, 'That backup name is not valid.');
  if (!fs.existsSync(file)) fail(404, 'That backup file is not on this server.');
  audit(ctx.user, 'backup.download', 'backups', null, name);
  return { name, base64: fs.readFileSync(file).toString('base64') };
});

on('GET', '/api/export', ['manager'], ctx => {
  const table = ctx.query.get('table') || '';
  const map = {
    employees: { sql: 'SELECT id, full_name, phone, area, category, status, availability, created_at FROM employees ORDER BY id', head: ['id', 'full_name', 'phone', 'area', 'category', 'status', 'availability', 'created_at'] },
    employers: { sql: 'SELECT id, name, contact_name, phone, address, business_type, status, created_at FROM employers ORDER BY id', head: ['id', 'name', 'contact_name', 'phone', 'address', 'business_type', 'status', 'created_at'] },
    jobs: { sql: 'SELECT id, employer_id, title, category, workers_needed, fee, status, start_date, created_at FROM job_requests ORDER BY id', head: ['id', 'employer_id', 'title', 'category', 'workers_needed', 'fee', 'status', 'start_date', 'created_at'] },
    placements: { sql: 'SELECT id, employee_id, employer_id, job_id, start_date, end_date, status, fee, fee_invoice_id FROM placements ORDER BY id', head: ['id', 'employee_id', 'employer_id', 'job_id', 'start_date', 'end_date', 'status', 'fee', 'fee_invoice_id'] },
    projects: { sql: 'SELECT id, project_name, employer_id, service_type, location, price, status, start_date, due_date, progress FROM projects ORDER BY id', head: ['id', 'project_name', 'employer_id', 'service_type', 'location', 'price', 'status', 'start_date', 'due_date', 'progress'] },
    inventory: { sql: 'SELECT id, name, category, quantity, unit, purchase_price, reorder_level, updated_at FROM inventory ORDER BY id', head: ['id', 'name', 'category', 'quantity', 'unit', 'purchase_price', 'reorder_level', 'updated_at'] },
    invoices: { sql: 'SELECT id, number, doc_type, party_type, party_name, amount, status, issued_at, voided FROM invoices ORDER BY id', head: ['id', 'number', 'doc_type', 'party_type', 'party_name', 'amount', 'status', 'issued_at', 'voided'] },
    payments: { sql: 'SELECT id, invoice_id, amount, method, paid_at, voided FROM payments ORDER BY id', head: ['id', 'invoice_id', 'amount', 'method', 'paid_at', 'voided'] },
    expenses: { sql: 'SELECT id, category, description, amount, spent_at, voided FROM expenses ORDER BY id', head: ['id', 'category', 'description', 'amount', 'spent_at', 'voided'] }
  };
  const pick = map[table];
  if (!pick) fail(400, 'Unknown table. Use employees, employers, jobs, placements, projects, inventory, invoices, payments or expenses.');
  const rows = db.prepare(pick.sql).all();
  const esc = v => {
    const t = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  const csv = [pick.head.join(',')].concat(rows.map(r => pick.head.map(h => esc(r[h])).join(','))).join('\n');
  audit(ctx.user, 'export.csv', table, null, rows.length + ' rows');
  return { csv, filename: 'muhiim-' + table + '-' + todayISO() + '.csv' };
});

/* =========================================================
   Dispatch
   ========================================================= */
async function handleApi(req, res, url, body){
  const found = match(req.method, url.pathname);
  if (!found) fail(404, 'No such endpoint.');
  const { route, params } = found;
  const sid = parseCookie(req).sid || null;
  const user = route.roles ? sessionUser(sid) : null;
  if (route.roles){
    if (!user) fail(401, 'Please sign in.');
    if (!route.roles.includes(user.role)) fail(403, 'Your role cannot open this.');
  }
  const ctx = {
    req, res, params, user, sid, body: body || {},
    ip: req.socket.remoteAddress || '',
    query: url.searchParams
  };
  const out = await route.handler(ctx);
  return { status: 200, data: out };
}

function parseCookie(req){
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')){
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cleanupSessions(){
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowISO());
}
setInterval(cleanupSessions, 10 * 60000).unref();

module.exports = { handleApi, parseCookie, HttpError };
