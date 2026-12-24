import {
  spawnCapture, makeLogger, makeGuard, prepareReport, finishReport, errText, LONG_COMMAND_MS,
} from './shared.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Auditor de Integridad de Componentes Windows (DISM & SFC)
//
// Verifica la salud del almacén de componentes (WinSxS)
// y los archivos protegidos del sistema operativo,
// permitiendo recuperar espacio y corregir inconsistencias.
// ═══════════════════════════════════════════════════════

export function parseDismHealth(stdout) {
  if (!stdout || typeof stdout !== 'string') return 'DESCONOCIDO';
  const text = stdout.toLowerCase();

  if (text.includes('no component store corruption detected') || text.includes('no se detectaron daños en el almacén de componentes')) {
    return 'SALUDABLE';
  }
  if (text.includes('component store is repairable') || text.includes('el almacén de componentes se puede reparar')) {
    return 'REPARABLE';
  }
  if (text.includes('corruption') || text.includes('daños')) {
    return 'CORRUPTO';
  }
  return 'DESCONOCIDO';
}

export function parseSfcVerify(stdout) {
  if (!stdout || typeof stdout !== 'string') return 'DESCONOCIDO';
  const text = stdout.toLowerCase();

  if (text.includes('did not find any integrity violations') || text.includes('no encontró ninguna infracción de integridad')) {
    return 'INTEGRO';
  }
  if (text.includes('found corrupt files') || text.includes('encontró archivos dañados')) {
    return 'ARCHIVOS_CORRUPTOS';
  }
  return 'DESCONOCIDO';
}

// true/false solo con un veredicto real; null = no se pudo verificar (sin permisos, timeout, salida no reconocida).
export function integrityHealth(dism, sfc) {
  if (dism === 'REPARABLE' || dism === 'CORRUPTO' || sfc === 'ARCHIVOS_CORRUPTOS') return false;
  return dism === 'SALUDABLE' && sfc === 'INTEGRO' ? true : null;
}

export const integrityIO = { run: spawnCapture };

const SFC_SCAN_MS = 15 * 60000;

/** `skipSfc`: "Escanear Todo" no espera los varios minutos que tarda SFC. */
export async function runIntegrityScanNative(onOutput, _onProgress, { skipSfc = false } = {}) {
  const paths = prepareReport('integrity');
  const { today, reportPath } = paths;

  onOutput(t('Iniciando auditoría rápida de integridad de Windows (DISM /CheckHealth)...'));
  const dismCheck = await integrityIO.run('dism', ['/Online', '/Cleanup-Image', '/CheckHealth'], 30000);
  const dismStatus = parseDismHealth(dismCheck.stdout);
  onOutput(t('- Estado del Almacén de Componentes (DISM): {dismStatus}', { dismStatus: t(dismStatus) }));

  let sfcStatus = 'OMITIDO';
  if (!skipSfc) {
    onOutput(t('Verificando archivos de sistema protegidos (SFC /verifyonly, puede tardar hasta 15 minutos)...'));
    sfcStatus = parseSfcVerify((await integrityIO.run('sfc', ['/verifyonly'], SFC_SCAN_MS)).stdout);
  }
  onOutput(t('- Estado de Archivos de Sistema (SFC): {sfcStatus}', { sfcStatus: t(sfcStatus) }));

  const lines = [
    t('# Reporte de Integridad de Componentes y Almacén WinSxS - {today}', { today }), '',
    t('## Diagnóstico de Salud del Sistema'), '',
    t('- **Almacén de Componentes (DISM)**: {dismStatus}', { dismStatus: t(dismStatus) }),
    t('- **Archivos Protegidos de Windows (SFC)**: {sfcStatus}', { sfcStatus: t(sfcStatus) }),
    '',
    t('## Acciones Recomendadas'), '',
  ];

  if (dismStatus === 'REPARABLE' || dismStatus === 'CORRUPTO') {
    lines.push(t('- [REQUERIDO] Ejecutar reparación de imagen con DISM /RestoreHealth.'));
  } else if (dismStatus === 'SALUDABLE') {
    lines.push(t('- Almacén de componentes en estado saludable.'));
  } else {
    lines.push(t('- Almacén de componentes: no se pudo verificar. Ejecuta OptiHelx como administrador y repite.'));
  }

  if (sfcStatus === 'ARCHIVOS_CORRUPTOS') {
    lines.push(t('- [REQUERIDO] Ejecutar SFC /scannow para reparar archivos dañados.'));
  } else if (sfcStatus === 'INTEGRO') {
    lines.push(t('- Archivos protegidos del sistema íntegros.'));
  } else if (skipSfc) {
    lines.push(t('- Archivos protegidos: SFC omitido en "Escanear Todo". Escanea el módulo Integridad para revisarlos.'));
  } else {
    lines.push(t('- Archivos protegidos: no se pudo verificar. Ejecuta OptiHelx como administrador y repite.'));
  }

  lines.push(t('- [OPCIONAL] Limpiar componentes obsoletos de WinSxS (StartComponentCleanup) para recuperar espacio.'));
  lines.push('');

  const items = [
    {
      id: 'winsxs_cleanup',
      name: t('Limpieza de Componentes Antiguos de WinSxS'),
      desc: t('Elimina versiones obsoletas de actualizaciones previas de Windows para liberar varios gigabytes.'),
      action: 'StartComponentCleanup',
      recommended: true,
    },
    {
      id: 'dism_restore',
      name: t('Reparación de Imagen de Componentes (DISM /RestoreHealth)'),
      desc: t('Descarga y restaura archivos base corruptos de Windows desde Windows Update.'),
      action: 'RestoreHealth',
      recommended: dismStatus !== 'SALUDABLE',
    },
    {
      id: 'sfc_repair',
      name: t('Reparación de Archivos Protegidos (SFC /scannow)'),
      desc: t('Verifica y repara automáticamente archivos de sistema dañados utilizando la copia local segura.'),
      action: 'SfcScannow',
      recommended: !skipSfc && sfcStatus !== 'INTEGRO',
    },
  ];

  finishReport(paths, lines, {
    date: today,
    reportPath,
    dismStatus,
    sfcStatus,
    healthy: integrityHealth(dismStatus, sfcStatus),
  }, onOutput, items);
}

export async function runIntegrityActionNative(envVars, onOutput, onProgress) {
  const writeLog = makeLogger('integrity', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const guard = makeGuard('integrity', { dryRun, writeLog });

  const chosenActions = String(envVars.ACTIONS || envVars.ITEMS || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (chosenActions.length === 0) {
    const err = new Error(t('No se seleccionó ninguna acción de integridad para ejecutar.'));
    err.statusCode = 400;
    throw err;
  }

  writeLog(t('Iniciando tareas de integridad y mantenimiento de componentes (Modo: {mode})...', { mode: dryRun ? t('SIMULACIÓN') : t('APLICAR') }));

  for (let i = 0; i < chosenActions.length; i++) {
    const act = chosenActions[i];
    if (onProgress) onProgress(Math.round(((i + 1) / chosenActions.length) * 100));

    if (act === 'winsxs_cleanup' || act === 'StartComponentCleanup') {
      writeLog(t('Ejecutando limpieza de componentes WinSxS (DISM /StartComponentCleanup)...'));
      const r = await guard(
        t('Limpieza de componentes obsoletos WinSxS'),
        () => spawnCapture('dism', ['/Online', '/Cleanup-Image', '/StartComponentCleanup'], LONG_COMMAND_MS),
        { target: 'WinSxS\\ComponentCleanup', irreversible: true },
      );
      if (r.simulated) continue;
      if (r.ok) {
        writeLog(t('[OK] Limpieza de WinSxS completada con éxito.'));
      } else {
        writeLog(t('Error en limpieza WinSxS: {error}', { error: errText(r) }));
      }
    } else if (act === 'dism_restore' || act === 'RestoreHealth') {
      writeLog(t('Ejecutando restauración de imagen de Windows (DISM /RestoreHealth)...'));
      const r = await guard(
        t('Restauración de imagen de Windows'),
        () => spawnCapture('dism', ['/Online', '/Cleanup-Image', '/RestoreHealth'], LONG_COMMAND_MS),
        { target: 'DISM\\RestoreHealth', irreversible: true },
      );
      if (r.simulated) continue;
      if (r.ok) {
        writeLog(t('[OK] Imagen de Windows reparada con éxito.'));
      } else {
        writeLog(t('Error en restauración DISM: {error}', { error: errText(r) }));
      }
    } else if (act === 'sfc_repair' || act === 'SfcScannow') {
      writeLog(t('Ejecutando reparación de archivos del sistema (SFC /scannow)...'));
      const r = await guard(
        t('Reparación SFC de archivos de sistema'),
        () => spawnCapture('sfc', ['/scannow'], LONG_COMMAND_MS),
        { target: 'SFC\\Scannow', irreversible: true },
      );
      if (r.simulated) continue;
      if (r.ok) {
        writeLog(t('[OK] SFC /scannow completado con éxito.'));
      } else {
        writeLog(t('Error en SFC: {error}', { error: errText(r) }));
      }
    } else {
      writeLog(t('- Omitiendo acción desconocida: {act}', { act }));
    }
  }

  writeLog(t('Mantenimiento de integridad finalizado.'));
}
