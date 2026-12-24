import { useCallback, useEffect, useState } from 'react';
import { API_BASE } from '../config';
import { t } from '../lib/i18n.js';

/** Casillas para elegir donde buscar: la carpeta del usuario y cada disco. `places` lleva `home` y `C:`. */
export default function PlacePicker({ places, onChange, homeHint, disabled }) {
  const [disks, setDisks] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async (signal) => {
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/system/metrics`, { signal });
      if (!res.ok) throw new Error(t('El servidor respondió {status}', { status: res.status }));
      const found = (await res.json()).disks ?? [];
      if (!found.length) throw new Error(t('Windows no los informó'));
      setDisks(found);
    } catch (err) {
      if (err.name !== 'AbortError') setError(err.message);
    }
  }, []);
  useEffect(() => { const ctrl = new AbortController(); load(ctrl.signal); return () => ctrl.abort(); }, [load]);

  const toggle = (place) => onChange(places.includes(place) ? places.filter((p) => p !== place) : [...places, place]);
  const letters = (disks ?? []).map((d) => d.drive);
  // Uno elegido antes y que ya no esta: sin casilla no se podria quitar.
  const missing = disks ? places.filter((p) => p !== 'home' && !letters.includes(p)) : [];
  const all = letters.length > 0 && letters.every((l) => places.includes(l));

  return (
    <fieldset className="form-group item-group" disabled={disabled}>
      <legend className="form-label">{t('Dónde buscar:')}</legend>
      <div className="place-list">
        <label className="checkbox-item">
          <input type="checkbox" checked={places.includes('home')} onChange={() => toggle('home')} />
          <span className="checkbox-label">{t('Tus carpetas')}<span className="item-subtitle">{homeHint}</span></span>
        </label>
        {(disks ?? []).map((d) => (
          <label className="checkbox-item" key={d.drive}>
            <input type="checkbox" checked={places.includes(d.drive)} onChange={() => toggle(d.drive)} />
            <span className="checkbox-label">
              {t('Disco {place}', { place: d.drive })}{d.volumeName && ` ${d.volumeName}`}
              <span className="item-subtitle">{t('{free} libres de {total}', { free: d.freeFormatted, total: d.totalFormatted })}</span>
            </span>
          </label>
        ))}
        {missing.map((place) => (
          <label className="checkbox-item" key={place}>
            <input type="checkbox" checked onChange={() => toggle(place)} />
            <span className="checkbox-label">{t('Disco {place}', { place })}<span className="item-subtitle">{t('No está conectado')}</span></span>
          </label>
        ))}
      </div>
      {letters.length > 1 && (
        <button type="button" className="btn btn-sm" onClick={() => onChange(all ? places.filter((p) => p === 'home') : [...places.filter((p) => p === 'home'), ...letters])}>
          {all ? t('Quitar los discos') : t('Todos los discos')}
        </button>
      )}
      {error && (
        <div className="inline-error" role="alert">
          <span>{t('No se pudieron leer los discos: {error}', { error })}</span>
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => load()}>{t('Reintentar')}</button>
        </div>
      )}
    </fieldset>
  );
}
