// La Papelera es solo la del usuario actual. Sin comandos reales y sobre una unidad falsa.
import { root } from './support/sandbox.js';
import { fakeWindows } from './support/fake-spawn.js';
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { runCleanupActionNative, runCleanupScanNative } = await import('../lib/cleanup.js');
const { collectFailures, loadItems } = await import('../lib/shared.js');

const bin = join(root, 'drive', '$Recycle.Bin');
const mine = join(bin, 'S-1-5-21-1-2-3-1001');
const other = join(bin, 'S-1-5-21-1-2-3-1002');
const whoami = (cmd) => (cmd.endsWith('\\System32\\whoami.exe') ? { stdout: '"pc\\yo","S-1-5-21-1-2-3-1001"\r\n' } : {});

beforeEach(() => {
  rmSync(bin, { recursive: true, force: true });
  for (const dir of [join(mine, '$RCARPETA', 'sub'), other]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(mine, '$RCARPETA', 'sub', 'a.bin'), Buffer.alloc(3 * 1024 * 1024));
  writeFileSync(join(mine, '$ICARPETA'), 'meta');
  writeFileSync(join(mine, 'desktop.ini'), 'ini');
  writeFileSync(join(other, '$RAJENO'), 'no tocar');
});

describe('papelera', () => {
  it('medir: solo la propia, sin desktop.ini y contando carpetas', async () => {
    fakeWindows(whoami);
    await runCleanupScanNative(30, () => {});
    const item = loadItems('cleanup').find((i) => i.key === 'recycle');
    assert.deepEqual([item.count, item.sizeMB], [1, 3]);
  });

  it('vaciar: no toca la de otro usuario', async () => {
    fakeWindows(whoami);
    await runCleanupActionNative({ CLEAN_CATEGORIES: 'recycle' }, () => {});
    assert.ok(existsSync(join(other, '$RAJENO')), 'la del otro usuario sigue');
    assert.ok(!existsSync(join(mine, '$RCARPETA')));
    assert.ok(!existsSync(join(mine, '$ICARPETA')));
    assert.ok(existsSync(join(mine, 'desktop.ini')));
  });

  it('sin saber el usuario falla con motivo y no borra nada', async () => {
    fakeWindows(() => ({ code: 1 }));
    const out = [];
    const { failures } = await collectFailures(() => runCleanupActionNative({ CLEAN_CATEGORIES: 'recycle' }, (l) => out.push(l)));
    assert.match(failures.join(), /Papelera/);
    assert.match(out.join('\n'), /identificar al usuario/);
    assert.ok(existsSync(join(other, '$RAJENO')) && existsSync(join(mine, '$RCARPETA')));
  });
});
