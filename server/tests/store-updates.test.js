// Cada paquete se actualiza con el origen del que salio en el escaneo. Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';

const { runUpdatesScanNative, runUpdatesActionNative } = await import('../lib/updates.js');

const table = [
  'Nombre            Id.               Versión  Disponible Origen',
  '-'.repeat(60),
  'Una de la tienda  9NBLGGH4NNS1      1.0      1.1        msstore',
  'Obsidian          Obsidian.Obsidian 1.5.0    1.6.0      winget',
  '',
].join('\r\n');

it('un paquete de Microsoft Store no se pide a winget-pkgs', async () => {
  fakeWindows((cmd, args) => (cmd === 'where' ? (args[0] === 'winget' ? { stdout: 'C:\\x' } : { code: 1 }) : cmd === 'winget' ? { stdout: table } : {}));
  await runUpdatesScanNative(() => {});
  calls.length = 0;
  await runUpdatesActionNative({ PACKAGES: '9NBLGGH4NNS1,Obsidian.Obsidian', _MOCK_ACTIVE_PROCESSES: [] }, () => {});
  const sources = calls.filter((c) => c.startsWith('winget upgrade')).map((c) => c.match(/--id (\S+) .*--source (\S+)/).slice(1));
  assert.deepEqual(sources, [['9NBLGGH4NNS1', 'msstore'], ['Obsidian.Obsidian', 'winget']]);
});
