'use strict';
/* Database: one SQLite file on disk, no external service. */
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { hashPassword } = require('./auth');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'muhiim.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('manager','receptionist','operations','deputy')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_login TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  group_name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  area TEXT,
  date_of_birth TEXT,
  id_type TEXT,
  id_number TEXT,
  category TEXT,
  skills TEXT,
  availability TEXT NOT NULL DEFAULT 'available',
  status TEXT NOT NULL DEFAULT 'new_applicant',
  notes TEXT,
  created_by INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS guarantors (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL UNIQUE REFERENCES employees(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  area TEXT,
  relationship TEXT,
  id_status TEXT NOT NULL DEFAULT 'not_checked',
  consent INTEGER NOT NULL DEFAULT 0,
  agreement_date TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS employers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  contact_name TEXT,
  phone TEXT NOT NULL,
  email TEXT,
  address TEXT,
  business_type TEXT,
  workers_needed INTEGER,
  categories TEXT,
  salary TEXT,
  schedule TEXT,
  contract_months INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  notes TEXT,
  created_by INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS job_requests (
  id INTEGER PRIMARY KEY,
  employer_id INTEGER REFERENCES employers(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  category TEXT,
  workers_needed INTEGER NOT NULL DEFAULT 1,
  start_date TEXT,
  fee REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new',
  assigned TEXT,
  notes TEXT,
  created_by INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  employer_id INTEGER REFERENCES employers(id) ON DELETE SET NULL,
  service_type TEXT NOT NULL,
  location TEXT,
  building_type TEXT,
  price REAL NOT NULL DEFAULT 0,
  team TEXT,
  start_date TEXT,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'new_enquiry',
  notes TEXT,
  created_by INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  party_type TEXT NOT NULL CHECK (party_type IN ('employee','employer')),
  party_name TEXT NOT NULL,
  description TEXT,
  amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid',
  issued_at TEXT NOT NULL,
  created_by INTEGER REFERENCES staff(id)
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  amount REAL NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash',
  note TEXT,
  paid_at TEXT NOT NULL,
  received_by INTEGER REFERENCES staff(id)
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY,
  category TEXT NOT NULL,
  description TEXT,
  amount REAL NOT NULL,
  spent_at TEXT NOT NULL,
  recorded_by INTEGER REFERENCES staff(id)
);

CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  quantity REAL NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'pcs',
  purchase_price REAL,
  supplier TEXT,
  reorder_level REAL NOT NULL DEFAULT 0,
  condition TEXT NOT NULL DEFAULT 'good',
  notes TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS enquiries (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  request_type TEXT,
  preferred_date TEXT,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  notes TEXT,
  handled_by INTEGER REFERENCES staff(id),
  handled_at TEXT,
  employer_id INTEGER REFERENCES employers(id),
  job_id INTEGER REFERENCES job_requests(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  staff_id INTEGER REFERENCES staff(id),
  username TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id INTEGER,
  detail TEXT,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS placements (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  employer_id INTEGER REFERENCES employers(id) ON DELETE SET NULL,
  job_id INTEGER REFERENCES job_requests(id) ON DELETE SET NULL,
  start_date TEXT,
  end_date TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  terms TEXT,
  fee REAL NOT NULL DEFAULT 0,
  fee_invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  notes TEXT,
  created_by INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES inventory(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  quantity REAL NOT NULL,
  note TEXT,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  staff_id INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_materials (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  inventory_id INTEGER NOT NULL REFERENCES inventory(id) ON DELETE CASCADE,
  quantity REAL NOT NULL,
  note TEXT,
  staff_id INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_history (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT NOT NULL,
  staff_id INTEGER REFERENCES staff(id),
  username TEXT,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS follow_ups (
  id INTEGER PRIMARY KEY,
  enquiry_id INTEGER NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
  due_at TEXT,
  note TEXT,
  completed_at TEXT,
  staff_id INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_employees_status ON employees(status);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON job_requests(status);
CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at);
CREATE INDEX IF NOT EXISTS idx_enquiries_status ON enquiries(status);
CREATE INDEX IF NOT EXISTS idx_placements_status ON placements(status);
CREATE INDEX IF NOT EXISTS idx_placements_employee ON placements(employee_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_item ON stock_movements(item_id);
CREATE INDEX IF NOT EXISTS idx_finance_history_entity ON finance_history(entity, entity_id);
CREATE INDEX IF NOT EXISTS idx_follow_ups_enquiry ON follow_ups(enquiry_id);
`);

/* Older databases only allow three roles. Rebuild the staff table once so the deputy role can be saved. */
(function allowDeputyRole(){
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'staff'").get();
  if (!row || /'deputy'/.test(row.sql)) return;
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec(`
    BEGIN;
    CREATE TABLE staff_new (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('manager','receptionist','operations','deputy')),
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_login TEXT
    );
    INSERT INTO staff_new (id, username, name, role, password_hash, active, created_at, last_login)
      SELECT id, username, name, role, password_hash, active, created_at, last_login FROM staff;
    DROP TABLE staff;
    ALTER TABLE staff_new RENAME TO staff;
    COMMIT;
  `);
  db.exec('PRAGMA foreign_keys = ON');
})();

/* Older databases miss a column that the code now writes. Add it once. */
function addColumn(table, name, def){
  const cols = db.prepare('PRAGMA table_info(' + table + ')').all();
  if (!cols.some(c => c.name === name)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + def);
}
addColumn('enquiries', 'employer_id', 'INTEGER REFERENCES employers(id)');
addColumn('enquiries', 'job_id', 'INTEGER REFERENCES job_requests(id)');
addColumn('enquiries', 'follow_up_at', 'TEXT');
addColumn('enquiries', 'follow_up_note', 'TEXT');
addColumn('enquiries', 'last_follow_up_at', 'TEXT');
addColumn('enquiries', 'follow_up_by', 'INTEGER REFERENCES staff(id)');
addColumn('employers', 'phone_norm', 'TEXT');
addColumn('projects', 'project_name', 'TEXT');
addColumn('projects', 'description', 'TEXT');
addColumn('projects', 'services', 'TEXT');
addColumn('projects', 'progress', 'INTEGER NOT NULL DEFAULT 0');
addColumn('projects', 'coordinator_id', 'INTEGER REFERENCES staff(id)');
addColumn('projects', 'documents', 'TEXT');
addColumn('projects', 'verified_at', 'TEXT');
addColumn('projects', 'closed_at', 'TEXT');
addColumn('inventory', 'description', 'TEXT');
addColumn('invoices', 'doc_type', "TEXT NOT NULL DEFAULT 'invoice'");
addColumn('invoices', 'employer_id', 'INTEGER REFERENCES employers(id)');
addColumn('invoices', 'due_date', 'TEXT');
addColumn('invoices', 'valid_until', 'TEXT');
addColumn('invoices', 'terms', 'TEXT');
addColumn('invoices', 'notes', 'TEXT');
addColumn('invoices', 'voided', 'INTEGER NOT NULL DEFAULT 0');
addColumn('invoices', 'void_reason', 'TEXT');
addColumn('invoices', 'voided_by', 'INTEGER REFERENCES staff(id)');
addColumn('invoices', 'voided_at', 'TEXT');
addColumn('invoices', 'updated_at', 'TEXT');
addColumn('payments', 'voided', 'INTEGER NOT NULL DEFAULT 0');
addColumn('payments', 'void_reason', 'TEXT');
addColumn('payments', 'voided_by', 'INTEGER REFERENCES staff(id)');
addColumn('payments', 'voided_at', 'TEXT');
addColumn('payments', 'updated_at', 'TEXT');
addColumn('expenses', 'voided', 'INTEGER NOT NULL DEFAULT 0');
addColumn('expenses', 'void_reason', 'TEXT');
addColumn('expenses', 'voided_by', 'INTEGER REFERENCES staff(id)');
addColumn('expenses', 'voided_at', 'TEXT');
addColumn('expenses', 'updated_at', 'TEXT');

/* Fill the phone key used to find duplicate clients. */
for (const row of db.prepare('SELECT id, phone FROM employers WHERE phone_norm IS NULL').all()){
  const norm = String(row.phone || '').replace(/\D/g, '');
  db.prepare('UPDATE employers SET phone_norm = ? WHERE id = ?').run(norm, row.id);
}

/* ---------- seed: settings, categories, the staff accounts ---------- */
const SEED_ACCOUNTS = [
  { username: 'muhim.manager', name: 'Manager', role: 'manager' },
  { username: 'muhim.reception', name: 'Receptionist', role: 'receptionist' },
  { username: 'muhim.operations', name: 'Operations Coordinator', role: 'operations' },
  { username: 'muhiim.deputy', name: 'Fatima — Deputy Manager', role: 'deputy' }
];

const CATEGORIES = [
  ['Cleaner', 'Cleaning and facility'], ['Housekeeper', 'Cleaning and facility'],
  ['Office cleaner', 'Cleaning and facility'], ['Construction cleaner', 'Cleaning and facility'],
  ['Deep-cleaning specialist', 'Cleaning and facility'], ['Window cleaner', 'Cleaning and facility'],
  ['Janitor', 'Cleaning and facility'], ['Supervisor', 'Cleaning and facility'],
  ['Gardener', 'Cleaning and facility'], ['Maintenance assistant', 'Cleaning and facility'],
  ['Barista', 'Hospitality and restaurant'], ['Cashier', 'Hospitality and restaurant'],
  ['Cook', 'Hospitality and restaurant'], ['Chef', 'Hospitality and restaurant'],
  ['Kitchen assistant', 'Hospitality and restaurant'], ['Waiter', 'Hospitality and restaurant'],
  ['Waitress', 'Hospitality and restaurant'], ['Dishwasher', 'Hospitality and restaurant'],
  ['Restaurant supervisor', 'Hospitality and restaurant'], ['Catering assistant', 'Hospitality and restaurant'],
  ['Hotel housekeeping staff', 'Hospitality and restaurant'], ['Receptionist', 'Hospitality and restaurant'],
  ['Administrative assistant', 'Office and general'], ['Office assistant', 'Office and general'],
  ['Data-entry clerk', 'Office and general'], ['Customer-service representative', 'Office and general'],
  ['Storekeeper', 'Office and general'], ['General labourer', 'Office and general'],
  ['Event assistant', 'Office and general']
];

const SETTINGS = [
  ['placement_fee_min', '30'],
  ['placement_fee_max', '50'],
  ['currency', 'USD'],
  ['session_idle_minutes', '30'],
  ['business_timezone', 'Africa/Mogadishu'],
  ['business_name', 'Muhiim Facility Services'],
  ['business_phone', '+252 61 144 9738'],
  ['business_email', 'info@muhiim.so'],
  ['business_address', 'Mogadishu, Somalia'],
  ['backup_retention_days', '14'],
  ['backup_hour', '2']
];

function seed(){
  const now = new Date().toISOString();
  const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of SETTINGS) insSetting.run(k, v);

  if (db.prepare('SELECT COUNT(*) AS n FROM categories').get().n === 0){
    const insCat = db.prepare('INSERT INTO categories (name, group_name) VALUES (?, ?)');
    for (const [name, group] of CATEGORIES) insCat.run(name, group);
  }

  if (db.prepare('SELECT COUNT(*) AS n FROM staff').get().n === 0){
    const insStaff = db.prepare('INSERT INTO staff (username, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)');
    const created = [];
    for (const a of SEED_ACCOUNTS){
      const password = makePassword();
      insStaff.run(a.username, a.name, a.role, hashPassword(password), now);
      created.push({ username: a.username, password });
    }
    console.log('\n  First run: staff accounts created. Save these passwords now.');
    console.log('  They are shown one time only. Change them with: npm run passwd <username>\n');
    for (const c of created) console.log('   ' + c.username.padEnd(20) + c.password);
    console.log('');
  }
}

function makePassword(){
  const words = ['Kora', 'Bilan', 'Gees', 'Nal', 'Xiriir', 'Deeq', 'Ilwaad', 'Sahal', 'Talo', 'Wab'];
  const w = words[Math.floor(Math.random() * words.length)];
  const n = String(Math.floor(1000 + Math.random() * 9000));
  return w + '-' + n + '-mh';
}

function setting(key, fallback){
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function audit(staff, action, entity, entityId, detail){
  db.prepare('INSERT INTO audit (staff_id, username, action, entity, entity_id, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(staff ? staff.id : null, staff ? staff.username : null, action, entity || null, entityId || null, detail || null, new Date().toISOString());
}

seed();

module.exports = { db, audit, setting, DATA_DIR };
