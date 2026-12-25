import { lstat, rm, readdir, stat, unlink, realpath } from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import {
  WINDIR, makeLogger, prepareReport, finishReport, appendChange, reportFailure, isCancelled, spawnCapture, planChange,
} from './shared.js';
import { getLogicalDisks } from './system.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Limpieza de disco y optimizador de almacenamiento
//
// Diseñado con garantías estrictas de seguridad:
// 1. Whitelist inmutable de rutas conocidas y regenerables.
// 2. Verificación de frontera real (`realpath`) con profundidad > 1 para
//    prevenir cualquier borrado accidental de raíces o carpetas maestras.
// 3. Omisión silenciosa de archivos en uso (EBUSY/EPERM).
// 4. Modo dryRun no-destructivo para previsualizar antes de ejecutar.
// 5. Diario de cambios persistido en changes.json.
// ═══════════════════════════════════════════════════════

// La mas reciente: lo recien copiado o descomprimido conserva una modificacion vieja.
const lastTouched = (info) => Math.max(info.mtimeMs, info.birthtimeMs);

/**
 * Tamaño de un directorio y fecha mas reciente de lo que contiene, de forma recursiva.
 * Tolera archivos bloqueados o sin permisos; si algo no se pudo ver, `newest` es Infinity.
 */
export async function dirStats(dirPath) {
  const total = { bytes: 0, newest: 0 };
  if (!dirPath || !existsSync(dirPath)) return total;
  const see = (time) => { total.newest = Math.max(total.newest, time); };
  const unseen = (err) => { if (unreadable(err)) see(Infinity); };
  try {
    see(lastTouched(await stat(dirPath)));
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (isCancelled()) break;
      const full = join(dirPath, entry.name);
      try {
        if (entry.isDirectory()) {
          const sub = await dirStats(full);
          total.bytes += sub.bytes;
          see(sub.newest);
        } else if (entry.isFile()) {
          const info = await stat(full);
          total.bytes += info.size;
          see(lastTouched(info));
        }
      } catch (err) {
        unseen(err);
      }
    }
  } catch (err) {
    unseen(err);
  }
  return total;
}

const getDirSizeBytes = async (dirPath) => (await dirStats(dirPath)).bytes;

/** Calcula tamaño en Megabytes redondeado a un decimal. */
export async function getDirSizeMB(dirPath) {
  const bytes = await getDirSizeBytes(dirPath);
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

// Que no exista no es un fallo; que no se deje leer, si.
const unreadable = (err) => (err.code === 'ENOENT' ? 0 : 1);

/**
 * Si `realDirPath` se puede vaciar cuando se pidio `dirPath`. Un enlace a otro disco vale (hay quien
 * mueve ahi sus caches); uno que acaba en Windows, en los programas o en el perfil entero, no.
 */
export async function isSafeToEmpty(dirPath, realDirPath) {
  const inside = (path, folder) => `${path}\\`.toLowerCase().startsWith(`${folder}\\`.toLowerCase());
  const real = (path) => realpath(path).catch(() => path);
  if (process.env.USERPROFILE && inside(await real(process.env.USERPROFILE), realDirPath)) return false;
  for (const folder of [WINDIR, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
    if (inside(realDirPath, await real(folder)) && !inside(dirPath, folder)) return false;
  }
  return true;
}

/**
 * Borra el contenido (archivos y subcarpetas) de dirPath sin borrar dirPath en sí.
 * Antes de tocar nada, resuelve symlinks/junctions reales y rechaza si el resultado
 * es una raíz de disco o está a profundidad <= 1 (ej. "C:\", "C:\Windows", "C:\Program Files").
 *
 * Con `dryRun` cuenta lo que borraria, sin tocarlo. Con `minAgeMs` deja lo mas reciente que
 * eso, y entera la carpeta que tenga algo reciente dentro.
 */
export async function removeDirContents(dirPath, { dryRun = false, minAgeMs = 0 } = {}) {
  let deleted = 0;
  let errors = 0;
  let freedBytes = 0;
  if (!dirPath) return { deleted, errors, freedBytes };

  let realDirPath;
  try {
    realDirPath = await realpath(dirPath);
  } catch (err) {
    return { deleted, errors: unreadable(err), freedBytes };
  }

  const depth = realDirPath.replace(/^[A-Za-z]:\\?/, '').split('\\').filter(Boolean).length;
  if (depth <= 1) {
    return { deleted, errors, freedBytes };
  }
  if (!(await isSafeToEmpty(dirPath, realDirPath))) return { deleted, errors: 1, freedBytes };

  let entries;
  try {
    entries = await readdir(realDirPath, { withFileTypes: true });
  } catch (err) {
    return { deleted, errors: unreadable(err), freedBytes };
  }

  const recent = (time) => minAgeMs > 0 && time > Date.now() - minAgeMs;
  for (const entry of entries) {
    if (isCancelled()) break;
    const full = join(realDirPath, entry.name);
    let size = 0;
    try {
      if (entry.isDirectory()) {
        const { bytes, newest } = await dirStats(full);
        if (isCancelled()) break;
        if (recent(newest)) {
          if (newest === Infinity) errors++;
          continue;
        }
        size = bytes;
        if (!dryRun) await rm(full, { recursive: true, force: true });
        deleted++;
        freedBytes += size;
      } else {
        const info = await lstat(full); // de un enlace, el enlace
        if (recent(lastTouched(info))) continue;
        if (!dryRun) await unlink(full);
        deleted++;
        freedBytes += info.size;
      }
    } catch {
      errors++;
      // Una carpeta puede haber quedado a medias: lo que ya no esta tambien se borro.
      const removed = size - (size && await getDirSizeBytes(full));
      if (removed > 0) {
        deleted++;
        freedBytes += removed;
      }
    }
  }
  return { deleted, errors, freedBytes };
}

/**
 * Borra (o cuenta, con dryRun) los archivos de dirPath que coincidan con regexPattern.
 */
async function removeMatchingFiles(dirPath, regexPattern, dryRun) {
  let deleted = 0;
  let errors = 0;
  let freedBytes = 0;
  if (!dirPath) return { deleted, errors, freedBytes };

  let realDirPath;
  try {
    realDirPath = await realpath(dirPath);
  } catch (err) {
    return { deleted, errors: unreadable(err), freedBytes };
  }

  const depth = realDirPath.replace(/^[A-Za-z]:\\?/, '').split('\\').filter(Boolean).length;
  if (depth <= 1) return { deleted, errors, freedBytes };

  let entries;
  try {
    entries = await readdir(realDirPath, { withFileTypes: true });
  } catch (err) {
    return { deleted, errors: unreadable(err), freedBytes };
  }

  for (const entry of entries) {
    if (isCancelled()) break;
    if (entry.isFile() && regexPattern.test(entry.name)) {
      const full = join(realDirPath, entry.name);
      try {
        const info = await stat(full);
        if (!dryRun) await unlink(full);
        deleted++;
        freedBytes += info.size;
      } catch {
        errors++;
      }
    }
  }
  return { deleted, errors, freedBytes };
}

// Las rutas llegan en una variable de entorno: nunca forman parte del comando. Windows
// borra sin avisar lo que no le cabe en la Papelera, asi que antes se comprueba que quepa.
export const SEND_TO_RECYCLE_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName Microsoft.VisualBasic
$paths = $env:OPTIHELX_RECYCLE_PATHS | ConvertFrom-Json
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$explorer = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion'
$disabled = (Get-ItemProperty "$explorer\\Policies\\Explorer" -ErrorAction SilentlyContinue).NoRecycleFiles -eq 1
$used = @{}
$i = -1
foreach ($p in @($paths)) {
  $i++
  try {
    if ($disabled) { throw 'papelera desactivada' }
    $file = Get-Item -LiteralPath $p -Force
    $root = [System.IO.Path]::GetPathRoot($file.FullName)
    $drive = New-Object System.IO.DriveInfo $root
    if ($drive.DriveType -ne 'Fixed') { throw 'unidad sin papelera' }
    $volume = [regex]::Match([string](mountvol $root /L), '\\{[^}]+\\}').Value
    $bin = if ($volume) { Get-ItemProperty "$explorer\\Explorer\\BitBucket\\Volume\\$volume" -ErrorAction SilentlyContinue }
    if ($bin.NukeOnDelete -eq 1) { throw 'papelera desactivada' }
    $max = if ($bin.MaxCapacity) { [long]$bin.MaxCapacity * 1MB } else { [long]($drive.TotalSize * 0.04) }
    if (-not $used.ContainsKey($root)) {
      $used[$root] = [long](Get-ChildItem -LiteralPath ($root + '$Recycle.Bin\\' + $sid) -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    }
    if ($used[$root] + $file.Length -gt $max) { throw 'no cabe en la papelera' }
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($file.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin')
    $used[$root] += $file.Length
    Write-Output "OK $i"
  } catch {
    Write-Output "NO $i"
  }
}
`;

/** Envia los archivos a la Papelera. Devuelve los que se enviaron; nunca borra definitivo. */
export async function sendToRecycleBin(paths) {
  const sent = new Set();
  // Una variable de entorno admite 32767 caracteres: por tandas.
  for (let from = 0; from < paths.length && !isCancelled();) {
    let to = from + 1;
    while (to < paths.length && JSON.stringify(paths.slice(from, to + 1)).length < 20000) to++;
    const batch = paths.slice(from, to);
    const r = await spawnCapture('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command', SEND_TO_RECYCLE_PS,
    ], 10 * 60000, { OPTIHELX_RECYCLE_PATHS: JSON.stringify(batch) });
    for (const m of r.stdout.matchAll(/^OK (\d+)\r?$/gm)) sent.add(batch[Number(m[1])]);
    from = to;
  }
  return sent;
}

/**
 * Envia a la Papelera los archivos de Descargas cuya fecha mas reciente (modificacion o
 * creacion) supera ageDays: lo recien copiado o descomprimido conserva fechas viejas.
 * Con dryRun no toca nada y lista los archivos que se enviarian.
 */
export async function deleteOldDownloads(ageDays, { dryRun = false } = {}) {
  const home = process.env.USERPROFILE;
  if (!home) return { deleted: 0, failed: 0, error: true, files: [], freedBytes: 0, recycledBytes: 0 };
  const downloadsPath = join(home, 'Downloads');
  let entries;
  try {
    entries = await readdir(downloadsPath);
  } catch {
    return { deleted: 0, failed: 0, error: true, files: [], freedBytes: 0, recycledBytes: 0 };
  }
  const cutoff = Date.now() - ageDays * 24 * 60 * 60 * 1000;
  const files = [];
  const old = [];

  for (const name of entries) {
    if (isCancelled()) break;
    const filePath = join(downloadsPath, name);
    try {
      const info = await stat(filePath);
      if (info.isFile() && lastTouched(info) < cutoff) {
        files.push({ name, mb: Math.round((info.size / (1024 * 1024)) * 10) / 10, bytes: info.size });
        old.push({ path: filePath, size: info.size });
      }
    } catch {
      // archivo en uso o sin permisos
    }
  }
  const sent = dryRun || isCancelled() ? new Set() : await sendToRecycleBin(old.map((f) => f.path));
  const recycledBytes = old.reduce((sum, f) => sum + (sent.has(f.path) ? f.size : 0), 0);
  const failed = dryRun || isCancelled() ? 0 : old.length - sent.size;
  // freedBytes es 0: lo que esta en la Papelera sigue ocupando disco.
  return { deleted: sent.size, failed, error: false, files, freedBytes: 0, recycledBytes };
}

const SYSTEM_DRIVE = (process.env.SystemDrive || 'C:').replace(/\\$/, '');

/** Cada disco tiene su Papelera: `recycle` es la del sistema y `recycle:D:`, la de otro. */
async function recycleBins() {
  const others = (await getLogicalDisks()).map((d) => d.drive).filter((d) => d.toUpperCase() !== SYSTEM_DRIVE.toUpperCase());
  return [{ key: 'recycle', drive: SYSTEM_DRIVE }, ...others.map((drive) => ({ key: `recycle:${drive}`, drive }))];
}

/**
 * La Papelera del usuario actual en ese disco: la de los demas no se mide ni
 * se toca. Medir y vaciar usan esto mismo.
 */
async function ownRecycleBin(drive) {
  // Ruta completa: Git para Windows trae otro `whoami` que no conoce /user.
  const r = await spawnCapture(join(WINDIR, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], 10000);
  const sid = r.code === 0 && r.stdout.match(/"(S-1-[\d-]+)"/)?.[1];
  if (!sid) return { error: t('no se pudo identificar al usuario actual') };
  const dir = join(`${drive}\\`, '$Recycle.Bin', sid);
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    // $R es el contenido y $I su ficha; desktop.ini es de Windows.
    return { dir, entries: entries.filter((e) => e.name.toLowerCase() !== 'desktop.ini').sort((x, y) => y.name.localeCompare(x.name)) };
  } catch (err) {
    // Sin carpeta todavia no se ha enviado nada a la Papelera.
    return err.code === 'ENOENT' ? { dir, entries: [] } : { error: t('no se pudo abrir la Papelera') };
  }
}

async function entryBytes(dir, entry) {
  const full = join(dir, entry.name);
  if (entry.isDirectory()) return getDirSizeBytes(full);
  try { return (await stat(full)).size; } catch { return 0; }
}

async function measureRecycleBin(drive) {
  const bin = await ownRecycleBin(drive);
  if (bin.error) return { count: 0, mb: 0, bytes: 0, ok: false, error: bin.error };
  let count = 0;
  let bytes = 0;
  for (const entry of bin.entries) {
    if (entry.name.startsWith('$I')) continue;
    count++;
    bytes += await entryBytes(bin.dir, entry);
  }
  return { count, mb: Math.round((bytes / (1024 * 1024)) * 10) / 10, bytes, ok: true };
}

async function emptyRecycleBinNative(drive) {
  let deleted = 0;
  let errors = 0;
  let freedBytes = 0;
  const bin = await ownRecycleBin(drive);
  if (bin.error) return { deleted, errors, freedBytes, ok: false, error: bin.error };
  // El orden deja los $R antes que sus $I: la ficha se conserva si el contenido no se borro.
  for (const entry of bin.entries) {
    if (isCancelled()) break;
    const info = entry.name.startsWith('$I');
    if (info && existsSync(join(bin.dir, `$R${entry.name.slice(2)}`))) continue;
    const size = info ? 0 : await entryBytes(bin.dir, entry);
    try {
      await rm(join(bin.dir, entry.name), { recursive: true, force: true });
      if (!info) {
        deleted++;
        freedBytes += size;
      }
    } catch {
      errors++;
    }
  }
  return { deleted, errors, freedBytes, ok: true };
}

// ═══════════════════════════════════════════════════════
// Whitelist de Categorías de Limpieza Seguras
// ═══════════════════════════════════════════════════════

// Un instalador o un programa abierto usa lo que dejo en TEMP hace un rato.
const TEMP_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** Cachés de herramientas de programacion: cada una se vuelve a llenar sola. */
export function getDevCaches() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const appData = process.env.APPDATA || '';
  const userProfile = process.env.USERPROFILE || '';
  return [
    { id: 'npm', name: 'npm', paths: [join(localAppData, 'npm-cache'), join(appData, 'npm-cache'), join(userProfile, '.npm', '_cacache')] },
    { id: 'pnpm', name: 'pnpm', paths: [join(localAppData, 'pnpm', 'store')] },
    { id: 'yarn', name: 'Yarn', paths: [join(localAppData, 'Yarn', 'Cache')] },
    { id: 'pip', name: 'pip', paths: [join(localAppData, 'pip', 'cache')] },
    { id: 'uv', name: 'uv', paths: [join(localAppData, 'uv', 'cache')] },
    { id: 'cargo', name: 'Cargo', paths: [join(userProfile, '.cargo', 'registry', 'cache'), join(userProfile, '.cargo', 'registry', 'src')] },
    { id: 'go', name: 'Go', paths: [join(localAppData, 'go-build')] },
    { id: 'gradle', name: 'Gradle', paths: [join(userProfile, '.gradle', 'caches')] },
    { id: 'nuget', name: 'NuGet', paths: [join(localAppData, 'NuGet', 'v3-cache')] },
    { id: 'vscode', name: 'VS Code', paths: [join(appData, 'Code', 'Cache'), join(appData, 'Code', 'CachedData')] },
  ];
}

// Cada persona del navegador tiene su carpeta. De ella solo se vacia la cache: ni cookies, ni sesiones, ni claves.
const CHROMIUM = { profile: /^(Default|Profile \d+|Guest Profile)$/, caches: ['Cache', 'Code Cache'] };
function getBrowsers() {
  const local = process.env.LOCALAPPDATA || '';
  const opera = join(local, 'Opera Software');
  return [
    ...['Google\\Chrome', 'Microsoft\\Edge', 'BraveSoftware\\Brave-Browser', 'Arc', 'Vivaldi']
      .map((name) => ({ ...CHROMIUM, root: join(local, name, 'User Data') })),
    { ...CHROMIUM, root: join(opera, 'Opera Stable') },
    { ...CHROMIUM, root: opera, profile: /^Opera Stable$/ }, // las versiones viejas no tenian perfiles
    { root: join(local, 'Mozilla', 'Firefox', 'Profiles'), profile: /./, caches: ['cache2', 'startupCache'] },
  ];
}

export function getSafeTargets() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const appData = process.env.APPDATA || '';
  const userProfile = process.env.USERPROFILE || '';
  const programData = process.env.ProgramData || 'C:\\ProgramData';

  return {
    temp: {
      name: t('Archivos temporales de más de 24 horas'),
      safety: 'SAFE',
      minAgeMs: TEMP_MIN_AGE_MS,
      paths: [
        process.env.TEMP,
        join(WINDIR, 'Temp'),
      ].filter(Boolean),
    },
    windowsUpdate: {
      name: t('Caché de descargas de Windows Update'),
      safety: 'SAFE',
      paths: [
        join(WINDIR, 'SoftwareDistribution', 'Download'),
        join(WINDIR, 'SoftwareDistribution', 'DeliveryOptimization'),
      ],
    },
    crashDumps: {
      name: t('Volcados de error y Crash Dumps'),
      safety: 'SAFE',
      paths: [
        join(localAppData, 'CrashDumps'),
        join(programData, 'Microsoft', 'Windows', 'WER', 'ReportArchive'),
        join(programData, 'Microsoft', 'Windows', 'WER', 'ReportQueue'),
        join(programData, 'Microsoft', 'Windows', 'WER', 'Temp'),
        join(WINDIR, 'Minidump'),
      ],
    },
    devCache: {
      name: t('Cachés de paquetes y herramientas de desarrollo'),
      safety: 'SAFE',
      paths: getDevCaches().flatMap((c) => c.paths),
    },
    shaderCache: {
      name: t('Cachés de shaders de gráficos (GPU)'),
      safety: 'SAFE',
      paths: [
        join(localAppData, 'D3DSCache'),
        join(localAppData, 'NVIDIA', 'DXCache'),
        join(localAppData, 'NVIDIA', 'GLCache'),
        join(appData, 'NVIDIA', 'ComputeCache'),
        join(localAppData, 'AMD', 'DxcCache'),
        join(localAppData, 'AMD', 'DxCache'),
        join(localAppData, 'Intel', 'ShaderCache'),
      ],
    },
    browserCache: {
      name: t('Caché de navegadores web (sin cookies ni logins)'),
      safety: 'SAFE',
      paths: [],
      customClean: async (dryRun) => {
        const total = { deleted: 0, errors: 0, freedBytes: 0 };
        for (const { root, profile, caches } of getBrowsers()) {
          let folders = [];
          try {
            folders = (await readdir(root)).filter((name) => profile.test(name));
          } catch (err) {
            total.errors += unreadable(err);
          }
          for (const path of folders.flatMap((name) => caches.map((cache) => join(root, name, cache)))) {
            const r = await removeDirContents(path, { dryRun });
            for (const key of Object.keys(total)) total[key] += r[key];
          }
        }
        return total;
      },
    },
    thumbnails: {
      name: t('Caché de miniaturas de Windows Explorer'),
      safety: 'SAFE',
      paths: [],
      customClean: (dryRun) => removeMatchingFiles(
        join(localAppData, 'Microsoft', 'Windows', 'Explorer'), /^(thumbcache|iconcache)_.*\.db$/i, dryRun,
      ),
    },
    recycle: {
      name: t('Papelera de reciclaje'),
      safety: 'CAUTION',
    },
    downloads: {
      name: t('Descargas antiguas'),
      safety: 'CAUTION',
    },
  };
}

/** Limpia una categoría o, con dryRun, cuenta lo que se borraría: el recorrido es el mismo. */
async function cleanTarget({ paths, minAgeMs, customClean }, dryRun) {
  const total = { deleted: 0, errors: 0, freedBytes: 0 };
  const add = (r) => { for (const key of Object.keys(total)) total[key] += r[key]; };
  for (const p of paths) add(await removeDirContents(p, { dryRun, minAgeMs }));
  if (customClean) add(await customClean(dryRun));
  return total;
}

const toMB = (bytes) => Math.round((bytes / (1024 * 1024)) * 10) / 10;
const countOf = (n) => (n === 1 ? t('1 elemento') : t('{n} elementos', { n }));

// ═══════════════════════════════════════════════════════
// Escaneo de Almacenamiento
// ═══════════════════════════════════════════════════════

export async function runCleanupScanNative(ageDays = 30, onOutput) {
  const paths = prepareReport('cleanup');
  const { today, reportPath } = paths;
  const line = (s) => { onOutput(s); return s; };
  const lines = [];

  lines.push(line(t('# Reporte de Liberación de Espacio en Disco - {today}', { today })));
  lines.push(line(''));

  const targets = getSafeTargets();
  const summary = {};
  let grandTotalMB = 0;

  // 1. Temporales
  const measure = async (target) => toMB((await cleanTarget(target, true)).freedBytes);
  const tempOf = (path) => measure({ ...targets.temp, paths: [path] });
  const userTempMB = await tempOf(process.env.TEMP);
  const winTempMB = await tempOf(join(WINDIR, 'Temp'));
  const tempMB = Math.round((userTempMB + winTempMB) * 10) / 10;
  summary.temp = { total_mb: tempMB, error: false };
  grandTotalMB += tempMB;
  lines.push(line(t('## Archivos Temporales de más de 24 horas ({tempMB} MB)', { tempMB })));
  lines.push(line(t('- Temporales de usuario (%TEMP%): {userTempMB} MB', { userTempMB })));
  lines.push(line(t('- Temporales de Windows (%WINDIR%\\Temp): {winTempMB} MB', { winTempMB })));
  lines.push(line(''));

  // 2. Windows Update
  let winUpdateMB = 0;
  for (const p of targets.windowsUpdate.paths) winUpdateMB += await getDirSizeMB(p);
  winUpdateMB = Math.round(winUpdateMB * 10) / 10;
  summary.windows_update = { total_mb: winUpdateMB, error: false };
  grandTotalMB += winUpdateMB;
  lines.push(line(t('## Windows Update Download Cache ({winUpdateMB} MB)', { winUpdateMB })));
  lines.push(line(`- SoftwareDistribution\\Download: ${await getDirSizeMB(join(WINDIR, 'SoftwareDistribution', 'Download'))} MB`));
  lines.push(line(t('- Delivery Optimization: {size} MB', { size: await getDirSizeMB(join(WINDIR, 'SoftwareDistribution', 'DeliveryOptimization')) })));
  lines.push(line(''));

  // 3. Crash Dumps
  let crashMB = 0;
  for (const p of targets.crashDumps.paths) crashMB += await getDirSizeMB(p);
  crashMB = Math.round(crashMB * 10) / 10;
  summary.crash_dumps = { total_mb: crashMB, error: false };
  grandTotalMB += crashMB;
  lines.push(line(t('## Volcados de Error y Crash Dumps ({crashMB} MB)', { crashMB })));
  lines.push(line(t('- Volcados en AppData y WER: {crashMB} MB', { crashMB })));
  lines.push(line(''));

  // 4. Developer Caches
  let devMB = 0;
  for (const p of targets.devCache.paths) devMB += await getDirSizeMB(p);
  devMB = Math.round(devMB * 10) / 10;
  summary.dev_cache = { total_mb: devMB, error: false };
  grandTotalMB += devMB;
  lines.push(line(t('## Cachés de Desarrollo ({devMB} MB)', { devMB })));
  for (const p of targets.devCache.paths) {
    const size = await getDirSizeMB(p);
    if (size > 0) lines.push(line(`- \`${p}\`: ${size} MB`));
  }
  lines.push(line(''));

  // 5. Shader Caches
  let shaderMB = 0;
  for (const p of targets.shaderCache.paths) shaderMB += await getDirSizeMB(p);
  shaderMB = Math.round(shaderMB * 10) / 10;
  summary.shader_cache = { total_mb: shaderMB, error: false };
  grandTotalMB += shaderMB;
  lines.push(line(t('## Cachés de Shaders GPU ({shaderMB} MB)', { shaderMB })));
  for (const p of targets.shaderCache.paths) {
    const size = await getDirSizeMB(p);
    if (size > 0) lines.push(line(`- \`${p}\`: ${size} MB`));
  }
  lines.push(line(''));

  // 6. Navegadores
  const browserMB = await measure(targets.browserCache);
  summary.browser_cache = { total_mb: browserMB, error: false };
  grandTotalMB += browserMB;
  lines.push(line(t('## Caché de Navegadores Web ({browserMB} MB)', { browserMB })));
  lines.push(line(t('- Chrome, Edge, Firefox, Brave: {browserMB} MB', { browserMB })));
  lines.push(line(''));

  // 7. Miniaturas
  const thumbMB = await measure(targets.thumbnails);
  summary.thumbnails = { total_mb: thumbMB, error: false };
  grandTotalMB += thumbMB;
  lines.push(line(t('## Miniaturas de Explorador ({thumbMB} MB)', { thumbMB })));
  lines.push(line(t('- Caché de Explorer (thumbcache_*.db): {thumbMB} MB', { thumbMB })));
  lines.push(line(''));

  // 8. Papelera
  const bins = [];
  for (const bin of await recycleBins()) bins.push({ ...bin, ...await measureRecycleBin(bin.drive) });
  const binsMB = toMB(bins.reduce((sum, b) => sum + b.bytes, 0));
  summary.recycle_bin = { total_mb: binsMB, count: bins.reduce((sum, b) => sum + b.count, 0), error: bins.some((b) => !b.ok) };
  grandTotalMB += binsMB;
  lines.push(line(t('## Papelera de Reciclaje ({mb} MB)', { mb: binsMB })));
  for (const { drive, ok, count, mb, error } of bins) {
    lines.push(line(ok ? t('- Disco {drive} {count} elementos ({mb} MB)', { drive, count, mb }) : t('- Disco {drive} sin datos, {error}', { drive, error })));
  }
  lines.push(line(''));

  // 9. Descargas
  const dlResult = await deleteOldDownloads(ageDays, { dryRun: true });
  const dlMB = Math.round((dlResult.files.reduce((s, f) => s + f.bytes, 0) / (1024 * 1024)) * 10) / 10;
  summary.downloads = { total_mb: dlMB, count: dlResult.files.length, error: dlResult.error };
  grandTotalMB += dlMB;
  lines.push(line(t('## Descargas Antiguas (> {ageDays} días) ({dlMB} MB)', { ageDays, dlMB })));
  lines.push(line(t('- Archivos detectados: {length} ({dlMB} MB)', { length: dlResult.files.length, dlMB })));
  if (dlResult.files.length > 0) {
    lines.push(line('```'));
    for (const f of dlResult.files.slice(0, 30)) {
      lines.push(line(`${f.mb.toFixed(1)} MB  ${f.name}`));
    }
    if (dlResult.files.length > 30) lines.push(line(t('... y {files} archivos más', { files: dlResult.files.length - 30 })));
    lines.push(line('```'));
  }
  lines.push(line(''));

  grandTotalMB = Math.round(grandTotalMB * 10) / 10;
  lines.push(line(`---`));
  lines.push(line(t('**Espacio Total Recuperable Estimado: {grandTotalMB}**', { grandTotalMB: grandTotalMB >= 1024 ? (grandTotalMB / 1024).toFixed(2) + ' GB' : grandTotalMB + ' MB' })));

  const cleanupItems = [
    { key: 'temp', label: targets.temp.name, sizeMB: tempMB, safety: targets.temp.safety, hint: t('%TEMP% y Windows\\Temp. Lo de las últimas 24 horas no se toca') },
    { key: 'windowsUpdate', label: targets.windowsUpdate.name, sizeMB: winUpdateMB, safety: targets.windowsUpdate.safety, hint: t('Instaladores descargados ya aplicados') },
    { key: 'crashDumps', label: targets.crashDumps.name, sizeMB: crashMB, safety: targets.crashDumps.safety, hint: t('Crash dumps y reportes pasados') },
    { key: 'devCache', label: targets.devCache.name, sizeMB: devMB, safety: targets.devCache.safety, hint: t('npm, pip, uv, Cargo, VS Code y otras. En Desarrollo se eligen una por una') },
    { key: 'shaderCache', label: targets.shaderCache.name, sizeMB: shaderMB, safety: targets.shaderCache.safety, hint: 'DirectX, Vulkan, NVIDIA, AMD' },
    { key: 'browserCache', label: targets.browserCache.name, sizeMB: browserMB, safety: targets.browserCache.safety, hint: t('Todos los perfiles de Chrome, Edge, Brave, Firefox, Opera y Vivaldi (sin cookies)') },
    { key: 'thumbnails', label: targets.thumbnails.name, sizeMB: thumbMB, safety: targets.thumbnails.safety, hint: t('Caché de vistas previas de Explorer') },
    ...bins.map(({ key, drive, ok, count, mb, error }) => ({
      key,
      label: bins.length > 1 ? t('Papelera del disco {drive}', { drive }) : targets.recycle.name,
      sizeMB: mb,
      count,
      safety: targets.recycle.safety,
      hint: ok ? t('Lo que borraste de ese disco. No se puede deshacer') : t('Sin datos: {error}', { error }),
    })),
    { key: 'downloads', label: targets.downloads.name, sizeMB: dlMB, count: dlResult.files.length, safety: targets.downloads.safety, hint: t('Archivos con más de {ageDays} días; van a la Papelera', { ageDays }) },
  ];

  finishReport(paths, lines, {
    date: today,
    reportPath,
    total_recoverable_mb: grandTotalMB,
    ...summary,
  }, onOutput, cleanupItems);
}

// ═══════════════════════════════════════════════════════
// Acción de Limpieza
// ═══════════════════════════════════════════════════════

// Los archivos en uso se toleran; no poder abrir la carpeta es un fallo.
export function reportRecycle({ ok, freedBytes, error = t('no se pudo abrir la Papelera') }) {
  if (!ok) {
    reportFailure(t('Vaciar la Papelera: {error}', { error }));
    return t('ERROR: {error}; no se vació.', { error });
  }
  return t('Papelera: vaciada con éxito ({freedBytes} MB liberados)', { freedBytes: (freedBytes / (1024 * 1024)).toFixed(1) });
}

export function reportDownloads({ error, deleted, failed = 0, recycledBytes = 0 }) {
  if (error) {
    reportFailure(t('Limpiar descargas antiguas'));
    return t('ERROR: no se pudo leer la carpeta Descargas; no se tocó nada.');
  }
  if (failed) reportFailure(t('Enviar {failed} descarga(s) a la Papelera', { failed }));
  const sent = t('Descargas antiguas: {deleted} archivos enviados a la Papelera ({recycledBytes} MB; el espacio se libera al vaciarla)', { deleted, recycledBytes: (recycledBytes / (1024 * 1024)).toFixed(1) });
  return failed ? t('{sent}. {failed} no se pudieron enviar y siguen en Descargas.', { sent, failed }) : sent;
}

const LOG_LABELS = {
  get temp() { return t('Temporales'); },
  get windowsUpdate() { return t('Windows Update Cache'); },
  crashDumps: 'Crash Dumps & WER',
  get devCache() { return t('Cachés de Desarrollo'); },
  get shaderCache() { return t('Cachés de Shaders GPU'); },
  get browserCache() { return t('Caché de Navegadores'); },
  get thumbnails() { return t('Miniaturas Explorer'); },
};
const MAX_PLAN_NAMES = 100;

export async function runCleanupActionNative(envVars, onOutput, onProgress) {
  const writeLog = makeLogger('cleanup', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';

  const rawCats = String(envVars.CLEAN_CATEGORIES || '').split(',').map((s) => s.trim()).filter(Boolean);
  // Alias de compatibilidad
  const selected = new Set(rawCats.map((c) => (c === 'cache' ? 'browserCache' : c)));
  const targets = getSafeTargets();

  writeLog(t('=== Limpieza de Disco y Almacenamiento - Inicio{mode} ===', { mode: dryRun ? t(' (SIMULACION)') : '' }));
  writeLog(t('Categorias seleccionadas: {selected}', { selected: [...selected].join(', ') }));

  const categoryList = [
    'temp', 'windowsUpdate', 'crashDumps', 'devCache', 'shaderCache',
    'browserCache', 'thumbnails', ...[...selected].filter((c) => /^recycle(:|$)/.test(c)), 'downloads',
  ].filter((c) => selected.has(c));
  const bins = categoryList.some((c) => c.startsWith('recycle:')) ? await recycleBins() : [{ key: 'recycle', drive: SYSTEM_DRIVE }];

  let totalFreedBytes = 0;
  let totalDeletedFiles = 0;
  let totalErrors = 0;

  for (let i = 0; i < categoryList.length; i++) {
    if (isCancelled()) {
      writeLog(t('Cancelado. Sin tocar: {categoryList}.', { categoryList: categoryList.slice(i).join(', ') }));
      break;
    }
    const cat = categoryList[i];
    if (onProgress) {
      onProgress({ current: i + 1, total: categoryList.length, percentage: Math.round(((i + 1) / categoryList.length) * 100) });
    }

    if (LOG_LABELS[cat]) {
      const r = await cleanTarget(targets[cat], dryRun);
      const size = `${toMB(r.freedBytes).toFixed(1)} MB (${countOf(r.deleted)})`;
      totalFreedBytes += r.freedBytes;
      totalDeletedFiles += r.deleted;
      if (dryRun) {
        writeLog(t('[SIMULACION] {category}: se liberarian ~{size}', { category: LOG_LABELS[cat], size }));
        if (r.errors) writeLog(t('  {items} sin permiso de lectura: se quedan como están.', { items: countOf(r.errors) }));
        if (r.deleted) planChange('cleanup', t('{name}: borrar {size}', { name: targets[cat].name, size }), false);
      } else {
        totalErrors += r.errors;
        writeLog(t('{category}: liberados {size}', { category: LOG_LABELS[cat], size }));
      }
    }

    if (/^recycle(:|$)/.test(cat)) {
      const drive = bins.find((b) => b.key.toUpperCase() === cat.toUpperCase())?.drive;
      if (!drive) {
        writeLog(reportRecycle({ ok: false, error: t('el disco {drive} no está conectado', { drive: cat.slice(8) }) }));
      } else if (dryRun) {
        const rb = await measureRecycleBin(drive);
        totalFreedBytes += rb.bytes;
        totalDeletedFiles += rb.count;
        if (!rb.ok) writeLog(`${drive} ${reportRecycle(rb)}`);
        else writeLog(`${drive} ` + t('[SIMULACION] Papelera: se vaciarian {count} elementos (~{mb} MB). ESTO NO SE PUEDE DESHACER.', { count: rb.count, mb: rb.mb }));
        if (rb.count) planChange('cleanup', t('Vaciar la Papelera del disco {drive} ({mb} MB, {items})', { drive, mb: rb.mb.toFixed(1), items: countOf(rb.count) }), false);
      } else {
        const r = await emptyRecycleBinNative(drive);
        totalFreedBytes += r.freedBytes;
        totalDeletedFiles += r.deleted;
        totalErrors += r.errors;
        writeLog(`${drive} ${reportRecycle(r)}`);
      }
    }

    if (cat === 'downloads') {
      const ageDays = envVars.DOWNLOADS_AGE_DAYS ? Number(envVars.DOWNLOADS_AGE_DAYS) : 30;
      if (dryRun) {
        const r = await deleteOldDownloads(ageDays, { dryRun: true });
        totalDeletedFiles += r.files.length;
        if (r.error) writeLog(reportDownloads(r));
        else writeLog(t('[SIMULACION] Descargas antiguas (> {ageDays} dias): {length} archivos detectados', { ageDays, length: r.files.length }));
        for (const f of r.files.slice(0, 20)) writeLog(`  - ${f.name} (${f.mb} MB)`);
        if (r.files.length) {
          const names = r.files.slice(0, MAX_PLAN_NAMES).map((f) => f.name);
          if (r.files.length > names.length) names.push(t('y {files} más', { files: r.files.length - names.length }));
          const mb = toMB(r.files.reduce((sum, f) => sum + f.bytes, 0)).toFixed(1);
          planChange('cleanup', t('Descargas de más de {ageDays} días: enviar a la Papelera {mb} MB ({items})', { ageDays, mb, items: countOf(r.files.length) }), true, { names });
        }
      } else {
        const r = await deleteOldDownloads(ageDays, { dryRun: false });
        totalDeletedFiles += r.deleted;
        writeLog(reportDownloads(r));
      }
    }
  }

  const totalFreedMB = Math.round((totalFreedBytes / (1024 * 1024)) * 10) / 10;
  if (!dryRun && totalDeletedFiles > 0) {
    appendChange('cleanup', {
      action: 'disk_clean',
      categories: [...selected],
      freedMB: totalFreedMB,
      deletedFiles: totalDeletedFiles,
    });
  }

  if (totalErrors > 0 && totalDeletedFiles === 0) reportFailure(t('Limpieza: no se borró nada; {totalErrors} elemento(s) en uso o sin permiso', { totalErrors }));
  const errorSuffix = totalErrors > 0 ? t(' | {totalErrors} elemento(s) quedaron sin borrar porque están en uso o sin permiso', { totalErrors }) : '';
  writeLog(t('=== Limpieza de Disco - Fin ({result}{errorSuffix}) ===', { result: dryRun ? t('Simulacion completada') : t('Liberados {totalFreedMB} MB en total', { totalFreedMB }), errorSuffix }));
  return { ok: totalErrors === 0 || totalDeletedFiles > 0, dryRun, freedMB: totalFreedMB, deletedFiles: totalDeletedFiles, errors: totalErrors };
}
