import type { Express, Request, RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { audit, type Store, type Row } from './store.js';
import { DomainError } from './errors.js';
import { removeAccount } from './accounts.js';
import type { Assignment, Availability, DriverRig, Fleet } from '../shared/types.js';

const name = z.string().trim().min(1).max(80);
const note = z.string().trim().max(2000).default('');
const version = z.number().int().positive();
const positive = z.number().int().positive().max(200000).nullable();
const activeReservation =
  "CASE WHEN o.status='in_progress' THEN COALESCE(o.actual_start,r.starts_at) ELSE r.starts_at END<=? AND (r.ends_at>? OR o.status='in_progress')";
const currentAssignment =
  'a.driver_deleted=0 AND a.starts_at<=? AND (a.ends_at IS NULL OR a.ends_at>?)';
type AssignmentKey = 'employee_id' | 'vehicle_id' | 'trailer_id';
type FleetRoute = 'drivers' | 'vehicles' | 'trailers';
const assignmentResource = z.string().min(1).nullable();
const driverInput = z.object({
  firstName: name,
  lastName: name,
  phone: z
    .string()
    .trim()
    .max(30)
    .regex(/^[+\d\s().-]*$/, 'Zkontrolujte telefonní číslo.')
    .default(''),
  email: z
    .union([z.email().max(254), z.literal('')])
    .nullable()
    .default(null),
  status: z.enum(['available', 'vacation', 'sick', 'off_duty', 'inactive']),
  note,
});
const equipmentInput = z.object({
  plate: z
    .string()
    .trim()
    .toUpperCase()
    .min(3)
    .max(20)
    .transform((v) => v.replace(/\s+/g, ' ')),
  manufacturer: name,
  model: name,
  year: z
    .number()
    .int()
    .min(1950)
    .max(new Date().getFullYear() + 1)
    .nullable(),
  capacityKg: positive,
  kind: z.enum(['timber', 'universal', 'other']),
  status: z.enum(['available', 'service', 'out_of_service', 'inactive']),
  note,
});
const photo = z
  .string()
  .max(700000)
  .refine((value) => {
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match) return false;
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length > 500000 || bytes.length < 12) return false;
    return match[1] === 'jpeg'
      ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      : match[1] === 'png'
        ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  }, 'Fotografie musí být JPG, PNG nebo WebP do 500 kB.');
const vehicleInput = equipmentInput.extend({
  vin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^$|^[A-HJ-NPR-Z0-9]{17}$/, 'VIN musí mít 17 platných znaků.')
    .nullable(),
  odometerKm: z.number().int().min(0).max(10000000).nullable(),
  crane: z.boolean(),
  photos: z.array(photo).max(4),
});

async function nextCode(db: Store) {
  const highest = (await db.prepare('SELECT code FROM employees').all()).reduce((max, row) => {
    const match = /^ZAM-(\d+)$/.exec(String(row.code));
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `ZAM-${String(highest + 1).padStart(3, '0')}`;
}

export async function getDriverRig(db: Store, employeeId: string): Promise<DriverRig | null> {
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT v.id AS vehicle_id,v.plate AS vehicle_plate,v.manufacturer AS vehicle_manufacturer,v.model AS vehicle_model,
            t.id AS trailer_id,t.plate AS trailer_plate,t.manufacturer AS trailer_manufacturer,t.model AS trailer_model
     FROM default_assignments a
     JOIN employees e ON e.id=a.employee_id AND e.active=1 AND e.archived_at IS NULL
     JOIN vehicles v ON v.id=a.vehicle_id AND v.archived_at IS NULL
     LEFT JOIN trailers t ON t.id=a.trailer_id AND t.archived_at IS NULL
     WHERE a.employee_id=? AND ${currentAssignment}
     ORDER BY a.starts_at DESC LIMIT 1`,
    )
    .get(employeeId, now, now);
  if (!row) return null;
  return {
    vehicle: {
      id: String(row.vehicle_id),
      plate: String(row.vehicle_plate),
      manufacturer: String(row.vehicle_manufacturer),
      model: String(row.vehicle_model),
    },
    trailer:
      row.trailer_id === null
        ? null
        : {
            id: String(row.trailer_id),
            plate: String(row.trailer_plate),
            manufacturer: String(row.trailer_manufacturer),
            model: String(row.trailer_model),
          },
  };
}

export async function getFleet(
  db: Store,
  selected?: { table: 'employees' | 'vehicles' | 'trailers'; id: string },
): Promise<Fleet> {
  // Read one consistent snapshot, including assignments and the availability at this instant.
  const now = Date.now();
  async function records(table: 'employees' | 'vehicles' | 'trailers', order: string) {
    const sql = `SELECT * FROM ${table} WHERE archived_at IS NULL`;
    if (!selected) return db.prepare(`${sql} ORDER BY ${order}`).all();
    return selected.table === table ? db.prepare(`${sql} AND id=?`).all(selected.id) : [];
  }
  const drivers = await records('employees', 'last_name,first_name');
  const vehicles = await records('vehicles', 'plate');
  const trailers = await records('trailers', 'plate');
  const assignments = await db
    .prepare(`SELECT a.* FROM default_assignments a WHERE ${currentAssignment}`)
    .all(now, now);
  const absences = await db
    .prepare('SELECT * FROM absences WHERE starts_at<=? AND ends_at>?')
    .all(now, now);
  const downtimes = await db
    .prepare('SELECT * FROM downtimes WHERE starts_at<=? AND (ends_at IS NULL OR ends_at>?)')
    .all(now, now);
  const reservations = await db
    .prepare(
      `SELECT r.employee_id,r.vehicle_id,r.trailer_id,o.employee_id AS driver_id
       FROM reservations r JOIN orders o ON o.id=r.order_id WHERE ${activeReservation}`,
    )
    .all(now, now);
  function availability(row: Row, key: string): Availability {
    if (!row.active) return 'inactive';
    if (row.status !== 'available') return row.status as Availability;
    const block = (key === 'employee_id' ? absences : downtimes).find(
      (item) => item[key] === row.id,
    );
    if (block) return block.kind as Availability;
    if (reservations.some((item) => item[key] === row.id)) return 'busy';
    return assignments.some((item) => item[key] === row.id) ? 'assigned' : 'available';
  }
  return {
    drivers: drivers.map((row) => ({ ...row, availability: availability(row, 'employee_id') })),
    vehicles: vehicles.map(({ photos_json, photo_key: _legacyPhoto, ...row }) => ({
      ...row,
      photo_count: (JSON.parse(String(photos_json)) as string[]).length,
      availability: availability(row, 'vehicle_id'),
    })),
    trailers: trailers.map((row) => ({ ...row, availability: availability(row, 'trailer_id') })),
    assignments,
    equipmentReservations: reservations
      .filter(({ vehicle_id, trailer_id }) => vehicle_id || trailer_id)
      .map(({ vehicle_id, trailer_id, driver_id }) => ({ vehicle_id, trailer_id, driver_id })),
    fetchedAt: now,
  } as unknown as Fleet;
}

export function registerFleet(
  app: Express,
  db: Store,
  dispatcher: RequestHandler,
  reauthorize: (req: Request, admin?: boolean) => Promise<void>,
) {
  async function requireItemAccess(req: Request, route: FleetRoute, id: string) {
    if (req.user.role === 'dispatcher') return;
    if (route === 'drivers') throw new DomainError(403, 'Tato část je dostupná pouze dispečerovi.');
    await reauthorize(req);
    const rig = req.user.employee_id && (await getDriverRig(db, req.user.employee_id));
    const equipment = rig && (route === 'vehicles' ? rig.vehicle : rig.trailer);
    if (!equipment || equipment.id !== id)
      throw new DomainError(403, 'Přístup máte k technice ze své aktuální soupravy.');
  }

  const snapshot = () => db.transaction(() => getFleet(db));
  app.get('/api/fleet', dispatcher, async (_req, res) => res.json(await snapshot()));
  app.get('/api/drivers', dispatcher, async (_req, res) => res.json((await snapshot()).drivers));
  app.get('/api/vehicles', dispatcher, async (_req, res) => res.json((await snapshot()).vehicles));
  app.get('/api/trailers', dispatcher, async (_req, res) => res.json((await snapshot()).trailers));
  for (const [route, table, key] of [
    ['drivers', 'employees', 'employee_id'],
    ['vehicles', 'vehicles', 'vehicle_id'],
    ['trailers', 'trailers', 'trailer_id'],
  ] as const) {
    app.get(`/api/${route}/:id`, async (req, res) => {
      const id = String(req.params.id);
      const result = await db.transaction(async () => {
        await requireItemAccess(req, route, id);
        const fleet = await getFleet(db, { table, id });
        const row = fleet[route].find((item) => item.id === id);
        if (!row) throw new DomainError(404, 'Záznam nebyl nalezen.');
        const history =
          req.user.role === 'dispatcher'
            ? await db
                .prepare(
                  `SELECT a.*,e.first_name,e.last_name,v.plate,t.plate AS trailer_plate
               FROM default_assignments a LEFT JOIN employees e ON e.id=a.employee_id
               JOIN vehicles v ON v.id=a.vehicle_id LEFT JOIN trailers t ON t.id=a.trailer_id
               WHERE a.${key}=? ORDER BY a.starts_at DESC LIMIT 20`,
                )
                .all(id)
            : [];
        const photos =
          table === 'vehicles'
            ? JSON.parse(
                String(
                  (await db.prepare('SELECT photos_json FROM vehicles WHERE id=?').get(id))!
                    .photos_json,
                ),
              )
            : undefined;
        return { ...row, history, ...(photos && { photos }) };
      });
      res.json(result);
    });
    app.post(`/api/${route}`, dispatcher, async (req, res) => {
      const input = (
        route === 'drivers' ? driverInput : route === 'vehicles' ? vehicleInput : equipmentInput
      ).parse(req.body);
      const id = randomUUID();
      await db.transaction(async () => {
        await reauthorize(req, true);
        await write(table, id, input, false);
        await record(req, `${route}.created`, table, id, null);
      });
      res.status(201).json({ id });
    });
    app.patch(`/api/${route}/:id`, async (req, res) => {
      const id = String(req.params.id);
      await db.transaction(async () => {
        if (req.user.role === 'dispatcher') await reauthorize(req, true);
        await requireItemAccess(req, route, id);
        const input = (
          route === 'drivers' ? driverInput : route === 'vehicles' ? vehicleInput : equipmentInput
        ).parse(req.body);
        const expected = version.parse(req.body.version);
        if (req.user.role === 'driver' && input.status === 'inactive')
          throw new DomainError(403, 'Vyřazení techniky z evidence provádí dispečer.');
        const old = await db
          .prepare(`SELECT * FROM ${table} WHERE id=? AND archived_at IS NULL`)
          .get(id);
        if (!old) throw new DomainError(404, 'Záznam nebyl nalezen.');
        if (old.version !== expected)
          throw new DomainError(
            409,
            'Záznam se mezitím změnil. Zavřete formulář a načtěte aktuální stav.',
          );
        await write(table, String(old.id), input, true);
        if (input.status === 'inactive') {
          await endAssignments(key, String(old.id));
          if (table === 'employees') {
            await db
              .prepare(
                "DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE employee_id=? AND role='driver')",
              )
              .run(old.id);
            await db
              .prepare(
                "UPDATE users SET active=0,session_version=session_version+1,version=version+1 WHERE employee_id=? AND role='driver'",
              )
              .run(old.id);
          }
        }
        await record(req, `${route}.updated`, table, String(old.id), old);
      });
      res.json({ ok: true });
    });
  }
  app.delete('/api/drivers/:id', dispatcher, async (req, res) => {
    const { version: expected } = z.object({ version }).parse(req.body);
    const id = String(req.params.id);
    await db.transaction(async () => {
      await reauthorize(req, true);
      const driver = await db
        .prepare('SELECT version FROM employees WHERE id=? AND archived_at IS NULL')
        .get(id);
      if (!driver) throw new DomainError(404, 'Řidič nebyl nalezen.');
      if (driver.version !== expected)
        throw new DomainError(409, 'Řidič se mezitím změnil. Načtěte aktuální stav.');
      const account = await db.prepare('SELECT id FROM users WHERE employee_id=?').get(id);
      if (account) {
        await removeAccount(db, String(account.id));
        await db.prepare('DELETE FROM notifications WHERE recipient_id=?').run(account.id);
        await audit(
          db,
          req.user,
          'user.deleted',
          'user',
          String(account.id),
          null,
          null,
          req.correlationId,
        );
      }

      await endAssignments('employee_id', id);
      await db
        .prepare(
          'UPDATE default_assignments SET employee_id=NULL, driver_deleted=1 WHERE employee_id=?',
        )
        .run(id);
      await db.prepare('DELETE FROM absences WHERE employee_id=?').run(id);
      await db.prepare('UPDATE fuel_records SET employee_id=NULL WHERE employee_id=?').run(id);

      // A running transport still holds its equipment. Future transports return to planning.
      await db
        .prepare(
          `DELETE FROM reservations WHERE employee_id=? OR order_id IN (
           SELECT id FROM orders WHERE employee_id=? AND status<>'in_progress')`,
        )
        .run(id, id);
      const planned = await db
        .prepare("SELECT id FROM orders WHERE employee_id=? AND status='planned'")
        .all(id);
      const now = Date.now();
      for (const order of planned) {
        await db
          .prepare("INSERT INTO order_status_events VALUES (?,?,'planned','waiting',?,?)")
          .run(randomUUID(), order.id, req.user.id, now);
        await db
          .prepare('DELETE FROM outbox_events WHERE (dedup_key=? OR dedup_key LIKE ?) AND processed_at IS NULL')
          .run(`order.assigned:${order.id}`, `order.assigned:${order.id}:%`);
      }
      await db
        .prepare(
          `UPDATE orders SET employee_id=NULL, vehicle_id=NULL, trailer_id=NULL,
           status='waiting', needs_replanning=1, version=version+1 WHERE employee_id=? AND status='planned'`,
        )
        .run(id);
      await db
        .prepare(
          `UPDATE orders SET employee_id=NULL, version=version+1,
           needs_replanning=CASE WHEN status='in_progress' THEN 1 ELSE needs_replanning END WHERE employee_id=?`,
        )
        .run(id);

      await db.prepare('DELETE FROM employees WHERE id=?').run(id);
      await audit(db, req.user, 'drivers.deleted', 'employees', id, null, null, req.correlationId);
    });
    res.json({ ok: true });
  });
  app.get('/api/vehicles/:id/photos/:index', async (req, res) => {
    const id = String(req.params.id);
    const readPhoto = () =>
      db.prepare('SELECT photos_json FROM vehicles WHERE id=? AND archived_at IS NULL').get(id);
    const row =
      req.user.role === 'dispatcher'
        ? await readPhoto()
        : await db.transaction(async () => {
            await requireItemAccess(req, 'vehicles', id);
            return readPhoto();
          });
    const index = /^\d$/.test(String(req.params.index)) ? Number(req.params.index) : -1;
    const data = row ? (JSON.parse(String(row.photos_json)) as string[])[index] : undefined;
    if (!data) throw new DomainError(404, 'Fotografie nebyla nalezena.');
    const [header, encoded] = data.split(',');
    res.type(header.slice(5, header.indexOf(';'))).send(Buffer.from(encoded, 'base64'));
  });
  app.put('/api/drivers/:id/assignment', dispatcher, async (req, res) => {
    const input = z
      .object({
        vehicleId: assignmentResource,
        trailerId: assignmentResource,
        version,
        vehicleVersion: version.optional(),
      })
      .refine((v) => v.vehicleId || !v.trailerId, 'Návěs lze přiřadit pouze společně s tahačem.')
      .parse(req.body);
    await db.transaction(async () => {
      await reauthorize(req, true);
      const employeeId = String(req.params.id);
      await checkDriverVersion(employeeId, input.version);
      if (input.vehicleId && input.vehicleVersion !== undefined)
        await checkVehicleVersion(input.vehicleId, input.vehicleVersion);
      const previous = await openAssignment('employee_id', employeeId);
      const target = input.vehicleId && (await openAssignment('vehicle_id', input.vehicleId));
      const driverless = target && target.employee_id === null ? target : undefined;
      await changeAssignment(
        req,
        employeeId,
        input.vehicleId,
        input.trailerId,
        previous,
        driverless,
      );
    });
    res.json({ ok: true });
  });
  app.put('/api/vehicles/:id/assignment', dispatcher, async (req, res) => {
    const input = z.object({ trailerId: assignmentResource, version }).parse(req.body);
    const vehicleId = String(req.params.id);
    await db.transaction(async () => {
      await reauthorize(req, true);
      await checkVehicleVersion(vehicleId, input.version);
      const previous = await openAssignment('vehicle_id', vehicleId);
      if (previous && previous.employee_id !== null)
        throw new DomainError(409, 'Tahač má přiřazeného řidiče. Upravte přiřazení u řidiče.');
      await changeAssignment(
        req,
        null,
        input.trailerId ? vehicleId : null,
        input.trailerId,
        previous,
      );
    });
    res.json({ ok: true });
  });
  app.put('/api/vehicles/:id/assignment/driver', dispatcher, async (req, res) => {
    const input = z
      .union([
        z.object({ driverId: z.null(), version }),
        z.object({ driverId: z.string().min(1), driverVersion: version, version }),
      ])
      .parse(req.body);
    const vehicleId = String(req.params.id);
    await db.transaction(async () => {
      await reauthorize(req, true);
      await checkVehicleVersion(vehicleId, input.version);
      const current = await openAssignment('vehicle_id', vehicleId);
      if (!current) throw new DomainError(404, 'Souprava nebyla nalezena.');
      if (current.employee_id === input.driverId) return;

      const trailerId = current.trailer_id === null ? null : String(current.trailer_id);
      const closing = [current];
      let previousRig: Row | undefined;
      if (input.driverId !== null) {
        await checkDriverVersion(input.driverId, input.driverVersion);
        previousRig = await openAssignment('employee_id', input.driverId);
        if (previousRig) closing.push(previousRig);
        await assertAssignmentAvailable(input.driverId, vehicleId, trailerId, closing);
      }

      const startsAt = await closeAssignments(closing);
      const next =
        input.driverId || trailerId
          ? await insertAssignment(
              input.driverId,
              vehicleId,
              trailerId,
              startsAt,
              current.approved_capacity_kg,
            )
          : null;
      await audit(
        db,
        req.user,
        'assignment.updated',
        'vehicle',
        vehicleId,
        current,
        next,
        req.correlationId,
      );

      if (previousRig) {
        const previousVehicleId = String(previousRig.vehicle_id);
        const driverless = previousRig.trailer_id
          ? await insertAssignment(
              null,
              previousVehicleId,
              String(previousRig.trailer_id),
              startsAt,
              previousRig.approved_capacity_kg,
            )
          : null;
        await audit(
          db,
          req.user,
          'assignment.updated',
          'vehicle',
          previousVehicleId,
          previousRig,
          driverless,
          req.correlationId,
        );
      }
    });
    res.json({ ok: true });
  });

  function openAssignment(key: AssignmentKey, id: string) {
    return db
      .prepare(`SELECT * FROM default_assignments WHERE ${key}=? AND ends_at IS NULL`)
      .get(id);
  }

  async function checkDriverVersion(id: string, expected: number) {
    const driver = await db
      .prepare('SELECT version FROM employees WHERE id=? AND archived_at IS NULL')
      .get(id);
    if (!driver) throw new DomainError(404, 'Řidič nebyl nalezen.');
    if (driver.version !== expected)
      throw new DomainError(409, 'Souprava nebo řidič se mezitím změnili. Načtěte aktuální stav.');
  }

  async function checkVehicleVersion(id: string, expected: number) {
    const vehicle = await db
      .prepare('SELECT version FROM vehicles WHERE id=? AND archived_at IS NULL')
      .get(id);
    if (!vehicle) throw new DomainError(404, 'Tahač nebyl nalezen.');
    if (vehicle.version !== expected)
      throw new DomainError(
        409,
        'Tahač nebo jeho souprava se mezitím změnily. Načtěte aktuální stav.',
      );
  }

  async function changeAssignment(
    req: Request,
    employeeId: string | null,
    vehicleId: string | null,
    trailerId: string | null,
    previous: Row | undefined,
    driverless?: Row,
  ) {
    if (
      (previous?.vehicle_id ?? null) === vehicleId &&
      (previous?.trailer_id ?? null) === trailerId
    )
      return;
    const closing = [previous, driverless].filter((row) => row !== undefined);
    if (vehicleId) await assertAssignmentAvailable(employeeId, vehicleId, trailerId, closing);
    const startsAt = await closeAssignments(closing);
    const next = vehicleId
      ? await insertAssignment(employeeId, vehicleId, trailerId, startsAt)
      : null;
    if (!next && employeeId)
      await db.prepare('UPDATE employees SET version=version+1 WHERE id=?').run(employeeId);
    await audit(
      db,
      req.user,
      'assignment.updated',
      employeeId ? 'employee' : 'vehicle',
      employeeId ?? String(vehicleId ?? previous?.vehicle_id),
      previous ?? driverless ?? null,
      next,
      req.correlationId,
    );
  }

  async function assertAssignmentAvailable(
    employeeId: string | null,
    vehicleId: string,
    trailerId: string | null,
    closing: Row[],
  ) {
    const now = Date.now();
    for (const [table, id, key] of [
      ['employees', employeeId, 'employee_id'],
      ['vehicles', vehicleId, 'vehicle_id'],
      ['trailers', trailerId, 'trailer_id'],
    ] as const) {
      if (!id) continue;
      const row = await db
        .prepare(`SELECT active,status FROM ${table} WHERE id=? AND archived_at IS NULL`)
        .get(id);
      if (!row?.active || row.status !== 'available')
        throw new DomainError(422, 'Pro přiřazení musí být vybraný řidič i technika dostupní.');
      const blocked =
        table === 'employees'
          ? await db
              .prepare('SELECT id FROM absences WHERE employee_id=? AND starts_at<=? AND ends_at>?')
              .get(id, now, now)
          : await db
              .prepare(
                `SELECT id FROM downtimes WHERE ${key}=? AND starts_at<=? AND (ends_at IS NULL OR ends_at>?)`,
              )
              .get(id, now, now);
      if (blocked)
        throw new DomainError(
          422,
          'Řidič nebo technika mají právě evidovanou nepřítomnost nebo odstávku.',
        );
      if (table === 'employees') continue;
      const occupied = await openAssignment(key, id);
      if (occupied && !closing.some((item) => item.id === occupied.id))
        throw new DomainError(409, 'Technika už patří do jiné soupravy. Nejprve ji uvolněte.');
      if (
        await db
          .prepare(
            `SELECT r.id FROM reservations r JOIN orders o ON o.id=r.order_id
           WHERE r.${key}=? AND ${activeReservation}
           AND (o.employee_id IS NULL OR o.employee_id<>COALESCE(?,''))`,
          )
          .get(id, now, now, employeeId)
      )
        throw new DomainError(409, 'Technika je právě rezervovaná na přepravě.');
    }
  }

  async function insertAssignment(
    employeeId: string | null,
    vehicleId: string,
    trailerId: string | null,
    startsAt: number,
    approvedCapacityKg: unknown = null,
  ): Promise<Assignment & { approved_capacity_kg: unknown }> {
    const next = {
      id: randomUUID(),
      employee_id: employeeId,
      vehicle_id: vehicleId,
      trailer_id: trailerId,
      starts_at: startsAt,
      ends_at: null,
      approved_capacity_kg: approvedCapacityKg,
    };
    await db
      .prepare(
        'INSERT INTO default_assignments (id,employee_id,vehicle_id,trailer_id,starts_at,approved_capacity_kg) VALUES (?,?,?,?,?,?)',
      )
      .run(next.id, employeeId, vehicleId, trailerId, startsAt, approvedCapacityKg);
    await db.prepare('UPDATE vehicles SET version=version+1 WHERE id=?').run(vehicleId);
    if (trailerId)
      await db.prepare('UPDATE trailers SET version=version+1 WHERE id=?').run(trailerId);
    if (employeeId)
      await db.prepare('UPDATE employees SET version=version+1 WHERE id=?').run(employeeId);
    return next;
  }

  async function endAssignments(key: AssignmentKey, id: string) {
    const rows = await db
      .prepare(`SELECT * FROM default_assignments WHERE ${key}=? AND ends_at IS NULL`)
      .all(id);
    await closeAssignments(rows);
  }

  async function closeAssignments(rows: Row[]) {
    const at = Math.max(Date.now(), ...rows.map((row) => Number(row.starts_at) + 1));
    for (const row of rows) {
      await db.prepare('UPDATE default_assignments SET ends_at=? WHERE id=?').run(at, row.id);
      // Related editors must detect assignment changes too.
      if (row.employee_id)
        await db.prepare('UPDATE employees SET version=version+1 WHERE id=?').run(row.employee_id);
      await db.prepare('UPDATE vehicles SET version=version+1 WHERE id=?').run(row.vehicle_id);
      if (row.trailer_id)
        await db.prepare('UPDATE trailers SET version=version+1 WHERE id=?').run(row.trailer_id);
    }
    return at;
  }
  async function record(
    req: Request,
    action: string,
    table: string,
    id: string,
    before: Row | null,
  ) {
    const strip = (row: Row | null) =>
      row && {
        ...Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'photos_json')),
        ...(typeof row.photos_json === 'string' && {
          photo_count: (JSON.parse(row.photos_json) as string[]).length,
        }),
      };
    const after = (await db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id))!;
    await audit(db, req.user, action, table, id, strip(before), strip(after), req.correlationId);
  }
  async function write(table: string, id: string, input: unknown, updating: boolean) {
    let values: Record<string, unknown>;
    if (table === 'employees') {
      const data = input as z.infer<typeof driverInput>;
      values = {
        first_name: data.firstName,
        last_name: data.lastName,
        phone: data.phone,
        email: data.email || null,
        status: data.status,
        active: +(data.status !== 'inactive'),
        note: data.note,
      };
      if (!updating) values.code = await nextCode(db);
    } else {
      const data = input as z.infer<typeof vehicleInput>;
      values = {
        plate: data.plate,
        manufacturer: data.manufacturer,
        model: data.model,
        year: data.year,
        capacity_kg: data.capacityKg,
        kind: data.kind,
        status: data.status,
        active: +(data.status !== 'inactive'),
        note: data.note,
      };
      // Plates are unique across the whole fleet, ignoring spaces and case.
      for (const other of ['vehicles', 'trailers']) {
        const duplicate = await db
          .prepare(`SELECT id FROM ${other} WHERE REPLACE(UPPER(plate),' ','')=? AND id<>?`)
          .get(data.plate.replaceAll(' ', ''), id);
        if (duplicate)
          throw new DomainError(409, 'Tato registrační značka již ve vozovém parku existuje.');
      }
      if (table === 'vehicles')
        Object.assign(values, {
          vin: data.vin || null,
          odometer_km: data.odometerKm,
          crane: +data.crane,
          photos_json: JSON.stringify(data.photos),
        });
    }
    const columns = Object.keys(values);
    if (updating)
      await db
        .prepare(
          `UPDATE ${table} SET ${columns.map((key) => `${key}=?`).join(',')},version=version+1 WHERE id=?`,
        )
        .run(...Object.values(values), id);
    else
      await db
        .prepare(
          `INSERT INTO ${table} (id,${columns.join(',')}) VALUES (${['?', ...columns.map(() => '?')].join(',')})`,
        )
        .run(id, ...Object.values(values));
  }
}
