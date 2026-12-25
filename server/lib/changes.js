import { existsSync } from 'fs';
import { rename } from 'fs/promises';
import {
  applying, journalModules, spawnCapture, readChanges, writeChanges, damagedJournals, errText,
} from './shared.js';
import { NO_VALUE, defaultRow, isAllowedContextLocation } from './contextmenu.js';
import { RUN_KEY, isStartupShortcut, setDisabledRegistryEntry } from './startup.js';
import { translateChange } from './language.js';
import { t } from '../../locales/i18n.js';

/**
 * Deshacer un cambio aplicado.
 *
 * Solo se puede revertir lo que guardo su valor anterior. Lo demas (un archivo
 * borrado, una app desinstalada, un proceso terminado) se anota como
 * irreversible en el diario y no ofrece boton, en vez de fingir que se puede.
 *
 * Cada revert usa el MISMO binario que aplico el cambio, con el valor que la
 * fila del diario copio en su momento. Nada se recalcula leyendo el sistema:
 * la fila dice como estaba ese dia y eso es lo que se restaura.
 */
// Donde han escrito sus ajustes esta version y las anteriores.
const SETTING_KEYS = [
  'HKCU\\Software\\Microsoft\\GameBar', 'HKCU\\System\\GameConfigStore',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\AdvertisingInfo',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\webcam',
  'HKCU\\Software\\Policies\\Microsoft\\Windows\\CloudContent',
  'HKLM\\Software\\Microsoft\\WcmSvc\\wifinetworkmanager\\config',
  'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile',
  'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\DataCollection',
  'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Privacy',
  'HKLM\\Software\\Microsoft\\Windows\\Windows Error Reporting',
  'HKLM\\Software\\Policies\\Microsoft\\Edge',
  'HKLM\\Software\\Policies\\Microsoft\\Windows\\System',
  'HKLM\\Software\\Policies\\Microsoft\\Windows\\Windows Search',
  'HKLM\\System\\CurrentControlSet\\Control\\GraphicsDrivers',
  'HKLM\\System\\CurrentControlSet\\Control\\Session Manager\\Memory Management',
  'HKLM\\System\\CurrentControlSet\\Services\\NlaSvc\\Parameters\\Internet',
].map((key) => key.toUpperCase());

/** El diario es un archivo del usuario: con la app elevada, deshacer solo escribe donde escribe el modulo. */
function isOwnTarget(module, { target, previousValue }) {
  const [key] = splitRegTarget(target);
  if (module === 'contextmenu') return isAllowedContextLocation(key);
  if (module === 'startup') {
    if (/^HK/i.test(target)) return RUN_KEY.test(key);
    return !/\.lnk$/i.test(previousValue ?? '') || [target, previousValue].every(isStartupShortcut);
  }
  return !/^HK/i.test(target) || SETTING_KEYS.includes(key.toUpperCase());
}

const REVERTERS = {
  async services(change) {
    // Las filas de "Detener servicio" guardan su estado, no un tipo de inicio.
    if (change.previousValue === 'Running') {
      const r = await spawnCapture('sc.exe', ['start', change.target]);
      if (r.code === 1058) return { ok: false, detail: t('el servicio está deshabilitado; primero deshaz el cambio de su tipo de inicio') };
      return { ok: r.code === 0 || r.code === 1056, detail: errText(r) }; // 1056: ya estaba en marcha
    }
    // previousValue es 'auto' | 'delayed-auto' | 'demand' | 'disabled', tal como lo acepta sc.
    const r = await spawnCapture('sc.exe', ['config', change.target, 'start=', change.previousValue]);
    return { ok: r.code === 0, detail: r.code === 0 ? null : errText(r) };
  },

  async privacy(change) {
    const [key, valueName] = splitRegTarget(change.target);
    if (change.previousValue === null || change.previousValue === undefined) {
      // No existia antes: borrar el valor es la restauracion correcta.
      return deleteValue(change, key, ['/v', valueName]);
    }
    const r = await spawnCapture('reg', [
      'add', key, '/v', valueName, '/t', change.valueType || 'REG_DWORD',
      '/d', String(change.previousValue), '/f',
    ]);
    return { ok: r.code === 0, detail: r.code === 0 ? null : errText(r) };
  },

  async gaming(change) {
    return REVERTERS.privacy(change);
  },

  async contextmenu(change) {
    // La fila nombra "(Default)" al valor predeterminado; para reg es /ve.
    const [key] = splitRegTarget(change.target);
    // Las filas viejas guardaron ese aviso como si fuera el valor anterior.
    if (change.previousValue === null || NO_VALUE.test(change.previousValue)) return deleteValue(change, key, ['/ve']);
    const r = await spawnCapture('reg', ['add', key, '/ve', '/t', change.valueType || 'REG_SZ', '/d', change.previousValue, '/f']);
    return { ok: r.code === 0, detail: r.code === 0 ? null : errText(r) };
  },

  async smartdisk(change) {
    const r = await spawnCapture('fsutil', ['behavior', 'set', 'DisableDeleteNotify', change.previousValue]);
    return { ok: r.code === 0, detail: r.code === 0 ? null : errText(r) };
  },

  async searchindex(change) {
    return REVERTERS.privacy(change);
  },

  async oemdebloat(change) {
    const serviceName = String(change.target || '').replace(/^Service\\/, '');
    const prev = change.previousValue || 'demand';
    const r = await spawnCapture('sc.exe', ['config', serviceName, 'start=', prev]);
    return { ok: r.code === 0, detail: r.code === 0 ? null : errText(r) };
  },

  async networkprivacy(change) {
    return REVERTERS.privacy(change);
  },

  async pagefile(change) {
    return REVERTERS.privacy(change);
  },

  async werfault(change) {
    return REVERTERS.privacy(change);
  },

  async timers(change) {
    const param = change.target.replace(/^BCD\\\{current\}\\/, '');
    const r = await spawnCapture('bcdedit', change.previousValue === null
      ? ['/deletevalue', param]
      : ['/set', param, change.previousValue]);
    return { ok: r.code === 0, detail: r.code === 0 ? null : errText(r) };
  },

  async power(change) {
    if (!change.previousValue) return { ok: false, detail: t('No hay esquema de energía anterior registrado') };
    const r = await spawnCapture('powercfg', ['/setactive', change.previousValue]);
    return { ok: r.code === 0, detail: r.code === 0 ? null : errText(r) };
  },

  async startup(change) {
    // Tarea programada: el previousValue es su estado anterior.
    if (change.previousValue === 'Disabled' || change.newValue === 'Disabled') {
      const flag = change.newValue === 'Disabled' ? '/Enable' : '/Disable';
      const r = await spawnCapture('schtasks', ['/Change', '/TN', change.target, flag]);
      return { ok: r.code === 0, detail: r.code === 0 ? null : errText(r) };
    }
    // Acceso directo: se movio de previousValue a target, se vuelve a mover.
    if (!/^HK/i.test(change.target) && String(change.previousValue || '').toLowerCase().endsWith('.lnk')) {
      try {
        await rename(change.target, change.previousValue);
        return { ok: true, detail: null };
      } catch (err) {
        if (change.unconfirmed && !existsSync(change.target) && existsSync(change.previousValue)) return { ok: true, detail: null };
        return { ok: false, detail: err.message };
      }
    }
    const [key, valueName] = splitRegTarget(change.target);
    if (change.previousValue === null) {
      // Se habia reactivado: se quita otra vez y vuelve a la lista de deshabilitados.
      // El tipo se lee antes de borrar porque las filas viejas no lo guardaron.
      const current = await spawnCapture('reg', ['query', key, '/v', valueName]);
      if (change.unconfirmed && current.code !== 0 && await isAbsent(key, valueName)) return { ok: true, detail: null };
      // La accion lo nombra; el del registro puede ser el que dejo un deshacer de la 1.6.0.
      const valueType = change.action?.match(/\((REG_[A-Z_]+)\)$/)?.[1] || current.stdout.match(/\s{2,}(REG_[A-Z_]+)\s{2,}/)?.[1] || change.valueType || 'REG_SZ';
      const r = await spawnCapture('reg', ['delete', key, '/v', valueName, '/f']);
      if (r.code !== 0) return { ok: false, detail: errText(r) };
      setDisabledRegistryEntry(key, valueName, { name: valueName, command: change.newValue, valueType, keyPath: key, source: key });
      return { ok: true, detail: null };
    }
    // Entrada de registro: se restaura con su tipo original.
    const r = await spawnCapture('reg', [
      'add', key, '/v', valueName, '/t', change.valueType || 'REG_SZ',
      '/d', String(change.previousValue), '/f',
    ]);
    if (r.code !== 0) return { ok: false, detail: errText(r) };
    setDisabledRegistryEntry(key, valueName, null);
    return { ok: true, detail: null };
  },
};

// El bloqueo de anuncios escribia el archivo hosts con un permiso y un script que ya no existen.
const adblockNote = () => t('El bloqueo de anuncios se retiró de la app. Para quitarlo, abre el archivo hosts como administrador y borra lo que hay entre las dos líneas "OPTIMIZADOR ADBLOCK".');

/** Que `reg` no lo lea puede ser falta de permiso: solo no existe si lo que lo contiene se lee y no esta. */
async function isAbsent(key, valueName) {
  const r = await spawnCapture('reg', ['query', key, ...(valueName ? [] : ['/ve'])]);
  if (r.code !== 0) return isKeyMissing(key);
  if (!valueName) return NO_VALUE.test(defaultRow(r.stdout)[2]?.trim() ?? '');
  return !r.stdout.split(/\r?\n/).some((line) => line.trim().toLowerCase().startsWith(`${valueName}    REG_`.toLowerCase()));
}

async function isKeyMissing(key) {
  const [parent, name] = splitRegTarget(key);
  if (!name) return false;
  const r = await spawnCapture('reg', ['query', parent]);
  if (r.code !== 0) return isKeyMissing(parent);
  return !r.stdout.split(/\r?\n/).some((line) => line.trim().toLowerCase().endsWith(`\\${name}`.toLowerCase()));
}

/** Quita un valor que antes no existia. Si el cambio quedo a la mitad y no llego a escribirlo, ya esta como antes. */
async function deleteValue(change, key, which) {
  const r = await spawnCapture('reg', ['delete', key, ...which, '/f']);
  if (r.code === 0) return { ok: true, detail: null };
  if (change.unconfirmed && await isAbsent(key, which[1])) return { ok: true, detail: null };
  return { ok: false, detail: errText(r) };
}

/** `HKLM\Ruta\Larga\NombreDelValor` → [clave, nombre]. */
function splitRegTarget(target) {
  const s = String(target);
  const i = s.lastIndexOf('\\');
  if (i === -1) return [s, ''];
  return [s.slice(0, i), s.slice(i + 1)];
}

/** Todos los diarios, mas reciente primero, y los modulos con un diario danado. */
export function listAllChanges() {
  const changes = [];
  const unreadable = [];
  for (const key of journalModules()) {
    let damaged = damagedJournals(key).length > 0;
    try {
      changes.push(...readChanges(key).map((c) => ({
        ...c,
        action: translateChange(c),
        ...(undoneInVain(c) && { undoneAt: undefined }),
        reversible: c.reversible && !!REVERTERS[key],
        ...(c.unconfirmed && !applying.has(`${key}:${c.id}`) && { detail: t('Se cortó a la mitad y no se sabe si llegó a aplicarse. Deshacer lo deja como estaba.') }),
        ...(key === 'adblock' && { detail: adblockNote() }),
      })));
    } catch (err) {
      if (!err.damagedJournal) console.warn(`Diario de ${key}: ${err.message}`);
      damaged = true;
    }
    if (damaged) unreadable.push(key);
  }
  changes.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { changes, unreadable };
}

/**
 * Hasta la 1.6.0, deshacer estos dos cambios escribia otra cosa y los marcaba igual. Siguen
 * sin revertir, asi que se ofrecen de nuevo. Los que deshace esta version llevan `undoVersion`.
 */
const undoneInVain = (c) => !!c.undoneAt && !c.undoVersion
  && (c.module === 'contextmenu' || (c.module === 'startup' && c.previousValue === null));

/** El cambio, si se puede deshacer; si no, lanza con el motivo. */
export function findUndoable(moduleKey, id) {
  const reject = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }); };
  const change = readChanges(moduleKey).find((c) => c.id === id);
  if (!change) reject(404, t('Ese cambio no existe'));
  if (change.undoneAt && !undoneInVain(change)) reject(409, t('Ese cambio ya se deshizo'));
  if (!change.reversible) reject(400, t('Ese cambio no se puede deshacer: no se guardo un valor anterior'));
  // Filas anotadas por una version que leia mal los acentos: escribirlas romperia la ruta.
  if ([change.target, change.previousValue, change.newValue].some((v) => String(v ?? '').includes('\uFFFD'))) {
    reject(400, t('Ese cambio no se puede deshacer: el valor anterior no se leyo con exactitud'));
  }
  if (!REVERTERS[moduleKey]) reject(400, t('El modulo {moduleKey} no soporta deshacer', { moduleKey }));
  return change;
}

export async function undoChange(moduleKey, id) {
  const change = findUndoable(moduleKey, id);
  if (!isOwnTarget(moduleKey, change)) throw new Error(t('No se pudo deshacer: {detail}', { detail: t('OptiHelx no escribe en esa ubicación') }));
  const result = await REVERTERS[moduleKey](change);
  if (!result.ok) throw new Error(t('No se pudo deshacer: {detail}', { detail: result.detail || t('error desconocido') }));

  // Re-leer el diario fresco por si hubo escrituras concurrentes durante el revert
  const freshJournal = readChanges(moduleKey);
  const freshChange = freshJournal.find((c) => c.id === id) || change;
  freshChange.undoneAt = new Date().toISOString();
  freshChange.undoVersion = 2;
  delete freshChange.unconfirmed;
  writeChanges(moduleKey, freshJournal);
  return freshChange;
}
