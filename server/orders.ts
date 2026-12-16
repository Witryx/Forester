import { randomUUID } from 'node:crypto';
import type { Express, Request, RequestHandler } from 'express';
import { z } from 'zod';
import { planningDate, planningDayWindow } from '../shared/planning-time.js';
import {
  orderStatuses,
  orderTransitions,
  type AbsenceOrderConflict,
  type OrderStatus,
} from '../shared/types.js';
import { DomainError } from './errors.js';
import {
  instant,
  intervalError,
  orderAvailability,
  planFields,
  planFromRow,
  reserveOrder,
  validInterval,
  type OrderPlan,
} from './order-availability.js';
import { audit, type Row, type Store } from './store.js';

const version = z.number().int().positive();
const planId = z.string().min(1).max(100).optional();
const orderInput = planFields.extend({
  pickup: z.string().trim().min(2).max(160),
  delivery: z.string().trim().min(2).max(160),
  customerName: z.string().trim().max(160).default(''),
  material: z.string().trim().min(1).max(80).default('timber'),
  volumeMilli: z.number().int().min(0).max(10000000).nullable().default(null),
  priceCents: z.number().int().min(0).max(10000000000).nullable().default(null),
  note: z.string().trim().max(1000).default(''),
  status: z.enum(['waiting', 'planned']).default('waiting'),
});
const statusInput = z.object({
  status: z.enum(orderStatuses),
  version,
  reason: z.string().trim().max(1000).default(''),
});
const day = z.iso.date().refine((value) => value >= '1900-01-01' && value <= '9998-12-31');
const listQuery = z
  .object({
    q: z.string().trim().max(160).default(''),
    status: z.enum(orderStatuses).optional(),
    from: day.optional(),
    to: day.optional(),
    employee: planId,
    equipment: planId,
    sort: z.enum(['newest', 'earliest', 'latest', 'price', 'number']).default('newest'),
    page: z.coerce.number().int().positive().default(1),
  })
  .refine((input) => !input.from || !input.to || input.from <= input.to, {
    path: ['to'],
    message: 'Konec období musí být ve stejný den nebo později.',
  });
const absencePeriod = z.object({
  employeeId: z.string().min(1).max(100),
  startsAt: instant,
  endsAt: instant,
});
const absenceInput = absencePeriod
  .extend({ kind: z.enum(['vacation', 'sick', 'off_duty']) })
  .refine(validInterval, intervalError);
const pageSize = 25;
const selectedOrder = `SELECT o.*,c.name AS customer_name,
  CASE WHEN e.id IS NOT NULL THEN e.first_name || ' ' || e.last_name ELSE NULL END AS driver_name,
  v.plate,t.plate AS trailer_plate,
  (SELECT MIN(ev.created_at) FROM order_status_events ev WHERE ev.order_id=o.id) AS created_at
  FROM orders o
  LEFT JOIN customers c ON c.id=o.customer_id
  LEFT JOIN employees e ON e.id=o.employee_id
  LEFT JOIN vehicles v ON v.id=o.vehicle_id
  LEFT JOIN trailers t ON t.id=o.trailer_id
  WHERE o.archived_at IS NULL`;
const orderNumber = /^F-\d{4}-(\d+)$/;
const normalized = (value: unknown) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('cs-CZ');

async function findOrder(db: Store, req: Request, id: string) {
  const driver = req.user.role === 'driver';
  const row = driver
    ? await db
        .prepare(`${selectedOrder} AND o.id=? AND o.employee_id=? AND o.status<>'waiting'`)
        .get(id, req.user.employee_id)
    : await db.prepare(`${selectedOrder} AND o.id=?`).get(id);
  if (!row) throw new DomainError(404, 'Zakázka nebyla nalezena.');
  return row;
}

async function presentOrders(db: Store, rows: Row[], driver = false) {
  const now = Date.now();
  const plans = new Map(
    rows.filter(isActiveOrder).map((row) => [row.id, activeOrderPlan(row, now)] as const),
  );
  const issues = plans.size ? await orderAvailability(db, [...plans.values()], now) : null;
  return rows.map(({ price_cents, approved_by: _approver, needs_replanning, ...row }) => {
    const plan = plans.get(row.id);
    const warnings = plan && issues ? issues(plan, String(row.id)) : [];
    if (plan && needs_replanning && !warnings.length)
      warnings.push({ field: 'plan', message: 'Zakázka vyžaduje kontrolu dispečerem.' });
    if (row.status === 'in_progress' && Number(row.ends_at) <= now)
      warnings.push({ field: 'plan', message: 'Zakázka stále probíhá po plánovaném konci.' });
    return {
      ...row,
      ...(driver ? {} : { price_cents }),
      issues:
        driver && warnings.length
          ? [{ field: 'plan', message: 'Termín nebo soupravu musí zkontrolovat dispečer.' }]
          : warnings,
    };
  });
}

const isActiveOrder = (row: Row) => row.status === 'planned' || row.status === 'in_progress';

function activeOrderPlan(row: Row, now: number): OrderPlan {
  const plan = planFromRow(row);
  return row.status === 'in_progress'
    ? activeInterval(plan, Number(row.actual_start ?? row.starts_at), now)
    : plan;
}

function activeInterval(plan: OrderPlan, actualStart: number, now: number): OrderPlan {
  return {
    ...plan,
    startsAt: Math.min(plan.startsAt, actualStart),
    endsAt: Math.max(plan.endsAt, now + 1),
  };
}

function absenceConflicts(
  rows: Row[],
  { employeeId, startsAt, endsAt }: z.infer<typeof absencePeriod>,
  now: number,
): AbsenceOrderConflict[] {
  return rows.flatMap((row) => {
    if (row.employee_id !== employeeId || !isActiveOrder(row)) return [];
    const plan = activeOrderPlan(row, now);
    const overlapStart = Math.max(plan.startsAt, startsAt);
    const overlapEnd = Math.min(plan.endsAt, endsAt);
    if (overlapStart >= overlapEnd) return [];
    return [
      {
        id: String(row.id),
        number: String(row.number),
        pickup: String(row.pickup),
        delivery: String(row.delivery),
        overlapStart,
        overlapEnd,
      },
    ];
  });
}

async function checkPlan(db: Store, plan: OrderPlan, now: number, id?: string) {
  const issues = (await orderAvailability(db, [plan], now))(plan, id);
  if (issues.length) throw new DomainError(409, issues.map((issue) => issue.message).join(' '));
}

async function recordStatus(
  db: Store,
  req: Request,
  id: string,
  previous: unknown,
  status: OrderStatus,
  now: number,
) {
  await db
    .prepare('INSERT INTO order_status_events VALUES (?,?,?,?,?,?)')
    .run(randomUUID(), id, previous, status, req.user.id, now);
}

async function changeReservation(
  db: Store,
  id: string,
  employeeId: string | null,
  revision: number,
) {
  const key = `order.assigned:${id}`;
  await db
    .prepare(
      'DELETE FROM outbox_events WHERE (dedup_key=? OR dedup_key LIKE ?) AND processed_at IS NULL',
    )
    .run(key, `${key}:%`);
  if (employeeId)
    await db
      .prepare('INSERT INTO outbox_events VALUES (?,?,?,?,NULL,?)')
      .run(
        randomUUID(),
        'order.assigned',
        JSON.stringify({ orderId: id, employeeId }),
        Date.now(),
        `${key}:${revision}`,
      );
}

function assertVersion(row: Row, expected: number) {
  if (Number(row.version) !== expected)
    throw new DomainError(409, 'Zakázka se mezitím změnila. Otevřete její aktuální detail.');
}

export function registerOrders(
  app: Express,
  db: Store,
  dispatcher: RequestHandler,
  reauthorize: (req: Request, admin?: boolean) => Promise<void>,
) {
  app.get('/api/orders/options', dispatcher, async (_req, res) => {
    const [customers, drivers, vehicles, trailers, assignments] = await Promise.all([
      db.prepare('SELECT id,name FROM customers WHERE archived_at IS NULL ORDER BY name').all(),
      db
        .prepare(
          'SELECT id,first_name,last_name,active,status FROM employees WHERE archived_at IS NULL ORDER BY last_name,first_name',
        )
        .all(),
      db
        .prepare(
          'SELECT id,plate,active,status FROM vehicles WHERE archived_at IS NULL ORDER BY plate',
        )
        .all(),
      db
        .prepare(
          'SELECT id,plate,active,status FROM trailers WHERE archived_at IS NULL ORDER BY plate',
        )
        .all(),
      db
        .prepare(
          'SELECT * FROM default_assignments WHERE ends_at IS NULL AND starts_at<=? AND driver_deleted=0',
        )
        .all(Date.now()),
    ]);
    res.json({ customers, drivers, vehicles, trailers, assignments });
  });

  app.get('/api/orders', async (req, res) => {
    const input = listQuery.parse(req.query);
    const driver = req.user.role === 'driver';
    const clauses: string[] = [];
    const values: unknown[] = [];
    const filter = (sql: string, value: unknown) => {
      clauses.push(sql);
      values.push(value);
    };
    if (driver) {
      filter("o.employee_id=? AND o.status<>'waiting'", req.user.employee_id);
      if (input.sort === 'price') throw new DomainError(403, 'Cena je dostupná pouze dispečerovi.');
    }
    if (input.status) filter('o.status=?', input.status);
    if (input.from) filter('o.ends_at>?', planningDayWindow(input.from).start);
    if (input.to) filter('o.starts_at<?', planningDayWindow(input.to).end);
    if (input.employee && !driver) filter('o.employee_id=?', input.employee);
    if (input.equipment && !driver) {
      filter('(o.vehicle_id=? OR o.trailer_id=?)', input.equipment);
      values.push(input.equipment);
    }
    const sorts = {
      newest: 'created_at DESC NULLS LAST, o.number DESC',
      earliest: 'o.starts_at, o.number',
      latest: 'o.starts_at DESC, o.number DESC',
      price: 'CASE WHEN o.price_cents IS NULL THEN 1 ELSE 0 END, o.price_cents DESC, o.number',
      number: 'SUBSTR(o.number,1,7), LENGTH(o.number), o.number',
    };
    const where = clauses.map((clause) => ` AND ${clause}`).join('');
    const sql = `${selectedOrder}${where} ORDER BY ${sorts[input.sort]}`;
    const query = normalized(input.q);
    const result = await db.transaction(async () => {
      let total: number;
      let rows: Row[] = [];
      if (query) {
        rows = (await db.prepare(sql).all(...values)).filter((row) =>
          [
            'number',
            'pickup',
            'delivery',
            'customer_name',
            'driver_name',
            'plate',
            'trailer_plate',
          ].some((key) => normalized(row[key]).includes(query)),
        );
        total = rows.length;
      } else {
        const count = await db
          .prepare(`SELECT COUNT(*) AS n FROM orders o WHERE o.archived_at IS NULL${where}`)
          .get(...values);
        total = Number(count?.n);
      }
      const pages = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(input.page, pages);
      const skip = (page - 1) * pageSize;
      rows = query
        ? rows.slice(skip, skip + pageSize)
        : await db.prepare(`${sql} LIMIT ? OFFSET ?`).all(...values, pageSize, skip);
      return { orders: await presentOrders(db, rows, driver), total, page, pages };
    });
    res.json(result);
  });

  app.get('/api/orders/:id', async (req, res) => {
    const detail = await db.transaction(async () => {
      const id = String(req.params.id);
      const driver = req.user.role === 'driver';
      const row = await findOrder(db, req, id);
      const [order] = await presentOrders(db, [row], driver);
      const history = await db
        .prepare(
          `SELECT ev.old_status,ev.new_status,u.display_name AS actor_name,ev.created_at
         FROM order_status_events ev JOIN users u ON u.id=ev.actor_id WHERE ev.order_id=?
         ORDER BY ev.created_at,ev.id`,
        )
        .all(id);
      const cancelled =
        !driver && row.status === 'cancelled'
          ? await db
              .prepare(
                `SELECT after_json FROM audit_events
            WHERE entity_id=? AND action='order.cancelled' ORDER BY created_at DESC LIMIT 1`,
              )
              .get(id)
          : null;
      return {
        ...order,
        history,
        ...(cancelled
          ? { cancellationReason: JSON.parse(String(cancelled.after_json)).reason }
          : {}),
      };
    });
    res.json(detail);
  });

  app.post('/api/orders/check', dispatcher, async (req, res) => {
    const { orderId, requireAssignment, ...plan } = planFields
      .extend({
        orderId: planId,
        requireAssignment: z.boolean().default(true),
      })
      .refine(validInterval, intervalError)
      .parse(req.body);
    const issues = await db.transaction(async () => {
      if (orderId) await findOrder(db, req, orderId);
      return (await orderAvailability(db, [plan], Date.now()))(plan, orderId, requireAssignment);
    });
    res.json({ issues });
  });

  async function saveOrder(req: Request, id: string | null) {
    const input = orderInput
      .extend({ version: id ? version : version.optional() })
      .refine(validInterval, intervalError)
      .parse(req.body);
    return db.transaction(async () => {
      await reauthorize(req, true);
      const old = id ? await findOrder(db, req, id) : null;
      if (old) {
        assertVersion(old, input.version!);
        if (old.status !== 'waiting' && old.status !== 'planned')
          throw new DomainError(409, 'Upravit lze čekající nebo naplánovanou zakázku.');
      }
      const now = Date.now();
      if (input.status === 'planned') await checkPlan(db, input, now, id ?? undefined);
      else {
        for (const [table, resource] of [
          ['employees', input.employeeId],
          ['vehicles', input.vehicleId],
          ['trailers', input.trailerId],
        ]) {
          if (resource && !(await db.prepare(`SELECT id FROM ${table} WHERE id=?`).get(resource)))
            throw new DomainError(422, 'Vybraný řidič nebo technika už nejsou v evidenci.');
        }
      }
      let customerId = null;
      if (input.customerName) {
        const customer =
          old?.customer_name === input.customerName
            ? { id: old.customer_id }
            : await db
                .prepare(
                  'SELECT id FROM customers WHERE name=? AND archived_at IS NULL ORDER BY id LIMIT 1',
                )
                .get(input.customerName);
        customerId = customer?.id ?? randomUUID();
        if (!customer)
          await db
            .prepare('INSERT INTO customers (id,name) VALUES (?,?)')
            .run(customerId, input.customerName);
      }
      const orderId = id ?? randomUUID();
      const fields = [
        customerId,
        input.pickup,
        input.delivery,
        input.startsAt,
        input.endsAt,
        input.status,
        input.employeeId,
        input.vehicleId,
        input.trailerId,
        input.material,
        input.weightKg,
        input.volumeMilli,
        +input.requiresCrane,
        +input.requiresTrailer,
        input.approvedCapacityKg,
        input.priceCents,
        input.note,
        input.status === 'planned' ? req.user.id : null,
      ];
      let number = String(old?.number ?? '');
      if (old) {
        await db.prepare('DELETE FROM reservations WHERE order_id=?').run(orderId);
        await db
          .prepare(
            `UPDATE orders SET customer_id=?,pickup=?,delivery=?,starts_at=?,ends_at=?,status=?,
          employee_id=?,vehicle_id=?,trailer_id=?,material=?,weight_kg=?,volume_milli=?,requires_crane=?,
          requires_trailer=?,approved_capacity_kg=?,price_cents=?,note=?,approved_by=?,
          needs_replanning=0,version=version+1 WHERE id=?`,
          )
          .run(...fields, orderId);
      } else {
        const prefix = `F-${planningDate(input.startsAt).slice(0, 4)}-`;
        const prior = await db
          .prepare('SELECT number FROM orders WHERE number LIKE ?')
          .all(`${prefix}%`);
        const sequence =
          prior.reduce(
            (max, row) => Math.max(max, Number(orderNumber.exec(String(row.number))?.[1] ?? 0)),
            0,
          ) + 1;
        number = `${prefix}${String(sequence).padStart(3, '0')}`;
        await db
          .prepare(
            `INSERT INTO orders (id,number,customer_id,pickup,delivery,starts_at,ends_at,status,employee_id,
          vehicle_id,trailer_id,material,weight_kg,volume_milli,requires_crane,requires_trailer,
          approved_capacity_kg,price_cents,note,approved_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(orderId, number, ...fields);
      }
      if (input.status === 'planned') await reserveOrder(db, orderId, input);
      if (old?.status !== input.status)
        await recordStatus(db, req, orderId, old?.status ?? null, input.status, now);
      const previousPlan = old ? planFromRow(old) : null;
      const bookingChanged =
        !previousPlan ||
        old?.status !== input.status ||
        (['employeeId', 'vehicleId', 'trailerId', 'startsAt', 'endsAt'] as const).some(
          (key) => previousPlan[key] !== input[key],
        );
      if (bookingChanged && (old?.status === 'planned' || input.status === 'planned'))
        await changeReservation(
          db,
          orderId,
          input.status === 'planned' ? input.employeeId : null,
          Number(old?.version ?? 0) + 1,
        );
      await audit(
        db,
        req.user,
        old ? 'order.updated' : 'order.created',
        'order',
        orderId,
        old,
        { number, ...input },
        req.correlationId,
      );
      return { id: orderId, number };
    });
  }
  app.post('/api/orders', dispatcher, async (req, res) =>
    res.status(201).json(await saveOrder(req, null)),
  );
  app.patch('/api/orders/:id', dispatcher, async (req, res) =>
    res.json(await saveOrder(req, String(req.params.id))),
  );

  app.patch('/api/orders/:id/status', async (req, res) => {
    const { status, version, reason } = statusInput.parse(req.body);
    const id = String(req.params.id);
    const driver = req.user.role === 'driver';
    await db.transaction(async () => {
      await reauthorize(req);
      const old = await findOrder(db, req, id);
      assertVersion(old, version);
      const previous = old.status as OrderStatus;
      const driverAllowed =
        (previous === 'planned' && status === 'in_progress') ||
        (previous === 'in_progress' && status === 'completed');
      if (driver && !driverAllowed) throw new DomainError(403, 'Tuto změnu musí provést dispečer.');
      if (!orderTransitions[previous].includes(status))
        throw new DomainError(409, 'Tento přechod stavu není povolený.');
      if (previous === 'in_progress' && status === 'cancelled' && !reason)
        throw new DomainError(422, 'Zadejte důvod zrušení probíhající zakázky.');
      const plan = planFromRow(old);
      const now = Date.now();
      if (status === 'planned' || status === 'in_progress') {
        const effectivePlan = status === 'in_progress' ? activeInterval(plan, now, now) : plan;
        try {
          await checkPlan(db, effectivePlan, now, id);
        } catch (error) {
          if (driver && error instanceof DomainError)
            throw new DomainError(409, 'Zakázku teď nelze zahájit. Obraťte se na dispečera.');
          throw error;
        }
      }
      if (status !== 'in_progress')
        await db.prepare('DELETE FROM reservations WHERE order_id=?').run(id);
      await db
        .prepare(
          `UPDATE orders SET status=?,actual_start=?,actual_end=?,approved_by=?,
        needs_replanning=0,version=version+1 WHERE id=?`,
        )
        .run(
          status,
          status === 'in_progress' ? now : status === 'waiting' ? null : old.actual_start,
          status === 'waiting' ? null : previous === 'in_progress' ? now : old.actual_end,
          status === 'planned' ? req.user.id : old.approved_by,
          id,
        );
      if (status === 'planned') await reserveOrder(db, id, plan);
      if (status !== 'in_progress')
        await changeReservation(db, id, status === 'planned' ? plan.employeeId : null, version + 1);
      await recordStatus(db, req, id, previous, status, now);
      await audit(
        db,
        req.user,
        status === 'cancelled' ? 'order.cancelled' : 'order.status_changed',
        'order',
        id,
        { status: previous },
        { status, ...(status === 'cancelled' ? { reason: reason || 'Neuvedeno' } : {}) },
        req.correlationId,
      );
    });
    res.json({ ok: true });
  });

  app.get('/api/dispatch', async (req, res) => {
    const selected = day.parse(req.query.day ?? planningDate());
    const { start, end } = planningDayWindow(selected);
    const driver = req.user.role === 'driver';
    const result = await db.transaction(async () => {
      const now = Date.now();
      const rows = await db
        .prepare(
          `${selectedOrder} AND (
          (o.starts_at<? AND o.ends_at>?)
          OR (o.status='in_progress' AND ?=1 AND COALESCE(o.actual_start,o.starts_at)<?)
        )${driver ? " AND o.employee_id=? AND o.status<>'waiting'" : ''} ORDER BY o.starts_at,o.number`,
        )
        .all(end, start, Number(start < now), end, ...(driver ? [req.user.employee_id] : []));
      const absences = driver
        ? []
        : await db
            .prepare(
              `SELECT a.*,e.first_name || ' ' || e.last_name AS driver_name
          FROM absences a JOIN employees e ON e.id=a.employee_id
          WHERE a.starts_at<? AND a.ends_at>? ORDER BY a.starts_at,e.last_name`,
            )
            .all(end, start);
      return {
        orders: await presentOrders(db, rows, driver),
        absences: absences.map((absence) => ({
          ...absence,
          conflicts: absenceConflicts(
            rows,
            {
              employeeId: String(absence.employee_id),
              startsAt: Math.max(start, Number(absence.starts_at)),
              endsAt: Math.min(end, Number(absence.ends_at)),
            },
            now,
          ),
        })),
      };
    });
    res.json(result);
  });

  app.post('/api/dispatch/absences/check', dispatcher, async (req, res) => {
    const period = absencePeriod.refine(validInterval, intervalError).parse(req.body);
    const rows = await db
      .prepare(
        `SELECT o.* FROM orders o
         WHERE o.employee_id=? AND o.archived_at IS NULL AND o.status IN ('planned','in_progress')
           AND (o.starts_at<? OR (o.status='in_progress' AND o.actual_start<?))
           AND (o.ends_at>? OR o.status='in_progress')
         ORDER BY o.starts_at,o.number`,
      )
      .all(period.employeeId, period.endsAt, period.endsAt, period.startsAt);
    res.json({ conflicts: absenceConflicts(rows, period, Date.now()) });
  });

  app.post('/api/dispatch/absences', dispatcher, async (req, res) => {
    const input = absenceInput.parse(req.body);
    const id = randomUUID();
    await db.transaction(async () => {
      await reauthorize(req, true);
      const employee = await db
        .prepare('SELECT id FROM employees WHERE id=? AND active=1 AND archived_at IS NULL')
        .get(input.employeeId);
      if (!employee) throw new DomainError(422, 'Vyberte aktivního řidiče.');
      await db
        .prepare('INSERT INTO absences VALUES (?,?,?,?,?,?)')
        .run(id, input.employeeId, input.kind, input.startsAt, input.endsAt, req.user.id);
      await audit(db, req.user, 'absence.created', 'absence', id, null, input, req.correlationId);
    });
    res.status(201).json({ id });
  });
  app.delete('/api/dispatch/absences/:id', dispatcher, async (req, res) => {
    const id = String(req.params.id);
    await db.transaction(async () => {
      await reauthorize(req, true);
      const old = await db.prepare('SELECT * FROM absences WHERE id=?').get(id);
      if (!old) throw new DomainError(404, 'Nepřítomnost nebyla nalezena.');
      await db.prepare('DELETE FROM absences WHERE id=?').run(id);
      await audit(db, req.user, 'absence.deleted', 'absence', id, old, null, req.correlationId);
    });
    res.json({ ok: true });
  });
}
