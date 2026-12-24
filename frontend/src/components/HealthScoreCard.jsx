import { useState, useEffect, useCallback } from 'react';
import { API_BASE } from '../config';
import { MODULES } from '../modules';
import JobStatus, { BlockedBy } from './JobStatus';
import { launch } from '../lib/confirm';
import { isLive, onJobFinished, useBlocker, useJob } from '../lib/jobs';
import { readFlag, SIMULATE_FIRST } from '../lib/prefs';
import { t } from '../lib/i18n.js';

export default function HealthScoreCard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [dryRun, setDryRun] = useState(() => readFlag(SIMULATE_FIRST));
  const [showDetails, setShowDetails] = useState(false);

  const fetchHealthScore = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch(`${API_BASE}/health-score`);
      if (!res.ok) throw new Error(t('Error al obtener el diagnóstico global'));
      const json = await res.json();
      setData(json);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchHealthScore();
    return onJobFinished(fetchHealthScore);
  }, [fetchHealthScore]);

  const fixes = data?.quickFixes ?? [];
  const job = useJob('optimize');
  const executing = isLive(job);
  const blocker = useBlocker({ key: 'optimize', modules: fixes.map((f) => f.module), mutates: !dryRun });

  const handleQuickOptimize = () => launch('optimize', '/quick-optimize', { dryRun, actions: fixes.map((f) => f.id) });

  if (loading && !data) {
    return (
      <div className="glass-panel" style={{ padding: 'var(--space-5)', marginBottom: 'var(--space-6)' }}>
        <div className="skeleton" style={{ height: 110 }} />
      </div>
    );
  }

  // Sin datos (primera carga fallida) o sin score no se inventa un valor:
  // estado de error honesto con Reintentar.
  if (!data || typeof data.score !== 'number') {
    return (
      <div className="inline-error" role="alert" style={{ marginBottom: 'var(--space-6)' }}>
        <span>{error || t('El diagnóstico de salud no devolvió una puntuación.')}</span>
        <button type="button" className="btn btn-sm btn-secondary" onClick={fetchHealthScore}>{t('Reintentar')}</button>
      </div>
    );
  }

  const { score, grade, badgeTone } = data;
  const unscanned = (data.breakdown || []).filter((b) => b.measured === false).length;

  // Color del score radial / gauge
  const getScoreColor = (s) => {
    if (s >= 90) return 'var(--color-success)';
    if (s >= 75) return 'var(--color-accent)';
    if (s >= 50) return 'var(--color-warning)';
    return 'var(--color-danger)';
  };

  const scoreColor = unscanned ? 'var(--color-warning)' : getScoreColor(score);

  return (
    <div
      className="glass-panel health-score-card"
      style={{
        padding: 'var(--space-5) var(--space-6)',
        marginBottom: 'var(--space-6)',
        borderLeft: `4px solid ${scoreColor}`,
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 'var(--space-6)',
        }}
      >
        {/* Lado Izquierdo: Medidor Radial / Score Principal */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
          <div
            style={{
              width: 76,
              height: 76,
              borderRadius: '50%',
              background: `radial-gradient(closest-side, var(--color-surface-panel) 78%, transparent 80% 100%), conic-gradient(${scoreColor} ${unscanned ? 0 : score}%, var(--color-border-subtle) 0)`,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
            }}
          >
            <span style={{ fontSize: 'var(--text-xl)', fontWeight: 800, fontFamily: 'var(--font-mono)', lineHeight: 1 }}>
              {unscanned ? '–' : score}
            </span>
            <span style={{ fontSize: '9px', color: 'var(--color-ink-3)', marginTop: 2 }}>/100</span>
          </div>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-lg)', fontWeight: 700 }}>{t('Salud del Sistema')}</h2>
              <span className={`badge ${badgeTone}`} style={{ fontSize: '11px' }}>
                {grade}
              </span>
            </div>
            <p style={{ margin: 'var(--space-1) 0 0 0', fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)' }}>
              {unscanned > 0
                ? unscanned === 1 ? t('Falta 1 escaneo para calcular la nota.') : t('Faltan {n} escaneos para calcular la nota.', { n: unscanned })
                : data?.quickFixes?.length
                ? data.quickFixes.length === 1 ? t('1 optimización recomendada para máxima eficiencia.') : t('{n} optimizaciones recomendadas para máxima eficiencia.', { n: data.quickFixes.length })
                : t('Tu sistema se encuentra en estado óptimo.')}
            </p>
          </div>
        </div>

        {/* Centro: Desglose de Pilares en Mini-Barras */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))',
            gap: 'var(--space-3) var(--space-4)',
            flex: '1 1 260px',
            minWidth: 0,
            maxWidth: 480,
          }}
        >
          {data?.breakdown?.map((b) => {
            const maxVal = Number(b.max) || 0;
            const scoreVal = Number(b.score) || 0;
            const pct = maxVal > 0 ? Math.min(100, Math.max(0, Math.round((scoreVal / maxVal) * 100))) : 0;
            return (
              <div key={b.category} style={{ minWidth: 100 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', fontSize: '11px', marginBottom: 2 }}>
                  <span style={{ color: 'var(--color-ink-2)' }}>{b.category}</span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{b.measured === false ? t('Falta') : `${pct}%`}</span>
                </div>
                <div style={{ height: 4, background: 'var(--color-border-subtle)', borderRadius: 2, overflow: 'hidden' }}>
                  <div
                    style={{
                      height: '100%',
                      width: b.measured === false ? 0 : `${pct}%`,
                      background: getScoreColor(pct),
                      transition: 'width 0.4s ease',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* Lado Derecho: Acciones Rápidas */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 'var(--space-2)' }}>
          <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
            <label
              style={{
                fontSize: 'var(--text-xs)',
                color: 'var(--color-ink-3)',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                cursor: 'pointer',
                userSelect: 'none',
              }}
            >
              <input
                type="checkbox"
                checked={dryRun}
                onChange={(e) => setDryRun(e.target.checked)}
                disabled={executing}
              />
              {t('Simular')}
            </label>

            <button
              type="button"
              className="btn btn-primary"
              onClick={handleQuickOptimize}
              disabled={!!blocker || fixes.length === 0}
              style={{
                padding: 'var(--space-2) var(--space-4)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              {executing
                ? job.dryRun ? t('Revisando…') : t('Optimizando…')
                : (data?.quickFixes?.length ?? 0) > 0
                  ? `${t('Optimizar Todo')} (${data.quickFixes.length})`
                  : unscanned > 0 ? t('Escanea primero') : t('Sistema Óptimo')}
            </button>
          </div>

          {data?.quickFixes?.length > 0 && (
            <button
              type="button"
              className="btn-link"
              onClick={() => setShowDetails((v) => !v)}
              style={{
                fontSize: '11px',
                color: 'var(--color-accent)',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                padding: 0,
              }}
            >
              {showDetails ? t('Ocultar sugerencias ▲') : t('Ver qué se optimizará ▼')}
            </button>
          )}
        </div>
      </div>

      {/* Panel Desplegable de Sugerencias */}
      {showDetails && data?.quickFixes?.length > 0 && (
        <div
          style={{
            marginTop: 'var(--space-4)',
            paddingTop: 'var(--space-4)',
            borderTop: '1px solid var(--color-rule)',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: 'var(--space-3)',
          }}
        >
          {data.quickFixes.map((fix) => (
            <div
              key={fix.id}
              style={{
                background: 'var(--color-surface-panel)',
                padding: 'var(--space-3)',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--color-border-subtle)',
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 'var(--text-xs)', color: 'var(--color-ink-1)' }}>
                {fix.title}
              </div>
              <div style={{ fontSize: '11px', color: 'var(--color-ink-3)', marginTop: 2 }}>
                {fix.desc}
              </div>
            </div>
          ))}
          {data.breakdown?.some((b) => b.module === 'updates' && b.score < b.max) && (
            <div
              style={{
                background: 'var(--color-surface-panel)',
                padding: 'var(--space-3)',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--color-border-subtle)',
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 'var(--text-xs)', color: 'var(--color-ink-1)' }}>
                {t('Actualizaciones pendientes')}
              </div>
              <div style={{ fontSize: '11px', color: 'var(--color-ink-3)', marginTop: 2 }}>
                {t('Las actualizaciones de paquetes se seleccionan e instalan desde el módulo Actualizaciones para proteger apps en uso.')}
              </div>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="inline-error" role="alert" style={{ marginTop: 'var(--space-3)' }}>
          <span>{error}</span>
        </div>
      )}

      {!executing && <BlockedBy job={blocker} />}
      {job && (
        <JobStatus job={job}>
          {job.result?.results.length > 0 && (
            <ul className="job-results">
              {job.result.results.map((r) => (
                <li key={r.id}><strong>{MODULES[r.module]?.label ?? r.module}</strong>: {r.success ? t('completado') : t('falló. {error}', { error: r.error })}</li>
              ))}
            </ul>
          )}
        </JobStatus>
      )}
    </div>
  );
}
