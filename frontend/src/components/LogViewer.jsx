import { useState, useEffect, useCallback } from 'react';
import { API_BASE } from '../config';
import { t } from '../lib/i18n.js';

function classifyLine(line) {
  if (line.includes('===')) return 'sep';
  if (line.match(/ERROR|FALLO|fallo|error|failed/i)) return 'err';
  if (line.match(/SKIPPED|SIMULATION|Warning|could not|not touched/)) return '';
  if (line.match(/completado|OK|exitosamente|Deshabilitado|borrados|vaciada|completed|successfully|disabled|deleted|emptied/i)) return 'ok';
  return '';
}

export default function LogViewer({ module }) {
  const [lines, setLines]       = useState([]);
  const [size, setSize]         = useState(0);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState(null);
  const [clearing, setClearing] = useState(false);

  const fetchLogs = useCallback(async (signal) => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch(`${API_BASE}/logs/${module}`, { signal });
      if (res.status === 404) { setLines([]); setSize(0); return; }
      if (!res.ok) throw new Error(t('No se pudo leer el log'));
      const data = await res.json();
      setLines(data.lines || []);
      setSize(data.size || 0);
    } catch (err) {
      if (err.name !== 'AbortError') {
        setError(err.message);
      }
    } finally {
      setLoading(false);
    }
  }, [module]);

  useEffect(() => {
    setLines([]);
    setSize(0);
    setError(null);
    const ctrl = new AbortController();
    fetchLogs(ctrl.signal);
    return () => { ctrl.abort(); };
  }, [fetchLogs]);

  const handleClear = async (rotate = false) => {
    if (!confirm(rotate ? t('¿Rotar y vaciar el log? Se guardará una copia .bak') : t('¿Vaciar el log de acciones?'))) return;
    setClearing(true);
    try {
      const res = await fetch(`${API_BASE}/logs/${module}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rotate }),
      });
      if (!res.ok) throw new Error(t('No se pudo limpiar el log'));
      await fetchLogs();
    } catch (err) {
      setError(err.message);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="log-viewer-panel glass-panel">
      <div className="log-viewer-header">
        <span className="log-viewer-title">
          {t('REGISTRO DE ACCIONES')} — {module.toUpperCase()}
          {size > 0 && <span style={{ color: 'var(--color-ink-3)', marginLeft: '1rem', fontWeight: 400 }}>{(size / 1024).toFixed(1)} KB</span>}
        </span>
        <div style={{ display: 'flex', gap: '0.6rem' }}>
          <button
            className="btn btn-secondary"
            style={{ width: 'auto', padding: '0.3rem 0.8rem', fontSize: '0.78rem' }}
            onClick={() => fetchLogs()}
            disabled={loading || clearing}
          >
            {t('Actualizar')}
          </button>
          <button
            className="btn btn-secondary"
            style={{ width: 'auto', padding: '0.3rem 0.8rem', fontSize: '0.78rem' }}
            onClick={() => handleClear(true)}
            disabled={clearing || lines.length === 0}
          >
            {t('Rotar')}
          </button>
          <button
            className="btn btn-danger"
            style={{ width: 'auto', padding: '0.3rem 0.8rem', fontSize: '0.78rem' }}
            onClick={() => handleClear(false)}
            disabled={clearing || lines.length === 0}
          >
            {t('Vaciar')}
          </button>
        </div>
      </div>

      <div className="log-viewer-body">
        {loading ? (
          <span style={{ color: 'var(--color-ink-3)' }}>{t('Cargando...')}</span>
        ) : error ? (
          <span className="log-line-err">[ERROR] {error}</span>
        ) : lines.length === 0 ? (
          <span style={{ color: 'var(--color-well-ink-2)' }}>{t('Sin entradas en el log.')}</span>
        ) : (
          lines.map((line, i) => {
            const cls = classifyLine(line);
            // Highlight timestamps like [2026-06-18 16:53:32]
            const parts = line.match(/^(\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\])\s?(.*)$/s);
            return (
              <div key={i} className={`terminal-line${cls ? ' log-line-' + cls : ''}`}>
                {parts ? (
                  <>
                    <span className="log-line-timestamp">{parts[1]}</span>
                    {parts[2]}
                  </>
                ) : line}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
