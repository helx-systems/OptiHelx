// Registro de trabajos y sus rutas. Los handlers son falsos o lanzan un `node`
// inerte: nada de esto toca Windows.
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import http from 'http';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-jobs-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
process.env.CLI_MODE = 'true';

const { app, SCAN_HANDLERS, ACTION_HANDLERS } = await import('../server.js');
const jobs = await import('../lib/jobs.js');
const shared = await import('../lib/shared.js');
const { STEP_HANDLERS } = await import('../lib/profiles.js');
const { deleteDirectoryContents } = await import('../lib/shadercache.js');
const { deleteOldDownloads } = await import('../lib/cleanup.js');
const { runSmartDiskActionNative } = await import('../lib/smartdisk.js');
const { startJob, cancelJob, normalizeProgress } = jobs;
const { makeGuard, finishReport, prepareReport, loadItems, spawnCapture, isCancelled, readChanges } = shared;

const waitFor = async (fn, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error('timeout esperando condicion');
};
/** Tarea que queda esperando hasta que el test la suelte o la cancelen. */
const held = () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  return { release, run: () => gate };
};
const untilAborted = async ({ signal }) => {
  await new Promise((r) => { signal.addEventListener('abort', r, { once: true }); });
  isCancelled();
};

let base;
let server;
const call = async (path, { method = 'POST', body = {}, headers = {} } = {}) => {
  const res = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', ...headers }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const finished = async (id) => {
  await waitFor(() => jobs.getJob(id)?.finishedAt);
  return jobs.getJob(id);
};
/** GET crudo: fetch no deja falsificar Host ni Sec-Fetch-Site. */
const rawGet = (path, headers) => new Promise((resolve, reject) => {
  http.get(base + path, { headers }, (res) => { res.destroy(); resolve(res.statusCode); }).on('error', reject);
});

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(() => jobs.resetJobsForTests());

describe('exclusion entre trabajos', () => {
  const conflict = (spec) => assert.throws(() => startJob({ run: async () => {}, ...spec }), { statusCode: 409 });

  it('rechaza la misma clave y devuelve el trabajo que lo impide', async () => {
    const h = held();
    const { job, done } = startJob({ key: 'scan:ram', run: h.run });
    assert.throws(() => startJob({ key: 'scan:ram', run: h.run }), (err) => err.statusCode === 409 && err.job.id === job.id);
    h.release();
    await done;
    await startJob({ key: 'scan:ram', run: async () => {} }).done;
  });

  it('un perfil, Optimizar Todo y una accion no se pisan', async () => {
    const h = held();
    const { done } = startJob({ key: 'profile', modules: ['ram', 'gaming'], exclusive: true, run: h.run });
    conflict({ key: 'action:ram', modules: ['ram'], exclusive: true });
    conflict({ key: 'action:apps', modules: ['apps'], exclusive: true });
    conflict({ key: 'scan:gaming', modules: ['gaming'] });
    // Leer otro modulo si se puede.
    await startJob({ key: 'scan:apps', modules: ['apps'], run: async () => {} }).done;
    h.release();
    await done;
  });

  it('conserva el bloqueo hasta que la tarea cancelada termina de verdad', async () => {
    const h = held();
    const { job, done } = startJob({ key: 'action:ram', modules: ['ram'], exclusive: true, run: h.run });
    cancelJob(job.id);
    assert.equal(job.status, 'cancelling');
    conflict({ key: 'action:apps', modules: ['apps'], exclusive: true });
    h.release();
    await done;
    await startJob({ key: 'action:apps', modules: ['apps'], exclusive: true, run: async () => {} }).done;
  });
});

describe('resultado honesto', () => {
  it('cancelar deja de aplicar cambios y dice cuantos hizo', async () => {
    let applied = 0;
    let job;
    const run = async ({ onOutput }) => {
      const guard = makeGuard('services', { dryRun: false, writeLog: onOutput });
      for (let i = 0; i < 5; i++) {
        await guard(`cambio ${i}`, async () => { applied++; if (applied === 2) cancelJob(job.id); return { code: 0 }; }, { target: `t${i}`, previousValue: 'auto' });
      }
    };
    const started = startJob({ key: 'action:services', exclusive: true, run: (io) => Promise.resolve().then(() => run(io)) });
    job = started.job;
    await started.done;
    assert.equal(applied, 2);
    assert.equal(job.status, 'cancelled');
    assert.equal(job.changes, 2);
    assert.equal(job.error, null);
    assert.equal(readChanges('services').length, 2, 'lo aplicado queda en el diario');
  });

  it('cancelar tarde, con todo hecho, no lo llama cancelado', async () => {
    const h = held();
    const { job, done } = startJob({ key: 'x', run: h.run });
    cancelJob(job.id);
    h.release();
    await done;
    assert.equal(job.status, 'done');
  });

  it('el tiempo limite termina en error, no en cancelado', async () => {
    const { job, done } = startJob({ key: 'x', timeoutMs: 20, run: untilAborted });
    await done;
    assert.equal(job.status, 'error');
    assert.match(job.error, /Tiempo de espera/);
  });

  it('si el usuario ya cancelo, que ademas venza el tiempo no lo convierte en error', async () => {
    let stop;
    const { job, done } = startJob({ key: 'x', timeoutMs: 40, run: async () => { await new Promise((r) => { stop = r; }); isCancelled(); } });
    cancelJob(job.id);
    await new Promise((r) => setTimeout(r, 80));
    stop();
    await done;
    assert.equal(job.status, 'cancelled');
  });

  it('cancelar algo que no se dejo detener lo dice, aunque la tarea lance', async () => {
    const { job, done } = startJob({ key: 'x', exclusive: true, run: async ({ signal }) => {
      await new Promise((r) => { signal.addEventListener('abort', r); });
      isCancelled();
      shared.jobContext.getStore().failures.push('winget no se dejó detener'); // lo que hace spawnCapture
      throw new Error('Cancelado');
    } });
    cancelJob(job.id);
    await done;
    assert.equal(job.status, 'cancelled');
    assert.match(job.error, /no se dejó detener/);
  });

  it('un escaneo cancelado no pisa el ultimo reporte bueno', async () => {
    const report = (items) => finishReport(prepareReport('apps'), ['x'], {}, () => {}, items);
    await startJob({ key: 'scan:apps', run: async () => report([{ id: 'buena' }]) }).done;
    const { job, done } = startJob({ key: 'scan:apps', run: async (io) => { await untilAborted(io); report([]); } });
    cancelJob(job.id);
    await done;
    assert.equal(job.status, 'cancelled');
    assert.deepEqual(loadItems('apps'), [{ id: 'buena' }]);
  });

  it('una limpieza cancelada deja de borrar', async () => {
    const dir = join(dataDir, 'cache');
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `${i}.bin`), 'x');
    const { job, done } = startJob({ key: 'x', run: async (io) => { await untilAborted(io); await deleteDirectoryContents(dir, false, () => {}); } });
    cancelJob(job.id);
    await done;
    assert.ok(existsSync(join(dir, '0.bin')) && existsSync(join(dir, '4.bin')));
  });

  it('una limpieza de Descargas cancelada tampoco sigue', async () => {
    const profile = process.env.USERPROFILE;
    process.env.USERPROFILE = dataDir;
    const file = join(dataDir, 'Downloads', 'viejo.zip');
    mkdirSync(join(dataDir, 'Downloads'), { recursive: true });
    writeFileSync(file, 'x');
    try {
      const { job, done } = startJob({ key: 'x', run: async (io) => { await untilAborted(io); await deleteOldDownloads(-1); } });
      cancelJob(job.id);
      await done;
      assert.ok(existsSync(file));
      await deleteOldDownloads(-1);
      assert.ok(!existsSync(file), 'sin cancelar si lo borra');
    } finally {
      process.env.USERPROFILE = profile;
    }
  });

  it('una tarea de disco desconocida falla en vez de terminar sin hacer nada', async () => {
    await assert.rejects(runSmartDiskActionNative({ ACTIONS: '0' }, () => {}), /Tareas desconocidas: 0/);
  });

  it('un perfil cancelado no empieza el modulo siguiente', async () => {
    const real = { ...STEP_HANDLERS };
    const ran = [];
    STEP_HANDLERS.gaming = async () => { ran.push('gaming'); await untilAborted({ signal: shared.jobContext.getStore().signal }); };
    STEP_HANDLERS.privacy = async () => { ran.push('privacy'); };
    STEP_HANDLERS.ram = async () => { ran.push('ram'); };
    const { body } = await call('/api/profiles/gaming/apply', { body: { dryRun: true } });
    await waitFor(() => ran.length);
    await call(`/api/jobs/${body.job.id}/cancel`);
    assert.equal((await finished(body.job.id)).status, 'cancelled');
    assert.deepEqual(ran, ['gaming']);
    Object.assign(STEP_HANDLERS, real);
  });

  it('cancelar mata al proceso hijo', async () => {
    const pidFile = join(dataDir, 'child.pid');
    const sleeper = `require('fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setTimeout(()=>{},60000)`;
    const { job, done } = startJob({ key: 'x', run: ({ onOutput }) => makeGuard('services', { dryRun: false, writeLog: onOutput })('dormir', () => spawnCapture(process.execPath, ['-e', sleeper], 120000), { target: 'x' }) });
    await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf-8'));
    const pid = Number(readFileSync(pidFile, 'utf-8'));
    process.kill(pid, 0);
    cancelJob(job.id);
    await done;
    assert.throws(() => process.kill(pid, 0), 'el hijo tiene que estar muerto cuando el trabajo termina');
    assert.equal(job.status, 'cancelled');
    assert.equal(job.error, null, 'morir por la cancelacion no es un fallo del sistema');
  });

  it('acota la bitacora y cuenta lo descartado', async () => {
    const { job, done } = startJob({ key: 'x', run: async ({ onOutput }) => { for (let i = 0; i < 350; i++) onOutput(`${i} ${'a'.repeat(500)}`); } });
    await done;
    assert.equal(job.log.length, 300);
    assert.equal(job.dropped, 50);
    assert.ok(job.log.at(-1).text.startsWith('349') && job.log[0].text.length === 300);
  });

  it('unifica las tres formas de avance', () => {
    assert.deepEqual(normalizeProgress(40), { percentage: 40 });
    assert.deepEqual(normalizeProgress({ percent: 15, message: 'm' }), { percentage: 15, message: 'm' });
    assert.deepEqual(normalizeProgress({ current: 1, total: 1, percentage: 100 }), { percentage: 0, current: 1, total: 1 });
    assert.deepEqual(normalizeProgress({}), { percentage: null });
  });
});

describe('cierre de la app con un cambio a medias', () => {
  it('el arranque siguiente lo informa como interrumpido', async () => {
    const h = held();
    const { done } = startJob({ key: 'action:apps', exclusive: true, run: h.run });
    jobs.resetJobsForTests(); // como si el proceso hubiera muerto
    jobs.recoverInterruptedJobs();
    const [job] = jobs.listJobs();
    assert.equal(job.key, 'action:apps');
    assert.equal(job.status, 'error');
    assert.match(job.error, /se cerró/);
    h.release();
    await done;
    jobs.resetJobsForTests();
    jobs.recoverInterruptedJobs();
    assert.deepEqual(jobs.listJobs(), [], 'se informa una sola vez');
  });
});

describe('rutas', () => {
  /** Lee el stream hasta que `until` se cumpla con los eventos recibidos. */
  async function listen(until) {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/jobs/events`, { signal: ctrl.signal });
    const events = [];
    let buffer = '';
    const decoder = new TextDecoder();
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop();
      for (const p of parts) {
        const [, event, data] = p.match(/^event: (\w+)\ndata: (.*)$/s) ?? [];
        if (!event) continue; // `retry:`
        events.push({ event, data: JSON.parse(data) });
      }
      if (until(events)) break;
    }
    ctrl.abort();
    return events;
  }

  it('el trabajo sobrevive a quien lo pidio y quien llega tarde ve todo', async () => {
    const h = held();
    SCAN_HANDLERS.ram = async (_mode, _min, onOutput) => { onOutput('primera linea'); await h.run(); onOutput('ultima linea'); };
    const { status, body } = await call('/api/scan/ram');
    assert.equal(status, 202);
    // Ninguna conexion abierta: el trabajo sigue.
    const events = listen((e) => e.some((x) => x.data.status === 'done'));
    await waitFor(async () => (await call('/api/jobs', { method: 'GET' })).body.jobs[0].status === 'running');
    setTimeout(h.release, 50);
    const seen = await events;
    assert.equal(seen[0].event, 'snapshot');
    assert.equal(seen[0].data.jobs[0].id, body.job.id);
    assert.equal(seen[0].data.jobs[0].log[0].text, 'primera linea');
    assert.ok(seen.some((e) => e.event === 'log' && e.data.line.text === 'ultima linea'));
  });

  it('409 trae el trabajo que lo impide; 404 al cancelar uno inexistente', async () => {
    const h = held();
    ACTION_HANDLERS.power = h.run;
    const guid = '381b4222-f694-41f0-9685-ff5bb260df2e';
    finishReport(prepareReport('power'), ['# x'], {}, () => {}, [{ guid }]);
    const first = await call('/api/action/power', { body: { planGuid: guid, dryRun: true } });
    const dup = await call('/api/action/power', { body: { planGuid: guid, dryRun: true } });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.job.id, first.body.job.id);
    assert.equal((await call('/api/jobs/no-existe/cancel')).status, 404);
    h.release();
    await finished(first.body.job.id);
  });

  it('cancelar mientras se actualiza el reporte no llama cancelado a lo que ya se aplico', async () => {
    ACTION_HANDLERS.gaming = async () => {};
    let rescanning = false;
    SCAN_HANDLERS.gaming = () => { rescanning = true; return untilAborted({ signal: shared.jobContext.getStore().signal }); };
    const { body } = await call('/api/action/gaming', { body: { settings: ['gamemode'] } });
    await waitFor(() => rescanning);
    await call(`/api/jobs/${body.job.id}/cancel`);
    assert.equal((await finished(body.job.id)).status, 'done');
  });

  it('escanear todo sigue tras un fallo, omite lo ocupado y se cancela entero', async () => {
    const ran = [];
    SCAN_HANDLERS.apps = async () => { ran.push('apps'); throw new Error('boom'); };
    SCAN_HANDLERS.gaming = async () => { ran.push('gaming'); };
    const h = held();
    const busy = startJob({ key: 'action:privacy', modules: ['privacy'], run: h.run });
    const { body } = await call('/api/scan-all', { body: { modules: ['apps', 'privacy', 'gaming'] } });
    const job = await finished(body.job.id);
    h.release();
    await busy.done;
    assert.deepEqual(ran, ['apps', 'gaming']);
    assert.equal(job.status, 'error');
    assert.deepEqual(Object.keys(job.result.errors), ['apps', 'privacy']);

    SCAN_HANDLERS.apps = () => untilAborted({ signal: shared.jobContext.getStore().signal });
    const second = await call('/api/scan-all', { body: { modules: ['apps', 'gaming'] } });
    await waitFor(() => jobs.listJobs().some((j) => j.key === 'scan:apps' && j.status === 'running'));
    await call(`/api/jobs/${second.body.job.id}/cancel`);
    assert.equal((await finished(second.body.job.id)).status, 'cancelled');
    assert.deepEqual(ran, ['apps', 'gaming'], 'gaming no vuelve a correr');
  });

  it('health avisa solo mientras algo cambia Windows', async () => {
    // El texto exacto que busca server_busy en src-tauri/src/lib.rs.
    const busy = async () => (await (await fetch(`${base}/api/health`)).text()).includes('"busy":false') === false;
    const scan = held();
    const change = held();
    const a = startJob({ key: 'scan:apps', modules: ['apps'], run: scan.run });
    assert.equal(await busy(), false);
    const b = startJob({ key: 'action:privacy', modules: ['privacy'], exclusive: true, run: change.run });
    assert.equal(await busy(), true);
    cancelJob(b.job.id);
    assert.equal(await busy(), true, 'cancelando todavia puede estar a mitad de un cambio');
    change.release();
    await b.done;
    assert.equal(await busy(), false);
    scan.release();
    await a.done;
  });

  it('valida la entrada antes de crear el trabajo', async () => {
    assert.equal((await call('/api/scan-all', { body: { modules: ['../x'] } })).status, 404);
    assert.equal((await call('/api/scan-all', { body: { modules: [] } })).status, 400);
    assert.equal((await call('/api/restore/create', { body: { description: 'a"; rm' } })).status, 400);
    assert.equal((await call('/api/profiles/nada/apply')).status, 404);
    assert.equal((await call('/api/profiles/work/apply', { body: { dryRun: 'false' } })).status, 400);
    assert.equal((await call('/api/changes/apps/999/undo')).status, 404);
    assert.equal((await call('/api/scheduler/profiles', { body: { profileId: 'gaming', time: '99:99', frequency: 'daily' } })).status, 400);
    assert.deepEqual(jobs.listJobs(), []);
  });

  it('rechaza origenes y hosts ajenos tambien en los GET de trabajos', async () => {
    for (const path of ['/api/jobs', '/api/jobs/events']) {
      assert.equal(await rawGet(path, { origin: 'https://ajeno.example' }), 403);
      assert.equal(await rawGet(path, { 'sec-fetch-site': 'cross-site' }), 403);
      const { port } = server.address();
      for (const host of ['ajeno.example', `ajeno.example:${port}`, '127.0.0.1', '127.0.0.1:1', `localhost.ajeno.example:${port}`]) {
        assert.equal(await rawGet(path, { host }), 403, host);
      }
      assert.equal(await rawGet(path, { host: `localhost:${port}` }), 200);
      assert.equal(await rawGet(path, {}), 200);
    }
    assert.equal((await call('/api/jobs/x/cancel', { headers: { origin: 'https://ajeno.example' } })).status, 403);
  });

  it('exige host y puerto propios en todas las rutas, tambien las de solo lectura', async () => {
    const { port } = server.address();
    for (const path of ['/api/health', '/api/changes', '/api/reports/ram/latest', '/api/system/export?format=json']) {
      assert.equal(await rawGet(path, { host: `ajeno.example:${port}` }), 403, path);
      assert.equal(await rawGet(path, { host: '127.0.0.1:1' }), 403, path);
    }
    assert.equal(await rawGet('/api/health', { host: `127.0.0.1:${port}` }), 200);
  });

  it('un JSON roto da 400 sin texto interno', async () => {
    const res = await fetch(`${base}/api/scan/ram`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{mal' });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'El cuerpo de la petición no es JSON válido' });
  });

  it('rotar el registro conserva lo anterior y, si no puede, no lo vacia', async () => {
    const log = join(shared.MODULES.ram.dir, 'reports', shared.MODULES.ram.logFile);
    const backup = log.replace(/\.txt$/, '.1.bak.txt');
    shared.makeLogger('ram', () => {})('linea');
    const before = readFileSync(log, 'utf-8');
    mkdirSync(join(backup, 'ocupado'), { recursive: true });
    assert.equal((await call('/api/logs/ram?rotate=true', { method: 'DELETE' })).status, 500);
    assert.equal(readFileSync(log, 'utf-8'), before);
    rmSync(backup, { recursive: true });
    assert.equal((await call('/api/logs/ram?rotate=true', { method: 'DELETE' })).status, 200);
    assert.equal(readFileSync(backup, 'utf-8'), before);
  });

  it('pone tope a los streams y los libera al cerrar', async () => {
    const open = [];
    for (let i = 0; i < 4; i++) {
      const ctrl = new AbortController();
      open.push(ctrl);
      await fetch(`${base}/api/jobs/events`, { signal: ctrl.signal });
    }
    assert.equal(await rawGet('/api/jobs/events', {}), 503);
    open.forEach((c) => c.abort());
    await waitFor(async () => (await rawGet('/api/jobs/events', {})) === 200);
  });
});
