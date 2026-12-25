import {
  spawnCapture, makeLogger, makeGuard, prepareReport, finishReport, errText, reportFailure, isInexact, inexactReason, exactRegistryValue,
} from './shared.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Gestor de Extensiones de Menú Contextual (Clic Derecho)
//
// Audita handlers registrados en el Explorador de Windows.
// Permite deshabilitar extensiones de terceros que ralentizan
// la apertura del menú de clic derecho.
// ═══════════════════════════════════════════════════════

const CONTEXT_LOCATIONS = [
  { key: 'HKCR\\*\\shellex\\ContextMenuHandlers', get target() { return t('Archivos generales'); } },
  { key: 'HKCR\\Directory\\shellex\\ContextMenuHandlers', get target() { return t('Carpetas'); } },
  { key: 'HKCR\\Directory\\Background\\shellex\\ContextMenuHandlers', get target() { return t('Fondo del Explorador/Escritorio'); } },
  { key: 'HKCR\\Drive\\shellex\\ContextMenuHandlers', get target() { return t('Unidades de disco'); } },
];

const MICROSOFT_BUILTINS = new Set([
  'workfolders',
  'sharing',
  'modernsharing',
  'epp',
  'wshopenwith',
  '{a2a9545d-a0c2-42b4-9708-a0b2badd77c8}',
  '{90aa3a4e-1cba-4233-b8bb-535773d48449}', // anclar a la barra de tareas
  '{a470f8cf-a1e8-4f65-8335-227475aa5c46}', // cifrado
  '{09799afb-ad67-11d1-abcd-00c04fc30936}', // Abrir con
  '{d969a300-e7ff-11d0-a93b-00a0c90f2719}', // Nuevo
  '{596ab062-b4d2-4215-9f74-e9109b0a8153}', // versiones anteriores
  '{2854f705-3548-414c-a113-93e27c808c85}', // discos cifrados
  '{d6791a63-e7e2-4fee-bf52-5ded8e86e9b8}', // dispositivos portatiles
  '{fbeb8a05-beee-4442-804e-409d6c4515e9}', // grabar en disco
  'briefcase',
  'offline files',
  'pin to start',
]);

export function isMicrosoftHandler(name, clsid = '') {
  const n = (name || '').toLowerCase().trim();
  const c = (clsid || '').toLowerCase().trim();
  return MICROSOFT_BUILTINS.has(n) || MICROSOFT_BUILTINS.has(c);
}

export function parseRegKeys(stdout) {
  if (!stdout || typeof stdout !== 'string') return [];
  const lines = stdout.trim().split(/\r?\n/);
  return lines
    .map((l) => l.trim())
    .filter((l) => l.startsWith('HKEY_') || l.startsWith('HKCR\\'));
}

export async function runContextMenuScanNative(onOutput) {
  const paths = prepareReport('contextmenu');
  const { today, reportPath } = paths;

  onOutput(t('Escaneando handlers del menú contextual del Explorador de Windows...'));
  const items = [];
  let read = 0;
  let failed = false;

  for (const loc of CONTEXT_LOCATIONS) {
    const r = await spawnCapture('reg', ['query', loc.key], 5000);
    // 1 es "la clave no existe"; cualquier otro codigo, o ninguna leida, es no saber.
    if (r.code !== 0) { failed ||= r.code !== 1; continue; }
    read++;

    const subkeys = parseRegKeys(r.stdout);
    for (const sub of subkeys) {
      const parts = sub.split('\\');
      const name = parts[parts.length - 1];
      if (!name) continue;

      // Consultar el valor por defecto (CLSID o descripción)
      const q = await spawnCapture('reg', ['query', sub, '/ve'], 3000);
      let clsid = '';
      if (q.code === 0 && q.stdout) {
        clsid = defaultRow(q.stdout)[2]?.trim() ?? '';
      }

      const isSystem = isMicrosoftHandler(name, clsid);
      const isBlocked = clsid.startsWith('-') || name.startsWith('_disabled') || clsid === '-';

      items.push({
        id: `${loc.key}\\${name}`,
        name,
        location: loc.target,
        regPath: sub,
        clsid,
        isSystem,
        isBlocked,
        recommendedDisable: !isSystem && !isBlocked,
      });
    }
  }

  const unread = failed || read === 0;
  const none = unread && items.length === 0;

  const thirdPartyCount = items.filter((i) => !i.isSystem).length;
  const activeThirdParty = items.filter((i) => !i.isSystem && !i.isBlocked).length;

  const lines = [
    t('# Reporte de Menú Contextual (Clic Derecho) - {today}', { today }), '',
    t('## Handlers Detectados ({none})', { none: none ? t('sin datos') : t('{items} totales', { items: items.length }) }), '',
    ...(unread ? [t('- **Sin datos**: no se pudo leer todo el registro; esta lista no está completa.')] : []),
    t('- **Extensiones de Terceros**: {none}', { none: none ? t('sin datos') : t('{thirdPartyCount} ({activeThirdParty} activas)', { thirdPartyCount, activeThirdParty }) }),
    t('- **Extensiones del Sistema**: {none}', { none: none ? t('sin datos') : items.length - thirdPartyCount }),
    '',
    t('## Lista de Extensiones de Terceros'), '',
  ];

  lines.push('```');
  items
    .filter((i) => !i.isSystem)
    .forEach((item, idx) => {
      const status = item.isBlocked ? t('[DESACTIVADO]') : t('[ACTIVO]');
      lines.push(`[${idx + 1}] ${status} ${item.name} (${item.location}) -> ${item.clsid || t('Sin CLSID')}`);
    });
  lines.push('```');
  lines.push('');

  finishReport(paths, lines, {
    date: today,
    reportPath,
    totalHandlers: items.length,
    thirdPartyCount,
    activeThirdParty,
    error: unread,
  }, onOutput, items);
}

/** [, tipo, valor] del predeterminado. La clave, que va en otra fila sin sangria, puede llevar cualquier texto. */
export const defaultRow = (stdout) => stdout.match(/^ +\S.*? {2,}(REG_[A-Z_]+)(?: +(.*))?$/m) ?? [];

export function isAllowedContextLocation(targetKey) {
  if (!targetKey || typeof targetKey !== 'string') return false;
  const normalized = targetKey.toUpperCase().replace(/^HKEY_CLASSES_ROOT\\/, 'HKCR\\');
  return CONTEXT_LOCATIONS.some((loc) => normalized.startsWith(loc.key.toUpperCase() + '\\'));
}

/** El "(value not set)" de `reg query /ve`, que no es un valor. */
export const NO_VALUE = /^\(.*\)$/;

export async function runContextMenuActionNative(envVars, onOutput, onProgress) {
  const writeLog = makeLogger('contextmenu', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const guard = makeGuard('contextmenu', { dryRun, writeLog });

  const asked = envVars.HANDLERS || envVars.ITEMS || '';
  const rawTargets = (Array.isArray(asked) ? asked : String(asked).split(',')).map((s) => String(s).trim()).filter(Boolean);

  if (rawTargets.length === 0) {
    const err = new Error(t('No se seleccionó ningún handler para deshabilitar.'));
    err.statusCode = 400;
    throw err;
  }

  writeLog(t('Iniciando optimización del menú contextual (Modo: {mode})...', { mode: dryRun ? t('SIMULACIÓN') : t('APLICAR') }));

  for (let i = 0; i < rawTargets.length; i++) {
    const targetKey = rawTargets[i];
    if (onProgress) onProgress(Math.round(((i + 1) / rawTargets.length) * 100));

    if (!isAllowedContextLocation(targetKey)) {
      writeLog(t('- {targetKey}: Ubicación no permitida. Solo se pueden modificar extensiones de menú contextual.', { targetKey }));
      continue;
    }

    // Leer el valor actual
    const check = await spawnCapture('reg', ['query', targetKey, '/ve']);
    if (check.code !== 0) {
      // Escribir sin conocer el valor actual lo perdia: no habia con que deshacer.
      if (!dryRun) reportFailure(t('Leer {name}', { name: targetKey }));
      writeLog(t('- {targetKey}: no se pudo leer su valor actual; no se toca.', { targetKey }));
      continue;
    }
    const [, type = 'REG_SZ', value = ''] = defaultRow(check.stdout);
    // Sin valor predeterminado, reg imprime un aviso entre parentesis en su idioma.
    const shown = NO_VALUE.test(value.trim()) ? '' : value;
    const currentClsid = isInexact(shown) ? await exactRegistryValue(targetKey, '') : shown;

    if (isMicrosoftHandler(targetKey.split('\\').pop(), (currentClsid ?? '').trim())) {
      writeLog(t('- {targetKey}: Es parte de Windows; no se toca.', { targetKey }));
      continue;
    }

    if (currentClsid && (currentClsid.startsWith('-') || currentClsid === '-')) {
      writeLog(t('- {targetKey}: Ya está deshabilitado.', { targetKey }));
      continue;
    }

    // De otro tipo, deshacer no lo devolveria igual.
    if (type !== 'REG_SZ' || currentClsid === null) {
      if (!dryRun) reportFailure(`${targetKey}: ${inexactReason()}`);
      writeLog(t('- {targetKey}: {reason}; no se toca.', { targetKey, reason: inexactReason() }));
      continue;
    }

    const disabledClsid = currentClsid ? `-${currentClsid}` : '-disabled';
    const result = await guard(
      t('Deshabilitar handler de menú: {targetKey}', { targetKey }),
      () => spawnCapture('reg', ['add', targetKey, '/ve', '/t', 'REG_SZ', '/d', disabledClsid, '/f']),
      {
        target: `${targetKey}\\(Default)`,
        valueType: 'REG_SZ',
        newValue: disabledClsid,
        previousValue: currentClsid || null,
      },
    );

    if (result.simulated) continue;
    if (result.ok) {
      writeLog(t('- {targetKey}: Deshabilitado correctamente.', { targetKey }));
    } else {
      writeLog(t('- Error deshabilitando {targetKey}: {error}', { targetKey, error: errText(result) }));
    }
  }

  writeLog(t('Optimización del menú contextual finalizada.'));
}
