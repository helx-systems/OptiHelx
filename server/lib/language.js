// Idioma de lo que escribe el servidor: reportes, bitacoras, avisos y errores. Manda el de la pantalla; se
// guarda con los datos de la app para las tareas programadas y la CLI, que corren sin ella.
import { readdirSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { language, pickLanguage, setLanguage, t } from '../../locales/i18n.js';
import { PROJECT_ROOT, loadJsonSafe, writeFileAtomic } from './shared.js';

const LOCALES = fileURLToPath(new URL('../../locales/', import.meta.url));
const SAVED = join(PROJECT_ROOT, 'language.json');
const available = ['es', ...readdirSync(LOCALES).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))];
let saved = null; // el que hay en disco

export const isLanguage = (lang) => available.includes(lang);

const dictionary = (lang) => (lang === 'es' ? {} : loadJsonSafe(join(LOCALES, `${lang}.json`), {}));

function use(lang) {
  if (lang !== language()) setLanguage(lang, dictionary(lang));
}

/** Al arrancar el servidor o la CLI. Si la app no se abrio nunca, español. */
export function startLanguage() {
  const lang = loadJsonSafe(SAVED)?.language;
  if (isLanguage(lang)) use(saved = lang);
}

export function saveLanguage(lang) {
  writeFileAtomic(SAVED, JSON.stringify({ language: lang }));
  use(saved = lang);
}

/** La pantalla dice en que idioma esta cada vez que se conecta. Sin poder guardarlo (disco lleno), se usa igual. */
export function followWindow(lang) {
  if (!isLanguage(lang) || (lang === saved && lang === language())) return;
  use(lang);
  try { saveLanguage(lang); } catch (err) { console.warn(`[idioma] no se pudo guardar: ${err.message}`); }
}

/** Solo la primera vez, para lo que se pide antes de conectarse: el idioma de Windows, sin guardarlo. */
export function guessLanguage(acceptLanguage = '') {
  if (saved || !/^[a-z]/i.test(acceptLanguage)) return;
  use(pickLanguage(null, acceptLanguage.split(',').map((x) => x.split(';')[0].trim()), available));
}

// ── Lo guardado en otro idioma ──
// Un escaneo y el diario de cambios guardan sus textos ya escritos. No se reescriben en disco:
// se reconocen y se traducen al servirlos. Lo que no se reconoce, o admite dos lecturas, queda igual.

const readers = new Map(); // idioma -> { exact: Map(texto -> claves), patterns: [[expresion, clave]] }

function reader(lang) {
  if (readers.has(lang)) return readers.get(lang);
  const dict = dictionary(lang);
  const exact = new Map();
  const patterns = [];
  for (const key of Object.keys(dictionary(available.find((l) => l !== 'es')))) {
    const text = dict[key] || key;
    exact.set(text, [...(exact.get(text) ?? []), key]);
    // Se reconoce por como empieza: `{n} de {total}` acertaria en cualquier frase con "de".
    if (!/^[^{]+\{\w+\}/.test(text)) continue;
    const seen = new Set();
    const source = text.split(/\{(\w+)\}/).map((part, i) => {
      if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (seen.has(part)) return `\\k<${part}>`;
      seen.add(part);
      return `(?<${part}>.+)`;
    }).join('');
    patterns.push([new RegExp(`^${source}$`, 's'), key]);
  }
  readers.set(lang, { exact, patterns });
  return readers.get(lang);
}

/** El idioma de un reporte sale de su titulo: vale tambien para los de versiones que no lo anotaban. */
export function reportLanguage(content) {
  const title = content.split(/\r?\n/, 1)[0].replace(/\d{4}-\d{2}-\d{2}$/, '{today}');
  return available.find((lang) => reader(lang).exact.has(title)) ?? null;
}

/**
 * Un texto guardado, en el idioma actual. `from` es el idioma en que se escribio, si se sabe;
 * `values`, si lo que va en sus huecos tambien es texto de la app y no un nombre de Windows.
 */
export function translateSaved(text, { from = null, values = false } = {}) {
  if (typeof text !== 'string' || from === language()) return text;
  const langs = (from ? [from] : available).map(reader);
  let found = langs.flatMap(({ exact }) => (exact.get(text) ?? []).map((savedKey) => t(savedKey)));
  if (!found.length) {
    found = langs.flatMap(({ patterns }) => patterns.flatMap(([pattern, savedKey]) => {
      const groups = text.match(pattern)?.groups;
      return groups ? [t(savedKey, values ? Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, translateSaved(v, { from })])) : groups)] : [];
    }));
  }
  return new Set(found).size === 1 ? found[0] : text;
}

// Los campos de cada elemento que escribe la app. El resto son nombres de Windows y de otros
// programas, ids y valores que se comparan: no se tocan. saved-language.test.js avisa si falta uno.
const APP_TEXTS = {
  cleanup: ['label', 'hint'],
  startup: ['source', 'command'],
  ram: ['desc'],
  privacy: ['name', 'desc', 'status'],
  gaming: ['name', 'desc', 'currentLabel'],
  integrity: ['name', 'desc'],
  contextmenu: ['location'],
  oemdebloat: ['desc'],
  searchindex: ['name', 'desc', 'currentValue', 'currentLabel'],
  smartdisk: ['name', 'desc'],
  shadercache: ['name', 'desc'],
};

/** Los elementos de un escaneo (una lista, o listas por grupo) en el idioma actual. */
export function translateItems(module, items, from) {
  const fields = APP_TEXTS[module];
  if (!fields || from === language()) return items;
  const one = (item) => ({ ...item, ...Object.fromEntries(fields.filter((f) => f in item).map((f) => [f, translateSaved(item[f], { from, values: true })])) });
  return Array.isArray(items) ? items.map(one) : Object.fromEntries(Object.entries(items).map(([group, list]) => [group, Array.isArray(list) ? list.map(one) : list]));
}

/** La descripcion de un cambio del diario. Solo donde el nombre es de la app se traduce lo que nombra. */
export const translateChange = ({ module, action }) => translateSaved(action, { values: !!APP_TEXTS[module]?.includes('name') });
