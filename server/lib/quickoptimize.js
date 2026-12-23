// Decisiones de "Optimizar Todo", separadas de la ruta para probarlas sin servidor.
import { PRIVACY_SETTINGS } from './privacy.js';
import { failureMessage } from './shared.js';
import { QUICK_PRIVACY_EXCLUDED } from './healthscore.js';

// Un clic sin confirmacion: ni la Papelera (irreversible) ni apagar dispositivos.
export function quickOptimizeEnv(module, dryRun) {
  const env = { DRY_RUN: dryRun ? 'true' : 'false' };
  if (module === 'cleanup') env.CLEAN_CATEGORIES = 'temp,cache';
  else if (module === 'ram') { env.GLOBAL_OPTIMIZE = 'true'; env.CLEAN_MODE = 'soft'; }
  else if (module === 'privacy') {
    env.OPTIMIZE_PRIVACY = PRIVACY_SETTINGS.map((s) => s.id)
      .filter((id) => !QUICK_PRIVACY_EXCLUDED.includes(id)).join(',');
  }
  else if (module === 'gaming') env.SETTINGS = 'hags,gamemode,gamedvr,fse,networkThrottle,systemResponsiveness';
  return env;
}

export function quickFixResult({ id, module }, failures, logs) {
  return failures.length
    ? { id, module, success: false, error: failureMessage(failures), logs }
    : { id, module, success: true, logs };
}
