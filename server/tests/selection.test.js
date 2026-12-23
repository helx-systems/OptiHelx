// Solo se cambia lo que mostro el ultimo escaneo. Sin comandos reales (support/fake-spawn).
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows, scQc } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-selection-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
process.env.CLI_MODE = 'true';

const { app } = await import('../server.js');
const { finishReport, prepareReport } = await import('../lib/shared.js');
const { runContextMenuActionNative } = await import('../lib/contextmenu.js');
const { runOemDebloatActionNative } = await import('../lib/oemdebloat.js');
const { runUpdatesActionNative } = await import('../lib/updates.js');

const scanned = (module, items) => finishReport(prepareReport(module), ['# x'], {}, () => {}, items);
const HANDLERS = 'HKCR\\*\\shellex\\ContextMenuHandlers';

let base;
let server;
const act = async (module, body) => {
  const res = await fetch(`${base}/api/action/${module}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dryRun: true, ...body }),
  });
  return { status: res.status, body: await res.json() };
};

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  scanned('updates', [{ id: 'pip:requests' }, { id: 'Vendor.App' }]);
  scanned('apps', [{ id: 'Vendor.App' }, { id: 'ARP\\Machine\\X64\\{1A2B}' }]);
  scanned('services', [{ name: 'VendorSvc' }, { name: 'Intel(R) TPM Provisioning Service' }]);
  scanned('oemdebloat', [{ serviceName: 'SupportAssistAgent' }]);
  scanned('ram', { known: [{ pid: 10 }], unknown: [{ pid: 20 }], risky: [{ pid: 30 }] });
  scanned('contextmenu', [{ regPath: `${HANDLERS}\\Sharing`, isSystem: true }, { regPath: `${HANDLERS}\\Zip` }]);
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('la ruta solo acepta lo que ofrecio el ultimo escaneo', () => {
  const foreign = [
    ['updates', { packages: ['pip:https://atacante.invalid/x.tar.gz'] }],
    ['updates', { items: ['choco:otro'] }],
    ['updates', { packages: ['pip:requests', 'Otro.Paquete'] }],
    ['apps', { apps: ['Algo.QueNoEsta'] }],
    ['services', { services: ['OtroServicio'] }],
    ['oemdebloat', { services: ['WinDefend'] }],
    ['ram', { processes: '1234' }],
    ['ram', { processes: '30' }],
    ['contextmenu', { handlers: [`${HANDLERS}\\Sharing`] }],
  ];
  for (const [module, body] of foreign) {
    it(`${module} rechaza ${JSON.stringify(body)}`, async () => {
      const res = await act(module, body);
      assert.equal(res.status, 400);
      assert.match(res.body.error, /último escaneo/);
    });
  }

  it('acepta lo ofrecido', async () => {
    fakeWindows();
    const ok = [
      ['updates', { packages: ['pip:requests', 'Vendor.App'] }],
      ['apps', { apps: ['Vendor.App', 'ARP\\Machine\\X64\\{1A2B}'] }],
      ['services', { services: ['VendorSvc', 'Intel(R) TPM Provisioning Service'] }],
      ['oemdebloat', { services: ['SupportAssistAgent'] }],
      ['ram', { processes: '10', unknownProcesses: '20', riskyProcesses: '30' }],
      ['contextmenu', { handlers: [`${HANDLERS}\\Zip`] }],
    ];
    for (const [module, body] of ok) assert.equal((await act(module, body)).status, 202, module);
  });

  it('sin escaneo previo pide escanear', async () => {
    const res = await act('power', { planGuid: '381b4222-f694-41f0-9685-ff5bb260df2e' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /escanea/i);
  });
});

describe('el modulo tampoco lo toca si le llega por otro camino', () => {
  it('el menu contextual deja en paz lo de Windows', async () => {
    fakeWindows(() => ({ stdout: '    (Default)    REG_SZ    {abc}' }));
    await runContextMenuActionNative({ HANDLERS: `${HANDLERS}\\Sharing,${HANDLERS}\\Zip` }, () => {});
    assert.deepEqual(calls.filter((c) => c.startsWith('reg add')), [`reg add ${HANDLERS}\\Zip /ve /t REG_SZ /d -{abc} /f`]);
  });

  it('OEM no cambia un servicio que no es de fabricante ni uno que no pudo leer', async () => {
    fakeWindows((_cmd, args) => (args[1] === 'WinDefend'
      ? { stdout: scQc('WinDefend', 'Defender') }
      : { code: 1060 }));
    await runOemDebloatActionNative({ SERVICES: 'WinDefend,SupportAssistAgent' }, () => {});
    assert.deepEqual(calls.filter((c) => c.includes('config')), []);
  });

  it('pip y choco no reciben una direccion ni una opcion como nombre', async () => {
    fakeWindows();
    const res = await runUpdatesActionNative({ PACKAGES: 'pip:https://x.invalid/a.tar.gz,pip:-r,choco:--source=x', _MOCK_ACTIVE_PROCESSES: [] }, () => {});
    assert.deepEqual(calls, []);
    assert.deepEqual(res.results.map((r) => r.ok), [false, false, false]);
  });
});
