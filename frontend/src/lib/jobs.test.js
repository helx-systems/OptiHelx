import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  receive, disconnected, start, cancel, getJobs, onJobFinished, findBlocker, latest, describeJob, outcome, resetForTests,
} from './jobs.js';

const job = (over = {}) => ({
  id: 'a', key: 'scan:ram', meta: {}, modules: ['ram'], mutates: false, dryRun: false, status: 'running',
  startedAt: 1, finishedAt: null, progress: null, error: null, result: null, changes: 0, dropped: 0, ...over,
});
const one = () => getJobs()[0];
const realFetch = globalThis.fetch;
const reply = (status, body) => { globalThis.fetch = async () => new Response(JSON.stringify(body), { status }); };

beforeEach(resetForTests);
afterEach(() => { globalThis.fetch = realFetch; });

describe('espejo del servidor', () => {
  it('una pantalla que llega tarde recibe estado y bitacora', () => {
    receive('snapshot', { jobs: [job({ log: [{ type: 'output', text: 'uno' }] })] });
    receive('log', { id: 'a', line: { type: 'output', text: 'dos' } });
    receive('job', job({ progress: { percentage: 50 } }));
    assert.deepEqual(one().log.map((l) => l.text), ['uno', 'dos']);
    assert.equal(one().progress.percentage, 50);
  });

  it('un trabajo nuevo con la misma clave no hereda la bitacora anterior', () => {
    receive('snapshot', { jobs: [job({ status: 'done', log: [{ type: 'output', text: 'viejo' }] })] });
    receive('job', job({ id: 'b' }));
    assert.deepEqual(one().log, []);
  });

  it('avisa el final una vez, y no por lo que ya estaba terminado al entrar', () => {
    const seen = [];
    onJobFinished((j) => seen.push(j.id));
    receive('snapshot', { jobs: [job({ id: 'viejo', key: 'scan:apps', status: 'done' }), job()] });
    receive('job', job({ status: 'done' }));
    receive('job', job({ status: 'done' }));
    assert.deepEqual(seen, ['a']);
  });

  it('si el servidor muere no queda nada "corriendo", y si sigue vivo se recupera', () => {
    receive('snapshot', { jobs: [job()] });
    disconnected();
    assert.equal(one().status, 'error');
    assert.match(one().error, /conexión/);
    receive('snapshot', { jobs: [job()] });
    assert.equal(one().status, 'running');
  });
});

describe('pedir un trabajo', () => {
  it('un doble clic hace una sola peticion', async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ job: job() }), { status: 202 }); };
    await Promise.all([start('scan:ram', '/scan/ram'), start('scan:ram', '/scan/ram')]);
    assert.equal(calls, 1);
    assert.equal(one().id, 'a');
  });

  it('la respuesta tardia no pisa un resultado que ya llego por el stream', async () => {
    globalThis.fetch = async () => {
      receive('job', job());
      receive('job', job({ status: 'done' }));
      return new Response(JSON.stringify({ job: job() }), { status: 202 });
    };
    await start('scan:ram', '/scan/ram');
    assert.equal(one().status, 'done');
  });

  it('si ya corria (otra ventana), se engancha a ese', async () => {
    reply(409, { error: 'ocupado', job: job({ id: 'otro' }) });
    await start('scan:ram', '/scan/ram');
    assert.equal(one().id, 'otro');
    assert.equal(one().status, 'running');
  });

  it('dice que otra operacion lo impide, o por que fallo', async () => {
    reply(409, { error: 'ocupado', job: job({ key: 'action:apps', modules: ['apps'] }) });
    await start('scan:ram', '/scan/ram');
    assert.equal(one().status, 'error');
    assert.match(one().error, /Espera a que termine: Cambios en Aplicaciones/);
    reply(400, { error: 'dato invalido' });
    await start('scan:ram', '/scan/ram');
    assert.equal(one().error, 'dato invalido');
    globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
    await start('scan:ram', '/scan/ram');
    assert.match(one().error, /No se pudo contactar/);
  });

  it('si la cancelacion no llega al servidor, se ve en la bitacora', async () => {
    receive('snapshot', { jobs: [job({ log: [] })] });
    globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
    await cancel(one());
    assert.equal(one().status, 'running');
    assert.match(one().log[0].text, /No se pudo cancelar/);
  });
});

describe('que se puede lanzar y que se cuenta', () => {
  it('bloquea por clave, por modulo o por cambiar Windows a la vez', () => {
    const all = [job({ key: 'action:ram', mutates: true })];
    assert.ok(findBlocker(all, { key: 'action:ram' }));
    assert.ok(findBlocker(all, { key: 'scan:ram', modules: ['ram'] }));
    assert.ok(findBlocker(all, { key: 'action:apps', modules: ['apps'], mutates: true }));
    assert.equal(findBlocker(all, { key: 'scan:apps', modules: ['apps'] }), null);
    assert.equal(findBlocker([job({ status: 'done' })], { key: 'scan:ram', modules: ['ram'] }), null);
  });

  it('latest elige el ultimo iniciado', () => {
    const all = [job({ startedAt: 5 }), job({ key: 'action:ram', startedAt: 9 }), job({ key: 'scan:apps', startedAt: 20 })];
    assert.equal(latest(all, (k) => k.endsWith(':ram')).key, 'action:ram');
    assert.equal(latest(all, () => false), null);
  });

  it('nombra los trabajos por su modulo', () => {
    assert.deepEqual(describeJob({ key: 'scan:ram' }), { title: 'Escaneo de Memoria RAM', to: '/report/ram' });
    assert.equal(describeJob({ key: 'action:ram', dryRun: true }).title, 'Simulación en Memoria RAM');
  });

  it('el resultado no exagera ni esconde lo ya aplicado', () => {
    assert.match(outcome(job({ status: 'cancelled', mutates: true, changes: 2 })), /2 cambios aplicados/);
    assert.match(outcome(job({ status: 'cancelled' })), /No se cambió nada/);
    assert.match(outcome(job({ status: 'error', error: 'Falló X.', changes: 1 })), /Falló X\. .*1 cambio aplicado/);
    assert.match(outcome(job({ status: 'done', dryRun: true })), /no se cambió nada/);
    assert.equal(outcome(job({ progress: { current: 2, total: 4, module: 'ram' } })), 'Paso 2 de 4 · Memoria RAM');
  });
});
