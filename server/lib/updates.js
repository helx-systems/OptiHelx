import { existsSync } from 'fs';
import { join } from 'path';
import {
  spawnCapture, commandExists, padRight,
  makeLogger, makeGuard, prepareReport, finishReport, reportFailure, errText, LONG_COMMAND_MS, loadItems,
} from './shared.js';

// ═══════════════════════════════════════════════════════
// Escaneo y Aplicación de Actualizaciones (updates.js)
//
// Detecta e instala actualizaciones de paquetes (winget, pip, npm, choco).
// Ejecuta las instalaciones secuencialmente con flags silenciosos
// para evitar superposición de diálogos UAC o instaladores concurrentes.
// ═══════════════════════════════════════════════════════

const SYSTEM_SCOPE_PATTERNS = [
  /\.sdk\./i,
  /\.wsl/i,
  /vigem/i,
  /\.visualstudio\./i,
  /nvidia/i,
  /driver/i,
  /openal/i,
  /physx/i,
];

export function classifyAndFilterUpdates(items = []) {
  return items.map((it) => {
    const isUnknownVersion = !it.currentVersion || String(it.currentVersion).toLowerCase() === 'unknown';
    const isSystemScope = SYSTEM_SCOPE_PATTERNS.some((p) => p.test(it.id) || p.test(it.name));
    const source = (it.source || '').toLowerCase() === 'msstore' ? 'msstore' : (it.source || 'winget');

    return {
      ...it,
      source,
      isUnknownVersion,
      isSystemScope,
      recommendedUpdate: !isUnknownVersion,
    };
  });
}

const SYSTEM_IMMUNE_PROCESSES = new Set([
  'services', 'system', 'svchost', 'smss', 'csrss', 'wininit', 'lsass',
  'runtimebroker', 'taskhostw', 'explorer', 'dwm', 'ctfmon', 'conhost',
  'cmd', 'powershell', 'pwsh', 'wslservice', 'sihost', 'shellexperiencehost',
  'startmenuexperiencehost', 'applicationframehost', 'securityhealthservice',
  'fontdrvhost', 'searchhost', 'searchindexer', 'textinputhost', 'msedgewebview2',
]);

const KNOWN_PACKAGE_PROCESSES = {
  'microsoft.edge': ['msedge'],
  'microsoft.visualstudiocode': ['code'],
  'sst.opencode': ['opencode'],
  'sst.opencodedesktop': ['opencode'],
  'anysphere.cursor': ['cursor'],
  'discord.discord': ['discord'],
  'spotify.spotify': ['spotify'],
  'obsidian.obsidian': ['obsidian'],
  'google.chrome': ['chrome'],
  'mozilla.firefox': ['firefox'],
  'valve.steam': ['steam'],
  'telegram.telegramdesktop': ['telegram'],
  'slacktechnologies.slack': ['slack'],
  'notion.notion': ['notion'],
};

export function getBlockingProcessForPackage(packageId = '', packageName = '', activeProcesses = []) {
  if (!packageId && !packageName) return null;

  const lowId = packageId.toLowerCase();
  const known = KNOWN_PACKAGE_PROCESSES[lowId];
  if (known) {
    for (const proc of activeProcesses) {
      const p = proc.toLowerCase().replace(/\.exe$/i, '');
      if (known.includes(p)) return proc;
    }
    return null;
  }

  const idParts = lowId.split('.');
  const lastPart = idParts[idParts.length - 1] || '';
  const cleanName = packageName.toLowerCase().replace(/[^a-z0-9]/g, '');

  const candidates = new Set([
    lastPart,
    lastPart.replace(/desktop$/i, ''),
    cleanName,
  ]);

  if (lowId.includes('visualstudiocode')) candidates.add('code');
  if (lowId.includes('cursor')) candidates.add('cursor');
  if (lowId.includes('opencode')) candidates.add('opencode');

  for (const proc of activeProcesses) {
    const p = proc.toLowerCase().replace(/\.exe$/i, '');
    if (SYSTEM_IMMUNE_PROCESSES.has(p)) continue;

    for (const c of candidates) {
      if (c && c.length >= 3) {
        if (p === c || (c.length >= 4 && p.startsWith(c))) {
          return proc;
        }
      }
    }
  }

  return null;
}

async function getActiveProcessNames() {
  try {
    const r = await spawnCapture('tasklist.exe', ['/FO', 'CSV', '/NH']);
    if (r.code !== 0 || !r.stdout) return [];
    return r.stdout
      .split(/\r?\n/)
      .map((line) => {
        const m = line.match(/^"([^"]+)"/);
        return m ? m[1].replace(/\.exe$/i, '').toLowerCase() : '';
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function buildWingetUpgradeArgs(item = {}, options = {}) {
  const { silent = true } = options;
  const isMsStore = (item.source || '').toLowerCase() === 'msstore' || (item.id || '').startsWith('XP');
  const source = isMsStore ? 'msstore' : (item.source || 'winget');

  const args = [
    'upgrade',
    '--id', item.id,
    '--exact',
    '--source', source,
    '--accept-source-agreements',
    '--accept-package-agreements',
    '--disable-interactivity',
  ];

  if (silent && !isMsStore) {
    args.push('--silent');
  }

  return args;
}

export async function checkWingetUpdates() {
  if (!(await commandExists('winget'))) {
    return { count: 0, error: false, items: [], block: 'winget no está disponible en este sistema.' };
  }
  const r = await spawnCapture('winget', [
    'upgrade', '--disable-interactivity', '--accept-source-agreements',
  ]);
  // Los titulos salen en el idioma de Windows; la linea de guiones y el orden no cambian.
  const lines = r.stdout.split(/\r?\n/).map((l) => l.split('\r').pop());
  const isRule = (l) => /^-{5,}\s*$/.test(l);
  const rule = lines.findIndex(isRule);
  if (rule < 1) {
    // Codigos con que winget dice "no hay ninguna"; Node los entrega sin signo.
    const none = [0, -1978335212, -1978335189].includes(r.code | 0);
    return none
      ? { count: 0, error: false, items: [], block: 'Todo actualizado.' }
      : { count: 0, error: true, items: [], block: `Error al ejecutar winget: ${errText(r) || 'código ' + r.code}` };
  }

  const header = lines[rule - 1];
  const [, idCol, verCol, availCol, sourceCol] = [...header.matchAll(/\S+/g)].map((m) => m.index);
  // Puede venir una segunda tabla (paquetes que hay que pedir por nombre): no entra.
  const next = lines.findIndex((l, n) => n > rule && isRule(l));
  const rows = lines.slice(rule + 1, next < 0 ? undefined : next - 1);

  const items = [];
  const dataRows = [];
  for (const row of rows) {
    const [name, id, currentVersion, availableVersion, source] = [[0, idCol], [idCol, verCol], [verCol, availCol], [availCol, sourceCol], [sourceCol]]
      .map(([from, to]) => (from === undefined ? '' : row.slice(from, to).trim()));
    // El pie ("2 actualizaciones disponibles.") no llega a la columna de version nueva.
    if (!name || !id || !availableVersion) continue;
    dataRows.push(row);
    items.push({ id, name, manager: 'winget', currentVersion, availableVersion, source: source || 'winget' });
  }

  const count = items.length;
  const block = count === 0 ? 'Todo actualizado.' : '```\n' + [header, ...dataRows].join('\n') + '\n```';
  return { count, error: false, items, block };
}

export async function checkPipUpdates() {
  if (!(await commandExists('pip'))) {
    return { count: 0, error: false, items: [], block: 'pip no está disponible en este sistema.' };
  }
  const r = await spawnCapture('pip', ['list', '--outdated', '--format=json']);
  if (r.code !== 0) return { count: 0, error: true, items: [], block: `Error al ejecutar pip: ${errText(r) || 'código ' + r.code}` };
  try {
    const pkgs = JSON.parse(r.stdout || '[]');
    const count = pkgs.length;
    if (count === 0) return { count, error: false, items: [], block: 'Todos los paquetes pip están actualizados.' };
    const items = pkgs.map((p) => ({
      id: `pip:${p.name}`,
      name: p.name,
      manager: 'pip',
      currentVersion: p.version,
      availableVersion: p.latest_version,
      source: 'PyPI',
    }));
    const header = padRight('Package', 40) + padRight('Version', 12) + 'Latest';
    const rows = pkgs.map((p) => padRight(p.name, 40) + padRight(p.version, 12) + p.latest_version);
    return { count, error: false, items, block: '```\n' + header + '\n' + rows.join('\n') + '\n```' };
  } catch (err) {
    return { count: 0, error: true, items: [], block: `Error al ejecutar pip: ${err.message}` };
  }
}

// npm.cmd solo corre a traves de un shell, asi que se ejecuta npm-cli.js con node.
// No sirve process.execPath: en la app empaquetada con Electron no es node.
function runNpm(args, timeoutMs) {
  const dirs = (process.env.PATH || '').split(';').map((d) => d.replaceAll('"', '')).filter(Boolean);
  const cliOf = (dir) => join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const npmDir = dirs.find((d) => existsSync(join(d, 'npm.cmd')) && existsSync(cliOf(d)));
  const nodeDir = npmDir && [npmDir, ...dirs].find((d) => existsSync(join(d, 'node.exe')));
  if (!nodeDir) {
    return { code: -1, stdout: '', stderr: 'No se encontró node.exe o npm-cli.js en el PATH.', notFound: true };
  }
  return spawnCapture(join(nodeDir, 'node.exe'), [cliOf(npmDir), ...args], timeoutMs);
}

// Reglas de nombres de npm (se admiten mayusculas de paquetes antiguos). El primer
// caracter nunca es '-', para que el nombre no se lea como opcion.
function isValidNpmName(name) {
  return name.length <= 214
    && /^(?:@[a-z0-9~-][a-z0-9._~-]*\/(?!\.{1,2}$)[a-z0-9._~-]+|[a-z0-9~][a-z0-9._~-]*)$/i.test(name);
}

// pip y choco: sin direcciones, rutas ni opciones, que ambos aceptan en lugar de un nombre.
const isPlainName = (name) => /^[a-z0-9][a-z0-9._-]{0,213}$/i.test(name);
const NAME_RULES = { npm: isValidNpmName, pip: isPlainName, choco: isPlainName };

export async function checkNpmUpdates() {
  if (!(await commandExists('npm'))) {
    return { count: 0, error: false, items: [], block: 'npm no está disponible en este sistema.' };
  }
  const r = await runNpm(['outdated', '-g', '--json']);
  if (r.notFound) return { count: 0, error: true, items: [], block: `Error al ejecutar npm: ${r.stderr}` };
  const text = (r.stdout || '').trim();
  // Con pendientes sale con 1 y JSON; sin JSON, el 1 es un fallo.
  if (r.code !== 0 && !text) return { count: 0, error: true, items: [], block: `Error al ejecutar npm: ${errText(r) || 'código ' + r.code}` };
  if (!text || text === '{}') return { count: 0, error: false, items: [], block: 'Todos los paquetes npm globales están actualizados.' };
  try {
    const obj = JSON.parse(text);
    if (obj.error) return { count: 0, error: true, items: [], block: `Error al ejecutar npm: ${obj.error.summary || JSON.stringify(obj.error)}` };
    const names = Object.keys(obj);
    const count = names.length;
    if (count === 0) return { count, error: false, items: [], block: 'Todos los paquetes npm globales están actualizados.' };
    const items = names.map((n) => ({
      id: `npm:${n}`,
      name: n,
      manager: 'npm',
      currentVersion: obj[n].current,
      availableVersion: obj[n].latest,
      source: 'npm',
    }));
    const header = padRight('Package', 30) + padRight('Current', 12) + 'Latest';
    const rows = names.map((n) => padRight(n, 30) + padRight(obj[n].current, 12) + obj[n].latest);
    return { count, error: false, items, block: '```\n' + header + '\n' + rows.join('\n') + '\n```' };
  } catch (err) {
    return { count: 0, error: true, items: [], block: `Error al ejecutar npm: ${err.message}` };
  }
}

export async function checkChocoUpdates() {
  if (!(await commandExists('choco'))) {
    return { count: 0, error: false, items: [], block: 'Chocolatey no está instalado en este sistema.' };
  }
  const r = await spawnCapture('choco', ['outdated', '-r', '--no-color']);
  const lines = (r.stdout || '').split(/\r?\n/).filter((l) => l.includes('|'));
  // 2 es "hay pendientes" si el usuario activo los codigos extendidos.
  if (![0, 2].includes(r.code)) return { count: 0, error: true, items: [], block: `Error al ejecutar choco: ${errText(r) || 'código ' + r.code}` };
  const count = lines.length;
  if (count === 0) return { count, error: false, items: [], block: 'Todos los paquetes choco están actualizados.' };
  const items = lines.map((l) => {
    const parts = l.split('|');
    return {
      id: `choco:${parts[0]}`,
      name: parts[0],
      manager: 'choco',
      currentVersion: parts[1],
      availableVersion: parts[2] || '',
      source: 'Chocolatey',
    };
  });
  const rows = lines.map((l) => {
    const parts = l.split('|');
    return padRight(parts[0], 30) + padRight(parts[1], 12) + (parts[2] || '');
  });
  const header = padRight('Package', 30) + padRight('Current', 12) + 'Available';
  return { count, error: false, items, block: '```\n' + header + '\n' + rows.join('\n') + '\n```' };
}

export async function runUpdatesScanNative(onOutput, onProgress) {
  const paths = prepareReport('updates');
  const { today, reportPath } = paths;

  const gestores = [
    ['winget', checkWingetUpdates],
    ['pip', checkPipUpdates],
    ['npm', checkNpmUpdates],
    ['choco', checkChocoUpdates],
  ];

  onOutput('Auditando actualizaciones en gestores de paquetes (winget, pip, npm, choco)...');
  let completed = 0;
  const entries = await Promise.all(
    gestores.map(async ([nombre, check]) => {
      onOutput(`Consultando ${nombre}...`);
      const result = await check();
      completed++;
      onProgress?.({
        current: completed,
        total: gestores.length,
        percentage: Math.round((completed / gestores.length) * 100),
      });
      return [nombre, result];
    }),
  );

  const resultados = Object.fromEntries(entries);
  const { winget, pip, npm, choco } = resultados;
  for (const [nombre, r] of entries) if (r.error) reportFailure(`Consultar ${nombre}`);

  const fmt = (label, r) => (r.error ? `- ${label}: error (ver detalle abajo)` : `- ${label}: ${r.count} disponibles`);

  const lines = [
    `# Reporte de actualizaciones - ${today}`, '',
    '## Resumen', '',
    fmt('Winget', winget), fmt('Pip', pip), fmt('npm', npm), fmt('Choco', choco), '',
    '## Winget (apps y drivers)', '', winget.block, '',
    '## Python (pip)', '', pip.block, '',
    '## npm (paquetes globales)', '', npm.block, '',
    '## Chocolatey', '', choco.block, '',
  ];

  const allItems = classifyAndFilterUpdates([
    ...(winget.items || []),
    ...(pip.items || []),
    ...(npm.items || []),
    ...(choco.items || []),
  ]);

  finishReport(paths, lines, {
    date: today,
    reportPath,
    winget: { count: winget.count, error: winget.error },
    pip: { count: pip.count, error: pip.error },
    npm: { count: npm.count, error: npm.error },
    choco: { count: choco.count, error: choco.error },
    total: allItems.length,
  }, onOutput, allItems);
}

/** Instala actualizaciones seleccionadas de forma secuencial y silenciosa. */
export async function runUpdatesActionNative(arg1, arg2, arg3) {
  let envVars = {};
  let onOutput = () => {};
  let onProgress = null;

  if (typeof arg1 === 'object' && arg1 !== null) {
    envVars = arg1;
    if (typeof arg2 === 'function') onOutput = arg2;
    if (typeof arg3 === 'function') onProgress = arg3;
  } else if (typeof arg1 === 'function') {
    onOutput = arg1;
    if (typeof arg2 === 'function') onProgress = arg2;
  }

  const writeLog = makeLogger('updates', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const guard = makeGuard('updates', { dryRun, writeLog });

  const hasExplicitSelection = envVars.PACKAGES !== undefined || envVars.ITEMS !== undefined;
  const rawPackages = String(envVars.PACKAGES || envVars.ITEMS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const selectedSet = rawPackages.length > 0 ? new Set(rawPackages) : null;

  writeLog(`=== Aplicar actualizaciones - inicio (Modo: ${dryRun ? 'SIMULACIÓN (dryRun)' : 'REAL'}) ===`);

  let targetItems = [];
  if (selectedSet) {
    const scanned = new Map((loadItems('updates') ?? []).map((it) => [it.id, it.source]));
    targetItems = Array.from(selectedSet).map((id) => {
      if (id.startsWith('pip:')) return { id, name: id.slice(4), manager: 'pip' };
      if (id.startsWith('npm:')) return { id, name: id.slice(4), manager: 'npm' };
      if (id.startsWith('choco:')) return { id, name: id.slice(6), manager: 'choco' };
      // El origen (winget o msstore) lo dijo el escaneo; el id solo no lo dice.
      return { id, name: id, manager: 'winget', source: scanned.get(id) };
    });
  } else if (!hasExplicitSelection) {
    onOutput('Consultando catálogo de actualizaciones pendientes...');
    const [w, p, n, c] = await Promise.all([
      checkWingetUpdates(), checkPipUpdates(), checkNpmUpdates(), checkChocoUpdates(),
    ]);
    targetItems = [...(w.items || []), ...(p.items || []), ...(n.items || []), ...(c.items || [])];
  }

  if (targetItems.length === 0) {
    writeLog('No hay actualizaciones seleccionadas o pendientes.');
    if (onProgress) onProgress({ percent: 100, message: 'Todo actualizado' });
    return { ok: true, dryRun, results: [] };
  }

  writeLog(`Se procesarán ${targetItems.length} actualizaciones secuencialmente:`);
  const activeProcesses = envVars._MOCK_ACTIVE_PROCESSES || (await getActiveProcessNames());
  const results = [];

  for (let i = 0; i < targetItems.length; i++) {
    const item = targetItems[i];
    const progressPct = Math.round(((i) / targetItems.length) * 100);
    if (onProgress) {
      onProgress({
        percent: progressPct,
        message: `[${i + 1}/${targetItems.length}] Actualizando ${item.name}...`,
      });
    }

    writeLog(`\n[${i + 1}/${targetItems.length}] Actualizando ${item.name} (${item.manager.toUpperCase()})...`);

    if (NAME_RULES[item.manager]?.(item.name) === false) {
      const error = `Nombre de paquete ${item.manager} no válido`;
      reportFailure(error);
      writeLog(`  - [FALLO] ${error}; no se ejecuta.`);
      results.push({ item: item.id, name: item.name, ok: false, status: 'failed', error });
      continue;
    }

    // 1. Verificación de procesos activos que bloqueen la actualización
    if (item.manager === 'winget') {
      const blockingProcess = getBlockingProcessForPackage(item.id, item.name, activeProcesses);
      if (blockingProcess) {
        if (!dryRun) reportFailure(`${item.name}: está abierto (${blockingProcess})`);
        writeLog(`  [Aviso] No se puede actualizar ${item.name} porque la aplicación está en ejecución (proceso: ${blockingProcess}). Ciérrala antes de reintentar.`);
        results.push({
          item: item.id,
          name: item.name,
          ok: false,
          status: 'process_running',
          blockingProcess,
        });
        continue;
      }
    }

    try {
      if (item.manager === 'winget') {
        const res = await guard(
          `Actualizar paquete ${item.name} (${item.id}) via winget`,
          async () => {
            const args = buildWingetUpgradeArgs(item, { silent: true });
            const rSilent = await spawnCapture('winget', args, LONG_COMMAND_MS);
            if (rSilent.code === 0) return rSilent;

            if (rSilent.stderr && rSilent.stderr.includes('silent')) {
              writeLog(`  [Aviso] El instalador de ${item.name} no soporta --silent. Reintentando en modo estándar...`);
              const fallbackArgs = buildWingetUpgradeArgs(item, { silent: false });
              return spawnCapture('winget', fallbackArgs, LONG_COMMAND_MS);
            }
            return rSilent;
          },
          { target: item.id, action: 'UPGRADE_WINGET' },
        );

        const code = dryRun ? 0 : (res.code ?? (res.ok ? 0 : 1));
        const errRaw = dryRun ? '' : (res.stderr || res.stdout || '').trim();

        if (res.ok || dryRun) {
          writeLog(`  - ${item.name} actualizado con éxito.`);
          results.push({ item: item.id, name: item.name, ok: true, status: 'updated' });
        } else if (code === -1978335189 || /elevation|administrator|permisos/i.test(errRaw)) {
          writeLog(`  [Aviso] ${item.name} requiere permisos de Administrador para instalarse.`);
          results.push({ item: item.id, name: item.name, ok: false, status: 'requires_elevation', error: errRaw });
        } else if (/install technology is different/i.test(errRaw) || /uninstall the package/i.test(errRaw)) {
          writeLog(`  [Aviso] ${item.name} cambió de tecnología de instalación. Requiere desinstalar la versión anterior manualmente.`);
          results.push({ item: item.id, name: item.name, ok: false, status: 'manual_reinstall_required', error: errRaw });
        } else {
          writeLog(`  - Falló la actualización de ${item.name} (código ${code}): ${errRaw.slice(0, 200)}`);
          results.push({ item: item.id, name: item.name, ok: false, status: 'failed', error: errRaw });
        }
      } else if (item.manager === 'pip') {
        const res = await guard(
          `Actualizar paquete Python ${item.name} via pip`,
          () => spawnCapture('pip', ['install', '-U', item.name], LONG_COMMAND_MS),
          { target: item.name, action: 'UPGRADE_PIP' },
        );
        const code = dryRun ? 0 : (res.code ?? (res.ok ? 0 : 1));
        const errRaw = dryRun ? '' : (res.stderr || res.stdout || '').trim();

        if (code === 0 || res.ok || dryRun) {
          writeLog(`  - [OK] Paquete pip ${item.name} actualizado.`);
          results.push({ item: item.id, name: item.name, ok: true, status: 'updated' });
        } else {
          writeLog(`  - [FALLO] Falló la actualización de pip ${item.name} (código ${code}): ${errRaw.slice(0, 200)}`);
          results.push({ item: item.id, name: item.name, ok: false, status: 'failed', error: errRaw });
        }
      } else if (item.manager === 'npm') {
        const res = await guard(
          `Actualizar paquete global npm ${item.name}`,
          () => runNpm(['update', '-g', item.name], LONG_COMMAND_MS),
          { target: item.name, action: 'UPGRADE_NPM' },
        );
        const code = dryRun ? 0 : (res.code ?? (res.ok ? 0 : 1));
        const errRaw = dryRun ? '' : (res.stderr || res.stdout || '').trim();

        if (code === 0 || res.ok || dryRun) {
          writeLog(`  - [OK] Paquete npm ${item.name} actualizado.`);
          results.push({ item: item.id, name: item.name, ok: true, status: 'updated' });
        } else {
          writeLog(`  - [FALLO] Falló la actualización de npm ${item.name} (código ${code}): ${errRaw.slice(0, 200)}`);
          results.push({ item: item.id, name: item.name, ok: false, status: 'failed', error: errRaw });
        }
      } else if (item.manager === 'choco') {
        const res = await guard(
          `Actualizar paquete Chocolatey ${item.name}`,
          () => spawnCapture('choco', ['upgrade', item.name, '-y', '--no-color'], LONG_COMMAND_MS),
          { target: item.name, action: 'UPGRADE_CHOCO' },
        );
        const code = dryRun ? 0 : (res.code ?? (res.ok ? 0 : 1));
        const errRaw = dryRun ? '' : (res.stderr || res.stdout || '').trim();

        if (code === 0 || res.ok || dryRun) {
          writeLog(`  - [OK] Paquete Chocolatey ${item.name} actualizado.`);
          results.push({ item: item.id, name: item.name, ok: true, status: 'updated' });
        } else {
          writeLog(`  - [FALLO] Falló la actualización de Chocolatey ${item.name} (código ${code}): ${errRaw.slice(0, 200)}`);
          results.push({ item: item.id, name: item.name, ok: false, status: 'failed', error: errRaw });
        }
      }
    } catch (err) {
      writeLog(`  - [ERROR] Error al procesar ${item.name}: ${err.message}`);
      results.push({ item: item.id, ok: false, error: err.message });
    }
  }

  if (onProgress) onProgress({ percent: 100, message: 'Actualizaciones finalizadas' });
  writeLog('\n=== Aplicar actualizaciones - fin ===');
  return { ok: results.every((r) => r.ok), dryRun, results };
}
