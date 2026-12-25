// Ajustes que se aplicaron y ya no estan como quedaron: aviso en el inicio y lista en Historial.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE } from '../config';
import { moduleLabel } from '../modules';
import { launch } from '../lib/confirm';
import { onJobFinished, useBlocker } from '../lib/jobs';
import { t } from '../lib/i18n.js';

function useDrift() {
  const [state, setState] = useState({ items: [], unread: 0, error: null });
  const latest = useRef(0);
  const load = useCallback(async () => {
    const turn = ++latest.current; // una respuesta vieja no pisa a la nueva
    const show = (next) => { if (turn === latest.current) setState(next); };
    try {
      const res = await fetch(`${API_BASE}/changes/drift`);
      if (!res.ok) throw new Error(t('El servidor respondió {status}', { status: res.status }));
      show({ ...await res.json(), error: null });
    } catch (err) {
      show((prev) => ({ ...prev, error: err.message }));
    }
  }, []);
  useEffect(() => {
    load();
    return onJobFinished((job) => { if (job.mutates) load(); });
  }, [load]);
  return { ...state, load };
}

const count = (n) => (n === 1 ? t('1 ajuste ya no está como lo dejaste') : t('{n} ajustes ya no están como los dejaste', { n }));

export function DriftNotice() {
  const { items } = useDrift();
  if (!items.length) return null;
  return (
    <div className="inline-error is-note" role="status">
      <span>{count(items.length)}.</span>
      <Link to="/historial" className="btn btn-sm btn-secondary">{t('Ver cuáles')}</Link>
    </div>
  );
}

const START_TYPES = { auto: t('Automático'), 'delayed-auto': t('Automático (inicio retrasado)'), demand: t('Manual'), disabled: t('Deshabilitado') };
const show = (value) => (value === null ? t('sin configurar') : START_TYPES[value] ?? value);

export function DriftPanel() {
  const { items, unread, error, load } = useDrift();
  const [keepError, setKeepError] = useState(null);
  const blocker = useBlocker({ key: 'reapply', modules: items.map((i) => i.module), mutates: true });
  const reapply = (list) => launch('reapply', '/changes/reapply', { items: list.map((i) => i.key) });
  const keep = async ({ key }) => {
    setKeepError(null);
    try {
      const res = await fetch(`${API_BASE}/changes/${key.replace(':', '/')}/keep`, { method: 'POST' });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? t('El servidor respondió {status}', { status: res.status }));
      await load();
    } catch (err) {
      setKeepError(err.message);
    }
  };

  return (
    <>
      {error && (
        <div className="inline-error is-note" role="alert">
          <span>{t('No se pudo comprobar si tus ajustes siguen como los dejaste: {error}', { error })}</span>
          <button type="button" className="btn btn-sm btn-secondary" onClick={load}>{t('Reintentar')}</button>
        </div>
      )}
      {items.length > 0 && (
        <section className="glass-panel drift" aria-labelledby="drift-title">
          <header>
            <div>
              <h2 id="drift-title">{count(items.length)}</h2>
              <p className="confirm-note">{t('Windows restablece algunos ajustes al actualizarse. También pudo cambiarlos otro programa, o tú.')}</p>
            </div>
            {items.length > 1 && <button type="button" className="btn btn-sm btn-primary" disabled={!!blocker} onClick={() => reapply(items)}>{t('Volver a aplicar todos')}</button>}
          </header>
          {keepError && <p className="inline-error" role="alert">{keepError}</p>}
          <ul>
            {items.map((i) => (
              <li key={i.key}>
                <div>
                  <strong>{i.name}</strong> <span className="badge badge-neutral">{moduleLabel(i.module)}</span>
                  <p className="confirm-note">{t('Lo dejaste en: {expected}. Ahora: {current}.', { expected: show(i.expected), current: show(i.current) })}</p>
                </div>
                <div className="job-actions">
                  <button type="button" className="btn btn-sm btn-quiet" disabled={!!blocker} onClick={() => keep(i)} title={t('No volver a avisar de este ajuste')} aria-label={t('Dejar {name} como está', { name: i.name })}>{t('Dejar así')}</button>
                  <button type="button" className="btn btn-sm btn-secondary" disabled={!!blocker} onClick={() => reapply([i])} aria-label={t('Volver a aplicar {name}', { name: i.name })}>{t('Volver a aplicar')}</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {unread > 0 && <p className="confirm-note">{unread === 1 ? t('1 ajuste no se pudo leer, así que no se sabe si cambió.') : t('{unread} ajustes no se pudieron leer, así que no se sabe si cambiaron.', { unread })}</p>}
    </>
  );
}
