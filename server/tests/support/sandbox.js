// Perfil, temporales y unidad falsos: importar ANTES de lib/, que lee estas variables al cargar.
// Node borra directamente, asi que no alcanza con simular spawn.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

export const root = mkdtempSync(join(tmpdir(), 'optihelx-sandbox-'));
const dirs = {
  TEMP: 'temp', TMP: 'temp', LOCALAPPDATA: 'local', APPDATA: 'roaming', USERPROFILE: 'user',
  SystemDrive: 'drive', ProgramData: 'programdata', WINDIR: 'windows', OPTIHELX_DATA_DIR: 'data',
};
for (const [name, dir] of Object.entries(dirs)) {
  mkdirSync(join(root, dir), { recursive: true });
  process.env[name] = join(root, dir);
}

after(() => rmSync(root, { recursive: true, force: true }));
