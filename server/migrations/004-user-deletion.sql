ALTER TABLE users ADD COLUMN deleted_at INTEGER
  CHECK (deleted_at IS NULL OR (active = 0 AND employee_id IS NULL AND password_hash = ''));
