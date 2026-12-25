// Lo que no se debe ofrecer, matar ni borrar, y lo que se guarda para deshacer. Sin comandos reales.
import { root } from './support/sandbox.js';
import { calls, fakeWindows, scQc } from './support/fake-spawn.js';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { runRamActionNative, runRamScanNative } = await import('../lib/ram.js');
const { isMicrosoftHandler, runContextMenuActionNative } = await import('../lib/contextmenu.js');
const { runStartupActionNative, runStartupScanNative } = await import('../lib/startup.js');
const { runOemDebloatActionNative } = await import('../lib/oemdebloat.js');
const { isProtectedApp } = await import('../lib/apps.js');
const { getSafeTargets, removeDirContents } = await import('../lib/cleanup.js');
const { deleteDirectoryContents } = await import('../lib/shadercache.js');
const { undoChange } = await import('../lib/changes.js');
const { appendChange, collectFailures, loadItems, readChanges, systemPath } = await import('../lib/shared.js');

const run = (fn, env) => collectFailures(() => fn(env, () => {}));
const wrote = (pattern) => calls.filter((c) => pattern.test(c));

describe('memoria', () => {
  const row = (name, pid) => `"${name}","${pid}","Services","0","204,800 K","Running","pc","0:00:01","N/A"`;
  const windows = (...rows) => fakeWindows((cmd) => (cmd === 'tasklist' ? { stdout: rows.join('\r\n') } : cmd === 'net' ? { code: 2 } : {}));

  it('no ofrece piezas de Windows, y OneDrive pide elegirlo a mano', async () => {
    const parts = ['VSSVC.exe', 'audiodg.exe', 'NisSrv.exe', 'SgrmBroker.exe', 'Memory Compression', 'Registry', 'Secure System', 'smartscreen.exe'];
    windows(...parts.map((name, i) => row(name, 1000 + i)), row('OneDrive.Sync.Service.exe', 2000), row('nvcontainer.exe', 2001));
    await run((_e, out) => runRamScanNative('soft', 50, out));
    const { known, unknown, risky } = loadItems('ram');
    assert.deepEqual([known, unknown, risky].map((list) => list.map((p) => p.name)), [['nvcontainer.exe'], [], ['OneDrive.Sync.Service.exe']]);
  });

  it('un numero de proceso que ahora es de otro programa no se cierra', async () => {
    windows(row('nvcontainer.exe', 2001), row('nvtray.exe', 2002));
    await run((_e, out) => runRamScanNative('soft', 50, out));
    windows(row('postgres.exe', 2001), row('nvtray.exe', 2002));
    await run(runRamActionNative, { OPTIMIZE_PROCESSES: '2001,2002' });
    assert.deepEqual(wrote(/^taskkill/), ['taskkill /PID 2002 /F']);
  });

  it('la app que abrio el servidor no se ofrece', async () => {
    windows(row('OptiHelx.exe', process.ppid));
    await run((_e, out) => runRamScanNative('soft', 50, out));
    assert.deepEqual(loadItems('ram').unknown, []);
  });
});

describe('menu contextual', () => {
  it('reconoce lo que trae Windows', () => {
    const own = [['Open With', '{09799AFB-AD67-11d1-ABCD-00C04FC30936}'], ['Open With EncryptionMenu', '{A470F8CF-A1E8-4f65-8335-227475AA5C46}'], ['New', '{D969A300-E7FF-11d0-A93B-00A0C90F2719}'],
      ['EnhancedStorageShell', '{2854F705-3548-414C-A113-93E27C808C85}'], ['{90AA3A4E-1CBA-4233-B8BB-535773D48449}', 'Taskband Pin'], ['{596AB062-B4D2-4215-9F74-E9109B0A8153}', '']];
    for (const [name, clsid] of own) assert.equal(isMicrosoftHandler(name, clsid), true, name);
    assert.equal(isMicrosoftHandler('7-Zip', '{23170F69-40C1-278A-1000-000100020000}'), false);
  });

  it('un valor de otro tipo no se pisa: no habria con que deshacerlo', async () => {
    fakeWindows((_c, args) => (args[0] === 'query' ? { stdout: '\r\nHKEY_CLASSES_ROOT\\x\r\n    (Default)    REG_EXPAND_SZ    {1111}\r\n' } : {}));
    const { failures } = await run(runContextMenuActionNative, { HANDLERS: 'HKCR\\Drive\\shellex\\ContextMenuHandlers\\Vendor' });
    assert.equal(failures.length, 1);
    assert.deepEqual(wrote(/^reg add/), []);
  });

  it('el tipo se mira en el valor, no en el nombre de la extension', async () => {
    fakeWindows((_c, args) => (args[0] === 'query' ? { stdout: `\r\n${args[1]}\r\n    (Default)    REG_SZ    {1111}\r\n` } : {}));
    await run(runContextMenuActionNative, { HANDLERS: 'HKCR\\Drive\\shellex\\ContextMenuHandlers\\My  REG_SZ  {2222}' });
    assert.equal(wrote(/^reg add .* -\{1111\} \/f$/).length, 1);
  });
});

describe('inicio', () => {
  const header = Array.from({ length: 28 }, (_, i) => ({ 1: 'TaskName', 11: 'Scheduled Task State', 18: 'Schedule Type' })[i] ?? `c${i}`);
  const task = (name) => header.map((h) => ({ TaskName: name, 'Scheduled Task State': 'Enabled', 'Schedule Type': 'At logon time' })[h] ?? 'x');
  const csv = [header, task('\\Microsoft\\Windows\\TextServicesFramework\\MsCtfMonitor'), task('\\Vendor\\Updater')].map((r) => r.map((c) => `"${c}"`).join(',')).join('\r\n');

  it('las tareas propias de Windows ni se ofrecen ni se deshabilitan', async () => {
    fakeWindows((cmd, args) => (cmd === 'schtasks' && args[0] === '/query' ? { stdout: csv } : {}));
    await run((_e, out) => runStartupScanNative(out));
    assert.deepEqual(loadItems('startup').tasks.map((x) => x.name), ['\\Vendor\\Updater']);
    await run(runStartupActionNative, { OPTIMIZE_TASKS: '\\Microsoft\\Windows\\TextServicesFramework\\MsCtfMonitor|\\Vendor\\Updater' });
    assert.deepEqual(wrote(/^schtasks \/Change/), ['schtasks /Change /TN \\Vendor\\Updater /Disable']);
  });

  it('una entrada del registro que abre un .lnk vuelve al registro', async () => {
    fakeWindows();
    appendChange('startup', { action: 'x', target: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\App', previousValue: 'C:\\Apps\\App.lnk', valueType: 'REG_SZ', reversible: true });
    await undoChange('startup', readChanges('startup').at(-1).id);
    assert.equal(wrote(/^reg add .*App\.lnk/).length, 1);
  });
});

it('servicio de fabricante con inicio retrasado: deshacer lo devuelve retrasado', async () => {
  fakeWindows((_c, args) => (args[0] === 'qc' ? { stdout: scQc('RazerCentralService', 'Razer Central', '2   AUTO_START  (DELAYED)') } : {}));
  await run(runOemDebloatActionNative, { SERVICES: 'RazerCentralService' });
  assert.equal(readChanges('oemdebloat').at(-1).previousValue, 'delayed-auto');
});

it('un componente compartido se protege por su nombre cuando winget no sabe su id', () => {
  const id = 'ARP\\Machine\\X64\\{0D3E9E15-DE7A-300B-96F1-B4AF12B96488}';
  for (const name of ['Microsoft Visual C++ 2022 X64 Minimum Runtime - 14.38', 'Microsoft Windows Desktop Runtime - 8.0.1 (x64)', 'Microsoft .NET Host - 8.0.1 (x64)', 'NVIDIA Graphics Driver 560.94']) {
    assert.equal(isProtectedApp(id, name), true, name);
  }
  assert.equal(isProtectedApp(id, 'Networking Notes'), false);
});

it('deshacer no escribe fuera de donde escribe cada modulo', async () => {
  fakeWindows();
  const foreign = [
    ['privacy', { target: 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon\\Shell', previousValue: 'x.exe', valueType: 'REG_SZ' }],
    ['startup', { target: 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon\\Shell', previousValue: 'x.exe' }],
    ['startup', { target: join(root, 'data', 'a.lnk'), previousValue: join(root, 'windows', 'b.lnk') }],
    ['contextmenu', { target: 'HKCR\\exefile\\shell\\open\\command\\(Default)', previousValue: 'x.exe' }],
  ];
  for (const [module, change] of foreign) {
    appendChange(module, { action: 'x', reversible: true, ...change });
    await assert.rejects(undoChange(module, readChanges(module).at(-1).id), /no escribe en esa/, change.target);
  }
  assert.deepEqual(calls, []);
});

it('los comandos de Windows salen de System32', () => {
  const system = join(root, 'windows', 'System32');
  mkdirSync(system, { recursive: true });
  writeFileSync(join(system, 'reg.exe'), '');
  assert.equal(systemPath('reg'), join(system, 'reg.exe'));
  assert.equal(systemPath('winget'), 'winget');
});

describe('limpieza', () => {
  const programs = join(root, 'programs');
  const vendor = join(programs, 'Vendor', 'app');
  const link = (name, to) => { const path = join(root, 'local', name); symlinkSync(to, path, 'junction'); return path; };

  it('no sigue un enlace hasta los programas ni vacia el perfil entero', async () => {
    process.env.ProgramFiles = programs;
    mkdirSync(vendor, { recursive: true });
    writeFileSync(join(vendor, 'app.exe'), 'x');
    writeFileSync(join(root, 'user', 'mio.txt'), 'x');
    const toProgram = link('D3DSCache', vendor);
    assert.deepEqual(await removeDirContents(toProgram), { deleted: 0, errors: 1, freedBytes: 0 });
    assert.equal((await deleteDirectoryContents(toProgram, false, () => {})).ok, false);
    assert.equal((await removeDirContents(join(root, 'user'))).deleted, 0);
    assert.equal(existsSync(join(vendor, 'app.exe')) && existsSync(join(root, 'user', 'mio.txt')), true);
  });

  it('una cache movida a otra carpeta con un enlace se sigue limpiando', async () => {
    const moved = join(root, 'drive', 'caches', 'npm');
    mkdirSync(moved, { recursive: true });
    writeFileSync(join(moved, 'a.bin'), 'x');
    assert.equal((await removeDirContents(link('npm-cache', moved))).deleted, 1);
  });

  it('la cache de Firefox esta en Local, no en Roaming', async () => {
    const cache = join(root, 'local', 'Mozilla', 'Firefox', 'Profiles', 'a.default', 'cache2');
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, 'entry'), 'x');
    assert.equal((await getSafeTargets().browserCache.customClean(false)).deleted, 1);
  });

  it('limpia la cache de todos los perfiles del navegador, y nada mas de ellos', async () => {
    const put = (...path) => { const file = join(root, 'local', ...path); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, 'x'); return file; };
    const CHROME = ['Google', 'Chrome', 'User Data'];
    const caches = [
      put(...CHROME, 'Default', 'Cache', 'Cache_Data', 'f'), put(...CHROME, 'Profile 1', 'Cache', 'f'), put(...CHROME, 'Profile 12', 'Code Cache', 'js'),
      put(...CHROME, 'Guest Profile', 'Cache', 'f'), put('Vivaldi', 'User Data', 'Profile 2', 'Code Cache', 'f'),
      put('Opera Software', 'Opera Stable', 'Cache', 'f'), put('Opera Software', 'Opera Stable', 'Default', 'Cache', 'f'),
    ];
    const kept = [put(...CHROME, 'Profile 1', 'Network', 'Cookies'), put(...CHROME, 'Profile 1', 'Login Data'), put(...CHROME, 'System Profile', 'Cache', 'f'), put(...CHROME, 'Copia de Profile 1', 'Cache', 'f')];
    const clean = getSafeTargets().browserCache.customClean;
    assert.equal((await clean(true)).deleted, caches.length);
    assert.ok(caches.every(existsSync), 'simular no borra');
    assert.deepEqual([(await clean(false)).deleted, caches.filter(existsSync), kept.filter(existsSync).length], [caches.length, [], kept.length]);
  });
});
