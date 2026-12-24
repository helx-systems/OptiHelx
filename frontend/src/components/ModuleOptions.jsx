import ItemCheckboxList from './ItemCheckboxList';
import PlacePicker from './PlacePicker';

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

/** Todo lo que se elige antes de lanzar un modulo: opciones propias y grupos de casillas. */
export default function ModuleOptions({ module, panel, disabled, onSwitchPlan }) {
  const { raw, error, load, groups, selection, options, select, setOptions } = panel;

  if (error) {
    return (
      <div className="inline-error" role="alert" style={{ marginBottom: 'var(--space-3)' }}>
        <span>No se pudieron cargar los elementos: {error}</span>
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => load()}>Reintentar</button>
      </div>
    );
  }
  if (raw === undefined) return <div className="skeleton" style={{ height: 160, marginBottom: 'var(--space-5)' }} />;

  const filled = groups.filter((g) => g.items.length > 0);

  return (
    <>
      {module === 'ram' && (
        <>
          <Choice
            label="Modo de limpieza:"
            hint={options.cleanMode === 'soft'
              ? 'Solo procesos identificados como seguros, desde el umbral.'
              : 'Incluye procesos no identificados sin ventana visible (10 MB o más).'}
            value={options.cleanMode}
            options={[['soft', 'Suave'], ['deep', 'Profundo']]}
            onChange={(cleanMode) => setOptions({ cleanMode, minRamMB: cleanMode === 'soft' ? 50 : 10 })}
            disabled={disabled}
          />
          <Range label="Umbral mínimo de RAM:" unit="MB" min="10" max="500" step="10" value={options.minRamMB} onChange={(minRamMB) => setOptions({ minRamMB })} disabled={disabled} />
        </>
      )}

      {module === 'devspace' && (
        <PlacePicker
          places={options.places ?? raw?.places ?? ['home']}
          onChange={(places) => setOptions({ places })}
          homeHint="Tu carpeta de usuario"
          disabled={disabled}
        />
      )}

      {module === 'oemdebloat' && filled.length > 0 && (
        <Choice
          label="Inicio de los servicios elegidos:"
          value={options.mode}
          options={[['demand', 'Manual (recomendado)'], ['disable', 'Deshabilitado']]}
          onChange={(mode) => setOptions({ mode })}
          disabled={disabled}
        />
      )}

      {module === 'network' && (
        <div className="form-group">
          <label className="checkbox-item">
            <input type="checkbox" checked={options.bufferbloat} onChange={(e) => setOptions({ bufferbloat: e.target.checked })} disabled={disabled} />
            <span className="checkbox-label">
              Medir latencia bajo carga
              <span className="item-subtitle" style={{ color: 'var(--color-warning)' }}>
                Satura la conexión unos segundos a propósito. No lo corras mientras juegas o estás en una llamada.
              </span>
            </span>
          </label>
          <p className="field-hint">
            El diagnóstico tarda alrededor de un minuto: encadena ping sostenido, traceroute, MTU y comparación de servidores DNS.
          </p>
        </div>
      )}

      {module === 'power' && (raw ?? []).length > 0 && (
        <fieldset className="form-group item-group" disabled={disabled}>
          <legend className="form-label">Cambiar plan de energía:</legend>
          <div className="choice is-column">
            {raw.map((plan) => (
              <button key={plan.guid} type="button" className={`btn btn-sm${plan.active ? ' btn-primary' : ''}`} onClick={() => onSwitchPlan(plan.guid)} disabled={plan.active}>
                {plan.name}{plan.active ? ' (activo)' : ''}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {filled.map((g) => {
        const locked = g.ack && !options[g.ack.option];
        return (
          <div key={g.field}>
            {g.ack && (
              <label className="checkbox-item">
                <input type="checkbox" checked={!locked} onChange={(e) => setOptions({ [g.ack.option]: e.target.checked })} disabled={disabled} />
                <span className="checkbox-label" style={{ color: 'var(--color-danger)' }}>{g.ack.label}</span>
              </label>
            )}
            <ItemCheckboxList group={g} selected={selection[g.field] ?? []} onSelect={(ids) => select(g.field, ids)} disabled={disabled || locked} />
          </div>
        );
      })}

      {module === 'cleanup' && selection.cleanCategories?.includes('downloads') && (
        <Range label="Antigüedad de descargas a enviar a la Papelera:" unit="días" min="1" max="365" value={options.downloadsAgeDays} onChange={(downloadsAgeDays) => setOptions({ downloadsAgeDays })} disabled={disabled} />
      )}

      {raw === null && module !== 'cleanup' && module !== 'network' && (
        <p className="field-hint">Todavía no hay nada para elegir: escanea el módulo primero.</p>
      )}
      {raw !== null && groups.length > 0 && filled.length === 0 && (
        <p className="field-hint">El último escaneo no encontró nada para cambiar.</p>
      )}
    </>
  );
}
