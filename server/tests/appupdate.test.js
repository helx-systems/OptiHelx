// Boton de actualizar. GitHub es falso y ningun comando llega a Windows (support/fake-spawn).
import { createHash } from 'crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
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
const content = Buffer.from('instalador de prueba');
const sha = (b) => `sha256:${createHash('sha256').update(b).digest('hex')}`;
const release = (over = {}) => ({ tag_name: 'v99.0.0', assets: [{ name: NAME, digest: sha(content), size: content.length, ...over }] });

const realFetch = globalThis.fetch;
let github;
let base;
let server;
before(async () => {
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, options);
    if (String(url) === 'https://api.github.com/repos/helx-systems/OptiHelx/releases/latest') return github.latest();
    assert.equal(String(url), `https://github.com/helx-systems/OptiHelx/releases/download/v99.0.0/${NAME}`);
    return github.file(options);
  };
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { globalThis.fetch = realFetch; server.closeAllConnections(); server.close(); rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => {
  fakeWindows(() => ({ code: 1 })); // como el Explorador, que devuelve 1 aunque abra
  rmSync(join(dataDir, 'updates'), { recursive: true, force: true });
  github = { latest: () => Response.json(release()), file: () => new Response(content) };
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

  it('descarga, comprueba y abre el instalador por el Explorador', async () => {
    const job = await finished(await post());
    assert.equal(job.status, 'done', job.error);
    assert.deepEqual(readFileSync(saved), content);
    assert.deepEqual(calls, [`explorer.exe ${saved}`]);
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

  it('sin version nueva, sin huella o sin el instalador, no hay nada que instalar', async () => {
    const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'));
    for (const body of [{ ...release(), tag_name: `v${version}` }, release({ digest: null }), release({ name: 'otra-cosa.exe' }), { tag_name: 'v99.0.0', assets: [] }]) {
      github.latest = () => Response.json(body);
      const info = await (await fetch(`${base}/update`)).json();
      assert.equal(info.current, version);
      assert.equal(info.installer, null);
      assert.equal((await post()).status, 409);
    }
    nothingOpened();
  });

  it('sin conexion o con GitHub caido lo dice, y no afirma que estas al dia', async () => {
    for (const [latest, message] of [
      [() => Promise.reject(new TypeError('fetch failed')), /conexión/],
      [() => new Response('', { status: 403 }), /403/],
      [() => new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), /límite de consultas/],
      [() => new Response('', { status: 429 }), /límite de consultas/],
    ]) {
      github.latest = latest;
      const res = await fetch(`${base}/update`);
      assert.equal(res.status, 502);
      assert.match((await res.json()).error, message);
    }
  });
});
