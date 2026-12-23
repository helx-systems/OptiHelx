// Cambiar a un plan que no se pudo aplicar no termina como exito. Sin comandos reales.
import './support/sandbox.js';
import { calls, fakeWindows } from './support/fake-spawn.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';

const { runPowerActionNative } = await import('../lib/power.js');
const { collectFailures } = await import('../lib/shared.js');

const GUID = '381b4222-f694-41f0-9685-ff5bb260df2e';
for (const [what, list] of [['ya no existe', { stdout: '' }], ['no se pudo listar', { code: 1 }]]) {
  it(`plan que ${what}: es un fallo`, async () => {
    fakeWindows((_c, args) => (args[0] === '/list' ? list : {}));
    const { failures } = await collectFailures(() => runPowerActionNative({ PLAN_GUID: GUID }, () => {}));
    assert.equal(failures.length, 1);
    assert.ok(!calls.some((c) => c.includes('/setactive')));
  });
}
