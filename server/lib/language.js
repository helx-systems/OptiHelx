// Idioma de lo que escribe el servidor: reportes, bitacoras, avisos y errores. Es el de la app; se guarda
// con sus datos para que valga tambien en las tareas programadas y en la CLI, que corren sin ella.
import { readdirSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { language, pickLanguage, setLanguage } from '../../locales/i18n.js';
import { PROJECT_ROOT, loadJsonSafe, writeFileAtomic } from './shared.js';

const LOCALES = fileURLToPath(new URL('../../locales/', import.meta.url));
const SAVED = join(PROJECT_ROOT, 'language.json');
const available = ['es', ...readdirSync(LOCALES).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))];
let chosen = false; // si lo eligio el usuario; si no, es el de Windows que mando la ventana

export const isLanguage = (lang) => available.includes(lang);

function use(lang) {
  if (lang !== language()) setLanguage(lang, lang === 'es' ? {} : loadJsonSafe(join(LOCALES, `${lang}.json`), {}));
}

/** Al arrancar el servidor o la CLI. Si la app no se abrio nunca, español. */
export function startLanguage() {
  const saved = loadJsonSafe(SAVED);
  chosen = saved?.chosen === true;
  if (isLanguage(saved?.language)) use(saved.language);
}

export function saveLanguage(lang, byUser = true) {
  writeFileAtomic(SAVED, JSON.stringify({ language: lang, chosen: byUser }));
  chosen = byUser;
  use(lang);
}

/** Mientras el usuario no elija, vale el idioma de Windows, que la ventana manda en cada peticion. */
export function followWindow(acceptLanguage = '') {
  if (chosen || !/^[a-z]/i.test(acceptLanguage)) return;
  const lang = pickLanguage(null, acceptLanguage.split(',').map((x) => x.split(';')[0].trim()), available);
  if (lang !== language()) saveLanguage(lang, false);
}
