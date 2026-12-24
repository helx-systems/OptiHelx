import { runGamingActionNative, GAMING_SETTINGS } from './gaming.js';
import { runPrivacyActionNative, PRIVACY_SETTINGS } from './privacy.js';
import { runNetworkActionNative } from './network.js';
import { runCleanupActionNative } from './cleanup.js';
import { runRamActionNative } from './ram.js';
import { collectFailures, failureMessage, reportFailure, isCancelled } from './shared.js';
import { t } from '../../locales/i18n.js';

export const STEP_HANDLERS = {
  gaming: runGamingActionNative,
  privacy: runPrivacyActionNative,
  network: runNetworkActionNative,
  cleanup: runCleanupActionNative,
  ram: runRamActionNative,
};

// ═══════════════════════════════════════════════════════
// Motor de Perfiles de Optimización del Sistema (profiles.js)
//
// Permite aplicar presets integrales de configuración en 1 clic
// para escenarios específicos: Gaming, Oficina/Trabajo, Batería y Dev.
// ═══════════════════════════════════════════════════════

export const PROFILES = [
  {
    id: 'gaming',
    get name() { return t('Perfil Gaming / Máximo Rendimiento'); },
    get desc() { return t('Optimiza la latencia de entrada, activa HAGS, suprime diálogos bloqueantes de error y libera memoria para evitar caídas de FPS.'); },
    icon: 'gaming',
    accent: 'var(--color-primary)',
    steps: [
      { module: 'gaming', params: { SETTINGS: 'hags,gamemode,gamedvr,fse,networkThrottle,systemResponsiveness' } },
      { module: 'privacy', params: { SETTINGS: 'dontshowui,loggingdisabled' } },
      { module: 'ram', params: { CLEAN_MODE: 'soft', MIN_RAM_MB: '50', GLOBAL_OPTIMIZE: 'true' } },
    ],
  },
  {
    id: 'work',
    get name() { return t('Perfil Oficina & Productividad'); },
    get desc() { return t('Equilibrio entre rendimiento y estabilidad: asegura la resolución DNS limpia y protege la privacidad de red.'); },
    icon: 'work',
    accent: 'var(--color-success)',
    steps: [
      { module: 'privacy', params: { SETTINGS: 'wifisense,spotlight' } },
      { module: 'network', params: {} },
    ],
  },
  {
    id: 'battery',
    get name() { return t('Perfil Laptop & Ahorro de Batería'); },
    get desc() { return t('Reduce la actividad de fondo innecesaria, suprime telemetría de red y minimiza la escritura continua en disco para extender la autonomía.'); },
    icon: 'battery',
    accent: 'var(--color-warning)',
    steps: [
      { module: 'privacy', params: { SETTINGS: 'wifisense,spotlight,edgepreloading,loggingdisabled' } },
    ],
  },
  {
    id: 'dev',
    get name() { return t('Perfil Desarrollador & Compilación'); },
    get desc() { return t('Purga cachés de compiladores (npm, pip, cargo, uv y otras) y temporales de más de 24 horas, renueva la pila DNS y libera memoria standby retenida.'); },
    icon: 'dev',
    accent: 'var(--color-info, #47bfff)',
    steps: [
      { module: 'cleanup', params: { CLEAN_CATEGORIES: 'devCache,temp' } },
      { module: 'network', params: {} },
      { module: 'ram', params: { CLEAN_MODE: 'soft', MIN_RAM_MB: '50', GLOBAL_OPTIMIZE: 'true' } },
    ],
  },
];

const settingsOf = {
  gaming: (id) => GAMING_SETTINGS.find((s) => s.id === id),
  privacy: (id) => PRIVACY_SETTINGS.find((s) => s.id === id || s.aliases?.includes(id)),
};

/** Escribir en HKLM pide administrador, y las tareas programadas corren sin el. */
export const profileRequiresAdmin = (profile) => profile.steps.some(
  ({ module, params }) => String(params.SETTINGS ?? '').split(',').some((id) => settingsOf[module]?.(id)?.key.startsWith('HKLM')),
);

export function getProfiles() {
  return PROFILES.map((p) => ({
    id: p.id,
    name: p.name,
    desc: p.desc,
    icon: p.icon,
    accent: p.accent,
    stepCount: p.steps.length,
    requiresAdmin: profileRequiresAdmin(p),
  }));
}

export async function applyProfile(profileId, { dryRun = false } = {}, onOutput = () => {}, onProgress = () => {}) {
  const profile = PROFILES.find((p) => p.id === profileId);
  if (!profile) {
    const err = new Error(t('Perfil \'{profileId}\' no encontrado', { profileId }));
    err.statusCode = 404;
    throw err;
  }

  onOutput(t('[PERFIL] Iniciando aplicación del {name} (Modo: {mode})...', { name: profile.name, mode: dryRun ? t('SIMULACIÓN (dryRun)') : t('REAL') }));
  const results = [];
  const total = profile.steps.length;

  for (let i = 0; i < total; i++) {
    if (isCancelled()) {
      onOutput(t('[PERFIL] Cancelado: quedaron {total} módulo(s) sin tocar.', { total: total - i }));
      break;
    }
    const step = profile.steps[i];
    onProgress({ current: i + 1, total, module: step.module, percentage: Math.round(((i + 1) / total) * 100) });
    onOutput(t('[PERFIL] ({i}/{total}) Ejecutando módulo: {module}...', { i: i + 1, total, module: step.module }));
    const envVars = {
      DRY_RUN: dryRun ? 'true' : 'false',
    };

    for (const [k, v] of Object.entries(step.params || {})) {
      const upperKey = k.toUpperCase();
      envVars[upperKey] = Array.isArray(v) ? v.join(',') : String(v);
    }

    try {
      const { result: res, failures } = await collectFailures(
        () => STEP_HANDLERS[step.module](envVars, onOutput),
      );
      results.push({ module: step.module, ok: failures.length === 0, res, ...(failures.length ? { error: failureMessage(failures) } : {}) });
    } catch (err) {
      onOutput(t('[ERROR] Falló el paso {module}: {message}', { module: step.module, message: err.message }));
      reportFailure(t('paso {module}: {message}', { module: step.module, message: err.message }));
      results.push({ module: step.module, ok: false, error: err.message });
    }
  }

  const allOk = results.length > 0 && results.every((r) => r.ok);
  onOutput(t('[PERFIL] Aplicación del {name} finalizada (Estado: {allOk}).', { name: profile.name, allOk: allOk ? t('CORRECTO') : t('CON ERRORES') }));
  return { ok: allOk, profileId, dryRun, results };
}
