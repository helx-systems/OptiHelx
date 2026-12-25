// Repetir un ajuste no pisa el original en el historial, y sin lectura previa no se escribe.
// Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows, scQc } from './support/fake-spawn.js';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { runPrivacyActionNative } = await import('../lib/privacy.js');
const { runGamingActionNative } = await import('../lib/gaming.js');
const { runSearchIndexActionNative, runSearchIndexScanNative } = await import('../lib/searchindex.js');
const { runServicesActionNative } = await import('../lib/services.js');
const { runPowerActionNative } = await import('../lib/power.js');
const { runSmartDiskActionNative } = await import('../lib/smartdisk.js');
const { collectFailures, MODULES, loadJsonSafe, readChanges } = await import('../lib/shared.js');

const dword = (args, n) => ({ stdout: `\r\nHKEY\\x\r\n    ${args[3]}    REG_DWORD    0x${n.toString(16)}\r\n` });
const run = (fn, env) => collectFailures(() => (env ? fn(env, () => {}) : fn(() => {})));
const writes = () => calls.filter((c) => /^(reg add|sc\.exe config|powercfg \/setactive|fsutil behavior set)/.test(c));

const SETTINGS = [
  ['privacy', runPrivacyActionNative, { SETTINGS: 'telemetry' }, 0],
  ['gaming', runGamingActionNative, { SETTINGS: 'hags' }, 2],
  ['searchindex', runSearchIndexActionNative, { SETTINGS: 'preventlowdisk' }, 5000],
];

describe('ajustes de registro', () => {
  for (const [module, fn, env, applied] of SETTINGS) {
    it(`${module}: ya aplicado, ni se escribe ni se anota`, async () => {
      fakeWindows((_c, args) => (args[0] === 'query' ? dword(args, applied) : {}));
      const before = readChanges(module).length;
      await run(fn, env);
      assert.deepEqual(writes(), []);
      assert.equal(readChanges(module).length, before);
    });

    for (const [what, reply] of [['se agoto el tiempo', { code: -1 }], ['acceso denegado', { code: 1, stderr: 'ERROR: Acceso denegado.' }]]) {
      it(`${module}: ${what} al leer, no se aplica`, async () => {
        fakeWindows((_c, args) => (args[0] === 'query' ? reply : {}));
        const { failures } = await run(fn, env);
        assert.equal(failures.length, 1);
        assert.deepEqual(writes(), []);
      });
    }

    it(`${module}: sin configurar si se aplica`, async () => {
      fakeWindows((_c, args) => (args[0] === 'query' ? { code: 1, stderr: 'ERROR: no se encontro la clave.' } : {}));
      await run(fn, env);
      assert.equal(writes().length, 1);
      assert.equal(readChanges(module).at(-1).previousValue, null);
    });
  }
});

describe('el resto de lo que guarda un valor anterior', () => {
  it('busqueda: lo ya aplicado se ve aplicado al escanear', async () => {
    fakeWindows((_c, args) => (args[0] !== 'query' || !args[3] ? {} : dword(args, { PreventIndexingLowDiskSpaceMB: 5000, AllowIndexingEncryptedStoresOrItems: 0 }[args[3]] ?? 7)));
    await run(runSearchIndexScanNative);
    const { optimizedCount, pendingCount } = loadJsonSafe(join(MODULES.searchindex.dir, 'reports', MODULES.searchindex.countsFile));
    assert.deepEqual([optimizedCount, pendingCount], [2, 2]);
  });

  it('servicio con inicio retrasado: deshacer lo devuelve retrasado', async () => {
    fakeWindows((_c, args) => (args[0] === 'qc' ? { stdout: scQc('VendorSvc', 'Vendor', '2   AUTO_START  (DELAYED)') } : {}));
    await run(runServicesActionNative, { SERVICES: 'VendorSvc' });
    assert.equal(readChanges('services').at(-1).previousValue, 'delayed-auto');
  });

  it('servicio ya deshabilitado: no se vuelve a anotar', async () => {
    fakeWindows((_c, args) => (args[0] === 'qc' ? { stdout: scQc('VendorSvc', 'Vendor', '4   DISABLED') } : {}));
    await run(runServicesActionNative, { SERVICES: 'VendorSvc' });
    assert.deepEqual(writes(), []);
  });

  const GUID = '381b4222-f694-41f0-9685-ff5bb260df2e';
  const list = { stdout: `GUID: ${GUID}  (Equilibrado)` };

  it('plan ya activo: no se anota', async () => {
    fakeWindows((_c, args) => (args[0] === '/list' || args[0] === '/getactivescheme' ? list : {}));
    await run(runPowerActionNative, { PLAN_GUID: GUID });
    assert.deepEqual(writes(), []);
  });

  it('sin saber el plan activo no se cambia', async () => {
    fakeWindows((_c, args) => (args[0] === '/list' ? list : { code: 1 }));
    const { failures } = await run(runPowerActionNative, { PLAN_GUID: GUID });
    assert.equal(failures.length, 1);
    assert.deepEqual(writes(), []);
  });

  it('TRIM sin poder leer el estado: no se cambia', async () => {
    fakeWindows((_c, args) => (args[1] === 'query' ? { code: 1 } : {}));
    const { failures } = await run(runSmartDiskActionNative, { ACTIONS: 'enable_trim' });
    assert.equal(failures.length, 1);
    assert.deepEqual(writes(), []);
  });
});
