import { useState } from 'react';
import AppUpdate from './AppUpdate';
import JobStatus from './JobStatus';
import { useJob } from '../lib/jobs';
import { MODULES, MODULE_KEYS } from '../modules';
import { CHECK_ON_OPEN, DEFAULT_LAYOUT, isDefaultLayout, saveLayout, SIMULATE_FIRST, toggleModule, useFlag, useLayout } from '../lib/prefs';

const THEMES = [
  { value: 'dark', label: 'Oscuro', shows: ['dark'] },
  { value: 'light', label: 'Claro', shows: ['light'] },
  { value: 'system', label: 'Igual que Windows', shows: ['dark', 'light'] },
];

function Section({ id, title, children }) {
  return (
    <section aria-labelledby={id}>
      <h2 className="settings-title" id={id}>{title}</h2>
      <div className="glass-panel">{children}</div>
    </section>
  );
}

function FlagSetting({ flag, label, hint }) {
  const [on, setOn] = useFlag(flag);
  const id = `set-${flag[0]}`;
  return (
    <label className="setting">
      <span className="setting-text"><strong id={id}>{label}</strong><small id={`${id}-hint`}>{hint}</small></span>
      <span className="setting-control">
        <span className="setting-state" aria-hidden="true">{on ? 'Activado' : 'Desactivado'}</span>
        <span className="switch">
          <input type="checkbox" role="switch" aria-labelledby={id} aria-describedby={`${id}-hint`} checked={on} onChange={(e) => setOn(e.target.checked)} />
          <span className="slider" />
        </span>
      </span>
    </label>
  );
}

function ModuleList() {
  const { hidden } = useLayout();
  return (
    <div className="module-list" role="group" aria-labelledby="set-modules">
      {MODULE_KEYS.map((id) => (
        <label className="checkbox-item" key={id}>
          <input type="checkbox" checked={!hidden.includes(id)} onChange={() => toggleModule(id)} />
          <span className="checkbox-label">{MODULES[id].label}<span className="item-subtitle">{MODULES[id].blurb}</span></span>
        </label>
      ))}
    </div>
  );
}

/** Vuelve al orden original, con todos a la vista. Se puede deshacer mientras sigas aqui. */
function LayoutSetting() {
  const layout = useLayout();
  const [before, setBefore] = useState(null);
  const original = isDefaultLayout(layout);
  const reset = () => { setBefore(layout); saveLayout(DEFAULT_LAYOUT); };
  const undo = () => { saveLayout(before); setBefore(null); };
  return (
    <div className="setting">
      <div className="setting-text">
        <strong>Orden y módulos visibles</strong>
        <p role="status">
          {before && original ? 'Listo: orden original y todos los módulos a la vista.'
            : !original ? 'Los personalizaste. Puedes volver al orden original, con todos a la vista.'
              : 'Están en su orden original. El orden se cambia en el Dashboard, con Personalizar.'}
        </p>
      </div>
      <div className="setting-control">
        {before && original
          ? <button type="button" className="btn btn-secondary" onClick={undo}>Deshacer</button>
          : <button type="button" className="btn btn-secondary" disabled={original} onClick={reset}>Restablecer</button>}
      </div>
    </div>
  );
}

export default function Settings({ theme, onTheme, update }) {
  const job = useJob('app-update');
  return (
    <div className="settings">
      <h1>Configuración</h1>

      <Section id="set-updates" title="Versión y actualizaciones">
        <AppUpdate update={update} />
        {job && <JobStatus job={job} />}
        <FlagSetting flag={CHECK_ON_OPEN} label="Buscar al abrir OptiHelx" hint="Consulta en GitHub si hay una versión nueva. Solo se instala cuando tú lo pides." />
      </Section>

      <Section id="set-theme" title="Tema">
        <div className="theme-options" role="radiogroup" aria-labelledby="set-theme">
          {THEMES.map(({ value, label, shows }) => (
            <label className="theme-option" key={value}>
              <span className="theme-sample" aria-hidden="true">
                {shows.map((mode) => <span key={mode} data-theme={mode}><i /><i /><i /></span>)}
              </span>
              <span className="theme-name">
                <input type="radio" name="theme" value={value} checked={theme === value} onChange={() => onTheme(value)} />
                {label}
              </span>
            </label>
          ))}
        </div>
      </Section>

      <Section id="set-dashboard" title="Dashboard">
        <FlagSetting flag={SIMULATE_FIRST} label="Empezar en modo simulación" hint="Los perfiles y Optimizar Todo aparecen con la casilla Simular marcada: enseñan qué harían, sin cambiar nada." />
      </Section>

      <Section id="set-modules" title="Módulos">
        <p className="module-note">Los que quites desaparecen del menú, del Dashboard y de "Escanear Todo". No se borra nada: con Ctrl+K los sigues encontrando. Los perfiles y Optimizar Todo no cambian.</p>
        <ModuleList />
        <LayoutSetting />
      </Section>
    </div>
  );
}
