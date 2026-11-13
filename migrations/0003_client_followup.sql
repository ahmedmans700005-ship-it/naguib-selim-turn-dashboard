ALTER TABLE shifts ADD COLUMN received_at TEXT;
CREATE INDEX IF NOT EXISTS idx_shifts_queue ON shifts(resolved_at, received_at, started_at, id);
CREATE INDEX IF NOT EXISTS idx_shifts_pending_client ON shifts(employee_id, resolved_at, received_at);
