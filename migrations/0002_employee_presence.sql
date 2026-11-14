CREATE TABLE IF NOT EXISTS employee_presence (
 employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
 last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_employee_presence_last_seen ON employee_presence(last_seen);
