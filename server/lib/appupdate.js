import { createHash } from 'crypto';
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { setTimeout as sleep } from 'timers/promises';
import { PROJECT_ROOT, spawnCapture, throwIfCancelled } from './shared.js';
import { t } from '../../locales/i18n.js';

const REPO = 'helx-systems/OptiHelx';
const MAX_BYTES = 200 * 1024 * 1024;
const HEADERS = { 'User-Agent': 'OptiHelx' };
const DIR = join(PROJECT_ROOT, 'updates');
const PLAN = join(DIR, 'plan.txt');
const RUNNING = join(DIR, 'running.txt'); // el plan, desde que el actualizador lo reclama
/** Lo que se deja leer el aviso, y lo que se espera a que el actualizador cierre la app. */
export const WAIT = { notice: 6000, start: 60000 };

const parse = (tag) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag ?? '')?.slice(1).map(Number) ?? null;

export function isNewer(tag, current) {
  const [a, b] = [parse(tag), parse(current)];
  if (!a || !b) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
}

export const { version: VERSION } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'));

/** Compara con el ultimo release publicado. `installer` es null si no hay nada que instalar. */
export async function checkUpdate() {
  const current = VERSION;
  const fail = (message, cause) => { throw Object.assign(new Error(message, { cause }), { statusCode: 502 }); };
  // No usa api.github.com: su limite de 60 consultas por hora se comparte con todo lo que sale por la misma IP.
  const res = await fetch(`https://github.com/${REPO}/releases/latest/download/update.json`, { headers: HEADERS, signal: AbortSignal.timeout(10000) })
    .catch((err) => fail(t('No se pudo contactar a GitHub. Revisa tu conexión.'), err));
  if (res.status === 429) fail(t('GitHub limitó las consultas desde tu conexión. Inténtalo de nuevo más tarde.'));
  if (!res.ok) fail(t('No se pudo buscar actualizaciones: GitHub respondió {status}.', { status: res.status }));
  const { version, sha256, size } = await res.json().catch(() => ({}));
  if (!parse(version) || !/^[0-9a-f]{64}$/.test(sha256) || !Number.isInteger(size) || size <= 0) {
    fail(t('Los datos de la última versión están incompletos. Inténtalo de nuevo más tarde.'));
  }
  const latest = parse(version).join('.');
  const name = `OptiHelx_${latest}_x64-setup.exe`;
  return {
    current,
    latest,
    installer: isNewer(latest, current)
      ? { name, version: latest, url: `https://github.com/${REPO}/releases/download/v${latest}/${name}`, sha256, size }
      : null,
  };
}

async function download({ url, sha256, size }, { signal, onProgress }) {
  const res = await fetch(url, { headers: HEADERS, signal });
  if (!res.ok) throw new Error(t('No se pudo descargar la actualización: GitHub respondió {status}', { status: res.status }));
  const chunks = [];
  let received = 0;
  let shown = null;
  for await (const chunk of res.body) {
    received += chunk.length;
    if (received > Math.min(size, MAX_BYTES)) throw new Error(t('La descarga es más grande de lo que anuncia GitHub. No se instaló nada.'));
    chunks.push(chunk);
    const percentage = Math.floor((received / size) * 100);
    if (percentage !== shown) {
      shown = percentage;
      onProgress({ percentage, message: t('Descargando {percentage}%', { percentage }) });
    }
  }
  const file = Buffer.concat(chunks);
  if (createHash('sha256').update(file).digest('hex') !== sha256) {
    throw new Error(t('La descarga no coincide con la publicada en GitHub. No se instaló nada; inténtalo de nuevo.'));
  }
  return file;
}

// Sale con 2 si la app corre elevada por UAC (TokenElevationType, 18, da 2): el Explorador lanza el
// actualizador sin ese permiso y no podria cerrarla. Sin UAC, los dos corren igual y el tipo es 1.
const SHORTCUT_PS = `$ErrorActionPreference = 'Stop'
Add-Type -Namespace Win -Name Token -MemberDefinition '[DllImport("advapi32.dll")] public static extern bool GetTokenInformation(System.IntPtr token, int kind, out int value, int size, out int used);'
$type = 0; $used = 0
if (-not [Win.Token]::GetTokenInformation([Security.Principal.WindowsIdentity]::GetCurrent().Token, 18, [ref]$type, 4, [ref]$used)) { exit 1 }
if ($type -eq 2) { exit 2 }
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:UPDATE_LINK)
$s.TargetPath = $env:UPDATE_EXE
$s.Arguments = '--apply-update'
$s.Save()
if ($s.TargetPath -ne $env:UPDATE_EXE) { exit 1 }`;

/**
 * Descarga el instalador, lo comprueba y se lo deja al actualizador (src-tauri/src/update.rs), que cierra
 * esta app: si todo va bien, no llega a volver. A disco solo llega si la huella coincide.
 */
export async function installUpdate(installer, io) {
  const pending = unfinished();
  if (pending) throw new Error(pending.error);
  const file = await download(installer, io).catch((err) => { throwIfCancelled(); throw err; });
  throwIfCancelled();

  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  const path = join(DIR, installer.name);
  writeFileSync(path, file, { flush: true });
  // Por el Explorador: lo que lanza este proceso muere con la app. El Explorador no pasa argumentos,
  // asi que van en un acceso directo. Sin el, se abre el asistente.
  const link = join(DIR, 'actualizar.lnk');
  const updater = join(DIR, 'OptiHelx-updater.exe');
  const app = process.env.OPTIHELX_APP_EXE; // sin ella (desarrollo) no hay version instalada que apartar
  const { code } = await spawnCapture('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SHORTCUT_PS], 30000, { UPDATE_LINK: link, UPDATE_EXE: updater });
  throwIfCancelled();
  if (!app || code !== 0 || !existsSync(link)) {
    await openWithExplorer(path);
    return { path, elevated: code === 2 };
  }

  // El respaldo de otra vez no puede pasar por la version actual. Y si aqui no se puede escribir, mejor
  // saberlo antes de cerrar la app.
  const previous = join(dirname(app), '_optihelx_previous');
  try {
    rmSync(previous, { recursive: true, force: true });
    mkdirSync(previous);
    rmSync(previous, { recursive: true });
  } catch (err) {
    throw new Error(t('No se pudo escribir en {dir}, así que no se cambió nada. Cierra OptiHelx y ejecuta como administrador este instalador: {path}', { dir: dirname(app), path }), { cause: err });
  }
  // Una copia de la version actual: funciona, y no esta en la carpeta que se va a cambiar. Tiene que
  // sobrevivir a un corte de luz, como el plan: es quien retoma la actualizacion.
  copyFileSync(app, updater);
  const copy = openSync(updater, 'r+');
  fsyncSync(copy);
  closeSync(copy);
  const lastResort = t('No se pudo actualizar OptiHelx ni volver a la versión anterior. Reinicia el equipo: al iniciar sesión se intentará otra vez.\n\nSi sigue sin abrir, ejecuta este instalador:\n{path}', { path });
  writeFileSync(PLAN, [path, installer.version, VERSION, dirname(app), lastResort].join('\n'), { flush: true });
  io.onProgress({ message: t('OptiHelx se va a cerrar para actualizarse'), closing: true });
  try {
    await sleep(WAIT.notice, null, { signal: io.signal });
    await openWithExplorer(link);
    await sleep(WAIT.start, null, { signal: io.signal });
    if (existsSync(RUNNING)) await sleep(WAIT.start); // ya lo tiene el actualizador, que va a cerrar la app
  } catch (err) {
    if (existsSync(RUNNING)) await sleep(WAIT.start); // tarde para cancelar: decirlo seria mentir
    throwIfCancelled();
    throw err;
  } finally {
    rmSync(PLAN, { force: true }); // sin plan, un actualizador que llegue tarde no hace nada
  }
  throw new Error(t('No se pudo empezar la actualización: Windows no abrió el actualizador, quizá por un antivirus. No se cambió nada.'));
}

// Devuelve 1 aunque funcione, asi que su codigo no dice nada.
const openWithExplorer = (path) => spawnCapture('explorer.exe', [path], 15000);

const CAUSES = {
  resume: ({ current }) => t('No se actualizó: Windows no dejó preparar la recuperación por si el equipo se apaga a mitad. Sigues en la versión {current}.', { current }),
  space: ({ current }) => t('No se actualizó: no queda espacio en el disco. Libera espacio e inténtalo de nuevo. Sigues en la versión {current}.', { current }),
  busy: ({ current }) => t('No se actualizó: hay una tarea programada de OptiHelx en curso. Inténtalo cuando termine. Sigues en la versión {current}.', { current }),
  close: ({ current }) => t('No se actualizó: Windows no dejó cerrar OptiHelx. Reinicia el equipo e inténtalo de nuevo. Sigues en la versión {current}.', { current }),
  locked: ({ current }) => t('No se actualizó: otro programa tiene abiertos archivos de OptiHelx. Reinicia el equipo e inténtalo de nuevo. Sigues en la versión {current}.', { current }),
  installer: ({ code, current }) => t('El instalador falló (código {code}), a menudo por falta de espacio en disco o por un antivirus. Se recuperó la versión {current}.', { code, current }),
  timeout: ({ current }) => t('El instalador no terminó a tiempo. Se recuperó la versión {current}.', { current }),
  opens: ({ version, current }) => t('La versión {version} se instaló, pero no llegó a abrirse. Se recuperó la versión {current}.', { version, current }),
};

const read = (name) => { const file = join(DIR, name); return existsSync(file) ? readFileSync(file, 'utf-8').split('\n') : null; };

/** Con los dos archivos, la vuelta atras no pudo terminar: el actualizador los necesita para retomarla. */
function unfinished() {
  const version = existsSync(join(DIR, 'result.txt')) && read('running.txt')?.[1];
  return version ? { version, error: t('La actualización a {version} falló y quedó a medias. Reinicia el equipo para que termine de volver a la versión anterior.', { version }) } : null;
}

/** Como termino la actualizacion que cerro la app, para contarlo al volver a abrir. */
export function endedUpdate() {
  const failed = read('result.txt');
  if (failed) {
    const [cause, code] = failed[0].split(' ');
    const version = failed[1];
    const pending = unfinished();
    if (pending) return [{ key: 'app-update', meta: { version: pending.version }, error: pending.error }];
    rmSync(join(DIR, 'result.txt'), { force: true });
    const error = (CAUSES[cause] ?? CAUSES.opens)({ version, code, current: VERSION });
    return [{ key: 'app-update', meta: { version }, error }];
  }
  // El actualizador lo borra cuando comprueba que esta version abrio.
  const version = read('running.txt')?.[1];
  return version === VERSION ? [{ key: 'app-update', meta: { version }, status: 'done', error: null, result: { updated: true } }] : [];
}
