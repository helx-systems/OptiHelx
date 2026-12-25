#!/usr/bin/env node
import { getConsolidatedStatus } from './lib/status.js';
import { getProfiles, applyProfile } from './lib/profiles.js';
import { calculateHealthScore } from './lib/healthscore.js';
import { getSystemTelemetry } from './lib/system.js';
import { VALID_MODULES, collectFailures, failureMessage, validateModule } from './lib/shared.js';
import { DEFAULT_SCAN_ARGS, SCAN_HANDLERS } from './lib/scans.js';
import { releaseLock, waitForLock } from './lib/lock.js';
import { runCleanupActionNative } from './lib/cleanup.js';
import { runRamActionNative } from './lib/ram.js';
import { runSmartDiskActionNative } from './lib/smartdisk.js';
import { runShaderCacheActionNative } from './lib/shadercache.js';
import { runNetworkActionNative } from './lib/network.js';
import { startLanguage } from './lib/language.js';
import { t } from '../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// OptiHelx — CLI Headless (server/cli.js)
// ═══════════════════════════════════════════════════════

startLanguage();

const args = process.argv.slice(2);
const command = (args[0] || '').toLowerCase();
const target = (args[1] || '').toLowerCase();
const isDryRun = args.includes('--dry-run') || args.includes('-d');
const isJson = args.includes('--json') || args.includes('-j');

const logProgress = isJson
  ? (msg) => process.stderr.write(`${msg}\n`)
  : (msg) => console.log(msg);

function printHelp() {
  console.log(t('\nUso: optihelx <comando> [opciones]\n\nComandos disponibles:\n  status                Muestra el estado consolidado de todos los módulos\n  health                Calcula el Health Score del sistema (0-100)\n  profiles              Lista los perfiles de optimización disponibles\n  profile <id>          Aplica un perfil predefinido (gaming, work, battery, dev)\n  scan <módulo>         Escanea un módulo y guarda su reporte (no cambia nada)\n  clean                 Ejecuta la limpieza segura de archivos temporales\n  ram                   Libera memoria en espera (no cierra programas)\n  trim                  Ejecuta TRIM en todas las unidades SSD\n  shaders               Purga la caché de sombreadores de GPU\n  dns                   Purga y renueva la caché de resolución DNS\n\nOpciones:\n  --dry-run, -d         Modo simulación (no realiza cambios reales)\n  --json, -j            Emite salida formateada en JSON\n  --help, -h            Muestra esta ayuda\n'));
}

async function main() {
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return;
  }

  if (['profile', 'clean', 'ram', 'trim', 'shaders', 'dns', 'network'].includes(command) && !isDryRun) await waitForLock();

  if (command === 'scan') {
    validateModule(target);
    await SCAN_HANDLERS[target](...(DEFAULT_SCAN_ARGS[target] ?? []), (line) => logProgress(`  ${line}`));
    if (isJson) console.log(JSON.stringify(getConsolidatedStatus()[target]));
    return;
  }

  if (command === 'status') {
    const status = getConsolidatedStatus();
    if (isJson) {
      console.log(JSON.stringify(status, null, 2));
    } else {
      console.log(t('=== ESTADO CONSOLIDADO DEL SISTEMA (OptiHelx) ==='));
      console.log(t('Módulos registrados: {count}', { count: VALID_MODULES.length }));
      for (const [key, data] of Object.entries(status)) {
        console.log(t('  - [{key}] Último escaneo: {lastScan}', { key: key.padEnd(16), lastScan: data.lastScan || t('Pendiente') }));
      }
    }
    return;
  }

  if (command === 'health') {
    const status = getConsolidatedStatus();
    const telemetry = await getSystemTelemetry();
    const health = calculateHealthScore(status, telemetry);
    if (isJson) {
      console.log(JSON.stringify(health, null, 2));
    } else {
      console.log(t('\n=== HEALTH SCORE DEL SISTEMA: {score}/100 [{grade}] ===', { score: health.score, grade: health.grade || t('Óptimo') }));
      console.log(t('\nMétricas evaluadas:'));
      for (const m of health.breakdown || []) {
        console.log(`  - ${m.category}: ${m.measured ? `${m.score}/${m.max} pts` : t('sin escanear')}`);
      }
      if (health.quickFixes && health.quickFixes.length > 0) {
        console.log(t('\nAcciones recomendadas inmediatas:'));
        for (const f of health.quickFixes) {
          console.log(`  * [${f.module}] ${f.title}: ${f.desc}`);
        }
      }
    }
    return;
  }

  if (command === 'profiles') {
    const list = getProfiles();
    if (isJson) {
      console.log(JSON.stringify(list, null, 2));
    } else {
      console.log(t('\n=== PERFILES DE OPTIMIZACIÓN DISPONIBLES ==='));
      for (const p of list) {
        console.log(`\n[${p.id}] ${p.name}`);
        console.log(t('  Descripción: {desc}', { desc: p.desc }));
        console.log(t('  Pasos: {stepCount} módulos', { stepCount: p.stepCount }));
      }
    }
    return;
  }

  if (command === 'profile') {
    if (!target) {
      console.error(t('Error: Debes especificar el ID del perfil (ej. optihelx profile gaming)'));
      process.exit(1);
    }
    logProgress(t('Aplicando perfil \'{target}\' (dryRun: {isDryRun})...\n', { target, isDryRun }));
    const res = await applyProfile(target, { dryRun: isDryRun }, (line) => logProgress(`  ${line}`));
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(t('\nResultado: {ok}', { ok: res.ok ? t('Éxito') : t('Con errores') }));
    }
    return;
  }

  if (command === 'clean') {
    logProgress(t('Ejecutando limpieza segura de temporales (dryRun: {isDryRun})...', { isDryRun }));
    const res = await runCleanupActionNative(
      { DRY_RUN: isDryRun ? 'true' : 'false', CLEAN_CATEGORIES: 'temp,thumbnails,devCache' },
      (line) => logProgress(`  ${line}`),
    );
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(t('\nLimpieza completada.'));
    }
    return;
  }

  if (command === 'ram') {
    logProgress(t('Ejecutando optimización de memoria RAM (dryRun: {isDryRun})...', { isDryRun }));
    const res = await runRamActionNative(
      { DRY_RUN: isDryRun ? 'true' : 'false', CLEAN_MODE: 'soft', MIN_RAM_MB: '50', GLOBAL_OPTIMIZE: 'true' },
      (line) => logProgress(`  ${line}`),
    );
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(t('\nOptimización de memoria RAM completada.'));
    }
    return;
  }

  if (command === 'trim') {
    logProgress(t('Ejecutando TRIM en unidades SSD (dryRun: {isDryRun})...', { isDryRun }));
    const res = await runSmartDiskActionNative(
      { DRY_RUN: isDryRun ? 'true' : 'false' },
      (line) => logProgress(`  ${line}`),
    );
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(t('\nOptimización TRIM completada.'));
    }
    return;
  }

  if (command === 'shaders') {
    logProgress(t('Purgando caché de sombreadores GPU (dryRun: {isDryRun})...', { isDryRun }));
    const res = await runShaderCacheActionNative(
      { DRY_RUN: isDryRun ? 'true' : 'false' },
      (line) => logProgress(`  ${line}`),
    );
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(t('\nPurga de shaders completada.'));
    }
    return;
  }

  if (command === 'dns' || command === 'network') {
    logProgress(t('Purgando y refrescando caché DNS (dryRun: {isDryRun})...', { isDryRun }));
    const res = await runNetworkActionNative(
      { DRY_RUN: isDryRun ? 'true' : 'false' },
      (line) => logProgress(`  ${line}`),
    );
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(t('\nPurga de caché DNS completada.'));
    }
    return;
  }

  console.error(t('Comando desconocido: \'{command}\'. Usa \'optihelx --help\' para ver la lista de comandos.', { command }));
  process.exit(1);
}

collectFailures(main).finally(releaseLock).then(({ failures }) => {
  if (failures.length) {
    console.error(`Error: ${failureMessage(failures)}`);
    process.exitCode = 1;
  }
}).catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
