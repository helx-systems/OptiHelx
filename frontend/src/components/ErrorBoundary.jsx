import React from 'react';
import { t } from '../lib/i18n.js';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-ink, #ddd)' }}>
          <h2>{t('Algo salió mal')}</h2>
          <p style={{ fontSize: '0.85rem', opacity: 0.6, marginBottom: '1.5rem' }}>
            {this.state.error?.message || t('Error inesperado en la interfaz')}
          </p>
          <button
            onClick={() => { this.setState({ hasError: false, error: null }); window.location.reload(); }}
            style={{
              padding: '0.5rem 1.5rem', border: 'none', borderRadius: '6px',
              background: 'var(--color-accent, #7c5cfc)', color: '#fff',
              cursor: 'pointer', fontSize: '0.9rem',
            }}
          >
            {t('Recargar')}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}