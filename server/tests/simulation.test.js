// Una simulacion no inventa cifras y un informe dice lo que paso. Sin comandos reales.
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-sim-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
process.env.LOCALAPPDATA = join(dataDir, 'local');

const { runSmartDiskActionNative, runSmartDiskScanNative } = await import('../lib/smartdisk.js');
const { runShaderCacheActionNative, getShaderTargets } = await import('../lib/shadercache.js');
const { generateSystemExport } = await import('../lib/exportreport.js');
const { appendChange } = await import('../lib/shared.js');
const { undoChange } = await import('../lib/changes.js');
after(() => rmSync(dataDir, { recursive: true, force: true }));

describe('simulacion', () => {
  it('el benchmark simulado no da velocidades', async () => {
    const out = [];
    const { results } = await runSmartDiskActionNative({ DRY_RUN: 'true', ACTIONS: 'benchmark' }, (l) => out.push(l));
    assert.doesNotMatch(out.join('\n'), /\d+(\.\d+)? MB\/s/);
    assert.equal(results[0].writeSpeedMBs, undefined);
  });

  it('la purga simulada de shaders dice lo que ocupa hoy', async () => {
    const { id, path } = getShaderTargets()[0];
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'a.bin'), Buffer.alloc(3 * 1024 * 1024));
    const out = [];
    await runShaderCacheActionNative({ DRY_RUN: 'true', CACHES: id }, (l) => out.push(l));
    assert.match(out.join('\n'), /Se liberarían 3\.00 MB \(1 archivos\)/);
  });
});

it('un disco sin contador de desgaste no figura con un porcentaje', async () => {
  fakeWindows((cmd) => (cmd === 'powershell.exe'
    ? { stdout: JSON.stringify([{ DeviceId: 0, FriendlyName: 'SinDato', HealthStatus: 'Healthy', Size: 1 }, { DeviceId: 1, FriendlyName: 'ConDato', HealthStatus: 'Healthy', Wear: 7, Size: 1 }]) }
    : { stdout: 'DisableDeleteNotify = 0' }));
  const { markdown } = await runSmartDiskScanNative(() => {});
  assert.match(markdown, /SinDato .*\| Healthy \|/);
  assert.match(markdown, /ConDato .*\| Healthy \(93% de vida útil\) \|/);
});

it('el informe exportado trae fecha, accion y si se deshizo, y no da por sano lo que no se reviso', async () => {
  fakeWindows();
  await undoChange('services', appendChange('services', { action: 'Deshabilitar servicio X', target: 'X', previousValue: 'auto' }));
  const md = await generateSystemExport({ integrity: { lastScan: null, dismStatus: null, sfcStatus: null } });
  assert.match(md, /\| \d{4}-\d\d-\d\dT[^|]+ \| `services` \| Deshabilitar servicio X \| Deshecho \|/);
  assert.match(md, /Integridad DISM\/SFC\*\* \| Nunca \| DISM: sin revisar · SFC: sin revisar/);
  assert.ok(calls.some((c) => c.includes('start= auto')));
});
