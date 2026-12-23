// Un diario de cambios danado no se da por vacio ni se pisa: es lo unico que permite deshacer.
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-journal-'));
process.env.OPTIHELX_DATA_DIR = dataDir;

const { MODULES, appendChange, readChanges } = await import('../lib/shared.js');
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
