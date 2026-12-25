// Crear y listar puntos de restauracion. Sin comandos reales (support/fake-spawn).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-restore-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
process.env.CLI_MODE = 'true';
const { app } = await import('../server.js');
const { MODULES } = await import('../lib/shared.js');

let base;
let server;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); rmSync(dataDir, { recursive: true, force: true }); });

const post = async (path, body) => {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const { job } = await res.json();
  for (;;) {
    const now = (await (await fetch(`${base}/jobs/${job.id}`)).json()).job;
    if (now.finishedAt) return now;
    await new Promise((r) => setTimeout(r, 20));
  }
};
const create = () => post('/restore/create', { description: 'Antes de limpiar' });
/** Windows con la proteccion encendida o no, con administrador o no, y como sale la creacion. */
const windows = ({ on = true, admin = true, code = 0, stderr = '' } = {}) => fakeWindows((cmd, args) => {
  if (args.includes('RPSessionInterval')) return { stdout: `    RPSessionInterval    REG_DWORD    0x${on ? 1 : 0}\r\n` };
  if (cmd === 'net') return { code: admin ? 0 : 2 };
  return cmd === 'powershell.exe' ? { code, stderr } : {};
});
const asked = () => calls.filter((c) => c.includes('Checkpoint-Computer'));

describe('puntos de restauracion', () => {
  it('Windows lo crea: termina bien', async () => {
    windows();
    const job = await create();
    assert.equal(job.status, 'done', job.error);
    assert.equal(asked().length, 1);
    assert.doesNotMatch(asked()[0], /RunAs/, 'con administrador no pide permiso');
  });

  it('sin administrador pide permiso solo para esto, y sin permiso lo dice', async () => {
    windows({ admin: false });
    assert.equal((await create()).status, 'done');
    assert.match(asked()[0], /-Verb RunAs .*Checkpoint-Computer -Description ''Antes de limpiar''/);
    windows({ admin: false, code: 12 });
    assert.match((await create()).error, /permiso de administrador/);
  });

  it('con uno reciente o la proteccion apagada no es un exito', async () => {
    windows({ code: 10 });
    assert.match((await create()).error, /24 horas/);
    windows({ on: false });
    assert.match((await create()).error, /protección del sistema está apagada/);
    assert.deepEqual(asked(), []);
  });

  it('no poder leer la lista es un error; no tener ninguno, no', async () => {
    fakeWindows(() => ({ code: 1, stderr: 'Acceso denegado' }));
    const denied = await fetch(`${base}/restore/points`);
    assert.equal(denied.status, 502);
    assert.match((await denied.json()).error, /administrador/);
    fakeWindows(() => ({ stderr: 'Acceso denegado' }));
    assert.equal((await fetch(`${base}/restore/points`)).status, 502);
    fakeWindows();
    assert.deepEqual((await (await fetch(`${base}/restore/points`)).json()).points, []);
  });
});

describe('punto de restauracion antes de aplicar', () => {
  const HANDLER = 'HKCR\\Drive\\shellex\\ContextMenuHandlers\\Vendor';
  const wrote = () => calls.findIndex((c) => c.startsWith('reg add'));
  const apply = (extra) => {
    // Aplicar vuelve a escanear, y el Windows falso no tiene menus.
    const dir = join(MODULES.contextmenu.dir, 'reports');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'contextmenu-items.json'), JSON.stringify([{ regPath: HANDLER }]));
    return post('/action/contextmenu', { handlers: [HANDLER], ...extra });
  };

  it('se crea antes del primer cambio, y solo si se pide', async () => {
    windows();
    await apply({ restorePoint: true });
    assert.ok(wrote() > calls.indexOf(asked()[0]) && asked().length === 1, calls.join('\n'));
    windows();
    await apply({});
    assert.ok(wrote() >= 0);
    assert.deepEqual(asked(), []);
  });

  it('si no se puede crear no se cambia nada, y uno reciente alcanza', async () => {
    windows({ code: 1, stderr: 'sin espacio' });
    const job = await apply({ restorePoint: true });
    assert.equal(job.status, 'error');
    assert.match(job.error, /No se cambió nada.*sin espacio/);
    assert.equal(wrote(), -1);
    windows({ code: 10 });
    await apply({ restorePoint: true });
    assert.ok(wrote() >= 0);
  });

  it('la revision dice si se puede y no crea ninguno', async () => {
    windows();
    assert.equal((await apply({ dryRun: true, restorePoint: true })).result.canRestore, true);
    assert.deepEqual(asked(), []);
    windows({ on: false });
    assert.equal((await apply({ dryRun: true })).result.canRestore, false);
  });
});
