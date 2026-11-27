import { ArrowRight, ShieldCheck } from 'lucide-react';
import type { DriverRig, User } from '../../shared/types';
import { initials } from '../lib/format';
import { Button } from '../components/ui';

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
              <dl>
                <div>
                  <dt>Tahač</dt>
                  <dd>
                    <strong>{rig.vehicle.plate}</strong>
                    <span>
                      {rig.vehicle.manufacturer} {rig.vehicle.model}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>Návěs</dt>
                  <dd>
                    {rig.trailer ? (
                      <>
                        <strong>{rig.trailer.plate}</strong>
                        <span>
                          {rig.trailer.manufacturer} {rig.trailer.model}
                        </span>
                      </>
                    ) : (
                      'Bez návěsu'
                    )}
                  </dd>
                </div>
              </dl>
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
