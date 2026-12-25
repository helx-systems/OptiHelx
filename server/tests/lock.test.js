// La app y las tareas programadas son procesos distintos: solo uno cambia Windows a la vez.
import './support/sandbox.js';
import { fakeWindows } from './support/fake-spawn.js';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';

const { LOCK_PATH, acquireLock, releaseLock, waitForLock } = await import('../lib/lock.js');
const { startJob } = await import('../lib/jobs.js');
const OTHER = String(process.ppid); // otro proceso, y vivo
const hold = (pid, ageMs = 0) => { mkdirSync(dirname(LOCK_PATH), { recursive: true }); writeFileSync(LOCK_PATH, pid); const at = new Date(Date.now() - ageMs); utimesSync(LOCK_PATH, at, at); };
const change = (over) => startJob({ key: 'action:ram', exclusive: true, run: async () => readFileSync(LOCK_PATH, 'utf-8'), ...over });
beforeEach(() => { releaseLock(); rmSync(LOCK_PATH, { force: true }); fakeWindows(); });

it('mientras otro proceso cambia Windows no se aplica nada, pero se puede mirar', async () => {
  hold(OTHER);
  assert.throws(() => change(), (err) => err.statusCode === 409 && /programad/.test(err.message));
  assert.equal((await change({ exclusive: false, key: 'scan:ram' }).done).status, 'done');
  assert.equal(readFileSync(LOCK_PATH, 'utf-8'), OTHER, 'el turno ajeno no se toca');
});

it('un cambio toma el turno y lo suelta al terminar, tambien si falla', async () => {
  assert.equal((await change().done).result, String(process.pid));
  assert.equal(existsSync(LOCK_PATH), false);
  assert.equal((await change({ run: async () => { throw new Error('x'); } }).done).status, 'error');
  assert.equal(existsSync(LOCK_PATH), false);
});

it('el turno de un proceso que murio, o que dejo de dar señales, se puede tomar', () => {
  for (const [pid, age] of [['999999999', 0], ['roto', 0], [OTHER, 5 * 60000]]) {
    hold(pid, age);
    assert.equal(acquireLock(), true, `${pid} ${age}`);
    releaseLock();
  }
});

it('la tarea programada espera su turno, y si no llega no hace nada', async () => {
  hold(OTHER);
  await assert.rejects(waitForLock(30, 10), /no se hizo nada/i);
  setTimeout(() => rmSync(LOCK_PATH), 30);
  await waitForLock(5000, 10);
  assert.equal(readFileSync(LOCK_PATH, 'utf-8'), String(process.pid));
});
