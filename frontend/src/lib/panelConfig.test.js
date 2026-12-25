import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PANELS, DEFAULT_OPTIONS, actionBody, buildGroups, defaultSelection, keepSelection, pickedIds, scanBody, selectVisible } from '../components/panelConfig.js';
import { MODULE_KEYS } from '../modules.js';

const bodyFor = (module, raw, options = {}, selection) => {
  const groups = buildGroups(module, raw);
  return actionBody(module, groups, selection ?? defaultSelection(groups), { ...DEFAULT_OPTIONS, ...options });
};

describe('lo que se envia a cada modulo', () => {
  it('solo red y energia no tienen casillas', () => {
    assert.deepEqual(MODULE_KEYS.filter((k) => !PANELS[k]), ['network', 'power']);
  });

  it('usa el campo y los ids que valida el servidor', () => {
    const cases = {
      services: [[{ name: 'Svc' }], 'services', 'Svc'],
      apps: [[{ id: 'A.B' }], 'apps', 'A.B'],
      gaming: [[{ id: 'hags' }], 'settings', 'hags'],
      integrity: [[{ action: 'RestoreHealth' }], 'actions', 'RestoreHealth'],
      contextmenu: [[{ regPath: 'HKCR\\x' }], 'handlers', 'HKCR\\x'],
      smartdisk: [[{ id: 'trim_all' }], 'actions', 'trim_all'],
      updates: [[{ id: 'V.P' }], 'packages', 'V.P'],
      cleanup: [[{ key: 'temp' }], 'cleanCategories', 'temp'],
    };
    for (const [module, [raw, field, id]] of Object.entries(cases)) {
      assert.deepEqual(bodyFor(module, raw, {}, { [field]: [id] })[field], [id], module);
    }
  });

  it('una actualizacion ignorada no se ofrece ni viaja', () => {
    assert.deepEqual(bodyFor('updates', [{ id: 'A.A' }, { id: 'B.B', ignored: true }], {}, { packages: ['A.A', 'B.B'] }), { packages: ['A.A'] });
  });

  it('servicios no marca ninguno y dice como deben quedar', () => {
    const raw = [{ name: 'DellSvc', startMode: 'Auto', oem: 'Dell' }];
    assert.deepEqual(bodyFor('services', raw), { services: [], mode: 'demand' });
    assert.deepEqual(bodyFor('services', raw, { mode: 'disable' }, { services: ['DellSvc'] }), { services: ['DellSvc'], mode: 'disable' });
  });

  it('privacidad viaja por id: por posicion, la seleccion de otra lista elegia ajustes al azar', () => {
    const raw = [{ id: 'telemetry', safe: true }, { id: 'spotlight', safe: false }];
    assert.deepEqual(bodyFor('privacy', raw), { settings: ['spotlight'] });
  });

  it('descarta lo elegido que ya no esta en la lista', () => {
    assert.deepEqual(bodyFor('gaming', [{ id: 'hags' }], {}, { settings: ['hags', 'fantasma'] }), { settings: ['hags'] });
  });

  it('"Todos" y "Ninguno" no tocan lo que el filtro oculta', () => {
    const [apps] = buildGroups('apps', [{ id: 'xbox' }, { id: 'editor' }, { id: 'correo' }]);
    assert.deepEqual(selectVisible(apps, ['xbox'], [], true), ['xbox']);
    assert.deepEqual(selectVisible(apps, ['xbox'], ['xbox', 'editor'], false), ['editor']);
    const [cleanup] = buildGroups('cleanup', null);
    const all = cleanup.items.map((it) => it.key);
    assert.ok(!selectVisible(cleanup, all, ['recycle'], true).includes('recycle'), '"Solo seguras" quita lo demas');
  });

  it('volver a escanear respeta lo que el usuario marco y desmarco', () => {
    const setting = (id, safe) => ({ id, name: id, safe });
    const before = buildGroups('privacy', [setting('ads', false), setting('camera', false)]);
    const after = buildGroups('privacy', [setting('ads', false), setting('camera', true), setting('web', false)]);
    // Se habia desmarcado ads; camera ya se protegio; web es nuevo.
    assert.deepEqual(keepSelection(before, after, { settings: ['camera'] }), { settings: ['web'] });
    // El escaneo nombra las categorias de otra forma que la lista fija previa.
    const scanned = buildGroups('cleanup', [{ key: 'temp', label: 'Temporales de Windows y del usuario', safety: 'SAFE' }, { key: 'recycle', label: 'Papelera de reciclaje', safety: 'CAUTION' }]);
    assert.deepEqual(keepSelection(buildGroups('cleanup', null), scanned, { cleanCategories: ['temp', 'recycle'] }).cleanCategories, ['temp', 'recycle']);
    // Un PID reutilizado por otro programa no hereda la marca.
    const ram = (name) => buildGroups('ram', { known: [{ pid: 10, name }], unknown: [], risky: [] });
    assert.deepEqual(keepSelection(ram('a.exe'), ram('b.exe'), { processes: ['10'] }).processes, []);
    assert.deepEqual(keepSelection(ram('a.exe'), ram('a.exe'), { processes: ['10'] }).processes, ['10']);
  });

  it('el menu contextual no ofrece ni marca los elementos del sistema', () => {
    const [group] = buildGroups('contextmenu', [{ regPath: 'a', isSystem: true }, { regPath: 'b' }]);
    assert.deepEqual(group.items.map(group.id), ['b']);
  });

  it('los procesos riesgosos viajan solo si se acepto el riesgo', () => {
    const raw = { known: [{ pid: 1 }, { pid: 2 }], unknown: [], risky: [{ pid: 9 }] };
    const chosen = { processes: ['1', '2'], riskyProcesses: ['9'] };
    assert.deepEqual(bodyFor('ram', raw, {}, chosen), { processes: '1,2', unknownProcesses: '', riskyProcesses: '', cleanMode: 'soft', minRamMB: 50 });
    assert.equal(bodyFor('ram', raw, { riskyAck: true }, chosen).riskyProcesses, '9');
    assert.deepEqual(pickedIds(buildGroups('ram', raw)[2], chosen, DEFAULT_OPTIONS), []);
  });

  it('desarrollo separa cachés y proyectos, no marca nada y recuerda donde buscar', () => {
    const raw = { places: ['home', 'A:'], caches: [{ id: 'uv', name: 'uv', bytes: 1048576, paths: ['C:\\uv'] }], builds: [{ path: 'A:\\p\\target', project: 'p', tool: 'Rust', bytes: 1, lastChange: '2026-12-24' }] };
    assert.deepEqual(bodyFor('devspace', raw), { caches: [], builds: [] });
    assert.deepEqual(bodyFor('devspace', raw, {}, { caches: ['uv'], builds: ['A:\\p\\target'] }), { caches: ['uv'], builds: ['A:\\p\\target'] });
    assert.doesNotMatch(JSON.stringify(buildGroups('devspace', raw).map((g) => g.renderItem(g.items[0]))), /undefined|null/);
    assert.equal(JSON.stringify(scanBody('devspace', DEFAULT_OPTIONS)), '{}', 'sin tocar nada, el servidor repite la ultima eleccion');
  });

  it('inicio arma sus cuatro listas aunque falte alguna', () => {
    const groups = buildGroups('startup', { programs: [{ id: 'p' }], disabledTasks: [{ id: 't' }] });
    assert.deepEqual(actionBody('startup', groups, { programs: ['p'], enableTasks: ['t'] }, DEFAULT_OPTIONS),
      { programs: ['p'], tasks: [], enablePrograms: [], enableTasks: ['t'] });
  });

  it('limpieza ofrece sus categorias antes de escanear y no marca ninguna', () => {
    const groups = buildGroups('cleanup', null);
    assert.equal(groups[0].items.length, 9);
    assert.deepEqual(defaultSelection(groups), { cleanCategories: [] });
  });

  it('el escaneo lleva solo las opciones de su modulo', () => {
    assert.deepEqual(scanBody('ram', DEFAULT_OPTIONS), { cleanMode: 'soft', minRamMB: 50 });
    assert.deepEqual(scanBody('gaming', DEFAULT_OPTIONS), {});
  });
});

describe('como se muestra', () => {
  it('ningun elemento dice "undefined" con los datos que deja el escaneo', () => {
    const { renderItem } = PANELS.services[0];
    assert.equal(renderItem({ name: 'Svc', displayName: 'Servicio', state: 'Running' }).subtitle, 'Svc — En ejecución');
    assert.equal(PANELS.ram[0].renderItem({ name: 'a.exe', pid: 7, memMB: 90 }).subtitle, 'PID: 7 — 90 MB');
    const oem = renderItem({ name: 'DellSvc', displayName: 'Dell', state: 'Stopped', startMode: 'Manual', oem: 'Dell', desc: 'Telemetría' });
    assert.deepEqual([oem.prefix, oem.subtitle], ['Dell', 'DellSvc — Detenido · Manual · Telemetría']);
  });
});
