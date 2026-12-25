// La app y las tareas programadas son procesos distintos: solo uno cambia Windows a la vez.
import './support/sandbox.js';
import { fakeWindows } from './support/fake-spawn.js';
import { spawnSync } from 'node:child_process';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';

const lockUrl = new URL('../lib/lock.js', import.meta.url).href;
const { acquireLock, releaseLock, waitForLock } = await import(lockUrl);
const other = await import(`${lockUrl}?otro`); // otra copia del modulo: para Windows, como otro proceso
const { startJob } = await import('../lib/jobs.js');
/** Lo que consigue de verdad otro proceso; al terminar muere sin soltar nada. */
const fromOutside = () => spawnSync(process.execPath, ['--input-type=module', '-e', `import { acquireLock } from ${JSON.stringify(lockUrl)}; process.stdout.write(String(acquireLock())); process.exit(0);`], { encoding: 'utf-8' }).stdout;
const change = (over) => startJob({ key: 'action:ram', exclusive: true, run: async () => fromOutside(), ...over });
fakeWindows();
afterEach(() => { releaseLock(); other.releaseLock(); });

it('mientras otro proceso cambia Windows no se aplica nada, pero se puede mirar', async () => {
  assert.equal(other.acquireLock(), true);
  assert.throws(() => change(), (err) => err.statusCode === 409 && /programad/.test(err.message));
  assert.equal((await change({ exclusive: false, key: 'scan:ram' }).done).result, 'false', 'el turno ajeno no se toca');
});

it('un cambio toma el turno y lo suelta al terminar, tambien si falla', async () => {
  assert.equal((await change().done).result, 'false');
  assert.equal(fromOutside(), 'true');
  assert.equal((await change({ run: async () => { throw new Error('x'); } }).done).status, 'error');
  assert.equal(fromOutside(), 'true');
});

it('el turno de un proceso que murio queda libre', () => {
  assert.equal(fromOutside(), 'true');
  assert.equal(acquireLock(), true);
});

it('quien no lo tiene no lo suelta', () => {
  other.acquireLock();
  releaseLock();
  assert.equal(acquireLock(), false);
});

it('la tarea programada espera su turno, y si no llega no hace nada', async () => {
  other.acquireLock();
  await assert.rejects(waitForLock(30, 10), /no se hizo nada/i);
  setTimeout(other.releaseLock, 30);
  await waitForLock(5000, 10);
  assert.equal(other.acquireLock(), false);
});
