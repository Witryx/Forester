import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Link2,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Truck,
  Upload,
  UsersRound,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api';
import { Button, Dialog, Field, Message } from '../components/ui';
import { initials } from '../lib/format';
import { openFleetDetail, paths } from '../navigation';
import type {
  Assignment,
  Availability,
  Driver,
  Fleet,
  FleetTrailer,
  FleetVehicle,
} from '../../shared/types';

export type FleetScope = 'drivers' | 'vehicles' | 'trailers';
type Item = Driver | FleetVehicle | FleetTrailer;
type History = Assignment & {
  driver_deleted: number;
  first_name: string | null;
  last_name: string | null;
  plate: string;
  trailer_plate: string | null;
};
type ItemDetail = Item & { photos?: string[]; history: History[] };
type AssignmentContext = { fleet: Fleet; driver?: Driver; vehicle?: FleetVehicle };
const labels: Record<Availability, string> = {
  available: 'K dispozici',
  assigned: 'Přiřazeno',
  busy: 'Na přepravě',
  vacation: 'Dovolená',
  sick: 'Nemoc',
  off_duty: 'Volno',
  inactive: 'Neaktivní',
  service: 'V servisu',
  out_of_service: 'Mimo provoz',
};
const scopeInfo = {
  drivers: { title: 'Řidiči', singular: 'řidiče', add: 'Nový řidič', path: paths.drivers },
  vehicles: { title: 'Tahače', singular: 'tahače', add: 'Nový tahač', path: paths.vehicles },
  trailers: { title: 'Návěsy', singular: 'návěsu', add: 'Nový návěs', path: paths.trailers },
};
const kindNames: Record<string, string> = {
  timber: 'Lesní technika',
  universal: 'Univerzální',
  other: 'Ostatní',
};
const number = (value: number | null, suffix = '') =>
  value === null ? 'Neuvedeno' : `${new Intl.NumberFormat('cs-CZ').format(value)}${suffix}`;
const date = (value: number) =>
  new Intl.DateTimeFormat('cs-CZ', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/Prague',
  }).format(value);
const isDriver = (item: Item): item is Driver => 'first_name' in item;
const itemName = (item: Item) =>
  isDriver(item) ? `${item.first_name} ${item.last_name}` : item.plate;
const toast = (detail: string) =>
  window.dispatchEvent(new CustomEvent('forester:toast', { detail }));
const readId = () => window.location.pathname.split('/')[3] || null;
const assignable = (item: Item) => ['available', 'assigned', 'busy'].includes(item.availability);
function State({ value }: { value: Availability }) {
  return (
    <span className={`fleet-state state-${value}`}>
      <i />
      {labels[value]}
    </span>
  );
}
function useDirty(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const listener = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', listener);
    return () => window.removeEventListener('beforeunload', listener);
  }, [dirty]);
}

function useFleet(enabled = true) {
  const [fleet, setFleet] = useState<Fleet | null>(null);
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  async function load() {
    const current = ++generation.current;
    setLoading(true);
    try {
      const next = await api<Fleet>('/fleet');
      if (current === generation.current) {
        setFleet(next);
        setError(null);
      }
      return next;
    } catch (err) {
      if (current === generation.current) setError(err);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (!enabled) return;
    load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 30000);
    return () => {
      generation.current++;
      clearInterval(timer);
    };
  }, [enabled]);
  return { fleet, error, setError, loading, load };
}

export function FleetPage({
  scope,
  refresh,
  driverView,
  refreshedAt,
  onOverview,
}: {
  scope: FleetScope;
  refresh: () => Promise<unknown>;
  driverView: boolean;
  refreshedAt?: number;
  onOverview: () => void;
}) {
  const { fleet, error, setError, loading, load } = useFleet(!driverView);
  const [selectedId, setSelectedId] = useState(readId);
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [detailError, setDetailError] = useState<unknown>();
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [editor, setEditor] = useState<{ item: ItemDetail | null } | null>(null);
  const [assigning, setAssigning] = useState<AssignmentContext | null>(null);
  const [deleting, setDeleting] = useState<Driver | null>(null);
  const [opening, setOpening] = useState(false);
  const info = scopeInfo[scope];
  useEffect(() => {
    const pop = () => setSelectedId(readId());
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  useEffect(() => {
    let cancelled = false;
    setDetail((previous) => (previous?.id === selectedId ? previous : null));
    setDetailError(null);
    if (selectedId)
      api<ItemDetail>(`/${scope}/${encodeURIComponent(selectedId)}`)
        .then((next) => {
          if (!cancelled) setDetail(next);
        })
        .catch((err) => {
          if (!cancelled) setDetailError(err);
        });
    return () => {
      cancelled = true;
    };
  }, [selectedId, fleet?.fetchedAt, scope, detailAttempt, refreshedAt]);
  function select(id: string | null) {
    window.history.pushState(null, '', info.path + (id ? `/${id}` : ''));
    setSelectedId(id);
    window.scrollTo({ top: 0 });
  }
  async function edit(item: Item) {
    setOpening(true);
    try {
      setEditor({ item: await api<ItemDetail>(`/${scope}/${item.id}`) });
    } catch (err) {
      setError(err);
    } finally {
      setOpening(false);
    }
  }
  async function assign(target: Driver | FleetVehicle) {
    setOpening(true);
    try {
      const next = await load();
      if (!next) return;
      if (isDriver(target)) {
        const driver = next.drivers.find((item) => item.id === target.id);
        if (!driver) throw new Error('Řidič nebyl nalezen.');
        setAssigning({ driver, fleet: next });
      } else {
        const vehicle = next.vehicles.find((item) => item.id === target.id);
        if (!vehicle) throw new Error('Tahač nebyl nalezen.');
        const rig = next.assignments.find((item) => item.vehicle_id === vehicle.id);
        const driver = next.drivers.find((item) => item.id === rig?.employee_id);
        setAssigning(driver ? { driver, fleet: next } : { vehicle, fleet: next });
      }
    } catch (err) {
      setError(err);
    } finally {
      setOpening(false);
    }
  }
  async function saved() {
    if (driverView) setDetailAttempt((attempt) => attempt + 1);
    else await load();
    await refresh();
  }
  const rows = fleet?.[scope] || [];
  const matches = rows.filter((row) => {
    const assignment = fleet?.assignments.find(
      (a) =>
        a[
          scope === 'drivers' ? 'employee_id' : scope === 'vehicles' ? 'vehicle_id' : 'trailer_id'
        ] === row.id,
    );
    const vehicle = fleet?.vehicles.find((v) => v.id === assignment?.vehicle_id);
    const trailer = fleet?.trailers.find((v) => v.id === assignment?.trailer_id);
    const driver = fleet?.drivers.find((v) => v.id === assignment?.employee_id);
    const haystack = `${itemName(row)} ${isDriver(row) ? `${row.code} ${row.phone} ${row.email || ''}` : `${row.manufacturer} ${row.model}`} ${vehicle?.plate || ''} ${trailer?.plate || ''} ${driver ? itemName(driver) : ''}`;
    return (
      haystack.toLocaleLowerCase('cs').includes(query.toLocaleLowerCase('cs').trim()) &&
      (filter === 'all' || (filter === 'unassigned' ? !assignment : row.availability === filter))
    );
  });
  const current =
    detail &&
    fleet?.assignments.find(
      (a) =>
        a[
          scope === 'drivers' ? 'employee_id' : scope === 'vehicles' ? 'vehicle_id' : 'trailer_id'
        ] === detail.id,
    );
  const ownDriver =
    detail &&
    (isDriver(detail) ? detail : fleet?.drivers.find((d) => d.id === current?.employee_id));
  const assignmentTarget =
    ownDriver ||
    fleet?.vehicles.find(
      (vehicle) =>
        vehicle.id === (current?.vehicle_id ?? (scope === 'vehicles' ? detail?.id : undefined)),
    );
  const inlineGallery = driverView && detail?.photos?.length === 1;
  if (driverView && !selectedId)
    return (
      <div className="empty-state">
        <h1>Moje souprava</h1>
        <p>Detail svého tahače nebo návěsu otevřete z úvodní stránky.</p>
        <Button onClick={onOverview}>Zpět na úvod</Button>
      </div>
    );
  return (
    <div className="fleet-screen">
      <div className="page-heading fleet-heading">
        <div>
          <h1>{selectedId ? `Detail ${info.singular}` : info.title}</h1>
          <p>
            {driverView
              ? 'Technické údaje a provozní stav vaší techniky.'
              : scope === 'drivers'
                ? 'Kontakty, dostupnost a soupravy vašeho týmu.'
                : 'Technické údaje, provozní stav a aktuální přiřazení.'}
          </p>
        </div>
        {!selectedId && (
          <Button onClick={() => setEditor({ item: null })}>
            <Plus size={18} />
            {info.add}
          </Button>
        )}
      </div>
      <Message error={error} />
      {selectedId ? (
        <>
          <button
            className="text-button fleet-back"
            onClick={driverView ? onOverview : () => select(null)}
          >
            <ArrowLeft size={16} /> Zpět na{' '}
            {driverView
              ? 'úvod'
              : scope === 'drivers'
                ? 'řidiče'
                : scope === 'vehicles'
                  ? 'tahače'
                  : 'návěsy'}
          </button>
          <Message error={detailError} />
          {detailError || (!driverView && !fleet && error) ? (
            <Button
              secondary
              disabled={!driverView && !fleet && loading}
              onClick={() => {
                if (!driverView && !fleet) void load();
                else setDetailAttempt((attempt) => attempt + 1);
              }}
            >
              Načíst znovu
            </Button>
          ) : !detail || detail.id !== selectedId || (!driverView && !fleet) ? (
            <Loading />
          ) : (
            <>
              <section className="panel fleet-identity">
                {isDriver(detail) ? (
                  <span className="avatar large">{initials(itemName(detail))}</span>
                ) : 'photo_count' in detail && detail.photo_count > 0 ? (
                  <img
                    className="fleet-detail-thumb"
                    src={`/api/vehicles/${detail.id}/photos/0?v=${detail.version}`}
                    alt={`${detail.manufacturer} ${detail.model}`}
                  />
                ) : (
                  <Truck size={32} aria-hidden="true" />
                )}
                <div>
                  <h2>{itemName(detail)}</h2>
                  <p>{isDriver(detail) ? detail.code : `${detail.manufacturer} ${detail.model}`}</p>
                  <State value={detail.availability} />
                </div>
                <div className="fleet-identity-actions">
                  <Button secondary disabled={opening} onClick={() => edit(detail)}>
                    <Pencil size={16} /> Upravit
                  </Button>
                  {isDriver(detail) && (
                    <Button secondary disabled={opening} onClick={() => setDeleting(detail)}>
                      <Trash2 size={16} /> Smazat řidiče
                    </Button>
                  )}
                </div>
              </section>
              <div
                className={
                  fleet
                    ? 'fleet-detail-grid'
                    : inlineGallery
                      ? 'fleet-detail-grid fleet-detail-photo-grid'
                      : undefined
                }
              >
                <section className="panel fleet-section">
                  <h2>{isDriver(detail) ? 'Kontaktní údaje' : 'Technické údaje'}</h2>
                  <dl className="fleet-facts">
                    {isDriver(detail) ? (
                      <>
                        <Fact label="Telefon">
                          {detail.phone ? (
                            <a href={`tel:${detail.phone.replace(/\s/g, '')}`}>{detail.phone}</a>
                          ) : (
                            'Neuvedeno'
                          )}
                        </Fact>
                        <Fact label="E-mail">
                          {detail.email ? (
                            <a href={`mailto:${detail.email}`}>{detail.email}</a>
                          ) : (
                            'Neuvedeno'
                          )}
                        </Fact>
                        <Fact label="Evidenční kód">{detail.code}</Fact>
                      </>
                    ) : (
                      <>
                        <Fact label="Výrobce">{detail.manufacturer}</Fact>
                        <Fact label="Model">{detail.model}</Fact>
                        <Fact label="Rok výroby">{detail.year ?? 'Neuvedeno'}</Fact>
                        <Fact label="Nosnost">{number(detail.capacity_kg, ' kg')}</Fact>
                        <Fact label="Typ">{kindNames[detail.kind] || detail.kind}</Fact>
                        {'vin' in detail && (
                          <>
                            <Fact label="VIN">{detail.vin || 'Neuvedeno'}</Fact>
                            <Fact label="Tachometr">{number(detail.odometer_km, ' km')}</Fact>
                            <Fact label="Hydraulická ruka">{detail.crane ? 'Ano' : 'Ne'}</Fact>
                          </>
                        )}
                      </>
                    )}
                    <Fact label="Evidovaný stav">
                      {detail.status === 'available'
                        ? isDriver(detail)
                          ? 'Aktivní'
                          : 'Provozuschopné'
                        : labels[detail.status]}
                    </Fact>
                  </dl>
                  <h3>Poznámka</h3>
                  <p className="fleet-note">{detail.note || 'Bez poznámky.'}</p>
                </section>
                {fleet && (
                  <section className="panel fleet-section">
                    <div className="fleet-section-heading">
                      <h2>Aktuální souprava</h2>
                      {assignmentTarget && (
                        <button
                          disabled={opening}
                          className="text-button"
                          onClick={() => assign(assignmentTarget)}
                        >
                          <Link2 size={15} /> {current || ownDriver ? 'Změnit' : 'Přiřadit'}
                        </button>
                      )}
                    </div>
                    <Rig
                      fleet={fleet}
                      assignment={current || undefined}
                      onSelect={openFleetDetail}
                    />
                    {!assignmentTarget && (
                      <p className="fleet-note">
                        Návěs můžete připojit v části Přiřazování techniky.
                      </p>
                    )}
                  </section>
                )}
                {inlineGallery && <FleetGallery detail={detail} />}
              </div>
              {!inlineGallery && <FleetGallery detail={detail} />}
              {!driverView && (
                <section className="panel fleet-section">
                  <h2>Historie přiřazení</h2>
                  <p className="fleet-note">Posledních 20 přiřazení</p>
                  {detail.history.length ? (
                    <div className="fleet-history">
                      {detail.history.map((a) => (
                        <div key={a.id}>
                          <strong>
                            {a.first_name !== null
                              ? `${a.first_name} ${a.last_name}`
                              : a.driver_deleted
                                ? 'Smazaný řidič'
                                : 'Bez řidiče'}
                          </strong>
                          <span>
                            {a.plate}
                            {a.trailer_plate && ` / ${a.trailer_plate}`}
                          </span>
                          <small>
                            {date(a.starts_at)} → {a.ends_at ? date(a.ends_at) : 'Dosud'}
                          </small>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="fleet-note">Zatím žádná přiřazení.</p>
                  )}
                </section>
              )}
            </>
          )}
        </>
      ) : (
        <>
          <section className="panel fleet-list-panel">
            <div className="fleet-toolbar">
              <label className="search-field">
                <Search size={17} />
                <input
                  aria-label={`Hledat ${info.singular}`}
                  placeholder={
                    scope === 'drivers' ? 'Jméno, kontakt nebo SPZ…' : 'SPZ, výrobce nebo řidič…'
                  }
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <label className="fleet-filter">
                <span>Dostupnost</span>
                <select
                  aria-label="Filtrovat dostupnost"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="all">Všechny stavy</option>
                  <option value="unassigned">Bez přiřazení</option>
                  {(scope === 'drivers'
                    ? ['available', 'assigned', 'busy', 'vacation', 'sick', 'off_duty', 'inactive']
                    : ['available', 'assigned', 'busy', 'service', 'out_of_service', 'inactive']
                  ).map((state) => (
                    <option value={state} key={state}>
                      {labels[state as Availability]}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="icon-button"
                aria-label="Obnovit data"
                title="Obnovit data"
                onClick={load}
                disabled={loading}
              >
                <RefreshCw size={17} className={loading ? 'spin' : ''} />
              </button>
            </div>
            <div className="fleet-list-caption">
              <span>
                {matches.length}{' '}
                {scope === 'drivers' ? 'řidičů' : scope === 'vehicles' ? 'tahačů' : 'návěsů'}
                {rows.length !== matches.length ? ` z ${rows.length}` : ''}
              </span>
              <span>
                Stav k{' '}
                {fleet
                  ? new Intl.DateTimeFormat('cs-CZ', {
                      hour: '2-digit',
                      minute: '2-digit',
                      timeZone: 'Europe/Prague',
                    }).format(fleet.fetchedAt)
                  : '—'}
              </span>
            </div>
            {!fleet && loading ? (
              <Loading />
            ) : !fleet && error ? (
              <div className="fleet-empty">
                <p>Data se nepodařilo načíst.</p>
                <Button secondary onClick={load}>
                  Zkusit znovu
                </Button>
              </div>
            ) : !matches.length ? (
              <div className="fleet-empty">
                <UsersRound size={28} />
                <h2>
                  {rows.length
                    ? 'Nic neodpovídá filtrům'
                    : scope === 'drivers'
                      ? 'Zatím žádní řidiči'
                      : scope === 'vehicles'
                        ? 'Zatím žádné tahače'
                        : 'Zatím žádné návěsy'}
                </h2>
                <p>
                  {rows.length
                    ? 'Změňte hledání nebo dostupnost.'
                    : 'Začněte přidáním prvního záznamu.'}
                </p>
                {rows.length > 0 && (
                  <Button
                    secondary
                    onClick={() => {
                      setQuery('');
                      setFilter('all');
                    }}
                  >
                    Zrušit filtry
                  </Button>
                )}
              </div>
            ) : scope === 'drivers' ? (
              <div className="fleet-driver-list">
                <div className="fleet-driver-header">
                  <span>Řidič a kontakt</span>
                  <span>Dostupnost</span>
                  <span>Aktuální souprava</span>
                  <span>Akce</span>
                </div>
                {(matches as Driver[]).map((driver) => {
                  const a = fleet?.assignments.find((item) => item.employee_id === driver.id);
                  return (
                    <div className="fleet-driver-row" key={driver.id}>
                      <div className="fleet-person">
                        <span className="mini-avatar">{initials(itemName(driver))}</span>
                        <div>
                          <button className="fleet-name" onClick={() => select(driver.id)}>
                            {itemName(driver)}
                          </button>
                          <small>
                            {driver.code} · {driver.phone || 'Telefon neuveden'}
                          </small>
                        </div>
                      </div>
                      <State value={driver.availability} />
                      <div className="fleet-rig-summary">
                        {a ? (
                          <>
                            <strong>
                              {fleet?.vehicles.find((v) => v.id === a.vehicle_id)?.plate}
                            </strong>
                            <small>
                              {a.trailer_id
                                ? `Návěs ${fleet?.trailers.find((t) => t.id === a.trailer_id)?.plate}`
                                : 'Bez návěsu'}
                            </small>
                          </>
                        ) : (
                          <span className="muted">Bez přiřazení</span>
                        )}
                      </div>
                      <div className="fleet-row-actions">
                        <button className="text-button" onClick={() => select(driver.id)}>
                          Detail <ArrowRight size={14} />
                        </button>
                        <button
                          className="icon-button"
                          title="Přiřadit soupravu"
                          aria-label={`Přiřadit soupravu: ${itemName(driver)}`}
                          disabled={opening}
                          onClick={() => assign(driver)}
                        >
                          <Link2 size={17} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="fleet-equipment-grid">
                {(matches as (FleetVehicle | FleetTrailer)[]).map((item) => {
                  const a = fleet?.assignments.find(
                    (a) => a[scope === 'vehicles' ? 'vehicle_id' : 'trailer_id'] === item.id,
                  );
                  const owner = fleet?.drivers.find((driver) => driver.id === a?.employee_id);
                  return (
                    <article className="fleet-equipment-card" key={item.id}>
                      {'photo_count' in item && item.photo_count > 0 && (
                        <button
                          className="fleet-photo-button"
                          aria-label={`Detail tahače ${item.plate}`}
                          onClick={() => select(item.id)}
                        >
                          <img
                            src={`/api/vehicles/${item.id}/photos/0?v=${item.version}`}
                            alt={`${item.manufacturer} ${item.model}`}
                            loading="lazy"
                          />
                        </button>
                      )}
                      <div className="fleet-card-heading">
                        <h2>
                          <button className="fleet-name" onClick={() => select(item.id)}>
                            {item.plate}
                          </button>
                        </h2>
                        <State value={item.availability} />
                      </div>
                      <p className="fleet-model">
                        {item.manufacturer} {item.model}
                      </p>
                      <dl className="fleet-card-facts">
                        <Fact label="Nosnost">{number(item.capacity_kg, ' kg')}</Fact>
                        <Fact label="Rok">{item.year ?? 'Neuvedeno'}</Fact>
                      </dl>
                      <div className="fleet-card-owner">
                        <span className="muted">Řidič</span>
                        <strong>
                          {owner ? itemName(owner) : a ? 'Bez řidiče' : 'Bez přiřazení'}
                        </strong>
                      </div>
                      <div className="fleet-card-actions">
                        <button className="text-button" onClick={() => select(item.id)}>
                          Otevřít detail <ArrowRight size={15} />
                        </button>
                        <button
                          className="icon-button"
                          disabled={opening}
                          aria-label={`Upravit ${item.plate}`}
                          onClick={() => edit(item)}
                        >
                          <Pencil size={16} />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
          <p className="fleet-explanation">
            K dispozici = dostupné a bez přiřazení. Přiřazeno = součást stálé soupravy. Na přepravě
            = právě rezervováno pro jízdu.
          </p>
        </>
      )}
      {editor && (
        <FleetEditor
          scope={scope}
          item={editor.item}
          driverView={driverView}
          onClose={() => setEditor(null)}
          onSaved={saved}
        />
      )}
      {assigning && (
        <AssignmentEditor
          driver={assigning.driver}
          vehicle={assigning.vehicle}
          fleet={assigning.fleet}
          onClose={() => setAssigning(null)}
          onSaved={saved}
        />
      )}
      {deleting && (
        <DeleteDriver
          driver={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={async () => {
            setDeleting(null);
            if (selectedId === deleting.id) select(null);
            await saved();
          }}
        />
      )}
    </div>
  );
}

export function AssignmentsPage() {
  const { fleet, error, loading, load } = useFleet();
  const [query, setQuery] = useState('');
  const [opening, setOpening] = useState(false);
  const [editor, setEditor] = useState<AssignmentContext | null>(null);
  const [driverEditor, setDriverEditor] = useState<{
    fleet: Fleet;
    vehicle: FleetVehicle;
    assignment: Assignment;
  } | null>(null);
  const rigs = (fleet?.assignments ?? []).flatMap((assignment) => {
    const driver = fleet?.drivers.find((item) => item.id === assignment.employee_id);
    const vehicle = fleet?.vehicles.find((item) => item.id === assignment.vehicle_id);
    const trailer = fleet?.trailers.find((item) => item.id === assignment.trailer_id);
    if (!vehicle) return [];
    return [{ id: assignment.id, driver, vehicle, trailer }];
  });
  const matches = rigs.filter(({ driver, vehicle, trailer }) =>
    `${driver ? `${itemName(driver)} ${driver.code}` : 'Bez řidiče'} ${vehicle.plate} ${trailer?.plate ?? ''}`
      .toLocaleLowerCase('cs')
      .includes(query.trim().toLocaleLowerCase('cs')),
  );
  const canAssign = fleet?.vehicles.some(assignable);

  async function openEditor(vehicleId?: string, action: 'equipment' | 'driver' = 'equipment') {
    setOpening(true);
    try {
      const current = await load();
      if (!current) return;
      const vehicle = current.vehicles.find((item) => item.id === vehicleId);
      if (vehicleId && !vehicle) return;
      const rig = current.assignments.find((item) => item.vehicle_id === vehicleId);
      if (action === 'driver') {
        if (vehicle && rig) setDriverEditor({ fleet: current, vehicle, assignment: rig });
        return;
      }
      const driver = current.drivers.find((item) => item.id === rig?.employee_id);
      setEditor(driver ? { fleet: current, driver } : { fleet: current, vehicle });
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="fleet-screen">
      <div className="page-heading fleet-heading">
        <div>
          <h1>Přiřazování techniky</h1>
          <p>Spojte tahač s návěsem nebo přiřaďte techniku řidiči.</p>
        </div>
        <Button disabled={!canAssign || opening} onClick={() => openEditor()}>
          <Plus size={18} /> Přiřadit soupravu
        </Button>
      </div>
      <Message error={error} />
      {!fleet && loading && <Loading />}
      {!fleet && !!error && (
        <Button secondary disabled={loading} onClick={load}>
          Načíst znovu
        </Button>
      )}
      {fleet && (
        <section className="panel fleet-assignment-panel" aria-labelledby="assignments-title">
          <div className="fleet-toolbar">
            <h2 id="assignments-title">Aktuální soupravy</h2>
            <label className="search-field">
              <Search size={17} />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Hledat soupravy"
                placeholder="Jméno řidiče nebo SPZ…"
              />
            </label>
            <button
              className="icon-button"
              type="button"
              aria-label="Obnovit soupravy"
              title="Obnovit soupravy"
              disabled={loading}
              onClick={load}
            >
              <RefreshCw size={17} />
            </button>
          </div>
          {matches.length ? (
            <div className="fleet-assignment-list">
              <div className="fleet-assignment-header" aria-hidden="true">
                <span>Řidič</span>
                <span>Tahač</span>
                <span>Návěs</span>
              </div>
              <ul>
                {matches.map(({ id, driver, vehicle, trailer }) => (
                  <li key={id}>
                    <dl className="fleet-assignment-row">
                      <div>
                        <dt>Řidič</dt>
                        <dd>
                          {driver ? (
                            <>
                              <button
                                className="text-button fleet-name"
                                onClick={() => openFleetDetail('drivers', driver.id)}
                              >
                                {itemName(driver)}
                              </button>
                              <small>{driver.code}</small>
                            </>
                          ) : (
                            <span className="muted">Bez řidiče</span>
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Tahač</dt>
                        <dd>
                          <button
                            className="text-button fleet-name"
                            onClick={() => openFleetDetail('vehicles', vehicle.id)}
                          >
                            {vehicle.plate}
                          </button>
                          <small>
                            {vehicle.manufacturer} {vehicle.model}
                          </small>
                        </dd>
                      </div>
                      <div>
                        <dt>Návěs</dt>
                        <dd>
                          {trailer ? (
                            <>
                              <button
                                className="text-button fleet-name"
                                onClick={() => openFleetDetail('trailers', trailer.id)}
                              >
                                {trailer.plate}
                              </button>
                              <small>
                                {trailer.manufacturer} {trailer.model}
                              </small>
                            </>
                          ) : (
                            <span className="muted">Bez návěsu</span>
                          )}
                        </dd>
                      </div>
                    </dl>
                    <div className="fleet-assignment-actions">
                      <Button
                        secondary
                        disabled={opening}
                        onClick={() => openEditor(vehicle.id, 'driver')}
                      >
                        {driver ? 'Změnit řidiče' : 'Přiřadit řidiče'}
                      </Button>
                      <Button secondary disabled={opening} onClick={() => openEditor(vehicle.id)}>
                        <Pencil size={16} /> Upravit
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="fleet-empty">
              <p>
                {query.trim()
                  ? 'Hledání neodpovídá žádná souprava.'
                  : 'Zatím nejsou přiřazené žádné soupravy.'}
              </p>
              {!query.trim() && !canAssign && <p>Přiřazení vyžaduje dostupný tahač.</p>}
            </div>
          )}
        </section>
      )}
      {editor && (
        <AssignmentEditor
          driver={editor.driver}
          vehicle={editor.vehicle}
          fleet={editor.fleet}
          onClose={() => setEditor(null)}
          onSaved={load}
        />
      )}
      {driverEditor && (
        <RigDriverEditor {...driverEditor} onClose={() => setDriverEditor(null)} onSaved={load} />
      )}
    </div>
  );
}

function RigDriverEditor({
  fleet,
  vehicle,
  assignment,
  onClose,
  onSaved,
}: {
  fleet: Fleet;
  vehicle: FleetVehicle;
  assignment: Assignment;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const [driverId, setDriverId] = useState(assignment.employee_id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const driver = fleet.drivers.find((item) => item.id === driverId);
  const trailer = fleet.trailers.find((item) => item.id === assignment.trailer_id);
  const dirty = (driverId || null) !== assignment.employee_id;
  useDirty(dirty);
  const previous =
    dirty &&
    fleet.assignments.find((item) => item.employee_id === driverId && item.id !== assignment.id);
  const previousVehicle =
    previous && fleet.vehicles.find((item) => item.id === previous.vehicle_id);
  const previousTrailer =
    previous && fleet.trailers.find((item) => item.id === previous.trailer_id);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!dirty || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/vehicles/${vehicle.id}/assignment/driver`, {
        method: 'PUT',
        body: {
          driverId: driver?.id ?? null,
          driverVersion: driver?.version,
          version: vehicle.version,
        },
      });
      onClose();
      toast(
        driver
          ? 'Řidič byl přiřazen k soupravě.'
          : trailer
            ? 'Souprava je bez řidiče.'
            : 'Tahač je volný.',
      );
      await onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={assignment.employee_id ? 'Změnit řidiče' : 'Přiřadit řidiče'}
      description={
        trailer ? `Tahač ${vehicle.plate} · Návěs ${trailer.plate}` : `Tahač ${vehicle.plate}`
      }
      dirty={dirty}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form className="fleet-form" onSubmit={save}>
        <Message error={error} />
        <fieldset disabled={busy}>
          <Field label="Řidič">
            <select
              name="driverId"
              value={driverId}
              onChange={(event) => {
                setDriverId(event.target.value);
                setError(null);
              }}
            >
              <option value="">Bez řidiče</option>
              {fleet.drivers
                .filter((item) => item.id === assignment.employee_id || assignable(item))
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {itemName(item)} · {item.code}
                  </option>
                ))}
            </select>
          </Field>
          {previousVehicle && (
            <p className="fleet-note" role="status">
              {previousTrailer
                ? `Dosavadní souprava ${previousVehicle.plate} / ${previousTrailer.plate} zůstane bez řidiče.`
                : `Dosavadní tahač ${previousVehicle.plate} se uvolní.`}
            </p>
          )}
          {!driverId && dirty && (
            <p className="fleet-note" role="status">
              {trailer
                ? 'Tahač a návěs zůstanou spojené jako souprava bez řidiče.'
                : 'Tahač se uvolní.'}
            </p>
          )}
        </fieldset>
        <div className="modal-footer">
          <Button
            secondary
            disabled={busy}
            onClick={() => {
              if (!dirty || window.confirm('Zahodit neuložené změny?')) onClose();
            }}
          >
            Zrušit
          </Button>
          <Button type="submit" disabled={!dirty || busy}>
            {busy ? 'Ukládání…' : 'Uložit změnu'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteDriver({
  driver,
  onClose,
  onDeleted,
}: {
  driver: Driver;
  onClose: () => void;
  onDeleted: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  async function remove(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/drivers/${driver.id}`, { method: 'DELETE', body: { version: driver.version } });
      toast('Řidič byl trvale smazán.');
      await onDeleted();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title="Trvale smazat řidiče?"
      description={`${itemName(driver)} · ${driver.code}`}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form className="fleet-form" onSubmit={remove}>
        <Message error={error} />
        <p className="fleet-note">
          Profil bude trvale smazán. Případný přihlašovací účet se zruší, souprava se uvolní a
          naplánované přepravy se vrátí k plánování. Technika na probíhající přepravě zůstane
          rezervovaná.
        </p>
        <div className="modal-footer">
          <Button secondary disabled={busy} onClick={onClose}>
            Zrušit
          </Button>
          <Button type="submit" className="account-delete-confirm" disabled={busy}>
            {busy ? 'Mazání…' : 'Trvale smazat'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Loading() {
  return (
    <div className="fleet-empty" role="status">
      <LoaderCircle className="spin" size={24} />
      <p>Načítání…</p>
    </div>
  );
}
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
function FleetGallery({ detail }: { detail: ItemDetail }) {
  if (!detail.photos?.length) return null;
  return (
    <section className="panel fleet-section fleet-gallery-panel">
      <h2>Fotografie tahače</h2>
      <div className="fleet-gallery">
        {detail.photos.map((_photo, index) => {
          const url = `/api/vehicles/${detail.id}/photos/${index}?v=${detail.version}`;
          return (
            <a key={index} href={url} target="_blank" rel="noreferrer">
              <img src={url} alt={`Tahač ${itemName(detail)} – fotografie ${index + 1}`} />
            </a>
          );
        })}
      </div>
    </section>
  );
}

function Rig({
  fleet,
  assignment,
  onSelect,
}: {
  fleet: Fleet;
  assignment?: Assignment;
  onSelect: (scope: FleetScope, id: string) => void;
}) {
  if (!assignment) return <p className="fleet-note">Zatím bez přiřazené soupravy.</p>;
  const parts: [FleetScope, Item | undefined, string][] = [
    ['drivers', fleet.drivers.find((d) => d.id === assignment.employee_id), 'Řidič'],
    ['vehicles', fleet.vehicles.find((d) => d.id === assignment.vehicle_id), 'Tahač'],
    ['trailers', fleet.trailers.find((d) => d.id === assignment.trailer_id), 'Návěs'],
  ];
  return (
    <>
      <div className="fleet-rig">
        {parts.map(([scope, item, label]) => (
          <div key={scope}>
            <span>{label}</span>
            {item ? (
              <>
                <button className="fleet-name" onClick={() => onSelect(scope, item.id)}>
                  {itemName(item)}
                </button>
                <small>{isDriver(item) ? item.code : `${item.manufacturer} ${item.model}`}</small>
                <State value={item.availability} />
              </>
            ) : (
              <strong>{scope === 'drivers' ? 'Bez řidiče' : 'Bez návěsu'}</strong>
            )}
          </div>
        ))}
      </div>
      <p className="fleet-note">Přiřazeno od {date(assignment.starts_at)}</p>
    </>
  );
}

function FleetEditor({
  scope,
  item,
  driverView,
  onClose,
  onSaved,
}: {
  scope: FleetScope;
  item: ItemDetail | null;
  driverView: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>();
  const [photos, setPhotos] = useState<string[]>(item?.photos || []);
  useDirty(dirty);
  const driver = item && isDriver(item) ? item : null;
  const equipment = item && !isDriver(item) ? item : null;
  const vehicle = scope === 'vehicles' ? (item as FleetVehicle | null) : null;
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    setError(null);
    try {
      if (photos.length + files.length > 4) throw new Error('Lze přidat nejvýše 4 fotografie.');
      const next: string[] = [];
      for (const file of Array.from(files)) next.push(await preparePhoto(file));
      setPhotos((current) => [...current, ...next]);
      setDirty(true);
    } catch (err) {
      setError(err);
    } finally {
      setUploading(false);
    }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData(event.currentTarget);
    const numeric = (key: string) => (form.get(key) === '' ? null : Number(form.get(key)));
    const body =
      scope === 'drivers'
        ? {
            firstName: form.get('firstName'),
            lastName: form.get('lastName'),
            phone: form.get('phone'),
            email: form.get('email'),
            status: form.get('status'),
            note: form.get('note'),
          }
        : {
            plate: form.get('plate'),
            manufacturer: form.get('manufacturer'),
            model: form.get('model'),
            year: numeric('year'),
            capacityKg: numeric('capacityKg'),
            kind: form.get('kind'),
            status: form.get('status'),
            note: form.get('note'),
            ...(scope === 'vehicles' && {
              vin: form.get('vin'),
              odometerKm: numeric('odometerKm'),
              crane: form.get('crane') === 'on',
              photos,
            }),
          };
    try {
      await api(`/${scope}${item ? `/${item.id}` : ''}`, {
        method: item ? 'PATCH' : 'POST',
        body: { ...body, ...(item && { version: item.version }) },
      });
      setDirty(false);
      onClose();
      toast('Záznam je uložený.');
      await onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  const cancel = () => {
    if (!busy && !uploading && (!dirty || window.confirm('Zahodit neuložené změny?'))) onClose();
  };
  return (
    <Dialog
      title={item ? `Upravit ${scopeInfo[scope].singular}` : scopeInfo[scope].add}
      description={
        scope === 'drivers'
          ? 'Profil řidiče lze vést i bez přihlašovacího účtu.'
          : 'Údaje zůstanou uložené ve vozovém parku.'
      }
      dirty={dirty}
      onClose={() => {
        if (!busy && !uploading) onClose();
      }}
    >
      <form className="fleet-form" onSubmit={save} onChange={() => setDirty(true)}>
        <Message error={error} />
        <fieldset disabled={busy || uploading}>
          {scope === 'drivers' ? (
            <>
              <div className="form-grid">
                <Field label="Jméno *">
                  <input
                    name="firstName"
                    required
                    maxLength={80}
                    autoComplete="given-name"
                    defaultValue={driver?.first_name}
                  />
                </Field>
                <Field label="Příjmení *">
                  <input
                    name="lastName"
                    required
                    maxLength={80}
                    autoComplete="family-name"
                    defaultValue={driver?.last_name}
                  />
                </Field>
              </div>
              <div className="form-grid">
                <Field label="Telefon">
                  <input
                    name="phone"
                    type="tel"
                    maxLength={30}
                    autoComplete="tel"
                    defaultValue={driver?.phone}
                  />
                </Field>
                <Field label="E-mail">
                  <input
                    name="email"
                    type="email"
                    maxLength={254}
                    autoComplete="email"
                    defaultValue={driver?.email || ''}
                  />
                </Field>
              </div>
            </>
          ) : (
            <>
              <Field label="Registrační značka *">
                <input
                  name="plate"
                  required
                  minLength={3}
                  maxLength={20}
                  autoCapitalize="characters"
                  defaultValue={equipment?.plate}
                />
              </Field>
              <div className="form-grid">
                <Field label="Výrobce *">
                  <input
                    name="manufacturer"
                    required
                    maxLength={80}
                    defaultValue={equipment?.manufacturer}
                  />
                </Field>
                <Field label="Model *">
                  <input name="model" required maxLength={80} defaultValue={equipment?.model} />
                </Field>
              </div>
              <div className="form-grid">
                <Field label="Rok výroby">
                  <input
                    name="year"
                    type="number"
                    inputMode="numeric"
                    min={1950}
                    max={new Date().getFullYear() + 1}
                    defaultValue={equipment?.year ?? ''}
                  />
                </Field>
                <Field label="Nosnost (kg)">
                  <input
                    name="capacityKg"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={200000}
                    defaultValue={equipment?.capacity_kg ?? ''}
                  />
                </Field>
              </div>
              <Field label="Typ techniky">
                <select name="kind" defaultValue={equipment?.kind || 'timber'}>
                  {Object.entries(kindNames).map(([key, label]) => (
                    <option value={key} key={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              {scope === 'vehicles' && (
                <>
                  <div className="form-grid">
                    <Field label="VIN" hint="17 znaků; nepoužívá I, O a Q.">
                      <input
                        name="vin"
                        maxLength={17}
                        pattern="[A-HJ-NPR-Za-hj-npr-z0-9]{17}"
                        autoCapitalize="characters"
                        defaultValue={vehicle?.vin || ''}
                      />
                    </Field>
                    <Field label="Tachometr (km)">
                      <input
                        name="odometerKm"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={10000000}
                        defaultValue={vehicle?.odometer_km ?? ''}
                      />
                    </Field>
                  </div>
                  <label className="checkbox-line">
                    <input name="crane" type="checkbox" defaultChecked={!!vehicle?.crane} />{' '}
                    Hydraulická ruka
                  </label>
                </>
              )}
            </>
          )}
          <Field
            label={scope === 'drivers' ? 'Stav řidiče *' : 'Provozní stav *'}
            hint="Dostupnost se navíc odvozuje z přiřazení, přeprav a evidovaných odstávek či nepřítomností."
          >
            <select name="status" defaultValue={item?.status || 'available'}>
              {(scope === 'drivers'
                ? ['available', 'vacation', 'sick', 'off_duty', 'inactive']
                : ['available', 'service', 'out_of_service', 'inactive']
              )
                .filter((state) => !driverView || state !== 'inactive')
                .map((state) => (
                  <option key={state} value={state}>
                    {state === 'available'
                      ? scope === 'drivers'
                        ? 'Aktivní'
                        : 'Provozuschopné'
                      : labels[state as Availability]}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Poznámka">
            <textarea name="note" rows={3} maxLength={2000} defaultValue={item?.note} />
          </Field>
          {scope === 'drivers' && (
            <p className="fleet-note">
              Neaktivní stav ukončí přiřazení a deaktivuje řidičský účet. Po opětovné aktivaci
              profilu zapnete účet ve správě účtů.
            </p>
          )}
          {scope !== 'drivers' && !driverView && (
            <p className="fleet-note">
              Neaktivní stav ukončí přiřazení soupravy. Servis a stav mimo provoz přiřazení
              zachovají.
            </p>
          )}
          {scope === 'vehicles' && (
            <div className="fleet-photo-editor">
              <h3>Fotografie tahače</h3>
              <p className="fleet-note">
                Nejvýše 4 fotografie JPG, PNG nebo WebP. Obrázky před uložením zmenšíme do 500 kB.
              </p>
              <div className="fleet-photo-previews">
                {photos.map((src, index) => (
                  <div key={index}>
                    <img src={src} alt={`Fotografie ${index + 1}`} />
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Odebrat fotografii ${index + 1}`}
                      onClick={() => {
                        setPhotos((current) => current.filter((_, i) => i !== index));
                        setDirty(true);
                      }}
                    >
                      <X size={16} />
                    </button>
                  </div>
                ))}
              </div>
              <Field label="Přidat fotografie">
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  disabled={photos.length >= 4}
                  onChange={(event) => {
                    upload(event.target.files);
                    event.target.value = '';
                  }}
                />
              </Field>
            </div>
          )}
        </fieldset>
        {uploading && (
          <p role="status" className="fleet-note">
            <Upload size={16} /> Zpracování fotografií…
          </p>
        )}
        <div className="modal-footer">
          <Button secondary onClick={cancel} disabled={busy || uploading}>
            Zrušit
          </Button>
          <Button type="submit" disabled={busy || uploading}>
            {busy ? 'Ukládání…' : 'Uložit'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AssignmentEditor({
  driver: initialDriver,
  vehicle: initialVehicle,
  fleet,
  onClose,
  onSaved,
}: {
  driver?: Driver;
  vehicle?: FleetVehicle;
  fleet: Fleet;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const initial = fleet.assignments.find((a) =>
    initialVehicle ? a.vehicle_id === initialVehicle.id : a.employee_id === initialDriver?.id,
  );
  const [driverId, setDriverId] = useState(initialDriver?.id ?? '');
  const [vehicleId, setVehicleId] = useState(initialVehicle?.id ?? initial?.vehicle_id ?? '');
  const [trailerId, setTrailerId] = useState(initial?.trailer_id ?? '');
  const driver = fleet.drivers.find((item) => item.id === driverId);
  const vehicle = fleet.vehicles.find((item) => item.id === vehicleId);
  const trailer = fleet.trailers.find((item) => item.id === trailerId);
  const driverAssignment = fleet.assignments.find((a) => a.employee_id === driverId);
  const pair = fleet.assignments.find((a) => a.vehicle_id === vehicleId && a.employee_id === null);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const dirty = driver
    ? vehicleId !== (driverAssignment?.vehicle_id ?? '') ||
      trailerId !== (driverAssignment?.trailer_id ?? '')
    : trailerId !== (pair?.trailer_id ?? '');
  useDirty(dirty);
  function unavailable(item: FleetVehicle | FleetTrailer, key: 'vehicle_id' | 'trailer_id') {
    return (
      !assignable(item) ||
      fleet.assignments.some(
        (a) =>
          a[key] === item.id &&
          (a.employee_id === null
            ? key === 'trailer_id' && a.vehicle_id !== vehicleId
            : a.employee_id !== driverId),
      ) ||
      fleet.equipmentReservations.some((r) => r[key] === item.id && r.driver_id !== driverId)
    );
  }
  const savingRig = vehicle && (driver || trailer);
  const canSave =
    dirty &&
    (driver || (vehicle && (pair || trailer))) &&
    (!savingRig ||
      (!unavailable(vehicle, 'vehicle_id') && (!trailer || !unavailable(trailer, 'trailer_id'))));
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (driver) {
        await api(`/drivers/${driver.id}/assignment`, {
          method: 'PUT',
          body: {
            vehicleId: vehicle?.id ?? null,
            trailerId: vehicle && trailer ? trailer.id : null,
            version: driver.version,
            vehicleVersion: vehicle?.version,
          },
        });
      } else if (vehicle) {
        await api(`/vehicles/${vehicle.id}/assignment`, {
          method: 'PUT',
          body: { trailerId: trailer?.id ?? null, version: vehicle.version },
        });
      }
      onClose();
      toast(savingRig ? 'Souprava je přiřazená.' : 'Přiřazení je ukončené.');
      await onSaved();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err
          : new Error('Přiřazení se nepodařilo uložit. Zkuste to znovu.'),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title="Přiřadit soupravu"
      description={initialDriver ? `${itemName(initialDriver)} · ${initialDriver.code}` : undefined}
      dirty={dirty}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form className="fleet-form" onSubmit={save}>
        <Message error={error} />
        <fieldset disabled={busy}>
          {!initialDriver && (
            <Field label="Řidič (volitelný)">
              <select
                value={driverId}
                onChange={(event) => {
                  const id = event.target.value;
                  setDriverId(id);
                  if (!initialVehicle) {
                    const assignment = fleet.assignments.find((a) => a.employee_id === id);
                    if (assignment || driverAssignment) {
                      setVehicleId(assignment?.vehicle_id ?? '');
                      setTrailerId(assignment?.trailer_id ?? '');
                    }
                  }
                  setError(null);
                }}
              >
                <option value="">Bez řidiče</option>
                {fleet.drivers.filter(assignable).map((item) => {
                  const occupied = Boolean(
                    initialVehicle && fleet.assignments.some((a) => a.employee_id === item.id),
                  );
                  return (
                    <option key={item.id} value={item.id} disabled={occupied}>
                      {itemName(item)} · {item.code}
                      {occupied ? ' · Má soupravu' : ''}
                    </option>
                  );
                })}
              </select>
            </Field>
          )}
          <Field
            label="Tahač"
            hint="Obsazená a nedostupná technika se zobrazuje pro přehled, nelze ji nově vybrat."
          >
            <select
              value={vehicleId}
              disabled={!!initialVehicle}
              onChange={(event) => {
                const id = event.target.value;
                const assignment = fleet.assignments.find(
                  (a) =>
                    a.vehicle_id === id && (a.employee_id === null || a.employee_id === driverId),
                );
                setVehicleId(id);
                if (assignment) setTrailerId(assignment.trailer_id ?? '');
                else if (!id || pair?.trailer_id === trailerId) setTrailerId('');
              }}
            >
              <option value="">
                {driverAssignment ? 'Bez tahače – ukončit přiřazení' : 'Vyberte tahač'}
              </option>
              {fleet.vehicles.map((item) => (
                <option key={item.id} value={item.id} disabled={unavailable(item, 'vehicle_id')}>
                  {item.plate} · {item.manufacturer} {item.model}
                  {unavailable(item, 'vehicle_id') ? ' · Nedostupné' : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Návěs">
            <select
              value={trailerId}
              disabled={!vehicleId}
              onChange={(event) => setTrailerId(event.target.value)}
            >
              <option value="">
                {driver ? 'Bez návěsu' : pair ? 'Bez návěsu – rozpojit soupravu' : 'Vyberte návěs'}
              </option>
              {fleet.trailers.map((item) => (
                <option key={item.id} value={item.id} disabled={unavailable(item, 'trailer_id')}>
                  {item.plate} · {item.manufacturer} {item.model}
                  {unavailable(item, 'trailer_id') ? ' · Nedostupné' : ''}
                </option>
              ))}
            </select>
          </Field>
          <p className="fleet-note">
            Změna platí od uložení. Předchozí přiřazení zůstane v historii. Stálá souprava nemění
            již naplánované přepravy.
          </p>
        </fieldset>
        <div className="modal-footer">
          <Button
            secondary
            disabled={busy}
            onClick={() => {
              if (!dirty || window.confirm('Zahodit neuložené změny?')) onClose();
            }}
          >
            Zrušit
          </Button>
          <Button type="submit" disabled={busy || !canSave}>
            {busy ? 'Ukládání…' : 'Uložit přiřazení'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

async function preparePhoto(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 15000000)
    throw new Error('Vyberte fotografii JPG, PNG nebo WebP do 15 MB.');
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('Fotografii se nepodařilo otevřít. Vyberte jiný soubor.');
  });
  try {
    const ratio = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Prohlížeč nepodporuje zpracování fotografií.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.85, 0.7, 0.5, 0.35]) {
      const data = canvas.toDataURL('image/jpeg', quality);
      if ((data.length - 23) * 0.75 <= 500000) return data;
    }
    throw new Error('Fotografii se nepodařilo zmenšit do 500 kB. Vyberte menší obrázek.');
  } finally {
    bitmap.close();
  }
}
