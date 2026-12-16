import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  orderStatuses,
  type DispatchDay,
  type Order,
  type OrderDetail,
  type OrderList,
  type OrderOptions,
  type OrderStatus,
} from '../../shared/types';
import { planningDate, planningDayWindow, shiftPlanningDate } from '../../shared/planning-time';
import { api } from '../api';
import { Badge, Button, Dialog, Field, Message } from '../components/ui';
import { fullDate, shortDate, states } from '../lib/format';
import { absenceLabels, money, orderSlot } from '../lib/order-format';
import { OrderForm } from './OrderForm';
import {
  AbsenceConflictList,
  AbsenceDialog,
  OrderDetailDialog,
  actionLabel,
  statusAction,
  updateOrderStatus,
} from './OrderDialogs';

function useOrderData<T>(url: string, revision: number) {
  const [snapshot, setSnapshot] = useState<{ url: string; data: T }>();
  const [failed, setFailed] = useState<{ url: string; error: unknown; revision: number }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!url) return;
    let active = true;
    api<T>(url).then(
      (data) => {
        if (active) {
          setSnapshot({ url, data });
          setFailed(undefined);
        }
      },
      (error) => {
        if (active) setFailed({ url, error, revision });
      },
    );
    return () => {
      active = false;
    };
  }, [url, revision, retry]);
  return {
    data: snapshot?.url === url ? snapshot.data : undefined,
    error: failed?.url === url && failed.revision === revision ? failed.error : undefined,
    retry: () => {
      setFailed(undefined);
      setRetry((value) => value + 1);
    },
  };
}

function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    !!error && (
      <div className="order-load-error">
        <Message error={error} />
        <Button secondary onClick={retry}>
          Načíst znovu
        </Button>
      </div>
    )
  );
}

function OrderTable({
  rows,
  day,
  driver,
  pending,
  open,
  assign,
  onStatus,
}: {
  rows: Order[];
  day?: string;
  driver: boolean;
  pending?: string;
  open: (id: string) => void;
  assign?: (id: string) => void;
  onStatus?: (order: Order, next: OrderStatus) => void;
}) {
  const showPrice = !day && !driver && rows.some((order) => order.price_cents != null);
  return (
    <table className={`order-table ${day ? 'daily-table' : ''}`}>
      <thead>
        <tr>
          {day && <th scope="col">Čas</th>}
          <th scope="col">Zakázka a trasa</th>
          {!day && <th scope="col">Termín</th>}
          <th scope="col">Řidič a souprava</th>
          <th scope="col">Stav</th>
          {showPrice && (
            <th scope="col" className="order-price">
              Cena
            </th>
          )}
          <th scope="col">
            <span className="order-sr-only">Akce</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((order) => {
          const next = day && statusAction(order.status);
          const needsReview = next === 'in_progress' && !!order.issues.length;
          const plates = [order.plate, order.trailer_plate].filter(Boolean).join(' / ');
          return (
            <tr key={order.id}>
              {day && <td className="order-time">{orderSlot(order, day)}</td>}
              <td className="order-identity">
                <button type="button" className="order-link" onClick={() => open(order.id)}>
                  {order.number}
                </button>
                <div className="order-route">
                  <span>{order.pickup}</span>
                  <ArrowRight size={13} aria-label="do" />
                  <span>{order.delivery}</span>
                </div>
                {order.customer_name && <small>{order.customer_name}</small>}
              </td>
              {!day && <td className="order-time">{orderSlot(order)}</td>}
              <td className="order-rig">
                <span>{order.driver_name ?? 'Nepřiřazen'}</span>
                <small>{plates || '—'}</small>
              </td>
              <td className="order-row-state">
                <Badge status={order.status} />
                {!!order.issues.length && (
                  <span className="order-row-warning">
                    <AlertTriangle size={13} /> Ke kontrole
                  </span>
                )}
              </td>
              {showPrice && (
                <td className={`order-price${order.price_cents == null ? ' no-price' : ''}`}>
                  {order.price_cents == null ? '—' : money.format(order.price_cents / 100)}
                </td>
              )}
              <td className="order-row-action">
                {next && onStatus ? (
                  <Button
                    secondary
                    disabled={!!pending}
                    onClick={() => (needsReview ? open(order.id) : onStatus(order, next))}
                  >
                    {pending === order.id
                      ? 'Ukládám…'
                      : needsReview
                        ? 'Zkontrolovat'
                        : actionLabel(next)}
                  </Button>
                ) : assign && order.status === 'waiting' ? (
                  <Button secondary onClick={() => assign(order.id)}>
                    Přiřadit
                  </Button>
                ) : (
                  <button
                    className="icon-button"
                    onClick={() => open(order.id)}
                    aria-label={`Detail ${order.number}`}
                  >
                    <ChevronRight size={18} />
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const initialFilters = {
  q: '',
  status: '',
  from: '',
  to: '',
  employee: '',
  equipment: '',
  sort: 'newest',
  page: '1',
};
function OrdersList({
  driver,
  options,
  revision,
  open,
}: {
  driver: boolean;
  options?: OrderOptions;
  revision: number;
  open: (id: string) => void;
}) {
  const [filters, setFilters] = useState(initialFilters);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(false);
  const set = (key: keyof typeof filters, value: string) =>
    setFilters((previous) => ({
      ...previous,
      page: '1',
      [key]: value,
    }));
  useEffect(() => {
    if (search === filters.q) return;
    const timer = setTimeout(() => set('q', search), 220);
    return () => clearTimeout(timer);
  }, [search, filters.q]);
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
  const invalidRange = !!(filters.from && filters.to && filters.to < filters.from);
  const remote = useOrderData<OrderList>(invalidRange ? '' : `/orders?${query}`, revision);
  const activeFilters = [filters.from, filters.to, filters.employee, filters.equipment].filter(
    Boolean,
  ).length;
  const filtered = !!(filters.status || filters.q || activeFilters);
  const visibleStatuses = orderStatuses.filter((status) => !driver || status !== 'waiting');
  function reset() {
    setSearch('');
    setFilters(initialFilters);
  }
  return (
    <>
      <div className="order-tabs" role="group" aria-label="Stav zakázky">
        {['', ...visibleStatuses].map((status) => (
          <button
            type="button"
            key={status}
            aria-pressed={status === filters.status}
            onClick={() => set('status', status)}
          >
            {status ? states[status] : 'Všechny'}
          </button>
        ))}
      </div>
      <label className="order-mobile-status">
        <span>Stav</span>
        <select value={filters.status} onChange={(e) => set('status', e.target.value)}>
          <option value="">Všechny zakázky</option>
          {visibleStatuses.map((status) => (
            <option value={status} key={status}>
              {states[status]}
            </option>
          ))}
        </select>
      </label>
      <div className="order-toolbar">
        <label className="order-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            aria-label="Hledat zakázky"
            placeholder="Číslo, místo, zákazník nebo SPZ"
            maxLength={160}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <button
          className="btn-secondary"
          type="button"
          aria-expanded={expanded}
          aria-controls="order-filter-fields"
          onClick={() => setExpanded(!expanded)}
        >
          <SlidersHorizontal size={15} /> Filtry{activeFilters ? ` (${activeFilters})` : ''}
        </button>
        <label className="order-sort">
          <ArrowDown size={15} aria-hidden="true" />
          <select
            aria-label="Řadit zakázky"
            value={filters.sort}
            onChange={(e) => set('sort', e.target.value)}
          >
            <option value="newest">Nejnovější</option>
            <option value="earliest">Termín vzestupně</option>
            <option value="latest">Termín sestupně</option>
            <option value="number">Číslo zakázky</option>
            {!driver && <option value="price">Nejvyšší cena</option>}
          </select>
        </label>
      </div>
      <div id="order-filter-fields" hidden={!expanded}>
        {expanded && (
          <div className="order-filter-fields">
            <Field label="Od">
              <input
                type="date"
                min="1900-01-01"
                max="9998-12-31"
                value={filters.from}
                onChange={(e) => set('from', e.target.value)}
              />
            </Field>
            <Field label="Do">
              <input
                type="date"
                min="1900-01-01"
                max="9998-12-31"
                value={filters.to}
                aria-invalid={invalidRange || undefined}
                aria-describedby={invalidRange ? 'order-range-error' : undefined}
                onChange={(e) => set('to', e.target.value)}
              />
            </Field>
            {!driver && (
              <>
                <Field label="Řidič">
                  <select
                    value={filters.employee}
                    onChange={(e) => set('employee', e.target.value)}
                  >
                    <option value="">Všichni</option>
                    {options?.drivers.map((driver) => (
                      <option key={driver.id} value={driver.id}>
                        {driver.first_name} {driver.last_name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Technika">
                  <select
                    value={filters.equipment}
                    onChange={(e) => set('equipment', e.target.value)}
                  >
                    <option value="">Všechna</option>
                    <optgroup label="Tahače">
                      {options?.vehicles.map((vehicle) => (
                        <option key={vehicle.id} value={vehicle.id}>
                          {vehicle.plate}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Návěsy">
                      {options?.trailers.map((trailer) => (
                        <option key={trailer.id} value={trailer.id}>
                          {trailer.plate}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </Field>
              </>
            )}
            <Button secondary onClick={reset}>
              Vymazat filtry
            </Button>
          </div>
        )}
      </div>
      {invalidRange && (
        <p id="order-range-error" className="error" role="alert">
          Datum Do musí být stejné jako datum Od nebo pozdější.
        </p>
      )}
      <LoadError error={remote.error} retry={remote.retry} />
      {remote.data ? (
        <section aria-label="Seznam zakázek" className="order-results">
          <p className="order-result-count" aria-live="polite">
            Počet zakázek <strong>{remote.data.total}</strong>
          </p>
          {remote.data.orders.length ? (
            <OrderTable rows={remote.data.orders} driver={driver} open={open} />
          ) : (
            <OrderEmpty
              title={filtered ? 'Žádná zakázka neodpovídá filtrům' : 'Zatím žádné zakázky'}
            />
          )}
          {remote.data.pages > 1 && (
            <div className="order-pagination" aria-label="Stránky zakázek">
              <Button
                secondary
                disabled={remote.data.page <= 1}
                onClick={() => set('page', String(remote.data!.page - 1))}
              >
                <ChevronLeft size={16} /> Předchozí
              </Button>
              <span>
                {remote.data.page} / {remote.data.pages}
              </span>
              <Button
                secondary
                disabled={remote.data.page >= remote.data.pages}
                onClick={() => set('page', String(remote.data!.page + 1))}
              >
                Další <ChevronRight size={16} />
              </Button>
            </div>
          )}
        </section>
      ) : (
        !invalidRange &&
        !remote.error && (
          <p className="order-loading" role="status">
            Načítám zakázky…
          </p>
        )
      )}
    </>
  );
}

function OrderEmpty({ title }: { title: string }) {
  return (
    <div className="order-empty">
      <ClipboardList size={23} aria-hidden="true" />
      <p>{title}</p>
    </div>
  );
}

function DispatchBoard({
  day,
  setDay,
  driver,
  revision,
  open,
  assign,
  addAbsence,
  changed,
}: {
  day: string;
  setDay: (day: string) => void;
  driver: boolean;
  revision: number;
  open: (id: string) => void;
  assign?: (id: string) => void;
  addAbsence: () => void;
  changed: (message: string) => void;
}) {
  const remote = useOrderData<DispatchDay>(`/dispatch?day=${day}`, revision);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [filter, setFilter] = useState<'all' | 'waiting' | 'in_progress' | 'warnings'>('all');
  const data = remote.data;
  const orders = data?.orders ?? [];
  const absencesWithConflicts = data?.absences.filter((absence) => absence.conflicts.length) ?? [];
  const warnings = orders.filter((order) => order.issues.length);
  const groups = {
    all: {
      label: 'Všechny zakázky',
      rows: orders,
      empty: 'Na tento den nejsou zapsané žádné zakázky.',
    },
    waiting: {
      label: 'Čeká na přiřazení',
      rows: orders.filter((order) => order.status === 'waiting'),
      empty: 'Žádná zakázka nečeká na přiřazení.',
    },
    in_progress: {
      label: 'Na cestě',
      rows: orders.filter((order) => order.status === 'in_progress'),
      empty: 'V tomto dni žádná zakázka právě neprobíhá.',
    },
    warnings: {
      label: 'Ke kontrole',
      rows: warnings,
      empty: 'V tomto dni žádná zakázka nevyžaduje kontrolu.',
    },
  };
  const groupsOnScreen = driver
    ? (['all', 'in_progress', 'warnings'] as const)
    : (['all', 'waiting', 'in_progress', 'warnings'] as const);
  const current = groups[filter];
  function selectDay(next: string) {
    setError(null);
    setDay(next);
  }
  async function change(order: Order, status: OrderStatus) {
    setPending(order.id);
    setError(null);
    try {
      await updateOrderStatus(order.id, order.version, status);
      changed(`Zakázka ${order.number} · ${states[status]}`);
    } catch (issue) {
      setError(issue);
      remote.retry();
    } finally {
      setPending(undefined);
    }
  }
  async function removeAbsence(id: string) {
    if (!window.confirm('Odebrat zapsanou nepřítomnost?')) return;
    setError(null);
    setPending(id);
    try {
      await api(`/dispatch/absences/${encodeURIComponent(id)}`, { method: 'DELETE' });
      changed('Nepřítomnost odebrána.');
    } catch (issue) {
      setError(issue);
    } finally {
      setPending(undefined);
    }
  }
  const today = planningDate();
  return (
    <>
      <div className="dispatch-date-bar">
        <div className="dispatch-date">
          <CalendarDays size={18} aria-hidden="true" />
          <h2>{fullDate(planningDayWindow(day).start)}</h2>
        </div>
        <div className="dispatch-date-controls">
          <button
            className="icon-button"
            aria-label="Předchozí den"
            disabled={day <= '1900-01-01'}
            onClick={() => selectDay(shiftPlanningDate(day, -1))}
          >
            <ChevronLeft size={17} />
          </button>
          <input
            type="date"
            min="1900-01-01"
            max="9998-12-31"
            value={day}
            aria-label="Den dispečinku"
            onChange={(e) => {
              if (e.target.validity.valid && /^\d{4}-\d{2}-\d{2}$/.test(e.target.value))
                selectDay(e.target.value);
            }}
          />
          <button
            className="icon-button"
            aria-label="Následující den"
            disabled={day >= '9998-12-31'}
            onClick={() => selectDay(shiftPlanningDate(day, 1))}
          >
            <ChevronRight size={17} />
          </button>
          <Button secondary disabled={day === today} onClick={() => selectDay(today)}>
            Dnes
          </Button>
        </div>
      </div>
      <LoadError error={remote.error} retry={remote.retry} />
      <Message error={error} />
      {data ? (
        <>
          <div
            className={`dispatch-counts ${driver ? 'own-dispatch-counts' : ''}`}
            role="group"
            aria-label="Filtr denního plánu"
          >
            {groupsOnScreen.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={key === filter}
                aria-controls="dispatch-trips"
                className={
                  key === 'warnings' && warnings.length ? 'dispatch-count-warning' : undefined
                }
                onClick={() => setFilter(key)}
              >
                <span>{groups[key].label}</span>
                <strong>{groups[key].rows.length}</strong>
              </button>
            ))}
          </div>
          <div className={`dispatch-grid ${driver ? 'own-dispatch' : ''}`}>
            <section aria-labelledby="trips-title" className="dispatch-trips" id="dispatch-trips">
              <h2 id="trips-title">{filter === 'all' ? 'Jízdy v plánu' : current.label}</h2>
              {current.rows.length ? (
                <OrderTable
                  rows={current.rows}
                  day={day}
                  driver={driver}
                  open={open}
                  assign={assign}
                  onStatus={change}
                  pending={pending}
                />
              ) : (
                <OrderEmpty title={current.empty} />
              )}
            </section>
            {!driver && (
              <aside className="dispatch-rail">
                <section aria-labelledby="warnings-title">
                  <h2 id="warnings-title">
                    <AlertTriangle size={15} aria-hidden="true" /> Ke kontrole
                  </h2>
                  <div className="dispatch-rail-body">
                    {warnings.length ? (
                      <ul>
                        {warnings.map((order) => (
                          <li key={order.id}>
                            <button
                              className="order-link"
                              type="button"
                              onClick={() => open(order.id)}
                            >
                              {order.number} <ChevronRight size={15} />
                            </button>
                            <p>
                              {order.issues[0].message}
                              {order.issues.length > 1 ? ` (+${order.issues.length - 1})` : ''}
                            </p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>V denním plánu nejsou zjištěné konflikty.</p>
                    )}
                  </div>
                </section>
                <section aria-labelledby="absences-title">
                  <h2 id="absences-title">Nepřítomnost řidičů</h2>
                  {absencesWithConflicts.length > 0 && (
                    <div className="absence-conflicts dispatch-absence-conflicts">
                      <h3>
                        <AlertTriangle size={16} aria-hidden="true" /> Zakázky v kolizi
                      </h3>
                      {absencesWithConflicts.map((absence) => (
                        <div className="absence-conflict-driver" key={absence.id}>
                          <strong>
                            {absence.driver_name} · {absenceLabels[absence.kind]}
                          </strong>
                          <AbsenceConflictList conflicts={absence.conflicts} open={open} />
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="dispatch-rail-body">
                    {data.absences.length ? (
                      <ul>
                        {data.absences.map((absence) => (
                          <li className="dispatch-absence" key={absence.id}>
                            <div>
                              <strong>{absence.driver_name}</strong>
                              <p>
                                {absenceLabels[absence.kind]} · {shortDate(absence.starts_at)}
                                {planningDate(absence.starts_at) ===
                                planningDate(absence.ends_at - 1)
                                  ? ''
                                  : ` – ${shortDate(absence.ends_at - 1)}`}
                              </p>
                            </div>
                            <button
                              className="icon-button"
                              disabled={!!pending}
                              onClick={() => void removeAbsence(absence.id)}
                              aria-label={`Odebrat nepřítomnost, ${absence.driver_name}`}
                            >
                              <Trash2 size={15} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>Pro tento den není zapsaná žádná nepřítomnost.</p>
                    )}
                    <Button secondary onClick={addAbsence}>
                      <Plus size={16} /> Zapsat nepřítomnost
                    </Button>
                  </div>
                </section>
              </aside>
            )}
          </div>
        </>
      ) : (
        !remote.error && (
          <p className="order-loading" role="status">
            Načítám denní plán…
          </p>
        )
      )}
    </>
  );
}

const selectedOrder = () => new URLSearchParams(window.location.search).get('zakazka');
export function OrderWorkspace({ dispatch, driver }: { dispatch: boolean; driver: boolean }) {
  const [day, setDay] = useState(() => planningDate());
  const [selected, setSelected] = useState(selectedOrder);
  const [mode, setMode] = useState<'new' | 'edit' | 'absence' | null>(null);
  const [revision, setRevision] = useState(0);
  const options = useOrderData<OrderOptions>(driver ? '' : '/orders/options', revision);
  const detail = useOrderData<OrderDetail>(
    selected ? `/orders/${encodeURIComponent(selected)}` : '',
    revision,
  );
  useEffect(() => {
    const pop = () => {
      setSelected(selectedOrder());
      setMode(null);
    };
    window.addEventListener('popstate', pop);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setRevision((value) => value + 1);
    }, 30_000);
    return () => {
      window.removeEventListener('popstate', pop);
      window.clearInterval(timer);
    };
  }, []);
  function open(id: string | null, edit = false) {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('zakazka', id);
    else url.searchParams.delete('zakazka');
    window.history[id && !selected ? 'pushState' : 'replaceState'](null, '', url);
    setSelected(id);
    setMode(edit ? 'edit' : null);
  }
  function changed(message: string) {
    setRevision((value) => value + 1);
    window.dispatchEvent(new CustomEvent('forester:toast', { detail: message }));
  }
  const closeForm = () => setMode(null);
  const title = dispatch ? 'Dispečink' : driver ? 'Moje zakázky' : 'Zakázky';
  return (
    <div className="order-screen">
      <div className="order-page-heading">
        <div>
          <h1>{title}</h1>
          <p>
            {dispatch
              ? driver
                ? 'Vaše jízdy a soupravy pro vybraný den.'
                : 'Denní plán přeprav, obsazení a dostupnost řidičů.'
              : 'Evidence přeprav a jejich stavů.'}
          </p>
        </div>
        {!driver && (
          <Button onClick={() => setMode('new')}>
            <Plus size={17} /> Nová zakázka
          </Button>
        )}
      </div>
      {!driver && !mode && <LoadError error={options.error} retry={options.retry} />}
      {dispatch ? (
        <DispatchBoard
          day={day}
          setDay={setDay}
          driver={driver}
          revision={revision}
          open={open}
          assign={driver ? undefined : (id) => open(id, true)}
          addAbsence={() => setMode('absence')}
          changed={changed}
        />
      ) : (
        <OrdersList driver={driver} options={options.data} revision={revision} open={open} />
      )}
      {mode && (!options.data || (mode === 'edit' && !detail.data)) && (
        <Dialog title="Příprava formuláře" onClose={closeForm}>
          <div className="order-dialog">
            <LoadError
              error={options.error ?? detail.error}
              retry={options.error ? options.retry : detail.retry}
            />
            {!options.error && !detail.error && <p role="status">Načítám údaje pro formulář…</p>}
          </div>
        </Dialog>
      )}
      {(mode === 'new' || mode === 'edit') && options.data && (mode === 'new' || detail.data) && (
        <OrderForm
          key={mode === 'new' ? 'new' : detail.data?.id}
          day={day}
          order={mode === 'edit' ? detail.data : undefined}
          options={options.data}
          onClose={closeForm}
          onConflict={detail.retry}
          onSaved={(result) => {
            changed(`Zakázka ${result.number} byla uložena.`);
            open(result.id);
          }}
        />
      )}
      {mode === 'absence' && options.data && (
        <AbsenceDialog
          day={day}
          options={options.data}
          onClose={closeForm}
          onSaved={() => {
            closeForm();
            changed('Nepřítomnost zapsána.');
          }}
        />
      )}
      {!mode &&
        selected &&
        (detail.data ? (
          <OrderDetailDialog
            key={detail.data.id}
            order={detail.data}
            driver={driver}
            onClose={() => open(null)}
            onEdit={() => setMode('edit')}
            onChanged={changed}
          />
        ) : (
          <Dialog title="Detail zakázky" onClose={() => open(null)}>
            <div className="order-dialog">
              <LoadError error={detail.error} retry={detail.retry} />
              {!detail.error && <p role="status">Načítám detail zakázky…</p>}
            </div>
          </Dialog>
        ))}
    </div>
  );
}
