import { useEffect, useRef } from 'react';
import { JobLog } from './JobStatus';
import { MODULES } from '../modules';
import { describeJob, useJobs } from '../lib/jobs';
import { apply, dismiss, review, useAsk } from '../lib/confirm';
import { t } from '../lib/i18n.js';

const TITLES = {
  waiting: t('Revisando qué va a cambiar'),
  ready: t('Esto es lo que va a cambiar'),
  empty: t('No hay nada que cambiar'),
  failed: t('No se pudo revisar'),
};
// Lo que no tiene vuelta va primero.
const GROUPS = [
  { reversible: false, title: t('No se puede deshacer'), tone: 'is-final' },
  { reversible: true, title: t('Se puede deshacer') },
  { reversible: null, title: t('Sin efecto permanente') },
];

function Plan({ plan }) {
  const mixed = new Set(plan.map((p) => p.module)).size > 1;
  return GROUPS.map(({ reversible, title, tone = '' }) => {
    const items = plan.filter((p) => p.reversible === reversible);
    return items.length > 0 && (
      <section key={title} className={`plan-group ${tone}`}>
        <h3>{title} <span className="plan-count">{items.length}</span></h3>
        <ul>
          {items.map((p, i) => (
            <li key={i}>
              {mixed && <strong>{MODULES[p.module]?.label ?? p.module}: </strong>}{p.action}
              {p.names && <ul>{p.names.map((name) => <li key={name}>{name}</li>)}</ul>}
            </li>
          ))}
        </ul>
      </section>
    );
  });
}

function Body({ ask, status, job, error }) {
  const hasLog = status !== 'waiting' && job?.log?.length > 0;
  return (
    <>
      <p className="confirm-what">{describeJob({ ...ask, dryRun: false }).title}</p>
      <div className="confirm-body" tabIndex={status === 'ready' ? 0 : undefined} role={status === 'ready' ? 'region' : undefined} aria-label={status === 'ready' ? t('Cambios') : undefined}>
        {status === 'waiting' && <div className="job-progress is-indeterminate" aria-hidden="true"><span /></div>}
        {status === 'waiting' && <p>{t('Todavía no se toca nada.')}</p>}
        {status === 'ready' && <Plan plan={job.plan} />}
        {status === 'empty' && <p>{t('Lo que elegiste ya está como debe, o ahora no se puede tocar. El motivo está en el detalle.')}</p>}
        {status === 'failed' && <p className="inline-error" role="alert">{error}</p>}
        {hasLog && <details key={status} open={status === 'failed'}><summary>{t('Detalle de la revisión')}</summary><JobLog job={job} /></details>}
      </div>
    </>
  );
}

/** La unica confirmacion de la app: que va a cambiar, y si tiene vuelta, antes de aplicarlo. */
export default function ConfirmRun() {
  const ask = useAsk();
  const jobs = useJobs();
  const dialog = useRef(null);
  const cancelButton = useRef(null);
  const open = !!ask;

  useEffect(() => {
    if (!open) return undefined;
    const el = dialog.current;
    el.showModal();
    cancelButton.current.focus(); // un Enter de mas no aplica nada
    return () => el.close();
  }, [open]);

  const { status, job, error } = ask ? review(ask, jobs) : {};
  const final = job?.plan?.some((p) => p.reversible === false);

  return (
    <dialog ref={dialog} className="confirm" aria-labelledby="confirm-title" onCancel={(e) => { e.preventDefault(); dismiss(); }}>
      {ask && (
        <>
          <div role="status"><h2 id="confirm-title">{TITLES[status]}</h2></div>
          <Body ask={ask} status={status} job={job} error={error} />
          <div className="confirm-actions">
            <button type="button" className="btn btn-secondary" ref={cancelButton} onClick={dismiss}>{status === 'empty' || status === 'failed' ? t('Cerrar') : t('Cancelar')}</button>
            {(status === 'ready' || status === 'waiting') && (
              <button type="button" className={`btn ${final ? 'btn-danger' : 'btn-primary'}`} disabled={status !== 'ready'} onClick={apply}>{t('Aplicar cambios')}</button>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
