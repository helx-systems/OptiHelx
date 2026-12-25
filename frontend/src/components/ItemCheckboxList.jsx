import { useState } from 'react';
import { selectVisible } from './panelConfig';
import { t } from '../lib/i18n.js';

const FILTER_FROM = 6; // con menos elementos se ven todos de un vistazo

/** Un grupo de casillas de panelConfig.js. `selected` y `onSelect` van por id; `rowAction` agrega un boton a cada fila. */
export default function ItemCheckboxList({ group, selected, onSelect, disabled, rowAction }) {
  const { label, hint, items, id, renderItem, bulk = true, bulkLabel = t('Todos') } = group;
  const [search, setSearch] = useState('');

  const q = search.trim().toLowerCase();
  const rows = items.map((item) => ({ key: id(item), ...renderItem(item) }));
  const visible = rows.filter((r) => `${r.prefix ?? ''} ${r.title} ${r.subtitle ?? ''}`.toLowerCase().includes(q));
  const mark = (on) => onSelect(selectVisible(group, visible.map((r) => r.key), selected, on));
  const toggle = (key) => onSelect(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);

  return (
    <fieldset className="form-group item-group" disabled={disabled}>
      <legend className="form-label">{label}</legend>
      {hint && <p className="field-hint">{hint}</p>}

      <div className="item-tools">
        {(rows.length >= FILTER_FROM || search) && (
          <input
            type="search"
            className="input"
            placeholder={t('Filtrar')}
            aria-label={t('Filtrar: {label}', { label })}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )}
        <span className="item-count">{t('{n} de {total}', { n: selected.length, total: rows.length })}</span>
        {bulk && <button type="button" className="btn btn-sm" onClick={() => mark(true)}>{bulkLabel}</button>}
        <button type="button" className="btn btn-sm" onClick={() => mark(false)}>{t('Ninguno')}</button>
      </div>

      <div className="checkbox-list">
        {visible.length === 0 && <p className="field-hint">{t('Nada coincide con "{search}".', { search })}</p>}
        {visible.map((r) => (
          <div key={r.key} className="checkbox-row">
            <label className="checkbox-item">
              <input type="checkbox" checked={selected.includes(r.key)} onChange={() => toggle(r.key)} />
              <span className="checkbox-label" title={r.title}>
                {r.tag && <span className="item-tag" style={{ color: r.tag[1] }}>{r.tag[0]}</span>}
                {r.prefix && <strong style={{ color: 'var(--color-brand)' }}>[{r.prefix}] </strong>}
                {r.title}
                {r.subtitle && <span className="item-subtitle" style={{ color: r.statusColor }}>{r.subtitle}</span>}
              </span>
            </label>
            {rowAction && <button type="button" className="btn btn-sm btn-quiet" onClick={() => rowAction.run(r.key)} title={rowAction.hint} aria-label={`${rowAction.label}: ${r.title}`}>{rowAction.label}</button>}
          </div>
        ))}
      </div>
    </fieldset>
  );
}
