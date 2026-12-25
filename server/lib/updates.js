import { existsSync } from 'fs';
import { join } from 'path';
import {
  spawnCapture, commandExists, padRight,
  makeLogger, makeGuard, prepareReport, finishReport, reportFailure, errText, LONG_COMMAND_MS, loadItems,
  MODULES, loadJsonSafe, writeFileAtomic,
} from './shared.js';
import { parseWingetTable } from './winget.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Escaneo y Aplicación de Actualizaciones (updates.js)
//
// Detecta e instala actualizaciones de paquetes (winget, pip, npm, choco).
// Ejecuta las instalaciones secuencialmente con flags silenciosos
// para evitar superposición de diálogos UAC o instaladores concurrentes.
// ═══════════════════════════════════════════════════════

// Lo que la persona pidio no volver a ofrecer: ids del escaneo.
const IGNORED_PATH = join(MODULES.updates.dir, 'reports', 'ignored-updates.json');
const readIgnored = () => loadJsonSafe(IGNORED_PATH, []);

export function markIgnored(items) {
  const ignored = new Set(readIgnored());
  return items.map((it) => (ignored.has(it.id) ? { ...it, ignored: true } : it));
}

export function setIgnored(id, ignored) {
  const others = readIgnored().filter((other) => other !== id);
  writeFileAtomic(IGNORED_PATH, JSON.stringify(ignored ? [...others, id] : others, null, 2));
}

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
    return { count: 0, error: false, items: [], block: t('winget no está disponible en este sistema.') };
  }
  const r = await spawnCapture('winget', [
    'upgrade', '--disable-interactivity', '--accept-source-agreements',
  ]);
  const table = parseWingetTable(r.stdout);
  if (!table) {
    // Codigos con que winget dice "no hay ninguna"; Node los entrega sin signo.
    const none = [0, -1978335212, -1978335189].includes(r.code | 0);
    return none
      ? { count: 0, error: false, items: [], block: t('Todo actualizado.') }
      : { count: 0, error: true, items: [], block: t('Error al ejecutar winget: {error}', { error: errText(r) || t('código {code}', { code: r.code }) }) };
  }

  const { header } = table;
  const items = [];
  const dataRows = [];
  for (const { line, cells: [name, id, currentVersion, availableVersion, source] } of table.rows) {
    // El pie ("2 actualizaciones disponibles.") no llega a la columna de version nueva.
    if (!name || !id || !availableVersion) continue;
    dataRows.push(line);
    items.push({ id, name, manager: 'winget', currentVersion, availableVersion, source: source || 'winget' });
  }

  const count = items.length;
  const block = count === 0 ? t('Todo actualizado.') : '```\n' + [header, ...dataRows].join('\n') + '\n```';
  return { count, error: false, items, block };
}

export async function checkPipUpdates() {
  if (!(await commandExists('pip'))) {
    return { count: 0, error: false, items: [], block: t('pip no está disponible en este sistema.') };
  }
  const r = await spawnCapture('pip', ['list', '--outdated', '--format=json']);
  if (r.code !== 0) return { count: 0, error: true, items: [], block: t('Error al ejecutar pip: {error}', { error: errText(r) || t('código {code}', { code: r.code }) }) };
  try {
    const pkgs = JSON.parse(r.stdout || '[]');
    const count = pkgs.length;
    if (count === 0) return { count, error: false, items: [], block: t('Todos los paquetes pip están actualizados.') };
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
    return { count: 0, error: true, items: [], block: t('Error al ejecutar pip: {message}', { message: err.message }) };
  }
}

// npm.cmd solo corre a traves de un shell, asi que se ejecuta npm-cli.js con node.
// No sirve process.execPath: el node.exe de la app no trae npm.
function runNpm(args, timeoutMs) {
  const dirs = (process.env.PATH || '').split(';').map((d) => d.replaceAll('"', '')).filter(Boolean);
  const cliOf = (dir) => join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const npmDir = dirs.find((d) => existsSync(join(d, 'npm.cmd')) && existsSync(cliOf(d)));
  const nodeDir = npmDir && [npmDir, ...dirs].find((d) => existsSync(join(d, 'node.exe')));
  if (!nodeDir) {
    return { code: -1, stdout: '', stderr: t('No se encontró node.exe o npm-cli.js en el PATH.'), notFound: true };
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
    return { count: 0, error: false, items: [], block: t('npm no está disponible en este sistema.') };
  }
  const r = await runNpm(['outdated', '-g', '--json']);
  if (r.notFound) return { count: 0, error: true, items: [], block: t('Error al ejecutar npm: {stderr}', { stderr: r.stderr }) };
  const text = (r.stdout || '').trim();
  // Con pendientes sale con 1 y JSON; sin JSON, el 1 es un fallo.
  if (r.code !== 0 && !text) return { count: 0, error: true, items: [], block: t('Error al ejecutar npm: {error}', { error: errText(r) || t('código {code}', { code: r.code }) }) };
  if (!text || text === '{}') return { count: 0, error: false, items: [], block: t('Todos los paquetes npm globales están actualizados.') };
  try {
    const obj = JSON.parse(text);
    if (obj.error) return { count: 0, error: true, items: [], block: t('Error al ejecutar npm: {summary}', { summary: obj.error.summary || JSON.stringify(obj.error) }) };
    const names = Object.keys(obj);
    const count = names.length;
    if (count === 0) return { count, error: false, items: [], block: t('Todos los paquetes npm globales están actualizados.') };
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
    return { count: 0, error: true, items: [], block: t('Error al ejecutar npm: {message}', { message: err.message }) };
  }
}

export async function checkChocoUpdates() {
  if (!(await commandExists('choco'))) {
    return { count: 0, error: false, items: [], block: t('Chocolatey no está instalado en este sistema.') };
  }
  const r = await spawnCapture('choco', ['outdated', '-r', '--no-color']);
  const lines = (r.stdout || '').split(/\r?\n/).filter((l) => l.includes('|'));
  // 2 es "hay pendientes" si el usuario activo los codigos extendidos.
  if (![0, 2].includes(r.code)) return { count: 0, error: true, items: [], block: t('Error al ejecutar choco: {error}', { error: errText(r) || t('código {code}', { code: r.code }) }) };
  const count = lines.length;
  if (count === 0) return { count, error: false, items: [], block: t('Todos los paquetes choco están actualizados.') };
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

  onOutput(t('Auditando actualizaciones en gestores de paquetes (winget, pip, npm, choco)...'));
  let completed = 0;
  const entries = await Promise.all(
    gestores.map(async ([nombre, check]) => {
      onOutput(t('Consultando {nombre}...', { nombre }));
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
  for (const [nombre, r] of entries) if (r.error) reportFailure(t('Consultar {nombre}', { nombre }));

  const fmt = (label, r) => (r.error ? t('- {label}: error (ver detalle abajo)', { label }) : t('- {label}: {count} disponibles', { label, count: r.count }));

  const allItems = classifyAndFilterUpdates([
    ...(winget.items || []),
    ...(pip.items || []),
    ...(npm.items || []),
    ...(choco.items || []),
  ]);
  const ignored = markIgnored(allItems).filter((it) => it.ignored).length;

  const lines = [
    t('# Reporte de actualizaciones - {today}', { today }), '',
    t('## Resumen'), '',
    fmt('Winget', winget), fmt('Pip', pip), fmt('npm', npm), fmt('Choco', choco),
    ...(ignored ? [t('- Ignoradas: {ignored} (están en las tablas, pero no se ofrecen)', { ignored })] : []), '',
    t('## Winget (apps y drivers)'), '', winget.block, '',
    t('## Python (pip)'), '', pip.block, '',
    t('## npm (paquetes globales)'), '', npm.block, '',
    '## Chocolatey', '', choco.block, '',
  ];

  finishReport(paths, lines, {
    date: today,
    reportPath,
    winget: { count: winget.count, error: winget.error },
    pip: { count: pip.count, error: pip.error },
    npm: { count: npm.count, error: npm.error },
    choco: { count: choco.count, error: choco.error },
    total: allItems.length - ignored,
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

  writeLog(t('=== Aplicar actualizaciones - inicio (Modo: {mode}) ===', { mode: dryRun ? t('SIMULACIÓN (dryRun)') : t('REAL') }));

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
    onOutput(t('Consultando catálogo de actualizaciones pendientes...'));
    const [w, p, n, c] = await Promise.all([
      checkWingetUpdates(), checkPipUpdates(), checkNpmUpdates(), checkChocoUpdates(),
    ]);
    targetItems = markIgnored([...(w.items || []), ...(p.items || []), ...(n.items || []), ...(c.items || [])]).filter((it) => !it.ignored);
  }

  if (targetItems.length === 0) {
    writeLog(t('No hay actualizaciones seleccionadas o pendientes.'));
    if (onProgress) onProgress({ percent: 100, message: t('Todo actualizado') });
    return { ok: true, dryRun, results: [] };
  }

  writeLog(t('Se procesarán {length} actualizaciones secuencialmente:', { length: targetItems.length }));
  const activeProcesses = envVars._MOCK_ACTIVE_PROCESSES || (await getActiveProcessNames());
  const results = [];

  for (let i = 0; i < targetItems.length; i++) {
    const item = targetItems[i];
    const progressPct = Math.round(((i) / targetItems.length) * 100);
    if (onProgress) {
      onProgress({
        percent: progressPct,
        message: t('[{i}/{targetItems}] Actualizando {name}...', { i: i + 1, targetItems: targetItems.length, name: item.name }),
      });
    }

    writeLog(t('\n[{i}/{targetItems}] Actualizando {name} ({manager})...', { i: i + 1, targetItems: targetItems.length, name: item.name, manager: item.manager.toUpperCase() }));

    if (NAME_RULES[item.manager]?.(item.name) === false) {
      const error = t('Nombre de paquete {manager} no válido', { manager: item.manager });
      reportFailure(error);
      writeLog(t('  - [FALLO] {error}; no se ejecuta.', { error }));
      results.push({ item: item.id, name: item.name, ok: false, status: 'failed', error });
      continue;
    }

    // 1. Verificación de procesos activos que bloqueen la actualización
    if (item.manager === 'winget') {
      const blockingProcess = getBlockingProcessForPackage(item.id, item.name, activeProcesses);
      if (blockingProcess) {
        if (!dryRun) reportFailure(t('{name}: está abierto ({blockingProcess})', { name: item.name, blockingProcess }));
        writeLog(t('  [Aviso] No se puede actualizar {name} porque la aplicación está en ejecución (proceso: {blockingProcess}). Ciérrala antes de reintentar.', { name: item.name, blockingProcess }));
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
          t('Actualizar paquete {name} ({id}) via winget', { name: item.name, id: item.id }),
          async () => {
            const args = buildWingetUpgradeArgs(item, { silent: true });
            const rSilent = await spawnCapture('winget', args, LONG_COMMAND_MS);
            if (rSilent.code === 0) return rSilent;

            if (rSilent.stderr && rSilent.stderr.includes('silent')) {
              writeLog(t('  [Aviso] El instalador de {name} no soporta --silent. Reintentando en modo estándar...', { name: item.name }));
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
          writeLog(t('  - {name} actualizado con éxito.', { name: item.name }));
          results.push({ item: item.id, name: item.name, ok: true, status: 'updated' });
        } else if (code === -1978335189 || /elevation|administrator|permisos/i.test(errRaw)) {
          writeLog(t('  [Aviso] {name} requiere permisos de Administrador para instalarse.', { name: item.name }));
          results.push({ item: item.id, name: item.name, ok: false, status: 'requires_elevation', error: errRaw });
        } else if (/install technology is different/i.test(errRaw) || /uninstall the package/i.test(errRaw)) {
          writeLog(t('  [Aviso] {name} cambió de tecnología de instalación. Requiere desinstalar la versión anterior manualmente.', { name: item.name }));
          results.push({ item: item.id, name: item.name, ok: false, status: 'manual_reinstall_required', error: errRaw });
        } else {
          writeLog(t('  - Falló la actualización de {name} (código {code}): {errRaw}', { name: item.name, code, errRaw: errRaw.slice(0, 200) }));
          results.push({ item: item.id, name: item.name, ok: false, status: 'failed', error: errRaw });
        }
      } else if (item.manager === 'pip') {
        const res = await guard(
          t('Actualizar paquete Python {name} via pip', { name: item.name }),
          () => spawnCapture('pip', ['install', '-U', item.name], LONG_COMMAND_MS),
          { target: item.name, action: 'UPGRADE_PIP' },
        );
        const code = dryRun ? 0 : (res.code ?? (res.ok ? 0 : 1));
        const errRaw = dryRun ? '' : (res.stderr || res.stdout || '').trim();

        if (code === 0 || res.ok || dryRun) {
          writeLog(t('  - [OK] Paquete pip {name} actualizado.', { name: item.name }));
          results.push({ item: item.id, name: item.name, ok: true, status: 'updated' });
        } else {
          writeLog(t('  - [FALLO] Falló la actualización de pip {name} (código {code}): {errRaw}', { name: item.name, code, errRaw: errRaw.slice(0, 200) }));
          results.push({ item: item.id, name: item.name, ok: false, status: 'failed', error: errRaw });
        }
      } else if (item.manager === 'npm') {
        const res = await guard(
          t('Actualizar paquete global npm {name}', { name: item.name }),
          () => runNpm(['update', '-g', item.name], LONG_COMMAND_MS),
          { target: item.name, action: 'UPGRADE_NPM' },
        );
        const code = dryRun ? 0 : (res.code ?? (res.ok ? 0 : 1));
        const errRaw = dryRun ? '' : (res.stderr || res.stdout || '').trim();

        if (code === 0 || res.ok || dryRun) {
          writeLog(t('  - [OK] Paquete npm {name} actualizado.', { name: item.name }));
          results.push({ item: item.id, name: item.name, ok: true, status: 'updated' });
        } else {
          writeLog(t('  - [FALLO] Falló la actualización de npm {name} (código {code}): {errRaw}', { name: item.name, code, errRaw: errRaw.slice(0, 200) }));
          results.push({ item: item.id, name: item.name, ok: false, status: 'failed', error: errRaw });
        }
      } else if (item.manager === 'choco') {
        const res = await guard(
          t('Actualizar paquete Chocolatey {name}', { name: item.name }),
          () => spawnCapture('choco', ['upgrade', item.name, '-y', '--no-color'], LONG_COMMAND_MS),
          { target: item.name, action: 'UPGRADE_CHOCO' },
        );
        const code = dryRun ? 0 : (res.code ?? (res.ok ? 0 : 1));
        const errRaw = dryRun ? '' : (res.stderr || res.stdout || '').trim();

        if (code === 0 || res.ok || dryRun) {
          writeLog(t('  - [OK] Paquete Chocolatey {name} actualizado.', { name: item.name }));
          results.push({ item: item.id, name: item.name, ok: true, status: 'updated' });
        } else {
          writeLog(t('  - [FALLO] Falló la actualización de Chocolatey {name} (código {code}): {errRaw}', { name: item.name, code, errRaw: errRaw.slice(0, 200) }));
          results.push({ item: item.id, name: item.name, ok: false, status: 'failed', error: errRaw });
        }
      }
    } catch (err) {
      writeLog(t('  - [ERROR] Error al procesar {name}: {message}', { name: item.name, message: err.message }));
      results.push({ item: item.id, ok: false, error: err.message });
    }
  }

  if (onProgress) onProgress({ percent: 100, message: t('Actualizaciones finalizadas') });
  writeLog(t('\n=== Aplicar actualizaciones - fin ==='));
  return { ok: results.every((r) => r.ok), dryRun, results };
}
