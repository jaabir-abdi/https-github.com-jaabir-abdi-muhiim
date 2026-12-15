'use strict';
/* Database backups.
   - Manual:  npm run backup
   - Automatic: the server runs one backup each business day (see startBackupSchedule).
   Backups live in DATA_DIR/backups, outside the public web root. */
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR, setting, audit } = require('./db');

const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const MIN_KEEP = 5;

function ensureDir(){
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function stamp(){
  // 2026-12-14T09-05-12Z — date and time, safe for a file name.
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + 'Z';
}

function businessParts(){
  const tz = setting('business_timezone', 'Africa/Mogadishu');
  const now = new Date();
  let date = now.toISOString().slice(0, 10);
  let hour = now.getUTCHours();
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
    });
    const parts = {};
    for (const p of fmt.formatToParts(now)) parts[p.type] = p.value;
    date = parts.year + '-' + parts.month + '-' + parts.day;
    hour = Number(parts.hour) || 0;
  } catch { /* keep UTC */ }
  return { date, hour };
}

function prune(){
  ensureDir();
  const keepDays = Math.max(1, Number(setting('backup_retention_days', '14')) || 14);
  const files = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.db')).sort().reverse();
  const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  let kept = 0;
  for (const name of files){
    const file = path.join(BACKUP_DIR, name);
    let stat;
    try { stat = fs.statSync(file); } catch { continue; }
    kept++;
    if (kept > MIN_KEEP && stat.mtimeMs < cutoff){
      try { fs.unlinkSync(file); } catch { /* keep going */ }
    }
  }
}

function createBackup(source){
  ensureDir();
  const name = 'muhiim-' + stamp() + '.db';
  const file = path.join(BACKUP_DIR, name);
  db.exec("VACUUM INTO '" + file.replace(/'/g, "''") + "'");
  const at = new Date().toISOString();
  db.prepare("INSERT INTO settings (key, value) VALUES ('last_backup_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(at);
  try {
    prune();
  } catch (err){
    console.error('[backup] prune failed:', err.message);
  }
  const size = fs.statSync(file).size;
  audit(null, 'backup.create', 'backups', null, (source || 'manual') + ': ' + name + ' (' + size + ' bytes)');
  return { name, file, size, at };
}

function listBackups(){
  ensureDir();
  return fs.readdirSync(BACKUP_DIR)
    .filter(f => /^muhiim-[\w.-]+\.db$/.test(f))
    .sort()
    .reverse()
    .map(name => {
      const stat = fs.statSync(path.join(BACKUP_DIR, name));
      return { name, size: stat.size, at: stat.mtime.toISOString() };
    });
}

/* One backup per business day. The settings row is the lock, so two server
   processes cannot both write the same day's backup. */
function maybeRunDaily(){
  ensureDir();
  const { date, hour } = businessParts();
  const runHour = Math.max(0, Math.min(23, Number(setting('backup_hour', '2')) || 2));
  if (hour < runHour) return null;
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'backup_last_date'").get();
    if (row && row.value === date){
      db.exec('COMMIT');
      return null;
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('backup_last_date', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(date);
    db.exec('COMMIT');
  } catch (err){
    try { db.exec('ROLLBACK'); } catch { /* nothing */ }
    console.error('[backup] lock failed:', err.message);
    return null;
  }
  try {
    const out = createBackup('automatic');
    console.log('Automatic backup written: ' + out.name);
    return out;
  } catch (err){
    audit(null, 'backup.fail', 'backups', null, err.message);
    console.error('[backup] automatic backup failed:', err.message);
    return null;
  }
}

function startBackupSchedule(){
  maybeRunDaily();
  const timer = setInterval(() => {
    try { maybeRunDaily(); } catch (err){ console.error('[backup]', err.message); }
  }, 30 * 60 * 1000);
  timer.unref();
  return timer;
}

if (require.main === module){
  try {
    const out = createBackup('manual');
    console.log('Backup written: ' + out.file + ' (' + out.size + ' bytes)');
  } catch (err){
    console.error('Backup failed: ' + err.message);
    process.exit(1);
  }
}

module.exports = { createBackup, listBackups, startBackupSchedule, BACKUP_DIR };
