// Lo que cambia Windows se lanza desde aca: primero se simula en el servidor, se muestra
// que cambiaria y solo se aplica si se confirma.
import { useSyncExternalStore } from 'react';
import { cancel, getJobs, isLive, start } from './jobs.js';
import { t } from './i18n.js';

let ask = null; // { key, path, body, meta, id, error }: lo que espera confirmacion
const listeners = new Set();
const set = (next) => { ask = next; listeners.forEach((l) => l()); };

export const getAsk = () => ask;
export const useAsk = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, getAsk);

const find = (id) => getJobs().find((j) => j.id === id);
const stop = (job) => { if (isLive(job)) cancel(job); };

/** Pide aplicar `body`. Una simulacion no cambia nada y sale sin preguntar. */
export async function launch(key, path, body, meta = {}) {
  if (body.dryRun) return start(key, path, body, { meta });
  if (ask || getJobs().some((j) => j.key === key && isLive(j))) return undefined;
  const mine = { key, path, body, meta };
  set(mine);
  const id = await start(key, path, { ...body, dryRun: true }, { meta });
  if (ask !== mine) return stop(find(id)); // se cerro antes de que respondiera
  const failure = getJobs().find((j) => j.key === key)?.error;
  return set({ ...mine, id, error: id ? null : failure ?? t('Hay otra operación en curso aquí. Espera a que termine.') });
}

/** En que va la revision: `waiting`, `ready`, `empty` o `failed`. */
export function review(current, jobs) {
  if (current.error) return { status: 'failed', error: current.error };
  const job = jobs.find((j) => j.id === current.id);
  if (!current.id || isLive(job)) return { status: 'waiting', job };
  if (!job) return { status: 'failed', error: t('Se lanzó otra operación en este módulo desde otra ventana.') };
  if (job.status !== 'done') return { status: 'failed', job, error: job.error ?? t('La revisión se canceló.') };
  return { status: job.plan?.length ? 'ready' : 'empty', job };
}

// Lo que recupera un punto de restauracion: ajustes y programas, no archivos borrados ni procesos.
export const RESTORABLE = new Set(['apps', 'updates', 'startup', 'services', 'privacy', 'gaming', 'integrity', 'contextmenu', 'oemdebloat', 'searchindex']);

export function apply(restorePoint = false) {
  if (!ask || review(ask, getJobs()).status !== 'ready') return undefined;
  const { key, path, body, meta } = ask;
  set(null);
  return start(key, path, restorePoint ? { ...body, restorePoint } : body, { meta });
}

export function dismiss() {
  const id = ask?.id;
  set(null);
  if (id) stop(find(id));
}
