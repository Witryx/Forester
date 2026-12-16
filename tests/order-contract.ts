import { test } from 'node:test';
import assert from 'node:assert/strict';
import type {
  AbsenceOrderConflict,
  DispatchDay,
  OrderDetail,
  OrderList,
  PlanningIssue,
} from '../shared/types';
import {
  planningDate,
  planningDayWindow,
  planningZone,
  shiftPlanningDate,
} from '../shared/planning-time';
import { driverBody, trailerBody, vehicleBody, type HttpFixture } from './fleet-contract';

export function orderContract(label: string, fixture: () => Promise<HttpFixture>) {
  test(`${label}: zakázka, dispečink, rezervace a přístup řidiče`, async () => {
    const f = await fixture();
    try {
      const admin = await f.login();
      const call = (path: string, body?: unknown, method?: string) =>
        f.call(path, body, admin.cookie, admin.csrf, method);
      async function created(path: string, body: unknown) {
        const response = await call(path, body);
        assert.equal(response.status, 201, await response.clone().text());
        return (await response.json()).id as string;
      }
      const driver = await created('/api/drivers', driverBody);
      const other = await created('/api/drivers', { ...driverBody, firstName: 'Klára' });
      const vehicle = await created('/api/vehicles', vehicleBody);
      const spare = await created('/api/vehicles', {
        ...vehicleBody,
        plate: '3AB 8579',
        vin: null,
      });
      const trailer = await created('/api/trailers', trailerBody);
      await f.db
        .prepare(
          `INSERT INTO users (id,username,password_hash,role,display_name,employee_id)
        SELECT 'test-driver','ridic',password_hash,'driver','Jana Nová',? FROM users WHERE id=?`,
        )
        .run(driver, admin.data.user.id);
      const driverSession = await f.login('ridic');
      const asDriver = (path: string, body?: unknown, method?: string) =>
        f.call(path, body, driverSession.cookie, driverSession.csrf, method);
      const detail = async (id: string) => {
        const response = await call(`/api/orders/${id}`);
        assert.equal(response.status, 200, await response.clone().text());
        return (await response.json()) as OrderDetail;
      };
      const reservations = async (id: string) =>
        Number(
          (await f.db.prepare('SELECT COUNT(*) AS n FROM reservations WHERE order_id=?').get(id))!
            .n,
        );
      const firstDay = shiftPlanningDate(planningDate(), 5);
      const secondDay = shiftPlanningDate(firstDay, 1);
      const thirdDay = shiftPlanningDate(secondDay, 1);
      const body = {
        pickup: 'Les Žďár',
        delivery: 'Pila Zábřeh',
        customerName: 'Dřevoprovoz',
        priceCents: 850000,
        startsAt: `${firstDay}T22:00:00+01:00`,
        endsAt: `${secondDay}T04:30:00+01:00`,
      };
      const id = await created('/api/orders', body);
      const waiting = await detail(id);
      assert.equal(waiting.status, 'waiting');
      assert.equal(waiting.price_cents, 850000);
      assert.equal(await reservations(id), 0);
      assert.equal((await asDriver(`/api/orders/${id}`)).status, 404);
      assert.equal((await asDriver('/api/orders', body)).status, 403);
      assert.equal((await asDriver('/api/orders/options')).status, 403);
      const assigned = {
        ...body,
        employeeId: driver,
        vehicleId: vehicle,
        trailerId: trailer,
        status: 'planned',
        requiresCrane: true,
        requiresTrailer: true,
        weightKg: 22000,
        approvedCapacityKg: 26000,
        version: 1,
      };
      const edit = await call(`/api/orders/${id}`, assigned, 'PATCH');
      assert.equal(edit.status, 200, await edit.clone().text());
      assert.equal(await reservations(id), 3);
      assert.equal((await call(`/api/orders/${id}`, assigned, 'PATCH')).status, 409);
      assert.equal(
        (await call(`/api/orders/${id}`, { ...assigned, version: 2, note: 'Nový vjezd' }, 'PATCH'))
          .status,
        200,
      );
      assert.equal(await reservations(id), 3);

      for (const target of [`/api/dispatch?day=${firstDay}`, `/api/dispatch?day=${secondDay}`]) {
        const result = await call(target);
        assert.equal(result.status, 200, await result.clone().text());
        assert.deepEqual(
          ((await result.json()) as DispatchDay).orders.map((order) => order.id),
          [id],
        );
      }
      const list = await call(
        `/api/orders?q=drevo&equipment=${trailer}&from=${secondDay}&sort=price`,
      );
      assert.equal(list.status, 200, await list.clone().text());
      assert.deepEqual(
        ((await list.json()) as OrderList).orders.map((order) => order.id),
        [id],
      );
      const own = (await (await asDriver('/api/orders')).json()) as OrderList;
      assert.equal(own.total, 1);
      assert.equal(Object.hasOwn(own.orders[0], 'price_cents'), false);

      const otherOrder = {
        ...assigned,
        employeeId: other,
        vehicleId: spare,
        trailerId: null,
        requiresTrailer: false,
      };
      const conflictingAssignments = [
        { ...otherOrder, employeeId: driver, field: 'employeeId' },
        { ...otherOrder, vehicleId: vehicle, field: 'vehicleId' },
        { ...otherOrder, trailerId: trailer, field: 'trailerId' },
      ];
      for (const { field, ...input } of conflictingAssignments) {
        const check = await call('/api/orders/check', input);
        assert.equal(check.status, 200, await check.clone().text());
        const { issues } = (await check.json()) as { issues: PlanningIssue[] };
        assert.equal(issues[0]?.field, field);
        assert.match(issues[0]?.message, new RegExp(waiting.number));
        assert.equal((await call('/api/orders', input)).status, 409);
      }
      const race = await Promise.all([
        call('/api/orders', otherOrder),
        call('/api/orders', otherOrder),
      ]);
      assert.deepEqual(race.map((response) => response.status).sort(), [201, 409]);
      const foreign = (await race.find((response) => response.status === 201)!.json()).id;
      assert.equal(
        (
          await asDriver(
            `/api/orders/${foreign}/status`,
            { status: 'in_progress', version: 1 },
            'PATCH',
          )
        ).status,
        404,
      );
      const adjacent = await created('/api/orders', {
        ...assigned,
        startsAt: body.endsAt,
        endsAt: `${secondDay}T07:30:00+01:00`,
      });
      assert.equal(await reservations(adjacent), 3);

      const vacation = {
        employeeId: driver,
        kind: 'vacation',
        startsAt: new Date(planningDayWindow(firstDay).start).toISOString(),
        endsAt: new Date(planningDayWindow(thirdDay).start).toISOString(),
      };
      const checkAbsence = (period: typeof vacation) =>
        call('/api/dispatch/absences/check', period);
      const preview = await checkAbsence(vacation);
      assert.equal(preview.status, 200, await preview.clone().text());
      const { conflicts } = (await preview.json()) as { conflicts: AbsenceOrderConflict[] };
      assert.deepEqual(
        conflicts.map((conflict) => conflict.id),
        [id, adjacent],
      );
      const ordersBeforeLeave = await detail(id);
      assert.deepEqual(ordersBeforeLeave.issues, []);
      const boundary = await checkAbsence({ ...vacation, endsAt: body.startsAt });
      assert.deepEqual(await boundary.json(), { conflicts: [] });
      assert.equal((await asDriver('/api/dispatch/absences/check', vacation)).status, 403);

      const leave = await created('/api/dispatch/absences', vacation);
      assert.match((await detail(id)).issues[0].message, /Dovolená/);
      for (const [date, conflictsForDay] of [
        [firstDay, [id]],
        [secondDay, [id, adjacent]],
      ] as const) {
        const dispatch = (await (await call(`/api/dispatch?day=${date}`)).json()) as DispatchDay;
        const absence = dispatch.absences.find((absence) => absence.id === leave);
        assert.deepEqual(
          absence?.conflicts.map((conflict) => conflict.id),
          conflictsForDay,
        );
        const window = planningDayWindow(date);
        assert.ok(
          absence?.conflicts.every(
            (conflict) =>
              conflict.overlapStart >= window.start && conflict.overlapEnd <= window.end,
          ),
        );
      }
      assert.deepEqual(
        ((await (await asDriver(`/api/orders/${id}`)).json()) as OrderDetail).issues,
        [{ field: 'plan', message: 'Termín nebo soupravu musí zkontrolovat dispečer.' }],
      );
      assert.equal(
        (await asDriver(`/api/orders/${id}/status`, { status: 'in_progress', version: 3 }, 'PATCH'))
          .status,
        409,
      );
      assert.equal(
        (await call(`/api/dispatch/absences/${leave}`, undefined, 'DELETE')).status,
        200,
      );
      assert.deepEqual((await detail(id)).issues, []);
      const dispatchAfterRemoval = (await (
        await call(`/api/dispatch?day=${firstDay}`)
      ).json()) as DispatchDay;
      assert.deepEqual(dispatchAfterRemoval.absences, []);
      await f.db
        .prepare('INSERT INTO downtimes (id,vehicle_id,kind,starts_at,reason) VALUES (?,?,?,?,?)')
        .run('downtime', vehicle, 'service', Date.parse(body.startsAt), 'Servis');
      assert.match((await detail(id)).issues[0].message, /Tahač: Servis/);
      await f.db.prepare("DELETE FROM downtimes WHERE id='downtime'").run();

      assert.equal(
        (await asDriver(`/api/orders/${id}/status`, { status: 'cancelled', version: 3 }, 'PATCH'))
          .status,
        403,
      );
      const start = await asDriver(
        `/api/orders/${id}/status`,
        { status: 'in_progress', version: 3 },
        'PATCH',
      );
      assert.equal(start.status, 200, await start.clone().text());
      const actualStart = (await detail(id)).actual_start;
      assert.ok(actualStart);
      const earlyCheck = await call('/api/orders/check', {
        ...assigned,
        startsAt: new Date(actualStart).toISOString(),
        endsAt: new Date(actualStart + 60_000).toISOString(),
      });
      assert.equal(earlyCheck.status, 200);
      const earlyConflicts = (await earlyCheck.json()) as { issues: PlanningIssue[] };
      const actualTime = new Intl.DateTimeFormat('cs-CZ', {
        timeZone: planningZone,
        day: 'numeric',
        month: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(actualStart);
      assert.ok(earlyConflicts.issues[0]?.message.includes(`(${actualTime} – `));
      const earlyLeave = await created('/api/dispatch/absences', {
        employeeId: driver,
        kind: 'sick',
        startsAt: new Date(actualStart - 60_000).toISOString(),
        endsAt: new Date(actualStart + 60_000).toISOString(),
      });
      assert.match((await detail(id)).issues[0]?.message, /Řidič: Nemoc/);
      const todayDispatch = await call(`/api/dispatch?day=${planningDate(actualStart)}`);
      assert.equal(todayDispatch.status, 200);
      const todayPlan = (await todayDispatch.json()) as DispatchDay;
      const earlyTrip = todayPlan.orders.find((order) => order.id === id);
      assert.match(earlyTrip?.issues[0]?.message ?? '', /Řidič: Nemoc/);
      assert.equal(
        todayPlan.absences.find((absence) => absence.id === earlyLeave)?.conflicts[0]?.id,
        id,
      );
      assert.equal(
        (await call(`/api/dispatch/absences/${earlyLeave}`, undefined, 'DELETE')).status,
        200,
      );
      assert.equal(
        (await call(`/api/orders/${id}/status`, { status: 'cancelled', version: 4 }, 'PATCH'))
          .status,
        422,
      );
      assert.equal(
        (await asDriver(`/api/orders/${id}/status`, { status: 'completed', version: 4 }, 'PATCH'))
          .status,
        200,
      );
      const completed = await detail(id);
      assert.equal(completed.status, 'completed');
      assert.ok(completed.actual_end);
      assert.deepEqual(
        completed.history.map((event) => event.new_status),
        ['waiting', 'planned', 'in_progress', 'completed'],
      );
      assert.equal(await reservations(id), 0);
      assert.equal(
        (
          await call(
            `/api/orders/${adjacent}/status`,
            { status: 'cancelled', version: 1, reason: 'Změna nakládky' },
            'PATCH',
          )
        ).status,
        200,
      );
      assert.equal((await detail(adjacent)).cancellationReason, 'Změna nakládky');
      assert.equal(await reservations(adjacent), 0);
      const afterClosing = await checkAbsence(vacation);
      assert.deepEqual(await afterClosing.json(), { conflicts: [] });

      const now = Date.now();
      const overdue = await created('/api/orders', {
        ...assigned,
        startsAt: new Date(now - 7_200_000).toISOString(),
        endsAt: new Date(now - 3_600_000).toISOString(),
      });
      const startOverdue = await call(
        `/api/orders/${overdue}/status`,
        { status: 'in_progress', version: 1 },
        'PATCH',
      );
      assert.equal(startOverdue.status, 200, await startOverdue.clone().text());
      await f.db
        .prepare('INSERT INTO downtimes (id,vehicle_id,kind,starts_at,reason) VALUES (?,?,?,?,?)')
        .run('late-downtime', vehicle, 'service', now - 60_000, 'Servis');
      const overdueWarnings = (await detail(overdue)).issues.map((issue) => issue.message);
      assert.match(overdueWarnings.join(' '), /Tahač: Servis/);
      assert.match(overdueWarnings.join(' '), /stále probíhá po plánovaném konci/);
    } finally {
      await f.close();
    }
  });
}
