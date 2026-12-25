// Ajustes que OptiHelx aplico y ya no estan como los dejo: Windows restablece algunos al
// actualizarse. Leer no cambia nada; volver a aplicar pasa por la accion de cada modulo.
import { isCancelled, readChanges, readRegPrevious, spawnCapture, writeChanges } from './shared.js';
import { listAllChanges } from './changes.js';
import { PRIVACY_SETTINGS, runPrivacyActionNative } from './privacy.js';
import { GAMING_SETTINGS, runGamingActionNative } from './gaming.js';
import { SEARCH_SETTINGS, runSearchIndexActionNative } from './searchindex.js';
import { parseScQc, runServicesActionNative, startTypeOf } from './services.js';
import { runOemDebloatActionNative } from './oemdebloat.js';
import { t } from '../../locales/i18n.js';

const ACTIONS = {
  privacy: runPrivacyActionNative,
  gaming: runGamingActionNative,
  searchindex: runSearchIndexActionNative,
  services: runServicesActionNative,
  oemdebloat: runOemDebloatActionNative,
};

// Por destino y no por modulo: los modulos retirados anotaron ajustes que hoy aplica privacidad.
const REGISTRY = new Map(Object.entries({ privacy: PRIVACY_SETTINGS, gaming: GAMING_SETTINGS, searchindex: SEARCH_SETTINGS })
  .flatMap(([module, settings]) => settings.map((s) => [`${s.key}\\${s.value}`.toUpperCase(), { module, setting: s, wanted: s.safeValue ?? s.optimizedValue }])));

const isService = (c) => (c.module === 'services' || c.module === 'oemdebloat') && ['disabled', 'demand'].includes(c.newValue);
const serviceOf = (c) => String(c.target).replace(/^Service\\/, '');
const when = (c) => [c.at, c.undoneAt].filter(Boolean).sort().at(-1) ?? '';

/** Lo ultimo que se hizo con cada ajuste, desde OptiHelx: aplicarlo o deshacerlo. */
function lastRows() {
  const last = new Map();
  for (const c of listAllChanges().changes.reverse()) { // mas viejo primero: en un empate gana el ultimo
    const target = isService(c) ? serviceOf(c).toUpperCase() : String(c.target).toUpperCase();
    if (!isService(c) && !REGISTRY.has(target)) continue;
    if (!last.has(target) || when(c) >= when(last.get(target))) last.set(target, c);
  }
  return [...last].filter(([target, c]) => !c.undoneAt && !c.unconfirmed && !c.keptAt
    // Una version anterior pudo aplicar otro valor: volver a aplicar no lo repetiria.
    && (isService(c) || c.newValue === REGISTRY.get(target).wanted));
}

async function readService(name) {
  const r = await spawnCapture('sc.exe', ['qc', name]);
  if (r.code === 1060) return { gone: true };
  const info = r.code === 0 ? parseScQc(r.stdout) : null;
  return info ? { ok: true, value: startTypeOf(info) } : { ok: false };
}

/** `current` null: el valor ya no existe. `unread`: cuantos no se pudieron leer, y por eso no se sabe. */
export async function findDrift() {
  const items = [];
  let unread = 0;
  for (const [target, c] of lastRows()) {
    const { module, setting } = isService(c) ? { module: c.module, setting: { id: serviceOf(c), name: serviceOf(c) } } : REGISTRY.get(target);
    const now = isService(c) ? await readService(setting.id) : await readRegPrevious(setting.key, setting.value, setting.type);
    if (now.gone) continue;
    if (!now.ok) unread++;
    else if (now.value !== c.newValue) {
      items.push({ key: `${c.module}:${c.id}`, module, setting: setting.id, name: setting.name, expected: c.newValue, current: now.value, at: c.at });
    }
  }
  return { items, unread };
}

/** `items` sale de findDrift: lo que se escribe lo decide cada modulo, no la peticion. */
export async function reapply(items, dryRun, onOutput, onProgress) {
  for (const [i, { module, setting, expected }] of items.entries()) {
    if (isCancelled()) break;
    onProgress({ current: i + 1, total: items.length, module });
    await ACTIONS[module]({ ITEMS: setting, MODE: expected === 'disabled' ? 'disable' : '', DRY_RUN: String(dryRun) }, onOutput);
  }
}

/** La persona prefiere como esta ahora: deja de avisarse. La fila conserva lo que paso. */
export function keepAsIs(module, id) {
  const journal = readChanges(module);
  const change = journal.find((c) => c.id === id);
  if (!change) throw Object.assign(new Error(t('Ese cambio no existe')), { statusCode: 404 });
  change.keptAt = new Date().toISOString();
  writeChanges(module, journal);
}
