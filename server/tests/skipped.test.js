// Lo elegido que no se toco no puede terminar como exito. Sin comandos reales
// (support/fake-spawn), con la salida de `sc` de un Windows en español.
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows, scQc } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-skipped-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
after(() => rmSync(dataDir, { recursive: true, force: true }));

const { collectFailures } = await import('../lib/shared.js');
const { runServicesActionNative } = await import('../lib/services.js');
const { runOemDebloatActionNative } = await import('../lib/oemdebloat.js');
const { runStartupActionNative } = await import('../lib/startup.js');
const { runAppsActionNative } = await import('../lib/apps.js');
const { runUpdatesActionNative } = await import('../lib/updates.js');

const failuresOf = async (run) => (await collectFailures(run)).failures.join('; ');

describe('servicios en un Windows en español', () => {
  const respond = (_cmd, [verb, name]) => {
    if (verb === 'qc') return { stdout: scQc(name) };
    if (verb === 'query') return { stdout: `NOMBRE_SERVICIO: ${name}\r\n        TIPO               : 10  WIN32_OWN_PROCESS\r\n        ESTADO             : 4  RUNNING\r\n` };
    return {};
  };

  it('Servicios lo detiene y lo deshabilita', async () => {
    fakeWindows(respond);
    assert.equal(await failuresOf(() => runServicesActionNative({ SERVICES: 'VendorSvc', OPTIMIZE_SERVICES: 'VendorSvc' }, () => {})), '');
    assert.deepEqual(calls.filter((c) => /stop|config/.test(c)), ['sc.exe stop VendorSvc', 'sc.exe config VendorSvc start= disabled']);
  });

  it('OEM lo pasa a manual', async () => {
    fakeWindows(respond);
    assert.equal(await failuresOf(() => runOemDebloatActionNative({ SERVICES: 'SupportAssistAgent' }, () => {})), '');
    assert.deepEqual(calls.filter((c) => c.includes('config')), ['sc.exe config SupportAssistAgent start= demand']);
  });
});

describe('lo que se omite cuenta como fallo', () => {
  it('servicio que no se pudo leer', async () => {
    fakeWindows(() => ({ code: 5, stdout: 'Acceso denegado' }));
    assert.match(await failuresOf(() => runServicesActionNative({ SERVICES: 'VendorSvc', OPTIMIZE_SERVICES: 'VendorSvc' }, () => {})), /VendorSvc/);
  });

  it('programa de inicio de todo el equipo sin ser administrador', async () => {
    const key = 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
    fakeWindows((cmd, args) => {
      if (cmd === 'net') return { code: 2 };
      return cmd === 'reg' && args[1] === key ? { stdout: `${key}\r\n    AcmeTray    REG_SZ    C:\\acme.exe\r\n` } : {};
    });
    const run = (dry) => failuresOf(() => runStartupActionNative({ OPTIMIZE_PROGRAMS: `${key}\\AcmeTray`, DRY_RUN: dry }, () => {}));
    assert.match(await run('false'), /AcmeTray: requiere administrador/);
    assert.equal(await run('true'), '');
    assert.deepEqual(calls.filter((c) => c.startsWith('reg delete')), []);
  });

  it('aplicacion abierta que no se pudo actualizar', async () => {
    fakeWindows();
    const items = await failuresOf(() => runUpdatesActionNative({ PACKAGES: 'Google.Chrome', _MOCK_ACTIVE_PROCESSES: new Set(['chrome.exe', 'chrome']) }, () => {}));
    assert.match(items, /está abierto/);
  });

  it('paquete protegido', async () => {
    fakeWindows();
    assert.match(await failuresOf(() => runAppsActionNative({ APPS: 'Microsoft.WindowsStore', OPTIMIZE_APPS: 'Microsoft.WindowsStore' }, () => {})), /protegido/);
  });
});
