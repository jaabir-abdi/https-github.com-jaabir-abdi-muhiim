-- Muhiim Facility Services - full database schema (SQLite)
-- Import this file into a new SQLite database, or let the server create it for you.
-- Staff accounts are created on first start with random passwords.
PRAGMA foreign_keys = ON;

CREATE TABLE audit (
  id INTEGER PRIMARY KEY,
  staff_id INTEGER REFERENCES staff(id),
  username TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id INTEGER,
  detail TEXT,
  at TEXT NOT NULL
);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  group_name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE employees (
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

CREATE TABLE employers (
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
, phone_norm TEXT);

CREATE TABLE enquiries (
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
, follow_up_at TEXT, follow_up_note TEXT, last_follow_up_at TEXT, follow_up_by INTEGER REFERENCES staff(id));

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  category TEXT NOT NULL,
  description TEXT,
  amount REAL NOT NULL,
  spent_at TEXT NOT NULL,
  recorded_by INTEGER REFERENCES staff(id)
, voided INTEGER NOT NULL DEFAULT 0, void_reason TEXT, voided_by INTEGER REFERENCES staff(id), voided_at TEXT, updated_at TEXT);

CREATE TABLE finance_history (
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

CREATE TABLE follow_ups (
  id INTEGER PRIMARY KEY,
  enquiry_id INTEGER NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
  due_at TEXT,
  note TEXT,
  completed_at TEXT,
  staff_id INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL
);

CREATE TABLE guarantors (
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

CREATE TABLE inventory (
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
, description TEXT);

CREATE TABLE invoices (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  party_type TEXT NOT NULL CHECK (party_type IN ('employee','employer')),
  party_name TEXT NOT NULL,
  description TEXT,
  amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid',
  issued_at TEXT NOT NULL,
  created_by INTEGER REFERENCES staff(id)
, doc_type TEXT NOT NULL DEFAULT 'invoice', employer_id INTEGER REFERENCES employers(id), due_date TEXT, valid_until TEXT, terms TEXT, notes TEXT, voided INTEGER NOT NULL DEFAULT 0, void_reason TEXT, voided_by INTEGER REFERENCES staff(id), voided_at TEXT, updated_at TEXT);

CREATE TABLE job_requests (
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

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  amount REAL NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash',
  note TEXT,
  paid_at TEXT NOT NULL,
  received_by INTEGER REFERENCES staff(id)
, voided INTEGER NOT NULL DEFAULT 0, void_reason TEXT, voided_by INTEGER REFERENCES staff(id), voided_at TEXT, updated_at TEXT);

CREATE TABLE placements (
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

CREATE TABLE project_materials (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  inventory_id INTEGER NOT NULL REFERENCES inventory(id) ON DELETE CASCADE,
  quantity REAL NOT NULL,
  note TEXT,
  staff_id INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL
);

CREATE TABLE projects (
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
, project_name TEXT, description TEXT, services TEXT, progress INTEGER NOT NULL DEFAULT 0, coordinator_id INTEGER REFERENCES staff(id), documents TEXT, verified_at TEXT, closed_at TEXT);

CREATE TABLE sessions (
  sid TEXT PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE staff (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('manager','receptionist','operations','deputy')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_login TEXT
);

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES inventory(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  quantity REAL NOT NULL,
  note TEXT,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  staff_id INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_audit_at ON audit(at);

CREATE INDEX idx_employees_status ON employees(status);

CREATE INDEX idx_enquiries_status ON enquiries(status);

CREATE INDEX idx_finance_history_entity ON finance_history(entity, entity_id);

CREATE INDEX idx_follow_ups_enquiry ON follow_ups(enquiry_id);

CREATE INDEX idx_invoices_status ON invoices(status);

CREATE INDEX idx_jobs_status ON job_requests(status);

CREATE INDEX idx_placements_employee ON placements(employee_id);

CREATE INDEX idx_placements_status ON placements(status);

CREATE INDEX idx_projects_status ON projects(status);

CREATE INDEX idx_stock_movements_item ON stock_movements(item_id);

-- Default settings
INSERT OR IGNORE INTO settings (key, value) VALUES ('backup_hour', '2');
INSERT OR IGNORE INTO settings (key, value) VALUES ('backup_retention_days', '14');
INSERT OR IGNORE INTO settings (key, value) VALUES ('business_address', 'Mogadishu, Somalia');
INSERT OR IGNORE INTO settings (key, value) VALUES ('business_email', 'info@muhiim.so');
INSERT OR IGNORE INTO settings (key, value) VALUES ('business_name', 'Muhiim Facility Services');
INSERT OR IGNORE INTO settings (key, value) VALUES ('business_phone', '+252 61 144 9738');
INSERT OR IGNORE INTO settings (key, value) VALUES ('business_timezone', 'Africa/Mogadishu');
INSERT OR IGNORE INTO settings (key, value) VALUES ('currency', 'USD');
INSERT OR IGNORE INTO settings (key, value) VALUES ('placement_fee_max', '50');
INSERT OR IGNORE INTO settings (key, value) VALUES ('placement_fee_min', '30');
INSERT OR IGNORE INTO settings (key, value) VALUES ('session_idle_minutes', '30');

-- Worker categories
INSERT INTO categories (name, group_name, active) VALUES ('Cleaner', 'Cleaning and facility', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Housekeeper', 'Cleaning and facility', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Office cleaner', 'Cleaning and facility', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Construction cleaner', 'Cleaning and facility', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Deep-cleaning specialist', 'Cleaning and facility', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Window cleaner', 'Cleaning and facility', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Janitor', 'Cleaning and facility', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Supervisor', 'Cleaning and facility', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Gardener', 'Cleaning and facility', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Maintenance assistant', 'Cleaning and facility', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Barista', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Cashier', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Cook', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Chef', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Kitchen assistant', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Waiter', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Waitress', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Dishwasher', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Restaurant supervisor', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Catering assistant', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Hotel housekeeping staff', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Receptionist', 'Hospitality and restaurant', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Administrative assistant', 'Office and general', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Office assistant', 'Office and general', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Data-entry clerk', 'Office and general', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Customer-service representative', 'Office and general', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Storekeeper', 'Office and general', 1);
INSERT INTO categories (name, group_name, active) VALUES ('General labourer', 'Office and general', 1);
INSERT INTO categories (name, group_name, active) VALUES ('Event assistant', 'Office and general', 1);
