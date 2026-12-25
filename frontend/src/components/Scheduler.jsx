import { useState, useEffect, useCallback, Fragment } from 'react';
import { API_BASE } from '../config';
import { ModuleIcon } from './ModuleIcon';
import JobStatus from './JobStatus';
import { isLive, latest, onJobFinished, start, usePick } from '../lib/jobs';
import { language, t } from '../lib/i18n.js';
import { stateLabel } from '../lib/status';

const WEEKDAYS = [
  { value: 'MON', label: t('Lun') },
  { value: 'TUE', label: t('Mar') },
  { value: 'WED', label: t('Mié') },
  { value: 'THU', label: t('Jue') },
  { value: 'FRI', label: t('Vie') },
  { value: 'SAT', label: t('Sáb') },
  { value: 'SUN', label: t('Dom') },
];

const AVAILABLE_PROFILES = [
  {
    id: 'dev',
    name: t('Mantenimiento & Limpieza Dev'),
    desc: t('Purga cachés de compiladores y temporales, renueva DNS y libera memoria en reposo.'),
    defaultTime: '03:00',
    defaultDays: ['SUN'],
    color: 'var(--color-primary)',
    bg: 'var(--color-accent-soft)',
    icon: 'dev',
  },
  {
    id: 'gaming',
    name: t('Perfil Gaming & Latencia'),
    desc: t('Aceleración GPU con HAGS, GameDVR y supresión de diálogos para evitar caídas de FPS.'),
    defaultTime: '18:00',
    defaultDays: ['FRI', 'SAT'],
    color: 'oklch(70% 0.22 280)',
    bg: 'oklch(70% 0.22 280 / 0.14)',
    icon: 'gaming',
  },
  {
    id: 'work',
    name: t('Productividad & Oficina'),
    desc: t('Privacidad de red, telemetría reducida y optimización de indexación local.'),
    defaultTime: '08:30',
    defaultDays: ['MON'],
    color: 'var(--color-success)',
    bg: 'var(--color-success-soft)',
    icon: 'work',
  },
  {
    id: 'battery',
    name: t('Laptop & Ahorro de Batería'),
    desc: t('Minimiza la actividad en segundo plano y desactiva precargas para prolongar la autonomía.'),
    defaultTime: '09:00',
    defaultDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
    color: 'var(--color-warning)',
    bg: 'oklch(80% 0.14 80 / 0.14)',
    icon: 'battery',
  },
];

// El mismo nombre que arma el servidor (lib/automation.js, buildProfileTaskName).
const profileTask = (id) => `Optimizador_Profile_${id[0].toUpperCase()}${id.slice(1)}`;
const isOn = (status) => ['ready', 'running'].includes((status ?? '').toLowerCase());
const ADMIN_NOTE = t('Necesita administrador y las tareas programadas corren sin él: no se puede programar.');
const ADMIN_TASK_NOTE = t('Esta tarea no puede aplicarse sin administrador: falla en cada ejecución. Puedes eliminarla.');

export default function Scheduler() {
  const [activeTab, setActiveTab] = useState('profiles'); // 'profiles' | 'modules' | 'history'
  const [tasks, setTasks] = useState([]);
  const [scheduledProfiles, setScheduledProfiles] = useState([]);
  const [history, setHistory] = useState([]);
  const [adminProfiles, setAdminProfiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [editingItem, setEditingItem] = useState(null); // { type: 'profile' | 'module', id: string, name: string }
  const [scheduleError, setScheduleError] = useState(null);
  const job = usePick((all) => latest(all, (key) => key.startsWith('schedule:')));
  // Texto y no lista: usePick compara por identidad.
  const busyTasks = usePick((all) => all.filter((j) => isLive(j) && j.key.startsWith('schedule:')).map((j) => j.key).join('|')).split('|');
  const isBusy = (task) => busyTasks.includes(`schedule:${task}`);

  const [frequency, setFrequency] = useState('weekly');
  const [time, setTime] = useState('03:00');
  const [days, setDays] = useState(['SUN']);
  const [intervalDays, setIntervalDays] = useState(1);

  const fetchData = useCallback(async (signal) => {
    try {
      const get = async (path) => {
        const res = await fetch(`${API_BASE}${path}`, { signal });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error || t('El servidor respondió {status}', { status: res.status }));
        return body;
      };
      const [modules, profiles, runs, catalog] = await Promise.all([get('/scheduler'), get('/scheduler/profiles'), get('/scheduler/history'), get('/profiles')]);
      setAdminProfiles(catalog.profiles.filter((p) => p.requiresAdmin).map((p) => p.id));
      setTasks(modules.tasks);
      setScheduledProfiles(profiles.profiles);
      setHistory(runs.history);
      setError(null);
    } catch (err) {
      if (err.name !== 'AbortError') {
        setError(err.message);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchData(ctrl.signal);
    const off = onJobFinished((j) => { if (j.key.startsWith('schedule:')) fetchData(ctrl.signal); });
    return () => { off(); ctrl.abort(); };
  }, [fetchData]);

  const scheduleProfile = (body) => start(`schedule:${profileTask(body.profileId)}`, '/scheduler/profiles', body);

  const handleToggleModule = (task, status) => start(`schedule:${task}`, `/scheduler/${task}/toggle`, { enable: !isOn(status) });
  const handleToggleProfile = (task, status) => start(`schedule:${task}`, `/scheduler/profiles/${task}/toggle`, { enable: !isOn(status) });
  const handleDeleteProfile = (task) => {
    if (confirm(t('¿Eliminar la tarea programada \'{task}\' del sistema?', { task }))) {
      start(`schedule:${task}`, `/scheduler/profiles/${task}`, {}, { method: 'DELETE' });
    }
  };

  // Abrir editor de horario
  const openScheduleEditor = (type, id, defaultTimeVal = '03:00', defaultDaysVal = ['SUN']) => {
    setEditingItem({ type, id });
    setScheduleError(null);
    setFrequency('weekly');
    setTime(defaultTimeVal);
    setDays(defaultDaysVal);
    setIntervalDays(1);
  };

  const closeScheduleEditor = () => {
    setEditingItem(null);
    setScheduleError(null);
  };

  const toggleDay = (value) => {
    setDays((prev) => prev.includes(value) ? prev.filter((d) => d !== value) : [...prev, value]);
  };

  // Guardar horario (perfil o módulo)
  const saveSchedule = () => {
    if (frequency === 'weekly' && days.length === 0) {
      setScheduleError(t('Selecciona al menos un día.'));
      return;
    }
    const { type, id } = editingItem;
    const body = { frequency, time, ...(frequency === 'weekly' ? { days } : { intervalDays }) };
    if (type === 'profile') scheduleProfile({ ...body, profileId: id });
    else start(`schedule:${id}`, `/scheduler/${id}/reschedule`, body);
    closeScheduleEditor();
  };

  // Preajuste rápido con 1 clic
  const applyPreset = (profileId, presetTime, presetDays) => scheduleProfile({ profileId, frequency: 'weekly', time: presetTime, days: presetDays });

  if (loading) {
    return (
      <div className="glass-panel" style={{ padding: '2rem' }}>
        <h1 className="panel-title">{t('Programador de Tareas y Automatización')}</h1>
        {[1, 2, 3].map((i) => (
          <div key={i} className="skeleton" style={{ width: '100%', height: '50px', marginBottom: '1rem' }} />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="error-wrapper glass-panel">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: 'var(--color-warning)', marginBottom: '1rem' }}>
          <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
          <line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
        <h3>{t('Error al consultar el Programador de Tareas')}</h3>
        <p style={{ color: 'var(--color-ink-3)', marginTop: '0.5rem' }}>{error}</p>
        <button className="btn btn-secondary" style={{ marginTop: '1.5rem', width: 'auto' }} onClick={() => fetchData()}>
          {t('Reintentar')}
        </button>
      </div>
    );
  }

  return (
    <div className="glass-panel" style={{ padding: '2rem' }}>
      <header style={{ marginBottom: '1.5rem' }}>
        <h1 className="panel-title" style={{ fontSize: 'var(--text-xl)', marginBottom: '0.25rem' }}>
          {t('Automatización y Mantenimiento Autónomo')}
        </h1>
        <p style={{ color: 'var(--color-ink-3)', fontSize: 'var(--text-sm)', margin: 0 }}>
          {t('Configura rutinas periódicas en Windows Task Scheduler que corren en segundo plano sin necesidad de abrir la aplicación.')}
        </p>

        {/* Selector de pestañas */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '1.25rem', borderBottom: '1px solid var(--color-rule)', paddingBottom: '0.75rem' }}>
          <button
            className={`btn ${activeTab === 'profiles' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ width: 'auto', padding: '0.4rem 1rem', fontSize: 'var(--text-sm)' }}
            onClick={() => { setActiveTab('profiles'); setEditingItem(null); }}
          >
            {t('Perfiles de Mantenimiento')}
          </button>
          <button
            className={`btn ${activeTab === 'modules' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ width: 'auto', padding: '0.4rem 1rem', fontSize: 'var(--text-sm)' }}
            onClick={() => { setActiveTab('modules'); setEditingItem(null); }}
          >
            {t('Escaneos por Módulo')}
          </button>
          <button
            className={`btn ${activeTab === 'history' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ width: 'auto', padding: '0.4rem 1rem', fontSize: 'var(--text-sm)' }}
            onClick={() => { setActiveTab('history'); setEditingItem(null); }}
          >
            {t('Historial de Ejecución')} ({history.length})
          </button>
        </div>
      </header>

      {job && <JobStatus job={job} />}

      {/* PESTAÑA 1: PERFILES DE AUTOMATIZACIÓN */}
      {activeTab === 'profiles' && (
        <div>
          {/* Preajustes recomendados con 1 clic */}
          <section style={{ marginBottom: '2rem', padding: '1rem', background: 'var(--color-paper-3)', borderRadius: 'var(--radius)', border: '1px solid var(--color-rule)' }}>
            <h3 style={{ fontSize: 'var(--text-sm)', color: 'var(--color-ink-2)', marginBottom: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              {t('Preajustes Recomendados (Activación Directa)')}
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0.75rem' }}>
              <div style={{ padding: '0.75rem', background: 'var(--color-paper)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-rule)' }}>
                <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>{t('Mantenimiento Semanal')}</div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)', margin: '0.2rem 0 0.6rem' }}>
                  {t('Perfil Dev: Domingos 03:00 AM')}
                </div>
                <button
                  className="btn btn-secondary"
                  style={{ width: '100%', fontSize: 'var(--text-xs)', padding: '0.35rem 0.6rem' }}
                  onClick={() => applyPreset('dev', '03:00', ['SUN'])}
                  disabled={isBusy(profileTask('dev'))}
                >
                  {t('Programar Rutina')}
                </button>
              </div>

              <div style={{ padding: '0.75rem', background: 'var(--color-paper)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-rule)' }}>
                <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>{t('Optimización Gaming')}</div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)', margin: '0.2rem 0 0.6rem' }}>
                  {t('Perfil Gaming: Viernes y Sábados 18:00')}
                </div>
                <button
                  className="btn btn-secondary"
                  style={{ width: '100%', fontSize: 'var(--text-xs)', padding: '0.35rem 0.6rem' }}
                  onClick={() => applyPreset('gaming', '18:00', ['FRI', 'SAT'])}
                  disabled={adminProfiles.includes('gaming') || isBusy(profileTask('gaming'))}
                >
                  {t('Programar Rutina')}
                </button>
                {adminProfiles.includes('gaming') && <p className="field-hint">{ADMIN_NOTE}</p>}
              </div>

              <div style={{ padding: '0.75rem', background: 'var(--color-paper)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-rule)' }}>
                <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>{t('Oficina & Telemetría')}</div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)', margin: '0.2rem 0 0.6rem' }}>
                  {t('Perfil Oficina: Lunes 08:30 AM')}
                </div>
                <button
                  className="btn btn-secondary"
                  style={{ width: '100%', fontSize: 'var(--text-xs)', padding: '0.35rem 0.6rem' }}
                  onClick={() => applyPreset('work', '08:30', ['MON'])}
                  disabled={adminProfiles.includes('work') || isBusy(profileTask('work'))}
                >
                  {t('Programar Rutina')}
                </button>
                {adminProfiles.includes('work') && <p className="field-hint">{ADMIN_NOTE}</p>}
              </div>
            </div>
          </section>

          {/* Grilla de Perfiles */}
          <h3 style={{ fontSize: 'var(--text-md)', marginBottom: '1rem' }}>{t('Perfiles Configurables')}</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', gap: '1rem' }}>
            {AVAILABLE_PROFILES.map((prof) => {
              const taskInfo = scheduledProfiles.find((task) => task.profileId === prof.id);
              const isRegistered = Boolean(taskInfo);
              const profStatus = (taskInfo?.status || '').toLowerCase();
              const isEnabled = isOn(profStatus);
              const isEditing = editingItem && editingItem.type === 'profile' && editingItem.id === prof.id;
              const needsAdmin = adminProfiles.includes(prof.id);

              return (
                <div
                  key={prof.id}
                  style={{
                    border: `1px solid ${isRegistered ? 'var(--color-primary)' : 'var(--color-rule)'}`,
                    borderRadius: 'var(--radius)',
                    padding: '1.25rem',
                    background: 'var(--color-paper)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                        <span
                          style={{
                            background: prof.bg || 'var(--color-paper-3)',
                            border: `1px solid ${prof.color}`,
                            padding: '6px',
                            borderRadius: '8px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: prof.color,
                            flexShrink: 0,
                          }}
                        >
                          <ModuleIcon moduleKey={prof.icon || prof.id} size={18} />
                        </span>
                        <span style={{ fontWeight: 600, fontSize: 'var(--text-md)', color: 'var(--color-ink)' }}>
                          {prof.name}
                        </span>
                      </div>
                      {isRegistered ? (
                        <span
                          style={{
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            color: isEnabled ? 'var(--color-success)' : 'var(--color-ink-3)',
                            background: isEnabled ? 'var(--color-success-soft)' : 'var(--color-paper-3)',
                            padding: '0.2rem 0.5rem',
                            borderRadius: '4px',
                            border: `1px solid ${isEnabled ? 'var(--color-success)' : 'var(--color-rule)'}`,
                          }}
                        >
                          {stateLabel(taskInfo.status)}
                        </span>
                      ) : (
                        <span style={{ fontSize: '0.75rem', color: 'var(--color-ink-3)' }}>{t('No programada')}</span>
                      )}
                    </div>
                    <p style={{ color: 'var(--color-ink-2)', fontSize: 'var(--text-xs)', margin: '0 0 1rem', lineHeight: '1.4' }}>
                      {prof.desc}
                    </p>
                    {isRegistered && (
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-3)', marginBottom: '1rem' }}>
                        {t('Próxima ejecución:')} <strong>{taskInfo.nextRun || t('No especificada')}</strong>
                      </div>
                    )}
                  </div>

                  <div>
                    {needsAdmin && <p className="field-hint" style={{ marginBottom: '0.75rem' }}>{isRegistered ? ADMIN_TASK_NOTE : ADMIN_NOTE}</p>}
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      {isRegistered && (
                        <>
                          <button
                            className="btn btn-secondary"
                            style={{ width: 'auto', padding: '0.35rem 0.7rem', fontSize: 'var(--text-xs)', color: 'var(--color-danger)' }}
                            onClick={() => handleDeleteProfile(taskInfo.taskName)}
                            disabled={isBusy(taskInfo.taskName)}
                          >
                            {t('Eliminar')}
                          </button>
                          {!needsAdmin && (
                            <label className="switch">
                              <input
                                type="checkbox"
                                checked={isEnabled}
                                disabled={isBusy(taskInfo.taskName)}
                                onChange={() => handleToggleProfile(taskInfo.taskName, taskInfo.status)}
                              />
                              <span className="slider"></span>
                            </label>
                          )}
                        </>
                      )}
                      <button
                        className={`btn ${isRegistered ? 'btn-secondary' : 'btn-primary'}`}
                        style={{ width: 'auto', padding: '0.35rem 0.8rem', fontSize: 'var(--text-xs)' }}
                        onClick={() => isEditing ? closeScheduleEditor() : openScheduleEditor('profile', prof.id, prof.defaultTime, prof.defaultDays)}
                        disabled={needsAdmin || isBusy(profileTask(prof.id))}
                      >
                        {isEditing ? t('Cerrar') : isRegistered ? t('Modificar Horario') : t('Programar Tarea')}
                      </button>
                    </div>

                    {/* Editor en línea para este perfil */}
                    {isEditing && (
                      <div className="schedule-editor" style={{ marginTop: '1rem' }}>
                        <div className="schedule-editor-row">
                          <label className="form-label" style={{ marginBottom: 0 }}>{t('Frecuencia:')}</label>
                          <div className="schedule-freq-toggle">
                            <button
                              className={`btn ${frequency === 'weekly' ? 'btn-primary' : 'btn-secondary'}`}
                              style={{ width: 'auto', padding: '0.3rem 0.8rem', fontSize: 'var(--text-xs)' }}
                              onClick={() => setFrequency('weekly')}
                            >
                              {t('Semanal')}
                            </button>
                            <button
                              className={`btn ${frequency === 'daily' ? 'btn-primary' : 'btn-secondary'}`}
                              style={{ width: 'auto', padding: '0.3rem 0.8rem', fontSize: 'var(--text-xs)' }}
                              onClick={() => setFrequency('daily')}
                            >
                              {t('Diaria')}
                            </button>
                          </div>
                        </div>

                        <div className="schedule-editor-row">
                          <label className="form-label" style={{ marginBottom: 0 }}>{t('Hora:')}</label>
                          <input
                            type="time" aria-label={t('Hora:')}
                            value={time}
                            onChange={(e) => setTime(e.target.value)}
                            className="schedule-time-input"
                          />
                        </div>

                        {frequency === 'weekly' ? (
                          <div className="schedule-editor-row">
                            <label className="form-label" style={{ marginBottom: 0 }}>{t('Días:')}</label>
                            <div className="schedule-days-picker">
                              {WEEKDAYS.map((d) => (
                                <button
                                  key={d.value}
                                  className={`schedule-day-btn ${days.includes(d.value) ? 'active' : ''}`} aria-pressed={days.includes(d.value)}
                                  onClick={() => toggleDay(d.value)}
                                >
                                  {d.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <div className="schedule-editor-row">
                            <label className="form-label" style={{ marginBottom: 0 }}>{t('Cada cuántos días:')}</label>
                            <input
                              type="number" aria-label={t('Cada cuántos días:')}
                              min="1"
                              max="365"
                              value={intervalDays}
                              onChange={(e) => setIntervalDays(parseInt(e.target.value, 10) || 1)}
                              className="schedule-interval-input"
                            />
                          </div>
                        )}

                        {scheduleError && (
                          <p style={{ color: 'var(--color-danger)', fontSize: '0.8rem', margin: '0.5rem 0 0' }}>{scheduleError}</p>
                        )}

                        <div className="schedule-editor-row" style={{ justifyContent: 'flex-end', marginTop: '0.5rem' }}>
                          <button
                            className="btn btn-primary"
                            style={{ width: 'auto', padding: '0.4rem 1rem', fontSize: 'var(--text-xs)' }}
                            onClick={saveSchedule}
                          >
                            {t('Guardar en Task Scheduler')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* PESTAÑA 2: ESCANEOS POR MÓDULO */}
      {activeTab === 'modules' && (
        <div style={{ overflowX: 'auto' }}>
          {tasks.length === 0 ? (
            <div className="empty-wrapper">
              <p>{t('No se encontraron tareas de escaneo registradas.')}</p>
            </div>
          ) : (
            <table className="scheduler-table">
              <thead>
                <tr>
                  <th>{t('Módulo')}</th>
                  <th>{t('Próxima Ejecución')}</th>
                  <th>{t('Estado')}</th>
                  <th style={{ textAlign: 'right' }}>{t('Acción')}</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((task) => {
                  const taskStatus = (task?.status || '').toLowerCase();
                  const isEnabled = isOn(taskStatus);
                  const isEditing = editingItem && editingItem.type === 'module' && editingItem.id === task.name;
                  return (
                    <Fragment key={task.name}>
                      <tr>
                        <td style={{ fontWeight: '500' }}>
                          {task.name.replace('_Weekly', '').replace('_Monthly', '')}
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-ink-3)', fontWeight: 'normal', marginTop: '0.2rem' }}>
                            {task.name}
                          </div>
                        </td>
                        <td style={{ color: 'var(--color-ink-3)', fontSize: '0.9rem' }}>
                          {task.nextRun || t('No programada')}
                        </td>
                        <td>
                          <span
                            style={{
                              fontSize: '0.8rem',
                              fontWeight: '600',
                              color: isEnabled ? 'var(--color-success)' : 'var(--color-ink-3)',
                              background: isEnabled ? 'var(--color-success-soft)' : 'var(--color-paper-3)',
                              padding: '0.2rem 0.5rem',
                              borderRadius: '4px',
                              border: `1px solid ${isEnabled ? 'var(--color-success)' : 'var(--color-rule)'}`,
                            }}
                          >
                            {stateLabel(task.status)}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'flex-end', alignItems: 'center' }}>
                            <button
                              className="btn btn-secondary"
                              style={{ width: 'auto', padding: '0.4rem 0.8rem', fontSize: '0.8rem' }}
                              onClick={() => isEditing ? closeScheduleEditor() : openScheduleEditor('module', task.name)}
                              disabled={isBusy(task.name)}
                            >
                              {isEditing ? t('Cerrar') : t('Configurar horario')}
                            </button>
                            <label className="switch">
                              <input
                                type="checkbox"
                                checked={isEnabled}
                                disabled={isBusy(task.name)}
                                onChange={() => handleToggleModule(task.name, task.status)}
                              />
                              <span className="slider"></span>
                            </label>
                          </div>
                        </td>
                      </tr>
                      {isEditing && (
                        <tr>
                          <td colSpan={4}>
                            <div className="schedule-editor">
                              <div className="schedule-editor-row">
                                <label className="form-label" style={{ marginBottom: 0 }}>{t('Frecuencia:')}</label>
                                <div className="schedule-freq-toggle">
                                  <button
                                    className={`btn ${frequency === 'weekly' ? 'btn-primary' : 'btn-secondary'}`}
                                    style={{ width: 'auto', padding: '0.4rem 1rem', fontSize: '0.8rem' }}
                                    onClick={() => setFrequency('weekly')}
                                  >
                                    {t('Semanal')}
                                  </button>
                                  <button
                                    className={`btn ${frequency === 'daily' ? 'btn-primary' : 'btn-secondary'}`}
                                    style={{ width: 'auto', padding: '0.4rem 1rem', fontSize: '0.8rem' }}
                                    onClick={() => setFrequency('daily')}
                                  >
                                    {t('Diaria')}
                                  </button>
                                </div>
                              </div>

                              <div className="schedule-editor-row">
                                <label className="form-label" style={{ marginBottom: 0 }}>{t('Hora:')}</label>
                                <input
                                  type="time" aria-label={t('Hora:')}
                                  value={time}
                                  onChange={(e) => setTime(e.target.value)}
                                  className="schedule-time-input"
                                />
                              </div>

                              {frequency === 'weekly' ? (
                                <div className="schedule-editor-row">
                                  <label className="form-label" style={{ marginBottom: 0 }}>{t('Días:')}</label>
                                  <div className="schedule-days-picker">
                                    {WEEKDAYS.map((d) => (
                                      <button
                                        key={d.value}
                                        className={`schedule-day-btn ${days.includes(d.value) ? 'active' : ''}`} aria-pressed={days.includes(d.value)}
                                        onClick={() => toggleDay(d.value)}
                                      >
                                        {d.label}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              ) : (
                                <div className="schedule-editor-row">
                                  <label className="form-label" style={{ marginBottom: 0 }}>{t('Cada cuántos días:')}</label>
                                  <input
                                    type="number" aria-label={t('Cada cuántos días:')}
                                    min="1"
                                    max="365"
                                    value={intervalDays}
                                    onChange={(e) => setIntervalDays(parseInt(e.target.value, 10) || 1)}
                                    className="schedule-interval-input"
                                  />
                                </div>
                              )}

                              {scheduleError && (
                                <p style={{ color: 'var(--color-danger)', fontSize: '0.85rem', margin: '0.5rem 0 0' }}>{scheduleError}</p>
                              )}

                              <div className="schedule-editor-row" style={{ justifyContent: 'flex-end', marginTop: '0.5rem' }}>
                                <button
                                  className="btn btn-primary"
                                  style={{ width: 'auto', padding: '0.5rem 1.2rem' }}
                                  onClick={saveSchedule}
                                >
                                  {t('Guardar horario')}
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* PESTAÑA 3: HISTORIAL DE EJECUCIONES */}
      {activeTab === 'history' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-ink-3)', margin: 0 }}>
              {t('Registro de tareas desatendidas ejecutadas por el Programador de Tareas.')}
            </p>
            <button className="btn btn-secondary" style={{ width: 'auto', fontSize: 'var(--text-xs)' }} onClick={() => fetchData()}>
              {t('Actualizar')}
            </button>
          </div>

          {history.length === 0 ? (
            <div className="empty-wrapper" style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-ink-3)' }}>
              {t('No se han registrado ejecuciones programadas recientemente.')}
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="scheduler-table">
                <thead>
                  <tr>
                    <th>{t('Fecha y Hora')}</th>
                    <th>{t('Perfil')}</th>
                    <th>{t('Resultado')}</th>
                    <th>{t('Resumen')}</th>
                    <th>{t('Duración')}</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h, i) => (
                    <tr key={i}>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' }}>
                        {new Date(h.timestamp).toLocaleString(language())}
                      </td>
                      <td>
                        <span style={{ textTransform: 'capitalize', fontWeight: 600 }}>{h.profileId}</span>
                      </td>
                      <td>
                        <span
                          style={{
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            color: h.success ? 'var(--color-success)' : 'var(--color-danger)',
                            background: h.success ? 'var(--color-success-soft)' : 'rgba(239, 68, 68, 0.1)',
                            padding: '0.15rem 0.4rem',
                            borderRadius: '4px',
                          }}
                        >
                          {h.success ? t('Éxito') : t('Falló')}
                        </span>
                      </td>
                      <td style={{ fontSize: 'var(--text-xs)', color: 'var(--color-ink-2)' }}>
                        {h.summary} {h.error && <span style={{ color: 'var(--color-danger)' }}>({h.error})</span>}
                      </td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' }}>
                        {Number.isFinite(h.durationMs) ? `${(h.durationMs / 1000).toFixed(1)}s` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
