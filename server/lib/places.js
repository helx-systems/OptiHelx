// Donde buscar: la carpeta del usuario (`home`) y unidades enteras (`C:`).

export const isPlace = (value) => /^(home|[A-Za-z]:)$/.test(value);

/** Carpetas que hay que recorrer. La que ya esta dentro de otra no se recorre dos veces. */
export function rootsOf(places, home) {
  const roots = [...new Set(places.flatMap((p) => (p === 'home' ? home : [`${p.toUpperCase()}\\`])))];
  const prefix = (dir) => (dir.endsWith('\\') ? dir : `${dir}\\`).toLowerCase();
  return roots.filter((r) => !roots.some((other) => other !== r && prefix(r).startsWith(prefix(other))));
}

const SYSTEM = ['Windows', 'Program Files', 'Program Files (x86)', 'ProgramData', '$Recycle.Bin', 'System Volume Information', 'Recovery'];
/** Carpetas de Windows y de programas en la raiz de una unidad: ahi no hay nada que revisar a mano. */
export const isSystemDir = (dir, name) => /^[A-Za-z]:\\$/.test(dir) && SYSTEM.some((s) => s.toLowerCase() === name.toLowerCase());
export const systemPaths = (drive) => SYSTEM.map((name) => `${drive}${name}`);
