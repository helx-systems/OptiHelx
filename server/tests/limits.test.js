// Limites y origenes tal como quedan en la app instalada. Los demas tests corren con un
// cupo alto, asi que el servidor va en un proceso propio. Solo se le piden trabajos.
import { mkdtempSync, rmSync } from 'fs';
import { spawn } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import http from 'http';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-limits-'));
let child;
let port;
const agent = new http.Agent({ keepAlive: true });
const ask = (method, path, headers = {}) => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port, method, path, headers, agent }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); })
    .on('error', reject).end();
});

before(async () => {
  const { NODE_TEST_CONTEXT: _ctx, ...env } = process.env;
  const url = JSON.stringify(new URL('../server.js', import.meta.url).href);
  child = spawn(process.execPath, ['--input-type=module', '-e', `const { app } = await import(${url}); const s = app.listen(0, '127.0.0.1', () => console.log('PORT ' + s.address().port));`], {
    env: { ...env, NODE_ENV: 'production', CLI_MODE: 'true', OPTIHELX_DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  port = await new Promise((resolve) => {
    child.stdout.on('data', (d) => { const m = /PORT (\d+)/.exec(d); if (m) resolve(Number(m[1])); });
  });
});
after(async () => {
  agent.destroy();
  child.kill();
  await new Promise((r) => { child.once('exit', r); });
  rmSync(dataDir, { recursive: true, force: true });
});

describe('servidor en produccion', () => {
  it('una pagina ajena no llega a los trabajos ni escribiendo la ruta en mayusculas', async () => {
    for (const path of ['/api/jobs', '/API/jobs', '/Api/Jobs/events']) {
      assert.equal(await ask('GET', path, { origin: 'https://ajeno.example' }), 403, path);
    }
  });

  it('el origen de Vite solo vale en desarrollo', async () => {
    assert.equal(await ask('POST', '/api/jobs/x/cancel', { origin: 'http://localhost:5173' }), 403);
    assert.equal(await ask('POST', '/api/jobs/x/cancel', { origin: 'http://tauri.localhost' }), 404);
  });

  it('otra web no gasta el cupo con GET, y la ventana de Tauri sigue entrando', async () => {
    const cross = { 'sec-fetch-site': 'cross-site' };
    for (const path of ['/api/health', '/API/status']) {
      assert.equal(await ask('GET', path, cross), 403, path);
      assert.equal(await ask('GET', path, { ...cross, referer: 'https://ajeno.example/x' }), 403, path);
    }
    for (let i = 0; i < 1100; i++) assert.equal(await ask('GET', '/api/health', cross), 403);
    // Peticion con CORS, y navegacion (exportar), que manda Referer pero no Origin.
    assert.equal(await ask('GET', '/api/health', { ...cross, origin: 'http://tauri.localhost' }), 200);
    assert.equal(await ask('GET', '/api/health', { ...cross, referer: 'http://tauri.localhost/' }), 200);
    assert.equal(await ask('GET', '/api/health', { 'sec-fetch-site': 'same-origin' }), 200);
  });

  it('agotar las lecturas no impide cancelar ni saber si hay algo en curso', async () => {
    let status;
    for (let i = 0; i < 1100 && status !== 429; i++) status = await ask('GET', '/api/jobs');
    assert.equal(status, 429);
    assert.equal(await ask('POST', '/api/jobs/x/cancel'), 404);
    assert.equal(await ask('GET', '/api/health'), 200);
  });
});
