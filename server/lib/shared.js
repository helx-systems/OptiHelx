import { spawn } from 'child_process';
import { readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync, appendFileSync, renameSync } from 'fs';
import { join, dirname, resolve, normalize } from 'path';
import { fileURLToPath } from 'url';
import { AsyncLocalStorage } from 'async_hooks';
import { t } from '../../locales/i18n.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// La app instalada escribe en %APPDATA%\optihelx: su carpeta de instalacion no es sitio para datos.
export const PROJECT_ROOT = process.env.OPTIHELX_DATA_DIR || process.env.OPTIMIZADOR_DATA_DIR || resolve(__dirname, '..', '..');

// ── Resolver PATH completo del usuario ──
// Cuando server.js arranca desde un proceso oculto, no hereda el PATH completo.
// Winget esta en %LOCALAPPDATA%\Microsoft\WindowsApps, que solo esta en el PATH
// del usuario, no del sistema. Lo resolvemos via child_process SIN usar powershell.exe
// (que tambien se cuelga si se llama sincronicamente desde el arranque del server).
function getUserPath() {
  const paths = new Set((process.env.PATH || '').split(';').filter(Boolean));
  // Rutas tipicas que faltan en procesos no-interactivos
  const extra = [
    join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps'),  // winget
    join(process.env.APPDATA || '', 'npm'),                             // npm global
    join(process.env.ProgramData || '', 'chocolatey', 'bin'),           // choco
  ];
  for (const p of extra) {
    if (existsSync(p)) paths.add(p);
  }
  // Si pip/python estan en el PATH del sistema, ya los tenemos. Si no, buscar AppData\Local\Programs\Python
  try {
    const pyDir = join(process.env.LOCALAPPDATA || '', 'Programs', 'Python');
    const entries = readdirSync(pyDir);
    for (const e of entries) {
      const scriptsDir = join(pyDir, e, 'Scripts');
      if (existsSync(scriptsDir)) paths.add(scriptsDir);
      if (existsSync(join(pyDir, e))) paths.add(join(pyDir, e));
    }
  } catch {}
  return Array.from(paths).join(';');
}

// Aplicar al arrancar (puramente filesystem, sin spawn de nada)
process.env.PATH = getUserPath();
// winget, pip, npm y choco no estan en Windows: que al menos no se busquen en la carpeta actual.
process.env.NoDefaultCurrentDirectoryInExePath = '1';

export const WINDIR = process.env.WINDIR || 'C:\\WINDOWS';

// ── Whitelist: unica fuente de verdad para scripts validos ──
// Previene command injection via object-key lookup directo.
// Ningun input de usuario se concatena en rutas de archivo; solo se indexa este objeto.
export const MODULES = Object.freeze({
  updates: Object.freeze({
    dir: join(PROJECT_ROOT, 'update-checker'),
    countsFile: 'update-counts.json',
    reportPrefix: 'update-report',
    taskName: 'UpdateChecker_Weekly',
    logFile: 'apply-log.txt',
  }),
  cleanup: Object.freeze({
    dir: join(PROJECT_ROOT, 'disk-cleanup'),
    countsFile: 'cleanup-counts.json',
    reportPrefix: 'cleanup-report',
    taskName: 'DiskCleanup_Weekly',
    logFile: 'apply-log.txt',
  }),
  startup: Object.freeze({
    dir: join(PROJECT_ROOT, 'startup-optimizer'),
    countsFile: 'startup-counts.json',
    reportPrefix: 'startup-report',
    taskName: 'StartupOptimizer_Weekly',
    logFile: 'optimize-log.txt',
  }),
  ram: Object.freeze({
    dir: join(PROJECT_ROOT, 'ram-optimizer'),
    countsFile: 'ram-counts.json',
    reportPrefix: 'ram-report',
    taskName: 'RAMOptimizer_Weekly',
    logFile: 'optimize-log.txt',
  }),
  network: Object.freeze({
    dir: join(PROJECT_ROOT, 'network-optimizer'),
    countsFile: 'network-counts.json',
    reportPrefix: 'network-report',
    taskName: 'NetworkOptimizer_Weekly',
    logFile: 'optimize-log.txt',
  }),
  services: Object.freeze({
    dir: join(PROJECT_ROOT, 'services-optimizer'),
    countsFile: 'services-counts.json',
    reportPrefix: 'services-report',
    taskName: 'ServicesOptimizer_Weekly',
    logFile: 'optimize-log.txt',
  }),
  power: Object.freeze({
    dir: join(PROJECT_ROOT, 'power-optimizer'),
    countsFile: 'power-counts.json',
    reportPrefix: 'power-report',
    taskName: 'PowerOptimizer_Weekly',
    logFile: 'optimize-log.txt',
  }),
  apps: Object.freeze({
    dir: join(PROJECT_ROOT, 'apps-manager'),
    countsFile: 'apps-counts.json',
    reportPrefix: 'apps-report',
    taskName: 'AppsManager_Weekly',
    logFile: 'optimize-log.txt',
  }),
  privacy: Object.freeze({
    dir: join(PROJECT_ROOT, 'privacy-optimizer'),
    countsFile: 'privacy-counts.json',
    reportPrefix: 'privacy-report',
    taskName: 'PrivacyOptimizer_Weekly',
    logFile: 'optimize-log.txt',
  }),
  gaming: Object.freeze({
    dir: join(PROJECT_ROOT, 'gaming-optimizer'),
    countsFile: 'gaming-counts.json',
    reportPrefix: 'gaming-report',
    taskName: 'GamingOptimizer_Weekly',
    logFile: 'optimize-log.txt',
  }),
  integrity: Object.freeze({
    dir: join(PROJECT_ROOT, 'integrity-optimizer'),
    countsFile: 'integrity-counts.json',
    reportPrefix: 'integrity-report',
    taskName: 'IntegrityOptimizer_Monthly',
    logFile: 'optimize-log.txt',
  }),
  contextmenu: Object.freeze({
    dir: join(PROJECT_ROOT, 'contextmenu-optimizer'),
    countsFile: 'contextmenu-counts.json',
    reportPrefix: 'contextmenu-report',
    taskName: 'ContextMenu_Monthly',
    logFile: 'optimize-log.txt',
  }),
  oemdebloat: Object.freeze({
    dir: join(PROJECT_ROOT, 'oemdebloat-optimizer'),
    countsFile: 'oemdebloat-counts.json',
    reportPrefix: 'oemdebloat-report',
    taskName: 'OemDebloat_Monthly',
    logFile: 'optimize-log.txt',
  }),
  searchindex: Object.freeze({
    dir: join(PROJECT_ROOT, 'searchindex-optimizer'),
    countsFile: 'searchindex-counts.json',
    reportPrefix: 'searchindex-report',
    taskName: 'SearchIndex_Monthly',
    logFile: 'optimize-log.txt',
  }),
  smartdisk: Object.freeze({
    dir: join(PROJECT_ROOT, 'smartdisk-optimizer'),
    countsFile: 'smartdisk-counts.json',
    reportPrefix: 'smartdisk-report',
    taskName: 'SmartDisk_Monthly',
    logFile: 'optimize-log.txt',
  }),
  shadercache: Object.freeze({
    dir: join(PROJECT_ROOT, 'shadercache-optimizer'),
    countsFile: 'shadercache-counts.json',
    reportPrefix: 'shadercache-report',
    taskName: 'ShaderCache_Monthly',
    logFile: 'optimize-log.txt',
  }),
  devspace: Object.freeze({
    dir: join(PROJECT_ROOT, 'devspace'),
    countsFile: 'devspace-counts.json',
    reportPrefix: 'devspace-report',
    taskName: 'DevSpace_Monthly',
    logFile: 'optimize-log.txt',
  }),
});

export const TASK_TO_MODULE = Object.fromEntries(
  Object.entries(MODULES).map(([key, mod]) => [mod.taskName, mod]),
);

export const VALID_MODULES = Object.keys(MODULES);

// Los quito la 1.6.0: ya no escanean ni aplican nada, pero lo que cambiaron sigue en
// Windows y su diario sigue en disco.
const RETIRED_MODULES = Object.freeze({
  adblock: Object.freeze({ dir: join(PROJECT_ROOT, 'adblock') }),
  networkprivacy: Object.freeze({ dir: join(PROJECT_ROOT, 'networkprivacy-optimizer') }),
  pagefile: Object.freeze({ dir: join(PROJECT_ROOT, 'pagefile-optimizer') }),
  timers: Object.freeze({ dir: join(PROJECT_ROOT, 'timers-optimizer') }),
  werfault: Object.freeze({ dir: join(PROJECT_ROOT, 'werfault-optimizer') }),
});

/** Modulos con diario de cambios: los actuales y los retirados que dejaron uno. */
export const journalModules = () => [
  ...VALID_MODULES,
  ...Object.keys(RETIRED_MODULES).filter((m) => existsSync(join(RETIRED_MODULES[m].dir, 'reports', 'changes.json'))),
];
export const VALID_TASKS = Object.values(MODULES).map((m) => m.taskName);

// ═══════════════════════════════════════════════════════
// Security helpers
// ═══════════════════════════════════════════════════════

/** Valida que el parametro :module exista en la whitelist. */
export function validateModule(module) {
  if (!VALID_MODULES.includes(module)) {
    const err = new Error(t('Modulo no permitido'));
    err.statusCode = 404;
    throw err;
  }
  return MODULES[module];
}

/** Valida formato de fecha YYYY-MM-DD y que sea una fecha real (no 2026-02-30). */
export function validateDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const err = new Error(t('Formato de fecha invalido'));
    err.statusCode = 400;
    throw err;
  }
  // Validacion de calendario: evita fechas logicamente imposibles
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
    const err = new Error(t('Fecha no existe en calendario'));
    err.statusCode = 400;
    throw err;
  }
  // Rango razonable: no hardcodeado, asi no hay que tocarlo en 80 anos
  if (y < 2020 || y > new Date().getFullYear() + 10) {
    const err = new Error(t('Fecha fuera de rango permitido'));
    err.statusCode = 400;
    throw err;
  }
  return dateStr;
}

/** Valida que el parametro :task exista en la whitelist. */
export function validateTask(task) {
  if (!VALID_TASKS.includes(task)) {
    const err = new Error(t('Tarea no permitida'));
    err.statusCode = 404;
    throw err;
  }
  return task;
}

const VALID_WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

/** Valida hora en formato HH:MM (24h). */
export function validateTime(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    const err = new Error(t('time debe tener formato HH:MM (24h)'));
    err.statusCode = 400;
    throw err;
  }
  return value;
}

/** Valida frecuencia ("daily" o "weekly"). */
export function validateFrequency(value) {
  if (value !== 'daily' && value !== 'weekly') {
    const err = new Error(t('frequency debe ser "daily" o "weekly"'));
    err.statusCode = 400;
    throw err;
  }
  return value;
}

/** Valida lista de dias de la semana (solo para frequency=weekly). */
export function validateWeekdays(value) {
  if (!Array.isArray(value) || value.length === 0) {
    const err = new Error(t('days debe ser un array con al menos un dia (ej. ["MON","WED"])'));
    err.statusCode = 400;
    throw err;
  }
  const days = value.map((d) => String(d).toUpperCase());
  for (const d of days) {
    if (!VALID_WEEKDAYS.includes(d)) {
      const err = new Error(t('dia invalido: {d}', { d }));
      err.statusCode = 400;
      throw err;
    }
  }
  return days.join(',');
}

/** Valida intervalo en dias (solo para frequency=daily): entero 1-365. */
export function validateIntervalDays(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 365) {
    const err = new Error(t('intervalDays debe ser entero entre 1 y 365'));
    err.statusCode = 400;
    throw err;
  }
  return n;
}

/** Valida que un body field sea booleano estricto (no truthy/falsy). */
export function validateBooleanField(value, fieldName) {
  if (value !== true && value !== false) {
    const err = new Error(t('{fieldName} debe ser booleano (true o false)', { fieldName }));
    err.statusCode = 400;
    throw err;
  }
  return value;
}

/** Valida lista de indices: string de numeros separados por coma, sin negativos. */
export function validateIndexList(value, fieldName) {
  if (typeof value !== 'string') {
    const err = new Error(t('{fieldName} debe ser string (ej. "1,3,5")', { fieldName }));
    err.statusCode = 400;
    throw err;
  }
  const trimmed = value.trim();
  // Vacio = sin seleccion (valido, el script no deshabilita nada)
  if (trimmed === '') return '';
  // "todos" es valido para el script de PowerShell
  if (trimmed.toLowerCase() === 'todos') return trimmed;
  if (!/^\d+(,\s*\d+)*$/.test(trimmed)) {
    const err = new Error(t('{fieldName} debe ser numeros separados por coma (ej. "1,3,5")', { fieldName }));
    err.statusCode = 400;
    throw err;
  }
  return trimmed;
}

/**
 * Valida DownloadsAgeDays: entero positivo entre 1 y 365.
 * Se usa como argumento para Clean-Disk.ps1 (-DownloadsAgeDays).
 */
export function validateDays(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 365) {
    const err = new Error(t('DownloadsAgeDays debe ser entero entre 1 y 365'));
    err.statusCode = 400;
    throw err;
  }
  return n;
}

/**
 * Valida el umbral minimo de RAM (modulo ram). Se usa tanto en /api/scan/ram
 * como en /api/action/ram para que ambos construyan la MISMA lista de
 * candidatos - si solo uno de los dos lo aplicara, los indices que el
 * usuario marca en el reporte del scan podrian referirse a un proceso
 * distinto al momento de ejecutar la accion.
 */
export function validateMinRamMB(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 10 || n > 500) {
    const err = new Error(t('minRamMB debe ser entero entre 10 y 500'));
    err.statusCode = 400;
    throw err;
  }
  return n;
}

/**
 * Normaliza el campo Status de schtasks /Query CSV.
 * Windows reporta estados en el idioma del sistema (ej. "Listo" en español,
 * "Ready" en ingles, "Prêt" en frances). Mapea a un enum estandarizado.
 * Insensible a mayusculas/minusculas y comillas.
 */
export function normalizeSchTaskStatus(raw) {
  const cleaned = raw.replace(/^"|"$/g, '').trim();
  const lower = cleaned.toLowerCase();

  const map = {
    // Ingles
    'ready': 'Ready',
    'running': 'Running',
    'disabled': 'Disabled',
    // Espanol
    'listo': 'Ready',
    'preparado': 'Ready',
    'en ejecucion': 'Running',
    'ejecutandose': 'Running',
    'deshabilitado': 'Disabled',
    'deshabilitada': 'Disabled',
    'inhabilitado': 'Disabled',
    // Frances
    'prêt': 'Ready',
    'en cours': 'Running',
    'désactivé': 'Disabled',
    'desactive': 'Disabled',
    // Aleman
    'bereit': 'Ready',
    'wird ausgeführt': 'Running',
    'deaktiviert': 'Disabled',
    // Portugues
    'pronto': 'Ready',
    'em execução': 'Running',
    'em execucao': 'Running',
    'desativado': 'Disabled',
    'desativada': 'Disabled',
    // Italiano
    'in esecuzione': 'Running',
    'disattivato': 'Disabled',
    // Fallback heuristics: si contiene ciertas palabras clave
  };

  if (map[lower]) return map[lower];

  // Heuristic fallbacks
  if (lower.includes('deshab') || lower.includes('disab') || lower.includes('desat') || lower.includes('inhab')) return 'Disabled';
  if (lower.includes('ejec') || lower.includes('run') || lower.includes('cours') || lower.includes('ander')) return 'Running';
  if (lower.includes('list') || lower.includes('read') || lower.includes('prep') || lower.includes('bereit') || lower.includes('pront') || lower.includes('prêt')) return 'Ready';

  return cleaned || 'Unknown';
}

// ═══════════════════════════════════════════════════════
// Secure file I/O helpers
// ═══════════════════════════════════════════════════════

export function loadJsonSafe(filePath, fallback = null) {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, 'utf-8').trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (err) {
    console.warn(`loadJsonSafe: ${filePath} corrupto o ilegible (${err.message})`);
    return fallback;
  }
}

/**
 * Escribe por reemplazo: si el proceso muere a mitad queda el archivo anterior
 * entero. Un `changes.json` truncado se leia como vacio y se perdia el deshacer.
 */
export function writeFileAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  // Con el pid: una tarea programada puede escribir a la vez que la app.
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, content, 'utf-8');
  retryLocked(() => renameSync(tmp, filePath));
}

/** Un antivirus o el indexador pueden tener el archivo abierto un instante. */
function retryLocked(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (err) {
      if (attempt === 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 20);
    }
  }
}

export function findLatestReport(moduleDir, prefix) {
  const reportsDir = join(moduleDir, 'reports');
  if (!existsSync(reportsDir)) return null;
  const pattern = new RegExp(`^${prefix}-(\\d{4}-\\d{2}-\\d{2})\\.md$`);
  const files = readdirSync(reportsDir)
    .filter((f) => pattern.test(f))
    .sort()
    .reverse();
  return files.length > 0 ? join(reportsDir, files[0]) : null;
}

/**
 * Construye ruta de reporte con validacion anti-traversal.
 * - prefix: viene de MODULES (whitelist interna, no input de usuario)
 * - date: validado previamente con validateDate()
 * La ruta final se normaliza y se verifica que permanezca dentro del directorio esperado.
 */
export function buildReportPath(moduleDir, prefix, date) {
  const reportsDir = join(moduleDir, 'reports');
  const candidate = normalize(join(reportsDir, `${prefix}-${date}.md`));
  // Verifica que la ruta normalizada no haya escapado del directorio reports
  if (!candidate.startsWith(reportsDir + '\\') && !candidate.startsWith(reportsDir + '/')) {
    return null;
  }
  return existsSync(candidate) ? candidate : null;
}

// ═══════════════════════════════════════════════════════
// Ciclo de vida de scan y accion
//
// Estos cuatro helpers reemplazan bloques que estaban copiados byte a byte en
// los 9 modulos. Ademas de la duplicacion, esas copias habian divergido: cinco
// modulos hardcodeaban 'optimize-log.txt' en vez de leer MODULES[x].logFile, asi
// que GET /api/logs/:module podia leer un archivo distinto al que se escribia.
// ═══════════════════════════════════════════════════════

/** Directorio de reportes de un modulo, creandolo si falta. */
function reportsDirOf(moduleKey) {
  const dir = join((MODULES[moduleKey] ?? RETIRED_MODULES[moduleKey]).dir, 'reports');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Logger de accion: escribe al log del modulo y lo emite por SSE.
 * El nombre del log sale siempre de la whitelist, nunca hardcodeado.
 */
export function makeLogger(moduleKey, onOutput) {
  const logPath = join(reportsDirOf(moduleKey), MODULES[moduleKey].logFile);
  return (message) => {
    const { date, time } = localStamp();
    const stamp = `${date} ${time}`;
    const line = `[${stamp}] ${String(message).replace(/[\r\n]/g, ' ')}`;
    try {
      appendFileSync(logPath, line + '\n');
    } catch {
      // Continuar para no interrumpir la entrega SSE aunque falle la escritura a disco
    }
    onOutput(line);
  };
}

/**
 * Fecha y hora locales, no UTC.
 *
 * `toISOString()` devuelve UTC: en UTC-5, un escaneo de las 20:00 quedaba
 * archivado con la fecha del dia siguiente y el dashboard mostraba un
 * "ultimo escaneo" en el futuro. La app corre en la maquina del usuario,
 * asi que la fecha que importa es la de su reloj.
 */
export function localStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return {
    date: `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`,
    time: `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`,
  };
}

/** Rutas y fecha de un scan. */
export function prepareReport(moduleKey) {
  const dir = reportsDirOf(moduleKey);
  const mod = MODULES[moduleKey];
  const today = localStamp().date;
  return {
    moduleKey,
    today,
    reportPath: join(dir, `${mod.reportPrefix}-${today}.md`),
    countsPath: join(dir, mod.countsFile),
    itemsPath: join(dir, `${moduleKey}-items.json`),
  };
}

/** Lee el JSON de items de un modulo. Devuelve null si el scan no lo escribio. */
export function loadItems(moduleKey) {
  return loadJsonSafe(join(MODULES[moduleKey].dir, 'reports', `${moduleKey}-items.json`), null);
}

const TIMELINE_PATH = join(PROJECT_ROOT, 'reports', 'scan-timeline.json');

/**
 * Registra un snapshot histórico de escaneo en la línea de tiempo unificada.
 * Mantiene un máximo de 100 registros cronológicos ordenados de más reciente a más antiguo.
 */
export function recordScanSnapshot(moduleKey, counts) {
  try {
    const reportsDir = join(PROJECT_ROOT, 'reports');
    if (!existsSync(reportsDir)) mkdirSync(reportsDir, { recursive: true });

    const currentTimeline = loadJsonSafe(TIMELINE_PATH, []);
    const { date, time } = localStamp();
    const entry = {
      id: `scan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: `${date} ${time}`,
      date,
      time,
      module: moduleKey,
      counts: counts || {},
    };

    const updated = [entry, ...(Array.isArray(currentTimeline) ? currentTimeline : [])].slice(0, 100);
    writeFileSync(TIMELINE_PATH, JSON.stringify(updated, null, 2), 'utf-8');
    return entry;
  } catch {
    return null;
  }
}

/**
 * Lee la línea de tiempo histórica de escaneos.
 */
export function getScanTimeline() {
  return loadJsonSafe(TIMELINE_PATH, []);
}

/**
 * Escribe el reporte Markdown, su JSON de conteos y, si el modulo tiene
 * elementos seleccionables, el JSON de items.
 */
export function finishReport({ reportPath, countsPath, itemsPath, moduleKey }, lines, counts, onOutput, items = null) {
  // Un escaneo cancelado sigue corriendo con comandos vacios: guardarlo pisaba el
  // ultimo reporte bueno con ceros.
  throwIfCancelled();
  writeFileAtomic(reportPath, lines.join('\n') + '\n');
  writeFileAtomic(countsPath, JSON.stringify(counts, null, 2));
  if (items) writeFileAtomic(itemsPath, JSON.stringify(items, null, 2));
  if (moduleKey) recordScanSnapshot(moduleKey, counts);
  onOutput(t('Reporte generado en: {reportPath}', { reportPath }));
  if (counts.error === true) reportFailure(t('Leer todos los datos del escaneo'));
}

/** Mensaje de error acotado a partir del resultado de spawnCapture. */
export function errText(r) {
  return (r?.stderr || r?.stdout || '').trim().slice(0, 200);
}

// ═══════════════════════════════════════════════════════
// Barrera para operaciones destructivas
//
// Todo lo que borra, mata, desinstala o pisa un valor del sistema pasa por
// aca. Cumple tres funciones:
//
//   1. Simulacion: con dryRun no se ejecuta nada, solo se reporta que habria
//      pasado. Es lo que alimenta la vista previa antes de confirmar.
//   2. Diario: cada cambio aplicado queda registrado con su valor anterior,
//      que es lo unico que permite revertir despues.
//   3. Un solo lugar donde auditar que se toca el sistema.
// ═══════════════════════════════════════════════════════

/**
 * Anota un cambio aplicado en el diario del modulo.
 *
 * El valor anterior se COPIA a la fila, no se referencia: la fila describe lo
 * que paso ese dia y nada que cambie despues puede reescribirla.
 */
function changesPath(moduleKey) {
  return join(reportsDirOf(moduleKey), 'changes.json');
}

/** Diario de cambios de un modulo, mas viejo primero. */
export function readChanges(moduleKey) {
  const path = changesPath(moduleKey);
  if (!existsSync(path)) return [];
  // No poder leerlo no es que este danado: ese error sube tal cual y no se aparta nada.
  const text = retryLocked(() => readFileSync(path, 'utf-8'));
  let journal;
  try { journal = JSON.parse(text); } catch (err) { console.warn(`${path}: ${err.message}`); }
  if (!Array.isArray(journal)) {
    throw Object.assign(new Error(t('El diario de cambios de {moduleKey} está dañado: {path}', { moduleKey, path })), { statusCode: 409, damagedJournal: path });
  }
  return journal;
}

/** Diarios que hubo que apartar por estar danados. */
export function damagedJournals(moduleKey) {
  return readdirSync(reportsDirOf(moduleKey)).filter((f) => f.startsWith('changes.danado-'));
}

export function writeChanges(moduleKey, journal) {
  writeFileAtomic(changesPath(moduleKey), JSON.stringify(journal, null, 2));
}

export function appendChange(moduleKey, entry) {
  const id = saveRow(moduleKey, entry);
  countChange();
  return id;
}

function countChange() {
  const stats = jobContext.getStore()?.stats;
  if (stats) stats.changes++;
}

function saveRow(moduleKey, entry) {
  let journal;
  try {
    journal = readChanges(moduleKey);
  } catch (err) {
    if (!err.damagedJournal) throw err;
    // El cambio ya se aplico y hay que anotarlo; lo danado se aparta entero, no se pisa.
    renameSync(err.damagedJournal, err.damagedJournal.replace(/changes\.json$/, `changes.danado-${Date.now()}.json`));
    journal = [];
  }
  const maxId = journal.reduce((acc, c) => (typeof c.id === 'number' ? Math.max(acc, c.id) : acc), -1);
  const newId = maxId >= 0 ? maxId + 1 : journal.length;
  journal.push({
    id: newId,
    at: new Date().toISOString(),
    module: moduleKey,
    ...entry,
    reversible: entry.previousValue !== undefined,
  });
  writeChanges(moduleKey, journal);
  return newId;
}

/** Ya se sabe como termino: aplicado, la fila queda firme; rechazado, se quita. */
function settleRow(moduleKey, id, applied) {
  const journal = readChanges(moduleKey);
  if (applied) delete journal.find((c) => c.id === id).unconfirmed;
  writeChanges(moduleKey, applied ? journal : journal.filter((c) => c.id !== id));
}

/**
 * Anota lo que una simulacion cambiaria: es lo que la interfaz muestra antes de confirmar.
 * `reversible`: true, false, o null si no deja ningun cambio duradero.
 */
export function planChange(moduleKey, action, reversible, extra) {
  jobContext.getStore()?.stats?.plan?.push({ module: moduleKey, action, reversible, ...extra });
}

/**
 * Devuelve `guard(descripcion, fn, meta, opciones)`:
 *   - en dryRun registra la descripcion en el plan y NO ejecuta fn
 *   - si no, ejecuta fn y, cuando devuelve ok, anota el cambio en el diario
 *   - si hay un valor anterior, lo guarda ANTES de ejecutar fn, y sin poder guardarlo no la
 *     ejecuta: la fila queda `unconfirmed` hasta saber como termino
 *
 * `meta` describe el cambio para poder revertirlo: al menos { target } y,
 * cuando exista, { previousValue }. Sin previousValue el cambio se marca
 * como irreversible en vez de fingir que se puede deshacer.
 *
 * Opciones: `tolerate(resultado)` dice que un fallo no lo es; `transient`, que el cambio
 * no dura; `preview`, el texto del plan si dice mas que la descripcion.
 */
/** `modulo:id` de la fila que se esta aplicando ahora: todavia no es un corte. */
export const applying = new Set();

export function makeGuard(moduleKey, { dryRun, writeLog }) {
  return async function guard(description, fn, meta = {}, { tolerate, transient, preview = description } = {}) {
    if (dryRun) {
      planChange(moduleKey, preview, transient ? null : meta.previousValue !== undefined);
      writeLog(`${t('[SIMULACION]')} ${description}`);
      return { simulated: true, ok: true };
    }
    // No lanza: startup guarda al final el manifiesto de lo que ya deshabilito.
    if (isCancelled()) return { code: -1, stdout: '', stderr: t('Cancelado'), aborted: true, ok: false, simulated: false };
    let saved;
    if (meta.previousValue !== undefined) {
      try {
        saved = saveRow(moduleKey, { action: description, ...meta, unconfirmed: true });
      } catch (err) {
        reportFailure(t('{description}: no se aplicó porque no se pudo guardar cómo estaba', { description }));
        writeLog(t('[ERROR] {description}: no se aplicó porque no se pudo guardar cómo estaba: {message}', { description, message: err.message }));
        return { code: -1, stdout: '', stderr: err.message, ok: false, simulated: false };
      }
    }
    const row = `${moduleKey}:${saved}`;
    applying.add(row);
    let result;
    try { result = await fn(); } finally { applying.delete(row); }
    // 3010 y 1641 son exito de Windows que pide o inicia un reinicio.
    const ok = result?.ok ?? [0, 3010, 1641].includes(result?.code);
    if (saved !== undefined) {
      if (ok) countChange();
      // Lo que se corto a medias pudo aplicarse: su fila se queda como esta.
      try {
        if (ok || !(result?.aborted || result?.timedOut)) settleRow(moduleKey, saved, ok);
      } catch (err) {
        console.warn(`${moduleKey}: ${err.message}`); // la fila ya permite deshacer
      }
    } else if (ok) {
      try {
        appendChange(moduleKey, { action: description, ...meta });
      } catch (err) {
        // Ya esta aplicado: se dice y se sigue, para que el modulo guarde lo suyo.
        reportFailure(t('{description}: se aplicó, pero no se pudo anotar para deshacerlo', { description }));
        writeLog(t('[ERROR] {description}: se aplicó, pero no se pudo anotar: {message}', { description, message: err.message }));
      }
    }
    if (!ok && !tolerate?.(result)) reportFailure(description);
    return { ...result, ok, simulated: false };
  };
}

// ═══════════════════════════════════════════════════════
// Proceso externo — spawn helpers compartidos por los 4 modulos
// ═══════════════════════════════════════════════════════

/**
 * Contexto por trabajo: lib/jobs.js corre la tarea dentro de
 * jobContext.run({ signal, stats }), y spawnCapture, makeGuard y finishReport lo
 * leen sin que cada modulo tenga que recibir opciones.
 */
export const jobContext = new AsyncLocalStorage();

/** True si se pidio detener el trabajo actual. Consultarlo cuenta como haber parado. */
export function isCancelled() {
  const store = jobContext.getStore();
  if (!store?.signal?.aborted) return false;
  if (store.stats) store.stats.interrupted = true;
  return true;
}

export function throwIfCancelled() {
  if (isCancelled()) throw new Error(t('Cancelado'));
}

/**
 * Mata el arbol completo de un proceso.
 *
 * proc.kill() manda SIGTERM solo al proceso directo. En Windows eso no toca a
 * los hijos: winget, choco y npm dejan nietos corriendo despues del timeout,
 * potencialmente a mitad de una instalacion. taskkill /T recorre el arbol.
 */
// Los modulos registran el fallo y siguen con el resto de la seleccion; quien
// lanzo el trabajo decide con esta lista si hubo exito.
export function reportFailure(what) {
  // Lo que falla por haber cancelado no es un fallo del sistema.
  if (!isCancelled()) jobContext.getStore()?.failures?.push(what);
}

export async function collectFailures(fn) {
  const parent = jobContext.getStore();
  const failures = [];
  try {
    const result = await jobContext.run({ ...parent, failures }, fn);
    return { result, failures };
  } catch (err) {
    err.failures = failures;
    throw err;
  } finally {
    parent?.failures?.push(...failures);
  }
}

export function failureMessage(failures) {
  return t('{count} operacion(es) fallaron: {names}. ', { count: failures.length, names: failures.slice(0, 3).join('; ') })
    + t('Revisa el log; algunas requieren ejecutar como administrador.');
}

const SYSTEM_DIRS = [join(WINDIR, 'System32'), join(WINDIR, 'System32', 'WindowsPowerShell', 'v1.0'), WINDIR];

/** La ruta completa de un comando de Windows: por su nombre, otro igual en la carpeta actual o en el PATH iria antes. */
export function systemPath(cmd) {
  const file = /\.exe$/i.test(cmd) ? cmd : `${cmd}.exe`;
  return SYSTEM_DIRS.map((dir) => join(dir, file)).find((path) => existsSync(path)) ?? cmd;
}

function killTree(proc) {
  if (!proc?.pid) return;
  try {
    const child = spawn(systemPath('taskkill'), ['/T', '/F', '/PID', String(proc.pid)], {
      windowsHide: true, shell: false, stdio: 'ignore',
    });
    child.on('error', () => {
      try { proc.kill(); } catch { /* ya murio */ }
    });
  } catch {
    try { proc.kill(); } catch { /* ya murio */ }
  }
}

/**
 * Consulta un valor en el Registro de Windows de forma segura y estructurada.
 * Devuelve el valor casteado o null si la clave/valor no existe.
 */
export async function queryRegistryValue(key, value) {
  const r = await spawnCapture('reg', ['query', key, '/v', value], 10000);
  if (r.code !== 0 || !r.stdout) return null;
  const escapedVal = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = r.stdout.match(new RegExp(`^\\s*${escapedVal}\\b\\s+(REG_[A-Z_]+)\\s+(.*)$`, 'mi'));
  if (!match) return null;
  const type = match[1];
  const raw = match[2].trim();
  if (type === 'REG_DWORD') {
    return parseInt(raw, 16);
  }
  if (type === 'REG_SZ' || type === 'REG_EXPAND_SZ') {
    return raw;
  }
  return raw;
}

/**
 * Lee lo que una accion va a pisar. `value` null: no estaba configurado. `ok` false: no se
 * sabe como esta (o es de otro tipo) y no se escribe, porque no habria con que deshacer.
 */
export async function readRegPrevious(key, value, type) {
  const r = await spawnCapture('reg', ['query', key, '/v', value]);
  // reg sale con 1 cuando no existe, pero tambien cuando no deja leer: eso lo dice el mensaje.
  if (r.code === 1 && !/denegado|denied|refus|verweigert|negado/i.test(r.stderr + r.stdout)) return { ok: true, value: null };
  const m = r.code === 0 && r.stdout.match(/\s(REG_[A-Z_]+)[ \t]+(.*?)[ \t]*\r?$/m);
  if (!m || m[1] !== type) return { ok: false };
  return { ok: true, value: type === 'REG_DWORD' ? String(parseInt(m[2], 16)) : m[2] };
}

const HIVES = { HKCU: 'HKEY_CURRENT_USER', HKLM: 'HKEY_LOCAL_MACHINE', HKCR: 'HKEY_CLASSES_ROOT', HKU: 'HKEY_USERS' };

/** El texto de un valor sin pasar por la pagina de codigos de `reg`, que escribe '?' en su lugar. `value` '': el predeterminado. null: no se pudo. */
export async function exactRegistryValue(key, value) {
  const [hive, ...path] = key.split('\\');
  if (!HIVES[hive]) return null;
  const r = await spawnCapture('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; @{ value = (Get-Item -LiteralPath $env:OPTIHELX_REG_KEY).GetValue($env:OPTIHELX_REG_VALUE, $null, 'DoNotExpandEnvironmentNames') } | ConvertTo-Json -Compress"],
  30000, { OPTIHELX_REG_KEY: `Registry::${[HIVES[hive], ...path].join('\\')}`, OPTIHELX_REG_VALUE: value });
  if (r.code !== 0) return null;
  try {
    const exact = JSON.parse(r.stdout).value;
    return typeof exact === 'string' ? exact : null;
  } catch (err) {
    console.warn(`${key}: ${err.message}`);
    return null;
  }
}

/** Para lo que no se puede cortar a mitad: instaladores, desinstaladores y defrag. */
export const LONG_COMMAND_MS = 60 * 60000;

const UNKILLABLE_MS = 60000;

// ── Salida de los comandos ──
// reg.exe, sc.exe y PowerShell escriben en la pagina OEM del equipo; sfc, en UTF-16. Leer
// todo como UTF-8 rompia los acentos, y con ellos lo que se guardaba para deshacer.

// Bytes 0x80-0xFF de cada pagina.
const CODE_PAGES = {
  437: "\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00a2\u00a3\u00a5\u20a7\u0192\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u2310\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u2561\u2562\u2556\u2555\u2563\u2551\u2557\u255d\u255c\u255b\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u255e\u255f\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u2567\u2568\u2564\u2565\u2559\u2558\u2552\u2553\u256b\u256a\u2518\u250c\u2588\u2584\u258c\u2590\u2580\u03b1\u00df\u0393\u03c0\u03a3\u03c3\u00b5\u03c4\u03a6\u0398\u03a9\u03b4\u221e\u03c6\u03b5\u2229\u2261\u00b1\u2265\u2264\u2320\u2321\u00f7\u2248\u00b0\u2219\u00b7\u221a\u207f\u00b2\u25a0\u00a0",
  850: "\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00f8\u00a3\u00d8\u00d7\u0192\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u00ae\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u00c1\u00c2\u00c0\u00a9\u2563\u2551\u2557\u255d\u00a2\u00a5\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u00e3\u00c3\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u00a4\u00f0\u00d0\u00ca\u00cb\u00c8\u0131\u00cd\u00ce\u00cf\u2518\u250c\u2588\u2584\u00a6\u00cc\u2580\u00d3\u00df\u00d4\u00d2\u00f5\u00d5\u00b5\u00fe\u00de\u00da\u00db\u00d9\u00fd\u00dd\u00af\u00b4\u00ad\u00b1\u2017\u00be\u00b6\u00a7\u00f7\u00b8\u00b0\u00a8\u00b7\u00b9\u00b3\u00b2\u25a0\u00a0",
  1252: "\u20ac\ufffd\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\ufffd\u017d\ufffd\ufffd\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\ufffd\u017e\u0178\u00a0\u00a1\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u00aa\u00ab\u00ac\u00ad\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u00ba\u00bb\u00bc\u00bd\u00be\u00bf\u00c0\u00c1\u00c2\u00c3\u00c4\u00c5\u00c6\u00c7\u00c8\u00c9\u00ca\u00cb\u00cc\u00cd\u00ce\u00cf\u00d0\u00d1\u00d2\u00d3\u00d4\u00d5\u00d6\u00d7\u00d8\u00d9\u00da\u00db\u00dc\u00dd\u00de\u00df\u00e0\u00e1\u00e2\u00e3\u00e4\u00e5\u00e6\u00e7\u00e8\u00e9\u00ea\u00eb\u00ec\u00ed\u00ee\u00ef\u00f0\u00f1\u00f2\u00f3\u00f4\u00f5\u00f6\u00f7\u00f8\u00f9\u00fa\u00fb\u00fc\u00fd\u00fe\u00ff",
};

/** UTF-16LE o UTF-8 valido; null si hace falta la pagina del equipo. */
function decodeUnicode(buf) {
  let zeros = 0;
  for (let i = 1; i < buf.length; i += 2) if (buf[i] === 0) zeros++;
  if ((buf[0] === 0xFF && buf[1] === 0xFE) || zeros > (buf.length >> 1) * 0.3) return new TextDecoder('utf-16le').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

/** Con una pagina desconocida queda U+FFFD, que `isInexact` detecta. */
export function decodeOutput(buf, codePage) {
  const text = decodeUnicode(buf);
  if (text !== null) return text;
  const high = CODE_PAGES[codePage];
  if (high) return buf.toString('latin1').replace(/[\x80-\xff]/g, (c) => high[c.charCodeAt(0) - 128]);
  try {
    return new TextDecoder(codePage === 866 ? 'ibm866' : `windows-${codePage}`).decode(buf);
  } catch {
    return buf.toString('utf-8');
  }
}

let oemCodePage;
/** Se lee una vez. Fuera del trabajo actual: cancelarlo no debe dejarla sin leer. */
function readOemCodePage() {
  oemCodePage ??= jobContext.exit(() => spawnCapture('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'OEMCP'], 10000))
    .then((r) => {
      const page = Number(r.stdout.match(/OEMCP\s+REG_SZ\s+(\d+)/)?.[1]) || null;
      if (!page) oemCodePage = undefined;
      return page;
    });
  return oemCodePage;
}

/**
 * Un valor que no se leyo tal cual esta en Windows: U+FFFD es un byte que no se supo
 * decodificar y '?' es lo que reg.exe escribe cuando su pagina no tiene el caracter.
 * Guardarlo para deshacer escribiria otra cosa.
 */
export const isInexact = (value) => /[\uFFFD?]/.test(value ?? '');
export const inexactReason = () => t('su valor actual no se pudo leer con exactitud');

export function spawnCapture(cmd, args, timeoutMs = 120000, env) {
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    const bytes = () => [Buffer.concat(out), Buffer.concat(err)];
    const text = (page) => {
      const [stdout, stderr] = bytes().map((b) => decodeOutput(b, page));
      return { stdout, stderr };
    };
    let proc;
    let timedOut = false;
    let settled = false;
    const { signal, failures } = jobContext.getStore() ?? {};
    if (isCancelled()) {
      resolve({ code: -1, stdout: '', stderr: t('Cancelado'), aborted: true });
      return;
    }
    // `abort` se emite en el contexto de quien cancela, no en el de este trabajo.
    const onAbort = AsyncLocalStorage.bind(() => {
      if (settled || timedOut) return;
      settled = true;
      clearTimeout(timer);
      isCancelled();
      // Se espera a que muera de verdad, porque al terminar se suelta el bloqueo. El tope
      // cubre un hijo que no se deja matar, y entonces se dice.
      const finish = () => { clearTimeout(cap); resolve({ code: -1, stdout: text().stdout, stderr: t('Cancelado'), aborted: true }); };
      const cap = setTimeout(() => {
        failures?.push(t('{cmd} no se dejó detener y puede seguir trabajando; si no termina solo, reinicia Windows antes de repetir', { cmd }));
        finish();
      }, UNKILLABLE_MS);
      proc.once('close', finish);
      killTree(proc);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      signal?.removeEventListener('abort', onAbort);
      killTree(proc);
      // Sin esto los listeners siguen acumulando salida de un proceso que ya
      // nadie espera.
      proc?.stdout?.removeAllListeners('data');
      proc?.stderr?.removeAllListeners('data');
      resolve({ code: -1, ...text(), timedOut: true });
    }, timeoutMs);
    try {
      proc = spawn(systemPath(cmd), args, { windowsHide: true, shell: false, ...(env && { env: { ...process.env, ...env } }) });
    } catch (err) {
      clearTimeout(timer);
      resolve({ code: -1, stdout: '', stderr: err.message });
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    const done = async (code, errMsg) => {
      if (timedOut || settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const page = bytes().some((b) => decodeUnicode(b) === null) ? await readOemCodePage() : null;
      const decoded = text(page);
      resolve({ code, stdout: decoded.stdout, stderr: errMsg || decoded.stderr });
    };
    // Se juntan los bytes y se decodifica al final: un caracter puede llegar partido.
    proc.stdout?.on('data', (d) => { out.push(Buffer.from(d)); });
    proc.stderr?.on('data', (d) => { err.push(Buffer.from(d)); });
    proc.on('close', (code) => done(code));
    proc.on('error', (err) => done(-1, err.message));
  });
}

export async function commandExists(cmd) {
  const r = await spawnCapture('where', [cmd]);
  return r.code === 0 && r.stdout.trim().length > 0;
}

/** Detecta si el proceso corre elevado (`net session` solo tiene exito como admin). */
export async function isAdminWindows() {
  const r = await spawnCapture('net', ['session']);
  return r.code === 0;
}

export function padRight(value, width) {
  return String(value ?? '').padEnd(width);
}

export function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      out.push(cur); cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export function parseIndexSelection(selection, maxLength) {
  if (!selection) return [];
  const trimmed = selection.trim().toLowerCase();
  if (trimmed === 'todos') return Array.from({ length: maxLength }, (_, i) => i);
  const result = [];
  for (const part of selection.split(',')) {
    const n = parseInt(part.trim(), 10);
    if (Number.isInteger(n) && n >= 1 && n <= maxLength) result.push(n - 1);
  }
  return result;
}

/**
 * Envuelve handlers async/sync para que errores no atrapados
 * no revelen stack traces del sistema operativo al cliente.
 */
export function safeHandler(handler) {
  return (req, res, next) => {
    try {
      const result = handler(req, res, next);
      if (result && typeof result.catch === 'function') {
        result.catch(next);
      }
    } catch (err) {
      next(err);
    }
  };
}
