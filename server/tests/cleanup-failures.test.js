// Una limpieza que no pudo borrar nada no es un exito. Sin comandos reales; los bloqueos
// se simulan sobre archivos de una carpeta temporal.
import { root } from './support/sandbox.js';
import { fakeWindows } from './support/fake-spawn.js';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, basename } from 'node:path';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const fsp = createRequire(import.meta.url)('fs/promises');
const real = { rm: fsp.rm, unlink: fsp.unlink, readdir: fsp.readdir };
const denied = (code) => Object.assign(new Error(code), { code });
/** Lo que se llame `locked*` no se deja borrar; las carpetas `closed*` no se dejan leer. */
function lock() {
  for (const op of ['rm', 'unlink']) {
    fsp[op] = async (path, ...rest) => { if (basename(path).startsWith('locked')) throw denied('EBUSY'); return real[op](path, ...rest); };
  }
  fsp.readdir = async (path, ...rest) => { if (basename(path).startsWith('closed')) throw denied('EPERM'); return real.readdir(path, ...rest); };
  syncBuiltinESMExports();
}

const { runCleanupActionNative } = await import('../lib/cleanup.js');
const { runShaderCacheActionNative } = await import('../lib/shadercache.js');
const { collectFailures, readChanges } = await import('../lib/shared.js');

const temp = join(root, 'temp');
const shaders = join(root, 'local', 'D3DSCache');
const put = (dir, name) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), 'x'); };
const run = async (fn, env) => {
  const out = [];
  const { failures } = await collectFailures(() => fn(env, (l) => out.push(l)));
  return { failures, log: out.join('\n') };
};
const changes = (module) => readChanges(module).length;

beforeEach(() => {
  fakeWindows();
  for (const dir of [temp, shaders]) rmSync(dir, { recursive: true, force: true });
  mkdirSync(temp);
  lock();
});
afterEach(() => { Object.assign(fsp, real); syncBuiltinESMExports(); });

describe('limpieza', () => {
  const clean = () => run(runCleanupActionNative, { CLEAN_CATEGORIES: 'temp' });

  it('todo en uso: fallo y sin historial', async () => {
    put(temp, 'locked.tmp');
    const before = changes('cleanup');
    assert.equal((await clean()).failures.length, 1);
    assert.equal(changes('cleanup'), before);
  });

  it('carpeta sin permiso: fallo', async () => {
    process.env.TEMP = join(root, 'closed-temp');
    mkdirSync(process.env.TEMP, { recursive: true });
    try { assert.equal((await clean()).failures.length, 1); } finally { process.env.TEMP = temp; }
  });

  it('parcial: termina bien y dice cuantos quedaron', async () => {
    put(temp, 'locked.tmp');
    put(temp, 'libre.tmp');
    const { failures, log } = await clean();
    assert.deepEqual(failures, []);
    assert.match(log, /1 elemento\(s\) quedaron sin borrar/);
  });
});

describe('shaders', () => {
  const purge = () => run(runShaderCacheActionNative, { CACHES: 'directx' });

  it('todo en uso: fallo y sin historial', async () => {
    put(shaders, 'locked.bin');
    const before = changes('shadercache');
    assert.equal((await purge()).failures.length, 1);
    assert.equal(changes('shadercache'), before);
  });

  it('parcial: termina bien y dice cuantos quedaron', async () => {
    put(shaders, 'locked.bin');
    put(shaders, 'libre.bin');
    const { failures, log } = await purge();
    assert.deepEqual(failures, []);
    assert.match(log, /1 elemento\(s\) quedaron sin borrar/);
  });
});
