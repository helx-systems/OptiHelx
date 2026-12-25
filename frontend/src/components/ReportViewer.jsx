import { useState, useEffect, useMemo, useCallback, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import JobStatus, { BlockedBy } from './JobStatus';
import LogViewer from './LogViewer';
import ModuleOptions from './ModuleOptions';
import AppUpdate from './AppUpdate';
import { actionBody, pickedIds, scanBody } from './panelConfig';
import { API_BASE } from '../config';
import { renderReport } from '../lib/markdown';
import { MODULES } from '../modules';
import { launch } from '../lib/confirm';
import { ack, isLive, latest, onJobFinished, startScan, useBlocker, usePick } from '../lib/jobs';
import { useModuleItems } from '../hooks/useModuleItems';
import { language, t } from '../lib/i18n.js';

const languageName = (code) => new Intl.DisplayNames([language()], { type: 'language' }).of(code);

const CleanupBreakdownChart = lazy(() => import('./CleanupBreakdownChart'));

const SCAN_HINTS = {
  updates: t('Busca actualizaciones de winget, pip, npm y Chocolatey. No instala nada sin tu confirmación.'),
  cleanup: t('Mide espacio recuperable en temporales, cachés de navegadores y shaders, descargas y papelera. Solo lectura.'),
  devspace: t('Mide las cachés y busca proyectos donde marques abajo. Solo lectura. Un disco entero puede tardar uno o dos minutos.'),
  integrity: t('Revisa el almacén de componentes (DISM) y los archivos protegidos (SFC). Puede tardar hasta 15 minutos; "Escanear Todo" omite SFC.'),
  startup: t('Analiza programas, servicios y tareas que se inician con tu sesión. Deshabilitar es reversible.'),
  ram: t('Escanea procesos por consumo de RAM, los clasifica por riesgo (seguro, riesgoso, crítico) y te permite liberar memoria de forma selectiva.'),
  network: t('Mide jitter, pérdida, latencia por salto, MTU y DNS. La acción solo limpia la caché DNS: no reduce la latencia.'),
  services: t('Lista los servicios de terceros que inician con Windows y señala los de fabricantes. Permite pasarlos a manual o deshabilitarlos.'),
  power: t('Muestra el plan de energía activo, estado de batería y consumo estimado. Permite cambiar de plan al instante.'),
  apps: t('Lista aplicaciones instaladas vía winget y permite desinstalar varias a la vez de forma silenciosa.'),
  privacy: t('Revisa 19 ajustes de privacidad y búsqueda (telemetría, Cortana, ubicación, etc.) y protege los que elijas.'),
};

/** Ultimo reporte del modulo. Al recargar conserva el que ya se ve. */
function useReport(module) {
  const [state, setState] = useState({ status: 'loading' });
  const load = useCallback(async (signal) => {
    try {
      const res = await fetch(`${API_BASE}/reports/${module}/latest`, { signal });
      if (res.status === 404) return setState({ status: 'empty' });
      if (!res.ok) throw new Error(t('El servidor respondió {status}', { status: res.status }));
      const report = await res.json();
      return setState({ status: 'ready', report });
    } catch (err) {
      return err.name === 'AbortError' ? undefined : setState({ status: 'error', error: err.message });
    }
  }, [module]);
  return [state, load];
}

function CopyButton({ text }) {
  const [label, setLabel] = useState(t('Copiar Markdown'));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setLabel(t('Copiado'));
    } catch {
      setLabel(t('No se pudo copiar'));
    }
  };
  return <button type="button" className="btn btn-secondary btn-sm" onClick={copy} title={t('Copiar el reporte en Markdown')}>{label}</button>;
}

export default function ReportViewer({ module, update }) {
  const navigate = useNavigate();
  const mod = MODULES[module];
  const [report, loadReport] = useReport(module);
  const panel = useModuleItems(module);
  const { load: loadItems, groups, selection, options, select } = panel;
  // Sin memo, marked re-parsearia el reporte con cada linea de la salida.
  const reportHtml = useMemo(() => renderReport(report.report?.content), [report]);

  const job = usePick((all) => latest(all, (key) => key === `scan:${module}` || key === `action:${module}`));
  const scanBlocker = useBlocker({ key: `scan:${module}`, modules: [module] });
  const applyBlocker = useBlocker({ key: `action:${module}`, modules: [module], mutates: true });
  const [finishes, setFinishes] = useState(0); // recarga tambien el registro de acciones

  useEffect(() => {
    const ctrl = new AbortController();
    const load = () => { loadReport(ctrl.signal); loadItems(ctrl.signal); };
    load();
    // Tambien lo cambian los perfiles, Optimizar Todo, deshacer y el escaneo general.
    const off = onJobFinished((j) => {
      if (!j.modules.includes(module)) return;
      load();
      setFinishes((n) => n + 1);
    });
    return () => { off(); ctrl.abort(); };
  }, [module, loadReport, loadItems]);

  if (!mod) {
    return (
      <div className="empty-wrapper glass-panel">
        <h1>{t('Ese módulo no existe')}</h1>
        <button type="button" className="btn btn-secondary" onClick={() => navigate('/')}>{t('Volver al Dashboard')}</button>
      </div>
    );
  }

  // Lo que se lanza ocupa el lugar del resultado anterior, que ya no tendria donde verse.
  const replacing = () => { if (job && !isLive(job)) ack(job); };
  const scan = () => { replacing(); startScan(module, scanBody(module, options)); };
  const run = (body) => { replacing(); launch(`action:${module}`, `/action/${module}`, body); };
  const body = () => actionBody(module, groups, selection, options);
  // Sin la lista a la vista no se ejecuta lo que quedo elegido de antes.
  const listed = !panel.error && panel.raw !== undefined;
  const canRun = module === 'network' || (listed && groups.some((g) => pickedIds(g, selection, options).length > 0));
  // Los de este modulo ya se ven arriba con su avance; se nombra solo el ajeno.
  const foreign = [applyBlocker, scanBlocker].find((b) => b && b.key !== job?.key);

  return (
    <div>
      <div className="page-head">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigate('/')}>{t('← Volver al Dashboard')}</button>
        <h1>{mod.label}</h1>
        {report.report?.content && <CopyButton key={report.report.content} text={report.report.content} />}
      </div>

      <div className="report-container">
        <div className="report-main">
          {module === 'updates' && <section className="glass-panel" aria-label={t('Actualización de OptiHelx')}><AppUpdate update={update} /></section>}
          {job && <div className="glass-panel job-panel"><JobStatus job={job} log /></div>}

          <div className="glass-panel markdown-body">
            {report.status === 'loading' && <div className="skeleton" style={{ height: 240 }} />}
            {report.status === 'empty' && (
              <div className="empty-wrapper">
                <h2>{t('Este módulo todavía no se escaneó')}</h2>
                <p style={{ margin: 0 }}>{mod.blurb ?? mod.description}</p>
              </div>
            )}
            {report.status === 'error' && (
              <div className="inline-error" role="alert">
                <span>{t('No se pudo leer el reporte: {error}', { error: report.error })}</span>
                <button type="button" className="btn btn-sm btn-secondary" onClick={() => loadReport()}>{t('Reintentar')}</button>
              </div>
            )}
            {report.status === 'ready' && (
              <>
                {mod.description && <p className="report-intro">{mod.description}</p>}
                {report.report.language && report.report.language !== language() && (
                  <div className="inline-error is-note" role="status">
                    <span>{t('Este reporte se escribió en {written}. Vuelve a escanear para verlo en {current}; "Escanear Todo", en el Dashboard, los renueva todos.', { written: languageName(report.report.language), current: languageName(language()) })}</span>
                    <button type="button" className="btn btn-sm btn-secondary" onClick={scan} disabled={!!scanBlocker}>{t('Volver a escanear')}</button>
                  </div>
                )}
                {module === 'cleanup' && groups[0] && (
                  <Suspense fallback={<div className="skeleton" style={{ height: 200 }} />}>
                    <CleanupBreakdownChart
                      categories={groups[0].items}
                      selected={Object.fromEntries((selection.cleanCategories ?? []).map((k) => [k, true]))}
                      onToggleCategory={(k) => {
                        const now = selection.cleanCategories ?? [];
                        select('cleanCategories', now.includes(k) ? now.filter((x) => x !== k) : [...now, k]);
                      }}
                      onSelectAllSafe={() => select('cleanCategories', groups[0].items.filter(groups[0].bulk).map(groups[0].id))}
                      onDeselectAll={() => select('cleanCategories', [])}
                    />
                  </Suspense>
                )}
                <div className="markdown-content" dangerouslySetInnerHTML={{ __html: reportHtml }} />
              </>
            )}
          </div>

          <LogViewer key={finishes} module={module} />
        </div>

        <div className="glass-panel options-panel">
          <h2 className="panel-title">{t('Acciones de Control')}</h2>
          <button type="button" className="btn btn-secondary btn-block" onClick={scan} disabled={!!scanBlocker}>
            {t('Escanear módulo')}
          </button>
          {SCAN_HINTS[module] && <p className="field-hint">{SCAN_HINTS[module]}</p>}
          <hr className="rule" />

          <ModuleOptions module={module} panel={panel} disabled={!!(module === 'power' ? applyBlocker : scanBlocker)} onSwitchPlan={(planGuid) => run({ planGuid })} />

          {module !== 'power' && (
            <div className="run-actions">
              <button type="button" className="btn btn-primary btn-block" onClick={() => run(body())} disabled={!!applyBlocker || !canRun}>
                {module === 'network' ? t('Limpiar caché DNS') : t('Revisar y aplicar')}
              </button>
              <p className="field-hint">{t('Antes de cambiar nada verás qué se va a cambiar y podrás cancelar.')}</p>
              {listed && !canRun && !scanBlocker && <p className="field-hint">{t('Selecciona al menos un elemento para habilitar la ejecución.')}</p>}
            </div>
          )}
          <BlockedBy job={foreign} />
        </div>
      </div>
    </div>
  );
}
