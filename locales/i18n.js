// Idiomas de la interfaz y del servidor. El texto en español es la clave: t('Escanear módulo').
// Cada idioma es un JSON de esta carpeta; lo que le falte se ve en español. Agregar uno es agregar el archivo.
let current = 'es';
let messages = {};

export const setLanguage = (lang, dict = {}) => { current = lang; messages = dict; };
export const language = () => current;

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
