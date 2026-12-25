import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { receive, getJobs, resetForTests } from './jobs.js';
import { apply, dismiss, getAsk, launch, review } from './confirm.js';

const PLAN = [{ module: 'ram', action: 'Terminar x.exe', reversible: false }];
const realFetch = globalThis.fetch;
let sent;
/** Servidor falso: acepta todo y anota lo que se le pidio. */
const accept = () => {
  globalThis.fetch = async (url, { body }) => {
    const path = new URL(url, 'http://x').pathname.replace(/^\/api/, '');
    sent.push([path, JSON.parse(body ?? 'null')]);
    return new Response(JSON.stringify({ job: job(`j${sent.length}`, 'running') }), { status: path.endsWith('/cancel') ? 200 : 202 });
  };
};
const job = (id, status, over = {}) => ({ id, key: 'action:ram', meta: {}, modules: ['ram'], dryRun: true, status, startedAt: 1, finishedAt: null, changes: 0, error: null, ...over });
const now = () => review(getAsk(), getJobs());
const start = () => launch('action:ram', '/action/ram', { processes: '7' });

beforeEach(() => { resetForTests(); dismiss(); sent = []; accept(); });
afterEach(() => { globalThis.fetch = realFetch; });

describe('confirmar antes de aplicar', () => {
  it('primero simula lo mismo que se eligio, y aplica solo al confirmar', async () => {
    await start();
    assert.deepEqual(sent, [['/action/ram', { processes: '7', dryRun: true }]]);
    assert.equal(now().status, 'waiting');
    await apply();
    assert.equal(sent.length, 1, 'sin plan a la vista no se aplica');

    receive('job', job('j1', 'done', { plan: PLAN }));
    assert.equal(now().status, 'ready');
    await Promise.all([apply(), apply()]);
    assert.deepEqual(sent.slice(1), [['/action/ram', { processes: '7' }]]);
    assert.equal(getAsk(), null);
  });

  it('el punto de restauracion solo se pide si se eligio', async () => {
    await start();
    receive('job', job('j1', 'done', { plan: PLAN }));
    await apply(true);
    assert.deepEqual(sent[1], ['/action/ram', { processes: '7', restorePoint: true }]);
  });

  it('cancelar no ejecuta nada', async () => {
    await start();
    receive('job', job('j1', 'done', { plan: PLAN }));
    dismiss();
    await apply();
    assert.equal(sent.length, 1);
  });

  it('cancelar mientras revisa detiene la revision, tambien si aun no habia respuesta', async () => {
    await start();
    dismiss();
    assert.deepEqual(sent.at(-1)[0], '/jobs/j1/cancel');

    receive('job', job('j1', 'cancelled'));
    const pending = start();
    dismiss();
    await pending;
    assert.match(sent.at(-1)[0], /^\/jobs\/.+\/cancel$/);
    assert.equal(getAsk(), null);
  });

  it('una simulacion pedida como tal no pregunta', async () => {
    await launch('action:ram', '/action/ram', { dryRun: true });
    assert.equal(getAsk(), null);
    assert.equal(sent.length, 1);
  });

  it('sin cambios, con fallo o con el plan de otro no se puede aplicar', async () => {
    const attempt = async (event, status) => {
      await start();
      event();
      assert.equal(now().status, status);
      const before = sent.length;
      await apply();
      assert.equal(sent.length, before);
      dismiss();
    };
    await attempt(() => receive('job', job(getAsk().id, 'done', { plan: [] })), 'empty');
    await attempt(() => receive('job', job(getAsk().id, 'error', { error: 'Acceso denegado', plan: PLAN })), 'failed');
    await attempt(() => receive('job', job('de-otra-ventana', 'done', { plan: PLAN })), 'failed');
  });

  it('si otra ventana ocupa el modulo no se adopta su plan', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ job: job('ajeno', 'done', { plan: PLAN }) }), { status: 409 });
    await start();
    assert.equal(now().status, 'failed');
  });
});

it('ninguna pantalla lanza cambios sin pasar por aqui', () => {
  const dir = new URL('../components/', import.meta.url);
  const direct = readdirSync(dir).filter((file) => /\bstart\(\s*[`'"](action|optimize|profile)\b/.test(readFileSync(new URL(file, dir), 'utf-8')));
  assert.deepEqual(direct, []);
});
