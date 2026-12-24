// El texto en español es la clave: t('Escanear módulo'). Lo que a un idioma le falte se ve en español.
// Las traducciones estan en /locales, un JSON por idioma. main.jsx elige el idioma antes de cargar
// la app y cambiarlo recarga la pagina: por eso t() tambien vale en constantes de modulo.
const STORAGE_KEY = 'language';
let current = 'es';
let messages = {};
let available = ['es'];

/** `dicts`: { en: { 'texto en español': 'text' } }. El español no tiene archivo: es el del codigo. */
export function startLanguage(dicts) {
  available = ['es', ...Object.keys(dicts)];
  current = pickLanguage(localStorage.getItem(STORAGE_KEY), navigator.languages, available);
  messages = dicts[current] ?? {};
}
export const language = () => current;
export const languages = () => available;
export const saveLanguage = (lang) => localStorage.setItem(STORAGE_KEY, lang);

/** Traduce `text` y pone los valores en sus huecos: t('{n} de {total}', { n, total }). */
export function t(text, values) {
  const out = messages[text] || text;
  return values ? out.replace(/\{(\w+)\}/g, (gap, key) => (key in values ? values[key] : gap)) : out;
}

/** Idioma guardado, o el primero de Windows que exista; quien no lee español entiende mejor el inglés. */
export function pickLanguage(saved, preferred, available) {
  if (available.includes(saved)) return saved;
  return preferred.map((tag) => tag.toLowerCase().split('-')[0]).find((lang) => available.includes(lang)) ?? 'en';
}
