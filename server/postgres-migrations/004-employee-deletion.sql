ALTER TABLE default_assignments ALTER COLUMN employee_id DROP NOT NULL;
ALTER TABLE default_assignments ADD CONSTRAINT assignment_open_driver_required
  CHECK(employee_id IS NOT NULL OR ends_at IS NOT NULL);

ALTER TABLE orders DROP CONSTRAINT orders_check1;
ALTER TABLE orders ADD CONSTRAINT orders_required_resources
  CHECK(status IN ('waiting','cancelled') OR (vehicle_id IS NOT NULL AND (
    employee_id IS NOT NULL OR status='completed' OR (status='in_progress' AND needs_replanning=1)
  )));

CREATE OR REPLACE FUNCTION forester_orders_reserved_fields() RETURNS trigger LANGUAGE plpgsql SET search_path = forester, pg_temp AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM reservations WHERE order_id=OLD.id)
 AND (NEW.starts_at<>OLD.starts_at OR NEW.ends_at<>OLD.ends_at
  OR (NEW.employee_id IS DISTINCT FROM OLD.employee_id AND NOT (
   OLD.status='in_progress' AND NEW.status='in_progress' AND NEW.employee_id IS NULL AND NEW.needs_replanning=1
   AND NOT EXISTS (SELECT 1 FROM reservations WHERE order_id=OLD.id AND employee_id IS NOT NULL)
  )) OR NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id
  OR NEW.trailer_id IS DISTINCT FROM OLD.trailer_id OR NEW.status NOT IN ('planned','in_progress'))
 THEN RAISE EXCEPTION 'order_has_reservations'; END IF;
 RETURN NEW;
END;
$$;

ALTER TABLE fuel_records ALTER COLUMN employee_id DROP NOT NULL;
