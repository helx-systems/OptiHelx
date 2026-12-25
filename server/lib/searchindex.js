import {
  spawnCapture, makeLogger, makeGuard, prepareReport, finishReport, errText, queryRegistryValue, reportFailure, readRegPrevious,
} from './shared.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Optimizador del Indexador y Búsqueda de Windows (WSearch)
//
// Audita la base de datos del indexador de Windows y
// aplica políticas de I/O y CPU para prevenir picos
// de uso de disco y proteger archivos confidenciales.
// ═══════════════════════════════════════════════════════

export const SEARCH_SETTINGS = [
  {
    id: 'preventlowdisk',
    get name() { return t('Proteger Espacio en Disco (Margen de 5GB)'); },
    get desc() { return t('Detiene automáticamente la indexación si el disco principal tiene menos de 5GB libres.'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search',
    value: 'PreventIndexingLowDiskSpaceMB',
    type: 'REG_DWORD',
    optimizedValue: '5000',
    get optimizedLabel() { return t('Activo (5000 MB)'); },
    get defaultLabel() { return t('Sin límite configurado'); },
  },
  {
    id: 'disableencrypted',
    get name() { return t('Desactivar Indexación de Archivos Encriptados'); },
    get desc() { return t('Evita almacenar volcados de archivos cifrados o certificados en la base de búsqueda de Windows.'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search',
    value: 'AllowIndexingEncryptedStoresOrItems',
    type: 'REG_DWORD',
    optimizedValue: '0',
    get optimizedLabel() { return t('Desactivado (0)'); },
    get defaultLabel() { return t('Permitido (1) o por defecto'); },
  },
  {
    id: 'preventremotefiles',
    get name() { return t('Bloquear Indexación de Archivos de Red No Cacheados'); },
    get desc() { return t('Previene retrasos y cuelgues del explorador al intentar indexar carpetas compartidas remotas.'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search',
    value: 'PreventIndexingUncachedRemoteFiles',
    type: 'REG_DWORD',
    optimizedValue: '1',
    get optimizedLabel() { return t('Bloqueado (1)'); },
    get defaultLabel() { return t('Permitido o no configurado'); },
  },
  {
    id: 'disablewebsearch',
    get name() { return t('Restringir Búsqueda Web de Bing en Menú Inicio'); },
    get desc() { return t('Elimina los resultados web lentos e invasivos al buscar archivos locales en el menú de Windows.'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search',
    value: 'DisableWebSearch',
    type: 'REG_DWORD',
    optimizedValue: '1',
    get optimizedLabel() { return t('Búsqueda web desactivada (1)'); },
    get defaultLabel() { return t('Búsqueda web activa (0)'); },
  },
];

export async function getWSearchServiceStatus() {
  const r = await spawnCapture('sc', ['query', 'WSearch'], 3000);
  if (r.code !== 0) return { exists: false, state: t('No encontrado') };
  const isRunning = r.stdout.includes('RUNNING');
  const isStopped = r.stdout.includes('STOPPED');
  return {
    exists: true,
    state: isRunning ? t('En ejecución') : isStopped ? t('Detenido') : t('Desconocido'),
    isRunning,
  };
}

export async function runSearchIndexScanNative(onOutput) {
  const paths = prepareReport('searchindex');
  const { today, reportPath } = paths;

  onOutput(t('Consultando estado del servicio Windows Search (WSearch)...'));
  const svc = await getWSearchServiceStatus();

  onOutput(t('Auditando directivas de indexación en el registro de Windows...'));
  const items = [];
  let optimizedCount = 0;

  for (const s of SEARCH_SETTINGS) {
    const cur = await queryRegistryValue(s.key, s.value);
    const isOpt = String(cur) === s.optimizedValue; // un REG_DWORD llega como numero
    if (isOpt) optimizedCount++;

    items.push({
      id: s.id,
      name: s.name,
      desc: s.desc,
      key: s.key,
      value: s.value,
      type: s.type,
      currentValue: cur ?? t('No configurado'),
      currentLabel: isOpt ? s.optimizedLabel : (cur ? t('Valor actual: {cur}', { cur }) : s.defaultLabel),
      recommendedValue: s.optimizedValue,
      isOptimized: isOpt,
    });
  }

  const lines = [
    t('# Reporte de Indexación y Búsqueda de Windows - {today}', { today }), '',
    t('## Estado del Servicio WSearch'), '',
    t('- **Servicio**: {exists}', { exists: svc.exists ? 'Windows Search' : t('No instalado') }),
    t('- **Estado Actual**: {state}', { state: svc.state }),
    '',
    t('## Directivas de Optimización de Búsqueda'), '',
    t('- **Ajustes Optimizados**: {optimizedCount} / {length}', { optimizedCount, length: SEARCH_SETTINGS.length }),
    t('- **Ajustes Pendientes**: {pending}', { pending: SEARCH_SETTINGS.length - optimizedCount }),
    '',
    t('## Detalle de Configuraciones'), '',
  ];

  lines.push('```');
  items.forEach((it) => {
    const icon = it.isOptimized ? '[OK]' : t('[PENDIENTE]');
    lines.push(`${icon} ${it.name}`);
    lines.push(t('     Estado: {currentLabel}', { currentLabel: it.currentLabel }));
    lines.push(t('     Ruta: {path}', { path: `${it.key}\\${it.value}` }));
    lines.push('');
  });
  lines.push('```');
  lines.push('');

  finishReport(paths, lines, {
    date: today,
    reportPath,
    serviceState: svc.state,
    optimizedCount,
    pendingCount: SEARCH_SETTINGS.length - optimizedCount,
    total: SEARCH_SETTINGS.length,
  }, onOutput, items);
}

export async function runSearchIndexActionNative(envVars, onOutput, onProgress) {
  const writeLog = makeLogger('searchindex', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const guard = makeGuard('searchindex', { dryRun, writeLog });

  const chosenIds = String(envVars.SETTINGS || envVars.ITEMS || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (chosenIds.length === 0) {
    const err = new Error(t('No se seleccionó ningún ajuste de indexación para optimizar.'));
    err.statusCode = 400;
    throw err;
  }

  writeLog(t('Iniciando optimización de directivas de Windows Search (Modo: {mode})...', { mode: dryRun ? t('SIMULACIÓN') : t('APLICAR') }));

  for (let i = 0; i < chosenIds.length; i++) {
    const id = chosenIds[i];
    if (onProgress) onProgress(Math.round(((i + 1) / chosenIds.length) * 100));

    const s = SEARCH_SETTINGS.find((item) => item.id === id);
    if (!s) {
      writeLog(t('- Omitiendo ajuste desconocido: {id}', { id }));
      continue;
    }

    const check = await readRegPrevious(s.key, s.value, s.type);
    const prevVal = check.value;
    if (!check.ok) {
      if (!dryRun) reportFailure(t('Leer {name}', { name: s.name }));
      writeLog(t('- {name}: no se pudo leer su valor actual; no se toca.', { name: s.name }));
      continue;
    }

    if (prevVal === s.optimizedValue) {
      writeLog(t('- {name}: Ya está optimizado ({optimizedLabel}).', { name: s.name, optimizedLabel: s.optimizedLabel }));
      continue;
    }

    const result = await guard(
      t('Optimizar {name} ({value}={optimizedValue})', { name: s.name, value: s.value, optimizedValue: s.optimizedValue }),
      () => spawnCapture('reg', ['add', s.key, '/v', s.value, '/t', s.type, '/d', s.optimizedValue, '/f']),
      {
        target: `${s.key}\\${s.value}`,
        valueType: s.type,
        previousValue: prevVal,
        newValue: s.optimizedValue,
      },
    );

    if (result.simulated) continue;
    if (result.ok) {
      writeLog(t('- {name}: Aplicado exitosamente.', { name: s.name }));
    } else {
      writeLog(t('- Error aplicando {name}: {error}', { name: s.name, error: errText(result) }));
    }
  }

  writeLog(t('Optimización de Windows Search finalizada.'));
}
