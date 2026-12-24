// Lo que se muestra antes de confirmar sale de la simulacion y es lo que se aplica. Sin comandos reales.
import { root } from './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { existsSync, lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { startJob } = await import('../lib/jobs.js');
const { makeGuard } = await import('../lib/shared.js');
const { runCleanupActionNative, runCleanupScanNative } = await import('../lib/cleanup.js');
const { runAppsScanNative, runAppsActionNative } = await import('../lib/apps.js');
const { runNetworkActionNative } = await import('../lib/network.js');
const { runSmartDiskActionNative } = await import('../lib/smartdisk.js');
const { loadItems } = await import('../lib/shared.js');
const { runContextMenuActionNative } = await import('../lib/contextmenu.js');

const DAY = 86400000;
const temp = join(root, 'temp');
const put = (...path) => { const f = join(temp, ...path); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, 'x'.repeat(2048)); return f; };
/** En Windows la fecha de creacion no se puede atrasar: se adelanta el reloj. */
async function later(ms, fn) {
  const now = Date.now;
  Date.now = () => now() + ms;
  try { return await fn(); } finally { Date.now = now; }
}
const job = (run, dryRun = true) => startJob({ key: 'x', dryRun, run }).done;
const dry = (fn, env) => job(({ onOutput }) => fn({ DRY_RUN: 'true', ...env }, onOutput));

beforeEach(() => { fakeWindows(); rmSync(temp, { recursive: true, force: true }); mkdirSync(temp); });

describe('plan de una simulacion', () => {
  it('separa lo que se puede deshacer, lo que no y lo que no deja huella', async () => {
    const { plan } = await job(async ({ onOutput }) => {
      const guard = makeGuard('services', { dryRun: true, writeLog: onOutput });
      const never = () => assert.fail('una simulacion no ejecuta');
      await guard('Con valor anterior', never, { previousValue: 'auto' });
      await guard('No existia', never, { previousValue: null });
      await guard('Sin vuelta', never, {});
      await guard('Pasajero', never, {}, { transient: true });
    });
    assert.deepEqual(plan.map((p) => [p.module, p.action, p.reversible]), [
      ['services', 'Con valor anterior', true], ['services', 'No existia', true],
      ['services', 'Sin vuelta', false], ['services', 'Pasajero', null],
    ]);
  });

  it('un trabajo real no lleva plan', async () => {
    assert.equal((await job(async () => {}, false)).plan, undefined);
  });

  it('lo que no pasa por el guard tambien aparece', async () => {
    assert.match((await dry(runNetworkActionNative, {})).plan[0].action, /DNS/);
    assert.match((await dry(runSmartDiskActionNative, { ACTIONS: 'benchmark' })).plan[0].action, /64 MB/);
    assert.deepEqual(calls.filter((c) => /flushdns|registerdns|defrag/.test(c)), []);
  });

  it('no promete lo que al aplicar se saltaria: un menu que no se pudo leer', async () => {
    fakeWindows((cmd) => (cmd === 'reg' ? { code: 1 } : {}));
    const { plan } = await dry(runContextMenuActionNative, { HANDLERS: 'HKCR\\*\\shellex\\ContextMenuHandlers\\WinRAR' });
    assert.deepEqual(plan, []);
  });
});

describe('temporales', () => {
  const clean = (env) => job(({ onOutput }) => runCleanupActionNative({ CLEAN_CATEGORIES: 'temp', ...env }, onOutput), env?.DRY_RUN === 'true');

  it('no borra lo de las ultimas 24 horas, ni una carpeta vieja con algo reciente dentro', async () => {
    const fresh = put('recien.tmp');
    await clean();
    assert.ok(existsSync(fresh));

    // `later` envejece todo: lo reciente se marca con la fecha adelantada.
    const old = put('viejo.tmp');
    const nested = put('carpeta', 'sub', 'en-uso.tmp');
    const { utimesSync } = await import('node:fs');
    utimesSync(nested, new Date(Date.now() + 3 * DAY), new Date(Date.now() + 3 * DAY));
    await later(3 * DAY, clean);
    assert.equal(existsSync(old), false);
    assert.ok(existsSync(nested));
  });

  it('el plan, el escaneo y el borrado cuentan lo mismo', async () => {
    put('a.tmp'); put('b', 'c.tmp'); put('b', 'd.tmp');
    await later(2 * DAY, async () => {
      const { plan } = await clean({ DRY_RUN: 'true' });
      assert.match(plan[0].action, /2 elementos/);
      assert.equal(plan[0].reversible, false);
      assert.ok(existsSync(join(temp, 'a.tmp')));
      const real = await clean();
      assert.match(real.log.map((l) => l.text).join('\n'), /\(2 elementos\)/);
    });
    assert.equal(existsSync(join(temp, 'b')), false);
  });

  it('de un enlace borra el enlace, aunque este roto, y nunca lo que hay al otro lado', async () => {
    const outside = join(root, 'fuera');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'mio.txt'), 'x');
    symlinkSync(outside, join(temp, 'vivo'), 'junction');
    symlinkSync(join(root, 'no-existe'), join(temp, 'roto'), 'junction');
    await later(2 * DAY, clean);
    for (const name of ['vivo', 'roto']) assert.throws(() => lstatSync(join(temp, name)), { code: 'ENOENT' }, name);
    assert.ok(existsSync(join(outside, 'mio.txt')));
  });

  it('sin nada que borrar no hay nada que confirmar, y el escaneo no lo ofrece', async () => {
    writeFileSync(join(temp, 'recien.bin'), Buffer.alloc(3 * 1048576));
    assert.deepEqual((await clean({ DRY_RUN: 'true' })).plan, []);
    await runCleanupScanNative(30, () => {});
    assert.equal(loadItems('cleanup').find((i) => i.key === 'temp').sizeMB, 0);
  });
});

describe('aplicaciones', () => {
  // Formato real de `winget list`: columnas alineadas, a veces con un solo espacio entre ellas.
  const row = (...cells) => cells.map((c, i) => c.padEnd([34, 32, 14, 8][i])).join('');
  const list = [
    row('Nombre', 'Id', 'Versión', 'Origen'), '-'.repeat(88),
    row('Visual C++ 2008  -  9.0.30729.6161', 'Microsoft.VCRedist.2008.x64', '9.0.30729', 'winget').replace('6161Micro', '616 Micro'),
    row('Steam', 'Valve.Steam', '2.10', 'winget'),
    `${'录屏软件'.padEnd(30)}${row('', 'MSIX\\Wuhan', '7.1.5.0', '').slice(34)}`,
    row('Recortada', 'Vendor.IdMuyLargoQueNoEntraEnL…', '1.0', 'winget'),
    '3 paquetes tienen pines que impiden la actualización. Use el comando "winget pin" para ver y editar pines.',
  ].join('\r\n');
  const winget = (cmd, args) => (cmd === 'winget' && args[0] === 'list' ? { stdout: list } : {});

  it('lee cada columna en su sitio y descarta el pie y los id recortados', async () => {
    fakeWindows(winget);
    await runAppsScanNative(() => {});
    const items = loadItems('apps');
    assert.deepEqual(items.map((i) => i.id), ['Microsoft.VCRedist.2008.x64', 'Valve.Steam', 'MSIX\\Wuhan']);
    assert.equal(items[0].protected, true);
    assert.deepEqual(items.map((i) => i.version), ['9.0.30729', '2.10', '7.1.5.0']);
  });

  it('el plan nombra la app, y desinstala solo el id exacto', async () => {
    fakeWindows(winget);
    await runAppsScanNative(() => {});
    const { plan } = await dry(runAppsActionNative, { OPTIMIZE_APPS: 'Valve.Steam' });
    assert.deepEqual(plan, [{ module: 'apps', action: 'Desinstalar Steam (Valve.Steam)', reversible: false }]);
    assert.ok(!calls.some((c) => c.includes('uninstall')));
    await runAppsActionNative({ OPTIMIZE_APPS: 'Valve.Steam' }, () => {});
    assert.ok(calls.some((c) => /uninstall --id Valve\.Steam --exact/.test(c)));
  });
});
