// main.jsx elige el idioma antes de cargar la app y cambiarlo recarga la pagina:
// por eso t() tambien vale en constantes de modulo.
import { language, pickLanguage, setLanguage } from '../../../locales/i18n.js';

export { language, t } from '../../../locales/i18n.js';

const STORAGE_KEY = 'language';
let available = ['es'];

/** `dicts`: { en: { 'texto en español': 'text' } }. El español no tiene archivo: es el del codigo. */
export function startLanguage(dicts) {
  available = ['es', ...Object.keys(dicts)];
  const lang = pickLanguage(localStorage.getItem(STORAGE_KEY), navigator.languages, available);
  setLanguage(lang, dicts[lang]);
  document.documentElement.lang = language();
}
export const languages = () => available;
export const saveLanguage = (lang) => localStorage.setItem(STORAGE_KEY, lang);
