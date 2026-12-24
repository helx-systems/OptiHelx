import os from 'node:os';
import { getSystemTelemetry } from './system.js';
import { getScanTimeline } from './shared.js';
import { listAllChanges } from './changes.js';
import { calculateHealthScore } from './healthscore.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Generador y Exportador de Informes Técnicos del Sistema
//
// Produce auditorías consolidadas en Markdown y JSON
// listas para técnicos, respaldos o análisis comparativos.
// ═══════════════════════════════════════════════════════

export async function generateSystemExport(status, format = 'markdown') {
  const telemetry = await getSystemTelemetry();
  const health = calculateHealthScore(status, telemetry);
  const { changes, unreadable } = listAllChanges();
  const timeline = getScanTimeline();
  const now = new Date();
  const dateStr = now.toISOString().replace(/T/, ' ').replace(/\..+/, '');

  if (format === 'json') {
    return JSON.stringify({
      generatedAt: dateStr,
      hostname: os.hostname(),
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      healthScore: health,
      telemetry,
      status,
      recentChanges: changes.slice(0, 20),
      unreadableJournals: unreadable,
      recentTimeline: timeline.slice(0, 20),
    }, null, 2);
  }

  // Markdown format
  const lines = [
    t('# Informe Técnico de Diagnóstico y Optimización del Sistema'),
    t('**Generado el**: {dateStr}', { dateStr }),
    t('**Equipo**: `{host}` | **Sistema Operativo**: Windows {release} ({arch})', { host: os.hostname(), release: os.release(), arch: os.arch() }),
    t('**Uptime**: {uptimeFormatted}', { uptimeFormatted: telemetry.system?.uptimeFormatted || t('Desconocido') }),
    '',
    '---',
    '',
    t('## 1. Puntuación Global de Salud del Sistema (Health Score)'),
    '',
    t('### **{score} / 100** — Grado: **{grade}**', { score: health.score, grade: health.grade }),
    '',
    t('| Pilar de Rendimiento | Puntuación Obtenida | Estado |'),
    '|---|---|---|',
  ];

  for (const b of health.breakdown || []) {
    lines.push(b.measured
      ? `| **${b.category}** | ${b.score} / ${b.max} pts | ${b.score === b.max ? t('Óptimo') : t('Requiere optimización')} |`
      : t('| **{category}** | - | Sin escanear |', { category: b.category }));
  }

  lines.push(
    '',
    '---',
    '',
    t('## 2. Telemetría de Hardware en Tiempo Real'),
    '',
    t('- **Carga de CPU**: {usagePercent}% ({model}, {cores} núcleos)', { usagePercent: telemetry.cpu?.usagePercent, model: telemetry.cpu?.model || t('Desconocido'), cores: telemetry.cpu?.cores || 0 }),
    t('- **Memoria RAM**: {usedGB} GB usados de {totalGB} GB ({usagePercent}% ocupado, {freeGB} GB libres)', { usedGB: telemetry.ram?.usedGB ?? 0, totalGB: telemetry.ram?.totalGB ?? 0, usagePercent: telemetry.ram?.usagePercent ?? 0, freeGB: telemetry.ram?.freeGB ?? 0 }),
    '',
    t('### Particiones de Disco'),
    t('| Unidad | Sistema de Archivos | Espacio Libre | Tamaño Total | Porcentaje Libre |'),
    '|---|---|---|---|---|',
  );

  for (const d of telemetry.disks || []) {
    lines.push(t('| **{drive}** | {filesystem} | {freeFormatted} | {totalFormatted} | {percentFree}% libre |', { drive: d.drive, filesystem: d.filesystem || 'NTFS', freeFormatted: d.freeFormatted, totalFormatted: d.totalFormatted, percentFree: d.percentFree }));
  }

  lines.push('', '---', '', t('## 3. Estado de los Módulos de Optimización'), '');
  lines.push(t('| Módulo | Último Escaneo | Métrica Clave |'));
  lines.push('|---|---|---|');

  if (status.cleanup) {
    const { temp, browserCache, downloads, recycleBin } = status.cleanup;
    const recoverableMB = [temp, browserCache, downloads, recycleBin].reduce((sum, c) => sum + (c?.total_mb || 0), 0);
    lines.push(t('| **Limpieza de Disco** | {lastScan} | {recoverable} MB recuperables |', { lastScan: status.cleanup.lastScan || t('Nunca'), recoverable: Math.round(recoverableMB) }));
  }
  if (status.startup) {
    lines.push(t('| **Inicio de Windows** | {lastScan} | {count} elementos en inicio |', { lastScan: status.startup.lastScan || t('Nunca'), count: status.startup.startupPrograms?.count || 0 }));
  }
  if (status.ram) {
    lines.push(t('| **Optimización de RAM** | {lastScan} | {usedMB} de {totalMB} MB en uso |', { lastScan: status.ram.lastScan || t('Nunca'), usedMB: status.ram.usedMB || 0, totalMB: status.ram.totalMB || 0 }));
  }
  if (status.gaming) {
    lines.push(t('| **Gaming & GPU** | {lastScan} | {optimizedCount}/{total} ajustes activos |', { lastScan: status.gaming.lastScan || t('Nunca'), optimizedCount: status.gaming.optimizedCount || 0, total: status.gaming.total || 6 }));
  }
  if (status.integrity) {
    lines.push(t('| **Integridad DISM/SFC** | {lastScan} | DISM: {dism} · SFC: {sfc} |', { lastScan: status.integrity.lastScan || t('Nunca'), dism: t(status.integrity.dismStatus || 'sin revisar'), sfc: t(status.integrity.sfcStatus || 'sin revisar') }));
  }
  if (status.contextmenu) {
    lines.push(t('| **Menú Clic Derecho** | {lastScan} | {activeThirdParty} extensiones de terceros activas |', { lastScan: status.contextmenu.lastScan || t('Nunca'), activeThirdParty: status.contextmenu.activeThirdParty || 0 }));
  }
  if (status.oemdebloat) {
    lines.push(t('| **Debloat OEM** | {lastScan} | {autoCount} servicios OEM automáticos |', { lastScan: status.oemdebloat.lastScan || t('Nunca'), autoCount: status.oemdebloat.autoCount || 0 }));
  }

  lines.push('', '---', '', t('## 4. Últimos Cambios y Optimizaciones Aplicadas'), '');
  if (unreadable.length > 0) lines.push(t('**Aviso**: el diario de {unreadable} está dañado; faltan sus cambios.', { unreadable: unreadable.join(', ') }), '');
  if (changes.length === 0) {
    lines.push(t('*No hay cambios registrados en el diario de auditoría.*'));
  } else {
    lines.push(t('| Fecha | Módulo | Acción | Reversible |'));
    lines.push('|---|---|---|---|');
    for (const c of changes.slice(0, 15)) {
      lines.push(`| ${c.at || ''} | \`${c.module}\` | ${c.action || ''} | ${c.undoneAt ? t('Deshecho') : c.reversible ? t('Sí') : t('No')} |`);
    }
  }

  lines.push('', '---', '', t('*Informe generado automáticamente por OptiHelx.*'));

  return lines.join('\n');
}
