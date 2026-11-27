import { ArrowRight, ShieldCheck } from 'lucide-react';
import type { DriverRig, User } from '../../shared/types';
import { initials } from '../lib/format';
import { Button } from '../components/ui';
import { fleetDetailPath, openFleetDetail } from '../navigation';

function RigCard({
  scope,
  equipment,
}: {
  scope: 'vehicles' | 'trailers';
  equipment: DriverRig['vehicle'];
}) {
  return (
    <a
      className="home-rig-card"
      href={fleetDetailPath(scope, equipment.id)}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openFleetDetail(scope, equipment.id);
      }}
    >
      <span className="home-rig-label">{scope === 'vehicles' ? 'Tahač' : 'Návěs'}</span>
      <strong>{equipment.plate}</strong>
      <span>
        {equipment.manufacturer} {equipment.model}
      </span>
      <ArrowRight size={16} aria-hidden="true" />
    </a>
  );
}

export function Home({
  user,
  rig,
  onAccounts,
}: {
  user: User;
  rig: DriverRig | null;
  onAccounts: () => void;
}) {
  const driver = user.role === 'driver';
  return (
    <>
      <div className="page-heading">
        <div>
          {!driver && <span className="section-kicker">FORESTER</span>}
          <h1>Vítejte, {user.display_name.split(' ')[0]}.</h1>
          <p>Jste přihlášeni jako {driver ? 'řidič' : 'dispečer'}.</p>
        </div>
      </div>
      <div className={driver ? 'driver-home-panels' : undefined}>
        {driver && (
          <section className="panel home-panel-content home-rig" aria-labelledby="home-rig-title">
            <h2 id="home-rig-title">Moje souprava</h2>
            {rig ? (
              <div className="home-rig-cards">
                <RigCard scope="vehicles" equipment={rig.vehicle} />
                {rig.trailer ? (
                  <RigCard scope="trailers" equipment={rig.trailer} />
                ) : (
                  <div className="home-rig-card">
                    <span className="home-rig-label">Návěs</span>
                    <span>Bez návěsu</span>
                  </div>
                )}
              </div>
            ) : (
              <p>Dispečer vám zatím nepřiřadil tahač.</p>
            )}
          </section>
        )}
        <section className="panel profile-panel">
          <div className="profile-summary">
            <span className="avatar large">{initials(user.display_name)}</span>
            <div>
              <h2>{user.display_name}</h2>
              <p>
                @{user.username} · {driver ? 'Řidič' : 'Dispečer'}
              </p>
            </div>
            <ShieldCheck size={25} />
          </div>
          <div className="home-panel-content">
            <p className="muted small">
              {driver
                ? 'Správu vašeho účtu zajišťuje dispečer.'
                : 'V účtech a oprávněních můžete spravovat přístupy svého týmu.'}
            </p>
            {!driver && (
              <Button onClick={onAccounts}>
                Správa účtů <ArrowRight size={16} />
              </Button>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
