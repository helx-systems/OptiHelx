// Una rutina que necesita administrador no se programa: la tarea correria sin el.
// Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { it, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.CLI_MODE = 'true';
const { app } = await import('../server.js');
const { getProfiles } = await import('../lib/profiles.js');
const { listScheduledProfiles } = await import('../lib/automation.js');

const server = app.listen(0, '127.0.0.1');
await new Promise((r) => { server.once('listening', r); });
const url = `http://127.0.0.1:${server.address().port}/api`;
after(() => { server.closeAllConnections(); server.close(); });

it('los perfiles que escriben en HKLM se marcan; Desarrollador no', () => {
  assert.deepEqual(getProfiles().map((p) => [p.id, p.requiresAdmin]), [['gaming', true], ['work', true], ['battery', true], ['dev', false]]);
});

it('programarlos responde 400 con el motivo y no crea la tarea', async () => {
  for (const profileId of ['gaming', 'work', 'battery']) {
    fakeWindows();
    const res = await fetch(`${url}/scheduler/profiles`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profileId, time: '10:00' }),
    });
    assert.equal(res.status, 400, profileId);
    assert.match((await res.json()).error, /administrador/);
    assert.deepEqual(calls, []);
  }
});

it('las que ya existen se listan marcadas y se pueden eliminar', async () => {
  fakeWindows((_c, args) => (args[0] === '/Query' ? { stdout: '"\\Optimizador_Profile_Gaming","N/A","Ready"\r\n' } : {}));
  assert.deepEqual((await listScheduledProfiles()).map((t) => [t.profileId, t.requiresAdmin]), [['gaming', true]]);
  const res = await fetch(`${url}/scheduler/profiles/Optimizador_Profile_Gaming`, { method: 'DELETE' });
  assert.equal(res.status, 202);
});
