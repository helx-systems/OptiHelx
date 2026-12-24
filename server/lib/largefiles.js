import { readdir, stat } from 'fs/promises';
import { existsSync } from 'fs';
import { join, extname, basename } from 'path';
import { listFiles } from './foldersize.js';
import { rootsOf, systemPaths } from './places.js';
import { spawnCapture, isCancelled, reportFailure, throwIfCancelled } from './shared.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Buscador de Archivos Gigantes (Space Hogs Hunter)
//
// Identifica archivos de gran tamaño (>250 MB por defecto)
// en las carpetas de usuario para que el operador pueda
// auditar y liberar espacio masivo de forma consciente.
// ═══════════════════════════════════════════════════════

const CATEGORY_MAP = {
  get '.iso'() { return t('Imagen de Disco'); },
  get '.vmdk'() { return t('Disco Virtual'); },
  get '.vhd'() { return t('Disco Virtual'); },
  get '.vhdx'() { return t('Disco Virtual'); },
  get '.qcow2'() { return t('Disco Virtual'); },
  '.mp4': 'Video',
  '.mkv': 'Video',
  '.avi': 'Video',
  '.mov': 'Video',
  get '.zip'() { return t('Archivo Comprimido'); },
  get '.rar'() { return t('Archivo Comprimido'); },
  get '.7z'() { return t('Archivo Comprimido'); },
  get '.tar'() { return t('Archivo Comprimido'); },
  get '.gz'() { return t('Archivo Comprimido'); },
  get '.exe'() { return t('Instalador / Ejecutable'); },
  get '.msi'() { return t('Instalador / Paquete'); },
  '.dmp': 'Crash Dump',
  '.dump': 'Crash Dump',
  get '.log'() { return t('Registro de Logs'); },
  get '.bak'() { return t('Copia de Seguridad'); },
};

const IGNORED_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.svn',
  'appdata',
  'application data',
  'windows',
  'winsxs',
  'program files',
  'program files (x86)',
  '$recycle.bin',
  'system volume information',
]);

export function classifyFile(filePath) {
  const ext = extname(filePath).toLowerCase();
  return CATEGORY_MAP[ext] || t('Otro archivo grande');
}

export function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const HOME = { maxDepth: 4, skip: (_dir, name) => IGNORED_DIR_NAMES.has(name.toLowerCase()) || name.startsWith('.') };

/** Como se muestra un archivo, o null si es menor, esta bloqueado o ya no esta. */
async function describeFile(path, minSizeBytes) {
  const info = await stat(path).catch(() => null);
  if (!info || info.size < minSizeBytes) return null;
  return {
    path,
    name: basename(path),
    sizeBytes: info.size,
    sizeMB: Math.round((info.size / (1024 * 1024)) * 10) / 10,
    sizeFormatted: formatBytes(info.size),
    category: classifyFile(path),
    mtime: info.mtime.toISOString().slice(0, 10),
  };
}

async function collectLargeFiles(dirPath, minSizeBytes, { maxDepth, skip }, depth, results) {
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return; // no existe o no se deja leer
  }
  for (const entry of entries) {
    if (isCancelled()) break;
    const path = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (depth < maxDepth && !skip(dirPath, entry.name)) await collectLargeFiles(path, minSizeBytes, { maxDepth, skip }, depth + 1, results);
    } else if (entry.isFile()) {
      const file = await describeFile(path, minSizeBytes);
      if (file) results.push(file);
    }
  }
}

export async function scanDirForLargeFiles(dirPath, minSizeBytes) {
  const results = [];
  await collectLargeFiles(dirPath, minSizeBytes, HOME, 0, results);
  return results;
}

/** False si alguna carpeta no se dejo leer. Una unidad entera, incluido AppData (discos virtuales, modelos). Lo de Windows y los programas instalados no se borra a mano. */
async function scanDrive(drive, minSizeBytes, results) {
  const { paths, ok, complete } = await listFiles(drive, minSizeBytes, {
    dirs: ['node_modules', '.git', ...systemPaths(drive)],
    files: ['pagefile.sys', 'hiberfil.sys', 'swapfile.sys'].map((f) => `${drive}${f}`),
  });
  throwIfCancelled();
  if (!ok) reportFailure(t('Leer {name}', { name: drive }));
  for (const path of paths) {
    const file = await describeFile(path, minSizeBytes);
    if (file) results.push(file);
  }
  return complete;
}

/**
 * Obtiene las rutas estándar de usuario para escanear.
 */
function getUserScanRoots() {
  const userProfile = process.env.USERPROFILE || 'C:\\Users\\Default';
  const roots = [
    join(userProfile, 'Downloads'),
    join(userProfile, 'Videos'),
    join(userProfile, 'Documents'),
    join(userProfile, 'Desktop'),
    process.env.TEMP || join(userProfile, 'AppData', 'Local', 'Temp'),
  ];
  return roots.filter(Boolean);
}

const MAX_SHOWN = 200;

/** Busca archivos grandes en `places`: las carpetas del usuario (`home`) o unidades enteras. */
export async function findLargeFiles(minSizeMB = 250, onProgress = () => {}, places = ['home']) {
  const minSizeBytes = Number(minSizeMB) * 1024 * 1024;
  const home = getUserScanRoots();
  const roots = rootsOf(places, home);
  const allFiles = [];
  const incomplete = [];

  for (const [i, root] of roots.entries()) {
    onProgress({ current: i + 1, total: roots.length, message: basename(root) || root });
    if (home.includes(root)) await collectLargeFiles(root, minSizeBytes, HOME, 0, allFiles);
    else if (!await scanDrive(root, minSizeBytes, allFiles)) incomplete.push(root.slice(0, 2));
  }
  throwIfCancelled();

  allFiles.sort((a, b) => b.sizeBytes - a.sizeBytes);
  const totalBytes = allFiles.reduce((acc, f) => acc + f.sizeBytes, 0);

  return {
    minSizeMB,
    fileCount: allFiles.length,
    totalBytes,
    totalFormatted: formatBytes(totalBytes),
    files: allFiles.slice(0, MAX_SHOWN),
    incomplete,
  };
}

/**
 * Revela un archivo en el Explorador de Windows sin ejecutarlo.
 */
export async function revealInExplorer(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error(t('Ruta de archivo inválida'));
  }
  const cleanPath = filePath.trim();
  // Validar ruta local de Windows con letra de unidad absoluta y sin comodines ni rutas de red UNC
  if (!/^[A-Za-z]:\\[^"<>|?*]+$/.test(cleanPath) || cleanPath.startsWith('\\\\')) {
    throw new Error(t('Ruta inválida o no permitida'));
  }
  if (!existsSync(cleanPath)) {
    throw new Error(t('El archivo no existe en el disco'));
  }
  // explorer.exe /select,"<ruta>"
  return spawnCapture('explorer.exe', [`/select,${cleanPath}`], 5000);
}
