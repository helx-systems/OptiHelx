// Boton de actualizar. GitHub es falso y ningun comando llega a Windows (support/fake-spawn).
import { createHash } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-update-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
process.env.CLI_MODE = 'true';
const installed = join(dataDir, 'Mi app');
process.env.OPTIHELX_APP_EXE = join(installed, 'OptiHelx.exe');
const { app } = await import('../server.js');
const { endedUpdate, installUpdate, isNewer, VERSION, WAIT } = await import('../lib/appupdate.js');
const jobs = await import('../lib/jobs.js');
Object.assign(WAIT, { notice: 20, start: 20 });

const NAME = 'OptiHelx_99.0.0_x64-setup.exe';
const saved = join(dataDir, 'updates', NAME);
const link = join(dataDir, 'updates', 'actualizar.lnk');
const updater = join(dataDir, 'updates', 'OptiHelx-updater.exe');
const plan = join(dataDir, 'updates', 'plan.txt');
let planned; // lo que habia al abrir el actualizador
const content = Buffer.from('instalador de prueba');
const manifest = (over = {}) => ({ version: '99.0.0', sha256: createHash('sha256').update(content).digest('hex'), size: content.length, ...over });

const realFetch = globalThis.fetch;
let github;
let base;
let server;
before(async () => {
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, options);
    if (String(url) === 'https://github.com/helx-systems/OptiHelx/releases/latest/download/update.json') return github.latest();
    assert.equal(String(url), `https://github.com/helx-systems/OptiHelx/releases/download/v99.0.0/${NAME}`);
    return github.file(options);
  };
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { globalThis.fetch = realFetch; server.closeAllConnections(); server.close(); rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => {
  planned = null;
  mkdirSync(join(installed, '_optihelx_previous'), { recursive: true });
  writeFileSync(process.env.OPTIHELX_APP_EXE, 'version actual');
  fakeWindows((cmd, _args, { env }) => {
    if (cmd === 'explorer.exe') {
      planned = existsSync(plan) ? readFileSync(plan, 'utf-8') : null;
      return { code: 1 }; // devuelve 1 aunque abra
    }
    assert.equal(env.UPDATE_EXE, updater);
    writeFileSync(env.UPDATE_LINK, '');
    return { code: 0 };
  });
  rmSync(join(dataDir, 'updates'), { recursive: true, force: true });
  github = { latest: () => Response.json(manifest()), file: () => new Response(content) };
});

const post = () => fetch(`${base}/update`, { method: 'POST' });
async function finished(res) {
  const { job } = await res.json();
  for (;;) {
    const now = (await (await fetch(`${base}/jobs/${job.id}`)).json()).job;
    if (now.finishedAt) return now;
    await new Promise((r) => setTimeout(r, 20));
  }
}
const nothingOpened = () => { assert.deepEqual(calls, []); assert.equal(existsSync(saved), false); };

describe('actualizar la app', () => {
  it('compara versiones por numero, no como texto', () => {
    assert.equal(isNewer('v1.10.0', '1.9.9'), true);
    for (const tag of ['1.9.9', '1.9.8', '0.99.0', 'v2.0.0-beta', '../2.0.0', undefined]) assert.equal(isNewer(tag, '1.9.9'), false, tag);
  });

  it('descarga, comprueba y se lo deja al actualizador, con el aviso ya puesto', async () => {
    const seen = [];
    const off = jobs.subscribeJobs((event, job) => { if (event === 'job' && job.progress?.closing) seen.push(calls.length); });
    const job = await finished(await post());
    off();
    assert.deepEqual(readFileSync(saved), content);
    assert.equal(readFileSync(updater, 'utf-8'), 'version actual');
    assert.match(calls[0], /Arguments = '--apply-update'/);
    assert.deepEqual(calls.slice(1), [`explorer.exe ${link}`]);
    assert.deepEqual(seen, [1], 'avisa antes de abrir el actualizador');
    const [setup, version, current, dir, ...lastResort] = planned.split('\n');
    assert.deepEqual([setup, version, current, dir], [saved, '99.0.0', VERSION, installed]);
    assert.equal(lastResort.at(-1), saved);
    assert.equal(existsSync(join(installed, '_optihelx_previous')), false, 'un respaldo viejo no pasa por el actual');
    // Aqui nadie cierra la app: lo dice, y el plan ya no vale para un actualizador que llegue tarde.
    assert.equal(job.status, 'error');
    assert.match(job.error, /No se cambió nada/);
    assert.equal(existsSync(plan), false);
  });

  it('cancelar con el aviso puesto no llega a abrir el actualizador', async () => {
    WAIT.notice = 5000;
    const closing = new Promise((r) => { const off = jobs.subscribeJobs((event, job) => { if (event === 'job' && job.progress?.closing) { off(); r(job.id); } }); });
    const res = await post();
    await fetch(`${base}/jobs/${await closing}/cancel`, { method: 'POST' });
    assert.equal((await finished(res)).status, 'cancelled');
    WAIT.notice = 20;
    assert.equal(calls.length, 1);
    assert.equal(existsSync(plan), false);
  });

  it('si el actualizador ya empezo, cancelar no dice que se cancelo mientras la app siga abierta', async () => {
    Object.assign(WAIT, { start: 300 });
    fakeWindows((cmd, _args, { env }) => {
      if (cmd !== 'explorer.exe') { writeFileSync(env.UPDATE_LINK, ''); return { code: 0 }; }
      renameSync(plan, join(dataDir, 'updates', 'running.txt'));
      return { code: 1 };
    });
    const res = await post();
    const { job } = await res.clone().json();
    while (calls.length < 2) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 30));
    await fetch(`${base}/jobs/${job.id}/cancel`, { method: 'POST' });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await (await fetch(`${base}/jobs/${job.id}`)).json()).job.status, 'cancelling');
    await finished(res);
    WAIT.start = 20;
  });

  it('si no se puede escribir en la carpeta, no cierra la app y dice que hacer', async () => {
    rmSync(installed, { recursive: true, force: true });
    writeFileSync(installed, 'no es una carpeta');
    const job = await finished(await post());
    rmSync(installed);
    assert.equal(job.status, 'error');
    assert.ok(job.error.includes(installed) && job.error.includes(saved), job.error);
    assert.equal(calls.length, 1);
  });

  it('con una vuelta atras a medias no empieza otra: borraria la copia buena', async () => {
    const files = [join(dataDir, 'updates', 'running.txt'), join(dataDir, 'updates', 'result.txt'), join(installed, '_optihelx_previous', 'OptiHelx.exe')];
    mkdirSync(join(dataDir, 'updates'), { recursive: true });
    for (const file of files) writeFileSync(file, 'C:\\x.exe\n98.0.0');
    writeFileSync(files[1], ''); // con el disco lleno se crea, pero vacio
    assert.match(endedUpdate()[0].error, /98\.0\.0.*quedó a medias/);
    await assert.rejects(installUpdate({ name: NAME }, {}), /98\.0\.0.*quedó a medias.*Reinicia/);
    assert.deepEqual(files.map(existsSync), [true, true, true]);
    assert.deepEqual(calls, []);
  });

  it('solo la ventana de la app cuenta como abierta, no una pestaña del navegador', async () => {
    const health = async () => (await fetch(`${base}/health`)).json();
    const open = async (origin) => { const ctrl = new AbortController(); await fetch(`${base}/jobs/events`, { signal: ctrl.signal, headers: origin ? { origin } : {} }); return ctrl; };
    const tab = await open();
    assert.deepEqual([(await health()).window, (await health()).version], [false, VERSION]);
    const window = await open('http://tauri.localhost');
    assert.equal((await health()).window, true);
    window.abort(); tab.abort();
    while ((await health()).window) await new Promise((r) => setTimeout(r, 10));
  });

  it('al volver a abrir cuenta como termino, una sola vez', () => {
    const write = (name, text) => { mkdirSync(join(dataDir, 'updates'), { recursive: true }); writeFileSync(join(dataDir, 'updates', name), text); };
    assert.deepEqual(endedUpdate(), []);
    const running = join(dataDir, 'reports', 'running-jobs.json');
    mkdirSync(join(dataDir, 'reports'), { recursive: true });
    writeFileSync(running, JSON.stringify([{ key: 'app-update', meta: { version: '99.0.0' }, startedAt: 1 }]));
    jobs.resetJobsForTests();
    jobs.recoverInterruptedJobs(endedUpdate());
    assert.match(jobs.listJobs()[0].error, /antes de empezar a actualizarse/);
    write('running.txt', `x\n99.0.0\n${VERSION}\nC:\\app\ntexto`);
    assert.deepEqual(endedUpdate(), [], 'sigue la version de antes y nadie dijo por que');
    write('running.txt', `x\n${VERSION}\n1.0.0\nC:\\app\ntexto`);
    jobs.resetJobsForTests();
    jobs.recoverInterruptedJobs(endedUpdate());
    assert.deepEqual(jobs.listJobs().map((j) => [j.key, j.status, j.error, j.result.updated]), [['app-update', 'done', null, true]]);

    write('result.txt', 'locked x\n99.0.0');
    assert.match(endedUpdate()[0].error, /quedó a medias.*Reinicia/);
    assert.equal(existsSync(join(dataDir, 'updates', 'result.txt')), true, 'la necesita quien retoma la vuelta atras');
    rmSync(join(dataDir, 'updates', 'running.txt'));

    for (const [text, message] of [['space', /espacio/], ['resume', /recuperación/], ['installer 2', /código 2.*Se recuperó/], ['opens', /99\.0\.0 se instaló, pero no llegó a abrirse/], ['busy', /tarea programada/], ['locked Acceso denegado', /otro programa/]]) {
      write('result.txt', `${text}\n99.0.0`);
      jobs.resetJobsForTests();
      jobs.recoverInterruptedJobs(endedUpdate());
      const [job] = jobs.listJobs();
      assert.deepEqual([job.key, job.status, job.meta.version], ['app-update', 'error', '99.0.0']);
      assert.match(job.error, message);
      assert.equal(existsSync(join(dataDir, 'updates', 'result.txt')), false);
    }
    jobs.resetJobsForTests();
  });

  it('si Windows no deja crear el acceso directo, abre el asistente y lo dice', async () => {
    fakeWindows(() => ({ code: 1 }));
    const job = await finished(await post());
    assert.equal(job.status, 'done', job.error);
    assert.equal(calls.at(-1), `explorer.exe ${saved}`);
  });

  it('abierta como administrador, abre el asistente y avisa que hay que cerrarla', async () => {
    fakeWindows(() => ({ code: 2 }));
    const job = await finished(await post());
    assert.equal(calls.at(-1), `explorer.exe ${saved}`);
    assert.equal(job.result.elevated, true);
  });

  it('una descarga alterada no se guarda ni se abre', async () => {
    github.file = () => new Response(Buffer.from('instalador de pruebA'));
    const job = await finished(await post());
    assert.equal(job.status, 'error');
    assert.match(job.error, /no coincide/);
    nothingOpened();
  });

  it('una descarga mas grande de lo anunciado se corta', async () => {
    github.file = () => new Response(Buffer.concat([content, content]));
    assert.match((await finished(await post())).error, /más grande/);
    nothingOpened();
  });

  it('cancelar durante la descarga la detiene y queda como cancelada', async () => {
    let started;
    const downloading = new Promise((r) => { started = r; });
    github.file = ({ signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); started(); });
    const res = await post();
    const { job } = await res.clone().json();
    await downloading;
    await fetch(`${base}/jobs/${job.id}/cancel`, { method: 'POST' });
    assert.equal((await finished(res)).status, 'cancelled');
    nothingOpened();
  });

  it('con la misma version no hay nada que instalar', async () => {
    const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'));
    github.latest = () => Response.json(manifest({ version }));
    assert.deepEqual(await (await fetch(`${base}/update`)).json(), { current: version, latest: version, installer: null });
    assert.equal((await post()).status, 409);
    nothingOpened();
  });

  it('con datos incompletos o manipulados avisa y no descarga nada', async () => {
    const broken = [{ sha256: undefined }, { sha256: 'x' }, { size: 0 }, { size: '5' }, { version: '../99.0.0' }, { version: undefined }].map((o) => () => Response.json(manifest(o)));
    for (const latest of [...broken, () => new Response('<html>')]) {
      github.latest = latest;
      github.file = () => assert.fail('no debe descargar');
      assert.match((await (await fetch(`${base}/update`)).json()).error, /incompletos/);
      assert.equal((await post()).status, 502);
    }
    nothingOpened();
  });

  it('sin conexion o con GitHub caido lo dice, y no afirma que estas al dia', async () => {
    for (const [latest, message] of [
      [() => Promise.reject(new TypeError('fetch failed')), /conexión/],
      [() => new Response('', { status: 404 }), /404/],
      [() => new Response('', { status: 429 }), /limitó las consultas/],
    ]) {
      github.latest = latest;
      const res = await fetch(`${base}/update`);
      assert.equal(res.status, 502);
      assert.match((await res.json()).error, message);
    }
  });
});
