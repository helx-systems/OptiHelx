import {
  spawnCapture, makeLogger, makeGuard, prepareReport, finishReport, errText, reportFailure, LONG_COMMAND_MS, loadItems,
} from './shared.js';
import { parseWingetTable } from './winget.js';
import { t } from '../../locales/i18n.js';

/** Un id recortado por winget ("...") no sirve para desinstalar. */
const parseWingetList = (stdout) => (parseWingetTable(stdout)?.rows ?? [])
  .map(({ cells: [name, id, version, ...rest] }) => ({ name, id, version, source: rest.at(-1) ?? '' }))
  .filter((a) => a.name && a.id && a.version && !a.id.includes('…'));

export async function runAppsScanNative(onOutput) {
  const paths = prepareReport('apps');
  const { today, reportPath } = paths;

  let scanError = false;
  onOutput(t('Listando aplicaciones instaladas (winget)...'));
  const r = await spawnCapture('winget', ['list', '--accept-source-agreements']);
  const apps = r.code === 0 ? parseWingetList(r.stdout) : [];
  if (r.code !== 0) scanError = true;

  const lines = [
    t('# Reporte de Aplicaciones - {today}', { today }), '',
    t('## Aplicaciones Instaladas ({length})', { length: apps.length }), '',
  ];

  if (apps.length > 0) {
    lines.push('```');
    apps.forEach((a, i) => {
      lines.push(`[${i + 1}] ${a.name} -- ${a.id} -- ${a.version} -- ${a.source}`);
    });
    lines.push('```');
  } else {
    lines.push(t('No se pudieron obtener aplicaciones via winget.'));
  }
  lines.push('');

  lines.push(t('## Resumen'), '');
  lines.push(t('- Total: {length}', { length: apps.length }));
  lines.push('');

  finishReport(paths, lines, {
    date: today, reportPath,
    apps_count: apps.length,
    error: scanError,
  }, onOutput,
  // `protected` viaja calculado: el frontend no deberia reimplementar la
  // lista de paquetes criticos para poder deshabilitar el checkbox.
  apps.map((a) => ({
    id: a.id, name: a.name, version: a.version, source: a.source,
    protected: isProtectedApp(a.id, a.name),
  })));
}

// Paquetes que NUNCA se desinstalan desde aca. Desinstalar un runtime o un
// driver no rompe "una app": rompe todo lo que depende de el, y winget lo hace
// en silencio con --silent. Se comparan en minusculas contra el ID de winget.
//
// La lista es deliberadamente conservadora: ante la duda, se omite. Desinstalar
// esto sigue siendo posible desde el propio Windows, que si avisa.
const PROTECTED_APP_PATTERNS = [
  'microsoft.vclibs', 'microsoft.vcredist', 'microsoft.visualcpp',
  'microsoft.dotnet', 'microsoft.netframework', 'microsoft.aspnetcore',
  'microsoft.windowsappruntime', 'microsoft.ui.xaml', 'microsoft.winget',
  'microsoft.desktopappinstaller', 'microsoft.edgewebview',
  'microsoft.powershell', 'microsoft.windowsterminal',
  'nvidia.', 'intel.', 'amd.', 'realtek.',
  'microsoft.windows', 'microsoft.storeexperiencehost',
];

// Lo instalado por fuera de winget llega con un id ARP\...\{GUID}: solo el nombre dice que es.
const PROTECTED_NAMES = /visual c\+\+|microsoft (asp)?\.net|(windows desktop|windows app|webview2|asp\.net core) runtime|^(nvidia|intel|amd|realtek)\b.*driver/i;

/** Un paquete esta protegido si su ID contiene un patron de la lista, o por su nombre. */
export function isProtectedApp(id, name = '') {
  const s = String(id || '').toLowerCase();
  if (!s || PROTECTED_NAMES.test(name)) return true;
  return PROTECTED_APP_PATTERNS.some((p) => s.includes(p));
}

export async function runAppsActionNative(envVars, onOutput, onProgress) {
  const writeLog = makeLogger('apps', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const guard = makeGuard('apps', { dryRun, writeLog });

  writeLog(t('=== Desinstalacion de aplicaciones - inicio{mode} ===', { mode: dryRun ? t(' (SIMULACION)') : '' }));

  const selection = envVars.OPTIMIZE_APPS || envVars.ITEMS || envVars.APPS || '';
  const ids = selection.split(',').map((s) => s.trim()).filter(Boolean);

  if (ids.length === 0) {
    writeLog(t('No se seleccionaron aplicaciones para desinstalar.'));
    writeLog(t('=== Desinstalacion de aplicaciones - fin ==='));
    return;
  }

  const names = new Map((loadItems('apps') ?? []).map((a) => [a.id, a.name]));
  let uninstalled = 0, errors = 0, skipped = 0;

  for (const [i, id] of ids.entries()) {
    // Desinstalar varias apps con winget tarda minutos; sin esto la unica
    // senial de avance eran las lineas del log.
    onProgress?.({
      current: i + 1,
      total: ids.length,
      percentage: Math.round(((i + 1) / ids.length) * 100),
    });

    if (isProtectedApp(id, names.get(id))) {
      skipped++;
      if (!dryRun) reportFailure(t('{id}: paquete protegido del sistema', { id }));
      writeLog(t('OMITIDO (paquete protegido del sistema): {id}', { id }));
      continue;
    }

    writeLog(t('Desinstalando: {id}...', { id }));
    const r = await guard(
      t('Desinstalar {names}', { names: names.has(id) ? `${names.get(id)} (${id})` : id }),
      () => spawnCapture('winget', ['uninstall', '--id', id, '--exact', '--silent', '--accept-source-agreements'], LONG_COMMAND_MS),
      // Sin previousValue: desinstalar no se puede deshacer desde la app.
      { target: id },
    );
    if (r.simulated) continue;
    if (r.ok) {
      uninstalled++;
      writeLog(t('  Desinstalado: {id}', { id }));
    } else {
      errors++;
      writeLog(t('  ERROR desinstalando {id}: {error}', { id, error: errText(r) }));
    }
  }

  writeLog(
    dryRun
      ? t('Simulacion: {ids} se desinstalarian, {skipped} omitidos por proteccion', { ids: ids.length - skipped, skipped })
      : t('Resumen: {uninstalled} desinstalados, {skipped} omitidos por proteccion, {errors} errores', { uninstalled, skipped, errors }),
  );
  writeLog(t('=== Desinstalacion de aplicaciones - fin ==='));
}
