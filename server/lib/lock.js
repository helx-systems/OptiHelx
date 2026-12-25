// Un solo proceso cambia Windows a la vez: la app y las tareas programadas (cli.js) se turnan con un archivo.
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { PROJECT_ROOT } from './shared.js';
import { t } from '../../locales/i18n.js';

export const LOCK_PATH = join(PROJECT_ROOT, 'reports', 'windows.lock');
const BEAT_MS = 30000;
const STALE_MS = 4 * BEAT_MS; // Windows reutiliza los PID: que exista el proceso no basta, tiene que dar señales
let beat = null;

function isHeld() {
  try {
    const pid = Number(readFileSync(LOCK_PATH, 'utf-8'));
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || Date.now() - statSync(LOCK_PATH).mtimeMs > STALE_MS) return false;
    process.kill(pid, 0); // no lo termina: pregunta si existe
    return true;
  } catch (err) {
    return !['ENOENT', 'ESRCH'].includes(err.code); // EPERM: existe, y es de administrador
  }
}

/** `false` si otro proceso esta cambiando Windows ahora. */
export function acquireLock() {
  if (beat) return true;
  for (let tries = 0; ; tries++) {
    try {
      mkdirSync(dirname(LOCK_PATH), { recursive: true });
      writeFileSync(LOCK_PATH, String(process.pid), { flag: 'wx' });
      break;
    } catch (err) {
      if (tries > 1 || isHeld()) return false;
      if (err.code !== 'EEXIST') throw err;
      // shortcut: dos procesos que recogen a la vez un turno abandonado pueden pisarse, pasar a un bloqueo del sistema si se ve en la practica
      rmSync(LOCK_PATH, { force: true });
    }
  }
  beat = setInterval(() => {
    try { utimesSync(LOCK_PATH, new Date(), new Date()); } catch (err) { console.warn(`[turno] ${err.message}`); }
  }, BEAT_MS);
  beat.unref();
  return true;
}

export function releaseLock() {
  if (!beat) return;
  clearInterval(beat);
  beat = null;
  try { rmSync(LOCK_PATH, { force: true }); } catch (err) { console.warn(`[turno] ${err.message}`); }
}

/** Para lo programado: espera a que la app termine lo suyo. */
export async function waitForLock(timeoutMs = 10 * 60000, everyMs = 2000) {
  for (const end = Date.now() + timeoutMs; !acquireLock();) {
    if (Date.now() >= end) throw new Error(t('OptiHelx estaba aplicando otros cambios: no se hizo nada.'));
    await new Promise((r) => { setTimeout(r, everyMs); });
  }
}
