import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  MODULES, spawnCapture, loadJsonSafe, parseCsvLine,
  makeLogger, makeGuard, prepareReport, finishReport, errText, reportFailure,
} from './shared.js';
import { matchOemService } from './oem.js';
import { t } from '../../locales/i18n.js';

export async function runServicesScanNative(onOutput) {
  const paths = prepareReport('services');
  const { today, reportPath } = paths;

  let scanError = false;
  onOutput(t('Obteniendo servicios...'));
  const psResult = await spawnCapture('powershell', [
    '-NoProfile', '-NonInteractive',
    '-Command',
    'Get-CimInstance Win32_Service | Where-Object { $_.StartMode -ne "Disabled" } | Select-Object Name,DisplayName,State,StartMode,ProcessId,PathName | ConvertTo-Json -Compress',
  ]);

  let thirdParty = [], system = [];
  if (psResult.code === 0 && psResult.stdout.trim()) {
    try {
      const raw = JSON.parse(psResult.stdout.trim());
      const services = Array.isArray(raw) ? raw : [raw];
      for (const s of services) {
        const oem = matchOemService(s.Name, s.DisplayName ?? '');
        if (s.StartMode !== 'Auto' && !oem) continue;
        // Misma funcion que usa la accion: si el scan y la accion clasificaran
        // distinto, el reporte volveria a ofrecer algo que la accion rechaza.
        const entry = { name: s.Name, displayName: s.DisplayName || s.Name, state: s.State, pid: s.ProcessId, startMode: s.StartMode, oem: oem?.oem, desc: oem?.desc };
        if (isSystemServicePath(s.PathName, s.Name, s.DisplayName ?? '')) system.push(entry);
        else thirdParty.push(entry);
      }
    } catch (e) {
      onOutput(t('Error parseando servicios: {message}', { message: e.message }));
      scanError = true;
    }
  } else {
    scanError = true;
  }

  onOutput(t('Obteniendo consumo de memoria...'));
  // Antes esto usaba `wmic`, que Windows 11 24H2+ ya no instala: en esas
  // maquinas fallaba en silencio y todos los servicios quedaban con 0 MB.
  // `tasklist /FO CSV` es nativo, sigue presente y cuesta lo mismo.
  const pidMem = new Map();
  const memResult = await spawnCapture('tasklist', ['/FO', 'CSV', '/NH']);
  if (memResult.code === 0) {
    for (const line of memResult.stdout.trim().split(/\r?\n/)) {
      // "imagen","PID","sesion","num","1.234 KB"
      const cols = parseCsvLine(line).map((c) => c.replace(/^"|"$/g, ''));
      const pid = parseInt(cols[1], 10);
      const memKB = parseInt(String(cols[4] || '').replace(/[^\d]/g, ''), 10);
      if (pid > 0 && Number.isFinite(memKB)) {
        pidMem.set(pid, Math.round(memKB / 1024));
      }
    }
  } else { scanError = true; }

  const allServices = [...thirdParty, ...system];
  for (const s of allServices) {
    s.memMB = s.pid > 0 ? (pidMem.get(s.pid) || 0) : 0;
  }

  const running3rd = thirdParty.filter((s) => s.state === 'Running');
  const stopped3rd = thirdParty.filter((s) => s.state !== 'Running');
  const runningSys = system.filter((s) => s.state === 'Running');

  thirdParty.sort((a, b) => (b.state === 'Running' ? 1 : 0) - (a.state === 'Running' ? 1 : 0) || b.memMB - a.memMB);

  const total3rdMem = running3rd.reduce((acc, s) => acc + s.memMB, 0);

  // Windows siempre tiene servicios: ninguno es que no se pudo consultar.
  const none = (text) => (allServices.length ? text : t('Sin datos: no se pudieron consultar los servicios de Windows.'));
  const lines = [
    t('# Reporte de Servicios - {today}', { today }), '',
    t('## Servicios de Terceros — {length}', { length: thirdParty.length }), '',
  ];

  if (thirdParty.length > 0) {
    lines.push('```');
    thirdParty.forEach((s, i) => {
      const state = s.state === 'Running' ? `${s.memMB} MB` : t('Detenido');
      lines.push(`[${i + 1}] ${s.oem ? `[${s.oem}] ` : ''}${s.name} — ${s.displayName} — ${state}${s.startMode === 'Auto' ? '' : ` — ${t('Manual')}`}`);
    });
    lines.push('```');
  } else {
    lines.push(none(t('No hay servicios de terceros con inicio automatico.')));
  }
  lines.push('');

  lines.push(t('## Servicios del Sistema (Auto) — {length}', { length: system.length }), '');
  if (system.length > 0) {
    lines.push('```');
    system.forEach((s) => {
      const state = s.state === 'Running' ? `${s.memMB} MB` : t('Detenido');
      lines.push(`${s.name} — ${s.displayName} — ${state}`);
    });
    lines.push('```');
  } else {
    lines.push(none(t('No hay servicios del sistema con inicio automatico.')));
  }
  lines.push('');

  lines.push(t('## Resumen'), '');
  lines.push(t('- Servicios de terceros: {thirdParty} ({running3rd} ejecutandose, ~{total3rdMem} MB)', { thirdParty: thirdParty.length, running3rd: running3rd.length, total3rdMem }));
  lines.push(t('- Servicios del sistema (Auto): {system} ({runningSys} ejecutandose)', { system: system.length, runningSys: runningSys.length }));
  lines.push('');

  finishReport(paths, lines, {
    date: today, reportPath,
    third_party_total: thirdParty.length,
    third_party_running: running3rd.length,
    third_party_memory_mb: total3rdMem,
    system_total: system.length,
    system_running: runningSys.length,
    error: scanError,
  }, onOutput,
  // La accion selecciona por nombre, asi que el nombre es lo que viaja.
  thirdParty.map((s) => ({
    name: s.name, displayName: s.displayName, state: s.state, memMB: s.memMB, startMode: s.startMode, oem: s.oem, desc: s.desc,
  })));
}

/**
 * Parsea la salida de `sc qc <nombre>`. Devuelve null si no se pudo leer.
 *
 * Windows traduce las etiquetas (SERVICE_NAME es NOMBRE_SERVICIO en español) pero no el
 * orden de las filas, asi que se lee por posicion.
 */
export function parseScQc(stdout) {
  const rows = [...stdout.matchAll(/^[^:\r\n]*:[ \t]*(.*?)\r?$/gm)].map((m) => m[1].trim());
  const [name, , start, , binaryPath, , , displayName] = rows;
  if (!name || !/^[0-4]\s+[A-Z]/.test(start ?? '')) return null;
  return {
    name,
    displayName: displayName || name,
    binaryPath: binaryPath || '',
    startTypeCode: parseInt(start, 10),
    startTypeLabel: start,
  };
}

// Servicios que NUNCA se ofrecen ni se tocan, por nombre.
//
// La clasificacion por ruta no alcanza: Windows Defender vive en
// C:\ProgramData\Microsoft\Windows Defender\, que no contiene ninguno de los
// fragmentos de abajo, asi que aparecia listado como "de terceros" y quedaba a
// un clic de deshabilitarse. Una heuristica de rutas siempre va a tener huecos;
// para lo critico hace falta una lista por nombre.
const PROTECTED_SERVICES = new Set([
  // Defender y seguridad
  'windefend', 'wdnissvc', 'wdfilter', 'wdboot', 'sense', 'securityhealthservice',
  'wscsvc', 'mpssvc', 'bfe', 'sgrmbroker',
  // Actualizaciones
  'wuauserv', 'usosvc', 'waasmedicsvc', 'trustedinstaller', 'bits', 'dosvc',
  // Nucleo del sistema
  'rpcss', 'dcomlaunch', 'lsm', 'plugplay', 'power', 'profsvc', 'themes',
  'audiosrv', 'audioendpointbuilder', 'eventlog', 'schedule', 'cryptsvc',
  'dhcp', 'dnscache', 'nsi', 'winmgmt', 'lanmanworkstation', 'lanmanserver',
]);

/**
 * Un servicio se considera intocable si esta en la lista de protegidos o si su
 * binario vive en el arbol de Windows. Ante la duda (ruta vacia), protege.
 * Los de fabricante no: HP y Lenovo instalan los suyos dentro de C:\Windows.
 */
export function isSystemServicePath(binaryPath, serviceName = '', displayName = '') {
  if (PROTECTED_SERVICES.has(String(serviceName).toLowerCase())) return true;
  if (matchOemService(String(serviceName), displayName)) return false;
  const p = String(binaryPath || '').toLowerCase();
  if (p === '') return true;
  return p.includes('\\windows\\')
    || p.includes('\\system32\\')
    || p.includes('\\winsxs\\')
    || p.includes('\\windows defender\\')
    || p.includes('\\windowsapps\\');
}

// `sc config start=` acepta estos; el codigo numerico viene de `sc qc`.
export const START_TYPE_BY_CODE = { 2: 'auto', 3: 'demand', 4: 'disabled' };
export const startTypeOf = (info) => (/\(DELAYED\)/.test(info.startTypeLabel) ? 'delayed-auto' : START_TYPE_BY_CODE[info.startTypeCode] || 'auto');

export async function runServicesActionNative(envVars, onOutput, onProgress) {
  const writeLog = makeLogger('services', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const toManual = envVars.MODE === 'demand'; // si no, detener y deshabilitar
  const guard = makeGuard('services', { dryRun, writeLog });

  writeLog(t('=== Optimizacion de Servicios - inicio{mode} ===', { mode: dryRun ? t(' (SIMULACION)') : '' }));

  // Antes la seleccion venia por indice sobre la lista del reporte. El scan la
  // ordena por estado y memoria (arriba), la accion re-escaneaba SIN ordenar, y
  // el indice N terminaba apuntando a otro servicio: el usuario marcaba uno y se
  // deshabilitaba otro, de forma irreversible. Ahora se selecciona por nombre,
  // que es estable entre scan y accion.
  const names = String(envVars.OPTIMIZE_SERVICES || envVars.SERVICES || envVars.ITEMS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);

  if (names.length === 0) {
    writeLog(t('No se seleccionaron servicios para optimizar.'));
    writeLog(t('=== Optimizacion de Servicios - fin ==='));
    return;
  }

  // Manifiesto para poder revertir. `sc config start= disabled` no guarda el
  // valor previo en ningun lado, asi que sin esto deshabilitar es irreversible.
  const manifestPath = join(MODULES.services.dir, 'reports', 'disabled-services.json');
  const manifest = loadJsonSafe(manifestPath, []);

  let stopped = 0, disabled = 0, manual = 0, errors = 0, skipped = 0;

  for (const [idx, name] of names.entries()) {
    onProgress?.({
      current: idx + 1,
      total: names.length,
      percentage: Math.round(((idx + 1) / names.length) * 100),
    });
    // `sc qc` cuesta ~25 ms y devuelve START_TYPE, la ruta del binario y el
    // display name. Reemplaza el re-escaneo con Get-CimInstance, que costaba
    // ~1588 ms para toda la maquina.
    const qc = await spawnCapture('sc.exe', ['qc', name]);
    const info = qc.code === 0 ? parseScQc(qc.stdout) : null;

    if (!info) {
      skipped++;
      if (!dryRun) reportFailure(t('Leer el servicio {name}', { name }));
      writeLog(t('No se pudo leer el servicio; no se toca: {name}', { name }));
      continue;
    }

    // Salvaguarda: el scan clasifica por ruta, pero la accion se vuelve a
    // asegurar antes de tocar nada. Deshabilitar un servicio de Windows por un
    // payload manipulado no deberia ser posible.
    if (isSystemServicePath(info.binaryPath, info.name, info.displayName)) {
      skipped++;
      if (!dryRun) reportFailure(t('{name}: es un servicio del sistema', { name: info.name }));
      writeLog(t('Omitido (servicio del sistema): {name} — {binaryPath}', { name: info.name, binaryPath: info.binaryPath }));
      continue;
    }

    writeLog(t('Procesando: {name} ({displayName})', { name: info.name, displayName: info.displayName }));

    const previousStartType = startTypeOf(info);
    if (toManual) {
      if (previousStartType === 'demand') {
        writeLog(t('  Ya estaba en manual: {name}', { name: info.name }));
        continue;
      }
      const r = await guard(
        t('Pasar a manual el servicio {name} (era {previousStartType})', { name: info.name, previousStartType }),
        () => spawnCapture('sc.exe', ['config', info.name, 'start=', 'demand']),
        { target: info.name, previousValue: previousStartType, newValue: 'demand' },
      );
      if (r.simulated) continue;
      if (r.ok) manual++;
      else errors++;
      writeLog(r.ok ? t('  En manual: {name}', { name: info.name }) : t('  ERROR pasando a manual {name}: {error}', { name: info.name, error: errText(r) }));
      continue;
    }

    const queryResult = await spawnCapture('sc.exe', ['query', info.name]);
    const isRunning = queryResult.code === 0 && /:\s*4\s+RUNNING/.test(queryResult.stdout);

    if (isRunning) {
      const stopResult = await guard(
        t('Detener servicio {name}', { name: info.name }),
        () => spawnCapture('sc.exe', ['stop', info.name]),
        { target: info.name, previousValue: 'Running', newValue: 'Stopped' },
        // Se detuvo entre la consulta y el stop: no es un fallo.
        { tolerate: (r) => r.code === 1062 || /1062|no se ha iniciado|not been started/i.test(errText(r)) },
      );
      if (!stopResult.simulated) {
        if (stopResult.ok) {
          stopped++;
          writeLog(t('  Detenido: {name}', { name: info.name }));
        } else if (/1062|no se ha iniciado|not been started/i.test(errText(stopResult))) {
          writeLog(t('  Ya estaba detenido: {name}', { name: info.name }));
        } else {
          errors++;
          writeLog(t('  ERROR deteniendo {name}: {error}', { name: info.name, error: errText(stopResult) }));
          continue;
        }
      }
    } else {
      writeLog(t('  Ya estaba detenido: {name}', { name: info.name }));
    }

    // Volver a anotarlo guardaria "disabled" como valor anterior y taparia el original.
    if (info.startTypeCode === 4) {
      writeLog(t('  Ya estaba deshabilitado: {name}', { name: info.name }));
      continue;
    }

    const configResult = await guard(
      t('Deshabilitar servicio {name} (era {previousStartType})', { name: info.name, previousStartType }),
      () => spawnCapture('sc.exe', ['config', info.name, 'start=', 'disabled']),
      { target: info.name, previousValue: previousStartType, newValue: 'disabled' },
    );
    if (configResult.simulated) continue;
    if (configResult.ok) {
      disabled++;
      writeLog(t('  Deshabilitado: {name}', { name: info.name }));
      // El valor previo se copia a la fila, no se referencia: si el servicio
      // cambia despues, el manifiesto sigue diciendo como estaba al momento.
      manifest.push({
        name: info.name,
        displayName: info.displayName,
        binaryPath: info.binaryPath,
        previousStartType,
        previousStartTypeLabel: info.startTypeLabel,
        disabledAt: new Date().toISOString(),
      });
    } else {
      errors++;
      writeLog(t('  ERROR deshabilitando {name}: {error}', { name: info.name, error: errText(configResult) }));
    }
  }

  if (!dryRun) {
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
  }

  writeLog(t('Resumen: {stopped} detenidos, {disabled} deshabilitados, {manual} en manual, {skipped} omitidos, {errors} errores', { stopped, disabled, manual, skipped, errors }));
  writeLog(t('=== Optimizacion de Servicios - fin ==='));
}
