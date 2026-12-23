// Una coma en el nombre de un elemento del Menu contextual no rompe la seleccion.
// Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { it, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.CLI_MODE = 'true';
const { app } = await import('../server.js');
const { finishReport, prepareReport } = await import('../lib/shared.js');

const HANDLERS = 'HKCR\\*\\shellex\\ContextMenuHandlers';
const names = [`${HANDLERS}\\Zip, Inc`, `${HANDLERS}\\Otro`];
finishReport(prepareReport('contextmenu'), ['# x'], {}, () => {}, names.map((regPath) => ({ regPath })));

const server = app.listen(0, '127.0.0.1');
await new Promise((r) => { server.once('listening', r); });
const url = `http://127.0.0.1:${server.address().port}/api`;
after(() => { server.closeAllConnections(); server.close(); });

it('la lista se manda como arreglo y llega entera', async () => {
  fakeWindows((_c, args) => (args[0] === 'query' ? { stdout: '    (Default)    REG_SZ    {abc}\r\n' } : {}));
  const res = await fetch(`${url}/action/contextmenu`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handlers: names }),
  });
  const body = await res.json();
  assert.equal(res.status, 202, body.error);
  for (;;) {
    const job = (await (await fetch(`${url}/jobs/${body.job.id}`)).json()).job;
    if (job.finishedAt) break;
    await new Promise((r) => { setTimeout(r, 20); });
  }
  assert.deepEqual(calls.filter((c) => c.startsWith('reg add')), names.map((n) => `reg add ${n} /ve /t REG_SZ /d -{abc} /f`));
});
