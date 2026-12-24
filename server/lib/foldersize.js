// Tamaños con robocopy en modo lista (/L: no copia ni crea nada). Lee el tamaño del propio
// directorio, sin abrir cada archivo: en una carpeta de 16.000 archivos, 0,2 s en vez de 2,3 s.
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnCapture } from './shared.js';

const LIST = ['/L', '/XJ', '/BYTES', '/NDL', '/NC', '/NJH', '/NP', '/R:0', '/W:0'];
const LIMIT_MS = 25 * 60000;
// 8 o mas: algo no se pudo leer (lo demas si se conto). 16: no se pudo leer nada.
const outcome = (code) => ({ ok: code >= 0 && code < 16, complete: code >= 0 && code < 8 });

/** Bytes que ocupa una carpeta, sin seguir enlaces. */
export async function measureDir(dir) {
  const { code, stdout } = await spawnCapture('robocopy', [dir, 'NULL', '/E', '/NFL', ...LIST], LIMIT_MS);
  // Tres filas de seis cifras: carpetas, archivos y bytes. Los titulos salen en el idioma de Windows.
  const rows = [...stdout.matchAll(/:\s+(\d+)(?:\s+\d+){5}\s*$/gm)];
  return { bytes: Number(rows[2]?.[1] ?? 0), ok: outcome(code).ok && rows.length === 3, complete: outcome(code).complete };
}

/** Rutas de los archivos de al menos `minBytes` bajo `dir`. `skip`: carpetas y archivos que no se miran. */
export async function listFiles(dir, minBytes, skip) {
  // Por la salida normal pierde los caracteres que no estan en la pagina de codigos.
  const tmp = await mkdtemp(join(tmpdir(), 'optihelx-lista-'));
  try {
    const log = join(tmp, 'lista.log');
    const { code } = await spawnCapture('robocopy', [
      dir, 'NULL', '/S', `/MIN:${Math.ceil(minBytes)}`, '/FP', '/NJS', `/UNILOG:${log}`, ...LIST, '/XD', ...skip.dirs, '/XF', ...skip.files,
    ], LIMIT_MS);
    const text = await readFile(log, 'utf16le').catch(() => null);
    const { ok, complete } = outcome(code);
    return { paths: [...(text ?? '').matchAll(/^\s*\d+\t(.+?)\r?$/gm)].map((m) => m[1]), ok: ok && text !== null, complete };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
