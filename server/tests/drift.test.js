// Ajustes aplicados que ya no estan como quedaron. Registro y servicios falsos, con memoria: ningun comando real.
import './support/sandbox.js';
import { calls, fakeWindows, scQc } from './support/fake-spawn.js';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

process.env.CLI_MODE = 'true';
const { readChanges, writeChanges } = await import('../lib/shared.js');
const { findDrift, reapply } = await import('../lib/drift.js');
const { undoChange } = await import('../lib/changes.js');
const { runPrivacyActionNative, PRIVACY_SETTINGS } = await import('../lib/privacy.js');
const { runGamingActionNative } = await import('../lib/gaming.js');
const { runServicesActionNative } = await import('../lib/services.js');
const { app } = await import('../server.js');

const quiet = () => {};
const reg = new Map(); // CLAVE\VALOR -> [tipo, dato]
const svc = new Map(); // servicio -> tipo de inicio, como lo escribe `sc config`
let broken = () => false;
const START = { auto: '2   AUTO_START', 'delayed-auto': '2   AUTO_START  (DELAYED)', demand: '3   DEMAND_START', disabled: '4   DISABLED' };
const windows = (cmd, args) => {
  if (broken(cmd, args)) return { code: 5, stderr: 'Acceso denegado.' };
  const [verb, name, , value] = args;
  if (cmd === 'reg') {
    const id = `${name}\\${value}`.toUpperCase();
    if (verb === 'add') { reg.set(id, [args[5], args[7]]); return {}; }
    if (verb === 'delete') return { code: reg.delete(id) ? 0 : 1 };
    if (!reg.has(id)) return { code: 1, stderr: 'ERROR: no se encuentra' };
    const [type, data] = reg.get(id);
    return { stdout: `\r\n${name}\r\n    ${value}    ${type}    ${type === 'REG_DWORD' ? `0x${Number(data).toString(16)}` : data}\r\n\r\n` };
  }
  if (cmd !== 'sc.exe') return {};
  if (!svc.has(name)) return { code: 1060 };
  if (verb === 'config') svc.set(name, args[3]);
  return verb === 'qc' ? { stdout: scQc(name, name, START[svc.get(name)]) } : {};
};
const ADS = `${PRIVACY_SETTINGS.find((s) => s.id === 'ads').key}\\Enabled`.toUpperCase();
const protect = (SETTINGS) => runPrivacyActionNative({ SETTINGS }, quiet);
const names = async () => (await findDrift()).items.map((i) => i.setting);

beforeEach(() => {
  reg.clear(); svc.clear(); broken = () => false; fakeWindows(windows);
  for (const m of ['privacy', 'gaming', 'searchindex', 'services', 'oemdebloat']) writeChanges(m, []);
});

describe('que ajustes cambiaron', () => {
  it('lo que sigue como quedo no aparece', async () => {
    await protect('ads,location');
    assert.deepEqual(await findDrift(), { items: [], unread: 0 });
  });

  it('dice que cambio, lo que se aplico y lo que hay ahora', async () => {
    await protect('ads,location');
    reg.set(ADS, ['REG_DWORD', '1']);
    const { items } = await findDrift();
    assert.equal(items.length, 1);
    const [{ key, module, name, expected, current }] = items;
    assert.deepEqual({ key, module, name, expected, current }, { key: 'privacy:0', module: 'privacy', name: 'ID de publicidad', expected: '0', current: '1' });
  });

  it('un valor borrado tambien cuenta', async () => {
    await protect('ads');
    reg.delete(ADS);
    assert.equal((await findDrift()).items[0].current, null);
  });

  it('lo que no se puede leer no se da por cambiado', async () => {
    await protect('ads');
    broken = (cmd) => cmd === 'reg';
    assert.deepEqual(await findDrift(), { items: [], unread: 1 });
  });

  it('manda lo ultimo que se hizo con el ajuste, tambien si fue deshacer', async () => {
    await protect('ads');
    reg.set(ADS, ['REG_DWORD', '1']);
    await protect('ads');
    assert.deepEqual(await names(), []);
    // Deshacer la primera fila borra el valor: lo pidio la persona, aunque la segunda siga vigente.
    await new Promise((r) => setTimeout(r, 5));
    await undoChange('privacy', 0);
    assert.equal(reg.has(ADS), false);
    assert.deepEqual(await names(), []);
  });

  it('un cambio cortado a la mitad no se compara', async () => {
    await protect('ads');
    const rows = readChanges('privacy');
    rows[0].unconfirmed = true;
    writeChanges('privacy', rows);
    reg.set(ADS, ['REG_DWORD', '1']);
    assert.deepEqual(await names(), []);
  });

  it('una fila que no es de un ajuste de la app se ignora', async () => {
    writeChanges('privacy', [{ id: 0, at: '2026-01-01T00:00:00.000Z', module: 'privacy', target: 'HKCU\\Software\\Ajeno\\X', newValue: '0', previousValue: '1', reversible: true }]);
    assert.deepEqual(await findDrift(), { items: [], unread: 0 });
    assert.deepEqual(calls, []);
  });

  it('lo que aplico una version anterior con otro valor no se ofrece: hoy se escribiria otra cosa', async () => {
    await protect('ads');
    const rows = readChanges('privacy');
    rows[0].newValue = '7';
    writeChanges('privacy', rows);
    assert.deepEqual(await names(), []);
  });

  it('servicios: compara el tipo de inicio, no si esta detenido, e ignora los desinstalados', async () => {
    svc.set('VendorSvc', 'auto').set('OtroSvc', 'auto').set('ArmouryCrateControlInterface', 'auto');
    await runServicesActionNative({ SERVICES: 'VendorSvc,OtroSvc' }, quiet);
    await runServicesActionNative({ SERVICES: 'ArmouryCrateControlInterface', MODE: 'demand' }, quiet);
    assert.deepEqual(await names(), []);
    svc.set('VendorSvc', 'delayed-auto').set('ArmouryCrateControlInterface', 'auto');
    svc.delete('OtroSvc');
    const { items, unread } = await findDrift();
    assert.deepEqual(items.map((i) => [i.module, i.setting, i.expected, i.current]).sort(), [['services', 'ArmouryCrateControlInterface', 'demand', 'auto'], ['services', 'VendorSvc', 'disabled', 'delayed-auto']]);
    assert.equal(unread, 0);
  });
});

it('lo que aplico un modulo que se unio a otro se compara, y lo vuelve a aplicar el que lo absorbio', async () => {
  const web = PRIVACY_SETTINGS.find((s) => s.id === 'disablewebsearch');
  const row = { id: 0, at: '2026-12-01T00:00:00.000Z', action: 'x', previousValue: null };
  writeChanges('searchindex', [{ ...row, module: 'searchindex', target: `${web.key}\\${web.value}`, valueType: 'REG_DWORD', newValue: '1' }]);
  writeChanges('oemdebloat', [{ ...row, module: 'oemdebloat', target: 'Service\\RazerCentralService', previousValue: 'auto', newValue: 'demand' }]);
  svc.set('RazerCentralService', 'auto');
  const { items } = await findDrift();
  assert.deepEqual(items.map((i) => [i.key, i.module, i.setting]).sort(), [['oemdebloat:0', 'services', 'RazerCentralService'], ['searchindex:0', 'privacy', 'disablewebsearch']]);
  await reapply(items, false, quiet, quiet);
  assert.deepEqual([svc.get('RazerCentralService'), reg.get(`${web.key}\\${web.value}`.toUpperCase())], ['demand', ['REG_DWORD', '1']]);
  assert.deepEqual((await findDrift()).items, []);
});

describe('rutas', () => {
  let server; let base;
  before(async () => { server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}/api`; });
  after(() => { server.closeAllConnections(); server.close(); });
  const post = async (path, body = {}) => { const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const run = async (body) => {
    const { status, body: { job } } = await post('/changes/reapply', body);
    assert.equal(status, 202);
    for (;;) { const now = (await (await fetch(`${base}/jobs/${job.id}`)).json()).job; if (now.finishedAt) return now; await new Promise((r) => setTimeout(r, 10)); }
  };
  const drifted = async () => {
    await protect('ads,location');
    await runGamingActionNative({ SETTINGS: 'gamemode' }, quiet);
    svc.set('ArmouryCrateControlInterface', 'auto');
    await runServicesActionNative({ SERVICES: 'ArmouryCrateControlInterface', MODE: 'disable' }, quiet);
    reg.clear();
    svc.set('ArmouryCrateControlInterface', 'auto');
    return (await (await fetch(`${base}/changes/drift`)).json()).items;
  };

  it('simular dice que cambiaria sin tocar nada', async () => {
    const items = await drifted();
    assert.equal(items.length, 4);
    const job = await run({ items: items.map((i) => i.key), dryRun: true });
    assert.equal(job.plan.length, 4);
    assert.ok(job.plan.every((p) => p.reversible));
    assert.equal(reg.size, 0);
  });

  it('vuelve a aplicar solo lo pedido, con su modo, y se puede deshacer', async () => {
    const items = await drifted();
    const pick = items.filter((i) => ['ads', 'ArmouryCrateControlInterface'].includes(i.setting));
    const job = await run({ items: pick.map((i) => i.key) });
    assert.equal(job.status, 'done', job.error);
    assert.equal(job.changes, 2);
    assert.deepEqual([...reg], [[ADS, ['REG_DWORD', '0']]]);
    assert.equal(svc.get('ArmouryCrateControlInterface'), 'disabled');
    assert.equal(readChanges('services').at(-1).previousValue, 'auto');
    assert.deepEqual((await names()).sort(), ['gamemode', 'location']);
  });

  it('rechaza lo que no cambio y las listas que no lo son', async () => {
    await drifted();
    assert.equal((await post('/changes/reapply', { items: ['privacy:99'] })).status, 409);
    for (const items of [undefined, 'privacy:0', [], [1]]) assert.equal((await post('/changes/reapply', { items })).status, 400, String(items));
  });

  it('dejarlo asi lo quita de la lista, hasta que se vuelva a aplicar', async () => {
    await protect('ads');
    reg.set(ADS, ['REG_DWORD', '1']);
    assert.equal((await post('/changes/privacy/0/keep')).status, 200);
    assert.deepEqual(await names(), []);
    assert.equal(readChanges('privacy')[0].newValue, '0', 'la fila sigue contando lo que paso');
    await protect('ads');
    reg.set(ADS, ['REG_DWORD', '1']);
    assert.deepEqual(await names(), ['ads']);
    assert.equal((await post('/changes/privacy/99/keep')).status, 404);
  });
});

it('cada ajuste de registro que se compara es unico entre modulos', async () => {
  const { GAMING_SETTINGS } = await import('../lib/gaming.js');
  const targets = [...PRIVACY_SETTINGS, ...GAMING_SETTINGS].map((s) => `${s.key}\\${s.value}`.toUpperCase());
  assert.equal(new Set(targets).size, targets.length);
});
