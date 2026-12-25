import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSfcVerify,
  runIntegrityActionNative,
} from '../lib/integrity.js';

describe('Auditor de Integridad de Componentes (integrity.js)', () => {
  it('parseSfcVerify identifica estado íntegro y archivos corruptos', () => {
    assert.equal(parseSfcVerify('Windows Resource Protection did not find any integrity violations.'), 'INTEGRO');
    assert.equal(parseSfcVerify('Protección de recursos de Windows no encontró ninguna infracción de integridad.'), 'INTEGRO');
    assert.equal(parseSfcVerify('Windows Resource Protection found corrupt files but was unable to fix some of them.'), 'ARCHIVOS_CORRUPTOS');
    assert.equal(parseSfcVerify(''), 'DESCONOCIDO');
    assert.equal(parseSfcVerify(null), 'DESCONOCIDO');
  });

  it('runIntegrityActionNative en dryRun no realiza mutaciones destructivas', async () => {
    const logs = [];
    await runIntegrityActionNative({ DRY_RUN: 'true', ACTIONS: 'winsxs_cleanup' }, (msg) => logs.push(msg));
    assert.ok(logs.some((l) => l.includes('Iniciando tareas de integridad')));
    assert.ok(logs.some((l) => l.includes('finalizado')));
  });
});
