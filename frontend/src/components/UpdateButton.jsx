import { useCallback, useEffect, useState } from 'react';
import { API_BASE } from '../config';
import { isLive, start, useBlocker, useConnected, useJob } from '../lib/jobs';

/** Version instalada y, si GitHub publico otra, el boton para actualizarse. */
export default function UpdateButton() {
  const connected = useConnected();
  const job = useJob('app-update');
  const blocker = useBlocker({ key: 'app-update', mutates: true });
  const [info, setInfo] = useState(null);
  const [message, setMessage] = useState(null);
  const [checking, setChecking] = useState(false);

  const check = useCallback(async (manual) => {
    setChecking(true);
    setMessage(null);
    try {
      const res = await fetch(`${API_BASE}/update`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setInfo(body);
      if (manual && !body.installer) setMessage('Ya tienes la última versión.');
    } catch (err) {
      setMessage(err.message || 'No se pudo buscar actualizaciones.');
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => { if (connected) check(false); }, [connected, check]);

  return (
    <div className="app-update">
      {info?.installer ? (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={!!blocker}
          onClick={() => start('app-update', '/update', {}, { meta: { version: info.latest } })}
        >
          {isLive(job) ? 'Actualizando…' : `Actualizar a ${info.latest}`}
        </button>
      ) : (
        <button type="button" className="btn btn-quiet btn-sm" disabled={checking || !connected} onClick={() => check(true)}>
          {checking ? 'Buscando…' : 'Buscar actualizaciones'}
        </button>
      )}
      <span className="app-version" role="status">{message ?? (info && `Versión ${info.current}`)}</span>
    </div>
  );
}
