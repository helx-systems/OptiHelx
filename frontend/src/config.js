const isTauri = typeof window !== 'undefined' && (
  Boolean(window.__TAURI_INTERNALS__) ||
  window.location.hostname === 'tauri.localhost' ||
  window.location.protocol === 'tauri:'
);

// La clave la pone la ventana (src-tauri/src/lib.rs); en desarrollo no hay.
const key = isTauri && window.__OPTIHELX_KEY__ ? `/${window.__OPTIHELX_KEY__}` : '';
export const API_BASE = isTauri ? `http://127.0.0.1:3001${key}/api` : '/api';
