// Un solo proceso cambia Windows a la vez: la app y las tareas programadas (cli.js) se turnan con un archivo
// abierto en exclusiva. Lo guarda Windows: si el proceso muere, queda libre solo.
import { closeSync, constants, mkdirSync, openSync } from 'fs';
import { dirname, join } from 'path';
import { PROJECT_ROOT } from './shared.js';
import { t } from '../../locales/i18n.js';

const LOCK_PATH = join(PROJECT_ROOT, 'reports', 'windows.lock');
const UV_FS_O_EXLOCK = 0x10000000; // libuv: nadie mas puede abrirlo. Node lo acepta, pero no lo nombra
let fd = null;

/** `false` si otro proceso esta cambiando Windows ahora. */
export function acquireLock() {
  if (fd !== null) return true;
  mkdirSync(dirname(LOCK_PATH), { recursive: true });
  try {
    fd = openSync(LOCK_PATH, constants.O_RDWR | constants.O_CREAT | UV_FS_O_EXLOCK);
    return true;
  } catch (err) {
    if (err.code === 'EBUSY') return false;
    throw err;
  }
}

export function releaseLock() {
  if (fd === null) return;
  closeSync(fd);
  fd = null;
}

/** Para lo programado: espera a que la app termine lo suyo. */
export async function waitForLock(timeoutMs = 10 * 60000, everyMs = 2000) {
  for (const end = Date.now() + timeoutMs; !acquireLock();) {
    if (Date.now() >= end) throw new Error(t('OptiHelx estaba aplicando otros cambios: no se hizo nada.'));
    await new Promise((r) => { setTimeout(r, everyMs); });
  }
}
