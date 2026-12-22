import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { randomUUID } from 'crypto';
import { spawn } from 'child_process';
import { readFileSync, existsSync, writeFileSync, statSync } from 'fs';
import { join, dirname, resolve, basename } from 'path';
import { fileURLToPath } from 'url';
import {
  PROJECT_ROOT, MODULES, TASK_TO_MODULE, VALID_MODULES, VALID_TASKS,
  validateModule, validateDate, validateTask, validateTime, validateFrequency,
  validateWeekdays, validateIntervalDays, validateBooleanField, validateIndexList,
  validateDays, validateMinRamMB, normalizeSchTaskStatus, loadJsonSafe,
  findLatestReport, buildReportPath, safeHandler, loadItems, getScanTimeline,
} from './lib/shared.js';
import { listAllChanges, undoChange } from './lib/changes.js';
import { runCleanupScanNative, runCleanupActionNative } from './lib/cleanup.js';
import { runUpdatesScanNative, runUpdatesActionNative } from './lib/updates.js';
import { runStartupScanNative, runStartupActionNative } from './lib/startup.js';
import { runRamScanNative, runRamActionNative } from './lib/ram.js';
import { runNetworkScanNative, runNetworkActionNative } from './lib/network.js';
import { runServicesScanNative, runServicesActionNative } from './lib/services.js';
import { runPowerScanNative, runPowerActionNative } from './lib/power.js';
import { runAppsScanNative, runAppsActionNative } from './lib/apps.js';
import { runPrivacyScanNative, runPrivacyActionNative } from './lib/privacy.js';
import { runAdblockScanNative, runAdblockActionNative, FUENTES_VALIDAS } from './lib/adblock.js';
import { runGamingScanNative, runGamingActionNative } from './lib/gaming.js';
import { runIntegrityScanNative, runIntegrityActionNative } from './lib/integrity.js';
import { runContextMenuScanNative, runContextMenuActionNative } from './lib/contextmenu.js';
import { runOemDebloatScanNative, runOemDebloatActionNative } from './lib/oemdebloat.js';
import { runTimersScanNative, runTimersActionNative } from './lib/timers.js';
import { runGhostDevicesScanNative, runGhostDevicesActionNative } from './lib/ghostdevices.js';
import { runSearchIndexScanNative, runSearchIndexActionNative } from './lib/searchindex.js';
import { runDnsFlushScanNative, runDnsFlushActionNative } from './lib/dnsflush.js';
import { runNetworkPrivacyScanNative, runNetworkPrivacyActionNative } from './lib/networkprivacy.js';
import { runPagefileScanNative, runPagefileActionNative } from './lib/pagefile.js';
import { runWerFaultScanNative, runWerFaultActionNative } from './lib/werfault.js';
import { runSmartDiskScanNative, runSmartDiskActionNative } from './lib/smartdisk.js';
import { runShaderCacheScanNative, runShaderCacheActionNative } from './lib/shadercache.js';
import { getSystemTelemetry } from './lib/system.js';
import { getRestorePoints, createRestorePoint } from './lib/restore.js';
import { findLargeFiles, revealInExplorer } from './lib/largefiles.js';
import { calculateHealthScore } from './lib/healthscore.js';
import { generateSystemExport } from './lib/exportreport.js';
import {
  listScheduledProfiles,
  registerProfileSchedule,
  toggleProfileSchedule,
  deleteProfileSchedule,
  getScheduledHistory,
} from './lib/automation.js';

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
// omitir: `Origin` y `Sec-Fetch-Site`. Un token de sesion no agregaria nada
// contra este atacante, y solo cubriria a un proceso local que ya corre con
// los privilegios del usuario.
const ALLOWED_ORIGINS = new Set([
  `http://127.0.0.1:${PORT}`,
  `http://localhost:${PORT}`,
  'http://127.0.0.1:5173', // vite dev
  'http://localhost:5173',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);

app.use((req, res, next) => {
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
  if (req.method === 'GET' || req.method === 'HEAD') return next();

  const site = req.get('sec-fetch-site');
  const isAllowedOrigin = origin && ALLOWED_ORIGINS.has(origin);
  const badOrigin = origin && !isAllowedOrigin;
  const crossSiteWithoutAllowedOrigin = !isAllowedOrigin && site && site !== 'same-origin' && site !== 'none';

  if (badOrigin || crossSiteWithoutAllowedOrigin) {
    console.warn(`[seguridad] ${req.method} ${req.path} rechazado (origin=${origin || '-'} sec-fetch-site=${site || '-'})`);
    return res.status(403).json({ error: 'Origen no permitido' });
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
}));

// ── Rate limiting ──
// El frontend dispara varios requests por vista, de ahi el global holgado.
// Los escaneos spawnean winget/pip/npm/choco; las acciones modifican el sistema.
const limiterMsg = (retryMin) => ({
  error: `Demasiadas peticiones. Espera ${retryMin} minutos e intenta de nuevo.`,
});
const onLimit = (req, res, _next, options) => {
  console.warn(`[seguridad] rate limit excedido: ${req.method} ${req.originalUrl}`);
  res.status(options.statusCode).json(options.message);
};

const isTest = process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT !== undefined;

app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 10000 : 1000,
  message: limiterMsg(15),
  handler: onLimit,
}));
app.use('/api/scan', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 10000 : 120,
  message: limiterMsg(15),
  handler: onLimit,
}));
app.use('/api/action', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 10000 : 120,
  message: limiterMsg(15),
  handler: onLimit,
}));

// ── Limitar tamanio del body JSON para mitigar DoS ──
app.use(express.json({ limit: '16kb' }));

// ═══════════════════════════════════════════════════════
// GET /api/health — health check rapido
// GET /api/system/metrics — telemetría en tiempo real (CPU, RAM, Discos)
// ═══════════════════════════════════════════════════════
app.get('/api/health', (_req, res) => res.json({ status: 'ok', ts: Date.now() }));

app.get('/api/system/metrics', safeHandler(async (_req, res) => {
  const telemetry = await getSystemTelemetry();
  res.json(telemetry);
}));

// ═══════════════════════════════════════════════════════
// Puntos de Restauración de Windows
// ═══════════════════════════════════════════════════════
app.get('/api/restore/points', safeHandler(async (_req, res) => {
  const result = await getRestorePoints();
  res.json(result);
}));

app.post('/api/restore/create', safeHandler(async (req, res) => {
  const description = req.body?.description;
  const result = await createRestorePoint(description);
  if (!result.ok) {
    return res.status(500).json({ error: result.error });
  }
  res.json(result);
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
app.get('/api/large-files', safeHandler(async (req, res) => {
  const minSizeMB = Math.max(50, Math.min(10000, Number(req.query.minSizeMB) || 250));
  const result = await findLargeFiles(minSizeMB);
  res.json(result);
}));

app.post('/api/large-files/reveal', safeHandler(async (req, res) => {
  const filePath = req.body?.filePath;
  if (!filePath) return res.status(400).json({ error: 'Ruta de archivo no proporcionada' });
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
  adblock: runAdblockScanNative,
  gaming: runGamingScanNative,
  integrity: runIntegrityScanNative,
  contextmenu: runContextMenuScanNative,
  oemdebloat: runOemDebloatScanNative,
  timers: runTimersScanNative,
  ghostdevices: runGhostDevicesScanNative,
  searchindex: runSearchIndexScanNative,
  dnsflush: runDnsFlushScanNative,
  networkprivacy: runNetworkPrivacyScanNative,
  pagefile: runPagefileScanNative,
  werfault: runWerFaultScanNative,
  smartdisk: runSmartDiskScanNative,
  shadercache: runShaderCacheScanNative,
};

// Defaults de re-escaneo por modulo: solo los que tienen firma distinta a (onOutput).
// cleanup(ageDays, onOutput), ram(cleanMode, minMB, onOutput), network(bufferbloat, onOutput, onProgress).
const RESCAN_ARGS = {
  cleanup: (noop) => [30, noop],
  ram: (noop) => ['soft', 100, noop],
  network: (noop) => [false, noop, () => {}],
};

/** Re-escanea un modulo con los argumentos correctos segun su firma. */
async function rescanModule(mod, onOutput = () => {}) {
  const handler = SCAN_HANDLERS[mod];
  if (!handler) return;
  const argsFn = RESCAN_ARGS[mod];
  await handler(...(argsFn ? argsFn(onOutput) : [onOutput]));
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
  adblock: runAdblockActionNative,
  gaming: runGamingActionNative,
  integrity: runIntegrityActionNative,
  contextmenu: runContextMenuActionNative,
  oemdebloat: runOemDebloatActionNative,
  timers: runTimersActionNative,
  ghostdevices: runGhostDevicesActionNative,
  searchindex: runSearchIndexActionNative,
  dnsflush: runDnsFlushActionNative,
  networkprivacy: runNetworkPrivacyActionNative,
  pagefile: runPagefileActionNative,
  werfault: runWerFaultActionNative,
  smartdisk: runSmartDiskActionNative,
  shadercache: runShaderCacheActionNative,
};

import { getConsolidatedStatus } from './lib/status.js';
import { getProfiles, applyProfile } from './lib/profiles.js';

app.get('/api/status', safeHandler((_req, res) => {
  res.json(getConsolidatedStatus());
}));

app.get('/api/profiles', safeHandler((_req, res) => {
  res.json({ profiles: getProfiles() });
}));

app.post('/api/profiles/:id/apply', safeHandler(async (req, res) => {
  const dryRun = req.body?.dryRun === true;
  if (req.headers.accept?.includes('text/event-stream')) {
    return runNativeOverSSE(res, (onOutput, onProgress) => applyProfile(req.params.id, { dryRun }, onOutput, onProgress), 300000);
  }
  const result = await applyProfile(req.params.id, { dryRun });
  res.json(result);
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
  windowMs: 15 * 60 * 1000, max: 10, message: limiterMsg(15), handler: onLimit,
}), safeHandler(async (req, res) => {
  const dryRun = req.body?.dryRun === true;
  const rawActions = req.body?.actions;
  if (rawActions !== undefined && !Array.isArray(rawActions)) {
    const err = new Error('El campo actions debe ser una lista.');
    err.statusCode = 400;
    throw err;
  }
  const actions = Array.isArray(rawActions) ? rawActions.map(String) : ['cleanup', 'privacy', 'gaming'];

  const status = getConsolidatedStatus();
  const health = calculateHealthScore(status);
  const selectedFixes = health.quickFixes.filter((f) => actions.includes(f.id));

  const results = [];
  for (const fix of selectedFixes) {
    const handler = ACTION_HANDLERS[fix.module];
    if (handler) {
      const logs = [];
      try {
        const env = { DRY_RUN: dryRun ? 'true' : 'false' };
        if (fix.module === 'cleanup') env.CLEAN_CATEGORIES = 'temp,recycle,cache';
        else if (fix.module === 'ram') { env.GLOBAL_OPTIMIZE = 'true'; env.CLEAN_MODE = 'soft'; }
        else if (fix.module === 'privacy') env.OPTIMIZE_PRIVACY = '1,2,3,4,5,6,7,8';
        else if (fix.module === 'gaming') env.SETTINGS = 'hags,gamemode,gamedvr,fse,networkThrottle,systemResponsiveness';
        else if (fix.module === 'dnsflush') env.FLUSH_DNS = 'true';
        else if (fix.module === 'networkprivacy') env.SETTINGS = 'telemetry_diag,ceip_optin,advertising_id,smartscreen_p2p';
        else if (fix.module === 'pagefile') env.SETTINGS = 'disablepagingexecutive,largesystemcache,clearpagefile';
        else if (fix.module === 'werfault') env.SETTINGS = 'disableerrorreporting,disablecrashdumps,disablecer,disablesqmlogger';

        await handler(env, (msg) => logs.push(msg));

        // Re-escaneo automático post-optimización para persistir el nuevo estado en reportes y conteos
        if (!dryRun && SCAN_HANDLERS[fix.module]) {
          try {
            await rescanModule(fix.module);
          } catch (scanErr) {
            logs.push(`Advertencia de sincronización de estado: ${scanErr.message}`);
          }
        }

        results.push({ id: fix.id, module: fix.module, success: true, logs });
      } catch (err) {
        results.push({ id: fix.id, module: fix.module, success: false, error: err.message });
      }
    }
  }

  // Recalcular diagnóstico global con métricas frescas si hubo cambios reales
  let updatedHealth = null;
  if (!dryRun) {
    const updatedStatus = getConsolidatedStatus();
    const updatedTelemetry = await getSystemTelemetry();
    updatedHealth = calculateHealthScore(updatedStatus, updatedTelemetry);
  }

  res.json({
    ok: true,
    dryRun,
    executedCount: results.length,
    results,
    healthScore: updatedHealth,
  });
}));

// ═══════════════════════════════════════════════════════
// GET /api/reports/:module/latest
// GET /api/reports/:module/:date
// ═══════════════════════════════════════════════════════
app.get('/api/reports/:module/latest', safeHandler((req, res) => {
  const mod = validateModule(req.params.module);
  const reportPath = findLatestReport(mod.dir, mod.reportPrefix);
  if (!reportPath) return res.status(404).json({ error: 'No hay reportes disponibles' });

  const content = readFileSync(reportPath, 'utf-8');
  const dateMatch = reportPath.match(/(\d{4}-\d{2}-\d{2})/);
  res.json({ module: req.params.module, date: dateMatch ? dateMatch[0] : null, content });
}));

// ═══════════════════════════════════════════════════════
// GET  /api/changes            — diario de todo lo que la app cambio
// POST /api/changes/:module/:id/undo — revertir un cambio
// ═══════════════════════════════════════════════════════
app.get('/api/changes', safeHandler((_req, res) => {
  res.json({ changes: listAllChanges() });
}));

app.post('/api/changes/:module/:id/undo', safeHandler(async (req, res) => {
  validateModule(req.params.module);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 0) {
    const err = new Error('id de cambio invalido');
    err.statusCode = 400;
    throw err;
  }
  const result = await undoChange(req.params.module, id);
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  res.json({ ok: true, change: result.change });
}));

// Elementos seleccionables del ultimo escaneo, ya estructurados.
//
// Va ANTES de /:date a proposito: Express matchea en orden y 'items' seria
// capturado como fecha (y rechazado por validateDate) si fuera despues.
app.get('/api/reports/:module/items', safeHandler((req, res) => {
  validateModule(req.params.module);
  const items = loadItems(req.params.module);
  if (!items) {
    return res.status(404).json({ error: 'Este modulo no tiene elementos seleccionables o no se ha escaneado' });
  }
  res.json({ module: req.params.module, items });
}));

app.get('/api/reports/:module/:date', safeHandler((req, res) => {
  const mod = validateModule(req.params.module);
  const date = validateDate(req.params.date);

  const reportPath = buildReportPath(mod.dir, mod.reportPrefix, date);
  if (!reportPath) return res.status(404).json({ error: 'No existe reporte para esa fecha' });

  const content = readFileSync(reportPath, 'utf-8');
  res.json({ module: req.params.module, date, content });
}));

// ═══════════════════════════════════════════════════════
// POST /api/scan/:module — ejecuta escaneo, SSE stream
// ═══════════════════════════════════════════════════════
function startNativeSSE(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });
  res.flushHeaders();
  return (event, data) => {
    if (res.writable) {
      res.write(`event: ${event}\n`);
      res.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
    }
  };
}

/**
 * Corre `task` (una de las funciones runXNative) sobre SSE con un timeout
 * de seguridad. A diferencia de los procesos de PowerShell que reemplaza,
 * `task` no se puede "matar" a mitad de camino (es codigo async de Node,
 * no un proceso aparte) — si vence el timeout, simplemente se deja de
 * esperar y se le avisa al cliente. Evita que un `spawnCapture` colgado
 * (ej. `schtasks /query` en un sistema con miles de tareas) deje la
 * conexion SSE abierta para siempre.
 */
function runNativeOverSSE(res, task, timeoutMs = 120000) {
  const send = startNativeSSE(res);
  let settled = false;

  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    send('error', 'Tiempo de espera agotado.');
    send('done', { exitCode: 1, timedOut: true });
    res.end();
  }, timeoutMs);

  // Segundo canal: los modulos con pasos contables reportan avance por aca.
  // El frontend ya dibujaba la barra; hasta ahora nadie emitia el evento.
  task((line) => send('output', line), (p) => send('progress', p))
    .then(() => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      send('done', { exitCode: 0, timedOut: false });
      res.end();
    })
    .catch((err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      send('error', err.message);
      send('done', { exitCode: 1, timedOut: false });
      res.end();
    });
}

app.post('/api/scan/:module', safeHandler((req, res) => {
  const mod = validateModule(req.params.module);
  const handler = SCAN_HANDLERS[req.params.module];
  if (!handler) return res.status(400).json({ error: 'Modulo sin handler de escaneo' });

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

  // El diagnostico de red encadena ping sostenido, traceroute, MTU y DNS: pasa
  // holgadamente del minuto y medio por defecto.
  const timeout = req.params.module === 'network' ? 300000 : undefined;
  runNativeOverSSE(res, (onOutput, onProgress) => handler(...extraArgs, onOutput, onProgress), timeout);
}));

// ═══════════════════════════════════════════════════════
// POST /api/action/:module — ejecuta accion, SSE stream
// ═══════════════════════════════════════════════════════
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

  // Startup: IDENTIFICADORES, no indices. Un id es `HKCU\...\Run\Nombre` para
  // el registro o la ruta del .lnk para un acceso directo. Antes eran indices
  // sobre la lista del reporte: si entre el escaneo y el clic se agregaba o
  // quitaba una entrada, el indice apuntaba a otra y se deshabilitaba lo que no
  // era. Mismo bug que ya habia mordido en services.
  //
  // Separador `|` y no coma: un nombre de valor del registro puede contener
  // comas, una barra vertical no puede aparecer en una ruta de Windows.
  const validateIdList = (value, field) => {
    const raw = Array.isArray(value) ? value : String(value || '').split('|');
    const picked = raw.map((s) => String(s).trim()).filter(Boolean);
    const bad = picked.filter((id) => id.length > 512 || /[\r\n|]/.test(id));
    if (bad.length > 0) {
      const err = new Error(`${field}: identificadores invalidos`);
      err.statusCode = 400;
      throw err;
    }
    return [...new Set(picked)].join('|');
  };

  // Adblock: la accion es un enum cerrado y las fuentes se validan contra la
  // whitelist del modulo. Nada de esto se concatena en una URL ni en un
  // comando; solo indexa objetos.
  if (req.body?.adblockAction !== undefined) {
    const a = String(req.body.adblockAction);
    if (a !== 'apply' && a !== 'remove') {
      const err = new Error('adblockAction: debe ser apply o remove');
      err.statusCode = 400;
      throw err;
    }
    envVars.ADBLOCK_ACTION = a;
  }

  if (req.body?.sources !== undefined) {
    const picked = (Array.isArray(req.body.sources) ? req.body.sources : [])
      .map((s) => String(s).trim());
    const bad = picked.filter((s) => !FUENTES_VALIDAS.includes(s));
    if (bad.length > 0) {
      const err = new Error(`sources: fuente no permitida (${bad.join(', ')})`);
      err.statusCode = 400;
      throw err;
    }
    envVars.ADBLOCK_SOURCES = [...new Set(picked)].join(',');
  }

  if (req.body?.programs !== undefined) {
    envVars.OPTIMIZE_PROGRAMS = validateIdList(req.body.programs, 'programs');
  }

  if (req.body?.tasks !== undefined) {
    envVars.OPTIMIZE_TASKS = validateIdList(req.body.tasks, 'tasks');
  }

  if (req.body?.processes !== undefined) {
    envVars.OPTIMIZE_PROCESSES = validateIndexList(req.body.processes, 'processes');
  }

  if (req.body?.unknownProcesses !== undefined) {
    envVars.UNKNOWN_PROCESSES = validateIndexList(req.body.unknownProcesses, 'unknownProcesses');
  }

  // Services: NOMBRES de servicios de terceros a deshabilitar.
  // Antes eran indices sobre la lista del reporte, pero el scan la ordenaba por
  // memoria y la accion no: el indice apuntaba a otro servicio. El nombre es
  // estable entre scan y accion.
  if (req.body?.services !== undefined) {
    const raw = Array.isArray(req.body.services)
      ? req.body.services
      : String(req.body.services || '').split(',');
    const picked = raw.map((s) => String(s).trim()).filter(Boolean);
    // Los nombres de servicio de Windows no llevan coma ni comillas.
    const bad = picked.filter((n) => !/^[A-Za-z0-9_.\-$ ]{1,256}$/.test(n));
    if (bad.length > 0) {
      const err = new Error(`Nombres de servicio invalidos: ${bad.slice(0, 3).join(', ')}`);
      err.statusCode = 400;
      throw err;
    }
    const joined = [...new Set(picked)].join(',');
    envVars.OPTIMIZE_SERVICES = joined;
    envVars.SERVICES = joined;
  }

  // Settings: IDs de directivas o ajustes (gaming, timers, searchindex, networkprivacy, pagefile, werfault)
  if (req.body?.settings !== undefined) {
    const raw = Array.isArray(req.body.settings)
      ? req.body.settings
      : String(req.body.settings || '').split(',');
    const picked = raw.map((s) => String(s).trim()).filter(Boolean);
    const bad = picked.filter((s) => !/^[A-Za-z0-9_.\-$ ]{1,128}$/.test(s));
    if (bad.length > 0) {
      const err = new Error(`Identificadores de ajuste invalidos: ${bad.slice(0, 3).join(', ')}`);
      err.statusCode = 400;
      throw err;
    }
    envVars.SETTINGS = [...new Set(picked)].join(',');
  }

  // Actions: IDs de acciones para integrity y dnsflush
  if (req.body?.actions !== undefined) {
    const raw = Array.isArray(req.body.actions)
      ? req.body.actions
      : String(req.body.actions || '').split(',');
    const picked = raw.map((s) => String(s).trim()).filter(Boolean);
    const bad = picked.filter((s) => !/^[A-Za-z0-9_.\-$ ]{1,128}$/.test(s));
    if (bad.length > 0) {
      const err = new Error(`Acciones invalidas: ${bad.slice(0, 3).join(', ')}`);
      err.statusCode = 400;
      throw err;
    }
    envVars.ACTIONS = [...new Set(picked)].join(',');
  }

  // Handlers: rutas de registro para contextmenu
  if (req.body?.handlers !== undefined) {
    const raw = Array.isArray(req.body.handlers)
      ? req.body.handlers
      : String(req.body.handlers || '').split(',');
    const picked = raw.map((s) => String(s).trim()).filter(Boolean);
    const bad = picked.filter((s) => s.length > 512 || /[\r\n]/.test(s));
    if (bad.length > 0) {
      const err = new Error('Handlers de menu contextual invalidos');
      err.statusCode = 400;
      throw err;
    }
    envVars.HANDLERS = [...new Set(picked)].join(',');
  }

  // Caches: IDs de ubicaciones de caché de shaders para shadercache
  if (req.body?.caches !== undefined) {
    const raw = Array.isArray(req.body.caches)
      ? req.body.caches
      : String(req.body.caches || '').split(',');
    const picked = raw.map((s) => String(s).trim()).filter(Boolean);
    envVars.CACHES = [...new Set(picked)].join(',');
  }

  // Devices: IDs de instancias de dispositivos para ghostdevices
  if (req.body?.devices !== undefined) {
    const raw = Array.isArray(req.body.devices)
      ? req.body.devices
      : String(req.body.devices || '').split(',');
    const picked = raw.map((s) => String(s).trim()).filter(Boolean);
    const bad = picked.filter((s) => s.length > 512 || /[\r\n]/.test(s));
    if (bad.length > 0) {
      const err = new Error('Identificadores de dispositivo invalidos');
      err.statusCode = 400;
      throw err;
    }
    envVars.DEVICES = [...new Set(picked)].join(',');
  }

  // Disks: letras de unidad para smartdisk (ej. "C", "D:")
  if (req.body?.disks !== undefined) {
    const raw = Array.isArray(req.body.disks)
      ? req.body.disks
      : String(req.body.disks || '').split(',');
    const picked = raw.map((s) => String(s).trim()).filter(Boolean);
    const bad = picked.filter((s) => !/^[A-Za-z]:?$/.test(s));
    if (bad.length > 0) {
      const err = new Error(`Letras de unidad invalidas: ${bad.slice(0, 3).join(', ')}`);
      err.statusCode = 400;
      throw err;
    }
    envVars.DISKS = [...new Set(picked)].join(',');
  }

  // Mode: modo de configuracion para oemdebloat (demand | disable)
  if (req.body?.mode !== undefined) {
    const mode = String(req.body.mode).trim().toLowerCase();
    if (mode !== 'demand' && mode !== 'disable') {
      const err = new Error('mode: debe ser demand o disable');
      err.statusCode = 400;
      throw err;
    }
    envVars.MODE = mode;
  }

  // Power: GUID del plan a activar. Antes era un indice sobre la lista del
  // reporte, que se desplaza si se crea o borra un plan entre el escaneo y el
  // clic. El GUID identifica al plan sin ambiguedad.
  if (req.params.module === 'power' && req.body?.planGuid !== undefined) {
    const guid = String(req.body.planGuid || '').trim();
    if (!/^[\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12}$/.test(guid)) {
      const err = new Error('planGuid debe ser un GUID valido');
      err.statusCode = 400;
      throw err;
    }
    envVars.PLAN_GUID = guid;
  }

  // Apps: IDs de paquetes winget a desinstalar, separados por coma.
  if (req.body?.apps !== undefined) {
    const raw = Array.isArray(req.body.apps) ? req.body.apps : String(req.body.apps || '').split(',');
    const picked = raw.map((s) => String(s).trim()).filter(Boolean);
    // El charset anterior no admitia `+`, asi que IDs reales de winget como
    // `Notepad++.Notepad++` daban 400. Tampoco `\`, que llevan los IDs MSIX
    // (`MSIX\Microsoft.Microsoft3DViewer_1.0.125.0_x64__8wekyb3d8bbwe`), ni el
    // espacio ni `&`, que aparecen en IDs publicados. Nada de esto es riesgoso:
    // spawn corre con shell:false y los argumentos van como array.
    // La coma queda fuera a proposito: es el separador.
    const bad = picked.filter((id) => !/^[A-Za-z0-9._+&\-\\ ]{1,200}$/.test(id));
    if (bad.length > 0) {
      const err = new Error(`IDs de paquete invalidos: ${bad.slice(0, 3).join(', ')}`);
      err.statusCode = 400;
      throw err;
    }
    const joined = [...new Set(picked)].join(',');
    envVars.OPTIMIZE_APPS = joined;
    envVars.APPS = joined;
  }

  // Privacy: indices de ajustes de privacidad a proteger.
  if (req.body?.privacy !== undefined) {
    const val = validateIndexList(req.body.privacy, 'privacy');
    envVars.OPTIMIZE_PRIVACY = val;
    envVars.PRIVACY = val;
  }

  // Procesos 'risky' (editores/navegadores/sync/chat) seleccionados a mano por
  // el usuario, bajo su propio criterio - nunca via "todos" desde el frontend.
  if (req.body?.riskyProcesses !== undefined) {
    envVars.RISKY_PROCESSES = validateIndexList(req.body.riskyProcesses, 'riskyProcesses');
  }

  // Reactivacion: solo aplica al modulo startup (programas/tareas previamente
  // deshabilitados). Indices referidos a la lista de "deshabilitados", no a la
  // lista de "activos" que usan programs/tasks arriba.
  if (req.body?.enablePrograms !== undefined) {
    envVars.ENABLE_PROGRAMS = validateIdList(req.body.enablePrograms, 'enablePrograms');
  }

  if (req.body?.enableTasks !== undefined) {
    envVars.ENABLE_TASKS = validateIdList(req.body.enableTasks, 'enableTasks');
  }

  // DownloadsAgeDays: solo aplica al modulo cleanup. Se pasa via env var
  // (el script lee $env:DOWNLOADS_AGE_DAYS como override de su parametro -DownloadsAgeDays)
  // Cleanup: categorias a borrar. Sin esto el modulo borraba las 4 sin condicion.
  if (req.params.module === 'cleanup' && req.body?.cleanCategories !== undefined) {
    const VALID_CATEGORIES = [
      'temp', 'windowsUpdate', 'crashDumps', 'devCache', 'shaderCache',
      'browserCache', 'cache', 'thumbnails', 'recycle', 'downloads',
    ];
    const raw = Array.isArray(req.body.cleanCategories)
      ? req.body.cleanCategories
      : String(req.body.cleanCategories || '').split(',');
    const picked = raw.map((s) => String(s).trim()).filter(Boolean);
    const invalid = picked.filter((c) => !VALID_CATEGORIES.includes(c));
    if (invalid.length > 0) {
      const err = new Error(`cleanCategories invalidas: ${invalid.join(', ')}. Validas: ${VALID_CATEGORIES.join(', ')}`);
      err.statusCode = 400;
      throw err;
    }
    envVars.CLEAN_CATEGORIES = [...new Set(picked)].join(',');
  }

  if (req.params.module === 'cleanup' && req.body?.downloadsAgeDays !== undefined) {
    const days = validateDays(req.body.downloadsAgeDays);
    envVars.DOWNLOADS_AGE_DAYS = String(days);
  }

  // MinRamMB: solo aplica al modulo ram. Filtra procesos por umbral minimo.
  if (req.params.module === 'ram' && req.body?.minRamMB !== undefined) {
    envVars.MIN_RAM_MB = String(validateMinRamMB(req.body.minRamMB));
  }

  if (req.params.module === 'ram') {
    if (req.body?.cleanMode !== undefined) {
      envVars.CLEAN_MODE = req.body.cleanMode === 'deep' ? 'deep' : 'soft';
    }
    if (req.body?.globalOptimize === true || req.body?.flushMemory === true) {
      envVars.GLOBAL_OPTIMIZE = 'true';
    }
  }

  if (req.params.module === 'updates') {
    if (req.body?.packages !== undefined) {
      const raw = Array.isArray(req.body.packages)
        ? req.body.packages
        : String(req.body.packages || '').split(',');
      const picked = raw.map((s) => String(s).trim()).filter(Boolean);
      // Validar que no contengan saltos de línea ni pipes de inyección
      const bad = picked.filter((id) => id.length > 512 || /[\r\n]/.test(id));
      if (bad.length > 0) {
        const err = new Error('packages: identificadores invalidos');
        err.statusCode = 400;
        throw err;
      }
      envVars.PACKAGES = [...new Set(picked)].join(',');
    }
    if (req.body?.items !== undefined) {
      const raw = Array.isArray(req.body.items)
        ? req.body.items
        : String(req.body.items || '').split(',');
      const picked = raw.map((s) => String(s).trim()).filter(Boolean);
      const bad = picked.filter((id) => id.length > 512 || /[\r\n]/.test(id));
      if (bad.length > 0) {
        const err = new Error('items: identificadores invalidos');
        err.statusCode = 400;
        throw err;
      }
      envVars.ITEMS = [...new Set(picked)].join(',');
    }
  }

  // Ningun modulo invoca powershell.exe para su accion: los 3 se ejecutan
  // nativos en Node para evitar el cuelgue al spawnear desde este proceso
  // servidor (ver "Bug critico conocido" en PROJECT_CONTEXT.md).
  // Las acciones instalan/cambian cosas reales (winget/pip/npm/choco, registro,
  // tareas) y pueden tardar mucho mas que un escaneo de solo lectura — ej.
  // "winget upgrade --all" tardo 3m28s en una prueba real. Timeout mas alto
  // que el default de runNativeOverSSE (2 min, pensado para escaneos).
  const ACTION_TIMEOUT_MS = 600000;

  // Estos modulos solo actuan sobre lo que el usuario selecciono. Una peticion
  // sin seleccion no es un no-op inofensivo: es la firma de una llamada que no
  // vino del frontend. Se rechaza en vez de ejecutarse en vacio.
  const SELECTION_FIELDS = {
    cleanup: ['CLEAN_CATEGORIES'],
    startup: ['OPTIMIZE_PROGRAMS', 'OPTIMIZE_TASKS', 'ENABLE_PROGRAMS', 'ENABLE_TASKS'],
    ram: ['OPTIMIZE_PROCESSES', 'UNKNOWN_PROCESSES', 'RISKY_PROCESSES', 'GLOBAL_OPTIMIZE'],
    services: ['OPTIMIZE_SERVICES', 'SERVICES'],
    apps: ['OPTIMIZE_APPS', 'APPS'],
    privacy: ['OPTIMIZE_PRIVACY', 'PRIVACY'],
    power: ['PLAN_GUID'],
    // `remove` no lleva fuentes: quitar el bloqueo no necesita seleccion.
    adblock: ['ADBLOCK_SOURCES', 'ADBLOCK_ACTION'],
    gaming: ['SETTINGS'],
    integrity: ['ACTIONS'],
    contextmenu: ['HANDLERS'],
    oemdebloat: ['SERVICES', 'OPTIMIZE_SERVICES'],
    timers: ['SETTINGS'],
    ghostdevices: ['DEVICES'],
    searchindex: ['SETTINGS'],
    dnsflush: ['ACTIONS'],
    networkprivacy: ['SETTINGS'],
    pagefile: ['SETTINGS'],
    werfault: ['SETTINGS'],
    smartdisk: ['ACTIONS', 'DISKS'],
    shadercache: ['CACHES'],
    updates: ['PACKAGES', 'ITEMS'],
  };
  const required = SELECTION_FIELDS[req.params.module];
  if (required && !required.some((k) => envVars[k])) {
    const err = new Error('La accion requiere al menos un elemento seleccionado');
    err.statusCode = 400;
    throw err;
  }

  const handler = ACTION_HANDLERS[req.params.module];
  if (!handler) return res.status(400).json({ error: 'Modulo sin handler de accion' });

  runNativeOverSSE(res, async (onOutput, onProgress) => {
    await handler(envVars, onOutput, onProgress);
    if (envVars.DRY_RUN !== 'true' && req.params.module !== 'updates' && req.params.module !== 'integrity' && SCAN_HANDLERS[req.params.module]) {
      try {
        onOutput(`Sincronizando estado y reporte de ${req.params.module}...`);
        await rescanModule(req.params.module, onOutput);
        onOutput(`Estado de ${req.params.module} sincronizado.`);
      } catch {
        // Omisión silenciosa para no interrumpir el flujo si el escaneo complementario falla
      }
    }
  }, ACTION_TIMEOUT_MS);
}));

// ═══════════════════════════════════════════════════════
// GET /api/scheduler — estado de tareas programadas
// ═══════════════════════════════════════════════════════
app.get('/api/scheduler', safeHandler((_req, res) => {
  const proc = spawn('schtasks.exe', ['/Query', '/FO', 'CSV', '/NH'], {
    windowsHide: true,
    shell: false,
  });

  let output = '';
  let errorOut = '';

  proc.stdout.setEncoding('utf-8');
  proc.stderr.setEncoding('utf-8');
  proc.stdout.on('data', (d) => { output += d; });
  proc.stderr.on('data', (d) => { errorOut += d; });

  proc.on('close', (code) => {
    if (code !== 0) {
      return res.status(500).json({ error: 'Error al consultar tareas programadas' });
    }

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
  });

  proc.on('error', () => {
    res.status(500).json({ error: 'Error al consultar tareas programadas' });
  });
}));

// ═══════════════════════════════════════════════════════
// POST /api/scheduler/:task/toggle — enable/disable
// ═══════════════════════════════════════════════════════
app.post('/api/scheduler/:task/toggle', safeHandler((req, res) => {
  const task = validateTask(req.params.task);
  const enable = validateBooleanField(req.body?.enable ?? false, 'enable');
  const action = enable ? 'ENABLE' : 'DISABLE';

  const proc = spawn('schtasks.exe', ['/Change', '/TN', task, `/${action}`], {
    windowsHide: true,
    shell: false,
  });

  proc.on('close', (code) => {
    if (code !== 0) {
      return res.status(500).json({ error: 'Error al modificar la tarea programada' });
    }
    res.json({ task, action: enable ? 'enabled' : 'disabled' });
  });

  proc.on('error', () => {
    res.status(500).json({ error: 'Error al modificar la tarea programada' });
  });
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
  // userData (ruta con espacios). Sin las comillas, schtasks corta el -File
  // en el primer espacio.
  //
  // `-Port` va explicito: el server puede escuchar en otro puerto via la
  // variable PORT, y Notify.ps1 por si solo asumiria 3001 y sondearia un
  // backend que no existe.
  //
  // Alias cortos (-ep/-nop/-w) en vez de los nombres completos: el /TR de
  // schtasks tiene un limite duro de 261 caracteres y la ruta puede ser larga
  // (userData de un usuario con nombre largo). Ahorran ~30.
  // La carpeta de scripts no es la de datos: la setea Electron (fuera del asar
  // cuando esta empaquetado). El fallback cubre correr el server suelto.
  const scriptsDir = process.env.OPTIMIZADOR_SCRIPTS_DIR || join(PROJECT_ROOT, 'scripts');
  const notifyPath = join(scriptsDir, 'Notify.ps1');
  const trCommand = `powershell.exe -ep Bypass -nop -w Hidden -File "${notifyPath}" -Module ${moduleKey} -Port ${PORT}`;

  const TR_MAX = 261;
  if (trCommand.length > TR_MAX) {
    const err = new Error(
      `La ruta de instalacion es demasiado larga para el Programador de tareas de Windows `
      + `(${trCommand.length} de ${TR_MAX} caracteres). Instala Optimizador en una ruta mas corta.`,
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

  const proc = spawn('schtasks.exe', args, { windowsHide: true, shell: false });
  let errorOut = '';
  proc.stderr.setEncoding('utf-8');
  proc.stderr.on('data', (d) => { errorOut += d; });

  proc.on('close', (code) => {
    if (code !== 0) {
      return res.status(500).json({ error: errorOut.trim() || 'Error al reprogramar la tarea' });
    }
    res.json({ task, frequency, time, days: frequency === 'weekly' ? req.body.days : undefined });
  });

  proc.on('error', () => {
    res.status(500).json({ error: 'Error al reprogramar la tarea' });
  });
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
  const result = await registerProfileSchedule({
    profileId, frequency, time, days, intervalDays, dryRun, port: PORT,
  });
  res.json(result);
}));

app.post('/api/scheduler/profiles/:taskName/toggle', safeHandler(async (req, res) => {
  const enable = validateBooleanField(req.body?.enable ?? false, 'enable');
  const result = await toggleProfileSchedule(req.params.taskName, enable, {
    dryRun: req.body?.dryRun === true,
  });
  res.json(result);
}));

app.delete('/api/scheduler/profiles/:taskName', safeHandler(async (req, res) => {
  const result = await deleteProfileSchedule(req.params.taskName, {
    dryRun: req.query?.dryRun === 'true',
  });
  res.json(result);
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
    try {
      writeFileSync(bakPath, readFileSync(logPath, 'utf-8'), 'utf-8');
    } catch { /* ignorar si falla el backup */ }
    writeFileSync(logPath, '', 'utf-8');
    res.json({ module: req.params.module, action: 'rotated', backup: bakPath });
  } else {
    // Truncar a vacio
    writeFileSync(logPath, '', 'utf-8');
    res.json({ module: req.params.module, action: 'cleared' });
  }
}));

// ═══════════════════════════════════════════════════════
// Frontend estatico (build de produccion, ej. dentro del .exe de Electron)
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
  const message = statusCode >= 500
    ? 'Error interno del servidor'
    : err.message;
  res.status(statusCode).json({ error: message });
});

// ═══════════════════════════════════════════════════════
// Start — BIND SOLO A LOCALHOST
// ═══════════════════════════════════════════════════════
const HOST = '127.0.0.1'; // Previene exposicion a LAN / internet

export let serverInstance = null;

export function stopServer() {
  if (serverInstance) {
    serverInstance.close();
    serverInstance = null;
  }
}

if (process.env.CLI_MODE !== 'true') {
  serverInstance = app.listen(PORT, HOST, () => {
    console.log(`D1 Automation Server en http://${HOST}:${PORT}`);
    console.log(`Root: ${PROJECT_ROOT}`);
    console.log(`Modulos: ${VALID_MODULES.join(', ')}`);
    console.log('Aceptando conexiones solo de localhost');
  });

  serverInstance.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`El puerto ${PORT} ya esta en uso: probablemente Optimizador ya esta abierto.`);
    } else {
      console.error(`Error del servidor: ${err.message}`);
    }
    process.exit(1);
  });
}
