import { existsSync, writeFileSync, mkdirSync } from 'fs';
import { readdir, rename } from 'fs/promises';
import { join, dirname, resolve } from 'path';
import {
  MODULES, spawnCapture, isAdminWindows, parseCsvLine,
  makeLogger, makeGuard, prepareReport, finishReport, errText, reportFailure,
  loadJsonSafe, normalizeSchTaskStatus, isInexact, inexactReason, exactRegistryValue,
} from './shared.js';
import { t } from '../../locales/i18n.js';

/**
 * Selecciones que vienen como lista de identificadores separados por `|`.
 *
 * El separador NO es la coma: los ids llevan rutas de registro y de archivo,
 * y `HKCU\...\Run\Nombre, con coma` es un nombre de valor perfectamente legal.
 * La barra vertical no puede aparecer en una ruta de Windows.
 */
function parseIdSelection(selection) {
  return String(selection || '').split('|').map((s) => s.trim()).filter(Boolean);
}

// ═══════════════════════════════════════════════════════
// Startup optimizer — ejecucion nativa en Node (sin powershell.exe)
//
// Mismo principio que cleanup/updates: evitar powershell.exe especificamente,
// usando binarios nativos (reg.exe, schtasks.exe) en su lugar. Limitaciones aceptadas:
//   - Los accesos directos (.lnk) de la carpeta Startup se listan por nombre de
//     archivo, sin resolver su target real (eso requeria WScript.Shell COM via
//     PowerShell). Suficiente para identificarlos y deshabilitarlos.
//   - Rendimiento de arranque (EventLog ID 100) NO se migro: `wevtutil` dio
//     "Access is denied" para un usuario no-admin incluso cuando `Get-WinEvent`
//     (PowerShell) si puede leerlo sin admin. Migrarlo significaria reintroducir
//     powershell.exe justo despues de haberlo eliminado por el bug del cuelgue,
//     para una sola metrica de baja prioridad — se decidio no hacerlo aqui.
//     Se reporta como no disponible en vez de fingir un valor.
//
// Los programas de inicio deshabilitados via registro se borran con `reg delete`,
// lo cual es IRREVERSIBLE si no se guarda el valor antes — por eso se mantiene un
// manifiesto (`disabled-registry.json`) con name/command/keyPath de cada entrada
// deshabilitada, para poder reactivarla despues con `reg add`.
// ═══════════════════════════════════════════════════════

function disabledRegistryManifestPath() {
  return join(MODULES.startup.dir, 'reports', 'disabled-registry.json');
}

/** Las unicas claves de inicio que toca la app. El manifiesto es un archivo del usuario: lo de otra clave no es suyo. */
export const RUN_KEY = /^HK(CU|LM)\\Software\\(WOW6432Node\\)?Microsoft\\Windows\\CurrentVersion\\Run$/i;

function loadDisabledRegistryManifest() {
  return loadJsonSafe(disabledRegistryManifestPath(), []).filter((e) => RUN_KEY.test(e.keyPath));
}

function saveDisabledRegistryManifest(entries) {
  const dir = join(MODULES.startup.dir, 'reports');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(disabledRegistryManifestPath(), JSON.stringify(entries, null, 2), 'utf-8');
}

/** Pone (o quita, con null) una entrada del manifiesto. */
export function setDisabledRegistryEntry(keyPath, name, entry) {
  const others = loadDisabledRegistryManifest().filter((m) => m.keyPath !== keyPath || m.name !== name);
  saveDisabledRegistryManifest(entry ? [...others, entry] : others);
}

const STARTUP_DISABLED_SUBDIR = 'Startup_Disabled';

/**
 * Identificador estable de un elemento de inicio.
 *
 * Para el registro es `keyPath\name`, que es exactamente lo que `reg` va a
 * tocar. Para un acceso directo es la ruta del archivo. En ambos casos
 * identifica al elemento sin depender de su posicion en la lista.
 */
function startupItemId(entry) {
  if (entry.type === 'registry') return `${entry.keyPath}\\${entry.name}`;
  // Los deshabilitados guardan la ruta en disabledPath; los activos, en keyPath.
  return entry.disabledPath || entry.keyPath || entry.name;
}

const STARTUP_FOLDERS = [
  { dir: join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'), get label() { return t('Carpeta Startup (usuario)'); } },
  { dir: join(process.env.ProgramData || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'), get label() { return t('Carpeta Startup (global)'); } },
];

/** Un acceso directo de las carpetas de inicio, activo o apartado. */
export const isStartupShortcut = (path) => /\.lnk$/i.test(path)
  && STARTUP_FOLDERS.some(({ dir }) => [dir, join(dir, STARTUP_DISABLED_SUBDIR)].some((d) => d.toLowerCase() === dirname(resolve(path)).toLowerCase()));

/** Accesos directos movidos a Startup_Disabled (deshabilitados, pendientes de reactivar). */
async function getDisabledShortcuts() {
  const entries = [];
  for (const sf of STARTUP_FOLDERS) {
    const disabledDir = join(sf.dir, STARTUP_DISABLED_SUBDIR);
    let files;
    try {
      files = await readdir(disabledDir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.toLowerCase().endsWith('.lnk')) continue;
      entries.push({
        name: f.replace(/\.lnk$/i, ''),
        source: sf.label,
        disabledPath: join(disabledDir, f),
        restorePath: join(sf.dir, f),
        type: 'shortcut',
      });
    }
  }
  return entries;
}

/** Combina registro + accesos directos deshabilitados en una sola lista, en orden estable. */
async function getDisabledStartupItems() {
  const registryItems = loadDisabledRegistryManifest().map((e) => ({ ...e, type: 'registry' }));
  const shortcutItems = await getDisabledShortcuts();
  return [...registryItems, ...shortcutItems];
}

/**
 * Enumera servicios con inicio Automatico via reg.exe (3 lecturas recursivas
 * de HKLM\SYSTEM\CurrentControlSet\Services: Start, DisplayName, ImagePath).
 * Sin WMI/CIM/PowerShell. ~1s en total para ~800 servicios en pruebas reales.
 */
async function getAutoStartServices() {
  const servicesKey = 'HKLM\\SYSTEM\\CurrentControlSet\\Services';
  const [startResult, nameResult, pathResult] = await Promise.all([
    spawnCapture('reg', ['query', servicesKey, '/s', '/v', 'Start']),
    spawnCapture('reg', ['query', servicesKey, '/s', '/v', 'DisplayName']),
    spawnCapture('reg', ['query', servicesKey, '/s', '/v', 'ImagePath']),
  ]);
  if (startResult.code !== 0) return { services: [], error: true };

  const parseKeyValue = (output) => {
    const map = new Map();
    let currentKey = null;
    for (const line of output.split(/\r?\n/)) {
      if (line.startsWith('HKEY_LOCAL_MACHINE')) {
        currentKey = line.trim();
        continue;
      }
      const m = line.match(/^\s+\S+\s{2,}REG_\w+\s{2,}(.*)$/);
      if (m && currentKey) map.set(currentKey, m[1].trim());
    }
    return map;
  };

  const starts = parseKeyValue(startResult.stdout);
  const names = parseKeyValue(nameResult.stdout);
  const paths = parseKeyValue(pathResult.stdout);

  const services = [];
  for (const [keyPath, startValue] of starts) {
    // REG_DWORD se imprime como "0x2" — 2 = Automatic
    if (parseInt(startValue, 16) !== 2) continue;
    const serviceName = keyPath.split('\\').pop();
    const imagePath = paths.get(keyPath) || '';
    // Los servicios casi siempre guardan la ruta con el token literal
    // "%SystemRoot%"/"%windir%" (sin expandir) en el registro, no la ruta
    // absoluta — sin esto, la mayoria de los servicios del sistema (que
    // corren via svchost.exe) se clasificaban erroneamente como no-Microsoft.
    const isMicrosoft = !imagePath
      || /%SystemRoot%|%windir%|\\Windows\\|\\System32\\drivers\\/i.test(imagePath);
    services.push({
      name: serviceName,
      displayName: names.get(keyPath) || serviceName,
      imagePath,
      isMicrosoft,
    });
  }
  return { services, error: false };
}

const STARTUP_REG_PATHS = [
  { hive: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', get label() { return t('Registro (HKCU)'); } },
  { hive: 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', get label() { return t('Registro (HKLM)'); } },
  { hive: 'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run', get label() { return t('Registro (HKLM 32-bit)'); } },
];

async function getRegistryStartupEntries() {
  const entries = [];
  const codes = [];
  for (const rp of STARTUP_REG_PATHS) {
    const r = await spawnCapture('reg', ['query', rp.hive]);
    codes.push(r.code);
    if (r.code !== 0) continue;
    for (const line of r.stdout.split(/\r?\n/)) {
      const m = line.match(/^\s+(.+?)\s{2,}(REG_\w+)\s{2,}(.*)$/);
      // El tipo se conserva. Antes se descartaba y al reactivar se escribia
      // siempre REG_SZ: una entrada REG_EXPAND_SZ (`%ProgramFiles%\App\app.exe`,
      // muy comun) volvia sin expansion de variables y el programa no arrancaba.
      if (m) entries.push({
        name: m[1].trim(), valueType: m[2], command: m[3].trim(),
        source: rp.label, keyPath: rp.hive, type: 'registry',
      });
    }
  }
  // 1 es "la clave no existe"; otro codigo, o ninguna leida (HKCU\...\Run siempre esta), es no saber.
  return { entries, error: codes.some((c) => c !== 0 && c !== 1) || codes.every((c) => c !== 0) };
}

async function getShortcutStartupEntries() {
  const entries = [];
  for (const sf of STARTUP_FOLDERS) {
    let files;
    try {
      files = await readdir(sf.dir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.toLowerCase().endsWith('.lnk')) continue;
      entries.push({
        name: f.replace(/\.lnk$/i, ''),
        command: t('(acceso directo — ver archivo)'),
        source: sf.label,
        keyPath: join(sf.dir, f),
        type: 'shortcut',
      });
    }
  }
  return entries;
}

// `schtasks /query /v /fo csv` traduce los nombres de columna segun el idioma
// de Windows ("Schedule Type" → "Tipo de programacion" en es-ES, etc.), pero
// el ORDEN de columnas es fijo independientemente del idioma. Se usa la
// posicion fija como fuente de verdad y el nombre en ingles solo como
// verificacion/fallback si algun dia cambia el numero de columnas.
const SCHTASKS_COL = { TASK_NAME: 1, SCHEDULED_TASK_STATE: 11, SCHEDULE_TYPE: 18 };

async function getLogonScheduledTasks() {
  const r = await spawnCapture('schtasks', ['/query', '/v', '/fo', 'csv']);
  if (r.code !== 0) return { tasks: [], error: true };
  const lines = r.stdout.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length === 0) return { tasks: [], error: true };
  const header = parseCsvLine(lines[0]);

  const colIndex = (label, fixedIdx) => {
    const named = header.indexOf(label);
    return named >= 0 ? named : fixedIdx;
  };
  const taskNameIdx = colIndex('TaskName', SCHTASKS_COL.TASK_NAME);
  const stateIdx = colIndex('Scheduled Task State', SCHTASKS_COL.SCHEDULED_TASK_STATE);
  const scheduleTypeIdx = colIndex('Schedule Type', SCHTASKS_COL.SCHEDULE_TYPE);

  const tasks = [];
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    if (cols.length !== header.length) continue;
    if (/^\\Microsoft\\Windows\\/i.test(cols[taskNameIdx])) continue; // son de Windows
    const scheduleType = cols[scheduleTypeIdx] || '';
    if (!/log\s*on|startup|boot|system start|inicio|d[ée]marrage|anmeld/i.test(scheduleType)) continue;
    tasks.push({
      taskName: cols[taskNameIdx] || '',
      scheduleType,
      state: normalizeSchTaskStatus(cols[stateIdx] || ''),
    });
  }
  return { tasks, error: false };
}

export async function runStartupScanNative(onOutput) {
  const paths = prepareReport('startup');
  const { today, reportPath } = paths;

  onOutput(t('Revisando programas de inicio (registro)...'));
  const { entries: regEntries, error: regError } = await getRegistryStartupEntries();
  onOutput(t('Revisando carpetas de inicio...'));
  const shortcutEntries = await getShortcutStartupEntries();
  const allEntries = [...regEntries, ...shortcutEntries];

  onOutput(t('Revisando programas deshabilitados...'));
  const disabledEntries = await getDisabledStartupItems();

  onOutput(t('Revisando servicios con inicio automatico...'));
  const { services, error: servicesError } = await getAutoStartServices();
  const nonMsServices = services.filter((s) => !s.isMicrosoft);

  onOutput(t('Revisando tareas programadas de inicio/logon...'));
  const { tasks: logonTasks, error: tasksError } = await getLogonScheduledTasks();
  const enabledTasks = logonTasks.filter((task) => task.state !== 'Disabled');
  const disabledTasks = logonTasks.filter((task) => task.state === 'Disabled');

  const lines = [
    t('# Reporte de optimizacion de inicio - {today}', { today }), '',
    t('## Resumen'), '',
    regError
      ? t('- Programas de inicio: sin datos del registro ({length} leídos de las carpetas)', { length: allEntries.length })
      : t('- Programas de inicio: {allEntries} entradas ({disabledEntries} deshabilitadas)', { allEntries: allEntries.length, disabledEntries: disabledEntries.length }),
    t('- Rendimiento de arranque: no disponible (ver PROJECT_CONTEXT.md)'),
    servicesError
      ? t('- Servicios auto-start: sin datos')
      : t('- Servicios auto-start: {services} ({nonMsServices} no-Microsoft)', { services: services.length, nonMsServices: nonMsServices.length }),
    tasksError
      ? t('- Tareas programadas al inicio/logon: sin datos')
      : t('- Tareas programadas al inicio/logon: {logonTasks} ({enabledTasks} habilitadas, {disabledTasks} deshabilitadas)', { logonTasks: logonTasks.length, enabledTasks: enabledTasks.length, disabledTasks: disabledTasks.length }),
    '',
    t('## Programas de inicio ({length})', { length: allEntries.length }), '',
  ];

  if (allEntries.length > 0) {
    lines.push('```');
    for (const e of allEntries) {
      lines.push(`[${e.source}]  ${e.name}`);
      lines.push(t('  Comando: {command}', { command: e.command }));
      lines.push('');
    }
    lines.push('```');
  } else {
    lines.push(regError ? t('Sin datos: no se pudo leer el registro.') : t('No hay programas registrados para iniciar automaticamente.'));
  }
  lines.push('');

  lines.push(t('## Programas deshabilitados ({length})', { length: disabledEntries.length }), '');
  if (disabledEntries.length > 0) {
    lines.push('```');
    for (const e of disabledEntries) {
      lines.push(`[${e.source}]  ${e.name}`);
    }
    lines.push('```');
  } else {
    lines.push(t('No hay programas de inicio deshabilitados desde aqui.'));
  }
  lines.push('');

  lines.push(t('## Servicios auto-start ({length})', { length: services.length }), '');
  if (!servicesError && nonMsServices.length > 0) {
    lines.push(t('### No-Microsoft ({length})', { length: nonMsServices.length }), '');
    lines.push('```');
    for (const s of nonMsServices) lines.push(`${s.name}  (${s.displayName})`);
    lines.push('```');
  } else if (servicesError) {
    lines.push(t('No se pudieron consultar los servicios.'));
  } else {
    lines.push(t('No hay servicios no-Microsoft con inicio automatico.'));
  }
  lines.push('');

  lines.push(t('## Tareas programadas al inicio/logon ({length})', { length: logonTasks.length }), '');
  if (!tasksError && enabledTasks.length > 0) {
    lines.push(t('### Habilitadas ({length})', { length: enabledTasks.length }), '');
    lines.push('```');
    for (const task of enabledTasks) lines.push(`${task.taskName}  [${task.scheduleType}]`);
    lines.push('```');
    lines.push('');
  }
  if (!tasksError && disabledTasks.length > 0) {
    lines.push(t('### Deshabilitadas ({length})', { length: disabledTasks.length }), '');
    lines.push('```');
    for (const task of disabledTasks) lines.push(`${task.taskName}  [${task.scheduleType}]`);
    lines.push('```');
  }
  if (tasksError) {
    lines.push(t('No se pudieron consultar las tareas programadas.'));
  } else if (enabledTasks.length === 0 && disabledTasks.length === 0) {
    lines.push(t('No hay tareas de inicio/logon registradas.'));
  }
  lines.push('');

  finishReport(paths, lines, {
    date: today,
    reportPath,
    error: regError || servicesError || tasksError,
    startup_programs: { count: allEntries.length, error: regError },
    disabled_programs: { count: disabledEntries.length, error: false },
    boot_performance: { boot_time_ms: 0, trend: 'unknown', error: true },
    auto_services: { count: services.length, nonMicrosoft: nonMsServices.length, error: servicesError },
    logon_tasks: { count: logonTasks.length, enabled: enabledTasks.length, disabled: disabledTasks.length, error: tasksError },
  }, onOutput,
  // Cada elemento viaja con un `id` estable, no con su posicion: si entre el
  // escaneo y el clic se agrega o se quita una entrada, el indice N pasa a
  // apuntar a otra cosa y se deshabilita lo que no era. Es el mismo bug que ya
  // habia mordido en services.
  {
    programs: allEntries.map((e) => ({
      id: startupItemId(e), name: e.name, source: e.source, type: e.type,
      command: e.command, requiresAdmin: String(e.keyPath || '').startsWith('HKLM'),
    })),
    // `name` es el campo que todo item del contrato trae: la UI lo pinta para
    // programas, servicios, apps y procesos. Las tareas traian solo `taskName`
    // y se dibujaban 35 checkboxes sin etiqueta.
    tasks: enabledTasks.map((task) => ({ id: task.taskName, name: task.taskName, state: task.state })),
    disabledPrograms: disabledEntries.map((e) => ({
      id: startupItemId(e), name: e.name, source: e.source, type: e.type,
    })),
    disabledTasks: disabledTasks.map((task) => ({ id: task.taskName, name: task.taskName, state: task.state })),
  });
}

/** Deshabilita programas de inicio (registro/accesos directos) y tareas de logon seleccionadas. */
export async function runStartupActionNative(envVars, onOutput, onProgress) {
  const writeLog = makeLogger('startup', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const guard = makeGuard('startup', { dryRun, writeLog });

  writeLog(t('=== Optimizacion de inicio - inicio{mode} ===', { mode: dryRun ? t(' (SIMULACION)') : '' }));

  const isAdmin = await isAdminWindows();

  const enableProgramIds = parseIdSelection(envVars.ENABLE_PROGRAMS);
  const enableTaskIds = parseIdSelection(envVars.ENABLE_TASKS);
  const programIds = parseIdSelection(envVars.OPTIMIZE_PROGRAMS || envVars.PROGRAMS);
  const taskIds = parseIdSelection(envVars.OPTIMIZE_TASKS || envVars.TASKS);

  const totalOps = enableProgramIds.length + enableTaskIds.length + programIds.length + taskIds.length;
  let completedOps = 0;

  const notifyProgress = () => {
    completedOps++;
    if (onProgress && totalOps > 0) {
      onProgress(Math.min(100, Math.round((completedOps / totalOps) * 100)));
    }
  };

  // ── Reactivar programas deshabilitados (registro + accesos directos) ──
  if (enableProgramIds.length > 0) {
    const disabledEntries = await getDisabledStartupItems();
    const manifest = loadDisabledRegistryManifest();
    for (const id of enableProgramIds) {
      const e = disabledEntries.find((x) => startupItemId(x) === id);
      if (!e) {
        writeLog(t('OMITIDO (ya no esta deshabilitado): {id}', { id }));
        notifyProgress();
        continue;
      }
      if (e.type === 'registry') {
        if (e.keyPath.startsWith('HKLM') && !isAdmin) {
          if (!dryRun) reportFailure(t('{name}: requiere administrador', { name: e.name }));
          writeLog(t('OMITIDO (admin requerido para reactivar): {name} desde {keyPath}', { name: e.name, keyPath: e.keyPath }));
          notifyProgress();
          continue;
        }
        // El tipo sale del manifiesto, que lo guardo al deshabilitar. Sin el,
        // una entrada REG_EXPAND_SZ volvia como REG_SZ y el programa no arrancaba.
        const valueType = e.valueType || 'REG_SZ';
        // Lo guardo una version que leia mal los acentos: escribirlo dejaria otra ruta.
        if (`${e.name}${e.command}`.includes('\uFFFD')) {
          if (!dryRun) reportFailure(t('{name}: el comando guardado no se pudo leer con exactitud', { name: e.name }));
          writeLog(t('OMITIDO (el comando guardado no se pudo leer con exactitud): {name}', { name: e.name }));
          notifyProgress();
          continue;
        }
        const r = await guard(
          t('Reactivar {name} en {keyPath} ({valueType})', { name: e.name, keyPath: e.keyPath, valueType }),
          () => spawnCapture('reg', ['add', e.keyPath, '/v', e.name, '/t', valueType, '/d', e.command, '/f']),
          { target: `${e.keyPath}\\${e.name}`, previousValue: null, newValue: e.command, valueType },
        );
        if (!r.simulated && r.ok) {
          const i = manifest.findIndex((m) => m.keyPath === e.keyPath && m.name === e.name);
          if (i >= 0) manifest.splice(i, 1);
          writeLog(t('Reactivado (registry): {name} en {keyPath}', { name: e.name, keyPath: e.keyPath }));
        } else if (!r.simulated) {
          writeLog(t('ERROR reactivando {name}: {error}', { name: e.name, error: errText(r) }));
        }
      } else {
        const r = await guard(
          t('Reactivar acceso directo {name} -> {restorePath}', { name: e.name, restorePath: e.restorePath }),
          async () => {
            try {
              await rename(e.disabledPath, e.restorePath);
              return { ok: true };
            } catch (err) {
              return { ok: false, stderr: err.message };
            }
          },
          { target: e.restorePath, previousValue: e.disabledPath },
        );
        if (!r.simulated) {
          writeLog(r.ok
            ? t('Reactivado (shortcut): {name} -> {restorePath}', { name: e.name, restorePath: e.restorePath })
            : t('ERROR reactivando {name}: {stderr}', { name: e.name, stderr: r.stderr }));
        }
      }
      notifyProgress();
    }
    if (!dryRun) {
      saveDisabledRegistryManifest(manifest);
    }
  }

  // ── Reactivar tareas de logon deshabilitadas ──
  if (enableTaskIds.length > 0) {
    const { tasks: logonTasksForEnable } = await getLogonScheduledTasks();
    const disabledTasksForEnable = logonTasksForEnable.filter((task) => task.state === 'Disabled');
    for (const id of enableTaskIds) {
      const task = disabledTasksForEnable.find((x) => x.taskName === id);
      if (!task) {
        writeLog(t('OMITIDO (ya no esta deshabilitada): {id}', { id }));
        notifyProgress();
        continue;
      }
      const r = await guard(
        t('Reactivar tarea programada {taskName}', { taskName: task.taskName }),
        () => spawnCapture('schtasks', ['/Change', '/TN', task.taskName, '/Enable']),
        { target: task.taskName, previousValue: 'Disabled', newValue: 'Ready' },
      );
      if (!r.simulated) {
        writeLog(r.ok
          ? t('Tarea reactivada: {taskName}', { taskName: task.taskName })
          : t('ERROR reactivando {taskName}: {error}', { taskName: task.taskName, error: errText(r) }));
      }
      notifyProgress();
    }
  }

  // ── Deshabilitar programas seleccionados ──
  if (programIds.length > 0) {
    const { entries: regEntries } = await getRegistryStartupEntries();
    const shortcutEntries = await getShortcutStartupEntries();
    const allEntries = [...regEntries, ...shortcutEntries];
    const manifest = loadDisabledRegistryManifest();

    for (const id of programIds) {
      const e = allEntries.find((x) => startupItemId(x) === id);
      if (!e) {
        writeLog(t('OMITIDO (ya no existe en el inicio): {id}', { id }));
        notifyProgress();
        continue;
      }
      if (e.type === 'registry') {
        if (e.keyPath.startsWith('HKLM') && !isAdmin) {
          if (!dryRun) reportFailure(t('{name}: requiere administrador', { name: e.name }));
          writeLog(t('OMITIDO (admin requerido): {name} desde {keyPath}', { name: e.name, keyPath: e.keyPath }));
          notifyProgress();
          continue;
        }
        const command = isInexact(e.command) ? await exactRegistryValue(e.keyPath, e.name) : e.command;
        if (isInexact(e.name) || command === null) {
          if (!dryRun) reportFailure(`${e.name}: ${inexactReason()}`);
          writeLog(t('OMITIDO ({reason}): {name} desde {keyPath}', { reason: inexactReason(), name: e.name, keyPath: e.keyPath }));
          notifyProgress();
          continue;
        }
        const r = await guard(
          t('Deshabilitar {name} en {keyPath}', { name: e.name, keyPath: e.keyPath }),
          () => spawnCapture('reg', ['delete', e.keyPath, '/v', e.name, '/f']),
          { target: `${e.keyPath}\\${e.name}`, previousValue: command, valueType: e.valueType },
        );
        if (!r.simulated && r.ok) {
          manifest.push({
            name: e.name, command, valueType: e.valueType,
            keyPath: e.keyPath, source: e.source,
          });
          writeLog(t('Deshabilitado (registry): {name} desde {keyPath}', { name: e.name, keyPath: e.keyPath }));
        } else if (!r.simulated) {
          writeLog(t('ERROR deshabilitando {name}: {error}', { name: e.name, error: errText(r) }));
        }
      } else {
        const disabledDir = join(dirname(e.keyPath), STARTUP_DISABLED_SUBDIR);
        const dest = join(disabledDir, e.name + '.lnk');
        const r = await guard(
          t('Deshabilitar acceso directo {name} -> {dest}', { name: e.name, dest }),
          async () => {
            try {
              if (!existsSync(disabledDir)) mkdirSync(disabledDir, { recursive: true });
              await rename(e.keyPath, dest);
              return { ok: true };
            } catch (err) {
              return { ok: false, stderr: err.message };
            }
          },
          { target: dest, previousValue: e.keyPath },
        );
        if (!r.simulated) {
          writeLog(r.ok
            ? t('Deshabilitado (shortcut): {name} -> {dest}', { name: e.name, dest })
            : t('ERROR deshabilitando {name}: {stderr}', { name: e.name, stderr: r.stderr }));
        }
      }
      notifyProgress();
    }
    if (!dryRun) {
      saveDisabledRegistryManifest(manifest);
    }
  }

  // ── Deshabilitar tareas de logon seleccionadas ──
  if (taskIds.length > 0) {
    const { tasks: logonTasks } = await getLogonScheduledTasks();
    const enabledTasks = logonTasks.filter((task) => task.state !== 'Disabled');
    for (const id of taskIds) {
      const task = enabledTasks.find((x) => x.taskName === id);
      if (!task) {
        writeLog(t('OMITIDO (ya no esta habilitada): {id}', { id }));
        notifyProgress();
        continue;
      }
      const r = await guard(
        t('Deshabilitar tarea programada {taskName}', { taskName: task.taskName }),
        () => spawnCapture('schtasks', ['/Change', '/TN', task.taskName, '/Disable']),
        { target: task.taskName, previousValue: task.state, newValue: 'Disabled' },
      );
      if (!r.simulated) {
        writeLog(r.ok
          ? t('Tarea deshabilitada: {taskName}', { taskName: task.taskName })
          : t('ERROR deshabilitando {taskName}: {error}', { taskName: task.taskName, error: errText(r) }));
      }
      notifyProgress();
    }
  }

  if (onProgress) {
    onProgress(100);
  }

  writeLog(t('=== Optimizacion de inicio - fin ==='));
}
