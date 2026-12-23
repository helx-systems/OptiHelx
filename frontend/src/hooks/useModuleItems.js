import { useCallback, useEffect, useMemo, useState } from 'react';
import { API_BASE } from '../config.js';
import { buildGroups, defaultSelection, DEFAULT_OPTIONS } from '../components/panelConfig.js';

// Lo elegido en cada modulo sobrevive a cambiar de pantalla. Vale solo para la
// lista con la que se eligio: si un escaneo la cambia, se vuelve a lo recomendado.
const drafts = new Map(); // modulo -> { signature, selection, options }

/** Elementos del ultimo escaneo de un modulo, con lo elegido y sus opciones. */
export function useModuleItems(module) {
  const [raw, setRaw] = useState(undefined); // undefined: cargando; null: sin escanear
  const [error, setError] = useState(null);
  const [draft, setDraft] = useState(() => drafts.get(module) ?? { signature: null, selection: {}, options: DEFAULT_OPTIONS });

  useEffect(() => { drafts.set(module, draft); }, [module, draft]);

  const load = useCallback(async (signal) => {
    try {
      const res = await fetch(`${API_BASE}/reports/${module}/items`, { signal });
      if (!res.ok && res.status !== 404) throw new Error(`El servidor respondió ${res.status}`);
      const items = res.ok ? (await res.json()).items : null;
      const signature = JSON.stringify(items);
      setRaw(items);
      setError(null);
      setDraft((d) => (d.signature === signature ? d
        : { ...d, signature, selection: defaultSelection(buildGroups(module, items)) }));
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
