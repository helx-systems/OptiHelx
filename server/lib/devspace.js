// Espacio que ocupa programar: cachés de herramientas y carpetas que se regeneran al
// compilar o instalar. De un proyecto solo se ofrece lo que su propio archivo sabe rehacer.
import { lstat, readFile, readdir, rmdir, stat, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { basename, dirname, join } from 'path';
import { getDevCaches, removeDirContents } from './cleanup.js';
import { measureDir } from './foldersize.js';
import { formatBytes } from './largefiles.js';
import { isSystemDir, rootsOf } from './places.js';
import {
  MODULES, appendChange, finishReport, isCancelled, loadItems, loadJsonSafe, localStamp, makeLogger, planChange, prepareReport,
  reportFailure, throwIfCancelled,
} from './shared.js';
import { t } from '../../locales/i18n.js';

const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
const KINDS = {
  target: {
    tool: 'Rust',
    // CACHEDIR.TAG lo escribe Cargo: distingue su `target` del de otra herramienta.
    proof: (project, dir) => existsSync(join(project, 'Cargo.toml')) && existsSync(join(dir, 'CACHEDIR.TAG')),
  },
  node_modules: {
    tool: 'Node',
    proof: (project) => existsSync(join(project, 'package.json')) && LOCKFILES.some((f) => existsSync(join(project, f))),
  },
};

/** Que herramienta puede rehacer esa carpeta, o undefined si ninguna. */
export function toolOf(dir) {
  if (/[\\/]site-packages[\\/]/i.test(dir)) return undefined; // viene dentro de un paquete de Python instalado
  const kind = Object.hasOwn(KINDS, basename(dir)) && KINDS[basename(dir)];
  return kind && kind.proof(dirname(dir), dir) ? kind.tool : undefined;
}

const skipped = (dir, name) => name.startsWith('.') || name === 'node_modules' || name.toLowerCase() === 'appdata' || isSystemDir(dir, name);

/** Añade a `found` lo regenerable que hay bajo `dir`. No entra en enlaces. False si no se pudo leer. */
export async function findBuilds(dir, found) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (isCancelled()) break;
    if (!entry.isDirectory()) continue;
    const full = join(dir, entry.name);
    if (toolOf(full)) found.push(full);
    else if (!skipped(dir, entry.name)) await findBuilds(full, found);
  }
  return true;
}

/** Bytes de una carpeta. Si no se pudo leer se dice: un cero pareceria vacia. */
async function sizeOf(dir) {
  const { bytes, ok } = await measureDir(dir);
  if (!ok && !isCancelled()) reportFailure(t('Medir {dir}', { dir }));
  return bytes;
}

/** Ultima compilacion o instalacion: la que mueve la fecha de la carpeta o de lo primero que tiene dentro. */
async function lastChange(path) {
  const times = await Promise.all(['', 'debug', 'release', '.rustc_info.json'].map((name) => stat(join(path, name)).then((s) => s.mtimeMs, () => 0)));
  return localStamp(new Date(Math.max(...times))).date;
}

async function measureBuild(path) {
  return {
    path,
    tool: toolOf(path),
    project: projectName(path),
    bytes: await sizeOf(path),
    lastChange: await lastChange(path),
    // Borrar `target` se lleva tambien los instaladores que se hayan compilado.
    hasInstallers: existsSync(join(path, 'release', 'bundle')),
  };
}

/** Con la carpeta que lo contiene: hay muchos `src-tauri` y `frontend`. */
const projectName = (path) => [dirname(dirname(path)), dirname(path)].map((d) => basename(d)).filter(Boolean).join('\\');

const lastPlaces = () => loadJsonSafe(join(MODULES.devspace.dir, 'reports', MODULES.devspace.countsFile), {}).places ?? ['home'];
const sum = (list) => list.reduce((total, it) => total + it.bytes, 0);
const toMB = (bytes) => Math.round((bytes / 1048576) * 10) / 10;

/**
 * `places` es donde buscar proyectos; sin nada, donde se busco la ultima vez. Con 'known' no
 * busca: vuelve a medir lo que ya se conocia, que es lo que toca despues de borrar.
 */
export async function runDevSpaceScanNative(places, onOutput, onProgress = () => {}) {
  const paths = prepareReport('devspace');
  const known = places === 'known';
  const where = known || !places ? lastPlaces() : places;
  const lines = [];
  const line = (s = '') => { onOutput(s); lines.push(s); };

  line(t('# Espacio de desarrollo - {today}', { today: paths.today }));
  line();
  line(t('## Cachés de herramientas'));
  const caches = [];
  for (const { id, name, paths: dirs } of getDevCaches()) {
    let bytes = 0;
    const present = dirs.filter((d) => existsSync(d));
    for (const dir of present) bytes += await sizeOf(dir);
    if (!bytes) continue;
    caches.push({ id, name, bytes, paths: present });
    line(`- ${name}: ${formatBytes(bytes)}`);
  }
  if (!caches.length) line(t('- Ninguna ocupa espacio.'));
  throwIfCancelled();

  const found = [];
  if (known) found.push(...(loadItems('devspace')?.builds ?? []).map((b) => b.path).filter(toolOf));
  else {
    const roots = rootsOf(where, [process.env.USERPROFILE].filter(Boolean));
    for (const [i, root] of roots.entries()) {
      onProgress({ current: i + 1, total: roots.length, message: t('Buscando proyectos en {root}', { root }) });
      if (!await findBuilds(root, found)) reportFailure(t('Leer {name}', { name: root }));
      throwIfCancelled();
    }
  }
  const builds = [];
  for (const [i, path] of found.entries()) {
    onProgress({ current: i + 1, total: found.length, message: projectName(path) });
    builds.push(await measureBuild(path));
    throwIfCancelled();
  }
  builds.sort((a, b) => b.bytes - a.bytes);

  line();
  line(t('## Compilados y dependencias de proyectos'));
  line(t('Buscado en: {where}', { where: where.map((p) => (p === 'home' ? t('tu carpeta de usuario') : p)).join(', ') || t('ningún disco') }));
  line();
  for (const b of builds) line(`- ${b.tool} · ${b.project}: ${formatBytes(b.bytes)} · \`${b.path}\``);
  if (!builds.length) line(t('- No se encontró ninguno.'));
  line();
  line(t('**Total que se puede regenerar: {caches}**', { caches: formatBytes(sum(caches) + sum(builds)) }));

  finishReport(paths, lines, {
    date: paths.today, places: where, cacheMB: toMB(sum(caches)), buildMB: toMB(sum(builds)), buildCount: builds.length,
  }, onOutput, { places: where, caches, builds });
}

async function clear(dir, dryRun) {
  let hasContent = false;
  try {
    hasContent = (await readdir(dir)).length > 0;
  } catch (err) {
    if (err.code !== 'ENOENT') return { deleted: 0, errors: 1, freedBytes: 0 };
  }
  if (dryRun) return { deleted: hasContent ? 1 : 0, errors: 0, freedBytes: hasContent ? await sizeOf(dir) : 0 };
  const r = await removeDirContents(dir);
  // removeDirContents no vacia lo que cuelga de la raiz de un disco: que se sepa.
  if (hasContent && !r.deleted && !r.errors && !isCancelled()) r.errors++;
  return r;
}

/** Vacia la carpeta y la quita. Vuelve a comprobarla: el escaneo pudo ser hace dias. */
async function removeBuild(path, dryRun) {
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory() || !toolOf(path)) return null;
  const mark = join(path, 'CACHEDIR.TAG');
  const tag = await readFile(mark).catch(() => null); // node_modules no la lleva
  const r = await clear(path, dryRun);
  if (dryRun) return r;
  if (!r.errors && !isCancelled()) await rmdir(path).catch(() => { r.errors++; });
  // Quedo a medias: sin su marca dejaria de ofrecerse y no se podria reintentar.
  if (tag && existsSync(path) && !existsSync(mark)) await writeFile(mark, tag);
  return r;
}

export async function runDevSpaceActionNative(envVars, onOutput, onProgress = () => {}) {
  const writeLog = makeLogger('devspace', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const ids = String(envVars.CACHES ?? '').split(',');
  const work = [
    ...getDevCaches().filter((c) => ids.includes(c.id)).map(({ name, paths }) => ({
      label: t('Caché de {name}', { name }),
      async run() {
        const total = { deleted: 0, errors: 0, freedBytes: 0 };
        for (const dir of paths) {
          const r = await clear(dir, dryRun);
          for (const key of Object.keys(total)) total[key] += r[key];
        }
        return total;
      },
    })),
    ...[].concat(envVars.BUILDS ?? []).map((path) => ({
      label: `${projectName(path)} (${path})`,
      run: () => removeBuild(path, dryRun),
    })),
  ];

  writeLog(t('=== Espacio de desarrollo - Inicio{mode} ===', { mode: dryRun ? t(' (SIMULACION)') : '' }));
  const done = [];
  let freed = 0;
  let deleted = 0;
  let errors = 0;
  for (const [i, { label, run }] of work.entries()) {
    if (isCancelled()) { writeLog(t('Cancelado. Sin tocar: {work}.', { work: work.slice(i).map((w) => w.label).join(', ') })); break; }
    onProgress({ current: i + 1, total: work.length, message: label });
    const r = await run();
    if (!r) {
      if (!dryRun) reportFailure(t('{label}: ya no se reconoce como regenerable', { label }));
      writeLog(t('{label}: ya no está o ya no se reconoce como regenerable; no se toca.', { label }));
      continue;
    }
    const size = formatBytes(r.freedBytes);
    if (dryRun && r.deleted) planChange('devspace', t('{label}: borrar {size}', { label, size }), false);
    writeLog(`${dryRun ? `${t('[SIMULACION]')} ` : ''}${label}: ${dryRun ? t('se liberarían') : t('liberados')} ${size}${r.errors ? t('; {errors} elemento(s) en uso o sin permiso', { errors: r.errors }) : ''}`);
    if (r.deleted) done.push(label);
    freed += r.freedBytes;
    deleted += r.deleted;
    errors += r.errors;
  }

  if (!dryRun && deleted) appendChange('devspace', { action: t('Borrar {done}', { done: done.join('; ') }), freedMB: toMB(freed), deletedFiles: deleted });
  if (!dryRun && errors && !deleted) reportFailure(t('No se borró nada: {errors} elemento(s) en uso o sin permiso', { errors }));
  writeLog(t('=== Espacio de desarrollo - Fin ({dryRun} {freed}) ===', { dryRun: dryRun ? t('se liberarían') : t('liberados'), freed: formatBytes(freed) }));
}
