CREATE TABLE default_assignments_new (
 id TEXT PRIMARY KEY, employee_id TEXT REFERENCES employees(id), vehicle_id TEXT NOT NULL REFERENCES vehicles(id),
 trailer_id TEXT REFERENCES trailers(id), approved_capacity_kg INTEGER CHECK(approved_capacity_kg > 0),
 starts_at INTEGER NOT NULL, ends_at INTEGER,
 driver_deleted INTEGER NOT NULL DEFAULT 0 CHECK(driver_deleted IN (0,1)),
 CHECK(ends_at IS NULL OR ends_at > starts_at),
 CHECK(employee_id IS NOT NULL OR trailer_id IS NOT NULL OR ends_at IS NOT NULL),
 CHECK(driver_deleted=0 OR (employee_id IS NULL AND ends_at IS NOT NULL))
);
INSERT INTO default_assignments_new
 SELECT *, CASE WHEN employee_id IS NULL THEN 1 ELSE 0 END FROM default_assignments;
DROP TABLE default_assignments;
ALTER TABLE default_assignments_new RENAME TO default_assignments;
CREATE UNIQUE INDEX assignment_current_driver ON default_assignments(employee_id) WHERE ends_at IS NULL;
CREATE UNIQUE INDEX assignment_current_vehicle ON default_assignments(vehicle_id) WHERE ends_at IS NULL;
CREATE UNIQUE INDEX assignment_current_trailer ON default_assignments(trailer_id) WHERE ends_at IS NULL AND trailer_id IS NOT NULL;
