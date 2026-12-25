// Liberar RAM dice lo que de verdad hizo. Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { runRamActionNative, runRamScanNative } = await import('../lib/ram.js');
const { collectFailures, readChanges, loadItems } = await import('../lib/shared.js');

/** Sin administrador; PowerShell informa en cuantos procesos funciono. */
const windows = (trimmed) => (cmd, args) => {
  if (cmd === 'net') return { code: 2 };
  if (cmd === 'powershell.exe' && args.at(-1).includes('EmptyWorkingSet')) return { stdout: `TRIMMED:${trimmed}\r\n` };
  return {};
};
const free = async (trimmed) => {
  fakeWindows(windows(trimmed));
  const out = [];
  const { failures } = await collectFailures(() => runRamActionNative({ GLOBAL_OPTIMIZE: 'true' }, (l) => out.push(l)));
  return { failures, log: out.join('\n'), script: calls.find((c) => c.startsWith('powershell.exe')) };
};

describe('working sets', () => {
  it('llama a psapi y dice en cuantos procesos funciono', async () => {
    const { failures, log, script } = await free('3/5');
    assert.match(script, /DllImport\("psapi\.dll"/);
    assert.deepEqual(failures, []);
    assert.match(log, /3 de 5 procesos/);
  });

  it('en ninguno es un fallo y no se anota', async () => {
    const before = readChanges('ram').length;
    const { failures, log } = await free('0/5');
    assert.equal(failures.length, 1);
    assert.doesNotMatch(log, /Working sets liberados/);
    assert.equal(readChanges('ram').length, before);
  });
});

describe('memoria con separador de miles', () => {
  const row = (name, pid, mem) => `"${name}","${pid}","Console","1","${mem}","Running","pc\\yo","0:00:01","N/A"`;

  for (const [where, mem] of [['punto', '204.800 KB'], ['coma', '204,800 K'], ['espacio duro', '204\u00A0800 Ko']]) {
    it(`con ${where}`, async () => {
      fakeWindows((cmd) => (cmd === 'tasklist' ? { stdout: row('nvcontainer.exe', 4321, mem) } : {}));
      await runRamScanNative('soft', 50, () => {});
      assert.deepEqual(loadItems('ram').known.map((p) => p.memMB), [200]);
    });
  }
});
