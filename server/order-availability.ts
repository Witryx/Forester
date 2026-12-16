import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PlanningIssue } from '../shared/types.js';
import { planningZone } from '../shared/planning-time.js';
import type { Row, Store } from './store.js';

export const instant = z.iso
  .datetime({ offset: true })
  .transform((value) => Date.parse(value))
  .refine(Number.isFinite, 'Neplatný čas.');
const resourceId = z.string().min(1).max(100).nullable().default(null);
const capacity = z.number().int().positive().max(100000).nullable().default(null);
export const planFields = z.object({
  startsAt: instant,
  endsAt: instant,
  employeeId: resourceId,
  vehicleId: resourceId,
  trailerId: resourceId,
  requiresTrailer: z.boolean().default(false),
  requiresCrane: z.boolean().default(false),
  weightKg: capacity,
  approvedCapacityKg: capacity,
});
export type OrderPlan = z.infer<typeof planFields>;
export const validInterval = (value: { startsAt: number; endsAt: number }) =>
  value.endsAt > value.startsAt;
export const intervalError = { path: ['endsAt'], message: 'Konec musí být po začátku.' };

const resources = [
  { field: 'employeeId', key: 'employee_id', table: 'employees', label: 'Řidič' },
  { field: 'vehicleId', key: 'vehicle_id', table: 'vehicles', label: 'Tahač' },
  { field: 'trailerId', key: 'trailer_id', table: 'trailers', label: 'Návěs' },
] as const;
export const absenceLabels = {
  vacation: 'Dovolená',
  sick: 'Nemoc',
  off_duty: 'Volno',
} as const;
const unavailable: Record<string, string> = {
  ...absenceLabels,
  service: 'Servis',
  out_of_service: 'Mimo provoz',
  inactive: 'Neaktivní',
};
const stamp = new Intl.DateTimeFormat('cs-CZ', {
  timeZone: planningZone,
  day: 'numeric',
  month: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function bookingStart(booking: Row) {
  const planned = Number(booking.starts_at);
  return booking.status === 'in_progress' && booking.actual_start !== null
    ? Math.min(Number(booking.actual_start), planned)
    : planned;
}

export function planFromRow(row: Row): OrderPlan {
  return {
    startsAt: Number(row.starts_at),
    endsAt: Number(row.ends_at),
    employeeId: row.employee_id as string | null,
    vehicleId: row.vehicle_id as string | null,
    trailerId: row.trailer_id as string | null,
    requiresCrane: Boolean(row.requires_crane),
    requiresTrailer: Boolean(row.requires_trailer),
    weightKg: row.weight_kg as number | null,
    approvedCapacityKg: row.approved_capacity_kg as number | null,
  };
}

export async function orderAvailability(db: Store, plans: OrderPlan[], now: number) {
  const startsAt = plans.reduce((start, plan) => Math.min(start, plan.startsAt), Infinity);
  const endsAt = plans.reduce((end, plan) => Math.max(end, plan.endsAt), -Infinity);
  const [bookings, absences, downtimes] = await Promise.all([
    db
      .prepare(
        `SELECT r.*,o.number,o.status,o.actual_start
      FROM reservations r JOIN orders o ON o.id=r.order_id
      WHERE (r.starts_at<? AND (r.ends_at>? OR o.status='in_progress'))
         OR (o.status='in_progress' AND o.actual_start<?)
      ORDER BY r.starts_at,o.number`,
      )
      .all(endsAt, startsAt, endsAt),
    db
      .prepare('SELECT * FROM absences WHERE starts_at<? AND ends_at>? ORDER BY starts_at')
      .all(endsAt, startsAt),
    db
      .prepare(
        'SELECT * FROM downtimes WHERE starts_at<? AND (ends_at IS NULL OR ends_at>?) ORDER BY starts_at',
      )
      .all(endsAt, startsAt),
  ]);
  const catalogs = await Promise.all(
    resources.map(async ({ field, table }) => {
      const ids = [...new Set(plans.map((plan) => plan[field]).filter(Boolean))];
      const rows = new Map<unknown, Row>();
      for (let offset = 0; offset < ids.length; offset += 200) {
        const batch = ids.slice(offset, offset + 200);
        for (const row of await db
          .prepare(
            `SELECT id,active,status,archived_at${table === 'vehicles' ? ',crane' : ''}
         FROM ${table} WHERE id IN (${batch.map(() => '?').join(',')})`,
          )
          .all(...batch))
          rows.set(row.id, row);
      }
      return rows;
    }),
  );
  return function issues(
    plan: OrderPlan,
    orderId?: string,
    requireAssignment = true,
  ): PlanningIssue[] {
    const result: PlanningIssue[] = [];
    for (const [index, { field, key, label }] of resources.entries()) {
      const id = plan[field];
      if (!id) {
        if (requireAssignment && (field !== 'trailerId' || plan.requiresTrailer))
          result.push({ field, message: `Chybí ${label.toLocaleLowerCase('cs-CZ')}.` });
        continue;
      }
      const item = catalogs[index].get(id);
      if (!item || !item.active || item.archived_at !== null || item.status !== 'available') {
        const reason =
          item?.active && item.archived_at === null
            ? (unavailable[String(item.status)] ?? 'Nedostupný')
            : 'Neaktivní nebo odebraný';
        result.push({ field, message: `${label}: ${reason}.` });
        continue;
      }
      const blocked = (field === 'employeeId' ? absences : downtimes).find(
        (block) =>
          block[key] === id &&
          Number(block.starts_at) < plan.endsAt &&
          (block.ends_at === null || Number(block.ends_at) > plan.startsAt),
      );
      if (blocked) {
        const from = stamp.format(Number(blocked.starts_at));
        const until =
          blocked.ends_at === null ? 'bez známého konce' : stamp.format(Number(blocked.ends_at));
        result.push({
          field,
          message: `${label}: ${unavailable[String(blocked.kind)]} (${from} – ${until}).`,
        });
        continue;
      }
      const conflict = bookings.find((booking) => {
        if (booking.order_id === orderId || booking[key] !== id) return false;
        const running = booking.status === 'in_progress';
        const end = running && Number(booking.ends_at) <= now ? Infinity : Number(booking.ends_at);
        return bookingStart(booking) < plan.endsAt && plan.startsAt < end;
      });
      if (conflict) {
        const when =
          conflict.status === 'in_progress' && Number(conflict.ends_at) <= now
            ? 'stále probíhá'
            : `${stamp.format(bookingStart(conflict))} – ${stamp.format(Number(conflict.ends_at))}`;
        result.push({
          field,
          message: `${label}: kolize se zakázkou ${conflict.number} (${when}).`,
        });
      }
    }
    if (plan.requiresCrane && plan.vehicleId && catalogs[1].get(plan.vehicleId)?.crane === 0)
      result.push({ field: 'vehicleId', message: 'Vybraný tahač nemá hydraulickou ruku.' });
    if (
      plan.weightKg !== null &&
      (requireAssignment || plan.approvedCapacityKg !== null) &&
      (plan.approvedCapacityKg === null || plan.approvedCapacityKg < plan.weightKg)
    )
      result.push({
        field: 'approvedCapacityKg',
        message: 'Schválená kapacita soupravy musí pokrýt hmotnost nákladu.',
      });
    return result;
  };
}

export async function reserveOrder(db: Store, orderId: string, plan: OrderPlan) {
  for (const { field, key } of resources) {
    const id = plan[field];
    if (id)
      await db
        .prepare(
          `INSERT INTO reservations (id,order_id,${key},starts_at,ends_at) VALUES (?,?,?,?,?)`,
        )
        .run(randomUUID(), orderId, id, plan.startsAt, plan.endsAt);
  }
}
