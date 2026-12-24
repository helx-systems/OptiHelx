import { useCallback, useEffect, useState } from 'react';
import { API_BASE } from '../config';
import { useConnected } from '../lib/jobs';
import { CHECK_ON_OPEN, readFlag } from '../lib/prefs';
import { t } from '../lib/i18n.js';

/** Lo que dijo GitHub sobre la version publicada. Vive en App: lo muestran varias pantallas. */
export function useAppUpdate() {
  const connected = useConnected();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [checkedAt, setCheckedAt] = useState(null);
  const [checking, setChecking] = useState(false);

  const check = useCallback(async () => {
    setChecking(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/update`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setInfo(body);
      setCheckedAt(Date.now());
    } catch (err) {
      setError(err.message || t('No se pudo buscar actualizaciones.'));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => { if (connected && readFlag(CHECK_ON_OPEN)) check(); }, [connected, check]);

  return { info, error, checking, checkedAt, check, connected };
}
