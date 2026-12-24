// "Descargas antiguas" envia a la Papelera y no toca lo recien llegado. Sin comandos reales.
import { root } from './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { mkdirSync, writeFileSync, existsSync, utimesSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { deleteOldDownloads, runCleanupActionNative } = await import('../lib/cleanup.js');
const { collectFailures, readChanges } = await import('../lib/shared.js');

const downloads = join(root, 'user', 'Downloads');
const file = join(downloads, "informe 'viejo' $(x).txt");
const past = new Date(Date.now() - 90 * 86400000);

/** Deja pasar 60 dias: en Windows la fecha de creacion no se puede atrasar. */
async function later(fn) {
  const now = Date.now;
  Date.now = () => now() + 60 * 86400000;
  try { return await fn(); } finally { Date.now = now; }
}

/** PowerShell falso: responde `verb` por cada ruta recibida en el entorno. */
const shell = (verb, seen = []) => (cmd, _args, opts) => {
  if (cmd !== 'powershell.exe') return {};
  const paths = JSON.parse(opts.env.OPTIHELX_RECYCLE_PATHS);
  seen.push(...paths);
  return { stdout: paths.map((_p, i) => `${verb} ${i}`).join('\r\n') };
};

beforeEach(() => {
  rmSync(downloads, { recursive: true, force: true });
  mkdirSync(downloads, { recursive: true });
  writeFileSync(file, 'x'.repeat(200000));
  utimesSync(file, past, past);
});

describe('descargas antiguas', () => {
  it('lo creado hoy no es antiguo aunque conserve una fecha de modificacion vieja', async () => {
    fakeWindows(shell('OK'));
    const r = await deleteOldDownloads(30);
    assert.deepEqual(r.files, []);
    assert.ok(existsSync(file), 'sigue en Descargas');
  });

  it('van a la Papelera, con la ruta fuera del comando y sin borrar nada desde Node', async () => {
    const seen = [];
    fakeWindows(shell('OK', seen));
    const r = await later(() => deleteOldDownloads(30));
    assert.deepEqual(seen, [file]);
    assert.equal(r.deleted, 1);
    assert.equal(r.freedBytes, 0);
    assert.ok(existsSync(file), 'Node no lo borra: lo mueve PowerShell (aqui, simulado)');
    assert.ok(!calls.join().includes('informe'), 'la ruta no se interpola');
  });

  it('si no se pudo enviar es un fallo y no se borra', async () => {
    fakeWindows(shell('NO'));
    const { result, failures } = await later(() => collectFailures(() => deleteOldDownloads(30).then((r) => r)));
    assert.equal(result.deleted, 0);
    assert.equal(result.failed, 1);
    assert.ok(existsSync(file));
    assert.deepEqual(failures, []);
    const action = await later(() => collectFailures(() => runCleanupActionNative({ CLEAN_CATEGORIES: 'downloads' }, () => {})));
    assert.match(action.failures.join(), /Papelera/);
    assert.ok(existsSync(file));
  });

  it('lo que queda en la Papelera no cuenta como espacio liberado', async () => {
    fakeWindows(shell('OK'));
    const out = [];
    await later(() => runCleanupActionNative({ CLEAN_CATEGORIES: 'downloads' }, (l) => out.push(l)));
    assert.match(out.join('\n'), /enviados a la Papelera/);
    assert.match(out.join('\n'), /Liberados 0 MB en total/);
    assert.equal(readChanges('cleanup').at(-1)?.freedMB ?? 0, 0);
  });
});

describe('historial de limpieza', () => {
  it('anota lo que borro o movio aunque sume 0 MB', async () => {
    const temp = join(root, 'temp');
    writeFileSync(join(temp, 'chico.tmp'), 'x');
    fakeWindows();
    const before = readChanges('cleanup').length;
    await later(() => runCleanupActionNative({ CLEAN_CATEGORIES: 'temp' }, () => {}));
    assert.equal(readChanges('cleanup').length, before + 1);
    assert.equal(readChanges('cleanup').at(-1).deletedFiles, 1);
  });
});
