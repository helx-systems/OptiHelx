import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  receive, disconnected, start, cancel, getJobs, onJobFinished, findBlocker, latest, describeJob, outcome, ack, isAcked, resetForTests,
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

  it('un corte breve no deja por leido el resultado que todavia no llego', () => {
    receive('snapshot', { jobs: [job()] });
    disconnected();
    ack(one());
    receive('snapshot', { jobs: [job({ status: 'error', error: 'Falló X.', finishedAt: 2 })] });
    assert.equal(isAcked(one()), false);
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

  it('el resultado anterior que llega entretanto no tapa el trabajo nuevo', async () => {
    globalThis.fetch = async () => {
      receive('job', job({ id: 'anterior', status: 'done' }));
      return new Response(JSON.stringify({ job: job({ id: 'nuevo' }) }), { status: 202 });
    };
    assert.equal(await start('scan:ram', '/scan/ram'), 'nuevo');
    assert.equal(one().id, 'nuevo');
  });

  it('la respuesta tardia de un trabajo terminado no pisa el que se pidio despues', async () => {
    const answers = [];
    globalThis.fetch = () => new Promise((resolve) => { answers.push((id) => resolve(new Response(JSON.stringify({ job: job({ id }) }), { status: 202 }))); });
    const first = start('scan:ram', '/scan/ram');
    receive('job', job({ id: 'uno', status: 'done' }));
    const second = start('scan:ram', '/scan/ram');
    answers[1]('dos'); await second;
    answers[0]('uno'); await first;
    assert.equal(one().id, 'dos');
  });

  it('si la respuesta se pierde pero el stream ya lo mostro, no lo da por fallido', async () => {
    globalThis.fetch = async () => { receive('job', job()); throw new TypeError('fetch failed'); };
    await start('scan:ram', '/scan/ram');
    assert.equal(one().status, 'running');
  });

  it('un rechazo se ve aunque el stream traiga entretanto el resultado anterior', async () => {
    globalThis.fetch = async () => {
      receive('snapshot', { jobs: [job({ id: 'viejo', status: 'done' })] });
      return new Response(JSON.stringify({ error: 'dato invalido' }), { status: 400 });
    };
    await start('scan:ram', '/scan/ram');
    assert.equal(one().error, 'dato invalido');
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

  it('si la cancelacion no llega al servidor, se ve donde este el boton', async () => {
    receive('snapshot', { jobs: [job({ log: [] })] });
    globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
    await cancel(one());
    assert.equal(one().status, 'running');
    assert.match(one().cancelError, /No se pudo cancelar/);
    receive('job', job({ progress: { percentage: 50 } }));
    assert.match(one().cancelError, /No se pudo cancelar/, 'el avance no lo borra');
    reply(200, { job: job({ status: 'cancelling' }) });
    await cancel(one());
    assert.equal(one().cancelError, null);
    globalThis.fetch = async () => { receive('job', job({ status: 'cancelling' })); throw new TypeError('fetch failed'); };
    receive('job', job());
    await cancel(one());
    assert.equal(one().cancelError, null, 'llego, aunque se perdiera la respuesta');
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
    assert.match(outcome(job({ key: 'action:apps', status: 'cancelled', mutates: true })), /instalador abierto/);
    assert.match(outcome(job({ status: 'cancelled', mutates: true, error: 'winget no se dejó detener.' })), /no se dejó detener/);
    assert.match(outcome(job({ key: 'app-update', status: 'cancelled', mutates: true, error: 'No se dejó detener.' })), /misma versión.*No se dejó detener/);
    assert.match(outcome(job({ key: 'app-update', status: 'done', meta: { version: '1.14.0' }, result: { updated: true } })), /se actualizó a 1\.14\.0/);
    assert.match(outcome(job({ key: 'app-update', status: 'done', result: {} })), /Sigue sus pasos/);
    assert.match(outcome(job({ key: 'app-update', status: 'done', result: { elevated: true } })), /Cierra OptiHelx/);
    assert.match(outcome(job({ key: 'action:startup', status: 'done', mutates: true })), /ningún cambio/);
    assert.equal(outcome(job({ key: 'undo:startup', status: 'done', mutates: true })), 'Completado.');
    assert.match(outcome(job({ status: 'error', error: 'Falló X.', changes: 1 })), /Falló X\. .*1 cambio aplicado/);
    assert.match(outcome(job({ status: 'done', dryRun: true })), /no se cambió nada/);
    assert.equal(outcome(job({ progress: { current: 2, total: 4, module: 'ram' } })), 'Paso 2 de 4 · Memoria RAM');
  });
});
