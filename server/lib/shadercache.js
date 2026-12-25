import fs from 'node:fs/promises';
import path from 'node:path';
import {
  makeLogger, makeGuard, prepareReport, finishReport, isCancelled, reportFailure,
} from './shared.js';
import { isSafeToEmpty } from './cleanup.js';
import { language, t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Limpiador y Optimizador de Caché de Shaders GPU (shadercache)
//
// Detecta y purga de forma segura las cachés de compilación
// de sombreadores de DirectX, NVIDIA, AMD e Intel para
// recuperar espacio en disco y mitigar micro-stuttering.
// ═══════════════════════════════════════════════════════

export function getShaderTargets() {
  const localApp = process.env.LOCALAPPDATA || '';
  const appData = process.env.APPDATA || '';

  return [
    {
      id: 'directx',
      vendor: 'DirectX',
      name: t('Caché D3D de DirectX'),
      path: path.join(localApp, 'D3DSCache'),
      desc: t('Caché central de sombreadores compilados de la API Microsoft Direct3D.'),
    },
    {
      id: 'nvidia_dxcache',
      vendor: 'NVIDIA',
      name: t('Caché DX de NVIDIA'),
      path: path.join(localApp, 'NVIDIA', 'DXCache'),
      desc: t('Sombreadores DirectX precompilados por controladores GeForce/RTX.'),
    },
    {
      id: 'nvidia_glcache',
      vendor: 'NVIDIA',
      name: t('Caché OpenGL de NVIDIA'),
      path: path.join(localApp, 'NVIDIA', 'GLCache'),
      desc: t('Caché de sombreadores OpenGL y Vulkan de NVIDIA.'),
    },
    {
      id: 'nvidia_computecache',
      vendor: 'NVIDIA',
      name: t('Caché Compute / CUDA de NVIDIA'),
      path: path.join(appData, 'NVIDIA', 'ComputeCache'),
      desc: t('Caché de cómputo GPU y aprendizaje acelerado CUDA.'),
    },
    {
      id: 'amd_dxccache',
      vendor: 'AMD',
      name: t('Caché Dxc de AMD Radeon'),
      path: path.join(localApp, 'AMD', 'DxcCache'),
      desc: t('Sombreadores compilados por el controlador gráfico AMD Adrenalin.'),
    },
    {
      id: 'amd_dxcache',
      vendor: 'AMD',
      name: t('Caché DX de AMD Radeon'),
      path: path.join(localApp, 'AMD', 'DxCache'),
      desc: t('Archivos temporales de DirectX generados por GPUs Radeon.'),
    },
    {
      id: 'intel_shadercache',
      vendor: 'Intel',
      name: t('Caché de Gráficos Intel Arc / Iris'),
      path: path.join(localApp, 'Intel', 'ShaderCache'),
      desc: t('Sombreadores compilados por GPUs integradas y dedicadas Intel.'),
    },
  ];
}

export async function inspectDirectory(dirPath) {
  try {
    const stat = await fs.stat(dirPath);
    if (!stat.isDirectory()) return { exists: false, count: 0, bytes: 0 };
    await fs.readdir(dirPath);
  } catch (err) {
    return { exists: false, count: 0, bytes: 0, unreadable: err.code !== 'ENOENT' };
  }

  let count = 0;
  let bytes = 0;

  async function walk(current) {
    try {
      const entries = await fs.readdir(current, { withFileTypes: true });
      for (const entry of entries) {
        if (isCancelled()) return;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile()) {
          count++;
          try {
            const st = await fs.stat(full);
            bytes += st.size;
          } catch {}
        }
      }
    } catch {}
  }

  await walk(dirPath);
  return { exists: true, count, bytes };
}

export async function deleteDirectoryContents(dirPath, isDryRun, log) {
  try {
    if (!(await isSafeToEmpty(dirPath, await fs.realpath(dirPath)))) return { ok: false, deletedCount: 0, deletedBytes: 0, errors: 1 };
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    let deletedCount = 0;
    let deletedBytes = 0;
    let errors = 0;

    for (const entry of entries) {
      if (isCancelled()) break;
      const full = path.join(dirPath, entry.name);
      try {
        let size = 0;
        let count = 1;

        if (entry.isDirectory()) {
          const subInfo = await inspectDirectory(full);
          size = subInfo.bytes;
          count = Math.max(1, subInfo.count);
        } else {
          const st = await fs.stat(full);
          size = st.size;
        }

        if (isCancelled()) break;
        if (!isDryRun) {
          await fs.rm(full, { recursive: true, force: true });
        }
        deletedCount += count;
        deletedBytes += size;
      } catch (err) {
        errors++;
        log(t('  [Aviso] Archivo o directorio en uso o protegido: {name}', { name: entry.name }));
      }
    }
    // Los archivos en uso se avisan arriba; si no se pudo borrar ninguno, no es un exito.
    return { ok: errors === 0 || deletedCount > 0, deletedCount, deletedBytes, errors };
  } catch (err) {
    return { ok: false, deletedCount: 0, deletedBytes: 0, errors: err.code === 'ENOENT' ? 0 : 1 };
  }
}

export async function runShaderCacheScanNative(onOutput, onProgress) {
  const paths = prepareReport('shadercache');
  const { reportPath, today } = paths;
  const log = makeLogger('shadercache', onOutput);
  log(t('Iniciando exploración de carpetas de caché de sombreadores GPU...'));
  if (onProgress) onProgress({ percent: 15, message: t('Localizando directorios de sombreadores...') });

  const targets = getShaderTargets();
  const results = [];
  let totalBytes = 0;
  let totalFiles = 0;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    const percent = 20 + Math.round((i / targets.length) * 70);
    if (onProgress) onProgress({ percent, message: t('Analizando {name}...', { name: target.name }) });

    const info = await inspectDirectory(target.path);
    const sizeMB = (info.bytes / (1024 * 1024)).toFixed(2);
    totalBytes += info.bytes;
    totalFiles += info.count;

    results.push({
      ...target,
      exists: info.exists,
      files: info.count,
      bytes: info.bytes,
      sizeMB,
    });

    if (info.exists && info.count > 0) {
      log(t('  Encontrado: {name} ({count} archivos, {sizeMB} MB)', { name: target.name, count: info.count, sizeMB }));
    }
  }

  const totalMB = (totalBytes / (1024 * 1024)).toFixed(2);
  log(t('Exploración completada. Espacio ocupado en shaders: {totalMB} MB en {totalFiles} archivos.', { totalMB, totalFiles }));

  const lines = [
    t('# Diagnóstico de Caché de Shaders GPU'),
    '',
    t('**Fecha de análisis**: {date}', { date: new Date().toLocaleString(language()) }),
    t('**Espacio total recuperable**: {totalMB} MB ({totalFiles} archivos)', { totalMB, totalFiles }),
    '',
    t('## Detalle por Fabricante y API'),
    '',
    t('| Fabricante | Caché | Archivos | Tamaño (MB) | Ruta |'),
    '| :--- | :--- | :--- | :--- | :--- |',
    ...results.map((r) => `| ${r.vendor} | ${r.name} | ${r.files} | ${r.sizeMB} MB | \`${r.path}\` |`),
    '',
    t('## Información Técnica'),
    '',
    t('- La caché de shaders se regenera automáticamente y de forma limpia la próxima vez que ejecutes cada juego.'),
    t('- Purgar cachés viejas o corruptas ayuda a eliminar tirones (stuttering) tras actualizar drivers gráficos.'),
  ];

  const counts = {
    date: today,
    reportPath,
    totalMB,
    totalFiles,
    locationsFound: results.filter((r) => r.exists && r.files > 0).length,
  };

  finishReport(paths, lines, counts, onOutput, results);
  if (onProgress) onProgress({ percent: 100, message: t('Escaneo de shaders finalizado') });
  return { ok: true, markdown: lines.join('\n') };
}

export async function runShaderCacheActionNative(envVars = {}, onOutput, onProgress) {
  const writeLog = makeLogger('shadercache', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const guard = makeGuard('shadercache', { dryRun, writeLog });
  const targets = getShaderTargets();
  const selectedKeys = (envVars.CACHES || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

  writeLog(t('Iniciando purga de caché de shaders GPU (Modo: {mode})...', { mode: dryRun ? t('SIMULACIÓN (dryRun)') : t('REAL') }));
  if (onProgress) onProgress({ percent: 10, message: t('Iniciando purga de archivos de caché...') });

  let purgedCount = 0;
  let purgedBytes = 0;
  let errors = 0;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (selectedKeys.length > 0 && !selectedKeys.includes(target.id.toLowerCase())) {
      continue;
    }

    const percent = 20 + Math.round((i / targets.length) * 70);
    if (onProgress) onProgress({ percent, message: t('Procesando {name}...', { name: target.name }) });

    const info = await inspectDirectory(target.path);
    if (info.unreadable) {
      errors++;
      writeLog(t('  [Aviso] No se pudo leer {path}', { path: target.path }));
    }
    if (!info.exists || info.count === 0) continue;

    writeLog(t('Procesando: {name} en {path}', { name: target.name, path: target.path }));
    const result = await guard(
      t('Purgar {name} ({path})', { name: target.name, path: target.path }),
      () => deleteDirectoryContents(target.path, dryRun, writeLog),
      {
        target: target.name,
        path: target.path,
      },
      // El fallo se decide al final, sobre todo lo elegido.
      { tolerate: () => true, preview: t('Borrar {name}: {count} archivos, {bytes} MB ({path})', { name: target.name, count: info.count, bytes: (info.bytes / 1048576).toFixed(1), path: target.path }) },
    );

    if (result) {
      // El guard no ejecuta nada al simular: lo que se liberaria es lo medido arriba.
      purgedCount += (dryRun ? info.count : result.deletedCount) || 0;
      purgedBytes += (dryRun ? info.bytes : result.deletedBytes) || 0;
      errors += result.errors || 0;
    }
  }

  const purgedMB = (purgedBytes / (1024 * 1024)).toFixed(2);
  if (!dryRun && errors > 0 && purgedCount === 0) reportFailure(t('Shaders: no se borró nada; {errors} elemento(s) en uso o sin permiso', { errors }));
  const left = errors > 0 ? t(' {errors} elemento(s) quedaron sin borrar porque están en uso o sin permiso.', { errors }) : '';
  writeLog(t('Purga de shaders finalizada: {dryRun} {purgedMB} MB ({purgedCount} archivos).{left}', { dryRun: dryRun ? t('Se liberarían') : t('Se liberaron'), purgedMB, purgedCount, left }));

  if (onProgress) onProgress({ percent: 100, message: t('Purga completada') });
  return { ok: true, purgedMB, purgedCount, dryRun };
}
