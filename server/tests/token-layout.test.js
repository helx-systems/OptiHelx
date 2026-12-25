// Windows lee la estructura byte a byte: el LUID va en el 4. Solo compila el tipo; no pide el privilegio ni vacia nada.
import { execFileSync } from 'node:child_process';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import './support/sandbox.js';

const { PURGE_STANDBY_LIST_SCRIPT } = await import('../lib/ram.js');

it('el privilegio para vaciar la memoria en espera se pide como lo espera Windows de 64 bits', { skip: process.platform !== 'win32' }, () => {
  const compile = PURGE_STANDBY_LIST_SCRIPT.slice(0, PURGE_STANDBY_LIST_SCRIPT.indexOf('Write-Output'));
  const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `${compile}
    $t = [D1MemoryPurge+TokPriv1Luid]; "$([IntPtr]::Size) " + (('Count','Luid','Attr' | ForEach-Object { [Runtime.InteropServices.Marshal]::OffsetOf($t, $_) }) -join ',')`], { encoding: 'utf8' });
  assert.equal(out.trim(), '8 0,4,12');
});
