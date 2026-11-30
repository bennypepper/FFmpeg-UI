import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App.tsx';

// Mark native translucent window mode and apply stored/system theme synchronously before first paint.
document.documentElement.dataset.windowTranslucent = 'true';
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

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
