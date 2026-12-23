// SFC tarda varios minutos: el modulo lo espera y "Escanear Todo" lo omite diciendolo.
// Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { it, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.CLI_MODE = 'true';
const { app } = await import('../server.js');
const { integrityIO, runIntegrityScanNative } = await import('../lib/integrity.js');
const { getConsolidatedStatus } = await import('../lib/status.js');

const server = app.listen(0, '127.0.0.1');
await new Promise((r) => { server.once('listening', r); });
const url = `http://127.0.0.1:${server.address().port}/api`;
after(() => { server.closeAllConnections(); server.close(); });

it('el escaneo del modulo le da a SFC 15 minutos', async () => {
  const limits = {};
  const real = integrityIO.run;
  integrityIO.run = async (cmd, _args, ms) => { limits[cmd] = ms; return { code: 0, stdout: '', stderr: '' }; };
  try { await runIntegrityScanNative(() => {}); } finally { integrityIO.run = real; }
  assert.equal(limits.sfc, 15 * 60000);
});

it('Escanear Todo omite SFC, lo dice y no afirma que este bien', async () => {
  fakeWindows((cmd) => (cmd === 'dism' ? { stdout: 'No component store corruption detected.' } : {}));
  const res = await fetch(`${url}/scan-all`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"modules":["integrity"]}' });
  const { job } = await res.json();
  for (;;) {
    const now = (await (await fetch(`${url}/jobs/${job.id}`)).json()).job;
    if (now.finishedAt) break;
    await new Promise((r) => { setTimeout(r, 20); });
  }
  assert.deepEqual(calls.filter((c) => c.startsWith('sfc')), []);
  const { integrity } = getConsolidatedStatus();
  assert.equal(integrity.sfcStatus, 'OMITIDO');
  assert.equal(integrity.healthy, null);
  const report = await (await fetch(`${url}/reports/integrity/latest`)).json();
  assert.match(report.content, /omitido en "Escanear Todo"/);
});
