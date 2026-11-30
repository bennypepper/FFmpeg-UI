import { useEffect, useRef, useState } from 'react';
import { Check, Contrast, Copy, Info, Terminal } from 'lucide-react';
import type { RuntimePlatform } from '@ffmpeg-ui/core';
import type { EngineState } from '../types';
import { LiquidSwitch } from './LiquidSwitch';
import { SegmentedControl } from './SegmentedControl';

type PopoverId = 'info' | 'logs' | 'look' | null;

export interface TopBarProps {
  platform: RuntimePlatform;
  platformLabel: string;
  headerBlurb?: string;
  engineState: EngineState;
  onRetryEngine?: () => void;
  terminalLogs: string[];
  theme: 'light' | 'dark';
  onThemeChange: (theme: 'light' | 'dark') => void;
  reduceTransparency: boolean;
  onReduceTransparencyChange: (solid: boolean) => void;
  onOpenExternalUrl?: (url: string) => void;
  onToast: (message: string) => void;
  enableWindowDragRegion?: boolean;
}

const DEFAULT_BLURB: Record<RuntimePlatform, string> = {
  wasm: 'Runs in your browser. Files never leave your device.',
  desktop: 'Runs natively on your device. Full codec and hardware support.',
  'local-server': 'Connected to your local FFmpeg server. Full codec and merge support.',
};

const THEME_OPTIONS: Array<{ value: 'light' | 'dark'; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function TopBar({
  platform,
  platformLabel,
  headerBlurb,
  engineState,
  onRetryEngine,
  terminalLogs,
  theme,
  onThemeChange,
  reduceTransparency,
  onReduceTransparencyChange,
  onOpenExternalUrl,
  onToast,
  enableWindowDragRegion = false,
}: TopBarProps) {
  const [openPop, setOpenPop] = useState<PopoverId>(null);
  const [copiedLogs, setCopiedLogs] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const logBoxRef = useRef<HTMLPreElement>(null);

  // Dismiss popovers on outside click or Escape
  useEffect(() => {
    if (!openPop) return;

    const handleDocClick = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popRef.current?.contains(target)) return;
      if (headerRef.current?.contains(target)) return;
      setOpenPop(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPop(null);
    };

    document.addEventListener('mousedown', handleDocClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleDocClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPop]);

  // Keep log view scrolled to newest entry when open
  useEffect(() => {
    if (openPop === 'logs' && logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [openPop, terminalLogs]);

  const togglePop = (id: Exclude<PopoverId, null>) => {
    setOpenPop(prev => (prev === id ? null : id));
  };

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, url: string) => {
    if (onOpenExternalUrl) {
      e.preventDefault();
      onOpenExternalUrl(url);
    }
  };

  const handleCopyLogs = async () => {
    if (terminalLogs.length === 0 || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(terminalLogs.join('\n'));
      setCopiedLogs(true);
      onToast('Logs copied');
      window.setTimeout(() => setCopiedLogs(false), 1800);
    } catch {
      onToast('Could not copy logs');
    }
  };

  const blurb = headerBlurb ?? DEFAULT_BLURB[platform];
  const versionShort = engineState.version ? engineState.version.split('-')[0].trim() : null;

  const engineLabel =
    engineState.status === 'ready'
      ? 'Engine ready'
      : engineState.status === 'loading'
        ? engineState.percent != null
          ? `Loading engine ${Math.round(engineState.percent)}%`
          : 'Loading engine...'
        : engineState.status === 'missing'
          ? 'FFmpeg missing'
          : 'Engine error';

  const enginePillClass =
    engineState.status === 'ready'
      ? 'pill ok'
      : engineState.status === 'loading'
        ? 'pill loading'
        : 'pill err';

  const engineTitle =
    engineState.status === 'ready' && versionShort
      ? `FFmpeg ${versionShort} (${platformLabel})`
      : engineState.errorMessage || engineState.detail || engineLabel;

  return (
    <>
      <header
        ref={headerRef}
        className="bar glass"
        {...(enableWindowDragRegion ? { 'data-tauri-drag-region': '' } : {})}
      >
        <div className="brand">
          <span className="logo" aria-hidden="true">
            <svg
              width="100%"
              height="100%"
              viewBox="0 0 32 32"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M8.5 8.5H16L8.5 16v7.5L23.5 8.5V16L16 23.5h7.5" />
            </svg>
          </span>
          FFmpeg UI
        </div>

        <span className="priv">{blurb}</span>
        <span className="sp" />

        {(engineState.status === 'error' || engineState.status === 'missing') && onRetryEngine ? (
          <button
            id="eng"
            type="button"
            className={enginePillClass}
            title={engineTitle}
            onClick={onRetryEngine}
          >
            <span className="dot" aria-hidden="true" />
            {engineLabel}
          </button>
        ) : (
          <span id="eng" className={enginePillClass} role="status" title={engineTitle}>
            <span className="dot" aria-hidden="true" />
            {engineLabel}
          </span>
        )}

        <button
          type="button"
          className="btn icon"
          aria-expanded={openPop === 'info'}
          aria-label="Capabilities and about"
          title="About"
          onClick={() => togglePop('info')}
        >
          <Info size={18} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="btn icon"
          aria-expanded={openPop === 'logs'}
          aria-label="Show logs"
          title="Logs"
          onClick={() => togglePop('logs')}
        >
          <Terminal size={18} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="btn icon"
          aria-expanded={openPop === 'look'}
          aria-label="Appearance"
          title="Appearance"
          onClick={() => togglePop('look')}
        >
          <Contrast size={18} aria-hidden="true" />
        </button>
      </header>

      {openPop === 'info' && (
        <div ref={popRef} id="pop-info" className="pop glass strong" role="dialog" aria-label="About FFmpeg UI">
          {platform === 'wasm' ? (
            <>
              <h4>Runs in your browser</h4>
              <p>Your files are processed on this device. Nothing is uploaded.</p>
              <h4>What the browser version can&apos;t do</h4>
              <ul>
                <li>H.265 and VP9 encoding</li>
                <li>Hardware acceleration</li>
                <li>Files over about 500 MB</li>
                <li>Multi-threaded speed</li>
              </ul>
              <p>
                <a
                  href="https://github.com/bennypepper/FFmpeg-UI/releases"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={e => handleLinkClick(e, 'https://github.com/bennypepper/FFmpeg-UI/releases')}
                >
                  Get the desktop app
                </a>{' '}
                for all of these.
              </p>
            </>
          ) : platform === 'desktop' ? (
            <>
              <h4>Desktop Native</h4>
              <p>Processes media directly on your device with full native FFmpeg performance.</p>
              <h4>Unlocked on desktop</h4>
              <ul>
                <li>H.265 (HEVC) and VP9 encoding</li>
                <li>NVIDIA CUDA and Intel QSV acceleration</li>
                <li>No browser file size limit</li>
                <li>Multi-threaded speed</li>
              </ul>
            </>
          ) : (
            <>
              <h4>Local Server</h4>
              <p>Connected to your local FFmpeg server with full native capabilities.</p>
              <h4>Unlocked on local server</h4>
              <ul>
                <li>H.265 (HEVC) and VP9 encoding</li>
                <li>NVIDIA CUDA and Intel QSV acceleration</li>
                <li>Multi-file queue merge</li>
                <li>Multi-threaded speed</li>
              </ul>
            </>
          )}
          <p className="mute" style={{ fontSize: '12.5px', margin: 0 }}>
            {versionShort ? `FFmpeg ${versionShort}` : platformLabel} {'\u00B7'} MIT licence {'\u00B7'} by Benedict
            Pepper.{' '}
            <a
              href="https://github.com/bennypepper/FFmpeg-UI"
              target="_blank"
              rel="noopener noreferrer"
              onClick={e => handleLinkClick(e, 'https://github.com/bennypepper/FFmpeg-UI')}
            >
              Source
            </a>
          </p>
        </div>
      )}

      {openPop === 'logs' && (
        <div ref={popRef} id="pop-logs" className="pop logs-pop glass strong" role="dialog" aria-label="FFmpeg log">
          <div className="pop-head">
            <h4>FFmpeg log</h4>
            {terminalLogs.length > 0 && (
              <button
                type="button"
                className="btn sm"
                onClick={() => void handleCopyLogs()}
                aria-label="Copy logs"
              >
                {copiedLogs ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                {copiedLogs ? 'Copied' : 'Copy'}
              </button>
            )}
          </div>
          <pre ref={logBoxRef} id="logbox" tabIndex={0}>
            {terminalLogs.length > 0 ? terminalLogs.join('\n') : 'No activity yet.'}
          </pre>
        </div>
      )}

      {openPop === 'look' && (
        <div ref={popRef} id="pop-look" className="pop look-pop glass strong" role="dialog" aria-label="Appearance">
          <h4>Appearance</h4>
          <SegmentedControl
            ariaLabel="Theme"
            options={THEME_OPTIONS}
            value={theme}
            onChange={onThemeChange}
          />
          <div className="tgl">
            <span>
              <b>Reduce transparency</b>
              <small>Use solid surfaces instead of glass.</small>
            </span>
            <LiquidSwitch
              id="solid"
              checked={reduceTransparency}
              onChange={onReduceTransparencyChange}
              ariaLabel="Reduce transparency"
              reduceTransparency={reduceTransparency}
            />
          </div>
        </div>
      )}
    </>
  );
}
