// Espejo de los trabajos del servidor. El dueño de cada operacion larga es el
// servidor (server/lib/jobs.js): aca no hay temporizadores, ni estados propios,
// ni nada que se pierda al navegar o recargar.
import { useSyncExternalStore } from 'react';
import { API_BASE } from '../config.js';
import { MODULES, moduleLabel } from '../modules.js';
import { language, t } from './i18n.js';

const NOTIFY_MS = 50; // un escaneo emite decenas de lineas por segundo
const RECONNECT_MS = 1000; // se duplica en cada intento fallido, hasta MAX_RECONNECT_MS
const MAX_RECONNECT_MS = 5000;
const REQUEST_TIMEOUT_MS = 30000; // el servidor responde al aceptar el trabajo, no al terminarlo
const RATE_LIMIT_MSG = t('Demasiadas solicitudes seguidas. Espera unos minutos y reintenta.');
const LOST_MSG = t('Se perdió la conexión con OptiHelx mientras corría: no se sabe si terminó.');

let jobs = new Map(); // clave -> trabajo; cada cambio reemplaza el objeto
let list = []; // los mismos, en un arreglo estable entre cambios
const listeners = new Set();
const finishListeners = new Set();
let connected = null; // null: todavia no se sabe
let notifyTimer = null;

export const isLive = (job) => job?.status === 'running' || job?.status === 'cancelling';

function notify() {
  list = [...jobs.values()];
  notifyTimer ??= setTimeout(() => { notifyTimer = null; listeners.forEach((l) => l()); }, NOTIFY_MS);
}

function put(job) {
  const prev = jobs.get(job.key);
  // Los eventos `job` no traen la bitacora: se conserva la que ya se tenia.
  const known = prev?.id === job.id ? prev : null;
  const next = { ...job, log: job.log ?? known?.log ?? [], cancelError: 'cancelError' in job ? job.cancelError : known?.cancelError };
  // Se dio por perdido y volvio: lo que termine diciendo todavia no lo vio nadie.
  if (known?.lost && !job.lost) forget(job);
  jobs.set(job.key, next);
  if (isLive(prev) && !isLive(next)) finishListeners.forEach((l) => l(next));
}

/** Aplica un evento del servidor. */
export function receive(event, data) {
  if (event === 'snapshot') {
    connected = true;
    const present = new Set(data.jobs.map((j) => j.key));
    // Lo que el servidor ya no conoce (se reinicio) no puede seguir "corriendo".
    for (const j of jobs.values()) if (isLive(j) && j.id && !present.has(j.key)) put({ ...j, status: 'error', error: LOST_MSG, finishedAt: Date.now() });
    data.jobs.forEach(put);
  } else if (event === 'job') {
    put(data);
  } else if (event === 'log') {
    const job = [...jobs.values()].find((j) => j.id === data.id);
    if (job) jobs.set(job.key, { ...job, log: [...job.log, data.line].slice(-300) });
  }
  notify();
}

/** El stream se corto: el servidor murio o se reinicia. */
export function disconnected() {
  connected = false;
  for (const j of jobs.values()) if (isLive(j)) put({ ...j, status: 'error', error: LOST_MSG, finishedAt: Date.now(), lost: true });
  notify();
}

/** Abre el stream y lo mantiene. Devuelve la funcion que lo cierra. */
export function connectJobs() {
  let timer = null;
  let source = null;
  let wait = RECONNECT_MS;
  const open = () => {
    source = new EventSource(`${API_BASE}/jobs/events?language=${language()}`);
    source.addEventListener('snapshot', () => { wait = RECONNECT_MS; });
    for (const name of ['snapshot', 'job', 'log']) {
      source.addEventListener(name, (e) => receive(name, JSON.parse(e.data)));
    }
    source.onerror = () => {
      source.close();
      disconnected();
      timer = setTimeout(open, wait);
      wait = Math.min(wait * 2, MAX_RECONNECT_MS);
    };
  };
  open();
  return () => { clearTimeout(timer); source.close(); };
}

async function request(path, options) {
  const res = await fetch(`${API_BASE}${path}`, { headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...options });
  return { res, body: await res.json().catch(() => null) };
}

const asked = new Map(); // el ultimo pedido de cada clave

/**
 * Pide un trabajo. No lanza: si no se pudo iniciar, el motivo queda como error en
 * la misma clave, que es donde la pantalla ya lo esta mirando.
 * Devuelve el id solo si el servidor acepto este pedido.
 */
export async function start(key, path, body = {}, { method = 'POST', meta = {} } = {}) {
  if (isLive(jobs.get(key))) return undefined;
  const local = {
    id: null, key, meta, modules: [], dryRun: body.dryRun === true, startedAt: Date.now(), finishedAt: null,
    progress: null, error: null, result: null, changes: 0, log: [],
  };
  // Desde ya, para que un doble clic no llegue a pedirlo dos veces.
  put({ ...local, status: 'running' });
  asked.set(key, local);
  notify();

  let failure;
  try {
    const { res, body: data } = await request(path, { method, body: JSON.stringify(body) });
    if (res.status === 202 || (res.status === 409 && data?.job?.key === key)) {
      // Los eventos pueden haber llegado antes que esta respuesta: no retroceder.
      // Ni pisar un pedido posterior, si este ya termino y la respuesta llega tarde.
      if (asked.get(key) === local && jobs.get(key).id !== data.job.id) put({ ...data.job, log: [] });
      notify();
      return res.status === 202 ? data.job.id : undefined;
    }
    if (res.status === 409 && data?.job) failure = t('Espera a que termine: {title}.', { title: describeJob(data.job).title });
    else if (res.status === 429) failure = RATE_LIMIT_MSG;
    else failure = data?.error || t('El servidor respondió {status}', { status: res.status });
  } catch (err) {
    failure = t('No se pudo contactar a OptiHelx: {message}', { message: err.message });
  }
  // Si el stream ya mostro el trabajo, se inicio aunque la respuesta se perdiera.
  const now = jobs.get(key);
  if (now.id && (isLive(now) || now.startedAt >= local.startedAt)) return undefined;
  put({ ...local, status: 'error', error: failure, finishedAt: Date.now() });
  notify();
  return undefined;
}

export const startScan = (module, body) => start(`scan:${module}`, `/scan/${module}`, body);

export async function cancel(job) {
  if (!job?.id) return;
  const say = (cancelError) => {
    const now = jobs.get(job.key);
    if (now?.id !== job.id || !isLive(now)) return;
    put({ ...now, cancelError });
    notify();
  };
  say(null);
  try {
    const { res, body } = await request(`/jobs/${job.id}/cancel`, { method: 'POST' });
    if (!res.ok) throw new Error(body?.error || t('El servidor respondió {status}', { status: res.status }));
  } catch (err) {
    // Si ya esta cancelando, el pedido llego aunque se perdiera la respuesta.
    if (jobs.get(job.key)?.status === 'running') say(t('No se pudo cancelar: {message}', { message: err.message }));
  }
}

// ── Lectura ────────────────────────────────────────────────

/** Llama a `fn(trabajo)` cuando uno pasa de vivo a terminado. */
export const onJobFinished = (fn) => { finishListeners.add(fn); return () => finishListeners.delete(fn); };

const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
export const getJobs = () => list;
export const useJobs = () => useSyncExternalStore(subscribe, getJobs);
/** Re-renderiza solo cuando cambia lo que devuelve `pick` (un primitivo o un trabajo). */
export const usePick = (pick) => useSyncExternalStore(subscribe, () => pick(list));
export const useJob = (key) => useSyncExternalStore(subscribe, () => jobs.get(key) ?? null);
export const useConnected = () => useSyncExternalStore(subscribe, () => connected);

/** La misma regla del servidor: chocan por clave, por modulo o si ambos cambian Windows. */
export function findBlocker(all, { key, modules = [], mutates = false }) {
  return all.find((j) => isLive(j) && (
    j.key === key || (mutates && j.mutates) || j.modules.some((m) => modules.includes(m))
  )) ?? null;
}

/** Lo que impide lanzar `spec` ahora, o null. */
export const useBlocker = (spec) => usePick((all) => findBlocker(all, spec));

/** El mas reciente entre los que cumplen `match(clave)`. */
export const latest = (all, match) => all.filter((j) => match(j.key))
  .reduce((a, b) => (!a || b.startedAt > a.startedAt ? b : a), null);

// Avisos ya vistos: por pestaña, para que recargar no vuelva a mostrar los cerrados.
const ACK_KEY = 'jobAcks';
let acks = new Set(JSON.parse(globalThis.sessionStorage?.getItem(ACK_KEY) ?? '[]'));
const ackId = (job) => job.id ?? `${job.key}@${job.startedAt}`;
const closedId = (job) => `cerrado:${ackId(job)}`;
export const isAcked = (job) => acks.has(ackId(job));
export const ack = (...finished) => mark(...finished.map(ackId));
/** Cierra el aviso tambien en su propia pantalla. */
export const close = (job) => mark(ackId(job), closedId(job));
export const useClosed = (job) => useSyncExternalStore(subscribe, () => !!job && acks.has(closedId(job)));

function mark(...ids) {
  if (ids.every((id) => acks.has(id))) return;
  saveAcks([...acks, ...ids]);
  notify();
}
const forget = (job) => { if (acks.has(ackId(job))) saveAcks([...acks].filter((id) => id !== ackId(job) && id !== closedId(job))); };
function saveAcks(ids) {
  acks = new Set(ids.slice(-200));
  globalThis.sessionStorage?.setItem(ACK_KEY, JSON.stringify([...acks]));
}

// Trabajos que estan a la vista. La barra muestra los demas, asi una pantalla que todavia
// carga, que fallo o que se desplazo no esconde lo que corre.
let shown = [];
export function onScreen(key) {
  const set = (next) => { shown = next; listeners.forEach((l) => l()); };
  set([...shown, key]);
  return () => { const i = shown.indexOf(key); set(shown.filter((_, k) => k !== i)); };
}
let shownSet = { of: shown, set: new Set() };
export const useOnScreen = () => useSyncExternalStore(subscribe, () => {
  if (shownSet.of !== shown) shownSet = { of: shown, set: new Set(shown) };
  return shownSet.set;
});

// ── Como se nombra y se cuenta ─────────────────────────────

/** Titulo del trabajo y pantalla donde se ve completo. */
export function describeJob({ key, meta = {}, dryRun }) {
  const kind = key.split(':')[0];
  const target = key.slice(kind.length + 1);
  const label = moduleLabel(target);
  switch (kind) {
    case 'scan': return { title: t('Escaneo de {label}', { label }), to: `/report/${target}` };
    case 'action': return { title: dryRun ? t('Simulación en {label}', { label }) : t('Cambios en {label}', { label }), to: `/report/${target}` };
    case 'undo': return { title: t('Deshacer en {label}', { label }), to: '/historial' };
    case 'reapply': return { title: dryRun ? t('Simulación: volver a aplicar ajustes') : t('Volver a aplicar ajustes'), to: '/historial' };
    case 'profile': return { title: dryRun ? t('Simulación: {name}', { name: meta.name ?? t('Perfil') }) : meta.name ?? t('Perfil'), to: '/' };
    case 'optimize': return { title: dryRun ? t('Simulación de Optimizar Todo') : t('Optimizar Todo'), to: '/' };
    case 'scan-all': return { title: t('Escaneo general'), to: '/' };
    case 'restore': return { title: t('Punto de restauración'), to: '/restauracion' };
    case 'large-files': return { title: t('Búsqueda de archivos grandes'), to: '/archivos-grandes' };
    case 'schedule': return { title: t('Cambio en el Programador'), to: '/scheduler' };
    case 'app-update': return { title: t('Actualización a {version}', { version: meta.version }), to: '/configuracion' };
    default: return { title: key, to: '/' };
  }
}

/** Que paso, en una frase. Nunca afirma un exito que el servidor no confirmo. */
export function outcome(job) {
  if (isLive(job)) {
    if (job.status === 'cancelling') return t('Cancelando: se espera a que Windows termine el paso actual, normalmente menos de un minuto.');
    const { current, total, module, message } = job.progress ?? {};
    return [total && t('Paso {current} de {total}', { current, total }), MODULES[module]?.label ?? message].filter(Boolean).join(' · ') || t('En curso');
  }
  const applied = job.changes === 1 ? t('1 cambio aplicado, se ve en Historial')
    : job.changes > 1 ? t('{changes} cambios aplicados, se ven en Historial', { changes: job.changes }) : null;
  if (job.status === 'cancelled') {
    // winget delega en instaladores que pueden no morir con el.
    const installer = job.mutates && /^action:(updates|apps)$/.test(job.key) && t('Si ya había un instalador abierto, puede terminar por su cuenta.');
    const what = job.key === 'app-update' ? t('OptiHelx sigue en la misma versión. Si el instalador alcanzó a abrirse, ciérralo.')
      : applied ? t('Cancelado a mitad: {applied}.', { applied })
      : job.mutates ? t('Cancelado. No quedó ningún cambio registrado.') : t('Cancelado. No se cambió nada.');
    return [what, job.error, installer].filter(Boolean).join(' ');
  }
  if (job.status === 'error') return applied ? t('{error} Antes del fallo: {applied}.', { error: job.error, applied }) : job.error;
  if (job.key === 'app-update') {
    return job.result?.updated ? t('OptiHelx se actualizó a {version}.', { version: job.meta.version })
      : job.result?.elevated ? t('Se abrió el instalador. Cierra OptiHelx antes de seguir sus pasos: está abierta como administrador y el instalador no puede cerrarla.')
        : t('Se abrió el instalador. Sigue sus pasos: cerrará OptiHelx para actualizarla.');
  }
  if (job.dryRun) return t('Simulación completada: no se cambió nada.');
  if (applied) return t('Completado: {applied}.', { applied });
  return job.mutates && /^(action|profile|optimize|reapply)/.test(job.key) ? t('Completado. No se anotó ningún cambio en Historial.') : t('Completado.');
}

export function resetForTests() {
  jobs = new Map();
  list = [];
  connected = null;
  acks = new Set();
  shown = [];
  listeners.clear();
  finishListeners.clear();
}
