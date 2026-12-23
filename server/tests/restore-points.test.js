// Crear y listar puntos de restauracion. Sin comandos reales (support/fake-spawn).
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-restore-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
process.env.CLI_MODE = 'true';
const { app } = await import('../server.js');

let base;
let server;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); rmSync(dataDir, { recursive: true, force: true }); });

async function create() {
  const res = await fetch(`${base}/restore/create`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"description":"Antes de limpiar"}' });
  const { job } = await res.json();
  for (;;) {
    const now = (await (await fetch(`${base}/jobs/${job.id}`)).json()).job;
    if (now.finishedAt) return now;
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('puntos de restauracion', () => {
  it('Windows lo crea: termina bien', async () => {
    fakeWindows();
    const job = await create();
    assert.equal(job.status, 'done', job.error);
    assert.equal(calls.length, 1);
  });

  it('Windows no lo crea por tener uno reciente: sale con 0 pero no es un exito', async () => {
    fakeWindows(() => ({ stdout: 'WARNING: one has already been created within the past 1440 minutes.' }));
    const job = await create();
    assert.equal(job.status, 'error');
    assert.match(job.error, /24 horas/);
  });

  it('no poder leer la lista es un error; no tener ninguno, no', async () => {
    fakeWindows(() => ({ code: 1, stderr: 'Acceso denegado' }));
    const denied = await fetch(`${base}/restore/points`);
    assert.equal(denied.status, 502);
    assert.match((await denied.json()).error, /administrador/);
    fakeWindows(() => ({ stderr: 'Acceso denegado' }));
    assert.equal((await fetch(`${base}/restore/points`)).status, 502);
    fakeWindows();
    assert.deepEqual((await (await fetch(`${base}/restore/points`)).json()).points, []);
  });
});
