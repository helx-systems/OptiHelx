// Un escaneo guardado en un idioma, visto en otro. Los escaneos son los reales, sin comandos ni discos
// reales (support/): lo que se sirve traducido tiene que ser igual a escanear de nuevo en ese idioma.
import { root } from './support/sandbox.js';
import { fakeWindows, scQc } from './support/fake-spawn.js';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.CLI_MODE = 'true';
const { app } = await import('../server.js');
const { finishReport, prepareReport, readChanges } = await import('../lib/shared.js');
const { runGamingActionNative } = await import('../lib/gaming.js');
const { runServicesActionNative } = await import('../lib/services.js');
const { recordScheduledExecution } = await import('../lib/automation.js');
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
after(() => { server.closeAllConnections(); server.close(); });

const api = async (path, method = 'GET', body = undefined) => {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.ok(res.ok, `${method} ${path}: ${res.status}`);
  return res.json();
};
const speak = (language) => api('/language', 'PUT', { language });
const itemsOf = async (module) => (await api(`/reports/${module}/items`)).items;

async function scan(module) {
  let { job } = await api(`/scan/${module}`, 'POST', {});
  while (!job.finishedAt) { await new Promise((r) => setTimeout(r, 5)); ({ job } = await api(`/jobs/${job.id}`)); }
}

// Un Windows con nombres que tambien son textos de la app: ninguno se puede traducir.
const RUN = 'Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const winget = ['Name           Id            Version Available Source', '-'.repeat(60), 'Archivos       Vendor.Files  1.0     2.0       winget', 'Privacidad     Vendor.Priv   1.0     2.0       winget'].join('\r\n');
const service = (Name, DisplayName) => ({ Name, DisplayName, State: 'Running', StartMode: 'Auto', ProcessId: 9, PathName: 'C:\\Vendor\\svc.exe' });
function windows(cmd, args) {
  const line = [cmd, ...args].join(' ');
  if (cmd === 'where') return { stdout: 'C:\\x' };
  if (line === 'powercfg /list') return { stdout: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (Energía) *' };
  if (cmd === 'winget') return { stdout: winget };
  if (cmd === 'tasklist') return { stdout: '"audiodg.exe","70","Services","0","90.000 K","Unknown","N/A","0:00:00","N/A"\r\n"Papelera","71","Console","1","90.000 K","Running","PC\\yo","0:00:00","N/A"' };
  if (line.includes('Win32_Service')) return { stdout: JSON.stringify([service('Detenido', 'Memoria RAM'), service('DellClientManagementService', 'Servicios')]) };
  if (line.includes('BatteryStatus')) return { stdout: JSON.stringify({ battery: { pct: 80, runtime: 7200, status: 2 } }) };
  if (cmd === 'reg' && args[1].endsWith(RUN)) return { stdout: `\r\n${args[1]}\r\n    Actualizaciones    REG_SZ    C:\\Vendor\\a.exe\r\n` };
  if (cmd === 'reg' && args[1].endsWith('ContextMenuHandlers')) return { stdout: `${args[1]}\\Archivos generales\r\n` };
  if (cmd === 'reg' && args[3] === 'PreventIndexingLowDiskSpaceMB') return { stdout: '    PreventIndexingLowDiskSpaceMB    REG_DWORD    0x7\r\n' };
  if (cmd === 'reg' && args[3] === 'AllowAutoGameMode') return { stdout: '    AllowAutoGameMode    REG_DWORD    0x1\r\n' };
  if (cmd === 'reg' && args[3] === 'AllowTelemetry') return { stdout: '    AllowTelemetry    REG_DWORD    0x0\r\n' };
  if (args[0] === 'query' && args[3]) return { code: 1 };
  if (line.includes('RecycleBin') || line.includes('NameSpace')) return { code: 1, stderr: 'x' };
  return cmd === 'wmic' ? { code: 1 } : {};
}

const LANGUAGES = ['es', 'en', 'pt'];
// Red no guarda elementos y pregunta de verdad a servidores DNS.
const MODULES = ['updates', 'cleanup', 'startup', 'ram', 'services', 'power', 'apps', 'privacy', 'gaming', 'integrity', 'contextmenu', 'oemdebloat', 'searchindex', 'smartdisk', 'shadercache', 'devspace'];

describe('lo guardado en otro idioma', () => {
  before(() => {
    fakeWindows(windows);
    const startup = join(root, 'roaming/Microsoft/Windows/Start Menu/Programs/Startup');
    mkdirSync(startup, { recursive: true });
    writeFileSync(join(startup, 'Limpieza de disco.lnk'), '');
  });

  for (const module of MODULES) {
    it(`${module}: se ve igual que si se escaneara en el idioma actual`, async () => {
      const fresh = {};
      for (const lang of LANGUAGES) { await speak(lang); await scan(module); fresh[lang] = await itemsOf(module); }
      assert.ok(JSON.stringify(fresh.es).length > 20, 'el escaneo de prueba no dejo elementos');
      for (const from of LANGUAGES) {
        await speak(from);
        await scan(module);
        for (const lang of LANGUAGES) {
          await speak(lang);
          assert.deepEqual(await itemsOf(module), fresh[lang], `escrito en ${from}, visto en ${lang}`);
          assert.equal((await api(`/reports/${module}/latest`)).language, from);
        }
      }
    });
  }

  it('los nombres de Windows no se traducen, aunque coincidan con un texto de la app', async () => {
    await speak('es');
    for (const m of ['services', 'apps', 'startup', 'ram']) await scan(m);
    await speak('en');
    assert.deepEqual((await itemsOf('services')).map((s) => [s.name, s.displayName]), [['Detenido', 'Memoria RAM'], ['DellClientManagementService', 'Servicios']]);
    assert.deepEqual((await itemsOf('apps')).map((a) => a.name), ['Archivos', 'Privacidad']);
    assert.deepEqual((await itemsOf('startup')).programs.map((p) => [p.name, p.source]).slice(-2), [['Actualizaciones', 'Registry (HKLM)'], ['Limpieza de disco', 'Startup folder (user)']]);
    assert.deepEqual((await itemsOf('ram')).unknown.map((p) => p.name), ['Papelera']);
  });

  it('lo elegido en un escaneo de otro idioma se sigue pudiendo aplicar', async () => {
    await speak('es');
    await scan('contextmenu');
    await speak('pt');
    const [{ regPath }] = await itemsOf('contextmenu');
    await api('/action/contextmenu', 'POST', { dryRun: true, handlers: [regPath] });
  });

  it('el archivo del escaneo no se reescribe, y un texto que no se reconoce queda igual', async () => {
    await speak('es');
    // Como lo dejaba la 1.10.1: sin marca de idioma y con un texto que ya no existe.
    const items = [{ key: 'recycle', label: 'Papelera de reciclaje', hint: 'Vacía tu Papelera (unidad del sistema)' }];
    finishReport(prepareReport('cleanup'), ['# Reporte de Liberación de Espacio en Disco - 2026-12-22'], {}, () => {}, items);
    await speak('en');
    assert.deepEqual(await itemsOf('cleanup'), [{ ...items[0], label: 'Recycle Bin' }]);
    assert.deepEqual(JSON.parse(readFileSync(prepareReport('cleanup').itemsPath, 'utf-8')), items);
  });

  it('el estado de la bateria sale en el idioma actual', async () => {
    await speak('es');
    await scan('power');
    await speak('en');
    assert.equal((await api('/status')).power.batteryStatus, 'On AC power');
  });

  it('el historial se lee en el idioma actual; el diario y los nombres de Windows no cambian', async () => {
    await speak('es');
    await runGamingActionNative({ SETTINGS: 'networkThrottle' }, () => {});
    fakeWindows((cmd, args) => (args[0] === 'qc' ? { stdout: scQc('Papelera') } : {}));
    await runServicesActionNative({ OPTIMIZE_SERVICES: 'Papelera' }, () => {});
    const before = [readChanges('gaming'), readChanges('services')];
    assert.match(before[0][0].action, /^Optimizar Desactivar Network/);
    await speak('en');
    const actions = (await api('/changes')).changes.map((c) => c.action);
    assert.ok(actions.some((a) => a.startsWith('Optimize Turn off multimedia network throttling: HKLM')), actions.join('\n'));
    assert.ok(actions.filter((a) => a.includes('Papelera')).length >= 1, actions.join('\n'));
    assert.doesNotMatch(actions.join('\n'), /Recycle Bin|servicio|inicio/);
    assert.deepEqual([readChanges('gaming'), readChanges('services')], before);
  });

  it('las ejecuciones programadas se leen en el idioma actual', async () => {
    await speak('en');
    recordScheduledExecution({ profileId: 'dev', summary: 'Omitido por batería baja (<30%)', error: 'Código de salida 5' });
    const [run] = (await api('/scheduler/history')).history;
    assert.deepEqual([run.summary, run.error], ['Skipped: low battery (<30%)', 'Exit code 5']);
  });

  it('el titulo de cada reporte dice su idioma', () => {
    const [en, pt] = ['en', 'pt'].map((l) => JSON.parse(readFileSync(join(import.meta.dirname, `../../locales/${l}.json`), 'utf-8')));
    const lib = join(import.meta.dirname, '../lib');
    const titles = readdirSync(lib).flatMap((f) => [...readFileSync(join(lib, f), 'utf-8').matchAll(/t\('(# [^']+)'/g)].map((m) => m[1]));
    assert.equal(titles.length, 18); // 17 modulos y el informe del sistema
    for (const title of titles) assert.equal(new Set([title, en[title], pt[title]]).size, 3, title);
  });
});
