import { useCallback, useEffect, useMemo, useState } from 'react';
import { API_BASE } from '../config.js';
import { buildGroups, defaultSelection, keepSelection, DEFAULT_OPTIONS } from '../components/panelConfig.js';
import { t } from '../lib/i18n.js';

// Lo elegido en cada modulo sobrevive a cambiar de pantalla y a volver a escanear.
const drafts = new Map(); // modulo -> { items, selection, options }

/** Elementos del ultimo escaneo de un modulo, con lo elegido y sus opciones. */
export function useModuleItems(module) {
  const [raw, setRaw] = useState(undefined); // undefined: cargando; null: sin escanear
  const [error, setError] = useState(null);
  const [draft, setDraft] = useState(() => {
    const saved = drafts.get(module) ?? { items: undefined, selection: {}, options: DEFAULT_OPTIONS };
    return { ...saved, options: { ...saved.options, riskyAck: false } };
  });

  useEffect(() => { drafts.set(module, draft); }, [module, draft]);

  const load = useCallback(async (signal) => {
    try {
      const res = await fetch(`${API_BASE}/reports/${module}/items`, { signal });
      if (!res.ok && res.status !== 404) throw new Error(t('El servidor respondió {status}', { status: res.status }));
      const items = res.ok ? (await res.json()).items : null;
      setRaw(items);
      setError(null);
      const next = buildGroups(module, items);
      setDraft((d) => ({
        items,
        selection: d.items === undefined ? defaultSelection(next) : keepSelection(buildGroups(module, d.items), next, d.selection),
        // El riesgo se acepta para la lista que se esta viendo; simular no la cambia.
        options: JSON.stringify(d.items) === JSON.stringify(items) ? d.options : { ...d.options, riskyAck: false },
      }));
    } catch (err) {
      if (err.name !== 'AbortError') setError(err.message);
    }
  }, [module]);

  const groups = useMemo(() => buildGroups(module, raw), [module, raw]);

  const select = useCallback((field, ids) => {
    setDraft((d) => ({ ...d, selection: { ...d.selection, [field]: ids } }));
  }, []);
  const setOptions = useCallback((changes) => {
    setDraft((d) => ({ ...d, options: { ...d.options, ...changes } }));
  }, []);

  return { raw, error, load, groups, selection: draft.selection, options: draft.options, select, setOptions };
}
