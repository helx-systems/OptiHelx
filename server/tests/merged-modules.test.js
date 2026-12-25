// La 1.17.0 unio Buscador a Privacidad, Shaders a Limpieza y Fabricantes a Servicios. Sin comandos reales.
import { root } from './support/sandbox.js';
import { calls, fakeWindows, scQc } from './support/fake-spawn.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

process.env.CLI_MODE = 'true'; // sin esto server.js abre el puerto 3001 de verdad
const { runServicesActionNative, runServicesScanNative } = await import('../lib/services.js');
const { runCleanupActionNative, runCleanupScanNative } = await import('../lib/cleanup.js');
const { PRIVACY_SETTINGS } = await import('../lib/privacy.js');
const { collectFailures, loadItems, readChanges, VALID_MODULES } = await import('../lib/shared.js');
const { app } = await import('../server.js');

const quiet = () => {};
const MERGED = { searchindex: 'privacy', shadercache: 'cleanup', oemdebloat: 'services' };

it('los tres modulos ya no se escanean ni aplican nada', () => {
  assert.equal(VALID_MODULES.length, 14);
  for (const m of Object.keys(MERGED)) assert.ok(!VALID_MODULES.includes(m), m);
});

describe('servicios de fabricante, dentro de Servicios', () => {
  const service = (Name, StartMode, PathName, DisplayName = Name) => ({ Name, DisplayName, State: 'Running', StartMode, ProcessId: 9, PathName });
  const list = [
    service('HpTouchpointAnalyticsService', 'Auto', 'C:\\Windows\\System32\\DriverStore\\hp\\TouchpointAnalyticsClientService.exe', 'HP Insights Analytics'),
    service('RazerCentralService', 'Manual', 'C:\\Program Files\\Razer\\svc.exe'),
    service('VendorSvc', 'Auto', 'C:\\Vendor\\svc.exe'),
    service('VendorManual', 'Manual', 'C:\\Vendor\\manual.exe'),
    service('Spooler', 'Auto', 'C:\\Windows\\System32\\spoolsv.exe'),
    service('WinDefend', 'Auto', 'C:\\ProgramData\\Microsoft\\Windows Defender\\MsMpEng.exe', 'Dell SupportAssist Agent'), // protegido aunque se llame como uno de fabricante
  ];

  it('el escaneo ofrece tambien los que viven en la carpeta de Windows y los que ya estan en manual', async () => {
    fakeWindows((cmd, args) => (cmd === 'powershell' && args.at(-1).includes('Win32_Service') ? { stdout: JSON.stringify(list) } : {}));
    await runServicesScanNative(quiet);
    const items = loadItems('services');
    assert.deepEqual(items.map((s) => [s.name, s.oem, s.startMode]).sort(), [
      ['HpTouchpointAnalyticsService', 'HP', 'Auto'], ['RazerCentralService', 'Razer', 'Manual'], ['VendorSvc', undefined, 'Auto'],
    ]);
    assert.ok(items.find((s) => s.oem === 'HP').desc);
  });

  const run = async (env, start = '2   AUTO_START  (DELAYED)', path = 'C:\\Windows\\System32\\DriverStore\\hp\\a.exe') => {
    fakeWindows((_c, args) => (args[0] === 'qc' ? { stdout: scQc(args[1], args[1], start, path) } : args[0] === 'query' ? { stdout: 'STATE : 4  RUNNING' } : {}));
    const { failures } = await collectFailures(() => runServicesActionNative(env, quiet));
    return { failures, wrote: calls.filter((c) => / (config|stop) /.test(c)) };
  };

  it('en manual solo cambia el inicio, y se anota como estaba', async () => {
    assert.deepEqual(await run({ SERVICES: 'HpTouchpointAnalyticsService', MODE: 'demand' }), { failures: [], wrote: ['sc.exe config HpTouchpointAnalyticsService start= demand'] });
    assert.deepEqual([readChanges('services').at(-1)].map((c) => [c.previousValue, c.newValue]), [['delayed-auto', 'demand']]);
  });

  it('si ya esta en manual no se escribe ni se anota', async () => {
    const before = readChanges('services').length;
    assert.deepEqual(await run({ SERVICES: 'HpTouchpointAnalyticsService', MODE: 'demand' }, '3   DEMAND_START'), { failures: [], wrote: [] });
    assert.equal(readChanges('services').length, before);
  });

  it('sin modo se detiene y se deshabilita, como siempre', async () => {
    assert.deepEqual((await run({ SERVICES: 'HpTouchpointAnalyticsService' })).wrote, ['sc.exe stop HpTouchpointAnalyticsService', 'sc.exe config HpTouchpointAnalyticsService start= disabled']);
  });

  it('lo de Windows sigue protegido en los dos modos', async () => {
    for (const MODE of ['demand', 'disable']) {
      for (const name of ['WinDefend', 'Spooler']) {
        const { failures, wrote } = await run({ SERVICES: name, MODE });
        assert.deepEqual([failures.length, wrote], [1, []], `${name} ${MODE}`);
      }
    }
  });
});

it('Privacidad trae los cuatro ajustes de busqueda, al final para no mover la posicion de los demas', () => {
  assert.equal(PRIVACY_SETTINGS.length, 20);
  assert.deepEqual(PRIVACY_SETTINGS.slice(16).map((s) => [s.id, s.value, s.safeValue]), [
    ['preventlowdisk', 'PreventIndexingLowDiskSpaceMB', '5000'], ['disableencrypted', 'AllowIndexingEncryptedStoresOrItems', '0'],
    ['preventremotefiles', 'PreventIndexingUncachedRemoteFiles', '1'], ['disablewebsearch', 'DisableWebSearch', '1'],
  ]);
});

it('Limpieza vacia las siete carpetas de shaders y dice cuanto libero', async () => {
  const dirs = ['local/D3DSCache', 'local/NVIDIA/DXCache', 'local/NVIDIA/GLCache', 'roaming/NVIDIA/ComputeCache', 'local/AMD/DxcCache', 'local/AMD/DxCache', 'local/Intel/ShaderCache'].map((d) => join(root, d));
  for (const dir of dirs) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'a.bin'), Buffer.alloc(1048576)); }
  fakeWindows();
  assert.deepEqual(await runCleanupActionNative({ CLEAN_CATEGORIES: 'shaderCache', DRY_RUN: 'true' }, quiet), { ok: true, dryRun: true, freedMB: 7, deletedFiles: 7, errors: 0 });
  assert.ok(dirs.every((d) => existsSync(join(d, 'a.bin'))), 'simular no borra');
  await runCleanupScanNative(30, quiet);
  assert.equal(loadItems('cleanup').find((c) => c.key === 'shaderCache').sizeMB, 7);
  assert.equal((await runCleanupActionNative({ CLEAN_CATEGORIES: 'shaderCache' }, quiet)).freedMB, 7);
  assert.ok(dirs.every((d) => existsSync(d) && !existsSync(join(d, 'a.bin'))));
});

describe('tareas programadas de los modulos que se unieron', () => {
  let server; let base;
  before(async () => { server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}/api`; });
  after(() => { server.closeAllConnections(); server.close(); });
  const names = async () => (await (await fetch(`${base}/scheduler`)).json()).tasks.map((x) => x.name);

  it('se ven solo si existen, para poder apagarlas', async () => {
    fakeWindows(() => ({ stdout: '"\\SearchIndex_Monthly","26/12/2026 3:00:00","Ready"\r\n' }));
    const seen = await names();
    assert.ok(seen.includes('SearchIndex_Monthly'));
    assert.ok(!seen.includes('ShaderCache_Monthly') && seen.includes('PrivacyOptimizer_Weekly'));
  });

  it('al cambiarles el horario escanean el modulo que las absorbio', async () => {
    fakeWindows();
    const res = await fetch(`${base}/scheduler/SearchIndex_Monthly/reschedule`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ frequency: 'weekly', time: '03:00', days: ['SUN'] }) });
    assert.ok(res.ok, String(res.status));
    for (let i = 0; i < 100 && !calls.some((c) => c.includes('/Create')); i++) await new Promise((r) => setTimeout(r, 20));
    assert.match(calls.find((c) => c.includes('/Create')), /-Module privacy /);
  });

  it('Notify.ps1 entiende el nombre viejo que quedo en la tarea', () => {
    const script = readFileSync(join(import.meta.dirname, '../../scripts/Notify.ps1'), 'utf-8');
    for (const [from, to] of Object.entries(MERGED)) assert.match(script, new RegExp(`${from} = '${to}'`));
  });
});
