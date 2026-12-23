import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileFailure } from './profiles.js';

test('ok:false no se presenta como exito', () => {
  assert.match(profileFailure({ ok: false, results: [{ module: 'ram', ok: false }] }), /ram/);
  assert.match(profileFailure({}), /errores/);
  assert.equal(profileFailure({ ok: true, results: [] }), null);
});
