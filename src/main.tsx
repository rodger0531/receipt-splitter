import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './app/App.tsx';
import { initTheme } from './app/theme.ts';

initTheme();

if (import.meta.env.DEV) {
  void import('./dev/receipts.ts')
    .then(({ seedDevReceipts }) => seedDevReceipts())
    .catch((error: unknown) => console.warn('Could not seed development receipts', error));
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
