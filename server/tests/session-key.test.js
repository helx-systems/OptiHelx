// Loopback lo comparten todas las sesiones de Windows: con clave, solo entra quien la tiene.
import './support/sandbox.js';
import './support/fake-spawn.js';
import http from 'node:http';
import { it, before, after } from 'node:test';
import assert from 'node:assert/strict';

const KEY = 'a'.repeat(64);
process.env.OPTIHELX_KEY = KEY;
process.env.CLI_MODE = 'true';
const { app } = await import('../server.js');
let server;
before(async () => { server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); });
after(() => { server.closeAllConnections(); server.close(); });
const ask = (method, path, headers) => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port: server.address().port, method, path, headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject).end();
});

it('sin la clave solo responde lo que lee el actualizador', async () => {
  for (const path of ['/api/health', '/api/close-question']) assert.equal(await ask('GET', path), 200, path);
  const closed = ['/api/jobs', '/API/jobs', '/api/status', '//api/jobs', '/api/health/../jobs', '/', `/${'b'.repeat(64)}/api/jobs`];
  for (const path of closed) assert.equal(await ask('GET', path), 403, path);
  assert.equal(await ask('POST', '/api/jobs/x/cancel', { origin: 'http://tauri.localhost' }), 403);
});

it('con la clave entra, y las demas defensas siguen', async () => {
  assert.equal(await ask('GET', `/${KEY}/api/jobs`), 200);
  assert.equal(await ask('POST', `/${KEY}/api/jobs/x/cancel`, { origin: 'http://tauri.localhost' }), 404);
  assert.equal(await ask('OPTIONS', `/${KEY}/api/jobs`, { origin: 'http://tauri.localhost' }), 204);
  assert.equal(await ask('GET', `/${KEY}/api/jobs`, { origin: 'https://ajeno.example' }), 403);
});

it('los comandos que lanza el servidor no heredan la clave', () => assert.equal(process.env.OPTIHELX_KEY, undefined));
