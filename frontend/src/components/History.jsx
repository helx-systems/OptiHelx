import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { MODULES, moduleLabel } from '../modules';
import { API_BASE } from '../config';
import { ModuleIcon } from './ModuleIcon';
import { DriftPanel } from './Drift';
import JobStatus, { BlockedBy } from './JobStatus';
import { isLive, latest, onJobFinished, start, useBlocker, usePick } from '../lib/jobs';
import { language, t } from '../lib/i18n.js';

/**
 * Formatea métricas resumidas de un snapshot según su módulo.
 */
function renderTimelineSummary(moduleKey, counts = {}) {
  if (!counts) return t('Escaneo completado');

  switch (moduleKey) {
    case 'cleanup':
      return counts.total_recoverable_mb != null
        ? t('{size} detectados', { size: counts.total_recoverable_mb >= 1024 ? (counts.total_recoverable_mb / 1024).toFixed(2) + ' GB' : counts.total_recoverable_mb + ' MB' })
        : t('Escaneo de disco finalizado');
    case 'updates':
      return counts.total != null
        ? counts.total === 1 ? t('1 actualización pendiente') : t('{n} actualizaciones pendientes', { n: counts.total })
        : t('Revisión de paquetes finalizada');
    case 'startup':
      return counts.startup_programs != null
        ? t('{n} elementos de inicio', { n: counts.startup_programs.count + (counts.logon_tasks?.enabled ?? 0) })
        : t('Inicio de Windows revisado');
    case 'ram':
      return counts.total_processes
        ? t('{n} procesos analizados', { n: counts.total_processes })
        : t('Diagnóstico de memoria finalizado');
    case 'apps':
      return counts.apps_count != null
        ? t('{n} aplicaciones instaladas', { n: counts.apps_count })
        : t('Catálogo de winget actualizado');
    case 'privacy':
      return counts.total_settings != null
        ? t('{n} ajustes expuestos', { n: counts.total_settings - counts.hardened_count })
        : t('Auditoría de privacidad finalizada');
    case 'services':
      return counts.third_party_total != null
        ? t('{n} servicios de terceros detectados', { n: counts.third_party_total })
        : t('Servicios analizados');
    default:
      return t('Reporte generado con éxito');
  }
}

export default function History() {
  const navigate = useNavigate();
  const [tab, setTab] = useState('changes'); // 'changes' | 'timeline'
  const [changes, setChanges] = useState([]);
  const [timeline, setTimeline] = useState([]);
  const [unreadable, setUnreadable] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const job = usePick((all) => latest(all, (key) => key === 'reapply' || key.startsWith('undo:')));
  const blocker = useBlocker({ key: 'undo', mutates: true });
  const [selectedModuleFilter, setSelectedModuleFilter] = useState('all');

  const fetchChanges = useCallback(async () => {
    const res = await fetch(`${API_BASE}/changes`);
    if (!res.ok) throw new Error(t('No se pudo leer el historial de cambios'));
    const data = await res.json();
    setUnreadable(data.unreadable);
    return data.changes;
  }, []);

  const fetchTimeline = useCallback(async () => {
    const res = await fetch(`${API_BASE}/timeline`);
    if (!res.ok) throw new Error(t('No se pudo leer la línea de tiempo de escaneos'));
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  }, []);

  const loadData = useCallback(async () => {
    try {
      const [cData, tData] = await Promise.all([fetchChanges(), fetchTimeline()]);
      setChanges(cData || []);
      setTimeline(tData || []);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [fetchChanges, fetchTimeline]);

  useEffect(() => {
    loadData();
    return onJobFinished(loadData);
  }, [loadData]);

  const undo = (c) => start(`undo:${c.module}`, `/changes/${c.module}/${c.id}/undo`, {}, { meta: { changeId: c.id } });

  const filteredTimeline = timeline.filter((item) => {
    if (selectedModuleFilter === 'all') return true;
    return item.module === selectedModuleFilter;
  });

  return (
    <>
      <header style={{ marginBottom: 'var(--space-6)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
          <div>
            <h1 style={{ fontSize: 'var(--text-2xl)', margin: 0 }}>{t('Historial y Auditoría')}</h1>
            <p style={{ margin: 'var(--space-1) 0 0 0', color: 'var(--color-ink-3)', fontSize: 'var(--text-sm)' }}>
              {t('Cambios aplicados al sistema y cronología de escaneos.')}
            </p>
          </div>

          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <button
              className={`btn btn-sm ${tab === 'changes' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setTab('changes')}
            >
              {t('Diario de Cambios')} ({changes.length})
            </button>
            <button
              className={`btn btn-sm ${tab === 'timeline' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setTab('timeline')}
            >
              {t('Línea de Tiempo de Escaneos')} ({timeline.length})
            </button>
          </div>
        </div>
      </header>

      {error && (
        <div className="glass-panel" role="alert" style={{ padding: 'var(--space-4)', marginBottom: 'var(--space-4)', color: 'var(--color-danger)' }}>
          {error} <button type="button" className="btn btn-sm btn-secondary" onClick={loadData}>{t('Reintentar')}</button>
        </div>
      )}
      {unreadable.length > 0 && (
        <p className="inline-error" role="alert">
          {t('El diario de {modules} está dañado y faltan sus cambios anteriores. El archivo se conserva en la carpeta de reportes del módulo.', { modules: unreadable.map(moduleLabel).join(', ') })}
        </p>
      )}

      {job && <div className="glass-panel job-panel"><JobStatus job={job} /></div>}
      {!isLive(job) && <BlockedBy job={blocker} />}

      {tab === 'changes' && <DriftPanel />}

      {loading ? (
        <div className="glass-panel" style={{ padding: 'var(--space-6)' }}>
          {[1, 2, 3].map((i) => (
            <div key={i} className="skeleton" style={{ height: 44, marginBottom: 'var(--space-3)' }} />
          ))}
        </div>
      ) : tab === 'changes' ? (
        /* PESTAÑA: DIARIO DE CAMBIOS */
        changes.length === 0 ? error ? null : (
          <div className="empty-wrapper glass-panel">
            <h2>{t('Todavía no hay cambios registrados')}</h2>
            <p style={{ margin: 0 }}>{t('Cuando ejecutes una acción, cada cambio quedará registrado acá con su estado de reversibilidad.')}</p>
          </div>
        ) : (
          <div className="glass-panel" style={{ overflowX: 'auto' }}>
            <table className="scheduler-table">
              <thead>
                <tr>
                  <th scope="col">{t('Cuándo')}</th>
                  <th scope="col">{t('Módulo')}</th>
                  <th scope="col">{t('Qué se hizo')}</th>
                  <th scope="col">{t('Antes')}</th>
                  <th scope="col">{t('Estado')}</th>
                </tr>
              </thead>
              <tbody>
                {changes.map((c) => {
                  const key = `${c.module}-${c.id}`;
                  const isUndoing = isLive(job) && job.key === `undo:${c.module}` && job.meta.changeId === c.id;
                  const modLabel = moduleLabel(c.module);
                  return (
                    <tr key={key}>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--color-ink-2)' }}>
                        {new Date(c.at).toLocaleString(language())}
                      </td>
                      <td>
                        <span className="badge badge-neutral">{modLabel}</span>
                      </td>
                      <td style={{ fontWeight: 500 }}>
                        {c.action}
                        {c.detail ? <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)' }}>{c.detail}</div> : null}
                      </td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)' }}>
                        {c.previousValue != null ? JSON.stringify(c.previousValue) : '—'}
                      </td>
                      <td>
                        {c.undoneAt ? (
                          <span className="badge badge-neutral">{t('Deshecho')}</span>
                        ) : c.reversible ? (
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => undo(c)}
                            disabled={!!blocker}
                          >
                            {isUndoing ? t('Deshaciendo…') : t('Deshacer')}
                          </button>
                        ) : (
                          <span className="badge badge-warning" title={t('Esta acción no se puede revertir automáticamente')}>
                            {t('Irreversible')}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : (
        /* PESTAÑA: LÍNEA DE TIEMPO DE ESCANEOS */
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--color-ink-3)' }}>
              {t('Mostrando {n} de {total} escaneos', { n: filteredTimeline.length, total: timeline.length })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <label htmlFor="filter-module" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)' }}>
                {t('Filtrar por módulo:')}
              </label>
              <select
                id="filter-module"
                className="input-field"
                value={selectedModuleFilter}
                onChange={(e) => setSelectedModuleFilter(e.target.value)}
                style={{
                  padding: 'var(--space-1) var(--space-2)',
                  fontSize: 'var(--text-xs)',
                  backgroundColor: 'var(--color-surface-panel)',
                  border: '1px solid var(--color-border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--color-ink-1)',
                }}
              >
                <option value="all">{t('Todos los módulos')}</option>
                {Object.entries(MODULES).map(([key, mod]) => (
                  <option key={key} value={key}>{mod.label}</option>
                ))}
              </select>
            </div>
          </div>

          {filteredTimeline.length === 0 ? (
            <div className="empty-wrapper glass-panel">
              <h2>{t('No hay escaneos en la línea de tiempo')}</h2>
              <p style={{ margin: 0 }}>{t('Ejecuta un escaneo en cualquier módulo desde el Dashboard para ver su evolución acá.')}</p>
            </div>
          ) : (
            <div className="glass-panel" style={{ overflowX: 'auto' }}>
              <table className="scheduler-table">
                <thead>
                  <tr>
                    <th scope="col">{t('Fecha y Hora')}</th>
                    <th scope="col">{t('Módulo')}</th>
                    <th scope="col">{t('Diagnóstico y Métricas')}</th>
                    <th scope="col" style={{ textAlign: 'right' }}>{t('Acción')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTimeline.map((item) => {
                    const mod = MODULES[item.module];
                    const label = mod?.label || item.module;
                    const summary = renderTimelineSummary(item.module, item.counts);

                    return (
                      <tr key={item.id}>
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--color-ink-2)' }}>
                          {item.timestamp || item.date}
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                            {mod?.icon && <ModuleIcon path={mod.icon} size={14} />}
                            <span style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>{label}</span>
                          </div>
                        </td>
                        <td style={{ fontSize: 'var(--text-sm)' }}>
                          <span style={{ color: 'var(--color-ink-1)', fontWeight: 500 }}>
                            {summary}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            type="button"
                            className="btn btn-quiet btn-sm"
                            onClick={() => navigate(`/report/${item.module}`)}
                            title={t('Abrir reporte de {label}', { label })}
                          >
                            {t('Ver Reporte →')}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
