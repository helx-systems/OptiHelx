import { useState, useEffect, useRef, useCallback } from 'react';
import { BrowserRouter, Routes, Route, NavLink, useParams } from 'react-router-dom';
import Dashboard from './components/Dashboard';
import ReportViewer from './components/ReportViewer';
import Scheduler from './components/Scheduler';
import History from './components/History';
import RestoreManager from './components/RestoreManager';
import LargeFilesHunter from './components/LargeFilesHunter';
import ErrorBoundary from './components/ErrorBoundary';
import CommandPalette from './components/CommandPalette';
import ActivityBar from './components/ActivityBar';
import ConfirmRun from './components/ConfirmRun';
import { ClosingNotice, UpdateShortcut } from './components/AppUpdate';
import Settings from './components/Settings';
import { MODULES } from './modules';
import { ModuleIcon } from './components/ModuleIcon';
import { API_BASE } from './config';
import { connectJobs, describeJob, isLive, onJobFinished, useConnected, usePick } from './lib/jobs';
import { useAppUpdate } from './hooks/useAppUpdate';
import { resolveTheme, useLayout, visibleModules } from './lib/prefs';
import { mergeStatus } from './lib/status';
import { t } from './lib/i18n.js';

// `key`: cada modulo es una pantalla nueva. Reusar la anterior dejaba su lista y su
// seleccion a la vista hasta que cargaba la otra, y se podian enviar.
function ModuleRoute({ update }) {
  const { module } = useParams();
  return <ReportViewer key={module} module={module} update={update} />;
}

/** Entrada del menu, marcada mientras algo de esa pantalla corre. */
function NavItem({ to, icon, children, end }) {
  const busy = usePick((all) => all.some((j) => isLive(j) && (
    describeJob(j).to === to || j.modules.some((m) => to === `/report/${m}`)
  )));
  return (
    <NavLink to={to} end={end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
      <ModuleIcon path={icon} size={16} />
      {children}
      {busy && <span className="job-mark" title={t('En curso')} aria-hidden="true" />}
    </NavLink>
  );
}

export default function App() {
  const [systemStatus, setSystemStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const connected = useConnected();
  const isOnline = connected === true;
  const [paletteOpen, setPaletteOpen] = useState(false);
  // tokens.css define los dos modos desde el principio, pero nada seteaba
  // nunca `data-theme`, asi que el modo claro era inalcanzable.
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');

  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const shownTheme = resolveTheme(theme, systemDark);
  const update = useAppUpdate();

  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e) => setSystemDark(e.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  useEffect(() => { document.documentElement.dataset.theme = shownTheme; }, [shownTheme]);
  useEffect(() => { localStorage.setItem('theme', theme); }, [theme]);

  // Atajo global Ctrl+K / Cmd+K para abrir la paleta de comandos
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (e.repeat) return;
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const layout = useLayout();

  const isMountedRef = useRef(true);
  const hasDataRef = useRef(false);

  // El skeleton y la vista de error global existen solo mientras no hay datos.
  // Con datos previos, un refresco fallido los conserva y levanta `refreshFailed`.
  const fetchStatus = useCallback(async ({ maxRetries = 0, retryDelay = 350 } = {}) => {
    if (!hasDataRef.current) {
      setLoading(true);
      setError(null);
    }

    let attempts = 0;
    while (isMountedRef.current) {
      try {
        const res = await fetch(`${API_BASE}/status`);
        if (!res.ok) throw new Error(t('Servidor remoto inalcanzable'));
        const data = await res.json();
        if (!isMountedRef.current) return true;
        hasDataRef.current = true;
        setSystemStatus((prev) => mergeStatus(prev, data));
        setError(null);
        setRefreshFailed(false);
        setLoading(false);
        return true;
      } catch (err) {
        attempts++;
        if (attempts <= maxRetries && isMountedRef.current) {
          await new Promise((resolve) => setTimeout(resolve, retryDelay));
          continue;
        }
        if (!isMountedRef.current) return false;
        if (hasDataRef.current) setRefreshFailed(true);
        else setError(err.message || t('Error de conexión con el backend'));
        setLoading(false);
        return false;
      }
    }
    return false;
  }, []);

  const onRefreshStatus = useCallback(() => fetchStatus({ maxRetries: 25, retryDelay: 350 }), [fetchStatus]);

  useEffect(() => {
    isMountedRef.current = true;

    // Conexión inicial con reintentos silenciosos automáticos mientras arranca el subproceso Node (hasta ~10s)
    fetchStatus({ maxRetries: 30, retryDelay: 350 });

    // Polling periódico cada 30s sin activar skeleton
    const interval = setInterval(() => {
      fetchStatus({ maxRetries: 1, retryDelay: 500 });
    }, 30000);

    const closeJobs = connectJobs();
    const offFinished = onJobFinished(() => fetchStatus({ maxRetries: 2, retryDelay: 400 }));

    return () => {
      isMountedRef.current = false;
      clearInterval(interval);
      offFinished();
      closeJobs();
    };
  }, [fetchStatus]);

  return (
    <BrowserRouter>
      <ErrorBoundary>
        <div className="app-container">
          <CommandPalette
          isOpen={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          onToggleTheme={() => setTheme(shownTheme === 'dark' ? 'light' : 'dark')}
          theme={shownTheme}
        />

        {/* Navigation Glass Bar */}
        <nav className="navbar" aria-label={t('Principal')}>
          <div className="nav-logo">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><rect x="2" y="2" width="20" height="8" rx="2" ry="2"/><rect x="2" y="14" width="20" height="8" rx="2" ry="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg>
            <span>OptiHelx</span>
          </div>

          {/* Botón rápido de búsqueda / Paleta de comandos */}
          <button
            className="btn btn-quiet"
            onClick={() => setPaletteOpen(true)}
            aria-label={t('Abrir paleta de comandos')}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              margin: 'var(--space-2) 0 var(--space-3) 0',
              padding: 'var(--space-2) var(--space-3)',
              backgroundColor: 'var(--color-paper-2)',
              border: '1px solid var(--color-border-subtle)',
              borderRadius: 'var(--radius-md, 8px)',
              fontSize: 'var(--text-xs)',
              color: 'var(--color-ink-3)',
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              {t('Buscar...')}
            </span>
            <kbd style={{ fontSize: '0.65rem', padding: '1px 5px', border: '1px solid var(--color-border-subtle)', borderRadius: 3 }}>Ctrl+K</kbd>
          </button>

          {/* Rail con los modulos y vistas principales */}
          <div className="nav-links">
            <span className="nav-section-title">{t('Principal')}</span>
            <NavItem to="/" icon="M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z" end>{t('Dashboard')}</NavItem>
            <NavItem to="/historial" icon="M3 3v5h5M3.05 13A9 9 0 1 0 6 5.3L3 8M12 7v5l4 2">{t('Historial')}</NavItem>
            <NavItem to="/restauracion" icon="M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0z">{t('Restauración')}</NavItem>
            <NavItem to="/archivos-grandes" icon="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z">{t('Archivos Grandes')}</NavItem>
            <NavItem to="/scheduler" icon="M12 6v6l4 2M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z">{t('Programador')}</NavItem>

            {visibleModules(layout).length > 0 && <span className="nav-section-title">{t('Módulos de Optimización')}</span>}
            {visibleModules(layout).map((key) => (
              <NavItem key={key} to={`/report/${key}`} icon={MODULES[key].icon}>{MODULES[key].label}</NavItem>
            ))}
          </div>

          {/* Fuera del scroll de los modulos: Configuracion siempre esta a la vista. */}
          <div className="nav-foot">
          <UpdateShortcut info={update.info} />
          <NavItem to="/configuracion" icon="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6">{t('Configuración')}</NavItem>

          {/* role=status para que un lector de pantalla anuncie el cambio de
              conexion, que antes solo se comunicaba por color. */}
          <div className="status-badge" role="status">
            <span className={`status-dot ${isOnline ? 'online' : connected === false ? 'offline' : ''}`} />
            <span>{isOnline ? t('Conectado') : connected === false ? t('Sin conexión') : t('Conectando…')}</span>
          </div>
          </div>
        </nav>

        {/* Central Router Container */}
        <div className="main-column">
        <main className="main-content">
            <Routes>
              <Route 
                path="/" 
                element={
                  <Dashboard 
                    systemStatus={systemStatus} 
                    loading={loading} 
                    error={error} 
                    refreshFailed={refreshFailed}
                    onRefreshStatus={onRefreshStatus} 
                  /> 
                } 
              />
              <Route path="/report/:module" element={<ModuleRoute update={update} />} />
              <Route path="/historial" element={<History />} />
              <Route path="/restauracion" element={<RestoreManager />} />
              <Route path="/archivos-grandes" element={<LargeFilesHunter />} />
              <Route path="/scheduler" element={<Scheduler />} />
              <Route path="/configuracion" element={<Settings theme={theme} onTheme={setTheme} update={update} />} />
            </Routes>
        </main>
        <ActivityBar />
        </div>
        <ConfirmRun />
        <ClosingNotice />
        </div>
      </ErrorBoundary>
    </BrowserRouter>
  );
}
