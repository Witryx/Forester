import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, Check } from 'lucide-react';
import {
  orderMaterials,
  type Order,
  type OrderOptions,
  type PlanningIssue,
} from '../../shared/types';
import { parsePlanningTime, planningLocalTime } from '../../shared/planning-time';
import { ApiError, api } from '../api';
import { Button, Dialog, Field, Message } from '../components/ui';
import { canEditOrder, fleetStates } from '../lib/order-format';

function draftFor(day: string, order?: Order) {
  const unit = (value: number | null | undefined, factor: number) =>
    value == null ? '' : String(value / factor);
  return {
    pickup: order?.pickup ?? '',
    delivery: order?.delivery ?? '',
    customerName: order?.customer_name ?? '',
    startsAt: order ? planningLocalTime(order.starts_at) : `${day}T07:00`,
    endsAt: order ? planningLocalTime(order.ends_at) : `${day}T11:00`,
    employeeId: order?.employee_id ?? '',
    vehicleId: order?.vehicle_id ?? '',
    trailerId: order?.trailer_id ?? '',
    material: order?.material ?? 'timber',
    weight: unit(order?.weight_kg, 1000),
    volume: unit(order?.volume_milli, 1000),
    capacity: unit(order?.approved_capacity_kg, 1000),
    price: unit(order?.price_cents, 100),
    requiresCrane: Boolean(order?.requires_crane),
    requiresTrailer: Boolean(order?.requires_trailer),
    note: order?.note ?? '',
    status: order?.status === 'planned' ? ('planned' as const) : ('waiting' as const),
  };
}
type Draft = ReturnType<typeof draftFor>;
type Option = { id: string; label: string; status: string };
const scaled = (value: string, factor: number) =>
  value === '' ? null : Math.round(Number(value) * factor);

function isoInput(value: string, previous?: number) {
  const instant =
    previous !== undefined && planningLocalTime(previous) === value
      ? previous
      : parsePlanningTime(value);
  return instant === null ? null : new Date(instant).toISOString();
}

function ResourceSelect({
  label,
  value,
  options,
  onChange,
  invalid,
}: {
  label: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  return (
    <Field label={label}>
      <select
        value={value}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Nepřiřazeno</option>
        {value && !options.some((option) => option.id === value) && (
          <option value={value}>Odebráno z evidence</option>
        )}
        {options.map((option) => (
          <option value={option.id} key={option.id}>
            {option.label}
            {option.status !== 'available'
              ? ` · ${fleetStates[option.status] ?? option.status}`
              : ''}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function OrderForm({
  day,
  order,
  options,
  onClose,
  onConflict,
  onSaved,
}: {
  day: string;
  order?: Order;
  options: OrderOptions;
  onClose: () => void;
  onConflict: () => void;
  onSaved: (result: { id: string; number: string }) => void;
}) {
  const [baseline, setBaseline] = useState(() => ({ order, draft: draftFor(day, order) }));
  const [draft, setDraft] = useState(baseline.draft);
  const [checked, setChecked] = useState<{
    key: string;
    issues: PlanningIssue[];
    failed: boolean;
  }>();
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setError(null);
  };
  const bind = (
    key:
      | 'pickup'
      | 'delivery'
      | 'customerName'
      | 'startsAt'
      | 'endsAt'
      | 'material'
      | 'weight'
      | 'volume'
      | 'capacity'
      | 'price'
      | 'note',
  ) => ({
    value: draft[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      set(key, e.target.value),
  });
  const stale = order?.version !== baseline.order?.version;
  const editable = !order || canEditOrder(order);
  const startsAt = isoInput(draft.startsAt, baseline.order?.starts_at);
  const endsAt = isoInput(draft.endsAt, baseline.order?.ends_at);
  const validTime = !!startsAt && !!endsAt && endsAt > startsAt;
  const plan = {
    startsAt,
    endsAt,
    employeeId: draft.employeeId || null,
    vehicleId: draft.vehicleId || null,
    trailerId: draft.trailerId || null,
    requiresCrane: draft.requiresCrane,
    requiresTrailer: draft.requiresTrailer,
    weightKg: scaled(draft.weight, 1000),
    approvedCapacityKg: scaled(draft.capacity, 1000),
  };
  const canCheck =
    editable &&
    !stale &&
    validTime &&
    (draft.status === 'planned' || draft.employeeId || draft.vehicleId || draft.trailerId);
  const checkKey = canCheck
    ? JSON.stringify({
        ...plan,
        orderId: order?.id,
        requireAssignment: draft.status === 'planned',
      })
    : '';
  const check = checked?.key === checkKey ? checked : undefined;
  useEffect(() => {
    if (!checkKey) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const result = await api<{ issues: PlanningIssue[] }>('/orders/check', {
          method: 'POST',
          body: JSON.parse(checkKey),
        });
        if (active) setChecked({ key: checkKey, ...result, failed: false });
      } catch {
        if (active) setChecked({ key: checkKey, issues: [], failed: true });
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [checkKey]);
  function chooseDriver(employeeId: string) {
    const rig = options.assignments.find((assignment) => assignment.employee_id === employeeId);
    setDraft((current) => ({
      ...current,
      employeeId,
      vehicleId: rig?.vehicle_id ?? current.vehicleId,
      trailerId: rig ? (rig.trailer_id ?? '') : current.trailerId,
      capacity: rig
        ? rig.approved_capacity_kg == null
          ? ''
          : String(rig.approved_capacity_kg / 1000)
        : current.capacity,
    }));
    setError(null);
  }
  function chooseEquipment(field: 'vehicleId' | 'trailerId', value: string) {
    setDraft((current) => ({ ...current, [field]: value, capacity: '' }));
    setError(null);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || stale || !editable) return;
    if (!validTime) {
      setError(
        new Error(
          !startsAt || !endsAt
            ? 'Zadejte platný termín v pražském čase.'
            : 'Konec musí být po začátku.',
        ),
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await api<{ id: string; number: string }>(
        order ? `/orders/${encodeURIComponent(order.id)}` : '/orders',
        {
          method: order ? 'PATCH' : 'POST',
          body: {
            ...plan,
            pickup: draft.pickup,
            delivery: draft.delivery,
            customerName: draft.customerName,
            material: draft.material,
            volumeMilli: scaled(draft.volume, 1000),
            priceCents: scaled(draft.price, 100),
            note: draft.note,
            status: draft.status,
            version: baseline.order?.version,
          },
        },
      );
      onSaved(result);
    } catch (issue) {
      setError(issue);
      if (order && issue instanceof ApiError && issue.status === 409) onConflict();
    } finally {
      setSaving(false);
    }
  }
  const invalid = (field: PlanningIssue['field']) =>
    !!check?.issues.some((issue) => issue.field === field);
  const dirty = Object.keys(baseline.draft).some(
    (key) => draft[key as keyof Draft] !== baseline.draft[key as keyof Draft],
  );
  function reloadOrder() {
    if (dirty && !window.confirm('Zahodit neuložené změny?')) return;
    if (!editable) {
      onClose();
      return;
    }
    const current = draftFor(day, order);
    setBaseline({ order, draft: current });
    setDraft(current);
    setChecked(undefined);
    setError(null);
  }
  return (
    <Dialog
      title={order ? `Upravit ${order.number}` : 'Nová zakázka'}
      onClose={() => !saving && onClose()}
      dirty={dirty}
    >
      <form className="order-dialog order-form" onSubmit={save}>
        <section>
          <h3>Trasa a termín</h3>
          <div className="order-form-grid">
            <Field label="Nakládka">
              <input required minLength={2} maxLength={160} {...bind('pickup')} />
            </Field>
            <Field label="Vykládka">
              <input required minLength={2} maxLength={160} {...bind('delivery')} />
            </Field>
            <Field label="Začátek">
              <input required type="datetime-local" {...bind('startsAt')} />
            </Field>
            <Field label="Konec">
              <input required type="datetime-local" {...bind('endsAt')} />
            </Field>
            <Field label="Zákazník">
              <input list="order-customer-names" maxLength={160} {...bind('customerName')} />
              <datalist id="order-customer-names">
                {options.customers.map((customer) => (
                  <option value={customer.name} key={customer.id} />
                ))}
              </datalist>
            </Field>
          </div>
        </section>
        <section>
          <h3>Řidič a souprava</h3>
          <div className="order-form-grid">
            <ResourceSelect
              label="Řidič"
              value={draft.employeeId}
              invalid={invalid('employeeId')}
              onChange={chooseDriver}
              options={options.drivers.map((driver) => ({
                ...driver,
                label: `${driver.first_name} ${driver.last_name}`,
              }))}
            />
            <ResourceSelect
              label="Tahač"
              value={draft.vehicleId}
              invalid={invalid('vehicleId')}
              onChange={(id) => chooseEquipment('vehicleId', id)}
              options={options.vehicles.map((vehicle) => ({ ...vehicle, label: vehicle.plate }))}
            />
            <ResourceSelect
              label="Návěs"
              value={draft.trailerId}
              invalid={invalid('trailerId')}
              onChange={(id) => chooseEquipment('trailerId', id)}
              options={options.trailers.map((trailer) => ({ ...trailer, label: trailer.plate }))}
            />
            <Field label="Schválená kapacita soupravy (t)">
              <input
                type="number"
                min=".001"
                max="100"
                step=".001"
                aria-invalid={invalid('approvedCapacityKg') || undefined}
                {...bind('capacity')}
              />
            </Field>
          </div>
          <div className="order-checks">
            <label>
              <input
                type="checkbox"
                checked={draft.requiresCrane}
                onChange={(e) => set('requiresCrane', e.target.checked)}
              />{' '}
              Vyžaduje hydraulickou ruku
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.requiresTrailer}
                onChange={(e) => set('requiresTrailer', e.target.checked)}
              />{' '}
              Vyžaduje návěs
            </label>
          </div>
          <div className="order-planning-status">
            <Field
              label="Uložit ve stavu"
              hint={
                draft.status === 'waiting'
                  ? 'Čekající zakázka neblokuje řidiče ani techniku.'
                  : 'Naplánování rezervuje soupravu na celý termín.'
              }
            >
              <select
                value={draft.status}
                onChange={(e) => set('status', e.target.value as Draft['status'])}
              >
                <option value="waiting">Čeká na přiřazení</option>
                <option value="planned">Naplánováno</option>
              </select>
            </Field>
            {checkKey && (
              <div className="order-plan-feedback" aria-live="polite">
                {check?.issues.length ? (
                  <ul className="order-issues">
                    {check.issues.map((issue) => (
                      <li key={issue.message}>
                        <AlertTriangle size={15} />
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                ) : check?.failed ? (
                  <span>Kontrola se teď nezdařila. Dostupnost ověří server při uložení.</span>
                ) : check ? (
                  <span className="order-plan-ok">
                    <Check size={16} /> Vybrané prostředky jsou v termínu dostupné.
                  </span>
                ) : (
                  <span>Ověřuji dostupnost…</span>
                )}
              </div>
            )}
          </div>
        </section>
        <section>
          <h3>Náklad a pokyny</h3>
          <div className="order-form-grid">
            <Field label="Druh nákladu">
              <select {...bind('material')}>
                {!Object.hasOwn(orderMaterials, draft.material) && (
                  <option>{draft.material}</option>
                )}
                {Object.entries(orderMaterials).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Hmotnost (t)">
              <input type="number" min=".001" max="100" step=".001" {...bind('weight')} />
            </Field>
            <Field label="Objem (m³)">
              <input type="number" min="0" max="10000" step=".001" {...bind('volume')} />
            </Field>
            <Field label="Cena (Kč)">
              <input type="number" min="0" max="100000000" step=".01" {...bind('price')} />
            </Field>
          </div>
          <Field label="Poznámka pro řidiče">
            <textarea rows={2} maxLength={1000} {...bind('note')} />
          </Field>
        </section>
        <div className="order-save">
          {stale || !editable ? (
            <div className="order-edit-conflict" role="status">
              <span>
                {editable
                  ? 'Zakázka se mezitím změnila. Pro další úpravy načtěte její aktuální verzi.'
                  : 'Zakázku v aktuálním stavu už nelze upravit.'}
              </span>
              <Button secondary disabled={saving} onClick={reloadOrder}>
                {editable ? 'Načíst aktuální verzi' : 'Zobrazit detail'}
              </Button>
            </div>
          ) : (
            <Message error={error} />
          )}
          <div className="order-dialog-actions">
            <Button
              secondary
              disabled={saving}
              onClick={() => {
                if (!dirty || window.confirm('Zahodit neuložené změny?')) onClose();
              }}
            >
              Zpět
            </Button>
            <Button type="submit" disabled={saving || stale || !editable}>
              {saving ? 'Ukládám…' : 'Uložit zakázku'}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
