// Modulo Desarrollo: solo se ofrece y se borra lo que el proyecto sabe rehacer. Carpetas falsas.
import { root } from './support/sandbox.js';
import { fakeWindows } from './support/fake-spawn.js';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process'; // el simulado es solo spawn
import { once } from 'node:events';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { startJob } = await import('../lib/jobs.js');
const { loadItems, readChanges } = await import('../lib/shared.js');
const { runDevSpaceActionNative, runDevSpaceScanNative } = await import('../lib/devspace.js');
const { assertOffered } = await import('../lib/selection.js');
const { getConsolidatedStatus } = await import('../lib/status.js');

const user = join(root, 'user');
const put = (...path) => { const f = join(user, ...path); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, 'x'.repeat(2048)); return f; };
const rust = (name) => { put(name, 'Cargo.toml'); put(name, 'target', 'CACHEDIR.TAG'); put(name, 'target', 'debug', 'app.exe'); return join(user, name, 'target'); };
const node = (name, lock = 'package-lock.json') => { put(name, 'package.json'); if (lock) put(name, lock); put(name, 'node_modules', 'a', 'index.js'); return join(user, name, 'node_modules'); };
const job = (run, dryRun = false) => startJob({ key: 'x', dryRun, run }).done;
const scan = (places) => job(({ onOutput, onProgress }) => runDevSpaceScanNative(places, onOutput, onProgress));
const act = (env) => job(({ onOutput }) => runDevSpaceActionNative(env, onOutput), env.DRY_RUN === 'true');
const found = () => loadItems('devspace').builds.map((b) => b.path).sort();

/** Lo que contesta robocopy al medir una carpeta; el de verdad se prueba en foldersize.test.js. */
const sizeOf = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? sizeOf(join(dir, e.name)) : e.isFile() ? statSync(join(dir, e.name)).size : 0), 0);
const robocopy = (cmd, [dir]) => {
  assert.equal(cmd, 'robocopy');
  return { code: 1, stdout: ['Direct.:', ' Archivos:', '    Bytes:'].map((t, i) => `${t}  ${i === 2 ? sizeOf(dir) : 7}  7  0  0  0  0`).join('\r\n') };
};

beforeEach(() => {
  fakeWindows(robocopy);
  for (const dir of [user, join(root, 'local', 'uv'), join(root, 'data', 'devspace')]) rmSync(dir, { recursive: true, force: true });
  mkdirSync(user);
});

describe('que se ofrece', () => {
  it('compilados de Cargo y dependencias con su archivo de bloqueo, y nada mas', async () => {
    const good = [rust('app'), node('web'), node(join('mono', 'sitio'), 'pnpm-lock.yaml')];
    put('mis-datos', 'target', 'tesis.docx'); // una carpeta que solo se llama igual
    put('java', 'Cargo.toml'); put('java', 'target', 'x.jar'); // sin la marca de Cargo
    node('sin-bloqueo', null);
    rust(join('.oculta', 'x')); rust(join('AppData', 'x')); rust(join('web', 'node_modules', 'dentro'));
    node(join('ia', 'venv', 'Lib', 'site-packages', 'gradio')); // viene dentro del paquete de Python: ningun proyecto la rehace
    assert.equal((await scan(['home'])).status, 'done');
    assert.deepEqual(found(), good.sort());
    assert.deepEqual(loadItems('devspace').builds.map((b) => b.tool).sort(), ['Node', 'Node', 'Rust']);
  });

  it('avisa si el compilado lleva instaladores', async () => {
    rust('app'); put('app', 'target', 'release', 'bundle', 'nsis', 'setup.exe'); rust('otra');
    await scan(['home']);
    assert.deepEqual(Object.fromEntries(loadItems('devspace').builds.map((b) => [b.project, b.hasInstallers])), { 'user\\app': true, 'user\\otra': false });
  });

  it('cada herramienta por separado, y solo si ocupa', async () => {
    mkdirSync(join(root, 'local', 'uv', 'cache'), { recursive: true });
    writeFileSync(join(root, 'local', 'uv', 'cache', 'w.whl'), Buffer.alloc(1048576));
    await scan([]);
    assert.deepEqual(loadItems('devspace').caches.map((c) => [c.id, c.bytes]), [['uv', 1048576]]);
    assert.equal(getConsolidatedStatus().devspace.cacheMB, 1);
  });

  it('una carpeta que no se deja medir no pasa por vacia', async () => {
    rust('app');
    fakeWindows(() => ({ code: 16 }));
    const { status, error } = await scan(['home']);
    assert.equal(status, 'error');
    assert.match(error, /Medir .*target/);
  });

  it('sin indicar donde, repite la ultima eleccion; si un disco no se lee, lo dice', async () => {
    rust('app');
    await scan([]);
    await scan(undefined);
    assert.deepEqual(found(), []);
    const { status, error } = await scan(['home', 'B:']);
    assert.equal(status, 'error');
    assert.match(error, /B:/);
    assert.equal(found().length, 1, 'lo que si se leyo queda');
  });
});

describe('borrar', () => {
  it('primero lo muestra; al aplicar borra solo lo elegido y lo anota', async () => {
    const app = rust('app');
    const web = node('web');
    await scan(['home']);
    const { plan } = await act({ DRY_RUN: 'true', BUILDS: [app] });
    assert.equal(plan.length, 1);
    assert.match(plan[0].action, /^user\\app \(.*target\): borrar 4\.0 KB/);
    assert.equal(plan[0].reversible, false);
    assert.ok(existsSync(app));

    const before = readChanges('devspace').length;
    assert.equal((await act({ BUILDS: [app] })).status, 'done');
    assert.equal(existsSync(app), false);
    assert.ok(existsSync(join(user, 'app', 'Cargo.toml')) && existsSync(web));
    assert.equal(readChanges('devspace').length, before + 1);
    rust('nuevo');
    await scan('known');
    assert.deepEqual(found(), [web], 'mide lo conocido, sin volver a buscar');
  });

  it('lo que pesa cero tambien sale en el plan', async () => {
    const web = node('web');
    writeFileSync(join(web, 'a', 'index.js'), '');
    await scan(['home']);
    assert.equal((await act({ DRY_RUN: 'true', BUILDS: [web] })).plan.length, 1);
  });

  it('si queda algo en uso, la carpeta conserva su marca y se puede reintentar', async () => {
    const app = rust('app');
    await scan(['home']);
    // Un proceso que trabaja dentro de la carpeta impide borrarla, como un programa recien compilado y abierto.
    const busy = execFile(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { cwd: join(app, 'debug') });
    await once(busy.stdout, 'data');
    try {
      await act({ BUILDS: [app] });
      await scan('known');
      assert.deepEqual(found(), [app]);
    } finally {
      busy.kill();
      await once(busy, 'exit');
    }
    assert.equal((await act({ BUILDS: [app] })).status, 'done');
    assert.equal(existsSync(app), false);
  });

  it('si dejo de ser regenerable despues del escaneo, no se toca', async () => {
    const app = rust('app');
    await scan(['home']);
    rmSync(join(user, 'app', 'Cargo.toml'));
    assert.deepEqual((await act({ DRY_RUN: 'true', BUILDS: [app] })).plan, []);
    assert.equal((await act({ BUILDS: [app] })).status, 'error');
    assert.ok(existsSync(app));
  });

  it('no sigue enlaces: ni al buscar, ni al borrar lo de dentro, ni si la carpeta es uno', async () => {
    const outside = join(root, 'fuera');
    rmSync(outside, { recursive: true, force: true });
    mkdirSync(outside);
    writeFileSync(join(outside, 'mio.txt'), 'x');
    const web = node('web');
    symlinkSync(outside, join(web, 'enlazado'), 'junction');
    mkdirSync(join(web, 'sub')); symlinkSync(outside, join(web, 'sub', 'enlazado'), 'junction');
    writeFileSync(join(outside, 'CACHEDIR.TAG'), 'x');
    put('trampa', 'Cargo.toml'); symlinkSync(outside, join(user, 'trampa', 'target'), 'junction');
    await scan(['home']);
    assert.deepEqual(found(), [web]);
    await act({ BUILDS: [web] });
    await act({ BUILDS: [join(user, 'trampa', 'target')] });
    assert.equal(existsSync(web), false);
    assert.ok(existsSync(join(outside, 'mio.txt')));
  });

  it('el servidor rechaza una carpeta que el escaneo no ofrecio', async () => {
    const app = rust('app');
    await scan(['home']);
    assert.doesNotThrow(() => assertOffered('devspace', { BUILDS: [app] }));
    assert.throws(() => assertOffered('devspace', { BUILDS: [join(user, 'Documents')] }), { statusCode: 400 });
  });
});
