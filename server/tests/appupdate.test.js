// Boton de actualizar. GitHub es falso y ningun comando llega a Windows (support/fake-spawn).
import { createHash } from 'crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-update-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
process.env.CLI_MODE = 'true';
const { app } = await import('../server.js');
const { isNewer } = await import('../lib/appupdate.js');

const NAME = 'OptiHelx_99.0.0_x64-setup.exe';
const saved = join(dataDir, 'updates', NAME);
const link = join(dataDir, 'updates', 'actualizar.lnk');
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
  fakeWindows((cmd, _args, { env }) => {
    if (cmd === 'explorer.exe') return { code: 1 }; // devuelve 1 aunque abra
    assert.equal(env.UPDATE_SETUP, saved);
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

  it('descarga, comprueba e instala sin asistente, volviendo a abrir la app', async () => {
    const job = await finished(await post());
    assert.equal(job.status, 'done', job.error);
    assert.deepEqual(readFileSync(saved), content);
    assert.match(calls[0], /Arguments = '\/P \/R \/UPDATE'/);
    assert.deepEqual(calls.slice(1), [`explorer.exe ${link}`]);
    assert.equal(job.result.automatic, true);
  });

  it('si Windows no deja crear el acceso directo, abre el asistente y lo dice', async () => {
    fakeWindows(() => ({ code: 1 }));
    const job = await finished(await post());
    assert.equal(job.status, 'done', job.error);
    assert.equal(calls.at(-1), `explorer.exe ${saved}`);
    assert.equal(job.result.automatic, false);
  });

  it('abierta como administrador, abre el asistente y avisa que hay que cerrarla', async () => {
    fakeWindows(() => ({ code: 2 }));
    const job = await finished(await post());
    assert.equal(calls.at(-1), `explorer.exe ${saved}`);
    assert.deepEqual([job.result.automatic, job.result.elevated], [false, true]);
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
