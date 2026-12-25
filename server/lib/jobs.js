import { randomUUID } from 'crypto';
import { join } from 'path';
import {
  PROJECT_ROOT, jobContext, collectFailures, failureMessage, loadJsonSafe, writeFileAtomic,
} from './shared.js';
import { acquireLock, releaseLock } from './lock.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Registro de trabajos
//
// El servidor es el dueño de toda operacion larga; la interfaz es una vista. Un
// trabajo no depende de la conexion que lo pidio: recargar o cambiar de pantalla
// no lo afecta, y cualquier ventana puede verlo o cancelarlo.
//
// Se guarda un solo trabajo por clave (el vivo o el ultimo terminado), asi que la
// memoria la acota la cantidad de claves y no hace falta expirar nada.
// ═══════════════════════════════════════════════════════

const MAX_LOG_LINES = 300;
const MAX_LINE_CHARS = 300;
const STUCK_NOTICE_MS = 30000;
const RUNNING_PATH = join(PROJECT_ROOT, 'reports', 'running-jobs.json');

const records = new Map(); // clave -> { job, exclusive, controller, done }
const listeners = new Set();

const isLive = ({ job }) => job.status === 'running' || job.status === 'cancelling';
const withoutLog = ({ log: _log, ...job }) => job;
const emit = (event, data) => listeners.forEach((l) => l(event, data));
const publish = (rec) => emit('job', withoutLog(rec.job));

export const listJobs = () => [...records.values()].map((r) => withoutLog(r.job));
export const snapshotJobs = () => [...records.values()].map((r) => r.job);
export const subscribeJobs = (l) => { listeners.add(l); return () => listeners.delete(l); };

const findRecord = (id) => [...records.values()].find((r) => r.job.id === id);
export const getJob = (id) => findRecord(id)?.job ?? null;

/** Los modulos informan el avance de tres formas; hacia afuera sale una sola. */
export function normalizeProgress(p) {
  const raw = typeof p === 'number' ? { percentage: p } : { ...p };
  const { current, total } = raw;
  // `current` es el paso que empieza: contarlo como hecho mostraba 100% en el ultimo.
  const pct = current > 0 && total > 0 ? ((current - 1) / total) * 100 : raw.percentage ?? raw.percent;
  return {
    percentage: Number.isFinite(pct) ? Math.min(100, Math.max(0, Math.round(pct))) : null,
    ...(current > 0 && total > 0 ? { current, total } : {}),
    ...(raw.module ? { module: raw.module } : {}),
    ...(raw.message ? { message: String(raw.message).slice(0, MAX_LINE_CHARS) } : {}),
    ...(raw.closing ? { closing: true } : {}), // la app esta por cerrarse para actualizarse
  };
}

/** Dos trabajos chocan si comparten clave o modulo, o si ambos cambian Windows. */
function findBlocker({ key, modules, exclusive }) {
  return [...records.values()].find((r) => isLive(r) && (
    r.job.key === key || (exclusive && r.exclusive) || r.job.modules.some((m) => modules.includes(m))
  ));
}

function appendLog(rec, text, type = 'output') {
  const { job } = rec;
  const line = { type, text: String(text).slice(0, MAX_LINE_CHARS) };
  job.log.push(line);
  if (job.log.length > MAX_LOG_LINES) {
    job.log.shift();
    job.dropped++;
  }
  emit('log', { id: job.id, line });
}

// Solo los que cambian Windows: si la app muere a mitad, el proximo arranque lo dice.
function persistRunning() {
  const running = [...records.values()].filter((r) => r.exclusive && isLive(r))
    .map(({ job: { key, meta, startedAt } }) => ({ key, meta, startedAt }));
  try {
    writeFileAtomic(RUNNING_PATH, JSON.stringify(running));
  } catch (err) {
    console.warn(`[trabajos] no se pudo anotar lo que esta corriendo: ${err.message}`);
  }
}

/**
 * Se llama una vez, cuando el puerto ya es de este proceso. `ended` son los trabajos que cerraron
 * la app a proposito y dejaron dicho como terminaron.
 */
export function recoverInterruptedJobs(ended = []) {
  const saved = loadJsonSafe(RUNNING_PATH, []);
  const interrupted = Array.isArray(saved) ? saved : [];
  for (const { key, meta, startedAt = Date.now(), ...how } of [...ended, ...interrupted]) {
    if (typeof key !== 'string' || records.has(key)) continue;
    records.set(key, {
      exclusive: false,
      job: {
        id: randomUUID(), key, meta: meta ?? {}, modules: [], dryRun: false, mutates: true, status: 'error',
        startedAt, finishedAt: Date.now(), progress: null, result: null, changes: 0, dropped: 0, log: [],
        error: key === 'app-update' ? t('OptiHelx se cerró antes de empezar a actualizarse. No se cambió nada.')
          : t('La aplicación se cerró mientras corría. Revisa en Historial qué alcanzó a aplicarse.'),
        ...how,
      },
    });
  }
  if (interrupted.length) persistRunning();
}

/**
 * Arranca un trabajo y devuelve `{ job, done }`. Lanza 409, con el trabajo que lo
 * impide en `err.job`, si choca con otro.
 *
 * @param {object} spec
 * @param {string} spec.key        una clave tiene a lo sumo un trabajo vivo
 * @param {object} [spec.meta]     datos para que la interfaz lo nombre
 * @param {string[]} [spec.modules] modulos que ocupa mientras corre
 * @param {boolean} [spec.exclusive] cambia Windows: nunca hay dos a la vez
 * @param {number} [spec.timeoutMs]
 * @param {(io: { onOutput, onProgress, signal }) => Promise<any>} spec.run
 */
export function startJob({ key, meta = {}, dryRun = false, modules = [], exclusive = false, timeoutMs, run }) {
  const blocker = findBlocker({ key, modules, exclusive });
  if (blocker) {
    const err = new Error(t('Ya hay una operacion en curso ({key}). Espera a que termine.', { key: blocker.job.key }));
    err.statusCode = 409;
    err.job = withoutLog(blocker.job);
    throw err;
  }

  if (exclusive && !acquireLock()) {
    throw Object.assign(new Error(t('Una tarea programada de OptiHelx está cambiando Windows. Espera a que termine.')), { statusCode: 409 });
  }

  const controller = new AbortController();
  const rec = {
    exclusive,
    controller,
    job: {
      id: randomUUID(), key, meta, modules, dryRun, mutates: exclusive, status: 'running',
      startedAt: Date.now(), finishedAt: null, progress: null, error: null, result: null,
      changes: 0, dropped: 0, log: [],
    },
  };
  records.set(key, rec);
  if (exclusive) persistRunning();
  publish(rec);

  if (timeoutMs) {
    rec.timer = setTimeout(() => {
      rec.timedOut = true;
      abort(rec);
    }, timeoutMs);
  }
  rec.done = settle(rec, run);
  return { job: rec.job, done: rec.done };
}

async function settle(rec, run) {
  const { job, controller } = rec;
  // Referencia compartida: collectFailures copia el contexto, no esto.
  const stats = { changes: 0, interrupted: false, ...(job.dryRun && { plan: [] }) };
  let result = null;
  let error = null;
  let failures = [];

  await jobContext.run({ signal: controller.signal, stats }, async () => {
    try {
      ({ result = null, failures } = await collectFailures(async () => run({
        signal: controller.signal,
        onOutput: (line) => appendLog(rec, line),
        onProgress: (p) => { job.progress = normalizeProgress(p); publish(rec); },
      })));
      if (failures.length) error = failureMessage(failures);
    } catch (err) {
      // Al cancelar solo cuenta lo que quedo mal, como un proceso que no se dejo detener.
      failures = err.failures ?? [];
      error = failures.length && controller.signal.aborted ? failureMessage(failures) : err.message;
    }
  });

  clearTimeout(rec.timer);
  clearTimeout(rec.stuckTimer);
  // Cancelar algo que ya habia terminado su trabajo no lo vuelve "cancelado".
  if (stats.interrupted) {
    if (rec.timedOut) error = t('Tiempo de espera agotado: se detuvo antes de terminar.');
    else if (!failures.length) error = null;
  }
  job.status = stats.interrupted && !rec.timedOut ? 'cancelled' : error ? 'error' : 'done';
  Object.assign(job, { error, result: result ?? null, changes: stats.changes, plan: stats.plan, progress: null, finishedAt: Date.now() });
  if (rec.exclusive) {
    releaseLock();
    persistRunning();
  }
  publish(rec);
  return job;
}

// Los bloqueos se sueltan cuando la tarea termina de verdad, no al pedir que pare:
// soltarlos antes dejaba arrancar otra encima de la que todavia estaba escribiendo.
function abort(rec) {
  rec.job.status = 'cancelling';
  clearTimeout(rec.timer); // el tope no convierte en error lo que cancelo el usuario
  rec.stuckTimer = setTimeout(() => {
    appendLog(rec, t('Windows todavía no responde a la cancelación. Se sigue esperando para no pisar lo que está haciendo.'), 'error');
  }, STUCK_NOTICE_MS);
  rec.stuckTimer.unref?.();
  publish(rec);
  rec.controller.abort();
}

/** Pide detener un trabajo. Sobre uno ya terminado no hace nada. */
export function cancelJob(id) {
  const rec = findRecord(id);
  if (!rec) return null;
  if (rec.job.status === 'running') abort(rec);
  return rec.job;
}

export function cancelAllJobs() {
  for (const rec of records.values()) if (rec.job.status === 'running') abort(rec);
}

export function resetJobsForTests() {
  records.clear();
  listeners.clear();
}
