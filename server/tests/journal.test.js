// Un diario de cambios danado no se da por vacio ni se pisa: es lo unico que permite deshacer.
import fs, { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'fs';
import { syncBuiltinESMExports } from 'module';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-journal-'));
process.env.OPTIHELX_DATA_DIR = dataDir;

const { MODULES, appendChange, collectFailures, makeGuard, readChanges } = await import('../lib/shared.js');
const { undoChange, listAllChanges } = await import('../lib/changes.js');

after(() => rmSync(dataDir, { recursive: true, force: true }));

describe('diario danado', () => {
  const dir = join(MODULES.privacy.dir, 'reports');
  const path = join(dir, 'changes.json');

  it('se avisa, no se da por vacio y el siguiente cambio lo aparta entero', async () => {
    appendChange('services', { action: 'otro', target: 's' });
    appendChange('privacy', { action: 'historico', target: 'a', previousValue: '1' });
    const damaged = readFileSync(path, 'utf-8').slice(0, -4);
    writeFileSync(path, damaged);

    const { changes, unreadable } = listAllChanges();
    assert.deepEqual(unreadable, ['privacy']);
    assert.ok(changes.some((c) => c.module === 'services'), 'los demas diarios se siguen viendo');
    await assert.rejects(undoChange('privacy', 0), /diario.*dañado/i);
    assert.equal(readFileSync(path, 'utf-8'), damaged, 'leer no toca el archivo');

    appendChange('privacy', { action: 'nuevo', target: 'b', previousValue: '1' });
    assert.deepEqual(readChanges('privacy').map((c) => c.action), ['nuevo']);
    const aside = readdirSync(dir).filter((f) => f.startsWith('changes.danado-'));
    assert.equal(aside.length, 1);
    assert.equal(readFileSync(join(dir, aside[0]), 'utf-8'), damaged);
    assert.deepEqual(listAllChanges().unreadable, ['privacy'], 'sigue avisando mientras el apartado exista');
  });
});

describe('diario que otro programa tiene abierto', () => {
  /** Hace fallar `name` las primeras `times` veces, como con un antivirus leyendo el archivo. */
  const locked = async (name, times, run) => {
    const real = fs[name];
    fs[name] = (...args) => {
      if (String(args[0]).includes('changes.json') && times-- > 0) throw Object.assign(new Error(`EBUSY ${name}`), { code: 'EBUSY' });
      return real(...args);
    };
    syncBuiltinESMExports();
    try { return await run(); } finally { fs[name] = real; syncBuiltinESMExports(); }
  };
  const actions = () => readChanges('power').map((c) => c.action);

  it('un bloqueo breve no pierde la anotacion ni aparta un diario sano', async () => {
    appendChange('power', { action: 'uno', previousValue: 'a' });
    await locked('renameSync', 2, () => appendChange('power', { action: 'dos', previousValue: 'a' }));
    await locked('readFileSync', 2, () => appendChange('power', { action: 'tres', previousValue: 'a' }));
    assert.deepEqual(actions(), ['uno', 'dos', 'tres']);
  });

  it('un cambio aplicado que no se pudo anotar se informa y no corta lo que sigue', async () => {
    const guard = makeGuard('power', { dryRun: false, writeLog: () => {} });
    const { result, failures } = await collectFailures(() => locked('renameSync', 99, () => guard('plan', async () => ({ code: 0 }))));
    assert.equal(result.ok, true);
    assert.match(failures[0], /se aplicó, pero no se pudo anotar/);
  });

  it('si no se libera, lo dice y no lo aparta', async () => {
    await locked('readFileSync', 99, () => assert.throws(() => appendChange('power', { action: 'x' }), /EBUSY/));
    assert.deepEqual(actions(), ['uno', 'dos', 'tres']);
    assert.deepEqual(listAllChanges().unreadable, ['privacy']);
    await locked('readFileSync', 99, () => assert.ok(listAllChanges().unreadable.includes('power'), 'los demas se siguen viendo'));
  });
});
