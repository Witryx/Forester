ALTER TABLE default_assignments ADD COLUMN driver_deleted BIGINT NOT NULL DEFAULT 0 CHECK(driver_deleted IN (0,1));
UPDATE default_assignments SET driver_deleted=1 WHERE employee_id IS NULL;
ALTER TABLE default_assignments DROP CONSTRAINT assignment_open_driver_required;
ALTER TABLE default_assignments ADD CONSTRAINT assignment_open_parts_required
  CHECK(employee_id IS NOT NULL OR trailer_id IS NOT NULL OR ends_at IS NOT NULL);
ALTER TABLE default_assignments ADD CONSTRAINT assignment_deleted_driver_history
  CHECK(driver_deleted=0 OR (employee_id IS NULL AND ends_at IS NOT NULL));
