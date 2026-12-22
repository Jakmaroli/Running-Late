import React from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import App from './App';
import './styles.css';

// Load Atlassian design tokens so the page follows the Jira light/dark theme.
// If this fails the CSS fallbacks keep the page readable in light mode.
view.theme.enable().catch(() => undefined);

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
