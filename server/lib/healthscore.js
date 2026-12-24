import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Motor de Diagnóstico Global y Health Score (0-100)
//
// Evalúa el estado integral de la máquina a través de 6
// pilares clave (Almacenamiento, Memoria, Inicio, Updates,
// Privacidad y Rendimiento) y sugiere acciones inmediatas.
// ═══════════════════════════════════════════════════════

// Lo que "Optimizar Todo" no toca: apagar dispositivos pide decision expresa.
export const QUICK_PRIVACY_EXCLUDED = ['location', 'camera', 'microphone'];

export function calculateHealthScore(status = {}, telemetry = {}) {
  const breakdown = [];
  // Sin escaneo, o con uno que no pudo leer, no hay medida: el pilar no suma a la nota.
  const scanned = (section, failed) => section.lastScan !== null && !failed;
  const { cleanup: c = {}, updates: u = {} } = status;
  const failed = {
    cleanup: c.temp?.error || c.browserCache?.error,
    ram: status.ram?.error,
    startup: status.startup?.startupPrograms?.error,
    updates: u.winget?.error || u.pip?.error || u.npm?.error,
    privacy: status.privacy?.error,
    gaming: status.gaming?.error,
  };
  const quickFixes = [];

  // 1. Almacenamiento (Peso: 20 pts)
  let storageScore = 20;
  const cleanup = status.cleanup || {};
  const tempMb = (cleanup.temp?.total_mb || 0) + (cleanup.browserCache?.total_mb || 0);
  if (tempMb > 5120) { // > 5 GB
    storageScore -= 12;
  } else if (tempMb > 1024) { // > 1 GB
    storageScore -= 6;
  }
  if (tempMb > 500) {
    quickFixes.push({
      id: 'cleanup',
      title: t('Limpieza de temporales y caché'),
      desc: t('Recuperar aproximadamente {tempMb} GB de archivos residuales.', { tempMb: (tempMb / 1024).toFixed(1) }),
      module: 'cleanup',
      actionEndpoint: '/action/cleanup',
      safety: 'SAFE',
    });
  }
  storageScore = Math.max(0, storageScore);
  breakdown.push({ module: 'cleanup', category: t('Almacenamiento'), score: storageScore, max: 20, measured: scanned(cleanup, failed.cleanup) });

  // 2. Memoria RAM (Peso: 20 pts)
  let ramScore = 20;
  const ram = status.ram || {};
  const ramMeasure = (scanned(ram, failed.ram) ? ram.usagePercent ?? ram.usedPercent : undefined)
    ?? telemetry.ram?.usagePercent ?? telemetry.ram?.usedPercent;
  const ramUsage = ramMeasure ?? 0;
  if (ramUsage > 85) {
    ramScore -= 12;
  } else if (ramUsage > 70) {
    ramScore -= 6;
  }
  if ((ram.knownProcesses || 0) > 0 && ramUsage > 65) {
    quickFixes.push({
      id: 'ram',
      title: t('Liberar memoria RAM inactiva'),
      desc: t('Optimizar {knownProcesses} procesos seguros en segundo plano.', { knownProcesses: ram.knownProcesses }),
      module: 'ram',
      actionEndpoint: '/action/ram',
      safety: 'SAFE',
    });
  }
  ramScore = Math.max(0, ramScore);
  breakdown.push({ module: 'ram', category: t('Memoria RAM'), score: ramScore, max: 20, measured: scanned(ram, failed.ram) || ramMeasure !== undefined });

  // 3. Inicio y Arranque (Peso: 15 pts)
  let startupScore = 15;
  const startup = status.startup || {};
  const startupCount = startup.startupPrograms?.count || 0;
  if (startupCount > 10) {
    startupScore -= 8;
  } else if (startupCount > 5) {
    startupScore -= 4;
  }
  startupScore = Math.max(0, startupScore);
  breakdown.push({ module: 'startup', category: t('Inicio de Sistema'), score: startupScore, max: 15, measured: scanned(startup, failed.startup) });

  // 4. Actualizaciones de Software (Peso: 15 pts)
  let updatesScore = 15;
  const updates = status.updates || {};
  const pendingUpdates = (updates.winget?.count || 0) + (updates.pip?.count || 0) + (updates.npm?.count || 0);
  if (pendingUpdates > 10) {
    updatesScore -= 10;
  } else if (pendingUpdates > 0) {
    updatesScore -= Math.min(8, pendingUpdates * 2);
  }
  updatesScore = Math.max(0, updatesScore);
  breakdown.push({ module: 'updates', category: t('Actualizaciones'), score: updatesScore, max: 15, measured: scanned(updates, failed.updates) });

  // 5. Privacidad y Seguridad (Peso: 15 pts)
  let privacyScore = 15;
  const privacy = status.privacy || {};
  const hasPrivacyScan = privacy.unprotectedCount !== undefined || privacy.hardenedCount !== undefined;
  const unhardened = hasPrivacyScan
    ? (privacy.unprotectedCount ?? ((privacy.totalSettings || 8) - (privacy.hardenedCount || 0)))
    : 0;
  if (unhardened > 4) {
    privacyScore -= 8;
  } else if (unhardened > 0) {
    privacyScore -= unhardened * 1.5;
  }
  // El boton solo se ofrece por lo que de verdad va a cambiar. Un reporte viejo
  // no trae pendingIds: se ofrece sin conteo hasta el proximo escaneo.
  const quickIds = privacy.pendingIds?.filter((id) => !QUICK_PRIVACY_EXCLUDED.includes(id));
  if (unhardened > 0 && quickIds?.length !== 0) {
    quickFixes.push({
      id: 'privacy',
      title: t('Proteger ajustes de privacidad y telemetría'),
      desc: t('Aplicar configuración segura a {quickIds}. Ubicación, cámara y micrófono no se tocan.', { quickIds: quickIds ? t('{quickIds} opciones de Windows', { quickIds: quickIds.length }) : t('las opciones pendientes') }),
      module: 'privacy',
      actionEndpoint: '/action/privacy',
      safety: 'SAFE',
    });
  }
  privacyScore = Math.max(0, Math.round(privacyScore));
  breakdown.push({ module: 'privacy', category: t('Privacidad'), score: privacyScore, max: 15, measured: scanned(privacy, failed.privacy) });

  // 6. Rendimiento Gráfico & Gaming (Peso: 15 pts)
  let gamingScore = 15;
  const gaming = status.gaming || {};
  const pendingGaming = gaming.pendingCount || 0;
  if (pendingGaming > 3) {
    gamingScore -= 8;
  } else if (pendingGaming > 0) {
    gamingScore -= pendingGaming * 2;
  }
  if (pendingGaming > 0) {
    quickFixes.push({
      id: 'gaming',
      title: t('Acelerar latencia y Modo de Juego'),
      desc: t('Optimizar {pendingGaming} ajustes de GPU scheduling y frame pacing.', { pendingGaming }),
      module: 'gaming',
      actionEndpoint: '/action/gaming',
      safety: 'SAFE',
    });
  }
  gamingScore = Math.max(0, Math.round(gamingScore));
  breakdown.push({ module: 'gaming', category: t('Rendimiento & Gaming'), score: gamingScore, max: 15, measured: scanned(gaming, failed.gaming) });

  // Nunca se ofrece aplicar cambios en un modulo que no se escaneo.
  const offered = quickFixes.filter((f) => scanned(status[f.module] || {}, failed[f.module]));

  const measured = breakdown.filter((b) => b.measured);
  const sum = (key) => measured.reduce((acc, b) => acc + b[key], 0);
  const score = measured.length ? Math.round((sum('score') / sum('max')) * 100) : null;

  let grade = t('Excelente');
  let badgeTone = 'is-success';
  if (measured.length < breakdown.length) {
    grade = t('Parcial');
    badgeTone = 'is-warning';
  } else if (score < 50) {
    grade = t('Crítico');
    badgeTone = 'is-danger';
  } else if (score < 75) {
    grade = t('Regular');
    badgeTone = 'is-warning';
  } else if (score < 90) {
    grade = t('Bueno');
    badgeTone = 'is-primary';
  }

  return {
    score,
    grade,
    badgeTone,
    breakdown,
    quickFixes: offered,
    fixableCount: offered.length,
  };
}
