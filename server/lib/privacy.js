import {
  spawnCapture, makeLogger, makeGuard, prepareReport, finishReport, errText,
  reportFailure, isInexact, inexactReason, readRegPrevious,
} from './shared.js';
import { t } from '../../locales/i18n.js';

export const PRIVACY_SETTINGS = [
  { id: 'telemetry', get name() { return t('Telemetría'); }, get desc() { return t('Envío de datos de diagnóstico'); },
    key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\DataCollection',
    value: 'AllowTelemetry', type: 'REG_DWORD', safeValue: '0' },
  { id: 'cortana', name: 'Cortana', get desc() { return t('Asistente virtual'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search',
    value: 'AllowCortana', type: 'REG_DWORD', safeValue: '0' },
  { id: 'ads', get name() { return t('ID de publicidad'); }, get desc() { return t('Identificador de publicidad'); },
    key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AdvertisingInfo',
    value: 'Enabled', type: 'REG_DWORD', safeValue: '0' },
  { id: 'tailored', get name() { return t('Experiencias personalizadas'); }, get desc() { return t('Experiencias a medida con datos de diagnóstico'); },
    key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Privacy',
    value: 'TailoredExperiencesWithDiagnosticDataEnabled', type: 'REG_DWORD', safeValue: '0' },
  { id: 'activity', get name() { return t('Historial de actividad'); }, get desc() { return t('Historial de actividad en la nube'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\System',
    value: 'EnableActivityFeed', type: 'REG_DWORD', safeValue: '0' },
  { id: 'location', get name() { return t('Ubicación'); }, get desc() { return t('Servicios de ubicación'); },
    key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location',
    value: 'Value', type: 'REG_SZ', safeValue: 'Deny' },
  { id: 'camera', get name() { return t('Cámara'); }, get desc() { return t('Acceso a cámara'); },
    key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\webcam',
    value: 'Value', type: 'REG_SZ', safeValue: 'Deny' },
  { id: 'microphone', get name() { return t('Micrófono'); }, get desc() { return t('Acceso a micrófono'); },
    key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone',
    value: 'Value', type: 'REG_SZ', safeValue: 'Deny' },
  { id: 'wifisense', get name() { return t('WiFi Sense'); }, get desc() { return t('Conexión automática a redes abiertas y compartición de credenciales'); },
    key: 'HKLM\\Software\\Microsoft\\WcmSvc\\wifinetworkmanager\\config',
    value: 'AutoConnectAllowedOEM', type: 'REG_DWORD', safeValue: '0' },
  { id: 'spotlight', get name() { return t('Windows Spotlight en red'); }, get desc() { return t('Descarga silenciosa de fondos y sugerencias en pantalla de bloqueo'); },
    key: 'HKCU\\Software\\Policies\\Microsoft\\Windows\\CloudContent',
    value: 'DisableWindowsSpotlightFeatures', type: 'REG_DWORD', safeValue: '1' },
  { id: 'consumercontent', get name() { return t('Apps promocionadas'); }, get desc() { return t('Instalación silenciosa de aplicaciones promocionadas en segundo plano'); },
    key: 'HKCU\\Software\\Policies\\Microsoft\\Windows\\CloudContent',
    value: 'DisableWindowsConsumerFeatures', type: 'REG_DWORD', safeValue: '1' },
  { id: 'edgepreloading', get name() { return t('Pre-carga de Microsoft Edge'); }, get desc() { return t('Pre-resolución DNS y conexiones de red en segundo plano'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge',
    value: 'NetworkPredictionOptions', type: 'REG_DWORD', safeValue: '2' },
  { id: 'wer_disabled', aliases: ['disabled'], get name() { return t('Reporte de errores (WER)'); }, get desc() { return t('Envío de diagnósticos de cuelgues y fallos a Microsoft'); },
    key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting',
    value: 'Disabled', type: 'REG_DWORD', safeValue: '1' },
  { id: 'wer_dontshowui', aliases: ['dontshowui'], get name() { return t('Suprimir diálogos de cuelgue'); }, get desc() { return t('Evita ventanas emergentes bloqueantes ante procesos colgados'); },
    key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting',
    value: 'DontShowUI', type: 'REG_DWORD', safeValue: '1' },
  { id: 'wer_dontsenddata', aliases: ['dontsenddata'], get name() { return t('Bloquear minidumps adicionales'); }, get desc() { return t('Impide envío de volcados de memoria y telemetría de fallos'); },
    key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting',
    value: 'DontSendAdditionalData', type: 'REG_DWORD', safeValue: '1' },
  { id: 'wer_loggingdisabled', aliases: ['loggingdisabled'], get name() { return t('Silenciar registros WER en disco'); }, get desc() { return t('Reduce desgaste I/O evitando logs continuos de fallos en el visor de sucesos'); },
    key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting',
    value: 'LoggingDisabled', type: 'REG_DWORD', safeValue: '1' },
  // Buscador de Windows. Un ajuste nuevo va al final: la accion tambien acepta posiciones.
  { id: 'preventlowdisk', get name() { return t('Proteger Espacio en Disco (Margen de 5GB)'); }, get desc() { return t('Detiene automáticamente la indexación si el disco principal tiene menos de 5GB libres.'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search',
    value: 'PreventIndexingLowDiskSpaceMB', type: 'REG_DWORD', safeValue: '5000' },
  { id: 'disableencrypted', get name() { return t('Desactivar Indexación de Archivos Encriptados'); }, get desc() { return t('Evita almacenar volcados de archivos cifrados o certificados en la base de búsqueda de Windows.'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search',
    value: 'AllowIndexingEncryptedStoresOrItems', type: 'REG_DWORD', safeValue: '0' },
  { id: 'preventremotefiles', get name() { return t('Bloquear Indexación de Archivos de Red No Cacheados'); }, get desc() { return t('Previene retrasos y cuelgues del explorador al intentar indexar carpetas compartidas remotas.'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search',
    value: 'PreventIndexingUncachedRemoteFiles', type: 'REG_DWORD', safeValue: '1' },
  { id: 'disablewebsearch', get name() { return t('Restringir Búsqueda Web de Bing en Menú Inicio'); }, get desc() { return t('Elimina los resultados web lentos e invasivos al buscar archivos locales en el menú de Windows.'); },
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search',
    value: 'DisableWebSearch', type: 'REG_DWORD', safeValue: '1' },
];

function readRegValue(key, val) {
  return spawnCapture('reg', ['query', key, '/v', val]);
}

function parseRegValue(setting, stdout) {
  if (setting.type === 'REG_DWORD') {
    const m = stdout.match(/0x([\da-fA-F]+)/);
    return m ? String(parseInt(m[1], 16)) : null;
  }
  const m = stdout.match(/REG_SZ\s+(.+)$/m);
  return m ? m[1].trim() : null;
}

function isSafe(setting, currentValue) {
  if (currentValue === null) return false;
  return currentValue === setting.safeValue;
}

function statusLabel(setting, currentValue) {
  if (currentValue === null) return t('No configurado (por defecto)');
  return isSafe(setting, currentValue) ? t('Protegido') : t('No protegido');
}

export async function runPrivacyScanNative(onOutput) {
  const paths = prepareReport('privacy');
  const { today, reportPath } = paths;

  let scanError = false, hardenedCount = 0;
  const results = [];

  onOutput(t('Escaneando configuración de privacidad...'));
  for (const setting of PRIVACY_SETTINGS) {
    const r = await readRegValue(setting.key, setting.value);
    let currentValue = null;
    if (r.code === 0) {
      currentValue = parseRegValue(setting, r.stdout);
    } else if (r.code === 1) {
      // Exit code 1 de reg query significa clave o valor no encontrado (estado ausente legítimo)
      currentValue = null;
    } else {
      // Error real de ejecución o timeout
      scanError = true;
    }

    const safe = isSafe(setting, currentValue);
    if (safe) hardenedCount++;
    results.push({ ...setting, currentValue, safe });
  }

  const lines = [
    t('# Reporte de Privacidad - {today}', { today }), '',
    t('## Configuración de Privacidad ({length} ajustes)', { length: PRIVACY_SETTINGS.length }), '',
  ];

  if (PRIVACY_SETTINGS.length > 0) {
    lines.push('```');
    results.forEach((s, i) => {
      const label = statusLabel(s, s.currentValue);
      const valStr = s.currentValue !== null ? `(${s.currentValue})` : '';
      lines.push(`[${i + 1}] ${s.name} -- ${s.desc} -- ${label} ${valStr}`);
    });
    lines.push('```');
  }
  lines.push('');

  lines.push(t('## Resumen'), '');
  lines.push(t('- Ajustes analizados: {length}', { length: PRIVACY_SETTINGS.length }));
  lines.push(t('- Ya protegidos: {hardenedCount}', { hardenedCount }));
  lines.push(t('- Pendientes: {pending}', { pending: PRIVACY_SETTINGS.length - hardenedCount }));
  lines.push('');

  finishReport(paths, lines, {
    date: today, reportPath,
    total_settings: PRIVACY_SETTINGS.length,
    hardened_count: hardenedCount,
    pending_ids: results.filter((s) => !s.safe).map((s) => s.id),
    error: scanError,
  }, onOutput,
  // `index` es 1-based y es exactamente lo que espera la accion.
  results.map((s, i) => ({
    index: i + 1, id: s.id, name: s.name, desc: s.desc,
    currentValue: s.currentValue, safe: s.safe,
    status: statusLabel(s, s.currentValue),
  })));
}

export async function runPrivacyActionNative(envVars, onOutput, onProgress) {
  const writeLog = makeLogger('privacy', onOutput);
  const dryRun = envVars?.DRY_RUN === 'true';
  const guard = makeGuard('privacy', { dryRun, writeLog });

  writeLog(t('=== Protección de privacidad - inicio{mode} ===', { mode: dryRun ? t(' (SIMULACION)') : '' }));

  const rawSelection = String(
    envVars?.OPTIMIZE_PRIVACY || envVars?.PRIVACY || envVars?.SETTINGS || envVars?.ITEMS || '',
  ).trim();
  const tokens = rawSelection.split(',').map((s) => s.trim()).filter(Boolean);

  const targets = [];
  const seenIds = new Set();
  for (const token of tokens) {
    let setting = null;
    if (/^\d+$/.test(token)) {
      const num = parseInt(token, 10);
      if (num >= 1 && num <= PRIVACY_SETTINGS.length) {
        setting = PRIVACY_SETTINGS[num - 1];
      }
    } else {
      const lower = token.toLowerCase();
      setting = PRIVACY_SETTINGS.find(
        (s) => s.id.toLowerCase() === lower || (s.aliases && s.aliases.includes(lower)),
      ) || null;
    }

    if (setting && !seenIds.has(setting.id)) {
      seenIds.add(setting.id);
      targets.push(setting);
    }
  }

  if (targets.length === 0) {
    writeLog(t('No se seleccionaron ajustes para proteger.'));
    writeLog(t('=== Protección de privacidad - fin ==='));
    return;
  }

  let hardened = 0, errors = 0;

  for (let i = 0; i < targets.length; i++) {
    const s = targets[i];
    if (onProgress) onProgress(Math.round(((i + 1) / targets.length) * 100));

    // `reg add /f` pisa el valor sin leerlo. Sin esta lectura previa no queda
    // registro de como estaba, y desproteger (por ejemplo, volver a habilitar
    // el microfono para Teams) es imposible desde la app.
    const before = await readRegPrevious(s.key, s.value, s.type);
    const previousValue = before.value;
    if (!before.ok) {
      errors++;
      if (!dryRun) reportFailure(t('Leer {name}', { name: s.name }));
      writeLog(t('  {name}: no se pudo leer su valor actual; no se toca.', { name: s.name }));
      continue;
    }
    if (previousValue === s.safeValue) {
      writeLog(t('  {name}: ya estaba protegido; no se cambia.', { name: s.name }));
      continue;
    }

    if (isInexact(previousValue)) {
      errors++;
      if (!dryRun) reportFailure(`${s.name}: ${inexactReason()}`);
      writeLog(t('  {name}: {reason}; no se toca.', { name: s.name, reason: inexactReason() }));
      continue;
    }

    writeLog(t('Protegiendo: {name} ({desc})... [valor actual: {previousValue}]', { name: s.name, desc: s.desc, previousValue: previousValue ?? t('no definido') }));

    const r = await guard(
      t('Proteger {name}: {key}\\{value} = {safeValue}', { name: s.name, key: s.key, value: s.value, safeValue: s.safeValue }),
      () => spawnCapture('reg', ['add', s.key, '/v', s.value, '/t', s.type, '/d', s.safeValue, '/f']),
      {
        target: `${s.key}\\${s.value}`,
        settingId: s.id,
        valueType: s.type,
        newValue: s.safeValue,
        previousValue,
      },
    );
    if (r.simulated) continue;
    if (r.ok) {
      hardened++;
      writeLog(t('  Protegido: {name}', { name: s.name }));
    } else {
      errors++;
      writeLog(t('  ERROR protegiendo {name}: {error}', { name: s.name, error: errText(r) }));
    }
  }

  writeLog(
    dryRun
      ? t('Simulacion: {length} ajustes se protegerian', { length: targets.length })
      : t('Resumen: {hardened} protegidos, {errors} errores', { hardened, errors }),
  );
  writeLog(t('=== Protección de privacidad - fin ==='));
}
