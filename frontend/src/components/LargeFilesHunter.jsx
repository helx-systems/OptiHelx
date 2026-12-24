import { useState, useEffect, useMemo } from 'react';
import JobStatus from './JobStatus';
import PlacePicker from './PlacePicker';
import { isLive, start, useConnected, useJob } from '../lib/jobs';
import { API_BASE } from '../config';
import { t } from '../lib/i18n.js';

const THRESHOLD_OPTIONS = [
  { label: '> 100 MB', value: 100 },
  { label: '> 250 MB', value: 250 },
  { label: '> 500 MB', value: 500 },
  { label: '> 1 GB', value: 1024 },
  { label: '> 5 GB', value: 5120 },
];

const launch = (minSizeMB, places) => start('large-files', '/large-files/search', { minSizeMB, places }, { meta: { minSizeMB, places } });

export default function LargeFilesHunter() {
  const [error, setError] = useState(null);
  const [filterCategory, setFilterCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [revealingPath, setRevealingPath] = useState(null);

  const job = useJob('large-files');
  const connected = useConnected();
  const loading = isLive(job) || (!job && connected !== false);
  const data = job?.status === 'done' ? job.result : null;
  const minSizeMB = job?.meta.minSizeMB ?? 250;
  const [chosen, setChosen] = useState(null);
  const places = chosen ?? job?.meta.places ?? ['home'];
  const search = (threshold) => {
    setError(null);
    setFilterCategory('all');
    setSearchQuery('');
    return launch(threshold, places);
  };

  // Primera visita: busca sola. Al volver muestra la busqueda que ya hay, en curso
  // o terminada, en vez de lanzar otra.
  useEffect(() => {
    if (connected && !job) launch(250, ['home']);
  }, [connected, job]);

  const handleReveal = async (filePath) => {
    setRevealingPath(filePath);
    try {
      const res = await fetch(`${API_BASE}/large-files/reveal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || t('No se pudo abrir el Explorador de Windows para este archivo'));
      }
    } catch (err) {
      console.error('Error abriendo explorador:', err);
      setError(err.message);
    } finally {
      setRevealingPath(null);
    }
  };

  const categories = useMemo(() => {
    if (!data?.files) return [];
    const set = new Set(data.files.map((f) => f.category));
    return Array.from(set);
  }, [data]);

  const filteredFiles = useMemo(() => {
    if (!data?.files) return [];
    return data.files.filter((f) => {
      const matchesCategory = filterCategory === 'all' || f.category === filterCategory;
      const matchesSearch = !searchQuery || f.name.toLowerCase().includes(searchQuery.toLowerCase()) || f.path.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesCategory && matchesSearch;
    });
  }, [data, filterCategory, searchQuery]);

  const filteredTotalBytes = useMemo(() => {
    return filteredFiles.reduce((acc, f) => acc + f.sizeBytes, 0);
  }, [filteredFiles]);

  const fmtBytes = (bytes) => {
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  return (
    <div className="large-files-hunter">
      <header style={{ marginBottom: 'var(--space-6)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
          <div>
            <h1 style={{ fontSize: 'var(--text-2xl)', margin: 0 }}>{t('Cazador de Archivos Gigantes')}</h1>
            <p style={{ margin: 'var(--space-1) 0 0 0', color: 'var(--color-ink-3)', fontSize: 'var(--text-sm)' }}>
              {t('Localiza y audita archivos masivos (ISOs, videos, copias de seguridad) ocupando espacio en tus carpetas o en los discos que marques.')}
            </p>
          </div>

          <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)' }}>{t('Umbral de tamaño:')}</span>
            <div style={{ display: 'flex', gap: 'var(--space-1)' }}>
              {THRESHOLD_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`btn btn-sm ${minSizeMB === opt.value ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => search(opt.value)}
                  disabled={loading || !places.length}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </header>

      <div className="glass-panel place-panel">
        <PlacePicker places={places} onChange={setChosen} homeHint={t('Descargas, Documentos, Escritorio, Videos y temporales')} disabled={loading} />
        <button type="button" className="btn btn-primary" onClick={() => search(minSizeMB)} disabled={loading || !places.length}>
          {loading ? t('Buscando…') : t('Buscar')}
        </button>
        <p className="field-hint">{places.length ? t('Un disco entero puede tardar uno o dos minutos. No mira Windows ni los programas instalados en su sitio habitual. Los juegos se desinstalan desde su tienda, no borrando archivos.') : t('Marca al menos un lugar.')}</p>
      </div>

      {/* Tarjeta de Métricas Globales */}
      <div
        className="glass-panel"
        style={{
          padding: 'var(--space-4) var(--space-5)',
          marginBottom: 'var(--space-5)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 'var(--space-4)',
        }}
      >
        <div style={{ display: 'flex', gap: 'var(--space-6)', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)' }}>{t('Espacio total encontrado')}</div>
            <div style={{ fontSize: 'var(--text-xl)', fontWeight: 700, color: 'var(--color-accent)' }}>
              {data ? data.totalFormatted : '—'}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)' }}>{t('Archivos detectados')}</div>
            <div style={{ fontSize: 'var(--text-xl)', fontWeight: 700 }}>
              {data ? data.fileCount === 1 ? t('1 archivo') : t('{n} archivos', { n: data.fileCount }) : '—'}
            </div>
            {data?.fileCount > data?.files.length && <div className="field-hint">{t('Se muestran los {n} mayores', { n: data.files.length })}</div>}
            {data?.incomplete?.length > 0 && <div className="field-hint">{t('Puede faltar algo: Windows no dejó leer algunas carpetas de {disks}', { disks: data.incomplete.map((d) => d[0]).join(', ') })}</div>}
          </div>
          {filterCategory !== 'all' || searchQuery ? (
            <div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)' }}>{t('En vista filtrada')}</div>
              <div style={{ fontSize: 'var(--text-xl)', fontWeight: 600 }}>
                {filteredFiles.length} ({fmtBytes(filteredTotalBytes)})
              </div>
            </div>
          ) : null}
        </div>

        {/* Filtros */}
        <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="input-field"
            placeholder={t('Buscar por nombre...')}
            aria-label={t('Buscar archivos por nombre')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{
              padding: 'var(--space-2) var(--space-3)',
              fontSize: 'var(--text-xs)',
              backgroundColor: 'var(--color-surface-panel)',
              border: '1px solid var(--color-border-subtle)',
              borderRadius: 'var(--radius-sm)',
              color: 'var(--color-ink-1)',
              width: 180,
            }}
          />

          <select
            className="input-field"
            aria-label={t('Categoría de archivo')}
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            style={{
              padding: 'var(--space-2) var(--space-3)',
              fontSize: 'var(--text-xs)',
              backgroundColor: 'var(--color-surface-panel)',
              border: '1px solid var(--color-border-subtle)',
              borderRadius: 'var(--radius-sm)',
              color: 'var(--color-ink-1)',
            }}
          >
            <option value="all">{t('Todas las categorías')}</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>

        </div>
      </div>

      {error && (
        <div className="glass-panel" style={{ padding: 'var(--space-4)', marginBottom: 'var(--space-4)', color: 'var(--color-danger)' }}>
          {error}
        </div>
      )}

      {job && <div className="glass-panel job-panel"><JobStatus job={job} /></div>}

      {/* Lista de Archivos */}
      {loading ? (
        <div className="glass-panel" style={{ padding: 'var(--space-6)' }}>
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton" style={{ height: 48, marginBottom: 'var(--space-3)' }} />
          ))}
        </div>
      ) : !data ? null : filteredFiles.length === 0 ? (
        <div className="empty-wrapper glass-panel">
          {data.fileCount > 0 ? <h2>{t('Ningún archivo coincide con el filtro')}</h2> : (
            <>
              <h2>{t('No se encontraron archivos mayores a {size} MB', { size: minSizeMB })}</h2>
              <p style={{ margin: 0 }}>{t('Prueba con un tamaño menor o marca otro disco.')}</p>
            </>
          )}
        </div>
      ) : (
        <div className="glass-panel" style={{ overflowX: 'auto' }}>
          <table className="scheduler-table">
            <thead>
              <tr>
                <th scope="col">{t('Tamaño')}</th>
                <th scope="col">{t('Categoría')}</th>
                <th scope="col">{t('Archivo y Ruta')}</th>
                <th scope="col">{t('Modificado')}</th>
                <th scope="col" style={{ textAlign: 'right' }}>{t('Acción')}</th>
              </tr>
            </thead>
            <tbody>
              {filteredFiles.map((f) => (
                <tr key={f.path}>
                  <td>
                    <span
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontWeight: 700,
                        fontSize: 'var(--text-sm)',
                        color: f.sizeMB >= 1024 ? 'var(--color-danger)' : 'var(--color-ink-1)',
                      }}
                    >
                      {f.sizeFormatted}
                    </span>
                  </td>
                  <td>
                    <span className="badge badge-neutral" style={{ fontSize: '11px' }}>
                      {f.category}
                    </span>
                  </td>
                  <td style={{ maxWidth: 420 }}>
                    <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)', wordBreak: 'break-all' }}>
                      {f.name}
                    </div>
                    <div
                      style={{
                        fontSize: 'var(--text-xs)',
                        color: 'var(--color-ink-3)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        maxWidth: 400,
                      }}
                      title={f.path}
                    >
                      {f.path}
                    </div>
                  </td>
                  <td style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--color-ink-2)' }}>
                    {f.mtime}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleReveal(f.path)}
                      disabled={revealingPath === f.path}
                      title={t('Mostrar este archivo seleccionado en el Explorador de Windows')}
                    >
                      {revealingPath === f.path ? t('Abriendo…') : t('Abrir carpeta')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
