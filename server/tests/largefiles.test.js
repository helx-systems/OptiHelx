import { root } from './support/sandbox.js';
import { fakeWindows } from './support/fake-spawn.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'os';
import { join } from 'path';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import {
  classifyFile,
  formatBytes,
  findLargeFiles,
  scanDirForLargeFiles,
} from '../lib/largefiles.js';
import { startJob } from '../lib/jobs.js';
import { isPlace, isSystemDir, rootsOf } from '../lib/places.js';

describe('Buscador de archivos gigantes (largefiles.js)', () => {
  it('classifyFile clasifica extensiones correctamente', () => {
    assert.equal(classifyFile('windows_11.iso'), 'Imagen de Disco');
    assert.equal(classifyFile('ubuntu_vm.vmdk'), 'Disco Virtual');
    assert.equal(classifyFile('gameplay.mp4'), 'Video');
    assert.equal(classifyFile('backup_2026.zip'), 'Archivo Comprimido');
    assert.equal(classifyFile('installer.msi'), 'Instalador / Paquete');
    assert.equal(classifyFile('unknown.xyz'), 'Otro archivo grande');
  });

  it('formatBytes formatea tamaños en KB, MB y GB', () => {
    assert.equal(formatBytes(500 * 1024), '500.0 KB');
    assert.equal(formatBytes(50 * 1024 * 1024), '50.0 MB');
    assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.50 GB');
  });

  it('scanDirForLargeFiles detecta archivos que superan el umbral', async () => {
    const testDir = join(tmpdir(), `test_largefiles_${Date.now()}`);
    mkdirSync(testDir, { recursive: true });

    // Archivo de 2 MB
    const bigFile = join(testDir, 'big_archive.zip');
    writeFileSync(bigFile, Buffer.alloc(2 * 1024 * 1024));

    // Archivo pequeño de 100 KB
    const smallFile = join(testDir, 'small.txt');
    writeFileSync(smallFile, Buffer.alloc(100 * 1024));

    const found = await scanDirForLargeFiles(testDir, 1 * 1024 * 1024); // Umbral 1 MB
    assert.equal(found.length, 1);
    assert.equal(found[0].name, 'big_archive.zip');
    assert.equal(found[0].category, 'Archivo Comprimido');

    rmSync(testDir, { recursive: true, force: true });
  });

  it('muestra los 200 mayores, no los 200 primeros, y cuenta todos', async () => {
    const videos = join(root, 'user', 'Videos');
    mkdirSync(videos);
    for (let i = 0; i < 205; i++) writeFileSync(join(videos, `${String(i).padStart(3, '0')}.mp4`), Buffer.alloc(2048 + i));
    const { files, fileCount } = await findLargeFiles(0.0019);
    assert.equal(fileCount, 205);
    assert.deepEqual([files.length, files[0].name, files.at(-1).name], [200, '204.mp4', '005.mp4']);
  });
});

describe('una unidad entera', () => {
  const search = (code, text) => {
    fakeWindows((_cmd, args) => {
      const log = args.find((a) => a.startsWith('/UNILOG:')).slice(8);
      if (text !== undefined) writeFileSync(log, text, 'utf16le');
      return { code };
    });
    return startJob({ key: 'x', run: () => findLargeFiles(0.001, undefined, ['Q:']) }).done;
  };
  const big = join(root, 'año.mp4');
  writeFileSync(big, Buffer.alloc(4096));
  const listed = `\t\t 4096\t${big}\r\n`;

  it('muestra lo hallado y dice si hubo carpetas que no se dejaron leer', async () => {
    const whole = await search(1, listed);
    assert.deepEqual([whole.result.files.map((f) => f.path), whole.result.incomplete], [[big], []]);
    assert.deepEqual((await search(9, listed)).result.incomplete, ['Q:']);
  });

  it('si no se pudo leer, o se perdio la lista, no dice que no hay nada', async () => {
    assert.match((await search(16, '')).error, /Leer Q:/);
    assert.match((await search(0)).error, /Leer Q:/);
  });
});

describe('donde buscar', () => {
  it('acepta la carpeta del usuario y letras de unidad, nunca una ruta', () => {
    assert.deepEqual(['home', 'C:', 'e:', 'C:\\Users', '\\\\srv\\x', '..', ''].map(isPlace), [true, true, true, false, false, false, false]);
  });

  it('no recorre dos veces lo que ya esta dentro de una unidad elegida', () => {
    const home = ['C:\\Users\\yo\\Videos', 'D:\\Descargas'];
    assert.deepEqual(rootsOf(['home', 'c:'], home), ['D:\\Descargas', 'C:\\']);
    assert.deepEqual(rootsOf(['home'], home), home);
    assert.deepEqual(rootsOf(['A:', 'E:'], home), ['A:\\', 'E:\\']);
  });

  it('deja fuera Windows y los programas solo en la raiz de la unidad', () => {
    assert.equal(isSystemDir('C:\\', 'Program Files'), true);
    assert.equal(isSystemDir('A:\\proyectos', 'windows'), false);
  });
});
