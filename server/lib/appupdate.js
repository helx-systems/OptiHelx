import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { PROJECT_ROOT, spawnCapture, throwIfCancelled } from './shared.js';
import { t } from '../../locales/i18n.js';

const REPO = 'helx-systems/OptiHelx';
const MAX_BYTES = 200 * 1024 * 1024;
const HEADERS = { 'User-Agent': 'OptiHelx' };

const parse = (tag) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag ?? '')?.slice(1).map(Number) ?? null;

export function isNewer(tag, current) {
  const [a, b] = [parse(tag), parse(current)];
  if (!a || !b) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
}

const currentVersion = () => JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8')).version;

/** Compara con el ultimo release publicado. `installer` es null si no hay nada que instalar. */
export async function checkUpdate() {
  const current = currentVersion();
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
      ? { name, url: `https://github.com/${REPO}/releases/download/v${latest}/${name}`, sha256, size }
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

// /P: solo una barra de progreso, sin preguntas. /R: al terminar vuelve a abrir la app.
// Sale con 2 si la app corre elevada por UAC (TokenElevationType, 18, da 2): el Explorador lanza el
// instalador sin ese permiso y no podria cerrarla. Sin UAC, los dos corren igual y el tipo es 1.
const SHORTCUT_PS = `$ErrorActionPreference = 'Stop'
Add-Type -Namespace Win -Name Token -MemberDefinition '[DllImport("advapi32.dll")] public static extern bool GetTokenInformation(System.IntPtr token, int kind, out int value, int size, out int used);'
$type = 0; $used = 0
if (-not [Win.Token]::GetTokenInformation([Security.Principal.WindowsIdentity]::GetCurrent().Token, 18, [ref]$type, 4, [ref]$used)) { exit 1 }
if ($type -eq 2) { exit 2 }
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:UPDATE_LINK)
$s.TargetPath = $env:UPDATE_SETUP
$s.Arguments = '/P /R /UPDATE'
$s.Save()
if ($s.TargetPath -ne $env:UPDATE_SETUP) { exit 1 }`;

/** Descarga el instalador, lo comprueba y lo lanza. A disco solo llega si la huella coincide. */
export async function installUpdate(installer, io) {
  const file = await download(installer, io).catch((err) => { throwIfCancelled(); throw err; });
  throwIfCancelled();

  const dir = join(PROJECT_ROOT, 'updates');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const path = join(dir, installer.name);
  writeFileSync(path, file);
  // Por el Explorador: lo que lanza este proceso muere con la app, y el instalador la cierra.
  // El Explorador no pasa argumentos, asi que van en un acceso directo. Sin el, se abre el asistente.
  const link = join(dir, 'actualizar.lnk');
  const { code } = await spawnCapture('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SHORTCUT_PS], 30000, { UPDATE_LINK: link, UPDATE_SETUP: path });
  throwIfCancelled();
  const automatic = code === 0 && existsSync(link);
  // Devuelve 1 aunque funcione, asi que su codigo no dice nada.
  await spawnCapture('explorer.exe', [automatic ? link : path], 15000);
  return { path, automatic, elevated: code === 2 };
}
