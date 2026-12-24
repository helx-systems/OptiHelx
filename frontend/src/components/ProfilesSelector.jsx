import { useState, useEffect } from 'react';
import { API_BASE } from '../config';
import { ModuleIcon } from './ModuleIcon';
import JobStatus, { BlockedBy } from './JobStatus';
import { MODULES } from '../modules';
import { launch } from '../lib/confirm';
import { isLive, useBlocker, useJob } from '../lib/jobs';
import { readFlag, SIMULATE_FIRST } from '../lib/prefs';
import { t } from '../lib/i18n.js';

const PROFILE_ACCENTS = {
  gaming: {
    color: 'oklch(70% 0.22 280)', // Violeta / Púrpura gaming vibrante
    bg: 'oklch(70% 0.22 280 / 0.14)',
    border: 'oklch(70% 0.22 280 / 0.35)',
  },
  work: {
    color: 'var(--color-success)', // Verde productivo esmeralda
    bg: 'var(--color-success-soft)',
    border: 'oklch(72% 0.15 155 / 0.35)',
  },
  battery: {
    color: 'var(--color-warning)', // Ámbar cálido de energía
    bg: 'oklch(80% 0.14 80 / 0.14)',
    border: 'oklch(80% 0.14 80 / 0.35)',
  },
  dev: {
    color: 'var(--color-accent)', // Cobalto / Azul desarrollo
    bg: 'var(--color-accent-soft)',
    border: 'oklch(66% 0.17 256 / 0.35)',
  },
};

export default function ProfilesSelector() {
  const [profiles, setProfiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [dryRun, setDryRun] = useState(() => readFlag(SIMULATE_FIRST));
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    async function loadProfiles() {
      try {
        setLoading(true);
        const res = await fetch(`${API_BASE}/profiles`);
        if (!res.ok) throw new Error(t('Error al cargar perfiles de optimización'));
        const json = await res.json();
        if (active) setProfiles(json.profiles || []);
      } catch (err) {
        if (active) setError(err.message);
      } finally {
        if (active) setLoading(false);
      }
    }
    loadProfiles();
    return () => { active = false; };
  }, []);

  const job = useJob('profile');
  const applyingId = isLive(job) ? job.meta.profileId : null;
  // Que modulos toca cada perfil lo sabe el servidor; aca alcanza con no ofrecer
  // dos perfiles a la vez, ni uno real mientras otra cosa cambia Windows.
  const blocker = useBlocker({ key: 'profile', mutates: !dryRun });

  const handleApply = (p) => launch('profile', `/profiles/${p.id}/apply`, { dryRun }, { profileId: p.id, name: p.name });

  if (loading) {
    return (
      <div className="glass-panel" style={{ padding: 'var(--space-4)', marginBottom: 'var(--space-6)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--color-ink-3)', fontSize: 'var(--text-sm)' }}>
          <span
            style={{
              width: 14,
              height: 14,
              border: '2px solid currentColor',
              borderRightColor: 'transparent',
              borderRadius: '50%',
              display: 'inline-block',
              animation: 'spin 0.8s linear infinite',
            }}
          />
          <span>{t('Cargando perfiles de optimización...')}</span>
        </div>
      </div>
    );
  }

  if (error && profiles.length === 0) {
    return (
      <div className="glass-panel" style={{ padding: 'var(--space-4)', marginBottom: 'var(--space-6)', borderLeft: '4px solid var(--color-danger)' }}>
        <div style={{ fontSize: 'var(--text-sm)', color: 'var(--color-danger)' }}>
          {t('No se pudieron cargar los perfiles: {error}', { error })}
        </div>
      </div>
    );
  }

  if (profiles.length === 0) return null;

  return (
    <div
      className="glass-panel"
      style={{
        padding: 'var(--space-5)',
        marginBottom: 'var(--space-6)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 'var(--space-4)',
          marginBottom: 'var(--space-4)',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h2 style={{ fontSize: 'var(--text-lg)', fontWeight: 600, color: 'var(--color-ink)', marginBottom: 'var(--space-1)' }}>
            {t('Perfiles de Optimización en 1 Clic')}
          </h2>
          <p style={{ margin: 0, fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)' }}>
            {t('Aplica ajustes integrales calibrados para flujos de trabajo específicos sin alterar manualmente cada módulo.')}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--text-xs)', color: 'var(--color-ink-2)', cursor: 'pointer', userSelect: 'none' }}>
            <input
              type="checkbox"
              checked={dryRun}
              onChange={(e) => setDryRun(e.target.checked)}
              style={{ accentColor: 'var(--color-accent)' }}
            />
            <span>{t('Simular cambios (dryRun)')}</span>
          </label>
        </div>
      </div>

      {job && (
        <JobStatus job={job}>
          {job.result?.results.some((r) => !r.ok) && (
            <ul className="job-results">
              {job.result.results.filter((r) => !r.ok).map((r) => <li key={r.module}><strong>{MODULES[r.module]?.label ?? r.module}</strong>: {r.error}</li>)}
            </ul>
          )}
        </JobStatus>
      )}
      {!applyingId && <BlockedBy job={blocker} />}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: 'var(--space-4)',
        }}
      >
        {profiles.map((p) => {
          const isApplying = applyingId === p.id;
          const profileAccent = PROFILE_ACCENTS[p.id] || {
            color: 'var(--color-accent)',
            bg: 'var(--color-accent-soft)',
            border: 'oklch(66% 0.17 256 / 0.3)',
          };

          return (
            <div
              key={p.id}
              className="glass-panel"
              style={{
                padding: 'var(--space-4)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                border: isApplying ? `1px solid ${profileAccent.color}` : '1px solid var(--color-rule)',
                borderRadius: 'var(--radius)',
                background: isApplying ? 'var(--color-paper-3)' : 'var(--color-paper-2)',
                transition: 'border-color var(--dur) var(--ease-out), transform var(--dur-fast) var(--ease-out)',
              }}
            >
              <div style={{ marginBottom: 'var(--space-3)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-2)' }}>
                  <span
                    style={{
                      background: profileAccent.bg,
                      border: `1px solid ${profileAccent.border}`,
                      padding: '8px',
                      borderRadius: '10px',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: profileAccent.color,
                      boxShadow: '0 2px 8px -2px rgba(0, 0, 0, 0.2)',
                      flexShrink: 0,
                    }}
                  >
                    <ModuleIcon moduleKey={p.icon || p.id} size={20} />
                  </span>
                  <div>
                    <h3 style={{ fontSize: 'var(--text-sm)', fontWeight: 600, color: 'var(--color-ink)', margin: 0, lineHeight: 1.2 }}>
                      {p.name}
                    </h3>
                    <span style={{ fontSize: '0.7rem', color: 'var(--color-ink-3)', fontFamily: 'var(--font-mono)' }}>
                      {t('{n} módulos encadenados', { n: p.stepCount })}
                    </span>
                  </div>
                </div>
                <p style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-2)', margin: 0, lineHeight: 1.4 }}>
                  {p.desc}
                </p>
              </div>

              <button
                type="button"
                onClick={() => handleApply(p)}
                disabled={!!blocker}
                className={`btn ${dryRun ? 'btn-secondary' : 'btn-primary'}`}
                style={{ width: '100%', fontSize: 'var(--text-xs)', padding: 'var(--space-2)' }}
              >
                {isApplying ? job.dryRun ? t('Revisando…') : t('Aplicando…') : dryRun ? t('Simular Perfil') : t('Activar Perfil')}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
