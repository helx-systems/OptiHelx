// robocopy de verdad, en modo lista: es solo lectura y su formato es lo que hay que comprobar.
import { root } from './support/sandbox.js';
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { it, before } from 'node:test';
import assert from 'node:assert/strict';

const { listFiles, measureDir } = await import('../lib/foldersize.js');
const dir = join(root, 'medir con espacio');
const deep = join(dir, 'Año ñandú', '漢字 😀');

before(() => {
  mkdirSync(deep, { recursive: true });
  mkdirSync(join(dir, 'node_modules'));
  mkdirSync(join(root, 'fuera'));
  writeFileSync(join(deep, 'vídeo final.bin'), Buffer.alloc(7000));
  writeFileSync(join(dir, 'chico.txt'), Buffer.alloc(100));
  writeFileSync(join(dir, 'node_modules', 'x.bin'), Buffer.alloc(9000));
  writeFileSync(join(root, 'fuera', 'ajeno.bin'), Buffer.alloc(50000));
  symlinkSync(join(root, 'fuera'), join(dir, 'enlace'), 'junction');
});

it('suma la carpeta entera sin seguir enlaces', async () => {
  assert.deepEqual(await measureDir(dir), { bytes: 16100, ok: true, complete: true });
});

it('una carpeta que no existe no pasa por vacia', async () => {
  assert.equal((await measureDir(join(root, 'nada'))).ok, false);
  assert.equal((await listFiles(join(root, 'nada'), 1, { dirs: ['x'], files: ['y'] })).ok, false);
});

it('lista por tamaño, con cualquier nombre, y salta lo excluido sin dejar rastro', async () => {
  const temp = join(root, 'temp de Ana Peña');
  mkdirSync(temp);
  process.env.TEMP = temp;
  const { paths, ok } = await listFiles(dir, 5000, { dirs: ['node_modules'], files: ['z'] });
  assert.equal(ok, true);
  assert.deepEqual(paths, [join(deep, 'vídeo final.bin')]);
  assert.deepEqual(readdirSync(temp), []);
});
