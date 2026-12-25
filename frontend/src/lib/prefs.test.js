import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MODULE_KEYS } from '../modules.js';
import { restorePointFlag, CHECK_ON_OPEN, DEFAULT_LAYOUT, getLayout, isDefaultLayout, readFlag, resolveTheme, saveLayout, SIMULATE_FIRST, toggleModule, visibleModules } from './prefs.js';

let saved;
beforeEach(() => {
  saved = {};
  globalThis.localStorage = { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = v; } };
});

describe('preferencias', () => {
  it('sin nada guardado busca actualizaciones al abrir y no simula', () => {
    assert.equal(readFlag(CHECK_ON_OPEN), true);
    assert.equal(readFlag(SIMULATE_FIRST), false);
  });

  it('lo guardado manda sobre el valor inicial', () => {
    saved = { checkUpdatesOnOpen: 'false', simulateFirst: 'true' };
    assert.equal(readFlag(CHECK_ON_OPEN), false);
    assert.equal(readFlag(SIMULATE_FIRST), true);
  });

  it('el tema de Windows solo manda si se eligio seguirlo', () => {
    assert.equal(resolveTheme('system', true), 'dark');
    assert.equal(resolveTheme('system', false), 'light');
    assert.equal(resolveTheme('light', true), 'light');
    assert.equal(resolveTheme('dark', false), 'dark');
  });
});

it('el punto de restauracion se propone si algo no tiene vuelta y Windows puede recuperarlo; despues manda lo elegido', () => {
  const wanted = (module, reversible) => readFlag(restorePointFlag([{ module, reversible }]));
  assert.deepEqual([wanted('apps', false), wanted('privacy', true), wanted('cleanup', false)], [true, false, false]);
  saved.restorePoint = 'false';
  assert.equal(wanted('apps', false), false);
});

describe('modulos a la vista', () => {
  it('quitar uno lo saca de la lista y volver a ponerlo respeta su sitio', () => {
    saveLayout(DEFAULT_LAYOUT);
    toggleModule('ram');
    assert.ok(!visibleModules(getLayout()).includes('ram'));
    assert.deepEqual(JSON.parse(saved.hiddenModules), ['ram']);
    assert.equal(isDefaultLayout(getLayout()), false);
    toggleModule('ram');
    assert.deepEqual(visibleModules(getLayout()), MODULE_KEYS);
    assert.equal(isDefaultLayout(getLayout()), true);
  });

  it('lo guardado por una version anterior se completa con los modulos nuevos', async () => {
    saved = { moduleOrder: JSON.stringify(['ram', 'retirado', 'ram', 'cleanup']), hiddenModules: '{roto' };
    const { getLayout: fresh } = await import('./prefs.js?otra');
    assert.deepEqual(fresh().order.slice(0, 2), ['ram', 'cleanup']);
    assert.deepEqual([...fresh().order].sort(), [...MODULE_KEYS].sort());
    assert.deepEqual(fresh().hidden, []);
  });
});
