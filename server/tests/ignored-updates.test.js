// Actualizaciones que no se vuelven a ofrecer. Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';

process.env.CLI_MODE = 'true';
const { runUpdatesScanNative, runUpdatesActionNative } = await import('../lib/updates.js');
const { getConsolidatedStatus } = await import('../lib/status.js');
const { getScanTimeline } = await import('../lib/shared.js');
const { app } = await import('../server.js');

const table = ['Nombre            Id.               Versión  Disponible Origen', '-'.repeat(60),
  'Fijada            Vendor.Fijada     1.0      1.1        winget', 'Obsidian          Obsidian.Obsidian 1.5.0    1.6.0      winget', ''].join('\r\n');
const windows = (cmd, args) => (cmd === 'where' ? (args[0] === 'winget' ? { stdout: 'C:\\x' } : { code: 1 }) : cmd === 'winget' && args[0] === 'upgrade' ? { stdout: table } : {});
let server; let base;
before(async () => {
  fakeWindows(windows);
  await runUpdatesScanNative(() => {});
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); });
const put = async (body) => (await fetch(`${base}/updates/ignored`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
const ignoredItems = async () => (await (await fetch(`${base}/reports/updates/items`)).json()).items.filter((i) => i.ignored).map((i) => i.id);

it('lo ignorado se marca, no cuenta como pendiente y se puede volver a ofrecer', async () => {
  assert.equal(await put({ id: 'Vendor.Fijada', ignored: true }), 200);
  assert.deepEqual([await ignoredItems(), getConsolidatedStatus().updates.winget.count], [['Vendor.Fijada'], 1]);
  assert.equal(await put({ id: 'Vendor.Fijada', ignored: false }), 200);
  assert.deepEqual([await ignoredItems(), getConsolidatedStatus().updates.winget.count], [[], 2]);
});

it('sigue ignorado despues de escanear, y el conteo del escaneo lo descuenta', async () => {
  await put({ id: 'Vendor.Fijada', ignored: true });
  await runUpdatesScanNative(() => {});
  assert.deepEqual(await ignoredItems(), ['Vendor.Fijada']);
  assert.equal(getScanTimeline()[0].counts.total, 1);
});

it('actualizar todo no lo instala; elegirlo a mano, si', async () => {
  assert.equal(await put({ id: 'Vendor.Fijada', ignored: true }), 200);
  const installed = async (env) => { calls.length = 0; await runUpdatesActionNative({ ...env, _MOCK_ACTIVE_PROCESSES: [] }, () => {}); return calls.map((c) => c.match(/--id (\S+)/)?.[1]).filter(Boolean); };
  assert.deepEqual(await installed({}), ['Obsidian.Obsidian']);
  assert.deepEqual(await installed({ PACKAGES: 'Vendor.Fijada' }), ['Vendor.Fijada']);
});

it('solo acepta lo que ofrecio el ultimo escaneo', async () => {
  assert.equal(await put({ id: 'No.Existe', ignored: true }), 404);
  for (const body of [{}, { id: 7, ignored: true }, { id: 'Vendor.Fijada', ignored: 'si' }]) assert.equal(await put(body), 400, JSON.stringify(body));
});
