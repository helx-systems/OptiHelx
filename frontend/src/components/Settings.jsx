import { useState } from 'react';
import AppUpdate from './AppUpdate';
import JobStatus from './JobStatus';
import { useJob } from '../lib/jobs';
import { CHECK_ON_OPEN, SIMULATE_FIRST, useFlag } from '../lib/prefs';

const THEMES = [
  { value: 'dark', label: 'Oscuro', shows: ['dark'] },
  { value: 'light', label: 'Claro', shows: ['light'] },
  { value: 'system', label: 'Igual que Windows', shows: ['dark', 'light'] },
];
const LAYOUT_KEYS = ['moduleOrder', 'hiddenModules'];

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

/** Quita el orden y los modulos ocultos del Dashboard. Se puede deshacer mientras sigas aqui. */
function LayoutSetting() {
  const read = () => LAYOUT_KEYS.map((k) => [k, localStorage.getItem(k)]).filter(([, v]) => v !== null);
  const [saved, setSaved] = useState(read);
  const [removed, setRemoved] = useState([]);
  const reset = () => { saved.forEach(([k]) => localStorage.removeItem(k)); setRemoved(saved); setSaved([]); };
  const undo = () => { removed.forEach(([k, v]) => localStorage.setItem(k, v)); setSaved(removed); setRemoved([]); };
  return (
    <div className="setting">
      <div className="setting-text">
        <strong>Orden y módulos visibles</strong>
        <p role="status">
          {removed.length ? 'Listo: orden original y todos los módulos a la vista.'
            : saved.length ? 'Los personalizaste. Puedes volver al orden original, con todos a la vista.'
              : 'Están en su orden original. Se cambian en el Dashboard, con Personalizar.'}
        </p>
      </div>
      <div className="setting-control">
        {removed.length
          ? <button type="button" className="btn btn-secondary" onClick={undo}>Deshacer</button>
          : <button type="button" className="btn btn-secondary" disabled={!saved.length} onClick={reset}>Restablecer</button>}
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
        <LayoutSetting />
      </Section>
    </div>
  );
}
