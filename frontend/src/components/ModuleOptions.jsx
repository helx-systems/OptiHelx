import { useState } from 'react';
import { API_BASE } from '../config';
import ItemCheckboxList from './ItemCheckboxList';
import PlacePicker from './PlacePicker';
import { t } from '../lib/i18n.js';

function Choice({ label, hint, value, options, onChange, disabled }) {
  return (
    <fieldset className="form-group item-group" disabled={disabled}>
      <legend className="form-label">{label}</legend>
      <div className="choice">
        {options.map(([v, text]) => (
          <button key={v} type="button" className={`btn btn-sm${v === value ? ' btn-primary' : ''}`} aria-pressed={v === value} onClick={() => onChange(v)}>
            {text}
          </button>
        ))}
      </div>
      {hint && <p className="field-hint">{hint}</p>}
    </fieldset>
  );
}

function Range({ label, unit, value, onChange, disabled, ...limits }) {
  return (
    <label className="form-group" style={{ display: 'block' }}>
      <span className="form-label">{label}</span>
      <input type="range" className="range-slider" value={value} onChange={(e) => onChange(Number(e.target.value))} disabled={disabled} {...limits} />
      <span className="range-value">{value} {unit}</span>
    </label>
  );
}

/** Las casillas de Actualizaciones, y aparte las que se pidio no volver a ofrecer. */
function Updates({ panel, disabled, children }) {
  const [error, setError] = useState(null);
  const ignored = (panel.raw ?? []).filter((it) => it.ignored);
  const mark = async (id, value) => {
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/updates/ignored`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ignored: value }) });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? t('El servidor respondió {status}', { status: res.status }));
      await panel.load();
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {children({ label: t('Ignorar'), hint: t('No volver a ofrecer esta actualización'), run: (id) => mark(id, true) })}
      {ignored.length > 0 && (
        <details className="ignored">
          <summary>{t('Ignoradas')} ({ignored.length})</summary>
          <ul>
            {ignored.map((it) => (
              <li key={it.id} className="checkbox-row">
                <span className="checkbox-label">{it.name}<span className="item-subtitle">{it.currentVersion} → {it.availableVersion}</span></span>
                <button type="button" className="btn btn-sm btn-quiet" disabled={disabled} onClick={() => mark(it.id, false)} aria-label={`${t('Volver a ofrecer')}: ${it.name}`}>{t('Volver a ofrecer')}</button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** Todo lo que se elige antes de lanzar un modulo: opciones propias y grupos de casillas. */
export default function ModuleOptions({ module, panel, disabled, onSwitchPlan }) {
  const { raw, error, load, groups, selection, options, select, setOptions } = panel;

  if (error) {
    return (
      <div className="inline-error" role="alert" style={{ marginBottom: 'var(--space-3)' }}>
        <span>{t('No se pudieron cargar los elementos: {error}', { error })}</span>
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => load()}>{t('Reintentar')}</button>
      </div>
    );
  }
  if (raw === undefined) return <div className="skeleton" style={{ height: 160, marginBottom: 'var(--space-5)' }} />;

  const filled = groups.filter((g) => g.items.length > 0);
  const lists = (rowAction) => filled.map((g) => {
    const locked = g.ack && !options[g.ack.option];
    return (
      <div key={g.field}>
        {g.ack && (
          <label className="checkbox-item">
            <input type="checkbox" checked={!locked} onChange={(e) => setOptions({ [g.ack.option]: e.target.checked })} disabled={disabled} />
            <span className="checkbox-label" style={{ color: 'var(--color-danger)' }}>{g.ack.label}</span>
          </label>
        )}
        <ItemCheckboxList group={g} selected={selection[g.field] ?? []} onSelect={(ids) => select(g.field, ids)} disabled={disabled || locked} rowAction={rowAction} />
      </div>
    );
  });

  return (
    <>
      {module === 'ram' && (
        <>
          <Choice
            label={t('Modo de limpieza:')}
            hint={options.cleanMode === 'soft'
              ? t('Solo procesos identificados como seguros, desde el umbral.')
              : t('Incluye procesos no identificados sin ventana visible (10 MB o más).')}
            value={options.cleanMode}
            options={[['soft', t('Suave')], ['deep', t('Profundo')]]}
            onChange={(cleanMode) => setOptions({ cleanMode, minRamMB: cleanMode === 'soft' ? 50 : 10 })}
            disabled={disabled}
          />
          <Range label={t('Umbral mínimo de RAM:')} unit="MB" min="10" max="500" step="10" value={options.minRamMB} onChange={(minRamMB) => setOptions({ minRamMB })} disabled={disabled} />
        </>
      )}

      {module === 'devspace' && (
        <PlacePicker
          places={options.places ?? raw?.places ?? ['home']}
          onChange={(places) => setOptions({ places })}
          homeHint={t('Tu carpeta de usuario')}
          disabled={disabled}
        />
      )}

      {module === 'services' && filled.length > 0 && (
        <Choice
          label={t('Inicio de los servicios elegidos:')}
          hint={options.mode === 'demand'
            ? t('Windows los inicia solo cuando algo los pide. Lo que está en marcha sigue hasta reiniciar.')
            : t('Se detienen ahora y no vuelven a iniciar, tampoco si un programa los pide.')}
          value={options.mode}
          options={[['demand', t('Manual (recomendado)')], ['disable', t('Deshabilitado')]]}
          onChange={(mode) => setOptions({ mode })}
          disabled={disabled}
        />
      )}

      {module === 'network' && (
        <div className="form-group">
          <label className="checkbox-item">
            <input type="checkbox" checked={options.bufferbloat} onChange={(e) => setOptions({ bufferbloat: e.target.checked })} disabled={disabled} />
            <span className="checkbox-label">
              {t('Medir latencia bajo carga')}
              <span className="item-subtitle" style={{ color: 'var(--color-warning)' }}>
                {t('Satura la conexión unos segundos a propósito. No lo corras mientras juegas o estás en una llamada.')}
              </span>
            </span>
          </label>
          <p className="field-hint">
            {t('El diagnóstico tarda alrededor de un minuto: encadena ping sostenido, traceroute, MTU y comparación de servidores DNS.')}
          </p>
        </div>
      )}

      {module === 'power' && (raw ?? []).length > 0 && (
        <fieldset className="form-group item-group" disabled={disabled}>
          <legend className="form-label">{t('Cambiar plan de energía:')}</legend>
          <div className="choice is-column">
            {raw.map((plan) => (
              <button key={plan.guid} type="button" className={`btn btn-sm${plan.active ? ' btn-primary' : ''}`} onClick={() => onSwitchPlan(plan.guid)} disabled={plan.active}>
                {plan.name}{plan.active ? t(' (activo)') : ''}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {module === 'updates' ? <Updates panel={panel} disabled={disabled}>{lists}</Updates> : lists()}

      {module === 'cleanup' && selection.cleanCategories?.includes('downloads') && (
        <Range label={t('Antigüedad de descargas a enviar a la Papelera:')} unit={t('días')} min="1" max="365" value={options.downloadsAgeDays} onChange={(downloadsAgeDays) => setOptions({ downloadsAgeDays })} disabled={disabled} />
      )}

      {raw === null && module !== 'cleanup' && module !== 'network' && (
        <p className="field-hint">{t('Todavía no hay nada para elegir: escanea el módulo primero.')}</p>
      )}
      {raw !== null && groups.length > 0 && filled.length === 0 && !(module === 'updates' && raw.length > 0) && (
        <p className="field-hint">{t('El último escaneo no encontró nada para cambiar.')}</p>
      )}
    </>
  );
}
