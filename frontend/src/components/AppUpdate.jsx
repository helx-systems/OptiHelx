import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { cancel, isLive, start, useBlocker, useJob } from '../lib/jobs';
import { BlockedBy } from './JobStatus';
import { language, t } from '../lib/i18n.js';

/** Boton que baja y abre el instalador. No pinta nada si no hay version nueva. */
export function InstallUpdate({ info, className = '' }) {
  const job = useJob('app-update');
  const blocker = useBlocker({ key: 'app-update', mutates: true });
  if (!info?.installer) return null;
  return (
    <button
      type="button"
      className={`btn btn-primary ${className}`}
      disabled={!!blocker}
      onClick={() => start('app-update', '/update', {}, { meta: { version: info.latest } })}
    >
      {isLive(job) ? t('Actualizando…') : t('Actualizar a {latest}', { latest: info.latest })}
    </button>
  );
}

/** El mismo boton en el menu, salvo en las pantallas que ya lo muestran. */
export function UpdateShortcut({ info }) {
  const { pathname } = useLocation();
  return ['/configuracion', '/report/updates'].includes(pathname) ? null : <InstallUpdate info={info} className="btn-sm" />;
}

/** Avisa antes de que la ventana se cierre sola, para que no parezca que la app se cayo. */
export function ClosingNotice() {
  const job = useJob('app-update');
  const dialog = useRef(null);
  const open = isLive(job) && !!job.progress?.closing;
  useEffect(() => {
    if (!open) return undefined;
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, [open]);
  return (
    <dialog ref={dialog} className="confirm" role="alertdialog" aria-labelledby="closing-title" aria-describedby="closing-text" onCancel={(e) => e.preventDefault()}>
      {open && (
        <>
          <h2 id="closing-title">{t('Actualizando a {version}', { version: job.meta.version })}</h2>
          <div className="confirm-body" id="closing-text">
            <p>{t('OptiHelx se va a cerrar y volverá a abrirse sola en la versión nueva, normalmente en menos de un minuto. No hace falta que la abras.')}</p>
            <p>{t('Si algo falla, vuelve la versión que tienes ahora.')}</p>
          </div>
          <div className="confirm-actions">
            <button type="button" className="btn btn-secondary" disabled={job.status === 'cancelling'} onClick={() => cancel(job)}>{t('Cancelar')}</button>
          </div>
        </>
      )}
    </dialog>
  );
}

function describe({ info, error, checking, checkedAt }, installing) {
  if (installing) return ['', t('Al terminar la descarga, OptiHelx se cierra, se actualiza y vuelve a abrirse sola.')];
  if (checking) return ['', t('Buscando una versión nueva…')];
  if (error) return ['is-error', error];
  if (!info) return ['', t('Todavía no se buscó una versión nueva.')];
  if (info.installer) return ['is-new', t('Hay una versión nueva: {latest}.', { latest: info.latest })];
  const time = new Date(checkedAt).toLocaleTimeString(language(), { hour: '2-digit', minute: '2-digit' });
  return ['is-ok', t('Tienes la última versión. Buscado a las {time}.', { time })];
}

/** Version instalada, que hay publicado y como actualizarse. */
export default function AppUpdate({ update }) {
  const { info, checking, check, connected } = update;
  const job = useJob('app-update');
  const blocker = useBlocker({ key: 'app-update', mutates: true });
  const installing = isLive(job);
  const [tone, text] = describe(update, installing);
  return (
    <div className="setting">
      <div className="setting-text">
        <strong className="app-version">OptiHelx <span>{import.meta.env.VITE_APP_VERSION}</span></strong>
        <p className={`update-state ${tone}`} role="status">{text}</p>
        {info?.installer && !installing && <BlockedBy job={blocker} />}
      </div>
      <div className="setting-control">
        <button type="button" className="btn btn-secondary" disabled={checking || installing || !connected} onClick={check}>
          {checking ? t('Buscando…') : t('Buscar actualizaciones')}
        </button>
        <InstallUpdate info={info} />
      </div>
    </div>
  );
}
