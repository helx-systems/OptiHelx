// Diarios de la 1.5.0 y la 1.6.0: filas con los datos que armaba cada modulo, anotadas por
// el appendChange de esa version. Sin comandos reales (support/fake-spawn).
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fakeWindows } from './support/fake-spawn.js';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-old-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
after(() => rmSync(dataDir, { recursive: true, force: true }));

const { MODULES } = await import('../lib/shared.js');
const { undoChange, listAllChanges } = await import('../lib/changes.js');

const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const MM = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management';
const RETIRED_DIRS = { adblock: 'adblock', networkprivacy: 'networkprivacy-optimizer', pagefile: 'pagefile-optimizer', timers: 'timers-optimizer', werfault: 'werfault-optimizer', searchindex: 'searchindex-optimizer', oemdebloat: 'oemdebloat-optimizer' };
const COMMON = {
  services: ['sc.exe start VendorSvc', 'sc.exe config VendorSvc start= demand'],
  privacy: ['reg delete HKCU\\Software\\Microsoft\\GameBar /v Enabled /f'],
  gaming: ['reg add HKCU\\System\\GameConfigStore /v GameDVR_Enabled /t REG_DWORD /d 1 /f'],
  contextmenu: ['reg add HKCR\\*\\shellex\\ContextMenuHandlers\\Zip /ve /t REG_SZ /d {abc} /f'],
  smartdisk: ['fsutil behavior set DisableDeleteNotify 1'],
  searchindex: ['reg add HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Windows Search /v C /t REG_DWORD /d 0 /f'],
  oemdebloat: ['sc.exe config DellSupportAssist start= auto'],
  power: ['powercfg /setactive 381b4222-f694-41f0-9685-ff5bb260df2e'],
  startup: [`reg add ${RUN} /v AcmeTray /t REG_EXPAND_SZ /d %X%\\acme.exe /f`, 'schtasks /Change /TN \\AcmeUpdate /Enable'],
};
const EXPECTED = {
  '1.6.0': COMMON,
  '1.5.0': {
    ...COMMON,
    timers: ['bcdedit /deletevalue disabledynamictick', 'bcdedit /set useplatformclock Yes'],
    networkprivacy: ['reg delete HKCU\\Software\\Policies\\Microsoft\\Windows\\CloudContent /v X /f'],
    pagefile: [`reg add ${MM} /v LargeSystemCache /t REG_DWORD /d 1 /f`],
    werfault: ['reg add HKLM\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting /v Disabled /t REG_DWORD /d 0 /f'],
  },
};

for (const [version, expected] of Object.entries(EXPECTED)) {
  describe(`cambios anotados por la ${version}`, () => {
    const journals = JSON.parse(readFileSync(new URL(`./fixtures/changes-${version}.json`, import.meta.url), 'utf-8'));
    for (const [module, journal] of Object.entries(journals)) {
      const dir = join(MODULES[module]?.dir ?? join(dataDir, RETIRED_DIRS[module]), 'reports');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'changes.json'), JSON.stringify(journal, null, 2));
    }
    const listed = listAllChanges().changes;

    it('se ven todos', () => {
      for (const [module, journal] of Object.entries(journals)) {
        assert.deepEqual(listed.filter((c) => c.module === module).map((c) => c.target), journal.map((c) => c.target), module);
      }
    });

    for (const [module, commands] of Object.entries(expected)) {
      it(`${module}: deshacer vuelve al valor de antes`, async () => {
        // Las dos versiones comparten carpeta: se repone el diario de esta.
        const path = join(MODULES[module]?.dir ?? join(dataDir, RETIRED_DIRS[module]), 'reports', 'changes.json');
        writeFileSync(path, JSON.stringify(journals[module], null, 2));
        fakeWindows();
        for (const { id } of journals[module]) await undoChange(module, id);
        assert.deepEqual(calls, commands);
        const saved = JSON.parse(readFileSync(path, 'utf-8'));
        assert.deepEqual(saved.map(({ undoneAt: _a, undoVersion: _v, ...row }) => row), journals[module], 'solo se agrega la marca');
        assert.ok(saved.every((c) => c.undoneAt));
      });
    }
  });
}

it('el bloqueo de anuncios de la 1.5.0 se ve, pero no ofrece deshacer y dice como quitarlo', async () => {
  const [row] = listAllChanges().changes.filter((c) => c.module === 'adblock');
  assert.equal(row.reversible, false);
  assert.match(row.detail, /hosts/);
  await assert.rejects(undoChange('adblock', row.id), /no soporta deshacer/);
});

it('sin diarios viejos no aparecen modulos retirados ni se crean sus carpetas', () => {
  for (const dir of Object.values(RETIRED_DIRS)) rmSync(join(dataDir, dir), { recursive: true });
  assert.ok(listAllChanges().changes.every((c) => !(c.module in RETIRED_DIRS)));
  assert.ok(!existsSync(join(dataDir, 'timers-optimizer')));
});
