import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme, getInitialTheme } from './theme';
import './index.css';

// Text fields match :focus-visible even on a mouse click. Keep pointer-originated
// focus quiet while typing, but restore the navigation cue before focus moves.
document.addEventListener('pointerdown', () => document.documentElement.removeAttribute('data-key-focus'), true);
document.addEventListener('keydown', event => {
  if (event.key === 'Tab' ||
    !(event.target instanceof Element && event.target.matches('input,textarea,[contenteditable]'))) {
    document.documentElement.setAttribute('data-key-focus', '');
  }
}, true);

applyTheme(getInitialTheme());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
