import { useState, type FormEvent } from 'react';
import { AlertTriangle, ArrowRight, Pencil } from 'lucide-react';
import {
  orderMaterials,
  orderTransitions,
  type AbsenceKind,
  type OrderDetail,
  type OrderOptions,
  type OrderStatus,
} from '../../shared/types';
import { planningDayWindow } from '../../shared/planning-time';
import { api } from '../api';
import { Badge, Button, Dialog, Field, Message } from '../components/ui';
import { fullDate, states, time } from '../lib/format';
import { absenceLabels, formatMeasure, money, orderMoment } from '../lib/order-format';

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
  const canEdit = !driver && (order.status === 'waiting' || order.status === 'planned');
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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const from = String(form.get('from'));
    const to = String(form.get('to'));
    if (to < from) {
      setError(
        new Error('Poslední den nepřítomnosti musí následovat po prvním nebo s ním být shodný.'),
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api('/dispatch/absences', {
        method: 'POST',
        body: {
          employeeId: form.get('employeeId'),
          kind: form.get('kind'),
          startsAt: new Date(planningDayWindow(from).start).toISOString(),
          endsAt: new Date(planningDayWindow(to).end).toISOString(),
        },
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
            <select name="employeeId" required defaultValue="">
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
              defaultValue={day}
            />
          </Field>
          <Field label="Poslední den" hint="Zahrnuje celý poslední den.">
            <input
              type="date"
              name="to"
              min="1900-01-01"
              max="9998-12-31"
              required
              defaultValue={day}
            />
          </Field>
        </div>
        <Message error={error} />
        <div className="order-dialog-actions">
          <Button secondary disabled={saving} onClick={onClose}>
            Zpět
          </Button>
          <Button type="submit" disabled={saving}>
            Uložit nepřítomnost
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
