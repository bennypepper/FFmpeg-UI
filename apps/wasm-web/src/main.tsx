import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';

// Apply stored or system theme and glass preference synchronously before first paint (CSP-safe, no inline script).
try {
  const savedTheme = window.localStorage.getItem('ffmpeg-ui-theme');
  const theme =
    savedTheme === 'dark' || savedTheme === 'light'
      ? savedTheme
      : window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
  document.documentElement.dataset.theme = theme;

  const savedGlass = window.localStorage.getItem('ffmpeg-ui-glass');
  if (savedGlass === 'solid') {
    document.documentElement.dataset.glass = 'solid';
  }
} catch {
  // storage unavailable
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
