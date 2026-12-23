// Un proceso que no muere ni con taskkill. Reloj simulado y sin comandos reales.
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { it, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-stuck-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
after(() => rmSync(dataDir, { recursive: true, force: true }));

const { spawnCapture } = await import('../lib/shared.js');
const { startJob, cancelJob } = await import('../lib/jobs.js');
const flush = () => new Promise((r) => { setImmediate(r); });
const other = () => startJob({ key: 'action:power', exclusive: true, run: async () => {} });

it('cancelar un proceso que no muere: el bloqueo dura un minuto y se dice que hacer', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  fakeWindows((cmd) => (cmd === 'winget' ? { hang: true } : {}));
  const { job, done } = startJob({ key: 'action:updates', exclusive: true, run: () => spawnCapture('winget', ['upgrade'], 3600000) });
  await flush();
  cancelJob(job.id);
  await flush();
  assert.ok(calls.some((c) => c.startsWith('taskkill /T /F')));

  mock.timers.tick(30000);
  assert.match(job.log.at(-1).text, /todavía no responde/);
  assert.equal(job.status, 'cancelling');
  assert.throws(other, { statusCode: 409 });

  mock.timers.tick(29000);
  await flush();
  assert.throws(other, { statusCode: 409 }, 'el bloqueo sigue hasta el minuto');

  mock.timers.tick(1000);
  await done;
  assert.equal(job.status, 'cancelled');
  assert.match(job.error, /winget no se dejó detener.*reinicia Windows/);
  await other().done;
});

it('sin cancelar, el limite del comando tambien suelta el bloqueo', async () => {
  fakeWindows((cmd) => (cmd === 'reg' ? { hang: true } : {}));
  const { job, done } = startJob({ key: 'action:privacy', exclusive: true, run: () => spawnCapture('reg', ['add']) });
  await flush();
  mock.timers.tick(120000);
  await done;
  assert.ok(job.finishedAt);
  await other().done;
});
