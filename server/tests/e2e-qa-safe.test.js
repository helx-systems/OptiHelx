import http from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

const PORT = 3200 + Math.floor(Math.random() * 500);
process.env.PORT = String(PORT);
process.env.NODE_ENV = 'test';
const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-e2e-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
const { finishReport, prepareReport } = await import('../lib/shared.js');

function request(path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${PORT}${path}`, {
      method: options.method || 'GET',
      headers: {
        'Origin': `http://127.0.0.1:${PORT}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ statusCode: res.statusCode, headers: res.headers, body: data, json });
      });
    });
    req.on('error', reject);
    if (options.body) {
      req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

async function finishedJob(id) {
  for (;;) {
    const { json } = await request(`/api/jobs/${id}`);
    if (json.job.finishedAt) return json.job;
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('E2E QA Suite — Verificación Segura (Zero Destructive Changes / dryRun)', () => {
  before(async () => {
    await import('../server.js');
    await new Promise((r) => setTimeout(r, 1000));
  });

  after(async () => {
    const { stopServer } = await import('../server.js');
    stopServer();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('GET /api/health responde status ok', async () => {
    const res = await request('/api/health');
    assert.equal(res.statusCode, 200);
    assert.equal(res.json?.status, 'ok');
  });

  it('GET /api/system/metrics retorna telemetría completa', async () => {
    const res = await request('/api/system/metrics');
    assert.equal(res.statusCode, 200);
    assert.ok(res.json?.cpu);
    assert.ok(res.json?.ram);
  });

  it('GET /api/status retorna estado consolidado de módulos', async () => {
    const res = await request('/api/status');
    assert.equal(res.statusCode, 200);
  });

  it('GET /api/timeline responde con array', async () => {
    const res = await request('/api/timeline');
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json));
  });

  it('GET / sirve el frontend estático de producción', async () => {
    const distExists = existsSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend', 'dist', 'index.html'));
    const res = await request('/');
    if (distExists) {
      assert.equal(res.statusCode, 200);
      assert.ok(res.body.includes('<html') || res.body.includes('<!DOCTYPE html') || res.body.includes('Optimizador'));
    } else {
      assert.equal(res.statusCode, 404);
    }
  });

  it('POST /api/action/:module sin selección rechaza limpiamente con HTTP 400', async () => {
    const res = await request('/api/action/gaming', { method: 'POST', body: {} });
    assert.equal(res.statusCode, 400);
    assert.ok(res.json?.error.includes('seleccionado'));
  });

  // Estos modulos solo aceptan lo que ofrecio el ultimo escaneo.
  const SCANNED = {
    oemdebloat: [{ serviceName: 'TestService' }],
    contextmenu: [{ regPath: 'HKCR\\*\\shellex\\ContextMenuHandlers\\Test' }],
    services: [{ name: 'Spooler' }],
    apps: [{ id: 'FakeApp.FakeApp' }],
    ram: { known: [{ pid: 1234 }], unknown: [], risky: [] },
    updates: [{ id: 'Obsidian.Obsidian' }],
    devspace: { places: [], caches: [], builds: [{ path: 'C:\\no-existe\\target' }] },
  };
  const testModules = [
    { mod: 'gaming', body: { dryRun: true, settings: 'gamemode' } },
    { mod: 'searchindex', body: { dryRun: true, settings: 'disablewebsearch' } },
    { mod: 'integrity', body: { dryRun: true, actions: 'winsxs_cleanup' } },
    { mod: 'oemdebloat', body: { dryRun: true, services: 'TestService', mode: 'demand' } },
    { mod: 'contextmenu', body: { dryRun: true, handlers: 'HKCR\\*\\shellex\\ContextMenuHandlers\\Test' } },
    { mod: 'services', body: { dryRun: true, services: 'Spooler' } },
    { mod: 'apps', body: { dryRun: true, apps: 'FakeApp.FakeApp' } },
    { mod: 'privacy', body: { dryRun: true, privacy: '1' } },
    { mod: 'network', body: { dryRun: true } },
    { mod: 'cleanup', body: { dryRun: true, cleanCategories: ['temp'] } },
    { mod: 'startup', body: { dryRun: true, programs: ['TestProg'] } },
    { mod: 'ram', body: { dryRun: true, processes: '1234', cleanMode: 'soft', minRamMB: 50 } },
    { mod: 'smartdisk', body: { dryRun: true, actions: 'trim_all' } },
    { mod: 'shadercache', body: { dryRun: true, caches: 'directx' } },
    { mod: 'updates', body: { dryRun: true, packages: 'Obsidian.Obsidian' } },
    { mod: 'devspace', body: { dryRun: true, builds: ['C:\\no-existe\\target'] } },
  ];

  for (const { mod, body } of testModules) {
    it(`POST /api/action/${mod} en dryRun termina bien y no registra cambios`, async () => {
      if (SCANNED[mod]) finishReport(prepareReport(mod), ['# escaneo de prueba'], {}, () => {}, SCANNED[mod]);
      const res = await request(`/api/action/${mod}`, { method: 'POST', body });
      assert.equal(res.statusCode, 202);
      const job = await finishedJob(res.json.job.id);
      assert.equal(job.status, 'done', job.error);
      assert.equal(job.mutates, false);
      assert.equal(job.changes, 0);
      // La interfaz lo muestra antes de confirmar. Los demas prueban elementos que no existen.
      if (['integrity', 'apps', 'network', 'smartdisk'].includes(mod)) assert.ok(job.plan.length > 0);
      else assert.ok(Array.isArray(job.plan));
    });
  }

  it('GET /api/health-score retorna diagnóstico y desglose válido', async () => {
    const res = await request('/api/health-score');
    assert.equal(res.statusCode, 200);
    assert.ok(typeof res.json?.score === 'number');
    assert.ok(Array.isArray(res.json?.breakdown));
    assert.ok(Array.isArray(res.json?.quickFixes));
  });

  it('POST /api/quick-optimize en dryRun ejecuta simulaciones sin mutar el sistema', async () => {
    const actions = ['cleanup', 'privacy', 'gaming'];
    const { quickFixes } = (await request('/api/health-score')).json;
    const pending = quickFixes.filter((f) => actions.includes(f.id));
    const res = await request('/api/quick-optimize', { method: 'POST', body: { dryRun: true, actions } });
    if (pending.length === 0) return assert.equal(res.statusCode, 400);
    assert.equal(res.statusCode, 202);
    const job = await finishedJob(res.json.job.id);
    assert.equal(job.changes, 0);
    assert.equal(job.result.results.length, pending.length);
  });
});
