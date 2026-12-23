// Un escaneo que no pudo leer no puede decir que esta todo bien. Sin comandos reales.
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-scans-'));
process.env.OPTIHELX_DATA_DIR = dataDir;

const { checkWingetUpdates, checkPipUpdates, checkChocoUpdates, runUpdatesScanNative } = await import('../lib/updates.js');
const { runAppsScanNative } = await import('../lib/apps.js');
const { collectFailures, findLatestReport, MODULES } = await import('../lib/shared.js');
const { runOemDebloatScanNative } = await import('../lib/oemdebloat.js');
const { runContextMenuScanNative } = await import('../lib/contextmenu.js');
const { runSmartDiskScanNative } = await import('../lib/smartdisk.js');
const { runGamingScanNative } = await import('../lib/gaming.js');
const { runStartupScanNative } = await import('../lib/startup.js');
const { getConsolidatedStatus } = await import('../lib/status.js');
const { calculateHealthScore } = await import('../lib/healthscore.js');
after(() => rmSync(dataDir, { recursive: true, force: true }));

/** `where` encuentra el gestor; el gestor responde lo pedido. */
const manager = (reply) => fakeWindows((cmd) => (cmd === 'where' ? { stdout: 'C:\\x' } : reply));

describe('gestores de paquetes', () => {
  for (const [name, check] of [['winget', checkWingetUpdates], ['pip', checkPipUpdates], ['choco', checkChocoUpdates]]) {
    it(`${name} que falla se informa como error, no como "al dia"`, async () => {
      manager({ code: 1, stdout: 'sin conexion', stderr: 'timeout' });
      const res = await check();
      assert.equal(res.error, true);
      assert.doesNotMatch(res.block, /actualizado/i);
      manager({ code: 1 });
      assert.equal((await check()).error, true, 'tampoco si no dijo nada');
    });
  }

  it('sin pendientes sigue siendo "al dia"', async () => {
    manager({ code: 0, stdout: '[]' });
    assert.equal((await checkPipUpdates()).error, false);
    manager({ code: 0 });
    assert.equal((await checkChocoUpdates()).error, false);
    manager({ code: 0x8A150014, stdout: 'No se encontro ningun paquete' });
    assert.equal((await checkWingetUpdates()).error, false);
  });

  it('lee la tabla de winget en cualquier idioma y no toma el pie por un paquete', async () => {
    const table = (header, foot) => [
      header,
      '-'.repeat(60),
      'Obsidian          Obsidian.Obsidian 1.5.0    1.6.0      winget',
      'Un nombre largo   Vendor.App        2.0      2.1        winget',
      foot, '',
    ].join('\r\n');
    for (const [header, foot] of [
      ['Name              Id                Version  Available  Source', '2 upgrades available.'],
      ['Nombre            Id.               Versión  Disponible Origen', '2 actualizaciones disponibles.'],
    ]) {
      manager({ stdout: table(header, foot) });
      const { items } = await checkWingetUpdates();
      assert.deepEqual(items.map((i) => [i.name, i.id, i.source]), [
        ['Obsidian', 'Obsidian.Obsidian', 'winget'], ['Un nombre largo', 'Vendor.App', 'winget'],
      ]);
    }
  });
});

it('el escaneo que no pudo leer termina con fallo aunque deje reporte', async () => {
  manager({ code: 1 });
  const updates = await collectFailures(() => runUpdatesScanNative(() => {}));
  assert.match(updates.failures.join(), /winget.*pip/s);
  assert.equal((await collectFailures(() => runAppsScanNative(() => {}))).failures.length, 1);
});

describe('sin poder consultar Windows', () => {
  const failed = () => fakeWindows(() => ({ code: -1, stderr: 'sin respuesta' }));
  const scan = async (run) => {
    failed();
    const { failures } = await collectFailures(() => run(() => {}));
    assert.equal(failures.length, 1, 'el escaneo termina en error');
  };
  const report = (module) => readFileSync(findLatestReport(MODULES[module].dir, MODULES[module].reportPrefix), 'utf-8');

  for (const [module, run, forbidden] of [
    ['oemdebloat', runOemDebloatScanNative, /\[LIMPIO\]/],
    ['contextmenu', runContextMenuScanNative, /\(0 totales\)/],
    ['smartdisk', runSmartDiskScanNative, /INACTIVO|detectadas: 0/],
    ['gaming', runGamingScanNative, /PENDIENTE\]|DirectX \/ Vulkan/],
    ['startup', runStartupScanNative, /Programas de inicio: 0|No hay programas registrados/],
  ]) {
    it(`${module}: falla y dice que no hay datos`, async () => {
      await scan(run);
      assert.match(report(module), /[Ss]in datos/);
      assert.doesNotMatch(report(module), forbidden);
      assert.equal(getConsolidatedStatus()[module].error, true);
    });
  }

  it('Salud no da puntos por un escaneo con error', () => {
    const lastScan = '2026-01-01';
    const zero = { count: 0, error: false };
    const bad = { count: 0, error: true };
    const health = calculateHealthScore({
      updates: { lastScan, winget: bad, pip: zero, npm: zero, choco: zero },
      cleanup: { lastScan, temp: { total_mb: 0, error: true }, browserCache: { total_mb: 0 } },
      startup: { lastScan, startupPrograms: bad },
      privacy: { lastScan, totalSettings: 16, hardenedCount: 16, error: true },
      gaming: { lastScan, pendingCount: 0, error: true },
      ram: { lastScan, usagePercent: 0, error: true },
    });
    assert.deepEqual(health.breakdown.filter((b) => b.measured), []);
    assert.equal(health.score, null);
  });
});
