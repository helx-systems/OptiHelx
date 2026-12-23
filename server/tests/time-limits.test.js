// Un instalador o una reparacion no se cortan a los pocos minutos. Sin comandos reales.
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { it, after } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-limits-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
process.env.CLI_MODE = 'true';

const { app } = await import('../server.js');
const { runUpdatesActionNative } = await import('../lib/updates.js');
const { runAppsActionNative } = await import('../lib/apps.js');
const { runSmartDiskActionNative } = await import('../lib/smartdisk.js');
after(() => rmSync(dataDir, { recursive: true, force: true }));

const MIN = 60000;
/** Limites de tiempo pedidos mientras corre `fn`. */
async function limits(fn) {
  const real = globalThis.setTimeout;
  const asked = [];
  globalThis.setTimeout = (cb, ms, ...rest) => { asked.push(ms); return real(cb, ms, ...rest); };
  try { await fn(); } finally { globalThis.setTimeout = real; }
  return asked;
}

it('instalar, desinstalar y optimizar discos tienen al menos media hora', async () => {
  fakeWindows();
  const long = async (run) => { calls.length = 0; return (await limits(run)).filter((ms) => ms >= 30 * MIN).length; };
  assert.equal(await long(() => runUpdatesActionNative({ PACKAGES: 'V.App,pip:a,choco:b', _MOCK_ACTIVE_PROCESSES: [] }, () => {})), 3);
  assert.equal(await long(() => runAppsActionNative({ APPS: 'V.App' }, () => {})), 1);
  assert.equal(await long(() => runSmartDiskActionNative({ ACTIONS: 'trim_all' }, () => {})), 1);
});

it('la accion entera no tiene un tope menor que el de sus comandos', async () => {
  fakeWindows();
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}/api`;
  const asked = await limits(async () => {
    const res = await fetch(`${url}/action/integrity`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"actions":["RestoreHealth"]}' });
    assert.equal(res.status, 202);
    while (!calls.some((c) => c.includes('RestoreHealth'))) await new Promise((r) => setImmediate(r));
  });
  server.closeAllConnections();
  server.close();
  const command = 60 * MIN;
  assert.ok(asked.includes(command), 'corrio la reparacion');
  assert.deepEqual(asked.filter((ms) => ms > 5 * MIN && ms < command), []);
});
