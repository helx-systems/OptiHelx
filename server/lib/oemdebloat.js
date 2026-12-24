import {
  spawnCapture, makeLogger, makeGuard, prepareReport, finishReport, errText, reportFailure,
} from './shared.js';
import { parseScQc, START_TYPE_BY_CODE } from './services.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Auditor y Optimizador de Servicios OEM (Fabricantes)
//
// Identifica servicios secundarios de fabricantes (Dell, HP,
// Lenovo, ASUS, Razer, Corsair, etc.) que consumen recursos
// y telemetría, permitiendo cambiarlos a inicio manual o desactivarlos.
// ═══════════════════════════════════════════════════════

const OEM_SIGNATURES = [
  // Dell
  { id: 'dell_supportassist', oem: 'Dell', name: 'Dell SupportAssist', serviceNames: ['supportassistagent', 'dellsupportassist', 'ddvdatacollector'], get desc() { return t('Telemetría y soporte en segundo plano de Dell.'); } },
  { id: 'dell_optimizer', oem: 'Dell', name: 'Dell Optimizer Core', serviceNames: ['delloptimizerservice', 'dellclientmanagement'], get desc() { return t('Servicio de telemetría y perfiles de Dell.'); } },
  // HP
  { id: 'hp_analytics', oem: 'HP', name: 'HP Analytics & Touchpoint', serviceNames: ['hptouchpointanalytics', 'hpanalyticsservice', 'hpapphelpercap'], get desc() { return t('Recolección de telemetría y diagnósticos de HP.'); } },
  { id: 'hp_network', oem: 'HP', name: 'HP Network Optimizer Cap', serviceNames: ['hpnetworkcap', 'hpcommrecovery'], get desc() { return t('Gestor de conectividad en segundo plano de HP.'); } },
  // Lenovo
  { id: 'lenovo_vantage', oem: 'Lenovo', name: 'Lenovo Vantage / System Interface', serviceNames: ['imcontrollerservice', 'lenovovantageservice'], get desc() { return t('Interfaz de telemetría y servicios de Lenovo.'); } },
  // ASUS
  { id: 'asus_armoury', oem: 'ASUS', name: 'ASUS Armoury Crate Services', serviceNames: ['armourycratecontrolinterface', 'asusroglslservice', 'asussoftwaremanager', 'asuslinknear'], get desc() { return t('Servicios de iluminación y telemetría de ASUS.'); } },
  // Razer
  { id: 'razer_synapse', oem: 'Razer', name: 'Razer Synapse Background Services', serviceNames: ['razersynapseservice', 'razercentralservice', 'razerchromastreaming'], get desc() { return t('Servicios de sincronización y telemetría de periféricos Razer.'); } },
  // Corsair
  { id: 'corsair_icue', oem: 'Corsair', name: 'Corsair iCUE Services', serviceNames: ['corsairservice', 'corsairgamingaudioconfigservice'], get desc() { return t('Controlador de iluminación y métricas de Corsair.'); } },
];

export function matchOemService(serviceName, displayName = '') {
  const sLower = serviceName.toLowerCase().replace(/[^a-z0-9]/g, '');
  const dLower = displayName.toLowerCase().replace(/[^a-z0-9]/g, '');

  for (const sig of OEM_SIGNATURES) {
    for (const name of sig.serviceNames) {
      const cleanName = name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (sLower.includes(cleanName) || dLower.includes(cleanName)) {
        return sig;
      }
    }
  }
  return null;
}

export function parseServicesCsv(stdout) {
  if (!stdout || typeof stdout !== 'string') return [];
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  const services = [];

  for (const line of lines.slice(1)) {
    const parts = line.split(',').map((p) => p.trim());
    if (parts.length >= 4) {
      // Node, DisplayName, Name, StartMode, State
      services.push({
        displayName: parts[1] || parts[2],
        name: parts[2] || parts[1],
        startMode: parts[3] || 'Auto',
        state: parts[4] || 'Unknown',
      });
    }
  }
  return services;
}

export async function runOemDebloatScanNative(onOutput) {
  const paths = prepareReport('oemdebloat');
  const { today, reportPath } = paths;

  onOutput(t('Auditando servicios de fabricantes y suites OEM...'));
  let allServices = [];

  const r = await spawnCapture('wmic', [
    'service', 'get', 'DisplayName,Name,StartMode,State', '/format:csv',
  ], 10000);

  if (r.code === 0 && r.stdout) {
    allServices = parseServicesCsv(r.stdout);
  } else {
    // Fallback con PowerShell Get-CimInstance si wmic no está disponible o falla
    const ps = await spawnCapture('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Service | Select-Object DisplayName, Name, StartMode, State | ConvertTo-Json -Compress',
    ], 10000);
    if (ps.code === 0 && ps.stdout) {
      try {
        const parsed = JSON.parse(ps.stdout);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        allServices = list.map((s) => ({
          displayName: s.DisplayName || s.Name,
          name: s.Name,
          startMode: s.StartMode || 'Auto',
          state: s.State || 'Unknown',
        }));
      } catch {}
    }
  }

  // Windows siempre tiene servicios: una lista vacia es que no se pudo consultar.
  const unread = allServices.length === 0;
  const detectedOemServices = [];
  for (const s of allServices) {
    const match = matchOemService(s.name, s.displayName);
    if (match) {
      detectedOemServices.push({
        id: s.name,
        name: s.displayName,
        serviceName: s.name,
        oem: match.oem,
        desc: match.desc,
        startMode: s.startMode,
        state: s.state,
        isAuto: s.startMode.toLowerCase() === 'auto',
        recommendedManual: s.startMode.toLowerCase() === 'auto',
      });
    }
  }

  const lines = [
    t('# Reporte de Servicios y Bloatware OEM - {today}', { today }), '',
    t('## Resumen de Diagnóstico'), '',
    t('- **Servicios OEM Detectados**: {unread}', { unread: unread ? t('sin datos') : detectedOemServices.length }),
    t('- **Con inicio automático en arranque**: {unread}', { unread: unread ? t('sin datos') : detectedOemServices.filter((s) => s.isAuto).length }),
    '',
    t('## Lista de Servicios de Fabricantes'), '',
  ];

  lines.push('```');
  if (unread) {
    lines.push(t('Sin datos: no se pudieron consultar los servicios de Windows.'));
  } else if (detectedOemServices.length === 0) {
    lines.push(t('[LIMPIO] No se detectaron servicios pesados de fabricantes OEM.'));
  } else {
    detectedOemServices.forEach((s, idx) => {
      lines.push(`[${idx + 1}] [${s.oem}] ${s.name} (${s.serviceName}) -> ${s.startMode} [${s.state}]`);
    });
  }
  lines.push('```');
  lines.push('');

  finishReport(paths, lines, {
    date: today,
    reportPath,
    detectedCount: detectedOemServices.length,
    autoCount: detectedOemServices.filter((s) => s.isAuto).length,
    error: unread,
  }, onOutput, detectedOemServices);
}

export async function runOemDebloatActionNative(envVars, onOutput, onProgress) {
  const writeLog = makeLogger('oemdebloat', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const targetMode = envVars.MODE === 'disable' ? 'disabled' : 'demand'; // 'demand' = Manual
  const guard = makeGuard('oemdebloat', { dryRun, writeLog });

  const rawServices = String(envVars.SERVICES || envVars.ITEMS || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (rawServices.length === 0) {
    const err = new Error(t('No se seleccionó ningún servicio OEM para optimizar.'));
    err.statusCode = 400;
    throw err;
  }

  writeLog(t('Iniciando optimización de servicios OEM a modo [{targetMode}] (Modo: {mode})...', { targetMode: targetMode.toUpperCase(), mode: dryRun ? t('SIMULACIÓN') : t('APLICAR') }));

  for (let i = 0; i < rawServices.length; i++) {
    const svc = rawServices[i];
    if (onProgress) onProgress(Math.round(((i + 1) / rawServices.length) * 100));

    // Consultar estado previo del servicio con sc qc
    const qc = await spawnCapture('sc.exe', ['qc', svc]);
    const info = qc.code === 0 ? parseScQc(qc.stdout) : null;
    if (!info) {
      if (!dryRun) reportFailure(t('Leer el servicio {svc}', { svc }));
      writeLog(t('- {svc}: no se pudo leer su configuración actual; no se toca.', { svc }));
      continue;
    }
    if (!matchOemService(svc, info.displayName)) {
      writeLog(t('- {svc}: No es un servicio de fabricante conocido; no se toca.', { svc }));
      continue;
    }
    const prevStart = START_TYPE_BY_CODE[info.startTypeCode] || 'auto';

    if (prevStart === targetMode) {
      writeLog(t('- {svc}: Ya está configurado en inicio {targetMode}.', { svc, targetMode }));
      continue;
    }

    const result = await guard(
      t('Configurar servicio OEM {svc} a inicio {targetMode}', { svc, targetMode }),
      () => spawnCapture('sc.exe', ['config', svc, 'start=', targetMode]),
      {
        target: `Service\\${svc}`,
        previousValue: prevStart,
        newValue: targetMode,
      },
    );

    if (result.simulated) continue;
    if (result.ok) {
      writeLog(t('- {svc}: Configurado correctamente a inicio {targetMode}.', { svc, targetMode }));
    } else {
      writeLog(t('- Error configurando {svc}: {error}', { svc, error: errText(result) }));
    }
  }

  writeLog(t('Optimización de servicios OEM finalizada.'));
}
