// El valor anterior se guarda antes de cambiar nada, y un corte a la mitad se puede deshacer. Sin comandos reales.
import { root } from './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import fs, { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { MODULES, collectFailures, jobContext, makeGuard, readChanges } = await import('../lib/shared.js');
const { undoChange } = await import('../lib/changes.js');

const KEY = 'HKCU\\Software\\Microsoft\\GameBar';
const META = { target: `${KEY}\\A`, previousValue: 1, valueType: 'REG_DWORD' };
const guard = makeGuard('gaming', { dryRun: false, writeLog: () => {} });
const last = (module = 'gaming') => readChanges(module).at(-1);
const count = () => readChanges('gaming').length;
/** Deja una fila como la deja un corte: guardada y sin saber si se aplico. */
const cutShort = (module, meta) => makeGuard(module, { dryRun: false, writeLog: () => {} })('x', async () => { throw new Error('corte'); }, meta).catch(() => {});

describe('guardar antes de aplicar', () => {
  it('el valor anterior ya esta en disco cuando empieza el cambio', async () => {
    let seen;
    await guard('x', async () => { seen = last(); return { code: 0 }; }, META);
    assert.deepEqual([seen.previousValue, seen.unconfirmed, seen.reversible], [1, true, true]);
    assert.equal(last().unconfirmed, undefined, 'aplicado: ya no hay duda');
    assert.equal(last().id, seen.id, 'una sola fila');
  });

  it('si Windows lo rechaza no queda anotado', async () => {
    const before = count();
    const { failures } = await collectFailures(() => guard('x', async () => ({ code: 5 }), META));
    assert.equal(failures.length, 1);
    assert.equal(count(), before);
  });

  it('cancelado o sin respuesta a tiempo pudo aplicarse: queda para deshacer', async () => {
    for (const how of ['aborted', 'timedOut']) {
      await collectFailures(() => guard('x', async () => ({ code: -1, [how]: true }), META));
      assert.equal(last().unconfirmed, true, how);
    }
  });

  it('si no se puede guardar, no se aplica', async () => {
    const real = fs.renameSync;
    fs.renameSync = () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); };
    syncBuiltinESMExports();
    let applied = false;
    try {
      const { result, failures } = await collectFailures(() => guard('Cambiar A', async () => { applied = true; return { code: 0 }; }, META));
      assert.equal(result.ok, false);
      assert.match(failures[0], /Cambiar A.*no se aplicó/);
    } finally { fs.renameSync = real; syncBuiltinESMExports(); }
    assert.equal(applied, false);
  });

  it('solo cuenta como cambio lo aplicado', async () => {
    const stats = { changes: 0 };
    await jobContext.run({ stats, failures: [] }, async () => {
      await guard('x', async () => ({ code: 5 }), META);
      await guard('x', async () => ({ code: 0 }), META);
    });
    assert.equal(stats.changes, 1);
  });
});

describe('deshacer lo que quedo a la mitad', () => {
  const undoLast = async (module, respond) => { fakeWindows(respond); await undoChange(module, last(module).id); return last(module); };

  it('si llego a aplicarse, vuelve al valor de antes', async () => {
    await cutShort('gaming', META);
    const row = await undoLast('gaming');
    assert.ok(row.undoneAt);
    assert.match(calls[0], /^reg add .*GameBar \/v A .*\/d 1 \/f$/);
  });

  it('un valor que no existia y sigue sin existir ya esta como antes', async () => {
    // La clave se lee y el valor no esta entre los suyos.
    const missing = (_c, args) => (args[0] === 'query' && !args.includes('/v') ? { stdout: `\r\n${args[1]}\r\n    Otro    REG_SZ    x\r\n` } : { code: 1, stderr: 'no existe' });
    await cutShort('gaming', { ...META, previousValue: null });
    assert.ok((await undoLast('gaming', missing)).undoneAt);
    const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\App';
    await cutShort('startup', { target: RUN, previousValue: null, newValue: 'a.exe' });
    assert.ok((await undoLast('startup', missing)).undoneAt);
    // Tampoco existe la clave: no aparece en la que la contiene.
    await cutShort('gaming', { ...META, previousValue: null });
    const noKey = (_c, args) => (args[1] === 'HKCU\\Software\\Microsoft' ? { stdout: '\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Otra\r\n' } : { code: 1 });
    assert.ok((await undoLast('gaming', noKey)).undoneAt);
    // No poder leer nada no prueba que no exista.
    for (const [module, target] of [['gaming', META.target], ['startup', RUN]]) {
      await cutShort(module, { target, previousValue: null, newValue: 'a.exe' });
      await assert.rejects(undoLast(module, () => ({ code: 1, stderr: 'Acceso denegado' })), /No se pudo deshacer/, module);
      assert.equal(last(module).unconfirmed, true);
    }
    // Aplicado de verdad y que ahora no se deja borrar: eso si es un fallo.
    await guard('x', async () => ({ code: 0 }), { ...META, previousValue: null });
    const stays = (_c, args) => (args[0] === 'query' ? { stdout: `\r\n${args[1]}\r\n    A    REG_DWORD    0x1\r\n` } : { code: 5, stderr: 'Acceso denegado' });
    await assert.rejects(undoLast('gaming', stays), /No se pudo deshacer/);
    // Pero si otro ya lo borro, quedo como antes.
    assert.ok((await undoLast('gaming', missing)).undoneAt);
  });

  it('un menu sin valor predeterminado, igual', async () => {
    await cutShort('contextmenu', { target: 'HKCR\\Drive\\shellex\\ContextMenuHandlers\\V\\(Default)', previousValue: null, newValue: '-disabled' });
    const row = await undoLast('contextmenu', (_c, args) => (args[0] === 'query' ? { stdout: '\r\nHKCR\\x\r\n    (Default)    REG_SZ    (value not set)\r\n' } : { code: 1 }));
    assert.ok(row.undoneAt);
  });

  it('un acceso directo que no llego a moverse sigue en su sitio', async () => {
    const from = join(root, 'roaming/Microsoft/Windows/Start Menu/Programs/Startup/App.lnk');
    mkdirSync(dirname(from), { recursive: true });
    writeFileSync(from, 'x');
    await cutShort('startup', { target: join(dirname(from), 'Startup_Disabled', 'App.lnk'), previousValue: from });
    assert.ok((await undoLast('startup')).undoneAt);
    assert.equal(existsSync(from), true);
  });

  it('el diario guardado sigue siendo un JSON legible', () => {
    assert.ok(Array.isArray(JSON.parse(readFileSync(join(MODULES.gaming.dir, 'reports', 'changes.json'), 'utf-8'))));
  });
});
