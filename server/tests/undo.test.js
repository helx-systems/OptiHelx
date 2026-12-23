// Deshacer con diarios escritos por versiones anteriores y por esta. Sin comandos
// reales (support/fake-spawn).
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-undo-'));
process.env.OPTIHELX_DATA_DIR = dataDir;

const { MODULES, appendChange, readChanges } = await import('../lib/shared.js');
const { undoChange } = await import('../lib/changes.js');
const { runStartupActionNative } = await import('../lib/startup.js');
const { runSmartDiskActionNative } = await import('../lib/smartdisk.js');

const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const manifestPath = join(MODULES.startup.dir, 'reports', 'disabled-registry.json');
const manifest = () => JSON.parse(readFileSync(manifestPath, 'utf-8'));
after(() => rmSync(dataDir, { recursive: true, force: true }));

/** Deshace un cambio recien anotado y devuelve los comandos que pidio. */
async function undo(module, entry, respond) {
  fakeWindows(respond);
  await undoChange(module, appendChange(module, entry));
  return [...calls];
}

describe('deshacer emite el comando que de verdad revierte', () => {
  const HANDLER = 'HKCR\\*\\shellex\\ContextMenuHandlers\\Zip';

  it('menu contextual: escribe el valor predeterminado, no uno llamado "(Default)"', async () => {
    const entry = { target: `${HANDLER}\\(Default)`, valueType: 'REG_SZ', newValue: '-{abc}', previousValue: '{abc}' };
    assert.deepEqual(await undo('contextmenu', entry), [`reg add ${HANDLER} /ve /t REG_SZ /d {abc} /f`]);
  });

  it('menu contextual sin valor previo: borra el predeterminado', async () => {
    const entry = { target: `${HANDLER}\\(Default)`, valueType: 'REG_SZ', newValue: '-disabled', previousValue: null };
    assert.deepEqual(await undo('contextmenu', entry), [`reg delete ${HANDLER} /ve /f`]);
  });

  it('servicio detenido: lo arranca', async () => {
    const entry = { target: 'VendorSvc', previousValue: 'Running', newValue: 'Stopped' };
    assert.deepEqual(await undo('services', entry), ['sc.exe start VendorSvc']);
    assert.deepEqual(await undo('services', entry, () => ({ code: 1056, stderr: '1056' })), ['sc.exe start VendorSvc']);
  });

  it('servicio que sigue deshabilitado: dice que hacer primero y no lo da por deshecho', async () => {
    const entry = { target: 'VendorSvc', previousValue: 'Running', newValue: 'Stopped' };
    await assert.rejects(undo('services', entry, () => ({ code: 1058, stderr: '1058' })), /primero.*tipo de inicio/i);
    assert.equal(readChanges('services').at(-1).undoneAt, undefined);
  });

  it('tipo de inicio de un servicio: sin cambios respecto de antes', async () => {
    const entry = { target: 'VendorSvc', previousValue: 'demand', newValue: 'disabled' };
    assert.deepEqual(await undo('services', entry), ['sc.exe config VendorSvc start= demand']);
  });

  it('programa de inicio reactivado: lo vuelve a quitar y conserva su comando', async () => {
    const entry = { target: `${RUN}\\AcmeTray`, previousValue: null, newValue: '"C:\\acme.exe" /min' };
    const asked = await undo('startup', entry, (_c, args) => (args[0] === 'query' ? { stdout: `${RUN}\r\n    AcmeTray    REG_EXPAND_SZ    "C:\\acme.exe" /min` } : {}));
    assert.deepEqual(asked, [`reg query ${RUN} /v AcmeTray`, `reg delete ${RUN} /v AcmeTray /f`]);
    assert.deepEqual(manifest(), [{ name: 'AcmeTray', command: '"C:\\acme.exe" /min', valueType: 'REG_EXPAND_SZ', keyPath: RUN, source: RUN }]);
  });

  it('programa de inicio deshabilitado: lo restaura y deja de figurar como deshabilitado', async () => {
    const entry = { target: `${RUN}\\AcmeTray`, previousValue: '%X%\\acme.exe', valueType: 'REG_EXPAND_SZ' };
    assert.deepEqual(await undo('startup', entry), [`reg add ${RUN} /v AcmeTray /t REG_EXPAND_SZ /d %X%\\acme.exe /f`]);
    assert.deepEqual(manifest(), []);
  });

  it('TRIM: vuelve al valor que Windows tenia', async () => {
    fakeWindows((_c, args) => (args[1] === 'query' ? { stdout: 'NTFS DisableDeleteNotify = 1' } : {}));
    await runSmartDiskActionNative({ ACTIONS: 'enable_trim' }, () => {});
    const { id } = readChanges('smartdisk').at(-1);
    calls.length = 0;
    await undoChange('smartdisk', id);
    assert.deepEqual(calls, ['fsutil behavior set DisableDeleteNotify 1']);
  });
});

describe('lo que se anota sirve para deshacer', () => {
  it('TRIM ya activo: no cambia nada ni inventa un valor anterior', async () => {
    fakeWindows(() => ({ stdout: 'NTFS DisableDeleteNotify = 0' }));
    const before = readChanges('smartdisk').length;
    await runSmartDiskActionNative({ ACTIONS: 'enable_trim' }, () => {});
    assert.deepEqual(calls, ['fsutil behavior query DisableDeleteNotify']);
    assert.equal(readChanges('smartdisk').length, before);
  });

  it('TRIM sin poder leer el estado: se anota como irreversible', async () => {
    fakeWindows((_c, args) => (args[1] === 'query' ? { code: 1 } : {}));
    await runSmartDiskActionNative({ ACTIONS: 'enable_trim' }, () => {});
    assert.equal(readChanges('smartdisk').at(-1).reversible, false);
  });

  it('reactivar un programa guarda su tipo', async () => {
    writeFileSync(manifestPath, JSON.stringify([{ name: 'A', command: '%X%', valueType: 'REG_EXPAND_SZ', keyPath: RUN, source: 'HKCU' }]));
    fakeWindows();
    await runStartupActionNative({ ENABLE_PROGRAMS: `${RUN}\\A` }, () => {});
    assert.equal(readChanges('startup').at(-1).valueType, 'REG_EXPAND_SZ');
  });
});
