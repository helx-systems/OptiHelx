// Idioma de lo que escribe el servidor: reportes, bitacoras, avisos y errores. Manda el de la pantalla; se
// guarda con los datos de la app para las tareas programadas y la CLI, que corren sin ella.
import { readdirSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { language, pickLanguage, setLanguage } from '../../locales/i18n.js';
import { PROJECT_ROOT, loadJsonSafe, writeFileAtomic } from './shared.js';

const LOCALES = fileURLToPath(new URL('../../locales/', import.meta.url));
const SAVED = join(PROJECT_ROOT, 'language.json');
const available = ['es', ...readdirSync(LOCALES).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))];
let saved = null; // el que hay en disco

export const isLanguage = (lang) => available.includes(lang);

function use(lang) {
  if (lang !== language()) setLanguage(lang, lang === 'es' ? {} : loadJsonSafe(join(LOCALES, `${lang}.json`), {}));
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
