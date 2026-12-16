import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, ArrowRight, Pencil } from 'lucide-react';
import {
  orderMaterials,
  orderTransitions,
  type AbsenceKind,
  type AbsenceOrderConflict,
  type OrderDetail,
  type OrderOptions,
  type OrderStatus,
} from '../../shared/types';
import { planningDayWindow } from '../../shared/planning-time';
import { api } from '../api';
import { Badge, Button, Dialog, Field, Message } from '../components/ui';
import { fullDate, states, time } from '../lib/format';
import {
  absenceLabels,
  canEditOrder,
  formatMeasure,
  money,
  orderMoment,
  orderSlot,
} from '../lib/order-format';

const transitionLabels: Record<OrderStatus, string> = {
  waiting: 'Vrátit k přiřazení',
  planned: 'Naplánovat',
  in_progress: 'Zahájit',
  completed: 'Dokončit',
  cancelled: 'Zrušit zakázku',
};
export const statusAction = (status: OrderStatus) =>
  status === 'planned' ? 'in_progress' : status === 'in_progress' ? 'completed' : null;
export const actionLabel = (next: OrderStatus) => transitionLabels[next];
export const updateOrderStatus = (
  id: string,
  version: number,
  status: OrderStatus,
  reason?: string,
) =>
  api(`/orders/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    body: { version, status, reason },
  });

export function OrderDetailDialog({
  order,
  driver,
  onClose,
  onEdit,
  onChanged,
}: {
  order: OrderDetail;
  driver: boolean;
  onClose: () => void;
  onEdit: () => void;
  onChanged: (message: string) => void;
}) {
  const [next, setNext] = useState<OrderStatus | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const mainAction = statusAction(order.status);
  const canEdit = !driver && canEditOrder(order);
  const secondary = driver
    ? []
    : orderTransitions[order.status].filter(
        (status) => status !== mainAction && status !== 'planned',
      );
  async function change(status: OrderStatus) {
    setSaving(true);
    setError(null);
    try {
      await updateOrderStatus(order.id, order.version, status, reason);
      setNext(null);
      setReason('');
      onChanged(`Zakázka ${order.number} · ${states[status]}`);
    } catch (issue) {
      setError(issue);
    } finally {
      setSaving(false);
    }
  }
  const measure = (value: number | null, unit: string) =>
    value === null ? '—' : `${formatMeasure.format(value / 1000)} ${unit}`;
  return (
    <Dialog title={order.number} onClose={() => !saving && onClose()}>
      <div className="order-dialog order-detail">
        <div className="order-detail-state">
          <Badge status={order.status} />
          {order.customer_name && <span>{order.customer_name}</span>}
        </div>
        <div className="order-detail-route">
          <div>
            <small>Nakládka</small>
            <h3>{order.pickup}</h3>
            <span>
              {fullDate(order.starts_at)} · {time(order.starts_at)}
            </span>
          </div>
          <ArrowRight size={18} aria-hidden="true" />
          <div>
            <small>Vykládka</small>
            <h3>{order.delivery}</h3>
            <span>
              {fullDate(order.ends_at)} · {time(order.ends_at)}
            </span>
          </div>
        </div>
        {!!order.issues.length && (
          <section className="order-detail-warning">
            <h3>Ke kontrole</h3>
            <ul className="order-issues">
              {order.issues.map((issue) => (
                <li key={issue.message}>
                  <AlertTriangle size={15} />
                  {issue.message}
                </li>
              ))}
            </ul>
          </section>
        )}
        <dl className="order-detail-data">
          <div>
            <dt>Řidič</dt>
            <dd>{order.driver_name ?? 'Nepřiřazen'}</dd>
          </div>
          <div>
            <dt>Tahač / návěs</dt>
            <dd>
              {order.plate ?? '—'} / {order.trailer_plate ?? '—'}
            </dd>
          </div>
          <div>
            <dt>Náklad</dt>
            <dd>
              {Object.hasOwn(orderMaterials, order.material)
                ? orderMaterials[order.material]
                : order.material}
            </dd>
          </div>
          <div>
            <dt>Hmotnost / objem</dt>
            <dd>
              {measure(order.weight_kg, 't')} / {measure(order.volume_milli, 'm³')}
            </dd>
          </div>
          {order.price_cents !== undefined && (
            <div>
              <dt>Cena</dt>
              <dd>{order.price_cents === null ? '—' : money.format(order.price_cents / 100)}</dd>
            </div>
          )}
          {Boolean(order.requires_crane || order.requires_trailer) && (
            <div>
              <dt>Požadavky</dt>
              <dd>
                {[
                  order.requires_crane ? 'Hydraulická ruka' : '',
                  order.requires_trailer ? 'Návěs' : '',
                ]
                  .filter(Boolean)
                  .join(', ')}
              </dd>
            </div>
          )}
          {order.actual_start !== null && (
            <div>
              <dt>Skutečný začátek</dt>
              <dd>{orderMoment(order.actual_start)}</dd>
            </div>
          )}
          {order.actual_end !== null && (
            <div>
              <dt>Skutečný konec</dt>
              <dd>{orderMoment(order.actual_end)}</dd>
            </div>
          )}
        </dl>
        {order.note && (
          <section>
            <h3>Poznámka pro řidiče</h3>
            <p className="order-note">{order.note}</p>
          </section>
        )}
        {order.cancellationReason && (
          <section>
            <h3>Důvod zrušení</h3>
            <p className="order-note">{order.cancellationReason}</p>
          </section>
        )}
        {!!order.history.length && (
          <details className="order-history">
            <summary>Historie stavů</summary>
            <ol>
              {order.history.map((event, index) => (
                <li key={index}>
                  <strong>{states[event.new_status]}</strong>
                  <span>
                    {orderMoment(event.created_at)} · {event.actor_name}
                  </span>
                </li>
              ))}
            </ol>
          </details>
        )}
        <Message error={error} />
        {next === 'cancelled' ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void change('cancelled');
            }}
          >
            <Field
              label={order.status === 'in_progress' ? 'Důvod zrušení (povinný)' : 'Důvod zrušení'}
            >
              <textarea
                rows={2}
                maxLength={1000}
                value={reason}
                required={order.status === 'in_progress'}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
            <div className="order-dialog-actions">
              <Button secondary disabled={saving} onClick={() => setNext(null)}>
                Zpět
              </Button>
              <Button type="submit" className="order-danger" disabled={saving}>
                Potvrdit zrušení
              </Button>
            </div>
          </form>
        ) : (
          <div className="order-dialog-actions">
            {secondary.map((status) => (
              <Button
                key={status}
                secondary
                disabled={saving}
                onClick={() => (status === 'cancelled' ? setNext(status) : void change(status))}
              >
                {order.status === 'cancelled' ? 'Obnovit zakázku' : actionLabel(status)}
              </Button>
            ))}
            {canEdit && (
              <Button secondary={!!mainAction} disabled={saving} onClick={onEdit}>
                <Pencil size={15} /> {order.status === 'waiting' ? 'Upravit a přiřadit' : 'Upravit'}
              </Button>
            )}
            {mainAction && (
              <Button
                disabled={saving || (mainAction === 'in_progress' && !!order.issues.length)}
                onClick={() => void change(mainAction)}
              >
                {actionLabel(mainAction)}
              </Button>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

export function AbsenceConflictList({
  conflicts,
  open,
}: {
  conflicts: AbsenceOrderConflict[];
  open?: (id: string) => void;
}) {
  return (
    <ul className="absence-conflict-list">
      {conflicts.map((conflict) => (
        <li key={conflict.id}>
          {open ? (
            <button type="button" className="order-link" onClick={() => open(conflict.id)}>
              {conflict.number}
            </button>
          ) : (
            <strong>{conflict.number}</strong>
          )}
          <span>
            {orderSlot({ starts_at: conflict.overlapStart, ends_at: conflict.overlapEnd })}
          </span>
          <span>
            {conflict.pickup} → {conflict.delivery}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function AbsenceDialog({
  day,
  options,
  onClose,
  onSaved,
}: {
  day: string;
  options: OrderOptions;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [employeeId, setEmployeeId] = useState('');
  const [from, setFrom] = useState(day);
  const [to, setTo] = useState(day);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const [checked, setChecked] = useState<{
    key: string;
    conflicts: AbsenceOrderConflict[] | null;
  }>();
  const validDay = (value: string) =>
    value.length === 10 && value >= '1900-01-01' && value <= '9998-12-31';
  const reversed = !!(from && to && to < from);
  const period =
    employeeId && !reversed && validDay(from) && validDay(to)
      ? {
          employeeId,
          startsAt: new Date(planningDayWindow(from).start).toISOString(),
          endsAt: new Date(planningDayWindow(to).end).toISOString(),
        }
      : null;
  const checkKey = period ? JSON.stringify(period) : '';
  const check = checked?.key === checkKey ? checked : undefined;
  useEffect(() => {
    if (!checkKey) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const { conflicts } = await api<{ conflicts: AbsenceOrderConflict[] }>(
          '/dispatch/absences/check',
          { method: 'POST', body: JSON.parse(checkKey) },
        );
        if (active) setChecked({ key: checkKey, conflicts });
      } catch {
        if (active) setChecked({ key: checkKey, conflicts: null });
      }
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [checkKey]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!period || !check || saving) return;
    const kind = new FormData(event.currentTarget).get('kind');
    setSaving(true);
    setError(null);
    try {
      await api('/dispatch/absences', {
        method: 'POST',
        body: { ...period, kind },
      });
      onSaved();
    } catch (issue) {
      setError(issue);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog title="Zapsat nepřítomnost" onClose={() => !saving && onClose()}>
      <form className="order-dialog order-form" onSubmit={save}>
        <div className="order-form-grid">
          <Field label="Řidič">
            <select
              name="employeeId"
              required
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
            >
              <option value="" disabled>
                Vyberte řidiče
              </option>
              {options.drivers
                .filter((driver) => driver.active)
                .map((driver) => (
                  <option key={driver.id} value={driver.id}>
                    {driver.first_name} {driver.last_name}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Důvod">
            <select name="kind">
              {(Object.keys(absenceLabels) as AbsenceKind[]).map((kind) => (
                <option key={kind} value={kind}>
                  {absenceLabels[kind]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="První den">
            <input
              type="date"
              name="from"
              min="1900-01-01"
              max="9998-12-31"
              required
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </Field>
          <Field label="Poslední den" hint="Zahrnuje celý poslední den.">
            <input
              type="date"
              name="to"
              min="1900-01-01"
              max="9998-12-31"
              required
              value={to}
              onChange={(e) => setTo(e.target.value)}
              aria-invalid={reversed || undefined}
              aria-describedby={reversed ? 'absence-range-error' : undefined}
            />
          </Field>
        </div>
        {reversed && (
          <p id="absence-range-error" className="error" role="alert">
            Poslední den musí být stejný jako první den nebo pozdější.
          </p>
        )}
        <div aria-live="polite" className="absence-preview">
          {checkKey &&
            (check?.conflicts?.length ? (
              <div className="absence-conflicts">
                <h3>
                  <AlertTriangle size={16} aria-hidden="true" /> Řidič má v tomto termínu zakázky
                </h3>
                <AbsenceConflictList conflicts={check.conflicts} />
                <p>Po uložení se dotčené zakázky označí v dispečinku.</p>
              </div>
            ) : (
              <p className="absence-preview-status">
                {!check
                  ? 'Ověřuji zakázky řidiče…'
                  : check.conflicts === null
                    ? 'Zakázky se teď nepodařilo ověřit. Případné kolize se zobrazí po uložení v dispečinku.'
                    : 'Termín je bez kolize se zakázkami.'}
              </p>
            ))}
        </div>
        <Message error={error} />
        <div className="order-dialog-actions">
          <Button secondary disabled={saving} onClick={onClose}>
            Zpět
          </Button>
          <Button type="submit" disabled={saving || !period || !check}>
            Uložit nepřítomnost
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
