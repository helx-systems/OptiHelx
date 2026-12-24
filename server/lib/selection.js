import { loadItems } from './shared.js';
import { t } from '../../locales/i18n.js';

const by = (field) => (items) => items.map((i) => i[field]);

// De donde salen los identificadores validos de cada campo. Los modulos que faltan
// aca eligen de una tabla fija de su codigo o vuelven a buscar cada elemento.
const OFFERED = {
  updates: { PACKAGES: by('id'), ITEMS: by('id') },
  apps: { OPTIMIZE_APPS: by('id') },
  services: { OPTIMIZE_SERVICES: by('name') },
  oemdebloat: { OPTIMIZE_SERVICES: by('serviceName') },
  contextmenu: { HANDLERS: (items) => items.filter((i) => !i.isSystem).map((i) => i.regPath) },
  power: { PLAN_GUID: by('guid') },
  devspace: { BUILDS: (items) => items.builds.map((b) => b.path) },
  ram: {
    OPTIMIZE_PROCESSES: (items) => items.known.map((p) => p.pid),
    UNKNOWN_PROCESSES: (items) => items.unknown.map((p) => p.pid),
    RISKY_PROCESSES: (items) => items.risky.map((p) => p.pid),
  },
};

/**
 * Rechaza lo que el ultimo escaneo no ofrecio. Un nombre bien formado no alcanza:
 * `WinDefend` o la direccion de un paquete tambien lo son.
 */
export function assertOffered(module, envVars) {
  for (const [field, offered] of Object.entries(OFFERED[module] ?? {})) {
    if (!envVars[field]) continue;
    const items = loadItems(module);
    const reject = (message) => { throw Object.assign(new Error(message), { statusCode: 400 }); };
    if (!items) reject(t('Escanea el módulo antes de aplicar cambios'));
    const valid = new Set(offered(items).map((id) => String(id).toLowerCase()));
    const foreign = (Array.isArray(envVars[field]) ? envVars[field] : envVars[field].split(',')).map((id) => id.trim()).filter((id) => !valid.has(id.toLowerCase()));
    if (foreign.length) reject(t('No está en el último escaneo: {foreign}. Vuelve a escanear el módulo.', { foreign: foreign.slice(0, 3).join(', ') }));
  }
}
