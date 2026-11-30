import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open } from '@tauri-apps/plugin-dialog';
import { Store } from '@tauri-apps/plugin-store';
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification';
import { MediaEditor } from '@ffmpeg-ui/ui';
import type {
  BatchExecutionItem,
  BatchStatus,
  EngineState,
  MediaInfo,
  MediaItem,
  ProgressInfo,
} from '@ffmpeg-ui/ui';
import type { CommandOptions } from '@ffmpeg-ui/core';

// IPC contract (mirrors apps/desktop/src-tauri)

interface Capabilities {
  has_ffmpeg: boolean;
  has_ffprobe: boolean;
  version: string;
  ffmpeg_path: string | null;
  ffprobe_path: string | null;
}

interface ProgressPayload {
  job_id: string;
  frame: number;
  fps: number;
  speed: number;
  size_kb: number;
  time_s: number;
  bitrate_kbps: number;
}

interface LogPayload {
  job_id: string;
  level: 'info' | 'warning' | 'error' | 'done' | 'started';
  message: string;
}

interface JobFinishedEvent {
  job_id: string;
  success: boolean;
  cancelled: boolean;
  exit_code: number | null;
  output_path: string;
  error: string | null;
}

interface DownloadProgressPayload {
  stage: 'downloading' | 'verifying' | 'complete';
  binary: string;
  downloaded_bytes: number;
  total_bytes: number | null;
  percent: number | null;
}

interface ConvertRequest {
  job_id: string;
  input_path: string;
  output_dir: string;
  options: CommandOptions;
}

// ffprobe JSON

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  sample_rate?: string;
  channels?: number;
  disposition?: {
    attached_pic?: number | boolean;
  };
}

interface FfprobeFormat {
  format_name?: string;
  duration?: string;
  size?: string;
  bit_rate?: string;
}

interface FfprobeResult {
  format?: FfprobeFormat;
  streams?: FfprobeStream[];
}

interface ProbeOutcome {
  info: MediaInfo;
  sizeBytes?: number;
}

// Constants & helpers

const THEME_STORAGE_KEY = 'ffmpeg-ui-theme';
const GLASS_STORAGE_KEY = 'ffmpeg-ui-glass';
const MAX_LOG_LINES = 200;
const MEDIA_EXTENSIONS = [
  'mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'flv', 'wmv', 'ts', 'mpg', 'mpeg', '3gp',
  'mp3', 'aac', 'wav', 'flac', 'm4a', 'ogg', 'opus', 'wma',
];

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || 'Unknown';
}

function extensionOf(p: string): string {
  const name = baseName(p);
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function errorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

function makeJobId(): string {
  return `job_${crypto.randomUUID().replace(/-/g, '')}`;
}

function readInitialTheme(): 'dark' | 'light' {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // storage unavailable
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function readInitialReduceTransparency(): boolean {
  try {
    return window.localStorage.getItem(GLASS_STORAGE_KEY) === 'solid';
  } catch {
    return false;
  }
}

function toPersistable(opts: CommandOptions): CommandOptions {
  const copy: CommandOptions = { ...opts };
  delete copy.input;
  delete copy.output;
  return copy;
}

function toFiniteNumber(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

async function probeMedia(path: string): Promise<ProbeOutcome> {
  const raw = await invoke<string>('probe_file', { path });
  const info = JSON.parse(raw) as FfprobeResult;
  const format = info.format ?? {};
  const streams = info.streams ?? [];
  const merged: MediaInfo = { format_name: format.format_name };

  const duration = toFiniteNumber(format.duration);
  if (duration !== undefined) merged.duration = duration;
  const sizeBytes = toFiniteNumber(format.size);
  if (sizeBytes !== undefined) merged.size_mb = sizeBytes / (1024 * 1024);
  const bitRate = toFiniteNumber(format.bit_rate);
  if (bitRate !== undefined) merged.bitrate_kbps = Math.round(bitRate / 1000);

  const aStream = streams.find(s => s.codec_type === 'audio');
  const hasAudio = aStream !== undefined;
  const vStream = streams.find(s => {
    if (s.codec_type !== 'video') return false;
    if (s.disposition?.attached_pic === 1 || s.disposition?.attached_pic === true) return false;
    if (hasAudio) {
      const codec = (s.codec_name ?? '').toLowerCase();
      const avg = (s.avg_frame_rate ?? '').trim();
      if (['mjpeg', 'png', 'bmp', 'webp', 'gif'].includes(codec) && ['', '0', '0/0', '0/1'].includes(avg)) {
        return false;
      }
    }
    return true;
  });
  if (vStream) {
    merged.video_codec = vStream.codec_name;
    merged.width = vStream.width;
    merged.height = vStream.height;
    if (vStream.r_frame_rate) {
      const [num, den] = vStream.r_frame_rate.split('/').map(Number);
      if (Number.isFinite(num) && Number.isFinite(den) && den > 0) merged.fps = num / den;
    }
  }
  if (aStream) {
    merged.audio_codec = aStream.codec_name;
    merged.sample_rate = aStream.sample_rate;
    merged.channels = aStream.channels;
  }
  return { info: merged, sizeBytes };
}

async function notify(body: string): Promise<void> {
  try {
    let granted = await isPermissionGranted();
    if (!granted) granted = (await requestPermission()) === 'granted';
    if (granted) sendNotification({ title: 'FFmpeg UI', body });
  } catch (err) {
    console.warn('Notification unavailable:', err);
  }
}

function openExternalUrl(url: string): void {
  void invoke('plugin:opener|open_url', { url }).catch(console.error);
}

async function revealInFolder(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  await invoke('plugin:opener|reveal_item_in_dir', { paths });
}

export default function App() {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [queue, setQueue] = useState<MediaItem[]>([]);
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  const [terminalLogs, setTerminalLogs] = useState<string[]>([]);
  const [progress, setProgress] = useState<ProgressInfo | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDone, setIsDone] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [batchStatus, setBatchStatus] = useState<BatchStatus | null>(null);
  const [store, setStore] = useState<Store | null>(null);
  const [outputDir, setOutputDir] = useState<string | null>(null);
  const [isDownloadingEngine, setIsDownloadingEngine] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressPayload | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(readInitialTheme);
  const [reduceTransparency, setReduceTransparency] = useState<boolean>(readInitialReduceTransparency);
  const [isExternalDragOver, setIsExternalDragOver] = useState(false);
  const [toastMessage, setToastMessage] = useState<{ id: number; text: string } | null>(null);

  const currentJobIdRef = useRef<string | null>(null);
  const activeJobItemIdRef = useRef<string | null>(null);
  const queueRef = useRef<MediaItem[]>(queue);
  const cancelledRef = useRef(false);
  const isProcessingRef = useRef(false);
  const activeDurationRef = useRef<number | undefined>(undefined);
  const storeLoadedRef = useRef(false);
  const probingIdsRef = useRef<Set<string>>(new Set());
  const toastCounterRef = useRef(0);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const [options, setOptions] = useState<CommandOptions>({
    mode: 'convert',
    fmt: 'mp4',
    vc: 'libx264',
    ac: 'aac',
    crf: '23',
  });

  const appendLog = useCallback((line: string) => {
    setTerminalLogs(prev => [...prev.slice(-(MAX_LOG_LINES - 1)), line]);
  }, []);

  const showToast = useCallback((text: string) => {
    toastCounterRef.current += 1;
    setToastMessage({ id: toastCounterRef.current, text });
  }, []);

  // Theme and glass preference synced to documentElement + localStorage.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // storage unavailable
    }
  }, [theme]);

  useEffect(() => {
    if (reduceTransparency) {
      document.documentElement.dataset.glass = 'solid';
    } else {
      delete document.documentElement.dataset.glass;
    }
    try {
      window.localStorage.setItem(GLASS_STORAGE_KEY, reduceTransparency ? 'solid' : 'glass');
    } catch {
      // storage unavailable
    }
  }, [reduceTransparency]);

  // Sync native OS window theme and translucent backdrop effect (Windows Acrylic/Blur, macOS HudWindow).
  useEffect(() => {
    document.documentElement.dataset.windowTranslucent = 'true';
    void invoke('set_window_appearance', {
      theme,
      solid: reduceTransparency,
    }).catch(() => {
      // Ignore outside Tauri runtime (e.g. plain browser preview)
    });
  }, [theme, reduceTransparency]);

  const toggleTheme = useCallback(() => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Probe newly enqueued items in background so every queue row has duration and size immediately.
  const probeItemsInBackground = useCallback(
    async (items: Array<{ id: string; name: string; path: string }>) => {
      for (const item of items) {
        if (probingIdsRef.current.has(item.id)) continue;
        probingIdsRef.current.add(item.id);
        try {
          const { info, sizeBytes } = await probeMedia(item.path);
          setQueue(old =>
            old.map(q =>
              q.id === item.id
                ? {
                    ...q,
                    probe: info,
                    sizeBytes: sizeBytes ?? q.sizeBytes,
                  }
                : q,
            ),
          );
        } catch (err) {
          appendLog(`[Warning] ffprobe failed for ${item.name}: ${errorText(err)}`);
          setQueue(old => old.map(q => (q.id === item.id ? { ...q, probe: {} } : q)));
        } finally {
          probingIdsRef.current.delete(item.id);
        }
      }
    },
    [appendLog],
  );

  // Register OS-dropped / dialog-picked paths with the asset scope, enqueue, and probe them.
  const addPaths = useCallback(
    async (paths: string[]) => {
      const newItems: MediaItem[] = [];
      const toProbe: Array<{ id: string; name: string; path: string }> = [];

      for (const rawPath of paths) {
        if (!MEDIA_EXTENSIONS.includes(extensionOf(rawPath))) {
          appendLog(`[Warning] Skipped unsupported file: ${baseName(rawPath)}`);
          continue;
        }
        try {
          const canonical = await invoke<string>('allow_asset_file', { path: rawPath });
          const id = crypto.randomUUID();
          const name = baseName(canonical);
          newItems.push({
            id,
            name,
            path: canonical,
            previewUrl: convertFileSrc(canonical),
            status: 'queued',
            progress: 0,
            error: null,
          });
          toProbe.push({ id, name, path: canonical });
        } catch (err) {
          appendLog(`[Error] Cannot add ${baseName(rawPath)}: ${errorText(err)}`);
        }
      }
      if (newItems.length === 0) return;
      setQueue(old => [...old, ...newItems]);
      setActiveFileId(prev => prev ?? newItems[0].id);
      setIsDone(false);
      void probeItemsInBackground(toProbe);
    },
    [appendLog, probeItemsInBackground],
  );

  const loadCapabilities = useCallback(async () => {
    try {
      const res = await invoke<Capabilities>('get_capabilities');
      setCapabilities(res);
      appendLog(`[System] ${res.version}`);
    } catch (err) {
      appendLog(`[Error] ${errorText(err)}`);
    }
  }, [appendLog]);

  // Settings store + capabilities (once).
  useEffect(() => {
    let disposed = false;

    Store.load('ffmpeg-settings.json')
      .then(async s => {
        const saved = await s.get<CommandOptions>('options');
        const savedDir = await s.get<string>('outputDir');
        if (disposed) return;
        if (saved) {
          setOptions(prev => ({ ...prev, ...toPersistable(saved) }));
          appendLog('[System] Loaded settings');
        }
        if (typeof savedDir === 'string' && savedDir.trim()) {
          setOutputDir(savedDir);
        }
        storeLoadedRef.current = true;
        setStore(s);
      })
      .catch(err => {
        if (!disposed) appendLog(`[Warning] Could not load settings store: ${errorText(err)}`);
      });

    invoke<Capabilities>('get_capabilities')
      .then(res => {
        if (disposed) return;
        setCapabilities(res);
        appendLog(`[System] ${res.version}`);
      })
      .catch(err => {
        if (!disposed) appendLog(`[Error] ${errorText(err)}`);
      });

    return () => {
      disposed = true;
    };
  }, [appendLog]);

  // Persist options (never before the saved value has been applied).
  useEffect(() => {
    if (!store || !storeLoadedRef.current) return;
    store.set('options', toPersistable(options)).catch(err => {
      console.warn('Could not persist settings:', err);
    });
  }, [options, store]);

  // Persist chosen output directory.
  useEffect(() => {
    if (!store || !storeLoadedRef.current || !outputDir) return;
    store.set('outputDir', outputDir).catch(err => {
      console.warn('Could not persist output folder:', err);
    });
  }, [outputDir, store]);

  // Tauri event listeners + native drag & drop veil (StrictMode-safe).
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    const track = (pending: Promise<UnlistenFn>) => {
      pending
        .then(unlisten => {
          if (disposed) unlisten();
          else unlisteners.push(unlisten);
        })
        .catch(err => console.error('Failed to register listener:', err));
    };

    track(
      listen<ProgressPayload>('progress-update', e => {
        if (e.payload.job_id !== currentJobIdRef.current) return;
        const { frame, fps, speed, size_kb, time_s } = e.payload;
        const duration = activeDurationRef.current;
        const hasDuration = duration !== undefined && duration > 0;
        const percent = hasDuration ? Math.min(100, Math.max(0, (time_s / duration) * 100)) : 0;
        const etaSec = hasDuration && speed > 0 ? Math.max(0, (duration - time_s) / speed) : undefined;
        setProgress({ percent, fps, frame, speed, sizeMb: size_kb / 1024, timeSec: time_s, etaSec });

        const itemId = activeJobItemIdRef.current;
        if (itemId) {
          setQueue(old =>
            old.map(q => (q.id === itemId && q.status === 'working' ? { ...q, progress: percent } : q)),
          );
        }
      }),
    );

    track(
      listen<LogPayload>('log-update', e => {
        if (e.payload.job_id !== currentJobIdRef.current) return;
        appendLog(`[${e.payload.level}] ${e.payload.message}`);
      }),
    );

    track(
      listen<JobFinishedEvent>('job-finished', e => {
        const p = e.payload;
        if (p.job_id !== currentJobIdRef.current) return;
        if (p.success) appendLog(`[Done] ${p.output_path}`);
        else if (p.cancelled) appendLog('[Cancelled] Job cancelled.');
        else appendLog(`[Failed] ${p.error ?? `ffmpeg exited with code ${p.exit_code ?? 'unknown'}`}`);
      }),
    );

    track(
      listen<DownloadProgressPayload>('ffmpeg-download-progress', e => {
        setDownloadProgress(e.payload);
      }),
    );

    track(
      getCurrentWebview().onDragDropEvent(event => {
        const type = event.payload.type;
        if (type === 'enter' || type === 'over') {
          setIsExternalDragOver(true);
        } else if (type === 'leave') {
          setIsExternalDragOver(false);
        } else if (type === 'drop') {
          setIsExternalDragOver(false);
          void addPaths(event.payload.paths);
        }
      }),
    );

    return () => {
      disposed = true;
      unlisteners.splice(0).forEach(unlisten => unlisten());
    };
  }, [appendLog, addPaths]);

  const activeItem = queue.find(q => q.id === activeFileId) ?? null;
  const mediaInfo: MediaInfo | null = activeItem?.probe ?? null;

  const handlePickOutputDir = useCallback(async (): Promise<string | null> => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Select Destination Folder',
        defaultPath: outputDir ?? undefined,
      });
      if (typeof selected === 'string' && selected.trim()) {
        setOutputDir(selected);
        return selected;
      }
      return null;
    } catch (err) {
      setErrorMessage(`Folder dialog error: ${errorText(err)}`);
      return null;
    }
  }, [outputDir]);

  const handleRemoveItem = useCallback((item: MediaItem) => {
    setQueue(prev => {
      const next = prev.filter(q => q.id !== item.id);
      setActiveFileId(curr => (curr === item.id ? (next[0]?.id ?? null) : curr));
      return next;
    });
  }, []);

  const handleClearDone = useCallback(() => {
    setQueue(prev => {
      const remaining = prev.filter(q => q.status !== 'done');
      setActiveFileId(curr =>
        curr && remaining.some(q => q.id === curr) ? curr : (remaining[0]?.id ?? null),
      );
      return remaining;
    });
    setIsDone(false);
  }, []);

  const handleSaveItem = useCallback(
    async (item: MediaItem) => {
      if (!item.outputPath) {
        setErrorMessage(`Output path for "${item.name}" is unavailable.`);
        return;
      }
      try {
        await revealInFolder([item.outputPath]);
      } catch (err) {
        setErrorMessage(`Could not show file in folder: ${errorText(err)}`);
      }
    },
    [],
  );

  const handleSaveAll = useCallback(
    async (doneItems: MediaItem[]) => {
      const paths = doneItems
        .map(item => item.outputPath)
        .filter((p): p is string => typeof p === 'string' && p.length > 0);
      if (paths.length === 0) {
        setErrorMessage('No converted output paths are available to show.');
        return;
      }
      try {
        await revealInFolder(paths);
      } catch (err) {
        setErrorMessage(`Could not open output folder: ${errorText(err)}`);
      }
    },
    [],
  );

  const handleExecute = async (jobs: BatchExecutionItem[], isBatch: boolean) => {
    if (isProcessingRef.current) return;
    const runnable = jobs.filter(j => !!j.item.path);
    if (runnable.length === 0) {
      setErrorMessage('No local files to convert.');
      return;
    }

    let selectedDir = outputDir;
    if (!selectedDir) {
      selectedDir = await handlePickOutputDir();
      if (!selectedDir) return;
    }

    isProcessingRef.current = true;
    cancelledRef.current = false;
    setIsProcessing(true);
    setIsDone(false);
    setErrorMessage(null);

    const runnableIds = new Set(runnable.map(r => r.item.id));
    setQueue(prev =>
      prev.map(q =>
        runnableIds.has(q.id) ? { ...q, status: 'queued', progress: 0, error: null } : q,
      ),
    );

    let succeeded = 0;
    let failed = 0;
    let cancelled = 0;
    const completedIds = new Set<string>();
    let lastCompletedName = '';
    const total = runnable.length;

    try {
      for (let i = 0; i < total; i++) {
        if (cancelledRef.current) break;
        const { item, options: jobOptions } = runnable[i];
        const inputPath = item.path as string;

        activeJobItemIdRef.current = item.id;
        setActiveFileId(item.id);
        setQueue(prev =>
          prev.map(q =>
            q.id === item.id ? { ...q, status: 'working', progress: 0, error: null } : q,
          ),
        );
        setBatchStatus({ current: i + 1, total, currentName: item.name, currentId: item.id });
        setProgress({ percent: 0 });

        let duration = item.probe?.duration;
        if (duration === undefined) {
          try {
            const probed = await probeMedia(inputPath);
            duration = probed.info.duration;
            setQueue(prev =>
              prev.map(q =>
                q.id === item.id
                  ? { ...q, probe: probed.info, sizeBytes: probed.sizeBytes ?? q.sizeBytes }
                  : q,
              ),
            );
          } catch (err) {
            appendLog(`[Warning] ffprobe failed for ${item.name}: ${errorText(err)}`);
          }
        }
        if (cancelledRef.current) {
          setQueue(prev =>
            prev.map(q => (q.id === item.id ? { ...q, status: 'queued', progress: 0 } : q)),
          );
          break;
        }
        activeDurationRef.current = duration;

        const sanitized: CommandOptions = { ...jobOptions };
        if (sanitized.custom) {
          appendLog('[Warning] Custom FFmpeg arguments are not supported in the desktop app and were ignored.');
        }
        delete sanitized.custom;
        delete sanitized.input;
        delete sanitized.output;
        if (duration !== undefined) sanitized.durationSec = duration;

        const jobId = makeJobId();
        currentJobIdRef.current = jobId;
        const request: ConvertRequest = {
          job_id: jobId,
          input_path: inputPath,
          output_dir: selectedDir,
          options: sanitized,
        };
        appendLog(`[Command] Processing ${i + 1}/${total}: ${item.name}`);

        try {
          const result = await invoke<JobFinishedEvent>('start_convert', { request });
          if (result.success) {
            succeeded++;
            completedIds.add(item.id);
            lastCompletedName = item.name;
            setQueue(prev =>
              prev.map(q =>
                q.id === item.id
                  ? {
                      ...q,
                      status: 'done',
                      progress: 100,
                      error: null,
                      outputPath: result.output_path,
                      outputName: baseName(result.output_path),
                    }
                  : q,
              ),
            );
          } else if (result.cancelled || cancelledRef.current) {
            cancelled++;
            setQueue(prev =>
              prev.map(q => (q.id === item.id ? { ...q, status: 'queued', progress: 0 } : q)),
            );
          } else {
            failed++;
            const msg = result.error ?? 'Conversion failed.';
            setQueue(prev =>
              prev.map(q => (q.id === item.id ? { ...q, status: 'error', progress: 0, error: msg } : q)),
            );
            setErrorMessage(`${item.name}: ${msg}`);
          }
        } catch (err) {
          if (cancelledRef.current) {
            cancelled++;
            setQueue(prev =>
              prev.map(q => (q.id === item.id ? { ...q, status: 'queued', progress: 0 } : q)),
            );
          } else {
            failed++;
            const msg = errorText(err);
            setQueue(prev =>
              prev.map(q => (q.id === item.id ? { ...q, status: 'error', progress: 0, error: msg } : q)),
            );
            setErrorMessage(`${item.name}: ${msg}`);
            appendLog(`[Failed] ${item.name}: ${msg}`);
          }
        } finally {
          currentJobIdRef.current = null;
          activeJobItemIdRef.current = null;
        }

        if (cancelledRef.current) break;
      }
    } finally {
      const wasCancelled = cancelledRef.current;
      isProcessingRef.current = false;
      activeDurationRef.current = undefined;
      activeJobItemIdRef.current = null;
      setIsProcessing(false);
      setProgress(null);
      setBatchStatus(null);
      const allOk = !wasCancelled && failed === 0 && succeeded > 0;
      const allQueueDone =
        allOk &&
        queueRef.current.length > 0 &&
        queueRef.current.every(q => completedIds.has(q.id) || q.status === 'done');
      setIsDone(allQueueDone);

      let summary: string;
      if (wasCancelled) {
        summary = `Cancelled: ${succeeded} succeeded, ${failed} failed.`;
      } else if (failed > 0) {
        summary = `${failed} of ${total} conversion${total === 1 ? '' : 's'} failed (${succeeded} succeeded).`;
      } else if (allQueueDone && queueRef.current.length > 1) {
        summary = `All ${succeeded} files converted.`;
      } else if (succeeded === 1) {
        summary = `Converted "${lastCompletedName}".`;
      } else if (isBatch || total > 1) {
        summary = `Converted ${succeeded} files.`;
      } else {
        summary = 'Conversion complete.';
      }
      if (cancelled > 0 && !wasCancelled) summary += ` ${cancelled} cancelled.`;
      appendLog(`[Summary] ${summary}`);
      if (allOk) {
        if (allQueueDone && queueRef.current.length > 1) {
          showToast('All files converted');
        } else if (succeeded === 1) {
          showToast(`Converted "${lastCompletedName}"`);
        } else {
          showToast(`Converted ${succeeded} files`);
        }
      }
      void notify(summary);
    }
  };

  const handleCancel = async () => {
    cancelledRef.current = true;
    const jobId = currentJobIdRef.current;
    const itemId = activeJobItemIdRef.current;
    if (itemId) {
      setQueue(prev =>
        prev.map(q => (q.id === itemId ? { ...q, status: 'queued', progress: 0 } : q)),
      );
    }
    showToast('Stopped');
    if (!jobId) return;
    try {
      const cancelledJob = await invoke<boolean>('cancel_job', { jobId });
      appendLog(cancelledJob ? `[Cancelled] Job ${jobId} cancelled.` : `[Cancelled] Job ${jobId} was no longer running.`);
    } catch (err) {
      appendLog(`[Error] Cancel failed: ${errorText(err)}`);
    }
  };

  const handleAddFiles = async () => {
    try {
      const selected = await open({
        multiple: true,
        filters: [{ name: 'Media', extensions: MEDIA_EXTENSIONS }],
      });
      if (!selected) return;
      await addPaths(Array.isArray(selected) ? selected : [selected]);
    } catch (err) {
      appendLog(`[Error] File dialog error: ${errorText(err)}`);
    }
  };

  const handleDropFiles = (files: File[]) => {
    // Native drops are delivered through onDragDropEvent with real OS paths.
    if (files.length > 0) {
      appendLog('[Warning] Dropped files had no local path. Use "Add files" or drop files from your file manager.');
    }
  };

  const handleDownloadEngine = async () => {
    try {
      setIsDownloadingEngine(true);
      setDownloadError(null);
      setDownloadProgress(null);
      appendLog('[System] Downloading FFmpeg binaries...');
      await invoke<string>('download_ffmpeg');
      await loadCapabilities();
    } catch (err) {
      setDownloadError(errorText(err));
      appendLog(`[Error] Failed to install engine: ${errorText(err)}`);
    } finally {
      setIsDownloadingEngine(false);
      setDownloadProgress(null);
    }
  };

  const showMissingOverlay = capabilities !== null && !capabilities.has_ffmpeg && !isDownloadingEngine;
  const showDownloadingOverlay = isDownloadingEngine;
  const dlPercent = downloadProgress?.percent ?? null;
  const dlStageLabel = downloadProgress
    ? `${downloadProgress.stage === 'verifying' ? 'Verifying' : downloadProgress.stage === 'complete' ? 'Complete' : 'Downloading'} ${downloadProgress.binary}`
    : 'Starting download...';
  const dlBytesLabel =
    downloadProgress && downloadProgress.total_bytes
      ? `${(downloadProgress.downloaded_bytes / (1024 * 1024)).toFixed(1)} / ${(downloadProgress.total_bytes / (1024 * 1024)).toFixed(1)} MB`
      : downloadProgress
        ? `${(downloadProgress.downloaded_bytes / (1024 * 1024)).toFixed(1)} MB`
        : '';

  const engineState: EngineState = isDownloadingEngine
    ? {
        status: 'loading',
        percent: dlPercent !== null ? Math.round(dlPercent) : null,
        detail: dlStageLabel,
      }
    : capabilities === null
      ? {
          status: 'loading',
          detail: 'Checking local FFmpeg...',
        }
      : capabilities.has_ffmpeg
        ? {
            status: 'ready',
            version: capabilities.version,
          }
        : {
            status: 'missing',
            errorMessage: downloadError ?? 'FFmpeg binary not found on this machine.',
          };

  return (
    <>
      <MediaEditor
        capabilities={capabilities}
        engineState={engineState}
        onRetryEngine={() => {
          void handleDownloadEngine();
        }}
        onAddFiles={() => {
          void handleAddFiles();
        }}
        onDropFiles={handleDropFiles}
        onRemoveItem={handleRemoveItem}
        onExecute={handleExecute}
        onCancel={() => {
          void handleCancel();
        }}
        onSaveItem={item => {
          void handleSaveItem(item);
        }}
        onSaveAll={doneItems => {
          void handleSaveAll(doneItems);
        }}
        onClearDone={handleClearDone}
        saveItemLabel="Show"
        saveAllLabel="Show all"
        outputDir={outputDir}
        onPickOutputDir={() => {
          void handlePickOutputDir();
        }}
        isProcessing={isProcessing}
        isDone={isDone}
        terminalLogs={terminalLogs}
        progress={progress}
        queue={queue}
        setQueue={setQueue}
        activeFileId={activeFileId}
        setActiveFileId={setActiveFileId}
        mediaInfo={mediaInfo}
        options={options}
        setOptions={setOptions}
        showInternalHeader={true}
        enableWindowDragRegion={true}
        isExternalDragOver={isExternalDragOver}
        platform="desktop"
        platformLabel="Desktop Native"
        errorMessage={errorMessage}
        onDismissError={() => setErrorMessage(null)}
        onOpenExternalUrl={openExternalUrl}
        batchStatus={batchStatus}
        theme={theme}
        onThemeChange={setTheme}
        onToggleTheme={toggleTheme}
        reduceTransparency={reduceTransparency}
        onReduceTransparencyChange={setReduceTransparency}
        toastMessage={toastMessage}
      />

      {(showMissingOverlay || showDownloadingOverlay) && (
        <div role="dialog" aria-modal="true" className="desktop-engine-backdrop">
          <div className="glass strong desktop-engine-dialog">
            {showDownloadingOverlay ? (
              <>
                <h2>Downloading FFmpeg</h2>
                <p>
                  {dlStageLabel}
                  {dlPercent !== null ? ` (${dlPercent.toFixed(0)}%)` : ''}
                  {dlBytesLabel ? ` · ${dlBytesLabel}` : ''}
                </p>
                <div
                  className="pbar"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={dlPercent !== null ? Math.round(dlPercent) : undefined}
                >
                  <i
                    className={dlPercent === null ? 'desktop-pbar-indeterminate' : undefined}
                    style={
                      dlPercent !== null
                        ? { width: `${Math.min(100, Math.max(0, dlPercent))}%` }
                        : undefined
                    }
                  />
                </div>
                <pre className="desktop-engine-log">
                  {terminalLogs.slice(-8).join('\n') || 'Preparing verified download...'}
                </pre>
              </>
            ) : (
              <>
                <h2>FFmpeg Not Found</h2>
                <p>
                  FFmpeg is required to convert media files on this device. Download verified binaries
                  automatically, or install FFmpeg to your system PATH.
                </p>
                {downloadError && (
                  <p role="alert" style={{ color: 'var(--err, #d93025)', userSelect: 'text' }}>
                    Download failed: {downloadError}
                  </p>
                )}
                <button
                  type="button"
                  className="btn primary"
                  style={{ width: '100%', justifyContent: 'center', minHeight: 44 }}
                  onClick={() => {
                    void handleDownloadEngine();
                  }}
                >
                  {downloadError ? 'Retry Download' : 'Download FFmpeg Core'}
                </button>
                <p className="mute" style={{ fontSize: '12.5px', margin: '14px 0 0' }}>
                  Downloads ~80 MB of prebuilt binaries (SHA-256 verified).
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
