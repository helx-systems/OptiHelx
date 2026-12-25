import { useState, useEffect, useCallback } from 'react';
import { API_BASE } from '../config';
import JobStatus, { BlockedBy } from './JobStatus';
import { isLive, onJobFinished, start, useBlocker, useJob } from '../lib/jobs';
import { t } from '../lib/i18n.js';

const TYPES = {
  APPLICATION_INSTALL: t('Instalación de aplicación'),
  APPLICATION_UNINSTALL: t('Desinstalación de aplicación'),
  DEVICE_DRIVER_INSTALL: t('Instalación de controlador'),
  MODIFY_SETTINGS: t('Cambio de configuración'),
  CANCELLED_OPERATION: t('Operación cancelada'),
};

export default function RestoreManager() {
  const [points, setPoints] = useState([]);
  const [loading, setLoading] = useState(true);
  const [description, setDescription] = useState(t('OptiHelx - Punto de Seguridad'));
  const [error, setError] = useState(null);
  const job = useJob('restore');
  const creating = isLive(job);
  const blocker = useBlocker({ key: 'restore', mutates: true });

  const fetchPoints = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch(`${API_BASE}/restore/points`);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || t('No se pudieron consultar los puntos de restauración'));
      setPoints(data.points);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPoints();
    return onJobFinished((j) => { if (j.key === 'restore') fetchPoints(); });
  }, [fetchPoints]);

  const handleCreate = (e) => {
    e.preventDefault();
    start('restore', '/restore/create', { description: description.trim() });
  };

  return (
    <div className="restore-manager">
      <header style={{ marginBottom: 'var(--space-6)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
          <div>
            <h1 style={{ fontSize: 'var(--text-2xl)', margin: 0 }}>{t('Puntos de Restauración de Windows')}</h1>
            <p style={{ margin: 'var(--space-1) 0 0 0', color: 'var(--color-ink-3)', fontSize: 'var(--text-sm)' }}>
              {t('Crea salvaguardas a nivel de sistema operativo antes de realizar cambios profundos en servicios o registro.')}
            </p>
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={fetchPoints}
            disabled={loading || creating}
          >
            {loading ? t('Consultando…') : t('Refrescar')}
          </button>
        </div>
      </header>

      {/* Panel de Creación de Punto de Restauración */}
      <div
        className="glass-panel"
        style={{
          padding: 'var(--space-5)',
          marginBottom: 'var(--space-6)',
          border: '1px solid var(--color-border-subtle)',
        }}
      >
        <h2 style={{ fontSize: 'var(--text-base)', margin: '0 0 var(--space-3) 0', fontWeight: 600 }}>
          {t('Crear Nuevo Punto de Restauración')}
        </h2>

        <form onSubmit={handleCreate} style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="input-field"
            aria-label={t('Descripción del punto de restauración')}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('Descripción (ej. OptiHelx Pre-Clean)')}
            disabled={creating}
            style={{
              flex: '1 1 300px',
              padding: 'var(--space-2) var(--space-3)',
              backgroundColor: 'var(--color-surface-panel)',
              border: '1px solid var(--color-border-subtle)',
              borderRadius: 'var(--radius-sm)',
              color: 'var(--color-ink-1)',
            }}
          />

          <button
            type="submit"
            className="btn btn-primary"
            disabled={!!blocker || !description.trim()}
            style={{ minWidth: 160 }}
          >
            {creating ? t('Creando punto…') : t('Crear Punto de Seguridad')}
          </button>
        </form>

        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)', marginTop: 'var(--space-2)' }}>
          {t('Nota: Requiere que el servidor esté ejecutándose con privilegios de Administrador en Windows.')}
        </div>

        {!creating && <BlockedBy job={blocker} />}
        {job && <JobStatus job={job} />}

        {error && (
          <div
            style={{
              marginTop: 'var(--space-3)',
              padding: 'var(--space-3)',
              backgroundColor: 'rgba(239, 68, 68, 0.1)',
              border: '1px solid var(--color-danger)',
              borderRadius: 'var(--radius-sm)',
              color: 'var(--color-danger)',
              fontSize: 'var(--text-sm)',
            }}
          >
            {error}
          </div>
        )}
      </div>

      {/* Lista de Puntos de Restauración Existentes */}
      <section aria-labelledby="points-list-title">
        <h2 id="points-list-title" style={{ fontSize: 'var(--text-lg)', marginBottom: 'var(--space-3)', fontWeight: 600 }}>
          {t('Puntos Existentes')}{error || loading ? '' : ` (${points.length})`}
        </h2>

        {loading ? (
          <div className="glass-panel" style={{ padding: 'var(--space-6)' }}>
            {[1, 2, 3].map((i) => (
              <div key={i} className="skeleton" style={{ height: 44, marginBottom: 'var(--space-3)' }} />
            ))}
          </div>
        ) : points.length === 0 ? error ? null : (
          <div className="empty-wrapper glass-panel">
            <h2>{t('No se encontraron puntos de restauración')}</h2>
            <p style={{ margin: 0 }}>
              {t('Puedes crear el primer punto de restauración con el botón superior para proteger tu sistema.')}
            </p>
          </div>
        ) : (
          <div className="glass-panel" style={{ overflowX: 'auto' }}>
            <table className="scheduler-table">
              <thead>
                <tr>
                  <th scope="col">{t('# Secuencia')}</th>
                  <th scope="col">{t('Descripción')}</th>
                  <th scope="col">{t('Fecha de Creación')}</th>
                  <th scope="col">{t('Tipo')}</th>
                </tr>
              </thead>
              <tbody>
                {points.map((p) => (
                  <tr key={p.sequenceNumber || p.description}>
                    <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                      #{p.sequenceNumber}
                    </td>
                    <td style={{ fontWeight: 500 }}>
                      {p.description}
                    </td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--color-ink-2)' }}>
                      {p.creationTime}
                    </td>
                    <td>
                      <span
                        className="badge badge-neutral"
                        style={{ fontSize: '11px' }}
                      >
                        {TYPES[p.type] ?? p.type}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
