CREATE TABLE IF NOT EXISTS employee_access_state (
  employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
  day_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','forced_out','pending')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_employee_access_state_day_status ON employee_access_state(day_key,status);
