import type { Store } from './store.js';

export async function removeAccount(db: Store, id: string) {
  await db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
  // Historical records reference the user ID. Clear login and profile data and detach the employee.
  // The role constraint requires a linked employee for driver accounts.
  await db
    .prepare(
      `UPDATE users SET deleted_at=?,username=?,display_name='Smazaný účet',password_hash='',
       active=0,role='dispatcher',employee_id=NULL,must_change_password=0,
       version=version+1,session_version=session_version+1 WHERE id=?`,
    )
    .run(Date.now(), `deleted:${id}`, id);
}
