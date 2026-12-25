// reg.exe escribe '?' donde su pagina de codigos no llega: se relee exacto antes de cambiar. Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';

const { collectFailures, exactRegistryValue, loadItems, readChanges } = await import('../lib/shared.js');
const { runStartupScanNative, runStartupActionNative } = await import('../lib/startup.js');
const { runContextMenuActionNative } = await import('../lib/contextmenu.js');
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const json = (value) => ({ stdout: JSON.stringify({ value }) });
const windows = (shown, exact) => fakeWindows((cmd, args, opts) => {
  if (cmd === 'powershell' && opts.env?.OPTIHELX_REG_KEY) return exact(opts.env);
  if (cmd === 'reg' && args[0] === 'query' && args[1] === RUN) return { stdout: `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    App    REG_EXPAND_SZ    ${shown}\r\n` };
  return cmd === 'reg' && args[0] === 'query' ? { code: 1 } : {};
});
const disable = async () => {
  await runStartupScanNative(() => {});
  const { id } = loadItems('startup').programs.find((p) => p.name === 'App');
  calls.length = 0;
  return collectFailures(() => runStartupActionNative({ OPTIMIZE_PROGRAMS: id, PROGRAMS: id }, () => {}));
};

it('un comando con "?" se guarda tal como esta en el registro', async () => {
  const real = 'C:\\x\\日本.exe --url=a?b %TEMP%';
  windows('C:\\x\\??.exe --url=a?b %TEMP%', (env) => { assert.deepEqual([env.OPTIHELX_REG_KEY, env.OPTIHELX_REG_VALUE], ['Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'App']); return json(real); });
  const { failures } = await disable();
  assert.deepEqual(failures, []);
  assert.equal(readChanges('startup').at(-1).previousValue, real);
});

it('si no se puede leer exacto, no se toca', async () => {
  const before = readChanges('startup').length;
  for (const answer of [{ code: 1 }, json(null), { stdout: 'x' }]) {
    windows('C:\\??.exe', () => answer);
    const { failures } = await disable();
    assert.equal(failures.length, 1);
    assert.deepEqual(calls.filter((c) => c.startsWith('reg delete')), []);
  }
  assert.equal(readChanges('startup').length, before);
});

it('los espacios del final tambien son parte del valor', async () => {
  windows('C:\\app.exe --a  ', () => assert.fail('no hacia falta'));
  assert.deepEqual((await disable()).failures, []);
  assert.equal(readChanges('startup').at(-1).previousValue, 'C:\\app.exe --a  ');
  fakeWindows((cmd, args) => (cmd === 'reg' && args[0] === 'query' ? { stdout: '\r\nHKEY_CLASSES_ROOT\\x\r\n    (Default)    REG_SZ    Vendor \r\n' } : {}));
  await runContextMenuActionNative({ HANDLERS: 'HKCR\\Drive\\shellex\\ContextMenuHandlers\\Vendor' }, () => {});
  assert.equal(readChanges('contextmenu').at(-1).previousValue, 'Vendor ');
});

it('sin "?" no se lanza nada de mas', async () => {
  windows('C:\\app.exe', () => assert.fail('no hacia falta'));
  assert.deepEqual((await disable()).failures, []);
});

it('menu contextual: el valor predeterminado tambien', async () => {
  const KEY = 'HKCR\\Drive\\shellex\\ContextMenuHandlers\\Vendor';
  fakeWindows((cmd, args, opts) => {
    if (opts.env?.OPTIHELX_REG_KEY) return json(opts.env.OPTIHELX_REG_VALUE === '' ? 'Menú 日本?' : null);
    return cmd === 'reg' && args[0] === 'query' ? { stdout: '\r\nHKEY_CLASSES_ROOT\\x\r\n    (Default)    REG_SZ    Menú ???\r\n' } : {};
  });
  const { failures } = await collectFailures(() => runContextMenuActionNative({ HANDLERS: KEY }, () => {}));
  assert.deepEqual(failures, []);
  assert.equal(readChanges('contextmenu').at(-1).previousValue, 'Menú 日本?');
  assert.equal(await exactRegistryValue('HKXX\\a', 'b'), null, 'solo las raices conocidas');
});
