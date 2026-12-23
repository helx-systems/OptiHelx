// La salida de Windows llega en la pagina OEM o en UTF-16; lo que se guarda para deshacer
// tiene que ser exacto. Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { spawnCapture, collectFailures, readChanges, appendChange } = await import('../lib/shared.js');
const { runStartupActionNative } = await import('../lib/startup.js');
const { runContextMenuActionNative } = await import('../lib/contextmenu.js');
const { findUndoable, undoChange } = await import('../lib/changes.js');
const { parseSfcVerify, parseDismHealth } = await import('../lib/integrity.js');

const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
/** Bytes como los escribe un Windows en español (pagina 850). */
const oem = (text) => Buffer.from([...text].map((c) => ({ 'é': 0x82, 'á': 0xA0, 'ñ': 0xA4, 'ó': 0xA2, 'í': 0xA1, 'É': 0x90 }[c] ?? c.charCodeAt(0))));
const codePage = (args) => (args.includes('OEMCP') ? { stdout: Buffer.from('    OEMCP    REG_SZ    850\r\n') } : null);
const run = (text) => (cmd, args) => codePage(args)
  ?? (cmd === 'reg' && args[0] === 'query' && args[1] === RUN ? { stdout: text(`${RUN}\r\n    Agente José    REG_SZ    C:\\Users\\José\\app.exe\r\n`) } : {});

describe('decodificacion', () => {
  const capture = async (stdout) => {
    fakeWindows((_c, args) => codePage(args) ?? { stdout });
    return (await spawnCapture('x', [])).stdout;
  };

  it('pagina OEM del equipo', async () => assert.equal(await capture(oem('José Peña BÉPO')), 'José Peña BÉPO'));
  it('UTF-8 valido se respeta', async () => assert.equal(await capture(Buffer.from('José — …')), 'José — …'));
  it('UTF-16LE, como sfc', async () => {
    const out = await capture(Buffer.from('La Protección de recursos no encontró ninguna infracción de integridad.', 'utf16le'));
    assert.equal(parseSfcVerify(out), 'INTEGRO');
  });
  it('DISM en español', async () => {
    assert.equal(parseDismHealth(await capture(oem('No se detectaron daños en el almacén de componentes.'))), 'SALUDABLE');
  });
});

describe('deshacer conserva los acentos', () => {
  it('programa de inicio: se anota y se restaura la ruta exacta', async () => {
    fakeWindows(run(oem));
    await runStartupActionNative({ OPTIMIZE_PROGRAMS: `${RUN}\\Agente José` }, () => {});
    const change = readChanges('startup').at(-1);
    assert.equal(change.previousValue, 'C:\\Users\\José\\app.exe');
    calls.length = 0;
    await undoChange('startup', change.id);
    assert.deepEqual(calls, [`reg add ${RUN} /v Agente José /t REG_SZ /d C:\\Users\\José\\app.exe /f`]);
  });
});

describe('sin lectura exacta no se cambia nada', () => {
  for (const [what, mark] of [['un caracter que no se pudo decodificar', '\uFFFD'], ['un caracter que Windows sustituyo', '?']]) {
    it(`inicio con ${what}`, async () => {
      fakeWindows(run((t) => t.replaceAll('é\\app', `${mark}\\app`)));
      const before = readChanges('startup').length;
      const { failures } = await collectFailures(() => runStartupActionNative({ OPTIMIZE_PROGRAMS: `${RUN}\\Agente José` }, () => {}));
      assert.match(failures.join(), /exactitud/);
      assert.deepEqual(calls.filter((c) => c.startsWith('reg delete')), []);
      assert.equal(readChanges('startup').length, before);
    });

    it(`menu contextual con ${what}`, async () => {
      fakeWindows((_c, args) => (args[0] === 'query' ? { stdout: `    (Predeterminado)    REG_SZ    Extensi${mark}n\r\n` } : {}));
      const { failures } = await collectFailures(() => runContextMenuActionNative({ HANDLERS: 'HKCR\\*\\shellex\\ContextMenuHandlers\\Zip' }, () => {}));
      assert.match(failures.join(), /exactitud/);
      assert.deepEqual(calls.filter((c) => c.startsWith('reg add')), []);
    });
  }

  it('una fila vieja con la ruta rota no se deshace', () => {
    const id = appendChange('startup', { action: 'x', target: `${RUN}\\A`, previousValue: 'C:\\Jos\uFFFD\\a.exe' });
    assert.throws(() => findUndoable('startup', id), /exactitud/);
  });
});
