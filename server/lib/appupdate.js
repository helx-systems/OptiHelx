import { createHash } from 'crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { PROJECT_ROOT, spawnCapture, throwIfCancelled } from './shared.js';

const REPO = 'helx-systems/OptiHelx';
const MAX_BYTES = 200 * 1024 * 1024;
const HEADERS = { 'User-Agent': 'OptiHelx', Accept: 'application/vnd.github+json' };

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
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: HEADERS, signal: AbortSignal.timeout(10000) })
    .catch((err) => fail('No se pudo contactar a GitHub. Revisa tu conexión.', err));
  if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
    fail('GitHub alcanzó el límite de consultas por hora para tu conexión. Inténtalo de nuevo más tarde.');
  }
  if (!res.ok) fail(`No se pudo buscar actualizaciones: GitHub respondió ${res.status}.`);
  const release = await res.json();
  const latest = parse(release.tag_name)?.join('.') ?? null;
  const name = `OptiHelx_${latest}_x64-setup.exe`;
  // Sin la huella que publica GitHub no hay con que comprobar la descarga.
  const asset = release.assets?.find((a) => a.name === name && /^sha256:[0-9a-f]{64}$/.test(a.digest));
  return {
    current,
    latest,
    installer: asset && isNewer(latest, current)
      ? { name, url: `https://github.com/${REPO}/releases/download/${release.tag_name}/${name}`, sha256: asset.digest.slice(7), size: asset.size }
      : null,
  };
}

async function download({ url, sha256, size }, { signal, onProgress }) {
  const res = await fetch(url, { headers: { 'User-Agent': HEADERS['User-Agent'] }, signal });
  if (!res.ok) throw new Error(`No se pudo descargar la actualización: GitHub respondió ${res.status}`);
  const chunks = [];
  let received = 0;
  let shown = null;
  for await (const chunk of res.body) {
    received += chunk.length;
    if (received > Math.min(size, MAX_BYTES)) throw new Error('La descarga es más grande de lo que anuncia GitHub. No se instaló nada.');
    chunks.push(chunk);
    const percentage = Math.floor((received / size) * 100);
    if (percentage !== shown) {
      shown = percentage;
      onProgress({ percentage, message: `Descargando ${percentage}%` });
    }
  }
  const file = Buffer.concat(chunks);
  if (createHash('sha256').update(file).digest('hex') !== sha256) {
    throw new Error('La descarga no coincide con la publicada en GitHub. No se instaló nada; inténtalo de nuevo.');
  }
  return file;
}

/** Descarga el instalador, lo comprueba y lo abre. A disco solo llega si la huella coincide. */
export async function installUpdate(installer, io) {
  const file = await download(installer, io).catch((err) => { throwIfCancelled(); throw err; });
  throwIfCancelled();

  const dir = join(PROJECT_ROOT, 'updates');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const path = join(dir, installer.name);
  writeFileSync(path, file);
  // Por el Explorador: lo que lanza este proceso muere con la app, y el instalador la cierra.
  // El Explorador devuelve 1 aunque funcione, asi que su codigo no dice nada.
  await spawnCapture('explorer.exe', [path], 15000);
  return { path };
}
