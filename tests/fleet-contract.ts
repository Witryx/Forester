import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Store } from '../server/store';
import type { Fleet, Driver, FleetVehicle } from '../shared/types';

export type HttpFixture = {
  db: Store;
  call: (
    path: string,
    body?: unknown,
    cookie?: string,
    csrf?: string,
    method?: string,
  ) => Promise<Response>;
  login: (
    username?: string,
    password?: string,
  ) => Promise<{ cookie: string; csrf: string; data: { user: { id: string; version: number } } }>;
  close: () => Promise<void>;
};
export const driverBody = {
  firstName: 'Jana',
  lastName: 'Nová',
  phone: '+420 777 111 222',
  email: 'jana@example.test',
  status: 'available',
  note: 'Řidič lesní soupravy',
};
export const vehicleBody = {
  plate: '1AB 2345',
  manufacturer: 'Scania',
  model: 'R 540',
  year: 2022,
  capacityKg: 26000,
  kind: 'timber',
  status: 'available',
  note: '',
  vin: 'YS2R4X20001234567',
  odometerKm: 150000,
  crane: true,
  photos: [] as string[],
};
export const trailerBody = {
  plate: '2AB 3456',
  manufacturer: 'DOLL',
  model: 'Logo 21',
  year: 2021,
  capacityKg: 26000,
  kind: 'timber',
  status: 'available',
  note: '',
};
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

export function fleetContract(label: string, fixture: () => Promise<HttpFixture>) {
  test(`${label}: trvalé smazání řidiče odpojí účet, soupravu a přepravy`, async () => {
    const f = await fixture();
    try {
      const admin = await f.login();
      const write = (path: string, body: unknown, method = 'POST') =>
        f.call(path, body, admin.cookie, admin.csrf, method);
      async function create(path: string, body: unknown) {
        const response = await write(path, body);
        assert.equal(response.status, 201, await response.clone().text());
        return ((await response.json()) as { id: string }).id;
      }
      const driverId = await create('/api/drivers', driverBody);
      const otherDriver = await create('/api/drivers', { ...driverBody, firstName: 'Iva' });
      const vehicleId = await create('/api/vehicles', vehicleBody);
      const trailerId = await create('/api/trailers', trailerBody);
      const accountId = await create('/api/users', {
        username: 'jana.nova',
        displayName: 'Jana Nová',
        role: 'driver',
        employeeId: driverId,
        password: 'TemporaryTest!2026',
      });
      const driver = await f.login('jana.nova', 'TemporaryTest!2026');
      const path = `/api/drivers/${driverId}`;
      const assignment = await write(
        `${path}/assignment`,
        { vehicleId, trailerId, version: 1 },
        'PUT',
      );
      assert.equal(assignment.status, 200, await assignment.text());
      const version = ((await (await f.call(path, undefined, admin.cookie)).json()) as Driver)
        .version;
      assert.equal((await f.call(path, { version }, admin.cookie, '', 'DELETE')).status, 403);
      assert.equal(
        (await f.call(path, { version }, driver.cookie, driver.csrf, 'DELETE')).status,
        403,
      );
      assert.equal((await write(path, { version: version - 1 }, 'DELETE')).status, 409);

      const now = Date.now();
      for (const [status, shift] of [
        ['completed', -2],
        ['in_progress', -1],
        ['planned', 1],
      ] as const) {
        const start = now + shift * 3600000;
        const end = start + 3600000;
        await f.db
          .prepare(
            `INSERT INTO orders (id,number,pickup,delivery,starts_at,ends_at,status,employee_id,vehicle_id,trailer_id)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            status,
            status,
            'Nakládka',
            'Vykládka',
            start,
            end,
            status,
            driverId,
            vehicleId,
            trailerId,
          );
        if (status === 'completed') continue;
        for (const [key, id] of [
          ['employee_id', driverId],
          ['vehicle_id', vehicleId],
          ['trailer_id', trailerId],
        ])
          await f.db
            .prepare(
              `INSERT INTO reservations (id,order_id,${key},starts_at,ends_at) VALUES (?,?,?,?,?)`,
            )
            .run(`${status}-${key}`, status, id, start, end);
      }
      await f.db
        .prepare(
          'INSERT INTO fuel_records (id,vehicle_id,event_at,actor_id,employee_id,liters_milli) VALUES (?,?,?,?,?,?)',
        )
        .run('fuel', vehicleId, now, accountId, driverId, 5000);
      await f.db
        .prepare('INSERT INTO absences VALUES (?,?,?,?,?,?)')
        .run('absence', driverId, 'off_duty', now + 10000, now + 20000, admin.data.user.id);

      const deleted = await write(path, { version }, 'DELETE');
      assert.equal(deleted.status, 200, await deleted.text());
      assert.equal(
        await f.db.prepare('SELECT id FROM employees WHERE id=?').get(driverId),
        undefined,
      );
      assert.equal((await f.call(path, undefined, admin.cookie)).status, 404);
      assert.equal((await write(path, { version }, 'DELETE')).status, 404);
      assert.equal((await f.call('/api/bootstrap', undefined, driver.cookie)).status, 401);
      const users = (await (await f.call('/api/users', undefined, admin.cookie)).json()) as {
        id: string;
      }[];
      assert.ok(!users.some((item) => item.id === accountId));
      assert.equal(
        (await f.db.prepare('SELECT employee_id FROM fuel_records WHERE id=?').get('fuel'))
          ?.employee_id,
        null,
      );
      assert.equal(
        await f.db.prepare('SELECT id FROM absences WHERE id=?').get('absence'),
        undefined,
      );
      const fleet = (await (await f.call('/api/fleet', undefined, admin.cookie)).json()) as Fleet;
      assert.equal(fleet.assignments.length, 0);
      assert.equal(fleet.equipmentReservations.length, 2);
      assert.ok(fleet.equipmentReservations.every((reservation) => reservation.driver_id === null));
      assert.equal(fleet.vehicles[0].availability, 'busy');
      assert.equal(fleet.trailers[0].availability, 'busy');
      assert.equal(
        (
          await write(
            `/api/drivers/${otherDriver}/assignment`,
            { vehicleId, trailerId, version: 1 },
            'PUT',
          )
        ).status,
        409,
      );
      const completed = await f.db.prepare('SELECT * FROM orders WHERE id=?').get('completed');
      assert.equal(completed?.status, 'completed');
      assert.equal(completed?.employee_id, null);
      assert.equal(completed?.vehicle_id, vehicleId);
      const planned = await f.db.prepare('SELECT * FROM orders WHERE id=?').get('planned');
      assert.equal(planned?.status, 'waiting');
      assert.equal(planned?.needs_replanning, 1);
      assert.equal(planned?.vehicle_id, null);
      const running = await f.db.prepare('SELECT * FROM orders WHERE id=?').get('in_progress');
      assert.equal(running?.status, 'in_progress');
      assert.equal(running?.employee_id, null);
      assert.equal(running?.needs_replanning, 1);
      const detail = (await (
        await f.call(`/api/vehicles/${vehicleId}`, undefined, admin.cookie)
      ).json()) as {
        history: { first_name: string | null; ends_at: number | null }[];
      };
      assert.equal(detail.history.length, 1);
      assert.equal(detail.history[0].first_name, null);
      assert.ok(detail.history[0].ends_at);
    } finally {
      await f.close();
    }
  });

  test(`${label}: správa řidičů a techniky, validace, verze a audit`, async () => {
    const f = await fixture();
    try {
      const a = await f.login();
      const create = async (path: string, body: unknown) => {
        const response = await f.call(path, body, a.cookie, a.csrf);
        assert.equal(response.status, 201, await response.clone().text());
        return ((await response.json()) as { id: string }).id;
      };
      const driverId = await create('/api/drivers', driverBody);
      const vehicleId = await create('/api/vehicles', vehicleBody);
      const trailerId = await create('/api/trailers', trailerBody);
      let fleet = (await (await f.call('/api/fleet', undefined, a.cookie)).json()) as Fleet;
      assert.equal(fleet.drivers.find((d) => d.id === driverId)?.availability, 'available');
      assert.equal(fleet.vehicles.find((v) => v.id === vehicleId)?.capacity_kg, 26000);
      const detail = (await (
        await f.call(`/api/drivers/${driverId}`, undefined, a.cookie)
      ).json()) as Driver;
      assert.equal(detail.email, driverBody.email);
      assert.equal(detail.code, 'ZAM-001');
      assert.equal(
        (await f.call('/api/drivers', { ...driverBody, firstName: ' ' }, a.cookie, a.csrf)).status,
        422,
      );
      assert.equal(
        (await f.call('/api/vehicles', { ...vehicleBody, vin: 'bad' }, a.cookie, a.csrf)).status,
        422,
      );
      assert.equal(
        (
          await f.call(
            '/api/vehicles',
            { ...vehicleBody, plate: 'NEW 123', capacityKg: -1 },
            a.cookie,
            a.csrf,
          )
        ).status,
        422,
      );
      assert.equal(
        (await f.call('/api/trailers', { ...trailerBody, plate: '1ab2345' }, a.cookie, a.csrf))
          .status,
        409,
      );
      assert.equal(
        (await f.call('/api/vehicles', { ...vehicleBody, plate: '3AB 4567' }, a.cookie, a.csrf))
          .status,
        409,
        'Duplicate VIN',
      );
      for (const path of ['/api/drivers/missing', '/api/vehicles/missing', '/api/trailers/missing'])
        assert.equal((await f.call(path, undefined, a.cookie)).status, 404);
      const edit = {
        ...driverBody,
        firstName: 'Ivana',
        status: 'vacation',
        version: detail.version,
      };
      assert.equal(
        (await f.call(`/api/drivers/${driverId}`, edit, a.cookie, a.csrf, 'PATCH')).status,
        200,
      );
      assert.equal(
        (
          await f.call(
            `/api/drivers/${driverId}`,
            { ...edit, firstName: 'Přepsáno' },
            a.cookie,
            a.csrf,
            'PATCH',
          )
        ).status,
        409,
      );
      const next = (await (
        await f.call(`/api/drivers/${driverId}`, undefined, a.cookie)
      ).json()) as Driver;
      assert.equal(next.first_name, 'Ivana');
      assert.equal(next.availability, 'vacation');
      assert.equal(
        (
          await f.call(
            `/api/vehicles/${vehicleId}`,
            { ...vehicleBody, status: 'service', version: 1 },
            a.cookie,
            a.csrf,
            'PATCH',
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await f.call(
            `/api/trailers/${trailerId}`,
            { ...trailerBody, status: 'out_of_service', version: 1 },
            a.cookie,
            a.csrf,
            'PATCH',
          )
        ).status,
        200,
      );
      fleet = (await (await f.call('/api/fleet', undefined, a.cookie)).json()) as Fleet;
      assert.equal(fleet.vehicles[0].availability, 'service');
      assert.equal(fleet.trailers[0].availability, 'out_of_service');
      const events = await f.db
        .prepare('SELECT action FROM audit_events WHERE entity_id=?')
        .all(driverId);
      assert.deepEqual(
        events.map((e) => e.action),
        ['drivers.created', 'drivers.updated'],
      );
    } finally {
      await f.close();
    }
  });

  test(`${label}: soupravy jsou výlučné, souběžné změny atomické a historie zachovaná`, async () => {
    const f = await fixture();
    try {
      const a = await f.login();
      const create = async (path: string, body: unknown) =>
        ((await (await f.call(path, body, a.cookie, a.csrf)).json()) as { id: string }).id;
      const first = await create('/api/drivers', driverBody);
      const second = await create('/api/drivers', { ...driverBody, firstName: 'Pavel' });
      const vehicle = await create('/api/vehicles', vehicleBody);
      const trailer = await create('/api/trailers', trailerBody);
      const assign = (
        id: string,
        vehicleId: string | null,
        trailerId: string | null,
        version: number,
      ) =>
        f.call(
          `/api/drivers/${id}/assignment`,
          { vehicleId, trailerId, version },
          a.cookie,
          a.csrf,
          'PUT',
        );
      const results = await Promise.all([
        assign(first, vehicle, trailer, 1),
        assign(second, vehicle, trailer, 1),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      let fleet = (await (await f.call('/api/fleet', undefined, a.cookie)).json()) as Fleet;
      assert.equal(fleet.assignments.length, 1);
      const owner = fleet.assignments[0].employee_id;
      assert.ok(owner);
      const other = owner === first ? second : first;
      const ownerVersion = fleet.drivers.find((d) => d.id === owner)!.version;
      assert.equal(fleet.vehicles[0].availability, 'assigned');
      assert.equal(fleet.trailers[0].availability, 'assigned');
      assert.equal((await assign(owner, null, null, 1)).status, 409, 'stale editor');
      assert.equal((await assign(other, null, trailer, 1)).status, 422, 'trailer requires tractor');
      const otherVehicle = await create('/api/vehicles', {
        ...vehicleBody,
        plate: '3CD 9999',
        vin: null,
      });
      assert.equal(
        (await assign(other, otherVehicle, trailer, 1)).status,
        409,
        'trailer conflict rolls everything back',
      );
      assert.equal(
        (await f.db
          .prepare('SELECT COUNT(*) AS n FROM default_assignments WHERE ends_at IS NULL')
          .get())!.n,
        1,
      );
      assert.equal((await assign(owner, vehicle, null, ownerVersion)).status, 200);
      fleet = (await (await f.call('/api/fleet', undefined, a.cookie)).json()) as Fleet;
      assert.equal(fleet.assignments.length, 1);
      assert.equal(fleet.assignments[0].trailer_id, null);
      assert.equal(fleet.trailers[0].availability, 'available');
      const history = (await (
        await f.call(`/api/drivers/${owner}`, undefined, a.cookie)
      ).json()) as { history: { ends_at: number | null; starts_at: number }[] };
      assert.equal(history.history.length, 2);
      assert(history.history.filter((h) => h.ends_at).every((h) => h.ends_at! > h.starts_at));
      const latest = fleet.drivers.find((d) => d.id === owner)!;
      assert.equal((await assign(owner, null, null, latest.version)).status, 200);
      assert.equal(
        (await f.db
          .prepare('SELECT COUNT(*) AS n FROM default_assignments WHERE ends_at IS NULL')
          .get())!.n,
        0,
      );
      // An inactive driver cannot acquire equipment.
      const now = (await (await f.call('/api/fleet', undefined, a.cookie)).json()) as Fleet;
      const inactive = {
        ...driverBody,
        status: 'inactive',
        version: now.drivers.find((d) => d.id === owner)!.version,
      };
      assert.equal(
        (await f.call(`/api/drivers/${owner}`, inactive, a.cookie, a.csrf, 'PATCH')).status,
        200,
      );
      assert.equal((await assign(owner, vehicle, trailer, inactive.version + 1)).status, 422);
    } finally {
      await f.close();
    }
  });

  test(`${label}: soupravu lze spojit a rozpojit bez řidiče a později přidat řidiče`, async () => {
    const f = await fixture();
    try {
      const admin = await f.login();
      const write = (path: string, body: unknown, method = 'POST') =>
        f.call(path, body, admin.cookie, admin.csrf, method);
      const read = async () =>
        (await (await f.call('/api/fleet', undefined, admin.cookie)).json()) as Fleet;
      async function create(path: string, body: unknown) {
        const response = await write(path, body);
        assert.equal(response.status, 201, await response.clone().text());
        return ((await response.json()) as { id: string }).id;
      }
      const tractor = await create('/api/vehicles', vehicleBody);
      const otherTractor = await create('/api/vehicles', {
        ...vehicleBody,
        plate: '5AB 6789',
        vin: null,
      });
      const trailer = await create('/api/trailers', trailerBody);
      const pair = (vehicle: string, trailerId: string | null, version: number) =>
        write(`/api/vehicles/${vehicle}/assignment`, { version, trailerId }, 'PUT');
      assert.equal(
        (
          await f.call(
            `/api/vehicles/${tractor}/assignment`,
            { version: 1, trailerId: trailer },
            admin.cookie,
            '',
            'PUT',
          )
        ).status,
        403,
      );
      const created = await pair(tractor, trailer, 1);
      assert.equal(created.status, 200, await created.text());
      let fleet = await read();
      assert.equal(fleet.drivers.length, 0);
      assert.equal(fleet.assignments.length, 1);
      assert.deepEqual(
        [
          fleet.assignments[0].employee_id,
          fleet.assignments[0].vehicle_id,
          fleet.assignments[0].trailer_id,
        ],
        [null, tractor, trailer],
      );
      assert.equal(fleet.vehicles.find((item) => item.id === tractor)?.availability, 'assigned');
      assert.equal(fleet.trailers[0].availability, 'assigned');
      assert.equal((await pair(otherTractor, trailer, 1)).status, 409);
      assert.equal((await pair(tractor, null, 1)).status, 409);

      const currentTractorVersion = () =>
        fleet.vehicles.find((item) => item.id === tractor)!.version;
      assert.equal((await pair(tractor, null, currentTractorVersion())).status, 200);
      fleet = await read();
      assert.equal(fleet.assignments.length, 0);
      assert.equal(fleet.trailers[0].availability, 'available');
      assert.equal((await pair(tractor, trailer, currentTractorVersion())).status, 200);
      const employee = await create('/api/drivers', driverBody);
      const assign = (vehicleId: string, vehicleVersion: number) =>
        write(
          `/api/drivers/${employee}/assignment`,
          { vehicleId, trailerId: trailer, version: 1, vehicleVersion },
          'PUT',
        );
      assert.equal((await assign(otherTractor, 1)).status, 409);
      assert.equal((await assign(tractor, currentTractorVersion())).status, 409);
      fleet = await read();
      const assigned = await assign(tractor, currentTractorVersion());
      assert.equal(assigned.status, 200, await assigned.text());
      fleet = await read();
      assert.equal(fleet.assignments.length, 1);
      assert.equal(fleet.assignments[0].employee_id, employee);
      assert.equal(fleet.assignments[0].trailer_id, trailer);
      assert.equal((await pair(tractor, null, currentTractorVersion())).status, 409);
      const detail = (await (
        await f.call(`/api/vehicles/${tractor}`, undefined, admin.cookie)
      ).json()) as {
        history: { employee_id: string | null; ends_at: number | null; driver_deleted: number }[];
      };
      assert.equal(detail.history.length, 3);
      assert.ok(
        detail.history
          .filter((row) => row.employee_id === null)
          .every((row) => row.ends_at && row.driver_deleted === 0),
      );
    } finally {
      await f.close();
    }
  });

  test(`${label}: změna řidiče a odřazení zachová soupravy a historii`, async () => {
    const f = await fixture();
    try {
      const admin = await f.login();
      const write = (path: string, body: unknown, method = 'POST') =>
        f.call(path, body, admin.cookie, admin.csrf, method);
      async function create(path: string, body: unknown) {
        const response = await write(path, body);
        assert.equal(response.status, 201, await response.clone().text());
        return ((await response.json()) as { id: string }).id;
      }
      const first = await create('/api/drivers', driverBody);
      const second = await create('/api/drivers', { ...driverBody, firstName: 'Pavel' });
      const tractor = await create('/api/vehicles', vehicleBody);
      const trailer = await create('/api/trailers', trailerBody);
      const otherTractor = await create('/api/vehicles', {
        ...vehicleBody,
        plate: '5XR 9920',
        vin: null,
      });
      const otherTrailer = await create('/api/trailers', { ...trailerBody, plate: '5XR 9921' });
      const assign = (driver: string, vehicleId: string, trailerId: string | null, version = 1) =>
        write(`/api/drivers/${driver}/assignment`, { vehicleId, trailerId, version }, 'PUT');
      assert.equal((await assign(first, tractor, trailer)).status, 200);
      assert.equal((await assign(second, otherTractor, otherTrailer)).status, 200);

      const now = Date.now();
      await f.db
        .prepare('UPDATE default_assignments SET approved_capacity_kg=? WHERE vehicle_id=?')
        .run(25000, tractor);
      await f.db
        .prepare('UPDATE default_assignments SET approved_capacity_kg=? WHERE vehicle_id=?')
        .run(24000, otherTractor);
      await f.db
        .prepare(
          `INSERT INTO orders (id,number,pickup,delivery,starts_at,ends_at,status,employee_id,vehicle_id,trailer_id)
        VALUES ('future','QA-100','Les','Pila',?,?,'planned',?,?,?)`,
        )
        .run(now + 100000, now + 200000, first, tractor, trailer);
      const route = `/api/vehicles/${tractor}/assignment/driver`;
      const read = async () =>
        (await (await f.call('/api/fleet', undefined, admin.cookie)).json()) as Fleet;
      let fleet = await read();
      const vehicleVersion = (id: string) => fleet.vehicles.find((v) => v.id === id)!.version;
      const driverVersion = (id: string) => fleet.drivers.find((d) => d.id === id)!.version;
      const nextDriver = {
        driverId: second,
        version: vehicleVersion(tractor),
        driverVersion: driverVersion(second),
      };
      assert.equal((await f.call(route, nextDriver, admin.cookie, '', 'PUT')).status, 403);
      assert.equal(
        (await write(route, { ...nextDriver, driverVersion: nextDriver.driverVersion + 1 }, 'PUT'))
          .status,
        409,
      );

      await f.db
        .prepare("INSERT INTO absences VALUES ('transfer-absence',?,'off_duty',?,?,?)")
        .run(second, now - 1000, now + 60000, admin.data.user.id);
      assert.equal((await write(route, nextDriver, 'PUT')).status, 422);
      const unchanged = await read();
      assert.equal(unchanged.assignments.length, 2);
      assert.equal(unchanged.assignments.find((a) => a.vehicle_id === tractor)?.employee_id, first);
      assert.equal(
        unchanged.assignments.find((a) => a.vehicle_id === otherTractor)?.employee_id,
        second,
      );
      await f.db.prepare("DELETE FROM absences WHERE id='transfer-absence'").run();

      const changed = await write(route, nextDriver, 'PUT');
      assert.equal(changed.status, 200, await changed.text());
      assert.equal((await write(route, nextDriver, 'PUT')).status, 409);
      fleet = await read();
      assert.equal(fleet.assignments.length, 2);
      assert.equal(fleet.assignments.find((a) => a.vehicle_id === tractor)?.employee_id, second);
      assert.equal(fleet.assignments.find((a) => a.vehicle_id === tractor)?.trailer_id, trailer);
      assert.equal(fleet.assignments.find((a) => a.vehicle_id === otherTractor)?.employee_id, null);
      assert.equal(
        fleet.assignments.find((a) => a.vehicle_id === otherTractor)?.trailer_id,
        otherTrailer,
      );
      for (const [vehicle, capacity] of [
        [tractor, 25000],
        [otherTractor, 24000],
      ]) {
        const open = await f.db
          .prepare(
            'SELECT approved_capacity_kg FROM default_assignments WHERE vehicle_id=? AND ends_at IS NULL',
          )
          .get(vehicle);
        assert.equal(open?.approved_capacity_kg, capacity);
        const history = await f.db
          .prepare(
            'SELECT ends_at FROM default_assignments WHERE vehicle_id=? AND ends_at IS NOT NULL',
          )
          .all(vehicle);
        assert.equal(history.length, 1);
      }
      assert.equal(
        (await f.db.prepare("SELECT employee_id FROM orders WHERE id='future'").get())?.employee_id,
        first,
      );

      const remove = await write(
        route,
        { driverId: null, version: vehicleVersion(tractor) },
        'PUT',
      );
      assert.equal(remove.status, 200, await remove.text());
      fleet = await read();
      assert.equal(fleet.assignments.find((a) => a.vehicle_id === tractor)?.employee_id, null);
      assert.equal(fleet.assignments.find((a) => a.vehicle_id === tractor)?.trailer_id, trailer);
      assert.equal((await assign(first, tractor, null, driverVersion(first))).status, 200);
      fleet = await read();
      assert.equal(
        (await write(route, { driverId: null, version: vehicleVersion(tractor) }, 'PUT')).status,
        200,
      );
      fleet = await read();
      assert.equal(
        fleet.assignments.some((a) => a.vehicle_id === tractor),
        false,
      );
      assert.equal(fleet.vehicles.find((v) => v.id === tractor)?.availability, 'available');
    } finally {
      await f.close();
    }
  });

  test(`${label}: odstávky a rozpracovaná přeprava mají přednost před volnou technikou`, async () => {
    const f = await fixture();
    try {
      const a = await f.login();
      const create = async (path: string, body: unknown) =>
        ((await (await f.call(path, body, a.cookie, a.csrf)).json()) as { id: string }).id;
      const first = await create('/api/drivers', driverBody);
      const second = await create('/api/drivers', { ...driverBody, firstName: 'Pavel' });
      const vehicle = await create('/api/vehicles', vehicleBody);
      const trailer = await create('/api/trailers', trailerBody);
      const now = Date.now();
      await f.db
        .prepare(
          "INSERT INTO orders (id,number,pickup,delivery,starts_at,ends_at,status,employee_id,vehicle_id,trailer_id) VALUES ('work','QA-1','Les','Pila',?,?,'planned',?,?,?)",
        )
        .run(now - 20000, now - 10000, first, vehicle, trailer);
      for (const [key, id] of [
        ['employee_id', first],
        ['vehicle_id', vehicle],
        ['trailer_id', trailer],
      ]) {
        await f.db
          .prepare(
            `INSERT INTO reservations (id,order_id,${key},starts_at,ends_at) VALUES (?,'work',?,?,?)`,
          )
          .run(`reservation-${key}`, id, now - 20000, now - 10000);
      }
      await f.db.prepare("UPDATE orders SET status='in_progress' WHERE id='work'").run();
      let fleet = (await (await f.call('/api/fleet', undefined, a.cookie)).json()) as Fleet;
      assert.equal(fleet.vehicles[0].availability, 'busy');
      assert.equal(fleet.trailers[0].availability, 'busy');
      assert.equal(fleet.drivers.find((d) => d.id === first)!.availability, 'busy');
      assert.equal(fleet.equipmentReservations.length, 2);
      assert.deepEqual(
        fleet.equipmentReservations.find((reservation) => reservation.vehicle_id === vehicle),
        { vehicle_id: vehicle, trailer_id: null, driver_id: first },
      );
      assert.deepEqual(
        fleet.equipmentReservations.find((reservation) => reservation.trailer_id === trailer),
        { vehicle_id: null, trailer_id: trailer, driver_id: first },
      );
      assert.equal(
        (
          await f.call(
            `/api/drivers/${second}/assignment`,
            { vehicleId: vehicle, trailerId: trailer, version: 1 },
            a.cookie,
            a.csrf,
            'PUT',
          )
        ).status,
        409,
      );
      await f.db
        .prepare(
          "INSERT INTO downtimes (id,vehicle_id,kind,starts_at,reason) VALUES ('downtime',?,'service',?,'Oprava')",
        )
        .run(vehicle, now - 1000);
      fleet = (await (await f.call('/api/fleet', undefined, a.cookie)).json()) as Fleet;
      assert.equal(fleet.vehicles[0].availability, 'service');
      assert.equal(
        (
          await f.call(
            `/api/drivers/${second}/assignment`,
            { vehicleId: vehicle, trailerId: null, version: 1 },
            a.cookie,
            a.csrf,
            'PUT',
          )
        ).status,
        422,
      );
      assert.equal(
        (await f.db.prepare('SELECT COUNT(*) AS n FROM default_assignments').get())!.n,
        0,
      );
    } finally {
      await f.close();
    }
  });

  test(`${label}: fotografie jsou trvalé, chráněné a neunikají do seznamu ani auditu`, async () => {
    const f = await fixture();
    try {
      const a = await f.login();
      const created = await f.call(
        '/api/vehicles',
        { ...vehicleBody, photos: [png] },
        a.cookie,
        a.csrf,
      );
      assert.equal(created.status, 201);
      const { id } = (await created.json()) as { id: string };
      const list = (await (
        await f.call('/api/vehicles', undefined, a.cookie)
      ).json()) as FleetVehicle[];
      assert.equal(list[0].photo_count, 1);
      assert(!JSON.stringify(list).includes('base64'));
      const detail = (await (await f.call(`/api/vehicles/${id}`, undefined, a.cookie)).json()) as {
        photos: string[];
      };
      assert.deepEqual(detail.photos, [png]);
      const image = await f.call(`/api/vehicles/${id}/photos/0`, undefined, a.cookie);
      assert.equal(image.status, 200);
      assert.match(image.headers.get('content-type')!, /image\/png/);
      assert.deepEqual(
        Buffer.from(await image.arrayBuffer()),
        Buffer.from(png.split(',')[1], 'base64'),
      );
      assert.equal((await f.call(`/api/vehicles/${id}/photos/1`, undefined, a.cookie)).status, 404);
      assert.equal((await f.call(`/api/vehicles/${id}/photos/0`)).status, 401);
      for (const photos of [
        ['data:image/svg+xml;base64,PHN2Zz4='],
        ['data:image/jpeg;base64,YWJjZGVmZ2hpamts'],
        Array(5).fill(png),
      ]) {
        assert.equal(
          (await f.call('/api/vehicles', { ...vehicleBody, photos }, a.cookie, a.csrf)).status,
          422,
        );
      }
      assert(
        !JSON.stringify(await f.db.prepare('SELECT * FROM audit_events').all()).includes('base64'),
      );
      assert.equal(
        (
          await f.call(
            `/api/vehicles/${id}`,
            { ...vehicleBody, photos: [], version: 1 },
            a.cookie,
            a.csrf,
            'PATCH',
          )
        ).status,
        200,
      );
      assert.equal((await f.call(`/api/vehicles/${id}/photos/0`, undefined, a.cookie)).status, 404);
    } finally {
      await f.close();
    }
  });

  test(`${label}: řidič čte a upravuje jen techniku ze své aktuální soupravy`, async () => {
    const f = await fixture();
    try {
      const admin = await f.login();
      const adminRequest = (path: string, body?: unknown, method?: string) =>
        f.call(path, body, admin.cookie, admin.csrf, method);
      async function create(path: string, body: unknown) {
        const response = await adminRequest(path, body);
        assert.equal(response.status, 201, await response.clone().text());
        return ((await response.json()) as { id: string }).id;
      }
      const employee = await create('/api/drivers', driverBody);
      const vehicleId = await create('/api/vehicles', { ...vehicleBody, photos: [png] });
      const trailerId = await create('/api/trailers', trailerBody);
      const otherVehicle = await create('/api/vehicles', {
        ...vehicleBody,
        plate: '8XR 9800',
        vin: null,
        photos: [png],
      });
      const otherTrailer = await create('/api/trailers', { ...trailerBody, plate: '5XP 3240' });
      const accountId = await create('/api/users', {
        username: 'jana.nova',
        displayName: 'Jana Nová',
        role: 'driver',
        employeeId: employee,
        password: 'TemporaryTest!2026',
      });
      assert.equal(
        (
          await adminRequest(
            `/api/drivers/${employee}/assignment`,
            { vehicleId, trailerId, version: 1 },
            'PUT',
          )
        ).status,
        200,
      );
      const temporary = await f.login('jana.nova', 'TemporaryTest!2026');
      const changed = await f.call(
        '/api/auth/password',
        { currentPassword: 'TemporaryTest!2026', newPassword: 'PersonalTest!2026' },
        temporary.cookie,
        temporary.csrf,
      );
      assert.equal(changed.status, 200, await changed.text());
      const driver = await f.login('jana.nova', 'PersonalTest!2026');
      const request = (path: string, body?: unknown) =>
        f.call(path, body, driver.cookie, driver.csrf, body === undefined ? 'GET' : 'PATCH');
      const truck = `/api/vehicles/${vehicleId}`;
      const trailer = `/api/trailers/${trailerId}`;
      const vehicleResponse = await request(truck);
      const trailerResponse = await request(trailer);
      assert.equal(vehicleResponse.status, 200);
      assert.equal(trailerResponse.status, 200);
      const vehicle = (await vehicleResponse.json()) as FleetVehicle & { history: unknown[] };
      const ownTrailer = (await trailerResponse.json()) as { version: number; history: unknown[] };
      assert.deepEqual(vehicle.history, []);
      assert.deepEqual(ownTrailer.history, []);
      assert.equal((await request(`${truck}/photos/0`)).status, 200);
      assert.equal((await request(`/api/vehicles/${otherVehicle}/photos/0`)).status, 403);
      assert.equal((await request(`/api/vehicles/${otherVehicle}`)).status, 403);
      assert.equal((await request(`/api/trailers/${otherTrailer}`)).status, 403);
      assert.equal(
        (await request(`/api/vehicles/${otherVehicle}`, { ...vehicleBody, version: 1 })).status,
        403,
      );
      assert.equal(
        (await request(`/api/trailers/${otherTrailer}`, { ...trailerBody, version: 1 })).status,
        403,
      );
      assert.equal(
        (await request(truck, { ...vehicleBody, version: vehicle.version, status: 'inactive' }))
          .status,
        403,
      );
      assert.equal(
        (
          await f.call(
            trailer,
            { ...trailerBody, version: ownTrailer.version },
            driver.cookie,
            '',
            'PATCH',
          )
        ).status,
        403,
      );

      const truckChanges = {
        ...vehicleBody,
        odometerKm: 151000,
        note: 'Kontrola provedena',
        photos: [png],
        version: vehicle.version,
      };
      const saved = await request(truck, truckChanges);
      assert.equal(saved.status, 200, await saved.text());
      assert.equal((await request(truck, truckChanges)).status, 409);
      assert.equal(
        (
          await request(trailer, {
            ...trailerBody,
            note: 'Vyměněné osvětlení',
            version: ownTrailer.version,
          })
        ).status,
        200,
      );
      const updatedTruck = (await (await adminRequest(truck)).json()) as FleetVehicle;
      assert.equal(updatedTruck.odometer_km, 151000);
      assert.equal((await (await adminRequest(trailer)).json()).note, 'Vyměněné osvětlení');
      assert.equal(
        (
          await f.db
            .prepare(
              "SELECT actor_id FROM audit_events WHERE entity_id=? AND action='vehicles.updated'",
            )
            .get(vehicleId)
        )?.actor_id,
        accountId,
      );

      const { version } = (await (await adminRequest(`/api/drivers/${employee}`)).json()) as Driver;
      assert.equal(
        (
          await adminRequest(
            `/api/drivers/${employee}/assignment`,
            { vehicleId: null, trailerId: null, version },
            'PUT',
          )
        ).status,
        200,
      );
      assert.equal((await request(truck)).status, 403);
      assert.equal((await request(`${truck}/photos/0`)).status, 403);
      assert.equal(
        (await request(trailer, { ...trailerBody, version: ownTrailer.version + 1 })).status,
        403,
      );
    } finally {
      await f.close();
    }
  });

  test(`${label}: role, CSRF, nepřítomnost a deaktivace propojeného účtu`, async () => {
    const f = await fixture();
    try {
      const a = await f.login();
      const created = await f.call('/api/drivers', driverBody, a.cookie, a.csrf);
      const { id } = (await created.json()) as { id: string };
      assert.equal((await f.call('/api/drivers', driverBody, a.cookie)).status, 403);
      assert.equal(
        (
          await f.call(
            '/api/users',
            {
              username: 'jana.nova',
              displayName: 'Jana Nová',
              role: 'driver',
              employeeId: id,
              password: 'TemporaryTest!2026',
            },
            a.cookie,
            a.csrf,
          )
        ).status,
        201,
      );
      const temporary = await f.login('jana.nova', 'TemporaryTest!2026');
      assert.equal(
        (
          await f.call(
            '/api/auth/password',
            { currentPassword: 'TemporaryTest!2026', newPassword: 'PersonalTest!2026' },
            temporary.cookie,
            temporary.csrf,
          )
        ).status,
        200,
      );
      const d = await f.login('jana.nova', 'PersonalTest!2026');
      const driverBootstrap = async () =>
        await (await f.call('/api/bootstrap', undefined, d.cookie)).json();
      assert.equal((await driverBootstrap()).driverRig, null);
      for (const path of [
        '/api/fleet',
        '/api/drivers',
        `/api/drivers/${id}`,
        '/api/vehicles',
        '/api/trailers',
      ])
        assert.equal((await f.call(path, undefined, d.cookie)).status, 403);
      for (const [path, body, method] of [
        ['/api/drivers', driverBody, 'POST'],
        [`/api/drivers/${id}`, { ...driverBody, version: 1 }, 'PATCH'],
        [`/api/drivers/${id}/assignment`, { vehicleId: null, trailerId: null, version: 1 }, 'PUT'],
        ['/api/vehicles', vehicleBody, 'POST'],
        ['/api/trailers', trailerBody, 'POST'],
      ] as const)
        assert.equal((await f.call(path, body, d.cookie, d.csrf, method)).status, 403);
      const now = Date.now();
      await f.db
        .prepare(
          'INSERT INTO absences (id,employee_id,kind,starts_at,ends_at,actor_id) VALUES (?,?,?,?,?,?)',
        )
        .run('absence-test', id, 'sick', now - 1000, now + 60000, a.data.user.id);
      let fleet = (await (await f.call('/api/fleet', undefined, a.cookie)).json()) as Fleet;
      assert.equal(fleet.drivers[0].availability, 'sick');
      const vehicleId = (
        (await (await f.call('/api/vehicles', vehicleBody, a.cookie, a.csrf)).json()) as {
          id: string;
        }
      ).id;
      assert.equal(
        (
          await f.call(
            `/api/drivers/${id}/assignment`,
            { vehicleId, trailerId: null, version: 1 },
            a.cookie,
            a.csrf,
            'PUT',
          )
        ).status,
        422,
      );
      await f.db.prepare('DELETE FROM absences WHERE id=?').run('absence-test');
      assert.equal(
        (
          await f.call(
            `/api/drivers/${id}/assignment`,
            { vehicleId, trailerId: null, version: 1 },
            a.cookie,
            a.csrf,
            'PUT',
          )
        ).status,
        200,
      );
      assert.deepEqual((await driverBootstrap()).driverRig, {
        vehicle: {
          id: vehicleId,
          plate: vehicleBody.plate,
          manufacturer: vehicleBody.manufacturer,
          model: vehicleBody.model,
        },
        trailer: null,
      });
      fleet = (await (await f.call('/api/fleet', undefined, a.cookie)).json()) as Fleet;
      assert.equal(
        (
          await f.call(
            `/api/drivers/${id}`,
            { ...driverBody, status: 'inactive', version: fleet.drivers[0].version },
            a.cookie,
            a.csrf,
            'PATCH',
          )
        ).status,
        200,
      );
      assert.equal((await f.call('/api/bootstrap', undefined, d.cookie)).status, 401);
      assert.equal(
        (await f.db
          .prepare('SELECT COUNT(*) AS n FROM default_assignments WHERE ends_at IS NULL')
          .get())!.n,
        0,
      );
      assert.equal(
        (await f.call('/api/auth/login', { username: 'jana.nova', password: 'PersonalTest!2026' }))
          .status,
        401,
      );
      const blocked = (await (
        await f.call(`/api/drivers/${id}`, undefined, a.cookie)
      ).json()) as Driver;
      assert.equal(blocked.active, 0);
      assert.equal(blocked.availability, 'inactive');
      assert.equal(
        (
          await f.call(
            `/api/drivers/${id}`,
            { ...driverBody, version: blocked.version },
            a.cookie,
            a.csrf,
            'PATCH',
          )
        ).status,
        200,
      );
      assert.equal(
        (await f.db.prepare('SELECT active FROM users WHERE employee_id=?').get(id))!.active,
        0,
        'profile reactivation never silently restores access',
      );
    } finally {
      await f.close();
    }
  });
}
