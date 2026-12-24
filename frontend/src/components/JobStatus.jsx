import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ack, cancel, close, describeJob, isLive, onScreen, outcome, useClosed } from '../lib/jobs';
import { t } from '../lib/i18n.js';

const STATUS_LABEL = {
  running: t('En curso'), cancelling: t('Cancelando'), done: t('Terminado'), error: t('Falló'), cancelled: t('Cancelado'),
};

function Elapsed({ since }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const s = Math.max(0, Math.round((now - since) / 1000));
  return <span className="job-elapsed">{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>;
}

export function JobLog({ job }) {
  const ref = useRef(null);
  const pinned = useRef(true);
  // Sigue la ultima linea dentro de su caja, sin mover la pagina, y suelta el
  // seguimiento si el usuario subio a leer.
  useEffect(() => {
    if (pinned.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [job.log]);

  return (
    <div
      ref={ref}
      className="terminal-body job-log"
      tabIndex={0}
      role="log"
      aria-label={t('Salida de la operación')}
      onScroll={({ currentTarget: el }) => { pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}
    >
      {job.dropped > 0 && <div className="terminal-line">{t('Se omiten las primeras {n} líneas; el registro completo está más abajo.', { n: job.dropped })}</div>}
      {job.log.map((line, i) => <div key={i} className={`terminal-line ${line.type}`}>{line.text}</div>)}
      {job.log.length === 0 && <div className="terminal-line">{t('Todavía sin salida.')}</div>}
    </div>
  );
}

const BAR_PX = 80; // lo que tapa la barra de actividad con un trabajo

/** Si ya se esta en su pantalla, "Ver" es ir hasta el. */
const reveal = (key) => document.querySelector(`main [data-job="${key}"]`)?.scrollIntoView({ block: 'center' });

/**
 * Un trabajo, en cualquier pantalla: que es, como va, como termino y como pararlo.
 *
 * @param {{ job, log?: boolean, link?: boolean, children? }} props
 * `log` muestra la salida; `link` es el aviso de la barra, con el acceso a su pantalla.
 */
export default function JobStatus({ job, log = false, link = false, children }) {
  const live = isLive(job);
  const { title, to } = describeJob(job);
  const pct = job.progress?.percentage;

  const closed = useClosed(job);
  const head = useRef(null);
  const [seen, setSeen] = useState(false);

  // La barra de actividad no repite lo que esta a la vista; si queda fuera por el scroll, si.
  // La primera medida va antes de pintar, para que la barra no parpadee.
  useLayoutEffect(() => {
    if (link || closed) return undefined;
    let leave = null;
    const update = (visible) => {
      if (visible && !leave) leave = onScreen(job.key);
      else if (!visible && leave) { leave(); leave = null; }
      setSeen(visible);
    };
    const { top, bottom } = head.current.getBoundingClientRect();
    update(top >= 0 && bottom <= window.innerHeight - BAR_PX);
    const observer = new IntersectionObserver(
      (entries) => update(entries.at(-1).intersectionRatio >= 0.9),
      { threshold: 0.9, rootMargin: `0px 0px -${BAR_PX}px` },
    );
    observer.observe(head.current);
    return () => { observer.disconnect(); leave?.(); };
  }, [link, closed, job.key]);

  // Verlo terminado en su propia pantalla cuenta como leido.
  useEffect(() => { if (!live && seen && !job.lost) ack(job); }, [live, seen, job]);
  if (closed) return null;

  return (
    <section className="job-status" data-job={job.key} data-status={job.status} aria-label={title}>
      <div className="job-head" ref={head}>
        <span className="job-mark" aria-hidden="true" />
        <div className="job-text">
          <div className="job-title">
            {title} <span className="job-state">{STATUS_LABEL[job.status]}</span>
            {live && <Elapsed since={job.startedAt} />}
          </div>
          <div className="job-outcome" role={job.status === 'error' ? 'alert' : live ? undefined : 'status'}>{outcome(job)}</div>
          {live && job.cancelError && <div className="job-outcome is-error" role="alert">{job.cancelError}</div>}
        </div>
        <div className="job-actions">
          {link && <Link className="btn btn-sm btn-quiet" to={to} onClick={() => reveal(job.key)}>{t('Ver')}</Link>}
          {live && (
            <button type="button" className="btn btn-sm btn-danger" onClick={() => cancel(job)} disabled={job.status === 'cancelling' || !job.id}>
              {job.status === 'cancelling' ? t('Cancelando…') : t('Cancelar')}
            </button>
          )}
          {!live && !log && <button type="button" className="btn btn-sm btn-secondary" onClick={() => (link ? ack : close)(job)}>{t('Cerrar')}</button>}
        </div>
      </div>
      {live && (
        <div
          className={`job-progress${pct == null ? ' is-indeterminate' : ''}`}
          role="progressbar"
          aria-label={t('Avance de {title}', { title })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct ?? undefined}
        >
          <span style={{ width: pct == null ? undefined : `${pct}%` }} />
        </div>
      )}
      {children}
      {log && <JobLog job={job} />}
    </section>
  );
}

/** Por que un boton esta apagado, cuando lo impide un trabajo de otra pantalla. */
export function BlockedBy({ job }) {
  if (!job) return null;
  return <p className="blocked-by">{t('Espera a que termine: {title}.', { title: describeJob(job).title })}</p>;
}
