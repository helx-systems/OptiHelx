import { useState, useSyncExternalStore } from 'react';
import { MODULE_KEYS } from '../modules.js';
import { RESTORABLE } from './confirm.js';

// Preferencias de esta PC. Viven en localStorage, como el tema y el orden del panel.
export const CHECK_ON_OPEN = ['checkUpdatesOnOpen', true];
export const SIMULATE_FIRST = ['simulateFirst', false];
// Sin haber elegido, se propone cuando algo no se podra deshacer desde la app.
export const restorePointFlag = (plan) => ['restorePoint', plan.some((p) => p.reversible === false && RESTORABLE.has(p.module))];

export function readFlag([key, fallback]) {
  const saved = localStorage.getItem(key);
  return saved === null ? fallback : saved === 'true';
}

export function useFlag(flag) {
  const [on, setOn] = useState(() => readFlag(flag));
  return [on, (next) => { localStorage.setItem(flag[0], String(next)); setOn(next); }];
}

/** Modo que se pinta: `system` sigue a Windows. */
export const resolveTheme = (theme, systemDark) => (theme === 'system' ? (systemDark ? 'dark' : 'light') : theme);

// Orden y modulos a la vista: los comparten el Dashboard, el menu y Configuracion.
const LAYOUT_KEYS = { order: 'moduleOrder', hidden: 'hiddenModules' };
const readList = (key) => {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    return Array.isArray(saved) ? [...new Set(saved)].filter((id) => MODULE_KEYS.includes(id)) : [];
  } catch { return []; } // guardado a mano o a medias: vale el orden original
};
let layout = null;
const watchers = new Set();

export function getLayout() {
  if (!layout) {
    const order = readList(LAYOUT_KEYS.order);
    layout = { order: [...order, ...MODULE_KEYS.filter((id) => !order.includes(id))], hidden: readList(LAYOUT_KEYS.hidden) };
  }
  return layout;
}

export function saveLayout(next) {
  for (const [field, key] of Object.entries(LAYOUT_KEYS)) localStorage.setItem(key, JSON.stringify(next[field]));
  layout = null;
  watchers.forEach((w) => w());
}

export const DEFAULT_LAYOUT = { order: MODULE_KEYS, hidden: [] };
export const isDefaultLayout = ({ order, hidden }) => !hidden.length && order.every((id, i) => id === MODULE_KEYS[i]);
export const visibleModules = ({ order, hidden }) => order.filter((id) => !hidden.includes(id));
export const toggleModule = (id) => {
  const { order, hidden } = getLayout();
  saveLayout({ order, hidden: hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id] });
};
export const useLayout = () => useSyncExternalStore((w) => { watchers.add(w); return () => watchers.delete(w); }, getLayout);
