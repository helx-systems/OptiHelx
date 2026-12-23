import { useLocation } from 'react-router-dom';
import JobStatus from './JobStatus';
import { ack, describeJob, isAcked, isLive, useJobs } from '../lib/jobs';

const MAX_FINISHED = 3;

/** Lo que corre, o termino sin que lo vieras, en las demas pantallas. */
export default function ActivityBar() {
  const { pathname } = useLocation();
  // Los escaneos de un escaneo general se cuentan en el suyo.
  const elsewhere = useJobs().filter((j) => !j.meta.parent && describeJob(j).to !== pathname);
  const live = elsewhere.filter(isLive);
  const finished = elsewhere.filter((j) => !isLive(j) && !isAcked(j)).sort((a, b) => b.finishedAt - a.finishedAt);
  const shown = [...live, ...finished.slice(0, MAX_FINISHED)];

  return (
    <aside className="activity" data-testid="activity" aria-label="Actividad" hidden={shown.length === 0}>
      {shown.map((j) => <JobStatus key={j.key} job={j} link />)}
      {finished.length > 1 && (
        <button type="button" className="btn btn-sm btn-quiet" onClick={() => ack(...finished)}>
          Cerrar los {finished.length} terminados
        </button>
      )}
    </aside>
  );
}
