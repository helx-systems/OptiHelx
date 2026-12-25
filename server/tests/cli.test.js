// Lo que pide la CLI a Windows. Sin comandos reales.
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { it, after } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-cli-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
// La CLI sigue corriendo al terminar la prueba: hasta que suelta el turno, su carpeta no se deja borrar.
after(async () => {
  for (let tries = 0; ; tries++) {
    try { return rmSync(dataDir, { recursive: true, force: true }); } catch (err) { if (tries > 250) throw err; }
    await new Promise((r) => setTimeout(r, 20));
  }
});

it('`optihelx ram` no cierra ningun proceso', async () => {
  // El PID 1234 existe y es de los que se pueden cerrar.
  fakeWindows((cmd) => {
    if (cmd === 'tasklist') return { stdout: '"ajeno.exe","1234","Console","1","90,000 K","Running","u","0:00:01","N/A"' };
    if (cmd === 'powershell.exe') return { stdout: 'TRIMMED:1/1' };
    return { code: cmd === 'net' ? 2 : 0 }; // net session: sin administrador
  });
  process.argv = [process.argv[0], 'cli.js', 'ram', '--json'];
  await import('../cli.js');
  const journal = join(dataDir, 'ram-optimizer', 'reports', 'changes.json');
  for (let i = 0; i < 250 && !(existsSync(journal) && readFileSync(journal, 'utf-8').includes('working set')); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some((c) => c.includes('EmptyWorkingSet')), 'libera memoria');
  assert.deepEqual(calls.filter((c) => c.startsWith('taskkill')), []);
});
