ALTER TABLE shifts ADD COLUMN day_key TEXT;
ALTER TABLE shifts ADD COLUMN assigned_employee_id INTEGER REFERENCES employees(id);
ALTER TABLE shifts ADD COLUMN assignment_status TEXT NOT NULL DEFAULT 'none' CHECK (assignment_status IN ('none','pending'));
ALTER TABLE shifts ADD COLUMN assigned_at TEXT;
ALTER TABLE shifts ADD COLUMN accepted_at TEXT;

UPDATE shifts
SET day_key = date(started_at, '+2 hours')
WHERE day_key IS NULL;

CREATE TABLE IF NOT EXISTS active_day (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  day_key TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_by TEXT NOT NULL DEFAULT 'system'
);

CREATE TABLE IF NOT EXISTS interview_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  shift_id INTEGER REFERENCES shifts(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_at TEXT,
  reviewed_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_shifts_day_key ON shifts(day_key, employee_id);
CREATE INDEX IF NOT EXISTS idx_interview_requests_status ON interview_requests(status, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_role TEXT NOT NULL CHECK (recipient_role IN ('admin','employee')),
  recipient_employee_id INTEGER REFERENCES employees(id),
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_role,recipient_employee_id,read_at,id);
