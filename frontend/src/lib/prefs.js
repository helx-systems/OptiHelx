import { useState } from 'react';

// Preferencias de esta PC. Viven en localStorage, como el tema y el orden del panel.
export const CHECK_ON_OPEN = ['checkUpdatesOnOpen', true];
export const SIMULATE_FIRST = ['simulateFirst', false];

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
