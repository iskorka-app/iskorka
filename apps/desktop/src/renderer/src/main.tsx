import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { DEFAULT_SETTINGS } from '../../shared/settings.ts';
import { resolveTheme, themeById } from '../../shared/themes.ts';
import { App } from './App.tsx';
import { applyTheme } from './theme/apply-theme.ts';
import './styles.css';

// The first paint is already in the window's theme (main resolved it from the settings).
applyTheme(
  themeById(window.iskorka.initialThemeId ?? '') ?? resolveTheme(DEFAULT_SETTINGS, window.matchMedia('(prefers-color-scheme: dark)').matches),
);

// Set before the first paint; styles.css then keeps every element to the arrow.
if (window.iskorka.arrowCursorOnly) document.documentElement.dataset.pointer = 'arrow';

const container = document.getElementById('root');
if (!container) throw new Error('missing #root element');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
