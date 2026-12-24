// Tablas de winget. Los titulos salen en el idioma de Windows; la linea de guiones y el
// orden de las columnas no cambian. Las columnas se alinean por ancho en pantalla, donde
// un caracter chino o un emoji ocupa dos.
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u;
const isRule = (l) => /^-{5,}\s*$/.test(l);

/** La primera tabla: `{ header, rows: [{ line, cells }] }`, o null si no hay ninguna. */
export function parseWingetTable(stdout) {
  const lines = stdout.split(/\r?\n/).map((l) => l.split('\r').pop());
  const rule = lines.findIndex(isRule);
  if (rule < 1) return null;
  const header = lines[rule - 1];

  const starts = [];
  let at = 0;
  let before = ' ';
  for (const c of header) {
    if (before === ' ' && c !== ' ') starts.push(at);
    at += WIDE.test(c) ? 2 : 1;
    before = c;
  }

  // Null si algun texto cruza de una columna a otra: es el pie, no un paquete.
  const cut = (line) => {
    const cells = starts.map(() => '');
    let column = 0;
    let width = 0;
    let last = ' ';
    for (const c of line) {
      if (width >= starts[column + 1]) {
        if (last !== ' ') return null;
        column++;
      }
      cells[column] += c;
      width += WIDE.test(c) ? 2 : 1;
      last = c;
    }
    return cells.map((s) => s.trim());
  };

  // Puede venir una segunda tabla (paquetes que hay que pedir por nombre): no entra.
  const next = lines.findIndex((l, n) => n > rule && isRule(l));
  const rows = lines.slice(rule + 1, next < 0 ? undefined : next - 1)
    .map((line) => ({ line, cells: cut(line) }))
    .filter((r) => r.cells);
  return { header, rows };
}
