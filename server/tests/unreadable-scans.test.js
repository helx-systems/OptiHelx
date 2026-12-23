// Un escaneo que no pudo leer no puede decir que esta todo bien. Sin comandos reales.
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-scans-'));
process.env.OPTIHELX_DATA_DIR = dataDir;

const { checkWingetUpdates, checkPipUpdates, checkChocoUpdates, runUpdatesScanNative } = await import('../lib/updates.js');
const { runAppsScanNative } = await import('../lib/apps.js');
const { collectFailures } = await import('../lib/shared.js');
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
