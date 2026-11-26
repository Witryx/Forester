import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { User } from '../shared/types';
import type { HttpFixture } from './fleet-contract';

export function accountDeletionContract(label: string, fixture: () => Promise<HttpFixture>) {
  test(`${label}: smazání účtu ukončí přístup a zachová profil i audit`, async () => {
    const f = await fixture();
    try {
      const admin = await f.login();
      const password = 'TemporaryDriver!2026';
      const newPassword = 'ChangedDriver!2026';
      const body = { username: 'jana', displayName: 'Jana Nová', role: 'driver', password };
      const signup = await f.call(
        '/api/users',
        { ...body, employeeId: null, newEmployee: { firstName: 'Jana', lastName: 'Nová' } },
        admin.cookie,
        admin.csrf,
      );
      assert.equal(signup.status, 201);
      const { id } = (await signup.json()) as { id: string };
      const list = async () =>
        (await (await f.call('/api/users', undefined, admin.cookie)).json()) as User[];
      const employeeId = (await list()).find((account) => account.id === id)!.employee_id!;
      const temporary = await f.login(body.username, password);
      const change = await f.call(
        '/api/auth/password',
        { currentPassword: password, newPassword },
        temporary.cookie,
        temporary.csrf,
      );
      assert.equal(change.status, 200);
      const driver = await f.login(body.username, newPassword);
      const secondSession = await f.login(body.username, newPassword);
      const version = driver.data.user.version;
      const route = `/api/users/${id}`;
      const remove = (target: string, expectedVersion: number, csrf = admin.csrf) =>
        f.call(target, { version: expectedVersion }, admin.cookie, csrf, 'DELETE');

      assert.equal(
        (await f.call(route, { version }, driver.cookie, driver.csrf, 'DELETE')).status,
        403,
      );
      assert.equal((await remove(route, version, '')).status, 403);
      assert.equal((await remove(route, version - 1)).status, 409);
      assert.equal(
        (await remove(`/api/users/${admin.data.user.id}`, admin.data.user.version)).status,
        422,
      );
      assert.equal((await remove(route, version)).status, 200);
      assert.equal((await remove(route, version)).status, 404);
      assert.equal(
        (await list()).some((account) => account.id === id),
        false,
      );
      for (const session of [driver, secondSession])
        assert.equal((await f.call('/api/bootstrap', undefined, session.cookie)).status, 401);
      assert.equal(
        (await f.call('/api/auth/login', { username: body.username, password: newPassword }))
          .status,
        401,
      );
      assert.equal(
        (await f.call(`/api/drivers/${employeeId}`, undefined, admin.cookie)).status,
        200,
      );
      const erased = await f.db
        .prepare(
          'SELECT username,password_hash,active,employee_id,deleted_at FROM users WHERE id=?',
        )
        .get(id);
      assert.ok(erased?.deleted_at);
      assert.equal(erased.active, 0);
      assert.equal(erased.employee_id, null);
      assert.equal(erased.password_hash, '');
      assert.notEqual(erased.username, body.username);
      const history = await f.db
        .prepare(
          "SELECT actor_id,actor_name FROM audit_events WHERE action='auth.login' AND actor_id=?",
        )
        .all(id);
      assert.equal(history.length, 3);
      assert.ok(history.every((entry) => entry.actor_name === body.username));
      const deletion = await f.db
        .prepare("SELECT before_json FROM audit_events WHERE action='user.deleted' AND entity_id=?")
        .all(id);
      assert.equal(deletion.length, 1);
      assert.equal(JSON.parse(String(deletion[0].before_json)).username, body.username);
      assert.equal(JSON.parse(String(deletion[0].before_json)).password_hash, undefined);

      assert.equal(
        (
          await f.call(
            `${route}/reset-password`,
            { password, version: version + 1 },
            admin.cookie,
            admin.csrf,
          )
        ).status,
        404,
      );
      const restoredProfile = { ...body, employeeId };
      assert.equal(
        (
          await f.call(
            route,
            { ...restoredProfile, active: true, version: version + 1 },
            admin.cookie,
            admin.csrf,
            'PATCH',
          )
        ).status,
        404,
      );
      const replacement = await f.call('/api/users', restoredProfile, admin.cookie, admin.csrf);
      assert.equal(replacement.status, 201);
      assert.notEqual((await replacement.json()).id, id);

      const otherAdmin = await f.call(
        '/api/users',
        { ...body, username: 'zastupce', role: 'dispatcher', employeeId: null },
        admin.cookie,
        admin.csrf,
      );
      assert.equal(otherAdmin.status, 201);
      const selfDeletion = await remove(
        `/api/users/${admin.data.user.id}`,
        admin.data.user.version,
      );
      assert.equal(selfDeletion.status, 200);
      assert.match(selfDeletion.headers.get('set-cookie')!, /forester_session=;/);
      assert.equal((await f.call('/api/bootstrap', undefined, admin.cookie)).status, 401);
      await f.login('zastupce', password);
    } finally {
      await f.close();
    }
  });
}
