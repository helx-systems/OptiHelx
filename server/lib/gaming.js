import {
  spawnCapture, makeLogger, makeGuard, prepareReport, finishReport, errText, reportFailure, readRegPrevious,
} from './shared.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Optimizador de Rendimiento Gaming & GPU
//
// Audita y ajusta configuraciones de bajo nivel de Windows
// para reducir la latencia de entrada (input lag), mejorar
// el frame-pacing y priorizar la GPU/CPU en juegos.
// ═══════════════════════════════════════════════════════

export const GAMING_SETTINGS = [
  {
    id: 'hags',
    name: 'Hardware-Accelerated GPU Scheduling (HAGS)',
    get desc() { return t('Permite a la GPU gestionar directamente su memoria de video, reduciendo la latencia de CPU.'); },
    key: 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers',
    value: 'HwSchMode',
    type: 'REG_DWORD',
    optimizedValue: '2',
    get optimizedLabel() { return t('Activado (Modo 2)'); },
    get defaultLabel() { return t('Desactivado o por defecto'); },
  },
  {
    id: 'gamemode',
    get name() { return t('Modo de Juego de Windows (Game Mode)'); },
    get desc() { return t('Prioriza hilos de procesamiento y previene que tareas secundarias interrumpan el juego activo.'); },
    key: 'HKCU\\Software\\Microsoft\\GameBar',
    value: 'AllowAutoGameMode',
    type: 'REG_DWORD',
    optimizedValue: '1',
    get optimizedLabel() { return t('Activado (1)'); },
    get defaultLabel() { return t('Desactivado (0)'); },
  },
  {
    id: 'gamedvr',
    get name() { return t('Desactivar Game DVR en Segundo Plano'); },
    get desc() { return t('Evita que Windows grabe video constantemente en segundo plano, eliminando micro-stuttering.'); },
    key: 'HKCU\\System\\GameConfigStore',
    value: 'GameDVR_Enabled',
    type: 'REG_DWORD',
    optimizedValue: '0',
    get optimizedLabel() { return t('Desactivado (Sin sobrecarga)'); },
    get defaultLabel() { return t('Activado (Grabando)'); },
  },
  {
    id: 'fse',
    get name() { return t('Optimización de Pantalla Completa y Ventana'); },
    get desc() { return t('Mejora el paso de frames en juegos ejecutados en modo ventana sin bordes.'); },
    key: 'HKCU\\System\\GameConfigStore',
    value: 'GameDVR_FSEBehaviorMode',
    type: 'REG_DWORD',
    optimizedValue: '2',
    get optimizedLabel() { return t('Optimizado (2)'); },
    get defaultLabel() { return t('Por defecto (0)'); },
  },
  {
    id: 'networkThrottle',
    get name() { return t('Desactivar Network Throttling Multimedia'); },
    get desc() { return t('Evita la limitación artificial del tráfico de red en Windows cuando hay juegos o audio activo.'); },
    key: 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile',
    value: 'NetworkThrottlingIndex',
    type: 'REG_DWORD',
    optimizedValue: '4294967295', // 0xFFFFFFFF
    get optimizedLabel() { return t('Sin limitación (0xFFFFFFFF)'); },
    get defaultLabel() { return t('Limitado (10/Default)'); },
  },
  {
    id: 'systemResponsiveness',
    get name() { return t('Prioridad de Rendimiento (System Responsiveness)'); },
    get desc() { return t('Asigna el 100% de la capacidad de procesamiento al juego en primer plano.'); },
    key: 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile',
    value: 'SystemResponsiveness',
    type: 'REG_DWORD',
    optimizedValue: '0',
    get optimizedLabel() { return t('100% para juegos (0)'); },
    get defaultLabel() { return t('20% reservado (20)'); },
  },
];

export function parseRegDword(stdout) {
  if (!stdout || typeof stdout !== 'string') return null;
  const m = stdout.match(/0x([\da-fA-F]+)/);
  return m ? String(parseInt(m[1], 16)) : null;
}

export function isOptimized(setting, currentValue) {
  if (currentValue === null) return false;
  return currentValue === setting.optimizedValue;
}

/**
 * Detecta la tarjeta gráfica activa mediante wmic.
 */
async function detectActiveGPU() {
  try {
    const { stdout, code } = await spawnCapture('wmic', [
      'path', 'win32_VideoController', 'get', 'Name,DriverVersion', '/format:csv',
    ], 3000);

    if (code === 0 && stdout) {
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      for (const line of lines.slice(1)) {
        const parts = line.split(',').map((s) => s.trim());
        if (parts.length >= 3 && parts[1] && parts[2]) {
          return {
            name: parts[2] || parts[1],
            driverVersion: parts[1] || 'N/A',
          };
        }
      }
    }
  } catch {
    // Fallback
  }

  try {
    const ps = await spawnCapture('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion | ConvertTo-Json -Compress',
    ], 4000);
    if (ps.code === 0 && ps.stdout) {
      const raw = JSON.parse(ps.stdout);
      const gpu = Array.isArray(raw) ? raw[0] : raw;
      if (gpu?.Name) {
        return {
          name: gpu.Name,
          driverVersion: gpu.DriverVersion || 'N/A',
        };
      }
    }
  } catch {}

  return null;
}

export async function runGamingScanNative(onOutput) {
  const paths = prepareReport('gaming');
  const { today, reportPath } = paths;

  onOutput(t('Consultando hardware gráfico y ajustes de latencia...'));
  const gpu = await detectActiveGPU();

  let optimizedCount = 0;
  const results = [];

  for (const setting of GAMING_SETTINGS) {
    const r = await spawnCapture('reg', ['query', setting.key, '/v', setting.value]);
    // 1 es "sin configurar"; cualquier otro fallo es no saber como esta.
    const currentValue = r.code === 0 ? parseRegDword(r.stdout) : null;
    const unknown = r.code !== 1 && currentValue === null;

    const optimized = isOptimized(setting, currentValue);
    if (optimized) optimizedCount++;

    results.push({
      id: setting.id,
      name: setting.name,
      desc: setting.desc,
      optimized,
      unknown,
      currentValue,
      currentLabel: unknown ? t('sin datos') : optimized ? setting.optimizedLabel : setting.defaultLabel,
      key: setting.key,
      value: setting.value,
      type: setting.type,
      targetValue: setting.optimizedValue,
    });
  }

  const lines = [
    t('# Reporte de Optimización Gaming & GPU - {today}', { today }), '',
    t('## Hardware Gráfico Detectado'), '',
    `- **GPU**: ${gpu?.name ?? t('sin datos')}`,
    t('- **Versión de Controlador**: {driverVersion}', { driverVersion: gpu?.driverVersion ?? t('sin datos') }),
    '',
    t('## Estado de Ajustes de Rendimiento ({length} analizados)', { length: GAMING_SETTINGS.length }), '',
  ];

  lines.push('```');
  results.forEach((s, i) => {
    const status = s.unknown ? t('[SIN DATOS]') : s.optimized ? t('[OPTIMIZADO]') : t('[PENDIENTE]');
    lines.push(`[${i + 1}] ${status} ${s.name} (${s.currentLabel})`);
  });
  lines.push('```');
  lines.push('');

  const unreadCount = results.filter((s) => s.unknown).length;
  const pendingCount = results.length - optimizedCount - unreadCount;
  lines.push(t('## Resumen'), '');
  lines.push(t('- Ajustes optimizados: {optimizedCount} / {length}', { optimizedCount, length: GAMING_SETTINGS.length }));
  lines.push(t('- Ajustes pendientes de aceleración: {pendingCount}', { pendingCount }));
  if (unreadCount) lines.push(t('- Sin datos (no se pudo leer): {unreadCount}', { unreadCount }));

  finishReport(paths, lines, {
    date: today,
    reportPath,
    gpu: gpu?.name ?? null,
    optimizedCount,
    pendingCount,
    error: !gpu || unreadCount > 0,
    total: GAMING_SETTINGS.length,
  }, onOutput, results);
}

export async function runGamingActionNative(envVars, onOutput, onProgress) {
  const writeLog = makeLogger('gaming', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const guard = makeGuard('gaming', { dryRun, writeLog });

  const rawSettings = String(envVars.SETTINGS || envVars.ITEMS || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (rawSettings.length === 0) {
    const err = new Error(t('No se seleccionó ningún ajuste para optimizar.'));
    err.statusCode = 400;
    throw err;
  }

  const targets = GAMING_SETTINGS.filter((s) => rawSettings.includes(s.id));
  for (const id of rawSettings) {
    if (!GAMING_SETTINGS.some((s) => s.id === id)) {
      writeLog(t('- Omitiendo ajuste desconocido: {id}', { id }));
    }
  }

  writeLog(t('Iniciando optimización Gaming & GPU (Modo: {mode})...', { mode: dryRun ? t('SIMULACIÓN') : t('APLICAR') }));

  for (let i = 0; i < targets.length; i++) {
    const setting = targets[i];
    if (onProgress) onProgress(Math.round(((i + 1) / targets.length) * 100));

    const check = await readRegPrevious(setting.key, setting.value, setting.type);
    const prevVal = check.value;
    if (!check.ok) {
      if (!dryRun) reportFailure(t('Leer {name}', { name: setting.name }));
      writeLog(t('- {name}: no se pudo leer su valor actual; no se toca.', { name: setting.name }));
      continue;
    }

    if (prevVal === setting.optimizedValue) {
      writeLog(t('- {name}: Ya está optimizado.', { name: setting.name }));
      continue;
    }

    const regTarget = `${setting.key}\\${setting.value}`;
    const result = await guard(
      t('Optimizar {name}: {key}\\{value} = {optimizedValue}', { name: setting.name, key: setting.key, value: setting.value, optimizedValue: setting.optimizedValue }),
      () => spawnCapture('reg', [
        'add', setting.key, '/v', setting.value, '/t', setting.type,
        '/d', setting.optimizedValue, '/f',
      ]),
      {
        target: regTarget,
        settingId: setting.id,
        valueType: setting.type,
        newValue: setting.optimizedValue,
        previousValue: prevVal,
      },
    );

    if (result.simulated) continue;
    if (result.ok) {
      writeLog(t('- {name}: Optimizado correctamente ({optimizedLabel})', { name: setting.name, optimizedLabel: setting.optimizedLabel }));
    } else {
      writeLog(t('- Error al optimizar {name}: {error}', { name: setting.name, error: errText(result) }));
    }
  }

  writeLog(t('Optimización Gaming & GPU finalizada.'));
}
