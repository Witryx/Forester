-- Preserve equipment and completed transport history when the driver's profile is removed.
CREATE TABLE default_assignments_new (
 id TEXT PRIMARY KEY, employee_id TEXT REFERENCES employees(id), vehicle_id TEXT NOT NULL REFERENCES vehicles(id),
 trailer_id TEXT REFERENCES trailers(id), approved_capacity_kg INTEGER CHECK(approved_capacity_kg > 0),
 starts_at INTEGER NOT NULL, ends_at INTEGER, CHECK(ends_at IS NULL OR ends_at > starts_at),
 CHECK(employee_id IS NOT NULL OR ends_at IS NOT NULL)
);
INSERT INTO default_assignments_new SELECT * FROM default_assignments;
DROP TABLE default_assignments;
ALTER TABLE default_assignments_new RENAME TO default_assignments;
CREATE UNIQUE INDEX assignment_current_driver ON default_assignments(employee_id) WHERE ends_at IS NULL;
CREATE UNIQUE INDEX assignment_current_vehicle ON default_assignments(vehicle_id) WHERE ends_at IS NULL;
CREATE UNIQUE INDEX assignment_current_trailer ON default_assignments(trailer_id) WHERE ends_at IS NULL AND trailer_id IS NOT NULL;

CREATE TABLE orders_new (
 id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, customer_id TEXT REFERENCES customers(id), pickup TEXT NOT NULL, delivery TEXT NOT NULL,
 starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, actual_start INTEGER, actual_end INTEGER,
 status TEXT NOT NULL CHECK(status IN ('waiting','planned','in_progress','completed','cancelled')),
 employee_id TEXT REFERENCES employees(id), vehicle_id TEXT REFERENCES vehicles(id), trailer_id TEXT REFERENCES trailers(id),
 material TEXT NOT NULL DEFAULT 'timber', weight_kg INTEGER CHECK(weight_kg > 0), volume_milli INTEGER CHECK(volume_milli >= 0),
 requires_crane INTEGER NOT NULL DEFAULT 0, requires_trailer INTEGER NOT NULL DEFAULT 0,
 approved_capacity_kg INTEGER CHECK(approved_capacity_kg > 0), price_cents INTEGER CHECK(price_cents >= 0),
 note TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'dispatcher', approved_by TEXT REFERENCES users(id),
 harvest_id TEXT REFERENCES harvests(id), needs_replanning INTEGER NOT NULL DEFAULT 0, archived_at INTEGER, version INTEGER NOT NULL DEFAULT 1,
 CHECK(ends_at > starts_at),
 CHECK(status IN ('waiting','cancelled') OR (vehicle_id IS NOT NULL AND (
  employee_id IS NOT NULL OR status='completed' OR (status='in_progress' AND needs_replanning=1)
 ))),
 CHECK(status IN ('waiting','cancelled') OR requires_trailer = 0 OR trailer_id IS NOT NULL)
);
INSERT INTO orders_new SELECT * FROM orders;
DROP TRIGGER reservation_consistency;
DROP TABLE orders;
ALTER TABLE orders_new RENAME TO orders;
CREATE INDEX orders_interval ON orders(starts_at, ends_at);
CREATE INDEX orders_employee ON orders(employee_id, starts_at);
CREATE TRIGGER reservation_consistency BEFORE INSERT ON reservations BEGIN
 SELECT RAISE(ABORT,'reservation_mismatch') WHERE NOT EXISTS (
  SELECT 1 FROM orders o WHERE o.id=NEW.order_id AND o.status IN ('planned','in_progress')
  AND o.starts_at=NEW.starts_at AND o.ends_at=NEW.ends_at
  AND (o.employee_id=NEW.employee_id OR o.vehicle_id=NEW.vehicle_id OR o.trailer_id=NEW.trailer_id)
 );
END;
CREATE TRIGGER orders_reserved_fields BEFORE UPDATE OF starts_at,ends_at,employee_id,vehicle_id,trailer_id,status ON orders
WHEN EXISTS (SELECT 1 FROM reservations WHERE order_id=OLD.id)
 AND (NEW.starts_at != OLD.starts_at OR NEW.ends_at != OLD.ends_at
  OR (NEW.employee_id IS NOT OLD.employee_id AND NOT (
   OLD.status='in_progress' AND NEW.status='in_progress' AND NEW.employee_id IS NULL AND NEW.needs_replanning=1
   AND NOT EXISTS (SELECT 1 FROM reservations WHERE order_id=OLD.id AND employee_id IS NOT NULL)
  )) OR NEW.vehicle_id IS NOT OLD.vehicle_id
  OR NEW.trailer_id IS NOT OLD.trailer_id OR NEW.status NOT IN ('planned','in_progress'))
BEGIN SELECT RAISE(ABORT,'order_has_reservations'); END;

CREATE TABLE fuel_records_new (
 id TEXT PRIMARY KEY, vehicle_id TEXT REFERENCES vehicles(id), harvester_id TEXT REFERENCES harvesters(id), event_at INTEGER NOT NULL,
 actor_id TEXT NOT NULL REFERENCES users(id), employee_id TEXT REFERENCES employees(id), liters_milli INTEGER NOT NULL CHECK(liters_milli > 0),
 odometer_km INTEGER CHECK(odometer_km >= 0), meter_milli INTEGER CHECK(meter_milli >= 0), full_tank INTEGER NOT NULL DEFAULT 0,
 price_snapshot_cents INTEGER CHECK(price_snapshot_cents > 0), cost_cents INTEGER CHECK(cost_cents >= 0), harvest_id TEXT REFERENCES harvests(id), invalidated_at INTEGER,
 CHECK((vehicle_id IS NOT NULL)+(harvester_id IS NOT NULL) = 1)
);
INSERT INTO fuel_records_new SELECT * FROM fuel_records;
DROP TABLE fuel_records;
ALTER TABLE fuel_records_new RENAME TO fuel_records;
