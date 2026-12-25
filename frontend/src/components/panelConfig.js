// Que se puede elegir en cada modulo, como datos: uno o mas grupos de casillas.
//
//   field      campo de POST /api/action/:module donde viajan los ids elegidos
//   id         identificador estable del elemento; nunca su posicion en la lista
//   from       de donde salen los elementos en la respuesta (por defecto, es la lista)
//   preselect  si aparece marcado al cargar
//   renderItem como se muestra
//   bulk       que marca el boton de marcar varios (true: todos; false: sin boton)
//   identity   lo que ademas del id dice que es el mismo elemento (Windows reutiliza los PID)
//   ack        opcion que hay que aceptar para poder elegir en el grupo
import { fmtSize } from '../modules.js';
import { t } from '../lib/i18n.js';
import { stateLabel } from '../lib/status.js';

const programName = (it) => it.name;
const process = (it) => ({ title: it.name, subtitle: `PID: ${it.pid} — ${it.memMB} MB` });
const startupItem = (it) => ({ title: it.name, subtitle: it.source });

// Antes del primer escaneo se puede limpiar igual: las categorias son fijas.
export const CLEAN_CATEGORIES = [
  { key: 'temp', label: t('Archivos temporales'), hint: t('%TEMP% y Windows\\Temp. Lo de las últimas 24 horas no se toca'), safety: 'SAFE' },
  { key: 'windowsUpdate', label: t('Windows Update Cache'), hint: t('Instaladores descargados ya aplicados'), safety: 'SAFE' },
  { key: 'crashDumps', label: t('Volcados de error y WER'), hint: t('Crash dumps y reportes pasados'), safety: 'SAFE' },
  { key: 'devCache', label: t('Cachés de desarrollo'), hint: t('npm, pip, uv, Cargo, VS Code y otras. En Desarrollo se eligen una por una'), safety: 'SAFE' },
  { key: 'shaderCache', label: t('Caché de Shaders GPU'), hint: 'DirectX, Vulkan, NVIDIA, AMD', safety: 'SAFE' },
  { key: 'browserCache', label: t('Caché de navegadores'), hint: t('Todos los perfiles de Chrome, Edge, Brave, Firefox, Opera y Vivaldi (sin cookies)'), safety: 'SAFE' },
  { key: 'thumbnails', label: t('Miniaturas de Explorer'), hint: t('Caché de vistas previas de archivos'), safety: 'SAFE' },
  { key: 'recycle', label: t('Papelera de reciclaje'), hint: t('Escanea para elegir el disco. No se puede deshacer'), safety: 'CAUTION' },
  { key: 'downloads', label: t('Descargas antiguas'), hint: t('Archivos viejos de Descargas; van a la Papelera'), safety: 'CAUTION' },
];

export const PANELS = {
  services: [{
    label: t('Servicios de terceros a deshabilitar:'),
    hint: t('Se detendrá el servicio y se cambiará su inicio a "Deshabilitado".'),
    field: 'services',
    id: (it) => it.name,
    renderItem: (svc) => ({
      title: svc.displayName || svc.name,
      subtitle: `${svc.name} — ${stateLabel(svc.state)}`,
    }),
  }],
  apps: [{
    label: t('Aplicaciones a desinstalar:'),
    hint: t('Se desinstalarán las aplicaciones seleccionadas via winget.'),
    field: 'apps',
    id: (it) => it.id,
    renderItem: (app) => ({
      title: app.name,
      subtitle: `${app.id} — ${app.version}`,
    }),
  }],
  privacy: [{
    label: t('Ajustes a proteger:'),
    hint: t('Se aplicará la configuración recomendada de privacidad a los ajustes seleccionados.'),
    field: 'settings',
    id: (it) => it.id,
    preselect: (it) => !it.safe,
    renderItem: (item) => ({
      title: item.name,
      subtitle: item.safe ? `✓ ${t('Protegido')} (${item.desc})` : `${t('Pendiente')} · ${item.desc}`,
      statusColor: item.safe ? 'var(--color-success)' : 'var(--color-warning)',
    }),
  }],
  gaming: [{
    label: t('Ajustes a optimizar:'),
    hint: t('Selecciona las optimizaciones de latencia y aceleración gráfica a aplicar:'),
    field: 'settings',
    id: (it) => it.id,
    preselect: (it) => !it.optimized && !it.unknown,
    renderItem: (item) => ({
      title: item.name,
      subtitle: item.unknown ? t('Sin datos: no se pudo leer') : item.optimized ? t('✓ Ya optimizado') : `${t('Pendiente')} · ${item.currentLabel}`,
      statusColor: item.optimized ? 'var(--color-success)' : 'var(--color-warning)',
    }),
  }],
  integrity: [{
    label: t('Acciones de mantenimiento:'),
    hint: t('Selecciona las tareas de reparación o limpieza de WinSxS a ejecutar:'),
    field: 'actions',
    id: (it) => it.action,
    preselect: (it) => it.recommended !== false,
    renderItem: (item) => ({
      title: item.name,
      subtitle: item.desc,
    }),
  }],
  contextmenu: [{
    label: t('Extensiones a deshabilitar:'),
    hint: t('Selecciona las extensiones de terceros que no usas para acelerar el menú contextual:'),
    field: 'handlers',
    id: (it) => it.regPath,
    preselect: (it) => it.recommendedDisable === true,
    from: (raw) => raw.filter((it) => !it.isSystem),
    renderItem: (item) => ({
      title: item.name,
      subtitle: `${item.location} · ${item.isBlocked ? t('Ya desactivado') : t('Activo')}`,
      statusColor: item.isBlocked ? 'var(--color-warning)' : 'var(--color-ink-3)',
    }),
  }],
  oemdebloat: [{
    label: t('Servicios OEM detectados:'),
    field: 'services',
    id: (it) => it.serviceName,
    preselect: (it) => it.recommendedManual === true,
    renderItem: (item) => ({
      prefix: item.oem,
      title: item.name,
      subtitle: `${item.desc} · ${t('Actual: {mode}', { mode: stateLabel(item.startMode) })}`,
    }),
  }],
  searchindex: [{
    label: t('Directivas de Windows Search:'),
    hint: t('Selecciona las políticas de indexación y búsqueda a optimizar:'),
    field: 'settings',
    id: (it) => it.id,
    preselect: (it) => !it.isOptimized,
    renderItem: (item) => ({
      title: item.name,
      subtitle: `${item.desc} (${t('Estado: {label}', { label: item.currentLabel })})`,
      statusColor: item.isOptimized ? 'var(--color-success)' : 'var(--color-warning)',
    }),
  }],
  devspace: [
    {
      label: t('Cachés de herramientas:'),
      hint: t('Se vuelven a descargar cuando hagan falta. Cierra antes lo que esté instalando o compilando.'),
      field: 'caches',
      id: (it) => it.id,
      from: (raw) => raw.caches,
      renderItem: (it) => ({ title: it.name, subtitle: `${fmtSize(it.bytes / 1048576)} · ${it.paths.join(' · ')}` }),
    },
    {
      label: t('Compilados y dependencias de proyectos:'),
      hint: t('Vuelven al compilar o instalar de nuevo, y eso puede tardar. Tu código no se toca.'),
      field: 'builds',
      id: (it) => it.path,
      from: (raw) => raw.builds,
      renderItem: (it) => ({
        prefix: it.tool,
        title: it.project,
        subtitle: `${fmtSize(it.bytes / 1048576)} · ${t('último cambio {date}', { date: it.lastChange })}${it.hasInstallers ? ` · ${t('contiene instaladores ya compilados')}` : ''} · ${it.path}`,
        statusColor: it.hasInstallers ? 'var(--color-warning)' : undefined,
      }),
    },
  ],
  smartdisk: [{
    label: t('Acciones de Optimización SSD:'),
    hint: t('Selecciona las tareas de mantenimiento de almacenamiento a ejecutar:'),
    field: 'actions',
    id: (it) => it.id,
    preselect: (it) => it.recommended !== false,
    renderItem: (item) => ({
      title: item.name,
      subtitle: item.desc,
    }),
  }],
  shadercache: [{
    label: t('Cachés de Sombreadores GPU a Purgar:'),
    hint: t('Selecciona las ubicaciones de caché de sombreadores a liberar:'),
    field: 'caches',
    id: (it) => it.id,
    preselect: (it) => it.files > 0,
    renderItem: (item) => ({
      prefix: item.vendor,
      title: item.name,
      subtitle: `${item.sizeMB} MB (${t('{n} archivos', { n: item.files })}) · ${item.path}`,
      statusColor: Number(item.sizeMB) > 0 ? 'var(--color-warning)' : 'var(--color-ink-3)',
    }),
  }],
  updates: [{
    label: t('Actualizaciones a instalar:'),
    hint: t('Selecciona las aplicaciones y paquetes a actualizar de forma individual y silenciosa:'),
    field: 'packages',
    id: (it) => it.id,
    from: (raw) => raw.filter((it) => !it.ignored),
    preselect: (it) => it.recommendedUpdate !== false && !it.isUnknownVersion,
    renderItem: (item) => {
      const srcTag = item.source === 'msstore' ? 'MSSTORE' : (item.manager || 'APP').toUpperCase();
      const adminTag = item.isSystemScope ? ` · ${t('Requiere Admin')}` : '';
      const unknownTag = item.isUnknownVersion ? ` · ${t('[AVISO] Versión indefinida')}` : '';

      let statusColor = 'var(--color-primary)';
      if (item.isUnknownVersion) statusColor = 'var(--color-ink-3)';
      else if (item.isSystemScope) statusColor = 'var(--color-warning)';

      return {
        prefix: srcTag,
        title: item.name,
        subtitle: `${item.currentVersion || t('Actual')} → ${item.availableVersion || t('Nueva')}${adminTag}${unknownTag} · ID: ${item.id}`,
        statusColor,
      };
    },
  }],
  cleanup: [{
    label: t('Qué liberar:'),
    field: 'cleanCategories',
    id: (it) => it.key,
    bulk: (it) => it.safety === 'SAFE',
    bulkLabel: t('Solo seguras'),
    renderItem: (it) => ({
      title: it.label,
      subtitle: [it.sizeMB > 0 && fmtSize(it.sizeMB), it.hint].filter(Boolean).join(' · '),
      tag: it.safety === 'SAFE' ? [t('Seguro'), 'var(--color-success)'] : [t('Precaución'), 'var(--color-warning)'],
    }),
  }],
  startup: [
    { label: t('Programas de inicio a deshabilitar:'), field: 'programs', id: (it) => it.id, from: (raw) => raw.programs, renderItem: startupItem },
    { label: t('Tareas programadas a deshabilitar:'), field: 'tasks', id: (it) => it.id, from: (raw) => raw.tasks, renderItem: startupItem },
    { label: t('Programas deshabilitados, para reactivar:'), field: 'enablePrograms', id: (it) => it.id, from: (raw) => raw.disabledPrograms, renderItem: startupItem },
    { label: t('Tareas deshabilitadas, para reactivar:'), field: 'enableTasks', id: (it) => it.id, from: (raw) => raw.disabledTasks, renderItem: startupItem },
  ],
  ram: [
    { label: t('Procesos identificados a liberar:'), field: 'processes', id: (it) => String(it.pid), identity: programName, from: (raw) => raw.known, renderItem: process },
    {
      label: t('Procesos no identificados:'),
      hint: t('En segundo plano y sin descripción conocida: revísalos antes de liberarlos. No entran en "Todos".'),
      field: 'unknownProcesses',
      id: (it) => String(it.pid),
      identity: programName,
      from: (raw) => raw.unknown,
      bulk: false,
      renderItem: process,
    },
    {
      label: t('No recomendado (editores, navegadores, sincronización, chat):'),
      hint: t('Cerrarlos sin guardar pierde tu trabajo o tu sesión. No entran en "Todos" ni aparecen marcados.'),
      field: 'riskyProcesses',
      id: (it) => String(it.pid),
      identity: programName,
      from: (raw) => raw.risky,
      bulk: false,
      ack: { option: 'riskyAck', label: t('Entiendo el riesgo y quiero poder cerrar procesos de esta lista') },
      renderItem: process,
    },
  ],
};

export const DEFAULT_OPTIONS = {
  downloadsAgeDays: 30, minRamMB: 50, cleanMode: 'soft', riskyAck: false, bufferbloat: false, mode: 'demand',
};

/** Los grupos de un modulo con sus elementos, a partir de lo que dejo el ultimo escaneo. */
export function buildGroups(module, raw) {
  const source = raw ?? (module === 'cleanup' ? CLEAN_CATEGORIES : []);
  return (PANELS[module] ?? []).map((g) => ({ ...g, items: (g.from ? g.from(source) : source) ?? [] }));
}

export const defaultSelection = (groups) => Object.fromEntries(
  groups.map((g) => [g.field, g.preselect ? g.items.filter(g.preselect).map(g.id) : []]),
);

/**
 * La seleccion despues de recargar la lista: lo que ya estaba queda como lo dejo el
 * usuario; lo nuevo, y lo que cambio de estado (una cache ya vaciada), como se recomienda.
 */
export function keepSelection(before, groups, selection) {
  return Object.fromEntries(groups.map((g, i) => {
    const suggests = (it) => !!g.preselect?.(it);
    const old = new Map(before[i].items.map((it) => [g.id(it), it]));
    const same = (it) => old.has(g.id(it)) && suggests(old.get(g.id(it))) === suggests(it)
      && g.identity?.(old.get(g.id(it))) === g.identity?.(it);
    return [g.field, g.items.filter((it) => (same(it) ? selection[g.field]?.includes(g.id(it)) : suggests(it))).map(g.id)];
  }));
}

/** Marca o desmarca en bloque lo que se ve. Lo que oculta el filtro no se toca. */
export function selectVisible({ items, id, bulk = true }, visible, selected, on) {
  const hidden = selected.filter((key) => !visible.includes(key));
  if (!on) return hidden;
  return [...hidden, ...items.filter((it) => visible.includes(id(it)) && (bulk === true || bulk(it))).map(id)];
}

/** Lo elegido que existe en la lista a la vista y cuyo riesgo se acepto. */
export const pickedIds = (group, selection, options) => (group.ack && !options[group.ack.option] ? [] : group.items
  .map(group.id).filter((id) => selection[group.field]?.includes(id)));

const OPTION_FIELDS = { cleanup: ['downloadsAgeDays'], ram: ['cleanMode', 'minRamMB'], oemdebloat: ['mode'] };
const optionBody = (fields, options) => Object.fromEntries((fields ?? []).map((f) => [f, options[f]]));

export const scanBody = (module, options) => optionBody(
  { cleanup: ['downloadsAgeDays'], ram: ['cleanMode', 'minRamMB'], network: ['bufferbloat'], devspace: ['places'] }[module], options,
);

export function actionBody(module, groups, selection, options) {
  const picked = groups.map((g) => {
    const ids = pickedIds(g, selection, options);
    // La ruta valida los PID como texto "1,2,3".
    return [g.field, module === 'ram' ? ids.join(',') : ids];
  });
  return { ...Object.fromEntries(picked), ...optionBody(OPTION_FIELDS[module], options) };
}
