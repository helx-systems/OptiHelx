import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CHECK_ON_OPEN, readFlag, resolveTheme, SIMULATE_FIRST } from './prefs.js';

let saved;
beforeEach(() => {
  saved = {};
  globalThis.localStorage = { getItem: (k) => saved[k] ?? null };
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
