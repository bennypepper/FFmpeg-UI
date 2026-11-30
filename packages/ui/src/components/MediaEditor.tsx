import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, X } from 'lucide-react';
import { getPlatformCapabilities, reconcileOptionsForFormat } from '@ffmpeg-ui/core';
import type { CommandOptions } from '@ffmpeg-ui/core';
import type {
  BatchExecutionItem,
  EngineState,
  MediaEditorProps,
  MediaItem,
} from '../types';
import {
  ALL_VIDEO_FORMAT_LIST,
  AUDIO_FORMAT_BY_FMT,
  estimateOutputBytes,
  getDefaultItemOptions,
} from '../lib/format-meta';
import { detectMediaType } from '../lib/media-utils';
import { ActionBar } from './ActionBar';
import { InspectorPanel } from './InspectorPanel';
import { LensFilterHost } from './LensFilterHost';
import { QueuePanel } from './QueuePanel';
import { TopBar } from './TopBar';

const THEME_STORAGE_KEY = 'ffmpeg-ui-theme';
const GLASS_STORAGE_KEY = 'ffmpeg-ui-glass';

interface ItemEditState {
  opts: CommandOptions;
  presetId: string | null;
  touched: boolean;
}

function readInitialTheme(): 'light' | 'dark' {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {
      // ignore storage errors
    }
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  }
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark') {
    return 'dark';
  }
  return 'light';
}

function readInitialSolid(): boolean {
  if (typeof window !== 'undefined') {
    try {
      if (window.localStorage.getItem(GLASS_STORAGE_KEY) === 'solid') return true;
    } catch {
      // ignore storage errors
    }
  }
  if (typeof document !== 'undefined') {
    return document.documentElement.dataset.glass === 'solid';
  }
  return false;
}

export function MediaEditor(props: MediaEditorProps) {
  const {
    queue,
    setQueue,
    activeFileId,
    setActiveFileId,
    mediaInfo,
    options,
    setOptions,
    onAddFiles,
    onDropFiles,
    onExecute,
    onCancel,
    onRemoveItem,
    isProcessing,
    isDone,
    terminalLogs,
    progress,
    batchStatus = null,
    capabilities = null,
    engineState: controlledEngineState,
    onRetryEngine,
    platform = 'desktop',
    platformLabel,
    headerBlurb,
    onSaveItem,
    onSaveAll,
    onClearDone,
    saveItemLabel = 'Save',
    saveAllLabel = 'Save all',
    outputDir = null,
    onPickOutputDir,
    errorMessage = null,
    onDismissError,
    warningMessage = null,
    onDismissWarning,
    onOpenExternalUrl,
    theme: controlledTheme,
    onThemeChange,
    onToggleTheme,
    reduceTransparency: controlledSolid,
    onReduceTransparencyChange,
    showInternalHeader = true,
    enableWindowDragRegion = false,
    isExternalDragOver = false,
    toastMessage = null,
  } = props;

  const platformCaps = getPlatformCapabilities(platform);
  const resolvedPlatformLabel = platformLabel ?? platformCaps.displayName;

  const resolvedEngineState: EngineState = useMemo(() => {
    if (controlledEngineState) return controlledEngineState;
    if (capabilities === null) return { status: 'loading' };
    if (capabilities.has_ffmpeg) {
      return { status: 'ready', version: capabilities.version };
    }
    return { status: 'missing', version: capabilities.version };
  }, [controlledEngineState, capabilities]);

  // Theme & Reduce Transparency state
  const [internalTheme, setInternalTheme] = useState<'light' | 'dark'>(readInitialTheme);
  const [internalSolid, setInternalSolid] = useState<boolean>(readInitialSolid);

  const activeTheme = controlledTheme ?? internalTheme;
  const activeSolid = controlledSolid ?? internalSolid;

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = activeTheme;
    }
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, activeTheme);
      } catch {
        // ignore storage errors
      }
    }
  }, [activeTheme]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.glass = activeSolid ? 'solid' : '';
    }
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(GLASS_STORAGE_KEY, activeSolid ? 'solid' : 'glass');
      } catch {
        // ignore storage errors
      }
    }
  }, [activeSolid]);

  const handleThemeChange = useCallback(
    (next: 'light' | 'dark') => {
      if (next === activeTheme) return;
      if (onThemeChange) {
        onThemeChange(next);
      } else if (onToggleTheme) {
        onToggleTheme();
      } else {
        setInternalTheme(next);
      }
    },
    [activeTheme, onThemeChange, onToggleTheme],
  );

  const handleSolidChange = useCallback(
    (solid: boolean) => {
      if (onReduceTransparencyChange) {
        onReduceTransparencyChange(solid);
      } else {
        setInternalSolid(solid);
      }
    },
    [onReduceTransparencyChange],
  );

  // Toast notifications
  const [toastText, setToastText] = useState('');
  const [toastOpen, setToastOpen] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string) => {
    setToastText(text);
    setToastOpen(true);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastOpen(false);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Keep ref to latest queue for unmount cleanup and completion toast checks
  const queueRef = useRef(queue);
  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  // Trigger completion toast when `isDone` flips true (host `toastMessage` below takes precedence if also set)
  useEffect(() => {
    if (!isDone) return;
    const t = window.setTimeout(() => {
      const items = queueRef.current;
      const allDone = items.length > 0 && items.every(item => item.status === 'done');
      showToast(allDone ? 'All files converted' : 'Conversion complete');
    }, 0);
    return () => window.clearTimeout(t);
  }, [isDone, showToast]);

  // Trigger toast from host app `toastMessage` prop
  useEffect(() => {
    if (!toastMessage?.text) return;
    const t = window.setTimeout(() => showToast(toastMessage.text), 0);
    return () => window.clearTimeout(t);
  }, [toastMessage?.id, toastMessage?.text, showToast]);

  // Global window drag-and-drop veil
  const [localDragOver, setLocalDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const onDropFilesRef = useRef(onDropFiles);
  useEffect(() => {
    onDropFilesRef.current = onDropFiles;
  }, [onDropFiles]);

  useEffect(() => {
    const handleDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setLocalDragOver(true);
    };
    const handleDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
    };
    const handleDragLeave = () => {
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setLocalDragOver(false);
    };
    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setLocalDragOver(false);
      const dropped = e.dataTransfer?.files;
      if (dropped && dropped.length > 0) {
        onDropFilesRef.current(Array.from(dropped));
      }
    };

    window.addEventListener('dragenter', handleDragEnter);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragenter', handleDragEnter);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('drop', handleDrop);
    };
  }, []);

  // Revoke any blob preview URLs on unmount
  useEffect(() => {
    return () => {
      queueRef.current.forEach(item => {
        if (item.previewUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(item.previewUrl);
        }
      });
    };
  }, []);

  // Per-item options & preset state
  const [itemEditMap, setItemEditMap] = useState<Map<string, ItemEditState>>(() => new Map());

  const getItemEdit = useCallback(
    (item: MediaItem): ItemEditState => {
      const existing = itemEditMap.get(item.id);
      if (existing) return existing;
      return {
        opts: getDefaultItemOptions(item, options, platform),
        presetId: null,
        touched: false,
      };
    },
    [itemEditMap, options, platform],
  );

  const getItemOpts = useCallback(
    (item: MediaItem): CommandOptions => getItemEdit(item).opts,
    [getItemEdit],
  );

  const activeItem = queue.find(q => q.id === activeFileId) ?? queue[0] ?? null;
  const activeEdit = activeItem ? getItemEdit(activeItem) : null;

  const handleChangeActiveOptions = useCallback(
    (nextOpts: CommandOptions, meta?: { presetId?: string | null; touched?: boolean }) => {
      if (!activeItem) return;
      setItemEditMap(prev => {
        const cur = prev.get(activeItem.id);
        const nextMap = new Map(prev);
        nextMap.set(activeItem.id, {
          opts: nextOpts,
          presetId: meta && 'presetId' in meta ? (meta.presetId ?? null) : (cur?.presetId ?? null),
          touched: meta && 'touched' in meta ? Boolean(meta.touched) : true,
        });
        return nextMap;
      });
      setOptions(nextOpts);

      // Re-queue if user edits a file that was already converted or failed
      if (activeItem.status === 'done' || activeItem.status === 'error') {
        setQueue(prev =>
          prev.map(q =>
            q.id === activeItem.id ? { ...q, status: 'queued', progress: 0, error: null } : q,
          ),
        );
      }
    },
    [activeItem, setOptions, setQueue],
  );

  const handleResetActive = useCallback(() => {
    if (!activeItem) return;
    const fresh = getDefaultItemOptions(
      activeItem,
      { mode: 'convert', fmt: 'mp4', vc: 'libx264', ac: 'aac', crf: '23' },
      platform,
    );
    setItemEditMap(prev => {
      const next = new Map(prev);
      next.set(activeItem.id, { opts: fresh, presetId: null, touched: false });
      return next;
    });
    setOptions(fresh);
    if (activeItem.status === 'done' || activeItem.status === 'error') {
      setQueue(prev =>
        prev.map(q =>
          q.id === activeItem.id ? { ...q, status: 'queued', progress: 0, error: null } : q,
        ),
      );
    }
  }, [activeItem, platform, setOptions, setQueue]);

  const handleApplyFormatAll = useCallback(
    (fmt: string) => {
      if (!fmt) return;
      const isVideoFmt = ALL_VIDEO_FORMAT_LIST.some(f => f.fmt === fmt);
      const targetType = isVideoFmt ? 'video' : 'audio';
      const audioMeta = AUDIO_FORMAT_BY_FMT[fmt];
      const touchedIds = new Set<string>();

      setItemEditMap(prev => {
        const next = new Map(prev);
        queue.forEach(item => {
          if (detectMediaType(item) !== targetType) return;
          const base = prev.get(item.id)?.opts ?? getDefaultItemOptions(item, options, platform);
          const reconciled = reconcileOptionsForFormat(base, fmt, platform);
          if (reconciled.mode === 'audio' && audioMeta?.lossy) {
            const curBr = parseInt(reconciled.ab || '', 10);
            if (!audioMeta.bitrates?.includes(curBr)) {
              reconciled.ab = `${audioMeta.defaultBitrate ?? 256}k`;
            }
          }
          next.set(item.id, { opts: reconciled, presetId: null, touched: true });
          touchedIds.add(item.id);
        });
        return next;
      });

      if (touchedIds.size > 0) {
        setQueue(prev =>
          prev.map(q =>
            touchedIds.has(q.id) && (q.status === 'done' || q.status === 'error')
              ? { ...q, status: 'queued', progress: 0, error: null }
              : q,
          ),
        );
      }
    },
    [queue, options, platform, setQueue],
  );

  const handleRemoveItem = useCallback(
    (item: MediaItem, idx: number) => {
      if (item.status === 'working') return;
      onRemoveItem?.(item);
      if (item.previewUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(item.previewUrl);
      }
      const remaining = queue.filter(q => q.id !== item.id);
      setQueue(remaining);
      setItemEditMap(prev => {
        const next = new Map(prev);
        next.delete(item.id);
        return next;
      });
      if (activeFileId === item.id) {
        const fallback = remaining[Math.min(idx, remaining.length - 1)] ?? null;
        setActiveFileId(fallback ? fallback.id : null);
      }
    },
    [onRemoveItem, queue, setQueue, activeFileId, setActiveFileId],
  );

  const handleClearDone = useCallback(() => {
    const doneIds = new Set(queue.filter(q => q.status === 'done').map(q => q.id));
    if (doneIds.size === 0) return;

    if (onClearDone) {
      onClearDone();
    } else {
      queue.forEach(item => {
        if (doneIds.has(item.id) && item.previewUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(item.previewUrl);
        }
      });
      const remaining = queue.filter(q => !doneIds.has(q.id));
      setQueue(remaining);
      if (activeFileId && doneIds.has(activeFileId)) {
        setActiveFileId(remaining[0]?.id ?? null);
      }
    }

    setItemEditMap(prev => {
      const next = new Map(prev);
      doneIds.forEach(id => next.delete(id));
      return next;
    });
  }, [queue, onClearDone, setQueue, activeFileId, setActiveFileId]);

  const buildJob = useCallback(
    (item: MediaItem): BatchExecutionItem => {
      const raw = getItemOpts(item);
      const reconciled =
        raw.mode === 'thumbnail' || raw.mode === 'remux' || raw.mode === 'merge'
          ? raw
          : reconcileOptionsForFormat(raw, raw.fmt, platform);
      return { item, options: reconciled };
    },
    [getItemOpts, platform],
  );

  const handleConvertSelected = useCallback(() => {
    if (!activeItem || isProcessing) return;
    void onExecute([buildJob(activeItem)], false);
  }, [activeItem, isProcessing, onExecute, buildJob]);

  const handleConvertAll = useCallback(() => {
    if (isProcessing) return;
    const pending = queue.filter(item => item.status !== 'done');
    const targets = pending.length > 0 ? pending : queue;
    if (targets.length === 0) return;
    void onExecute(targets.map(buildJob), targets.length > 1);
  }, [isProcessing, queue, onExecute, buildJob]);

  const handleCancelWithToast = useCallback(() => {
    onCancel();
    showToast('Stopped');
  }, [onCancel, showToast]);

  // Total estimated output size across pending files
  const totalEstimatedBytes = useMemo(() => {
    const pending = queue.filter(item => item.status !== 'done');
    if (pending.length === 0) return null;
    let sum = 0;
    let any = false;
    for (const item of pending) {
      const est = estimateOutputBytes(item, getItemOpts(item));
      if (est !== null && Number.isFinite(est)) {
        sum += est;
        any = true;
      }
    }
    return any ? sum : null;
  }, [queue, getItemOpts]);

  const showEngineErrorBanner =
    resolvedEngineState.status === 'error' && Boolean(resolvedEngineState.errorMessage);
  const showAlerts = Boolean(errorMessage || warningMessage || showEngineErrorBanner);
  const showVeil = localDragOver || isExternalDragOver;

  return (
    <>
      <div className="orbs" aria-hidden="true" />
      <LensFilterHost />

      {showInternalHeader && (
        <TopBar
          platform={platform}
          platformLabel={resolvedPlatformLabel}
          headerBlurb={headerBlurb}
          engineState={resolvedEngineState}
          onRetryEngine={onRetryEngine}
          terminalLogs={terminalLogs}
          theme={activeTheme}
          onThemeChange={handleThemeChange}
          reduceTransparency={activeSolid}
          onReduceTransparencyChange={handleSolidChange}
          onOpenExternalUrl={onOpenExternalUrl}
          onToast={showToast}
          enableWindowDragRegion={enableWindowDragRegion}
        />
      )}

      {showAlerts && (
        <div className="alerts">
          {showEngineErrorBanner && (
            <div className="alert err glass strong" role="alert">
              <span className="alert-ic" aria-hidden="true">
                <AlertCircle size={16} />
              </span>
              <span className="alert-body">
                FFmpeg engine failed to load: {resolvedEngineState.errorMessage}
              </span>
              {onRetryEngine && (
                <button type="button" className="btn sm primary" onClick={onRetryEngine}>
                  Retry
                </button>
              )}
            </div>
          )}

          {errorMessage && (
            <div className="alert err glass strong" role="alert">
              <span className="alert-ic" aria-hidden="true">
                <AlertCircle size={16} />
              </span>
              <span className="alert-body">{errorMessage}</span>
              {onDismissError && (
                <button
                  type="button"
                  className="btn icon sm"
                  aria-label="Dismiss error"
                  onClick={onDismissError}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {warningMessage && (
            <div className="alert warn glass strong" role="status">
              <span className="alert-ic" aria-hidden="true">
                <AlertTriangle size={16} />
              </span>
              <span className="alert-body">{warningMessage}</span>
              {onDismissWarning && (
                <button
                  type="button"
                  className="btn icon sm"
                  aria-label="Dismiss warning"
                  onClick={onDismissWarning}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <main id="app" className={queue.length === 0 ? 'empty' : undefined}>
        <QueuePanel
          queue={queue}
          activeFileId={activeItem?.id ?? null}
          platform={platform}
          isProcessing={isProcessing}
          progress={progress}
          batchStatus={batchStatus}
          getItemOpts={getItemOpts}
          onSelect={id => setActiveFileId(id)}
          onAddFiles={onAddFiles}
          onRemoveItem={handleRemoveItem}
          onApplyFormatAll={handleApplyFormatAll}
          onSaveItem={onSaveItem}
          saveItemLabel={saveItemLabel}
        />

        <InspectorPanel
          item={activeItem}
          mediaInfo={mediaInfo}
          options={activeEdit?.opts ?? options}
          activePresetId={activeEdit?.presetId ?? null}
          touched={activeEdit?.touched ?? false}
          platform={platform}
          reduceTransparency={activeSolid}
          outputDir={outputDir}
          onPickOutputDir={onPickOutputDir}
          onChangeOptions={handleChangeActiveOptions}
          onResetAll={handleResetActive}
        />
      </main>

      <ActionBar
        queue={queue}
        activeItem={activeItem}
        engineState={resolvedEngineState}
        isProcessing={isProcessing}
        progress={progress}
        batchStatus={batchStatus}
        totalEstimatedBytes={totalEstimatedBytes}
        onConvertAll={handleConvertAll}
        onConvertSelected={handleConvertSelected}
        onCancel={handleCancelWithToast}
        onClearDone={handleClearDone}
        onSaveAll={onSaveAll}
        saveAllLabel={saveAllLabel}
      />

      <div id="toast" className={`glass${toastOpen ? ' show' : ''}`} role="status" aria-live="polite">
        {toastText}
      </div>

      <div id="veil" className="glass" hidden={!showVeil} aria-hidden={!showVeil}>
        Drop to add files
      </div>
    </>
  );
}
