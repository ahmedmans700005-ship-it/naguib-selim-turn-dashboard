CREATE TABLE IF NOT EXISTS merchant_staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  display_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  employee_id INTEGER,
  pin_salt TEXT,
  pin_hash TEXT,
  session_version INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);

CREATE TABLE IF NOT EXISTS merchants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  area TEXT,
  address TEXT,
  notes TEXT,
  assigned_staff_id INTEGER NOT NULL REFERENCES merchant_staff(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS merchant_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id),
  performed_by_staff_id INTEGER NOT NULL REFERENCES merchant_staff(id),
  status TEXT NOT NULL CHECK (status IN ('completed','not_done','scheduled','cancelled')),
  scheduled_for TEXT,
  visited_at TEXT,
  result TEXT,
  notes TEXT,
  amount REAL CHECK (amount IS NULL OR amount >= 0),
  follow_up_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS merchant_transfer_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id),
  from_staff_id INTEGER REFERENCES merchant_staff(id),
  to_staff_id INTEGER NOT NULL REFERENCES merchant_staff(id),
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS merchant_login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_hash TEXT NOT NULL,
  attempted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS merchant_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS merchant_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_role TEXT NOT NULL DEFAULT 'admin',
  message TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_merchants_staff ON merchants(assigned_staff_id,status);
CREATE INDEX IF NOT EXISTS idx_merchant_visits_merchant ON merchant_visits(merchant_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_merchant_visits_staff ON merchant_visits(performed_by_staff_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_merchant_transfer_merchant ON merchant_transfer_log(merchant_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_merchant_login_attempts ON merchant_login_attempts(ip_hash,attempted_at);
CREATE INDEX IF NOT EXISTS idx_merchant_notifications_unread ON merchant_notifications(recipient_role,read_at,created_at DESC);
