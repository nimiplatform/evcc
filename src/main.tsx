import '@/nimi/inject-bootstrap';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initNimiShellForNativeRenderer } from '@/nimi/shell-bootstrap';
import { App } from './App';
import './styles.css';

initNimiShellForNativeRenderer();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
