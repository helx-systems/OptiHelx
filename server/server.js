import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { readFileSync, existsSync, writeFileSync, statSync, renameSync, rmSync } from 'fs';
import { join, dirname, resolve, basename } from 'path';
import { fileURLToPath } from 'url';
import {
  PROJECT_ROOT, MODULES, VALID_MODULES, VALID_TASKS, journalModules,
  validateModule, validateDate, validateTask, validateTime, validateFrequency,
  validateWeekdays, validateIntervalDays, validateBooleanField, validateIndexList,
  validateDays, validateMinRamMB, normalizeSchTaskStatus,
  findLatestReport, buildReportPath, safeHandler, loadItems, getScanTimeline, collectFailures, reportFailure,
  isCancelled, spawnCapture, errText, jobContext, failureMessage,
} from './lib/shared.js';
import {
  startJob, cancelJob, cancelAllJobs, getJob, listJobs, snapshotJobs, subscribeJobs, recoverInterruptedJobs,
} from './lib/jobs.js';
import { listAllChanges, findUndoable, undoChange } from './lib/changes.js';
import { findDrift, keepAsIs, reapply } from './lib/drift.js';
import { runCleanupScanNative, runCleanupActionNative } from './lib/cleanup.js';
import { runUpdatesScanNative, runUpdatesActionNative, markIgnored, setIgnored } from './lib/updates.js';
import { runStartupScanNative, runStartupActionNative } from './lib/startup.js';
import { runRamScanNative, runRamActionNative } from './lib/ram.js';
import { runNetworkScanNative, runNetworkActionNative } from './lib/network.js';
import { runServicesScanNative, runServicesActionNative } from './lib/services.js';
import { runPowerScanNative, runPowerActionNative } from './lib/power.js';
import { runAppsScanNative, runAppsActionNative } from './lib/apps.js';
import { runPrivacyScanNative, runPrivacyActionNative } from './lib/privacy.js';
import { quickOptimizeEnv, quickFixResult } from './lib/quickoptimize.js';
import { runGamingScanNative, runGamingActionNative } from './lib/gaming.js';
import { runIntegrityScanNative, runIntegrityActionNative } from './lib/integrity.js';
import { runContextMenuScanNative, runContextMenuActionNative } from './lib/contextmenu.js';
import { runOemDebloatScanNative, runOemDebloatActionNative } from './lib/oemdebloat.js';
import { runSearchIndexScanNative, runSearchIndexActionNative } from './lib/searchindex.js';
import { runSmartDiskScanNative, runSmartDiskActionNative } from './lib/smartdisk.js';
import { runShaderCacheScanNative, runShaderCacheActionNative } from './lib/shadercache.js';
import { getSystemTelemetry } from './lib/system.js';
import {
  RESTORE_TIMEOUT_MS, createRestorePoint, getRestorePoints, isProtectionOn, requireRestorePoint, validateRestoreDescription,
} from './lib/restore.js';
import { findLargeFiles, revealInExplorer } from './lib/largefiles.js';
import { calculateHealthScore } from './lib/healthscore.js';
import { runDevSpaceScanNative, runDevSpaceActionNative } from './lib/devspace.js';
import { isPlace } from './lib/places.js';
import { assertOffered } from './lib/selection.js';
import { checkUpdate, endedUpdate, installUpdate, VERSION } from './lib/appupdate.js';
import { followWindow, guessLanguage, isLanguage, reportLanguage, saveLanguage, startLanguage, translateItems } from './lib/language.js';
import { t } from '../locales/i18n.js';
import { generateSystemExport } from './lib/exportreport.js';
import {
  listScheduledProfiles,
  registerProfileSchedule,
  toggleProfileSchedule,
  deleteProfileSchedule,
  getScheduledHistory,
} from './lib/automation.js';

startLanguage();

const app = express();
app.disable('x-powered-by');

const PORT = process.env.PORT || 3001;

// ═══════════════════════════════════════════════════════
// Seguridad
// ═══════════════════════════════════════════════════════
// El backend escucha en 127.0.0.1, pero eso NO es una frontera de seguridad:
// cualquier pagina abierta en el navegador del usuario puede hacer fetch a
// localhost. Sin esta defensa, una web arbitraria dispara POST /api/action/*
// y mata procesos, desinstala apps o borra archivos.
//
// Se corto la dependencia `cors` a proposito: la app se sirve del mismo origen
// que su API, asi que no necesita headers CORS. Y `cors()` sin opciones emitia
// Access-Control-Allow-Origin: * en todas las rutas, incluidas las destructivas.
//
// La defensa son dos headers que el JS de una pagina NO puede falsificar ni
// omitir: `Origin` y `Sec-Fetch-Site`. Un programa si puede: contra eso esta KEY.
const ALLOWED_ORIGINS = new Set([
  `http://127.0.0.1:${PORT}`,
  `http://localhost:${PORT}`,
  // Vite, solo en desarrollo: en la app instalada seria cualquier cosa que use ese puerto.
  ...(process.env.NODE_ENV === 'production' ? [] : ['http://127.0.0.1:5173', 'http://localhost:5173']),
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);

// 127.0.0.1 lo comparten todas las sesiones de Windows: sin esta clave, que la ventana lleva en cada
// ruta (src-tauri/src/lib.rs), otro usuario del equipo podria dar ordenes a la app.
const KEY = process.env.OPTIHELX_KEY;
delete process.env.OPTIHELX_KEY;
app.use((req, res, next) => {
  if (!KEY || (req.method === 'GET' && ['/api/health', '/api/close-question'].includes(req.url))) return next();
  if (!req.url.startsWith(`/${KEY}/`)) return res.status(403).json({ error: t('Origen no permitido') });
  req.url = req.url.slice(KEY.length + 1);
  next();
});

// Con DNS rebinding una web ajena llega aca con su propio nombre en Host y el
// navegador la trata como mismo origen: podria leer reportes, archivos y trabajos.
// Se compara con el puerto que atendio la conexion, asi vale para cualquier PORT.
app.use((req, res, next) => {
  const { localPort } = req.socket;
  if (![`127.0.0.1:${localPort}`, `localhost:${localPort}`].includes(req.headers.host)) return res.status(403).json({ error: t('Host no permitido') });
  const origin = req.get('origin');
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  if (req.method === 'OPTIONS') {
    if (origin && ALLOWED_ORIGINS.has(origin)) {
      return res.sendStatus(204);
    }
    return res.status(403).end();
  }

  // Los GET de solo lectura no cambian estado; el navegador ya impide leer la
  // respuesta cross-origin sin CORS, que es justamente lo que ya no emitimos para origenes no autorizados.
  // Los de trabajos si se filtran: el stream retiene una conexion y hay tope.
  const site = req.get('sec-fetch-site');
  const path = req.path.toLowerCase(); // Express no distingue mayusculas
  if ((req.method === 'GET' || req.method === 'HEAD') && !path.startsWith('/api/jobs')) {
    // Aunque no lea la respuesta, otra web gastaria el cupo de peticiones: se corta antes
    // de los limitadores. Exportar desde Tauri es una navegacion: trae Referer, no Origin.
    const referer = req.get('referer') ?? '';
    const from = origin || (URL.canParse(referer) ? new URL(referer).origin : undefined); // URL.parse pide Node 22
    if (path.startsWith('/api') && site === 'cross-site' && !ALLOWED_ORIGINS.has(from)) return res.status(403).json({ error: t('Origen no permitido') });
    return next();
  }

  const isAllowedOrigin = origin && ALLOWED_ORIGINS.has(origin);
  const badOrigin = origin && !isAllowedOrigin;
  const crossSiteWithoutAllowedOrigin = !isAllowedOrigin && site && site !== 'same-origin' && site !== 'none';

  if (badOrigin || crossSiteWithoutAllowedOrigin) {
    console.warn(`[seguridad] ${req.method} ${req.path} rechazado (origin=${origin || '-'} sec-fetch-site=${site || '-'})`);
    return res.status(403).json({ error: t('Origen no permitido') });
  }
  next();
});

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      // Vite inyecta el CSS del bundle como <style> en dev; en produccion el bundle
      // esta compilado y no necesita inline styles.
      styleSrc: process.env.NODE_ENV === 'production'
        ? ["'self'"]
        : ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'none'"],
      // La app se sirve por http://127.0.0.1; forzar el upgrade a https no
      // aporta nada aca y solo puede romper la carga.
      upgradeInsecureRequests: null,
    },
  },
  // La app es local y se sirve por http; HSTS forzaria https y la romperia.
  hsts: false,
  crossOriginEmbedderPolicy: false,
  frameguard: { action: 'deny' },
}));
app.use((_req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), usb=()');
  next();
});

// ── Rate limiting ──
// El frontend dispara varios requests por vista, de ahi el global holgado.
// Los escaneos spawnean winget/pip/npm/choco; las acciones modifican el sistema.
const onLimit = (req, res, _next, options) => {
  console.warn(`[seguridad] rate limit excedido: ${req.method} ${req.baseUrl}${req.path}`);
  res.status(options.statusCode).json({ error: t('Demasiadas peticiones. Espera {retryMin} minutos e intenta de nuevo.', { retryMin: 15 }) });
};

const isTest = process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT !== undefined;

// Los trabajos llevan cupo propio, y cancelar el suyo: ni una ventana de mas que reintenta
// el stream ni los sondeos de Notify.ps1 pueden impedir detener algo.
app.use('/api/jobs', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 10000 : 1000,
  keyGenerator: (req) => (req.method === 'POST' ? 'cancelar' : 'leer'),
  handler: onLimit,
}));
app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 10000 : 1000,
  handler: onLimit,
  skip: (req) => /^\/(jobs|health|close-question)/i.test(req.path),
}));
app.use('/api/scan', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 10000 : 120,
  handler: onLimit,
}));
app.use(['/api/action', '/api/profiles', '/api/changes', '/api/restore', '/api/quick-optimize', '/api/update'], rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 10000 : 120,
  handler: onLimit,
  skip: (req) => req.method === 'GET',
}));

// ── Limitar tamanio del body JSON para mitigar DoS ──
app.use(express.json({ limit: '16kb' }));
app.use('/api', (req, _res, next) => { guessLanguage(req.get('accept-language')); next(); });

// ═══════════════════════════════════════════════════════
// GET /api/health — health check rapido
// GET /api/system/metrics — telemetría en tiempo real (CPU, RAM, Discos)
// ═══════════════════════════════════════════════════════
// `busy` lo lee la ventana de escritorio (src-tauri/src/lib.rs) antes de cerrarse. Con `version` y `window`, el actualizador (update.rs) sabe que la nueva abrio.
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', ts: Date.now(), busy: listJobs().some((j) => j.mutates && !j.finishedAt), version: VERSION, window: windows > 0 });
});

// Texto plano: lo muestra la ventana de escritorio al cerrarse con algo en curso.
app.get('/api/close-question', (_req, res) => {
  res.type('text').send(t('OptiHelx puede estar cambiando Windows en este momento. Si cierras ahora, la operación se corta a la mitad.\n\n¿Cerrar de todas formas?'));
});

app.put('/api/language', safeHandler((req, res) => {
  const lang = req.body?.language;
  if (!isLanguage(lang)) return res.status(400).json({ error: t('Ese idioma no existe') });
  saveLanguage(lang);
  res.json({ language: lang });
}));

app.get('/api/system/metrics', safeHandler(async (_req, res) => {
  const telemetry = await getSystemTelemetry();
  res.json(telemetry);
}));

// ═══════════════════════════════════════════════════════
// Trabajos (lib/jobs.js)
//
// Toda ruta que tarda responde 202 con el trabajo, o 409 con el que lo impide. El
// avance, la salida y el resultado llegan por un unico stream para toda la app:
//   snapshot  todos los trabajos con su bitacora; reconectar es volver a pedirlo
//   job       cambio de estado o avance de un trabajo
//   log       una linea nueva
// ═══════════════════════════════════════════════════════
// Las acciones no llevan tope: cada comando tiene el suyo y cortar el conjunto dejaba
// a medias una reparacion o la instalacion que siguiera en la lista. Se pueden cancelar.
const SCAN_TIMEOUT_MS = 30 * 60000;
const QUICK_TIMEOUT_MS = 150000;
const UPDATE_TIMEOUT_MS = 30 * 60000;

const launch = (res, spec) => {
  const { job } = startJob(spec);
  res.status(202).json({ job });
};

/**
 * Lo que cambia Windows. La simulacion dice ademas si se puede crear un punto de restauracion; al
 * aplicar con `restorePoint`, se crea antes, y si no se puede no se toca nada.
 */
const launchChange = (req, res, { dryRun, run, ...spec }) => {
  const restorePoint = validateBooleanField(req.body?.restorePoint ?? false, 'restorePoint');
  launch(res, {
    ...spec,
    dryRun,
    exclusive: !dryRun,
    run: async (io) => {
      if (dryRun) return { ...(await run(io)), canRestore: await isProtectionOn() };
      if (restorePoint) await requireRestorePoint(io.onOutput);
      return run(io);
    },
  });
};

// Un navegador no abre mas de 6 conexiones por origen: con mas streams que estos
// las demas peticiones de la app se quedarian esperando.
const MAX_STREAMS = 4;
let streams = 0;
let windows = 0; // los de la app instalada: una pestaña del navegador llega con otro origen

app.get('/api/jobs', (_req, res) => res.json({ jobs: listJobs() }));

app.get('/api/jobs/events', (req, res) => {
  if (streams >= MAX_STREAMS) return res.status(503).json({ error: t('Demasiadas ventanas abiertas') });
  followWindow(req.query.language);
  const fromApp = req.get('origin') === 'http://tauri.localhost' ? 1 : 0;
  streams++;
  windows += fromApp;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 1000\n\n');
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('snapshot', { jobs: snapshotJobs() });
  const unsubscribe = subscribeJobs(send);
  res.on('close', () => { unsubscribe(); streams--; windows -= fromApp; });
});

app.get('/api/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  return job ? res.json({ job }) : res.status(404).json({ error: t('Ese trabajo ya no existe') });
});

app.post('/api/jobs/:id/cancel', (req, res) => {
  const job = cancelJob(req.params.id);
  return job ? res.json({ job }) : res.status(404).json({ error: t('Ese trabajo ya no existe') });
});

// ═══════════════════════════════════════════════════════
// Puntos de Restauración de Windows
// ═══════════════════════════════════════════════════════
app.get('/api/restore/points', safeHandler(async (_req, res) => {
  const result = await getRestorePoints();
  if (!result.ok) return res.status(502).json({ error: result.error });
  res.json(result);
}));

app.post('/api/restore/create', safeHandler((req, res) => {
  const description = validateRestoreDescription(req.body?.description);
  launch(res, {
    key: 'restore',
    meta: { description },
    exclusive: true,
    timeoutMs: RESTORE_TIMEOUT_MS + 10000,
    run: async () => {
      const result = await createRestorePoint(description);
      if (!result.ok) throw new Error(result.error);
      return { description };
    },
  });
}));

// ═══════════════════════════════════════════════════════
// /api/update — la propia app: que version hay publicada, y bajarla y abrir su instalador
// ═══════════════════════════════════════════════════════
app.get('/api/update', safeHandler(async (_req, res) => res.json(await checkUpdate())));

app.post('/api/update', safeHandler(async (_req, res) => {
  const { latest, installer } = await checkUpdate();
  if (!installer) return res.status(409).json({ error: t('No hay una versión más nueva para instalar') });
  // El instalador cierra la app: no puede coincidir con algo que cambia Windows.
  launch(res, {
    key: 'app-update', meta: { version: latest }, exclusive: true, timeoutMs: UPDATE_TIMEOUT_MS,
    run: (io) => installUpdate(installer, io),
  });
}));

// ═══════════════════════════════════════════════════════
// GET /api/timeline — historial cronológico de escaneos
// ═══════════════════════════════════════════════════════
app.get('/api/timeline', safeHandler((_req, res) => {
  const timeline = getScanTimeline();
  res.json(timeline);
}));

// ═══════════════════════════════════════════════════════
// Buscador de Archivos Gigantes
// ═══════════════════════════════════════════════════════
/** Donde buscar: `home` y letras de unidad. */
function validatePlaces(value) {
  const places = Array.isArray(value) ? [...new Set(value.map(String))] : null;
  if (!places || !places.every(isPlace)) throw badRequest(t('places debe ser una lista con home o letras de unidad'));
  return places;
}

app.post('/api/large-files/search', safeHandler((req, res) => {
  const minSizeMB = Math.max(50, Math.min(10000, Number(req.body?.minSizeMB) || 250));
  const places = validatePlaces(req.body?.places ?? ['home']);
  if (!places.length) throw badRequest(t('Elige al menos un lugar donde buscar'));
  launch(res, {
    key: 'large-files',
    meta: { minSizeMB, places },
    timeoutMs: SCAN_TIMEOUT_MS,
    run: ({ onProgress }) => findLargeFiles(minSizeMB, onProgress, places),
  });
}));

app.post('/api/large-files/reveal', safeHandler(async (req, res) => {
  const filePath = req.body?.filePath;
  if (!filePath) return res.status(400).json({ error: t('Ruta de archivo no proporcionada') });
  await revealInExplorer(filePath);
  res.json({ ok: true });
}));

// ═══════════════════════════════════════════════════════
// MODULE_HANDLERS — mapa handlers scan/action
// ═══════════════════════════════════════════════════════
const SCAN_HANDLERS = {
  cleanup: runCleanupScanNative,
  updates: runUpdatesScanNative,
  startup: runStartupScanNative,
  ram: runRamScanNative,
  network: runNetworkScanNative,
  services: runServicesScanNative,
  power: runPowerScanNative,
  apps: runAppsScanNative,
  privacy: runPrivacyScanNative,
  gaming: runGamingScanNative,
  integrity: runIntegrityScanNative,
  contextmenu: runContextMenuScanNative,
  oemdebloat: runOemDebloatScanNative,
  searchindex: runSearchIndexScanNative,
  smartdisk: runSmartDiskScanNative,
  shadercache: runShaderCacheScanNative,
  devspace: runDevSpaceScanNative,
};

// Los que reciben algo antes de (onOutput, onProgress): cleanup(ageDays),
// ram(cleanMode, minMB), network(bufferbloat) y devspace(places; sin nada, los de la ultima vez).
const DEFAULT_SCAN_ARGS = { cleanup: [30], ram: ['soft', 50], network: [false], devspace: [undefined] };
// Despues de borrar basta con volver a medir lo que ya se conocia, sin recorrer los discos.
const RESYNC_ARGS = { ...DEFAULT_SCAN_ARGS, devspace: ['known'] };

// Su escaneo tarda minutos: despues de una accion lo decide el usuario.
const SLOW_RESCAN = new Set(['updates', 'integrity', 'network']);

/** Tras cambiar un modulo, vuelve a escanearlo para que reporte y lista digan la verdad. */
async function resyncModule(mod, onOutput) {
  // La accion ya termino: cancelar desde aca solo ahorra el reporte, no la vuelve cancelada.
  const { signal, ...store } = jobContext.getStore();
  const stale = () => onOutput(t('No se actualizó el reporte: vuelve a escanear el módulo.'));
  if (signal.aborted) return stale();
  if (SLOW_RESCAN.has(mod)) {
    onOutput(t('Vuelve a escanear el módulo para ver cómo quedó.'));
    return;
  }
  try {
    onOutput(t('Actualizando el reporte de {mod}...', { mod }));
    const failures = [];
    await jobContext.run({ ...store, signal, failures, stats: { changes: 0, interrupted: false } }, () => SCAN_HANDLERS[mod](...(RESYNC_ARGS[mod] ?? []), onOutput));
    if (failures.length) throw new Error(failureMessage(failures));
  } catch (err) {
    if (signal.aborted) stale();
    else onOutput(t('Los cambios se aplicaron, pero no se pudo actualizar el reporte: {message}', { message: err.message }));
  }
}
const ACTION_HANDLERS = {
  cleanup: runCleanupActionNative,
  updates: runUpdatesActionNative,
  startup: runStartupActionNative,
  ram: runRamActionNative,
  network: runNetworkActionNative,
  services: runServicesActionNative,
  power: runPowerActionNative,
  apps: runAppsActionNative,
  privacy: runPrivacyActionNative,
  gaming: runGamingActionNative,
  integrity: runIntegrityActionNative,
  contextmenu: runContextMenuActionNative,
  oemdebloat: runOemDebloatActionNative,
  searchindex: runSearchIndexActionNative,
  smartdisk: runSmartDiskActionNative,
  shadercache: runShaderCacheActionNative,
  devspace: runDevSpaceActionNative,
};

import { getConsolidatedStatus } from './lib/status.js';
import { PROFILES, getProfiles, applyProfile } from './lib/profiles.js';

app.get('/api/status', safeHandler((_req, res) => {
  res.json(getConsolidatedStatus());
}));

app.get('/api/profiles', safeHandler((_req, res) => {
  res.json({ profiles: getProfiles() });
}));

app.post('/api/profiles/:id/apply', safeHandler((req, res) => {
  const profile = PROFILES.find((p) => p.id === req.params.id);
  if (!profile) return res.status(404).json({ error: t('Ese perfil no existe') });
  const dryRun = validateBooleanField(req.body?.dryRun ?? false, 'dryRun');
  const modules = profile.steps.map((s) => s.module);
  launchChange(req, res, {
    key: 'profile',
    meta: { profileId: profile.id, name: profile.name },
    dryRun,
    modules,
    run: async ({ onOutput, onProgress }) => {
      const { results } = await applyProfile(profile.id, { dryRun }, onOutput, onProgress);
      if (!dryRun) for (const m of modules) await resyncModule(m, onOutput);
      return { results: results.map(({ module, ok, error }) => ({ module, ok, error })) };
    },
  });
}));

app.get('/api/system/export', safeHandler(async (req, res) => {
  const format = req.query.format === 'json' ? 'json' : 'markdown';
  const status = getConsolidatedStatus();
  const content = await generateSystemExport(status, format);
  const dateStr = new Date().toISOString().slice(0, 10);

  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="d1-system-report-${dateStr}.json"`);
  } else {
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="d1-system-report-${dateStr}.md"`);
  }
  res.send(content);
}));

// ═══════════════════════════════════════════════════════
// GET /api/health-score & POST /api/quick-optimize
// ═══════════════════════════════════════════════════════
app.get('/api/health-score', safeHandler(async (_req, res) => {
  const status = getConsolidatedStatus();
  const telemetry = await getSystemTelemetry();
  const health = calculateHealthScore(status, telemetry);
  res.json({
    ...health,
    timestamp: new Date().toISOString(),
  });
}));

app.post('/api/quick-optimize', rateLimit({
  windowMs: 15 * 60 * 1000, max: 20, handler: onLimit,
}), safeHandler((req, res) => {
  const dryRun = validateBooleanField(req.body?.dryRun ?? false, 'dryRun');
  const rawActions = req.body?.actions;
  if (rawActions !== undefined && !Array.isArray(rawActions)) {
    const err = new Error(t('El campo actions debe ser una lista.'));
    err.statusCode = 400;
    throw err;
  }
  const actions = Array.isArray(rawActions) ? rawActions.map(String) : ['cleanup', 'privacy', 'gaming'];

  const fixes = calculateHealthScore(getConsolidatedStatus()).quickFixes
    .filter((f) => actions.includes(f.id) && ACTION_HANDLERS[f.module]);
  if (fixes.length === 0) return res.status(400).json({ error: t('No hay optimizaciones pendientes para aplicar') });

  launchChange(req, res, {
    key: 'optimize',
    dryRun,
    modules: fixes.map((f) => f.module),
    run: async ({ onOutput, onProgress }) => {
      const results = [];
      for (const [i, fix] of fixes.entries()) {
        if (isCancelled()) break;
        onProgress({ current: i + 1, total: fixes.length, module: fix.module });
        onOutput(`${fix.title}...`);
        try {
          const { failures } = await collectFailures(
            () => ACTION_HANDLERS[fix.module](quickOptimizeEnv(fix.module, dryRun), onOutput),
          );
          if (!dryRun) await resyncModule(fix.module, onOutput);
          results.push(quickFixResult(fix, failures));
        } catch (err) {
          reportFailure(`${fix.title}: ${err.message}`);
          results.push({ id: fix.id, module: fix.module, success: false, error: err.message });
        }
      }
      return { results };
    },
  });
}));

// ═══════════════════════════════════════════════════════
// GET /api/reports/:module/latest
// GET /api/reports/:module/:date
// ═══════════════════════════════════════════════════════
app.get('/api/reports/:module/latest', safeHandler((req, res) => {
  const mod = validateModule(req.params.module);
  const reportPath = findLatestReport(mod.dir, mod.reportPrefix);
  if (!reportPath) return res.status(404).json({ error: t('No hay reportes disponibles') });

  const content = readFileSync(reportPath, 'utf-8');
  const dateMatch = reportPath.match(/(\d{4}-\d{2}-\d{2})/);
  res.json({ module: req.params.module, date: dateMatch ? dateMatch[0] : null, language: reportLanguage(content), content });
}));

// ═══════════════════════════════════════════════════════
// GET  /api/changes            — diario de todo lo que la app cambio
// POST /api/changes/:module/:id/undo — revertir un cambio
// GET  /api/changes/drift      — ajustes aplicados que ya no estan como quedaron
// POST /api/changes/reapply    — volver a aplicar los que se elijan de esa lista
// POST /api/changes/:module/:id/keep — dejar uno como esta y no avisar mas
// ═══════════════════════════════════════════════════════
app.get('/api/changes', safeHandler((_req, res) => {
  res.json(listAllChanges());
}));

app.get('/api/changes/drift', safeHandler(async (_req, res) => {
  res.json(await findDrift());
}));

app.post('/api/changes/reapply', safeHandler(async (req, res) => {
  const dryRun = validateBooleanField(req.body?.dryRun ?? false, 'dryRun');
  const keys = req.body?.items;
  if (!Array.isArray(keys) || !keys.length || !keys.every((k) => typeof k === 'string')) return res.status(400).json({ error: t('El campo items debe ser una lista.') });
  const items = (await findDrift()).items.filter((i) => keys.includes(i.key));
  if (!items.length) return res.status(409).json({ error: t('Esos ajustes ya están como los dejaste.') });
  const modules = [...new Set(items.map((i) => i.module))];
  launchChange(req, res, {
    key: 'reapply',
    dryRun,
    modules,
    run: async ({ onOutput, onProgress }) => {
      await reapply(items, dryRun, onOutput, onProgress);
      if (!dryRun) for (const m of modules) await resyncModule(m, onOutput);
    },
  });
}));

/** El cambio que nombra la ruta, ya validado. */
const changeParams = ({ params }) => {
  if (!journalModules().includes(params.module)) validateModule(params.module);
  const id = Number(params.id);
  if (!Number.isInteger(id) || id < 0) throw Object.assign(new Error(t('id de cambio invalido')), { statusCode: 400 });
  return { module: params.module, id };
};

app.post('/api/changes/:module/:id/keep', safeHandler((req, res) => {
  const { module, id } = changeParams(req);
  keepAsIs(module, id);
  res.json({ ok: true });
}));

app.post('/api/changes/:module/:id/undo', safeHandler((req, res) => {
  const { module, id } = changeParams(req);
  const change = findUndoable(module, id);
  launch(res, {
    key: `undo:${module}`,
    meta: { changeId: id, action: change.action },
    modules: [module],
    exclusive: true,
    run: async ({ onOutput }) => {
      await undoChange(module, id);
      if (MODULES[module]) await resyncModule(module, onOutput);
    },
  });
}));

// Elementos seleccionables del ultimo escaneo, ya estructurados.
//
// Va ANTES de /:date a proposito: Express matchea en orden y 'items' seria
// capturado como fecha (y rechazado por validateDate) si fuera despues.
app.get('/api/reports/:module/items', safeHandler((req, res) => {
  const mod = validateModule(req.params.module);
  const saved = loadItems(req.params.module);
  const items = saved && req.params.module === 'updates' ? markIgnored(saved) : saved;
  if (!items) {
    return res.status(404).json({ error: t('Este modulo no tiene elementos seleccionables o no se ha escaneado') });
  }
  // Los escribe el mismo escaneo que el reporte.
  const reportPath = findLatestReport(mod.dir, mod.reportPrefix);
  const writtenIn = reportPath && reportLanguage(readFileSync(reportPath, 'utf-8'));
  res.json({ module: req.params.module, items: translateItems(req.params.module, items, writtenIn) });
}));

// Dejar de ofrecer una actualizacion, o volver a ofrecerla.
app.put('/api/updates/ignored', safeHandler((req, res) => {
  const { id } = req.body ?? {};
  const ignored = validateBooleanField(req.body?.ignored, 'ignored');
  if (typeof id !== 'string') return res.status(400).json({ error: t('id debe ser un texto') });
  if (!(loadItems('updates') ?? []).some((it) => it.id === id)) return res.status(404).json({ error: t('Esa actualización no está en el último escaneo') });
  setIgnored(id, ignored);
  res.json({ ok: true });
}));

app.get('/api/reports/:module/:date', safeHandler((req, res) => {
  const mod = validateModule(req.params.module);
  const date = validateDate(req.params.date);

  const reportPath = buildReportPath(mod.dir, mod.reportPrefix, date);
  if (!reportPath) return res.status(404).json({ error: t('No existe reporte para esa fecha') });

  const content = readFileSync(reportPath, 'utf-8');
  res.json({ module: req.params.module, date, content });
}));

// ═══════════════════════════════════════════════════════
// POST /api/scan-all      — escanea los modulos pedidos, uno tras otro
// POST /api/scan/:module  — escanea un modulo
// ═══════════════════════════════════════════════════════
const scanJob = (module, args, meta, options) => ({
  key: `scan:${module}`,
  meta,
  modules: [module],
  timeoutMs: SCAN_TIMEOUT_MS,
  run: ({ onOutput, onProgress }) => SCAN_HANDLERS[module](...args, onOutput, onProgress, options),
});

app.post('/api/scan-all', safeHandler((req, res) => {
  const raw = req.body?.modules ?? VALID_MODULES;
  if (!Array.isArray(raw) || raw.length === 0) {
    const err = new Error(t('modules debe ser una lista con al menos un modulo'));
    err.statusCode = 400;
    throw err;
  }
  const modules = [...new Set(raw.map(String))];
  modules.forEach(validateModule);

  // No ocupa modulos: los ocupa cada `scan:<modulo>` mientras le toca.
  launch(res, {
    key: 'scan-all',
    run: async ({ onOutput, onProgress, signal }) => {
      const errors = {};
      for (const [i, module] of modules.entries()) {
        if (isCancelled()) break;
        onProgress({ current: i + 1, total: modules.length, module });
        try {
          const options = module === 'integrity' ? { skipSfc: true } : undefined;
          const child = startJob(scanJob(module, DEFAULT_SCAN_ARGS[module] ?? [], { parent: 'scan-all' }, options));
          const stop = () => cancelJob(child.job.id);
          signal.addEventListener('abort', stop, { once: true });
          const { status, error } = await child.done;
          signal.removeEventListener('abort', stop);
          if (!isCancelled() && status !== 'done') errors[module] = error ?? t('Escaneo cancelado');
        } catch (err) {
          if (err.statusCode !== 409) throw err;
          errors[module] = t('Omitido: el módulo está ocupado con otra operación');
        }
        if (errors[module]) {
          onOutput(`${module}: ${errors[module]}`);
          reportFailure(module);
        }
      }
      return { errors };
    },
  });
}));

app.post('/api/scan/:module', safeHandler((req, res) => {
  validateModule(req.params.module);
  let extraArgs = [];

  if (req.params.module === 'cleanup') {
    const ageDays = req.body?.downloadsAgeDays !== undefined
      ? validateDays(req.body.downloadsAgeDays)
      : 30;
    extraArgs = [ageDays];
  }

  if (req.params.module === 'network') {
    // El test de saturacion no modifica nada, pero ocupa el enlace unos
    // segundos: va apagado por defecto y el frontend avisa antes.
    extraArgs = [validateBooleanField(req.body?.bufferbloat ?? false, 'bufferbloat')];
  }

  if (req.params.module === 'ram') {
    const cleanMode = req.body?.cleanMode === 'deep' ? 'deep' : 'soft';
    const minMB = req.body?.minRamMB !== undefined
      ? validateMinRamMB(req.body.minRamMB)
      : (cleanMode === 'deep' ? 10 : 50);
    extraArgs = [cleanMode, minMB];
  }

  if (req.params.module === 'devspace') {
    extraArgs = [req.body?.places === undefined ? undefined : validatePlaces(req.body.places)];
  }

  launch(res, scanJob(req.params.module, extraArgs));
}));

// ═══════════════════════════════════════════════════════
// POST /api/action/:module — aplica (o simula) lo seleccionado
// ═══════════════════════════════════════════════════════
const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });

// Listas de ids que elige el usuario: a que variables van y que forma tienen. Son
// identificadores y no posiciones, porque la lista puede cambiar entre el escaneo y el
// clic. Que el id este en el ultimo escaneo lo comprueba assertOffered.
// Nombres reales llevan de todo: `Intel(R) TPM`, `ARP\Machine\X64\{GUID}`, `Notepad++`.
const LISTED_NAME = /^[^\r\n,|"]{1,256}$/;
const NAME = /^[A-Za-z0-9_.\-$ ]{1,256}$/;
const PATH_ID = /^[^\r\n]{1,512}$/;
// `|` separa donde el nombre puede llevar comas (valores del registro).
const PIPED_ID = /^[^\r\n|]{1,512}$/;
const ID_FIELDS = {
  programs: { env: ['OPTIMIZE_PROGRAMS'], sep: '|', valid: PIPED_ID },
  tasks: { env: ['OPTIMIZE_TASKS'], sep: '|', valid: PIPED_ID },
  enablePrograms: { env: ['ENABLE_PROGRAMS'], sep: '|', valid: PIPED_ID },
  enableTasks: { env: ['ENABLE_TASKS'], sep: '|', valid: PIPED_ID },
  services: { env: ['OPTIMIZE_SERVICES', 'SERVICES'], valid: LISTED_NAME },
  settings: { env: ['SETTINGS'], valid: NAME },
  actions: { env: ['ACTIONS'], valid: NAME },
  // Un nombre de handler puede llevar comas: la lista llega como arreglo y asi se conserva.
  handlers: { env: ['HANDLERS'], valid: PATH_ID, keepArray: true },
  caches: { env: ['CACHES'], valid: NAME },
  builds: { env: ['BUILDS'], module: 'devspace', valid: PATH_ID, keepArray: true },
  disks: { env: ['DISKS'], valid: /^[A-Za-z]:?$/ },
  apps: { env: ['OPTIMIZE_APPS', 'APPS'], valid: LISTED_NAME },
  cleanCategories: {
    env: ['CLEAN_CATEGORIES'],
    module: 'cleanup',
    valid: /^(temp|windowsUpdate|crashDumps|devCache|shaderCache|browserCache|cache|thumbnails|recycle(:[A-Za-z]:)?|downloads)$/,
  },
  packages: { env: ['PACKAGES'], module: 'updates', valid: PATH_ID },
  items: { env: ['ITEMS'], module: 'updates', valid: PATH_ID },
};
// Posiciones dentro del ultimo reporte.
const INDEX_FIELDS = {
  processes: ['OPTIMIZE_PROCESSES'],
  unknownProcesses: ['UNKNOWN_PROCESSES'],
  riskyProcesses: ['RISKY_PROCESSES'],
  privacy: ['OPTIMIZE_PRIVACY', 'PRIVACY'],
};

app.post('/api/action/:module', safeHandler((req, res) => {
  validateModule(req.params.module);
  // El guard `if (!mod.action)` que estaba aca leia metadata de los .ps1, que
  // ya no existen. La comprobacion real es ACTION_HANDLERS, mas abajo.

  const envVars = {};

  // Se elimino `autoConfirm`: el backend lo validaba y lo traducia a
  // AUTO_CONFIRM, pero ningun modulo lo leia nunca. Era una confirmacion
  // decorativa. El gate real es la seleccion explicita del usuario, validada
  // mas abajo: una accion destructiva sin nada seleccionado se rechaza.

  // Simulacion: corre la accion sin tocar nada y reporta exactamente que
  // HARIA. Alimenta la vista previa antes de confirmar.
  if (validateBooleanField(req.body?.dryRun ?? false, 'dryRun')) {
    envVars.DRY_RUN = 'true';
  }

  // ── Validacion estricta de body params ──
  for (const [field, { env, module: only, sep = ',', valid, keepArray }] of Object.entries(ID_FIELDS)) {
    const value = req.body?.[field];
    if (value === undefined || (only && only !== req.params.module)) continue;
    const picked = (Array.isArray(value) ? value : String(value || '').split(sep)).map((s) => String(s).trim()).filter(Boolean);
    const bad = picked.filter((id) => !valid.test(id));
    if (bad.length > 0) throw badRequest(t('{field}: valores invalidos: {bad}', { field, bad: bad.slice(0, 3).join(', ') }));
    const unique = [...new Set(picked)];
    for (const name of env) envVars[name] = keepArray && Array.isArray(value) && unique.length ? unique : unique.join(sep);
  }
  for (const [field, env] of Object.entries(INDEX_FIELDS)) {
    if (req.body?.[field] === undefined) continue;
    for (const name of env) envVars[name] = validateIndexList(req.body[field], field);
  }

  // Un solo plan: no es una lista.
  if (req.params.module === 'power' && req.body?.planGuid !== undefined) {
    const guid = String(req.body.planGuid || '').trim();
    if (!/^[\da-fA-F]{8}(-[\da-fA-F]{4}){3}-[\da-fA-F]{12}$/.test(guid)) throw badRequest(t('planGuid debe ser un GUID valido'));
    envVars.PLAN_GUID = guid;
  }
  // Modo de oemdebloat
  if (req.body?.mode !== undefined) {
    const mode = String(req.body.mode).trim().toLowerCase();
    if (mode !== 'demand' && mode !== 'disable') throw badRequest(t('mode: debe ser demand o disable'));
    envVars.MODE = mode;
  }
  if (req.params.module === 'cleanup' && req.body?.downloadsAgeDays !== undefined) {
    envVars.DOWNLOADS_AGE_DAYS = String(validateDays(req.body.downloadsAgeDays));
  }
  if (req.params.module === 'ram') {
    if (req.body?.minRamMB !== undefined) envVars.MIN_RAM_MB = String(validateMinRamMB(req.body.minRamMB));
    if (req.body?.cleanMode !== undefined) envVars.CLEAN_MODE = req.body.cleanMode === 'deep' ? 'deep' : 'soft';
    if (req.body?.globalOptimize === true || req.body?.flushMemory === true) envVars.GLOBAL_OPTIMIZE = 'true';
  }

  // Estos modulos solo actuan sobre lo que el usuario selecciono. Una peticion
  // sin seleccion no es un no-op inofensivo: es la firma de una llamada que no
  // vino del frontend. Se rechaza en vez de ejecutarse en vacio.
  const SELECTION_FIELDS = {
    cleanup: ['CLEAN_CATEGORIES'],
    startup: ['OPTIMIZE_PROGRAMS', 'OPTIMIZE_TASKS', 'ENABLE_PROGRAMS', 'ENABLE_TASKS'],
    ram: ['OPTIMIZE_PROCESSES', 'UNKNOWN_PROCESSES', 'RISKY_PROCESSES', 'GLOBAL_OPTIMIZE'],
    services: ['OPTIMIZE_SERVICES', 'SERVICES'],
    apps: ['OPTIMIZE_APPS', 'APPS'],
    privacy: ['OPTIMIZE_PRIVACY', 'PRIVACY', 'SETTINGS', 'ITEMS'],
    power: ['PLAN_GUID'],
    gaming: ['SETTINGS'],
    integrity: ['ACTIONS'],
    contextmenu: ['HANDLERS'],
    oemdebloat: ['SERVICES', 'OPTIMIZE_SERVICES'],
    searchindex: ['SETTINGS'],
    smartdisk: ['ACTIONS', 'DISKS'],
    shadercache: ['CACHES'],
    devspace: ['CACHES', 'BUILDS'],
    updates: ['PACKAGES', 'ITEMS'],
  };
  const required = SELECTION_FIELDS[req.params.module];
  if (required && !required.some((k) => envVars[k])) throw badRequest(t('La accion requiere al menos un elemento seleccionado'));

  const { module } = req.params;
  assertOffered(module, envVars);
  const dryRun = envVars.DRY_RUN === 'true';
  launchChange(req, res, {
    key: `action:${module}`,
    dryRun,
    modules: [module],
    run: async ({ onOutput, onProgress }) => {
      await ACTION_HANDLERS[module](envVars, onOutput, onProgress);
      if (!dryRun) await resyncModule(module, onOutput);
    },
  });
}));

// ═══════════════════════════════════════════════════════
// GET /api/scheduler — estado de tareas programadas
// ═══════════════════════════════════════════════════════
app.get('/api/scheduler', safeHandler(async (_req, res) => {
  const { code, stdout: output } = await spawnCapture('schtasks.exe', ['/Query', '/FO', 'CSV', '/NH']);
  if (code !== 0) return res.status(500).json({ error: t('Error al consultar tareas programadas') });

  const tasks = {};
  const lines = output.trim().split(/\r?\n/);

  for (const line of lines) {
    // Split CSV respetando campos entrecomillados que pueden contener comas
    const cols = [];
    let current = '';
    let inQuotes = false;
    for (const ch of line) {
      if (ch === '"') { inQuotes = !inQuotes; continue; }
      if (ch === ',' && !inQuotes) { cols.push(current); current = ''; continue; }
      current += ch;
    }
    cols.push(current);
    if (cols.length < 3) continue;

    const name = cols[0].trim().replace(/^\\/, '');
    if (!VALID_TASKS.includes(name)) continue;

    const nextRun = cols[1].trim() || 'N/A';
    const status = normalizeSchTaskStatus(cols[2]);
    const schedule = cols[3] ? cols[3].trim() : '';

    tasks[name] = { name, nextRun, status, schedule };
  }

  // Tareas en whitelist que no aparecieron en schtasks
  for (const tn of VALID_TASKS) {
    if (!tasks[tn]) {
      tasks[tn] = { name: tn, nextRun: 'N/A', status: 'Not Found', schedule: '' };
    }
  }

  res.json({ tasks: Object.values(tasks) });
}));

// Cambios al Programador de tareas: un trabajo por tarea.
const launchSchedule = (res, task, meta, run) => launch(res, {
  key: `schedule:${task}`, meta, timeoutMs: QUICK_TIMEOUT_MS, run,
});

async function schtasks(args) {
  const r = await spawnCapture('schtasks.exe', args);
  if (r.code !== 0) throw new Error(errText(r) || t('Windows rechazó el cambio en el Programador de tareas'));
}

// ═══════════════════════════════════════════════════════
// POST /api/scheduler/:task/toggle — enable/disable
// ═══════════════════════════════════════════════════════
app.post('/api/scheduler/:task/toggle', safeHandler((req, res) => {
  const task = validateTask(req.params.task);
  const enable = validateBooleanField(req.body?.enable ?? false, 'enable');
  const action = enable ? 'ENABLE' : 'DISABLE';

  launchSchedule(res, task, { enable }, () => schtasks(['/Change', '/TN', task, `/${action}`]));
}));

// ═══════════════════════════════════════════════════════
// POST /api/scheduler/:task/reschedule — cambiar dia/hora/frecuencia
//
// schtasks /Change NO permite cambiar /SC, /D ni /MO (frecuencia/dias) —
// solo /Create lo permite, por lo que esto recrea la tarea con /F (force
// overwrite) preservando el mismo /TN.
//
// El /TR apunta a un unico scripts/Notify.ps1 parametrizado por modulo. Antes
// usaba mod.notifyScript, que solo estaba declarado para updates y cleanup:
// para los otros 7 modulos join(dir, undefined) tiraba TypeError y la ruta
// respondia 500. El modulo sale de la whitelist, nunca de input del usuario.
// ═══════════════════════════════════════════════════════
app.post('/api/scheduler/:task/reschedule', safeHandler((req, res) => {
  const task = validateTask(req.params.task);
  const moduleKey = VALID_MODULES.find((k) => MODULES[k].taskName === task);
  const frequency = validateFrequency(req.body?.frequency);
  const time = validateTime(req.body?.time);

  // PROJECT_ROOT sale de OPTIMIZADOR_DATA_DIR, que en el paquete apunta a
  // %APPDATA% (ruta con espacios). Sin las comillas, schtasks corta el -File
  // en el primer espacio.
  //
  // `-Port` va explicito: el server puede escuchar en otro puerto via la
  // variable PORT, y Notify.ps1 por si solo asumiria 3001 y sondearia un
  // backend que no existe.
  //
  // Alias cortos (-ep/-nop/-w) en vez de los nombres completos: el /TR de
  // schtasks tiene un limite duro de 261 caracteres y la ruta puede ser larga
  // (la de un usuario con nombre largo). Ahorran ~30.
  // La carpeta de scripts no es la de datos: la indica la ventana de escritorio.
  // El fallback cubre correr el server suelto.
  const scriptsDir = process.env.OPTIMIZADOR_SCRIPTS_DIR || join(PROJECT_ROOT, 'scripts');
  const notifyPath = join(scriptsDir, 'Notify.ps1');
  const trCommand = `powershell.exe -ep Bypass -nop -w Hidden -File "${notifyPath}" -Module ${moduleKey} -Port ${PORT}`;

  const TR_MAX = 261;
  if (trCommand.length > TR_MAX) {
    const err = new Error(
      t('La ruta de instalacion es demasiado larga para el Programador de tareas de Windows ')
      + t('({length} de {TR_MAX} caracteres). Instala Optimizador en una ruta mas corta.', { length: trCommand.length, TR_MAX }),
    );
    err.statusCode = 400;
    throw err;
  }

  const args = [
    '/Create', '/F',
    '/TN', task,
    '/TR', trCommand,
    '/SC', frequency === 'daily' ? 'DAILY' : 'WEEKLY',
    '/ST', time,
  ];

  if (frequency === 'weekly') {
    args.push('/D', validateWeekdays(req.body?.days));
  } else if (req.body?.intervalDays !== undefined) {
    const intervalDays = validateIntervalDays(req.body.intervalDays);
    if (intervalDays > 1) args.push('/MO', String(intervalDays));
  }

  launchSchedule(res, task, { frequency, time }, () => schtasks(args));
}));

// ═══════════════════════════════════════════════════════
// Automatización de Perfiles (server/lib/automation.js)
// ═══════════════════════════════════════════════════════
app.get('/api/scheduler/profiles', safeHandler(async (_req, res) => {
  const profiles = await listScheduledProfiles();
  res.json({ profiles });
}));

app.post('/api/scheduler/profiles', safeHandler(async (req, res) => {
  // scriptsDir nunca sale del cliente: termina en el comando de la tarea programada.
  const { profileId, frequency, time, days, intervalDays, dryRun } = req.body ?? {};
  const spec = { profileId, frequency, time, days, intervalDays, port: PORT };
  // La simulacion valida todo sin lanzar nada: sus 400 salen antes de crear el trabajo.
  const preview = await registerProfileSchedule({ ...spec, dryRun: true });
  if (dryRun === true) return res.json(preview);
  launchSchedule(res, preview.taskName, { profileId, time: preview.time }, () => registerProfileSchedule(spec));
}));

app.post('/api/scheduler/profiles/:taskName/toggle', safeHandler(async (req, res) => {
  const enable = validateBooleanField(req.body?.enable ?? false, 'enable');
  const preview = await toggleProfileSchedule(req.params.taskName, enable, { dryRun: true });
  if (req.body?.dryRun === true) return res.json(preview);
  launchSchedule(res, preview.taskName, { enable }, () => toggleProfileSchedule(preview.taskName, enable));
}));

app.delete('/api/scheduler/profiles/:taskName', safeHandler(async (req, res) => {
  const preview = await deleteProfileSchedule(req.params.taskName, { dryRun: true });
  if (req.query?.dryRun === 'true') return res.json(preview);
  launchSchedule(res, preview.taskName, { remove: true }, () => deleteProfileSchedule(preview.taskName));
}));

app.get('/api/scheduler/history', safeHandler((req, res) => {
  const limit = Math.min(Math.max(1, parseInt(req.query.limit, 10) || 50), 200);
  const history = getScheduledHistory({ limit });
  res.json({ history });
}));

// ═══════════════════════════════════════════════════════
// GET  /api/logs/:module  — ultimas 100 lineas del log de accion
// DELETE /api/logs/:module — vaciar/rotar log de accion
// ═══════════════════════════════════════════════════════

/**
 * Lee las ultimas N lineas de un archivo sin cargarlo completo en memoria.
 * Usa un buffer deslizante de N lineas.
 */
function readLastLines(filePath, maxLines = 100) {
  try {
    const content = readFileSync(filePath, 'utf-8');
    const lines = content.split(/\r?\n/);
    return lines.slice(-maxLines);
  } catch {
    return [];
  }
}

app.get('/api/logs/:module', safeHandler((req, res) => {
  const mod = validateModule(req.params.module);

  const reportsDir = resolve(mod.dir, 'reports');
  const safeFileName = basename(mod.logFile);
  const logPath = resolve(reportsDir, safeFileName);
  if (!logPath.startsWith(reportsDir) || !existsSync(logPath)) {
    return res.json({ module: req.params.module, lines: [], size: 0, path: logPath });
  }

  const lines = readLastLines(logPath, 100);
  const size = statSync(logPath).size;

  res.json({ module: req.params.module, lines, size, path: logPath });
}));

app.delete('/api/logs/:module', safeHandler((req, res) => {
  const mod = validateModule(req.params.module);

  const reportsDir = resolve(mod.dir, 'reports');
  const safeFileName = basename(mod.logFile);
  const logPath = resolve(reportsDir, safeFileName);
  if (!logPath.startsWith(reportsDir) || !existsSync(logPath)) {
    return res.json({ module: req.params.module, action: 'nothing-to-clear', path: logPath });
  }

  const rotate = req.query?.rotate === 'true' || req.body?.rotate === true;

  if (rotate) {
    // Rotar: renombrar a .1.bak y crear nuevo vacio
    const bakPath = logPath.replace(/\.txt$/, '.1.bak.txt');
    renameSync(logPath, bakPath); // si falla, el registro queda como estaba
    writeFileSync(logPath, '', 'utf-8');
    res.json({ module: req.params.module, action: 'rotated', backup: bakPath });
  } else {
    // Truncar a vacio
    writeFileSync(logPath, '', 'utf-8');
    res.json({ module: req.params.module, action: 'cleared' });
  }
}));

// ═══════════════════════════════════════════════════════
// Frontend estatico (build de produccion, si se abre en el navegador)
// ponytail: solo se activa si frontend/dist existe; en dev se usa el proxy de Vite
// ═══════════════════════════════════════════════════════
app.get('/llms.txt', (_req, res) => {
  const p = join(PROJECT_ROOT, 'llms.txt');
  if (existsSync(p)) return res.type('text/plain; charset=utf-8').sendFile(p);
  res.status(404).send('Not found');
});

const FRONTEND_DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'frontend', 'dist');
if (existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(join(FRONTEND_DIST, 'index.html')));
}

// ═══════════════════════════════════════════════════════
// Global error handler — sin leak de informacion
// ═══════════════════════════════════════════════════════
app.use((err, _req, res, _next) => {
  // Solo loguea internamente; NUNCA envia stack al cliente
  console.error(`[${new Date().toISOString()}] Error: ${err.message}`);
  const statusCode = err.statusCode || 500;
  const message = statusCode === 500 ? t('Error interno del servidor')
    : err.type === 'entity.parse.failed' ? t('El cuerpo de la petición no es JSON válido') : err.message;
  res.status(statusCode).json({ error: message, ...(err.job ? { job: err.job } : {}) });
});

// ═══════════════════════════════════════════════════════
// Start — BIND SOLO A LOCALHOST
// ═══════════════════════════════════════════════════════
const HOST = '127.0.0.1'; // Previene exposicion a LAN / internet

export { app, SCAN_HANDLERS, ACTION_HANDLERS };
export let serverInstance = null;

export function stopServer() {
  cancelAllJobs();
  if (serverInstance) {
    serverInstance.close();
    serverInstance.closeAllConnections();
    serverInstance = null;
  }
}

if (process.env.CLI_MODE !== 'true') {
  serverInstance = app.listen(PORT, HOST, () => {
    // Para las tareas programadas (scripts/Notify.ps1): en los datos del usuario, que otro no puede leer.
    const keyFile = join(PROJECT_ROOT, 'session.key');
    if (KEY) writeFileSync(keyFile, KEY); else rmSync(keyFile, { force: true });
    recoverInterruptedJobs(endedUpdate());
    console.log(`OptiHelx Automation Server en http://${HOST}:${PORT}`);
    console.log(`Root: ${PROJECT_ROOT}`);
    console.log(`Modulos: ${VALID_MODULES.join(', ')}`);
    console.log('Aceptando conexiones solo de localhost');
  });

  serverInstance.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`El puerto ${PORT} ya esta en uso: probablemente OptiHelx ya esta abierto.`);
    } else {
      console.error(`Error del servidor: ${err.message}`);
    }
    process.exit(1);
  });
}
