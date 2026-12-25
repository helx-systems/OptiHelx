import { useState, useCallback, memo } from 'react';
import { useNavigate } from 'react-router-dom';
import { MODULES, MODULE_KEYS } from '../modules';
import { ModuleIcon } from './ModuleIcon';
import SystemTelemetry from './SystemTelemetry';
import HealthScoreCard from './HealthScoreCard';
import ProfilesSelector from './ProfilesSelector';
import { API_BASE } from '../config';
import { DriftNotice } from './Drift';
import JobStatus from './JobStatus';
import { isLive, start, startScan, useBlocker, useJob, usePick } from '../lib/jobs';
import { saveLayout, toggleModule, useLayout, visibleModules } from '../lib/prefs';
import { t } from '../lib/i18n.js';

// memo + useJob propio: el progreso de un escaneo re-renderiza solo su tarjeta.
const ModuleCard = memo(function ModuleCard({ moduleKey, data, onOpen, style, revealIndex }) {
  const job = useJob(`scan:${moduleKey}`);
  const blocker = useBlocker({ key: `scan:${moduleKey}`, modules: [moduleKey] });
  const scanning = isLive(job);
  const mod = MODULES[moduleKey];
  const metrics = data ? mod.metrics(data) : [];
  const stale = !data?.lastScan;

  return (
    <article
      className="glass-panel module-card reveal"
      data-span={mod.span}
      style={{ ...style, '--reveal-index': revealIndex }}
      aria-labelledby={`card-${moduleKey}`}
    >
      <header className="card-header">
        <span className="card-icon"><ModuleIcon path={mod.icon} /></span>
        <div style={{ minWidth: 0 }}>
          <h2 className="card-title" id={`card-${moduleKey}`}>{mod.label}</h2>
          <div className="card-subtitle">
            {stale ? t('Sin escanear') : t('Último escaneo {lastScan}', { lastScan: data.lastScan })}
          </div>
        </div>
      </header>

      <div className="card-body">
        {stale ? (
          <p style={{ margin: 0, color: 'var(--color-ink-3)' }}>{mod.blurb}</p>
        ) : data.error ? (
          <p style={{ margin: 0, color: 'var(--color-ink-3)' }}>{t('Sin datos: el último escaneo no pudo leer todo de Windows.')}</p>
        ) : (
          metrics.map((m) => (
            <div className="metric-row" key={m.label}>
              <span className="metric-label">{m.label}</span>
              <span className={`metric-value ${m.tone || ''}`}>{m.value}</span>
            </div>
          ))
        )}
      </div>

      {job?.status === 'error' && (
        <p className="inline-error" role="alert">{job.error}</p>
      )}

      <footer className="card-footer">
        <button
          className="btn btn-secondary"
          onClick={() => startScan(moduleKey)}
          disabled={!!blocker}
        >
          {scanning ? t('Escaneando…') : blocker ? t('Ocupado') : job?.status === 'error' ? t('Reintentar') : t('Escanear')}
        </button>
        <button className="btn btn-quiet" onClick={() => onOpen(moduleKey)}>
          {t('Abrir')}
        </button>
      </footer>
    </article>
  );
});

export default function Dashboard({ systemStatus, loading, error, refreshFailed, onRefreshStatus }) {
  const navigate = useNavigate();
  const openModule = useCallback((k) => navigate(`/report/${k}`), [navigate]);
  const [customizing, setCustomizing] = useState(false);
  const layout = useLayout();
  const { order, hidden } = layout;
  const visible = visibleModules(layout);
  const moveModule = (id, delta) => {
    const i = order.indexOf(id);
    const next = [...order];
    [next[i], next[i + delta]] = [next[i + delta], next[i]];
    saveLayout({ order: next, hidden });
  };

  const all = useJob('scan-all');
  const scanning = usePick((jobs) => jobs.some((j) => isLive(j) && j.key.startsWith('scan')));
  const handleScanAll = () => start('scan-all', '/scan-all', { modules: visible });

  if (loading) {
    return (
      <div className="dashboard-grid">
        {MODULE_KEYS.slice(0, 6).map((key) => (
          <div key={key} className="glass-panel module-card" data-span={MODULES[key].span} style={{ minHeight: 220, padding: 'var(--space-5)' }}>
            <div className="skeleton" style={{ width: '40%', height: 20, marginBottom: 'var(--space-3)' }} />
            <div className="skeleton" style={{ width: '70%', height: 14, marginBottom: 'var(--space-5)' }} />
            <div className="skeleton" style={{ width: '100%', height: 60 }} />
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="error-wrapper glass-panel">
        <span className="error-icon">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
            <line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
        </span>
        <h2>{t('No se pudo conectar con el backend')}</h2>
        {/* La direccion sale de donde el navegador realmente pide, no de un
            127.0.0.1:3001 hardcodeado: el puerto es configurable por PORT y en
            dev la app vive en el 5173 con proxy. `new URL` resuelve tanto el
            API_BASE relativo actual como uno absoluto si algun dia cambia. */}
        <p style={{ margin: 0 }}>
          {t('El servidor local en {url} no está respondiendo.', { url: new URL(API_BASE, window.location.origin).origin })}{' '}
          {t('Si acabas de abrir OptiHelx, puede que otro programa esté usando ese puerto: ciérralo y vuelve a abrir OptiHelx.')}
        </p>
        <button className="btn btn-secondary" onClick={onRefreshStatus}>{t('Reintentar')}</button>
      </div>
    );
  }

  return (
    <>
      <header style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 'var(--space-4)', marginBottom: 'var(--space-6)', flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 'var(--text-2xl)' }}>{t('Estado del equipo')}</h1>
          <p style={{ margin: 0, color: 'var(--color-ink-3)', fontSize: 'var(--text-sm)' }}>
            {t('Todo corre localmente y los reportes quedan en esta máquina. La app solo sale a internet con los módulos Actualizaciones, Aplicaciones y Red, y solo cuando los usas; al abrirse, consulta en GitHub si hay una versión nueva (se apaga en Configuración).')}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <button className="btn btn-primary" onClick={handleScanAll} disabled={scanning || visible.length === 0} title={t('Escanear todos los módulos visibles')}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
              <path d="M21 3v5h-5" />
              <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
              <path d="M3 21v-5h5" />
            </svg>
            {isLive(all) ? t('Escaneando…') : t('Escanear Todo')}
          </button>
          <a
            className="btn btn-secondary"
            href={`${API_BASE}/system/export?format=markdown`}
            download
            title={t('Exportar informe técnico del sistema en Markdown')}
            style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            {t('Exportar Informe (.md)')}
          </a>
          <button
            className="btn btn-secondary"
            onClick={() => setCustomizing((v) => !v)}
            aria-expanded={customizing}
            aria-controls="panel-personalizar"
          >
            {customizing ? t('Listo') : t('Personalizar')}
          </button>
        </div>
      </header>

      {customizing && (
        <div className="glass-panel" id="panel-personalizar" style={{ padding: 'var(--space-4)', marginBottom: 'var(--space-6)' }}>
          {order.map((id, i) => (
            <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', padding: 'var(--space-1) 0' }}>
              <button
                className="btn btn-sm"
                disabled={i === 0}
                onClick={() => moveModule(id, -1)}
                aria-label={t('Subir {label}', { label: MODULES[id].label })}
                title={t('Mover arriba')}
                style={{ padding: '4px 6px', display: 'inline-flex', alignItems: 'center' }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>
              </button>
              <button
                className="btn btn-sm"
                disabled={i === order.length - 1}
                onClick={() => moveModule(id, 1)}
                aria-label={t('Bajar {label}', { label: MODULES[id].label })}
                title={t('Mover abajo')}
                style={{ padding: '4px 6px', display: 'inline-flex', alignItems: 'center' }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
              </button>
              <label className="checkbox-item" style={{ flex: 1 }}>
                <input type="checkbox" checked={!hidden.includes(id)} onChange={() => toggleModule(id)} />
                <span className="checkbox-label">{MODULES[id].label}</span>
              </label>
            </div>
          ))}
        </div>
      )}

      {all && (
        <div className="glass-panel job-panel">
          <JobStatus job={all}>
            {all.result?.errors && Object.keys(all.result.errors).length > 0 && (
              <ul className="job-results">
                {Object.entries(all.result.errors).map(([m, error]) => <li key={m}><strong>{MODULES[m]?.label ?? m}</strong>: {error}</li>)}
              </ul>
            )}
          </JobStatus>
        </div>
      )}

      {refreshFailed && (
        <div className="inline-error" role="status" style={{ marginBottom: 'var(--space-5)' }}>
          <span>{t('No se pudo actualizar el estado. Se muestran los últimos datos.')}</span>
          <button type="button" className="btn btn-sm btn-secondary" onClick={onRefreshStatus}>{t('Reintentar')}</button>
        </div>
      )}

      <DriftNotice />

      <HealthScoreCard />

      <ProfilesSelector />

      <SystemTelemetry />

      {visible.length === 0 && (
        <div className="empty-wrapper glass-panel">
          <h2>{t('No hay módulos a la vista')}</h2>
          <p style={{ margin: 0 }}>{t('Los quitaste todos. Vuelve a poner los que quieras en Configuración.')}</p>
          <button type="button" className="btn btn-secondary" onClick={() => navigate('/configuracion')}>{t('Abrir Configuración')}</button>
        </div>
      )}

      <div className="dashboard-grid">
        {visible.map((key, i) => (
          <ModuleCard
            key={key}
            moduleKey={key}
            data={systemStatus?.[key]}
            onOpen={openModule}
            revealIndex={i}
          />
        ))}
      </div>
    </>
  );
}
