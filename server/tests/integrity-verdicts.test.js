// Las frases son las de los recursos de sfc.exe en Windows 11 (es-ES y en-US). Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';

const { parseSfcVerify, readDismHealth } = await import('../lib/integrity.js');

it('SFC: reconoce lo que dice /verifyonly, no solo lo que dice /scannow', () => {
  const verdicts = {
    ARCHIVOS_CORRUPTOS: ['Windows Resource Protection found integrity violations. For online repairs, details are', 'Windows Resource Protection found corrupt files but was unable to fix some of them.',
      'Protección de recursos de Windows encontró infracciones de integridad. Para las reparaciones', 'Protección de recursos de Windows encontró archivos dañados, pero algunos no se pudieron reparar.'],
    INTEGRO: ['Windows Resource Protection did not find any integrity violations.', 'Protección de recursos de Windows no encontró ninguna infracción de integridad.'],
    DESCONOCIDO: ['Windows Resource Protection did not find any integrity violations but cannot guarantee the integrity of the system because component metadata is corrupt.',
      'La Protección de recursos de Windows no encontró ninguna infracción de integridad, pero no puede garantizar la integridad del sistema porque los metadatos', 'Windows Resource Protection could not start the repair service.'],
  };
  for (const [verdict, texts] of Object.entries(verdicts)) for (const text of texts) assert.equal(parseSfcVerify(`\r\n${text}\r\n`), verdict, text);
});

it('SFC: la frase llega partida al ancho de la consola', () => {
  // Copiado de un Windows 11 en español.
  assert.equal(parseSfcVerify('Se completó la comprobación de 100%.\r\n\r\r\n\r\r\nProtección de recursos de Windows no encontró ninguna infracción\r\r\n\r\nde integridad.\r\r\n'), 'INTEGRO');
  assert.equal(parseSfcVerify('Protección de recursos de Windows encontró infracciones de\r\r\n\r\nintegridad. Para las reparaciones'), 'ARCHIVOS_CORRUPTOS');
});

it('DISM: el estado llega como codigo, igual en cualquier idioma', async () => {
  for (const [said, verdict] of [['Healthy', 'SALUDABLE'], ['Repairable', 'REPARABLE'], ['NonRepairable', 'CORRUPTO'], ['', 'DESCONOCIDO'], ['otra cosa', 'DESCONOCIDO']]) {
    fakeWindows(() => ({ stdout: `${said}\r\n` }));
    assert.equal(await readDismHealth(), verdict);
  }
  fakeWindows(() => ({ code: 1, stdout: 'Healthy' }));
  assert.equal(await readDismHealth(), 'DESCONOCIDO', 'un fallo no es un veredicto');
  assert.match(calls[0], /^powershell /);
});
