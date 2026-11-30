import { useState, useCallback, useEffect, useRef } from 'react';
import { MediaEditor } from '@ffmpeg-ui/ui';
import type {
  BatchExecutionItem,
  BatchStatus,
  EngineState,
  MediaInfo,
  MediaItem,
} from '@ffmpeg-ui/ui';
import { planFFmpegJob } from '@ffmpeg-ui/core';
import type { CommandOptions } from '@ffmpeg-ui/core';
import {
  useFFmpeg,
  WASM_FFMPEG_VERSION,
  isFFmpegCancelledError,
  sanitizeVfsExtension,
} from './useFFmpeg';

const LARGE_FILE_THRESHOLD_BYTES = 500 * 1024 * 1024; // 500 MB
const PROBE_TIMEOUT_MS = 5000;
const THEME_STORAGE_KEY = 'ffmpeg-ui-theme';
const GLASS_STORAGE_KEY = 'ffmpeg-ui-glass';

const RE_VIDEO_FILE = /\.(mp4|webm|mov|mkv|avi|m4v|ogv|flv|wmv|ts|3gp|gif|mpg|mpeg)$/i;
const RE_AUDIO_FILE = /\.(mp3|wav|ogg|flac|m4a|aac|opus|wma|aiff|ac3)$/i;

interface SavedOutput {
  blob: Blob;
  url: string;
  filename: string;
  sizeBytes: number;
}

let jobCounter = 0;

function nextJobId(): string {
  jobCounter += 1;
  return `${jobCounter}_${Date.now().toString(36)}`;
}

function createItemId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function getFileExtension(name: string): string {
  const dotIdx = name.lastIndexOf('.');
  return dotIdx > 0 ? name.slice(dotIdx + 1) : '';
}

function buildDownloadFilename(originalName: string, outputExt: string): string {
  const cleanExt = sanitizeVfsExtension(outputExt, 'bin');
  const dotIdx = originalName.lastIndexOf('.');
  const rawBase = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  const safeBase =
    rawBase
      .replace(/^[-.\s]+/, '')
      .replace(/[<>:"/\\|?*]/g, '_')
      .trim() || 'output';
  return `${safeBase}_converted.${cleanExt}`;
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

function triggerBlobDownload(url: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

function probeHTML5(file: File): Promise<MediaInfo> {
  return new Promise((resolve) => {
    const sizeMb = file.size / (1024 * 1024);
    const name = file.name.toLowerCase();
    const isVideo = RE_VIDEO_FILE.test(name);
    const isAudio = RE_AUDIO_FILE.test(name);

    if (!isVideo && !isAudio) {
      resolve({ size_mb: sizeMb });
      return;
    }

    const url = URL.createObjectURL(file);
    const el: HTMLVideoElement | HTMLAudioElement = isVideo
      ? document.createElement('video')
      : document.createElement('audio');
    el.preload = 'metadata';

    let settled = false;
    const finish = (info: MediaInfo) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      el.onloadedmetadata = null;
      el.onerror = null;
      el.removeAttribute('src');
      el.load();
      URL.revokeObjectURL(url);
      resolve(info);
    };

    const timeoutId = window.setTimeout(() => {
      finish({ size_mb: sizeMb, format_name: file.type || undefined });
    }, PROBE_TIMEOUT_MS);

    el.onloadedmetadata = () => {
      const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : undefined;
      const videoEl = isVideo ? (el as HTMLVideoElement) : null;
      finish({
        duration,
        width: videoEl && videoEl.videoWidth > 0 ? videoEl.videoWidth : undefined,
        height: videoEl && videoEl.videoHeight > 0 ? videoEl.videoHeight : undefined,
        size_mb: sizeMb,
        format_name: file.type || undefined,
        video_codec: isVideo ? 'html5_video' : undefined,
        audio_codec: isAudio ? 'html5_audio' : undefined,
      });
    };

    el.onerror = () => {
      finish({ size_mb: sizeMb, format_name: file.type || undefined });
    };

    el.src = url;
  });
}

async function pickFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'audio/*,video/*';

    let settled = false;
    const done = (files: File[]) => {
      if (settled) return;
      settled = true;
      input.onchange = null;
      input.removeEventListener('cancel', onCancel);
      resolve(files);
    };

    const onCancel = () => done([]);
    input.addEventListener('cancel', onCancel, { once: true });
    input.onchange = (e) => {
      done(Array.from((e.target as HTMLInputElement).files ?? []));
    };
    input.click();
  });
}

export default function App() {
  const { state, isReady, logs, progress, appendLog, retry, exec, cancel } = useFFmpeg();

  const [isProcessing, setIsProcessing] = useState(false);
  const [isDone, setIsDone] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [largeFileWarning, setLargeFileWarning] = useState<string | null>(null);
  const [batchStatus, setBatchStatus] = useState<BatchStatus | null>(null);
  const [queue, setQueue] = useState<MediaItem[]>([]);
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(readInitialTheme);
  const [reduceTransparency, setReduceTransparency] = useState<boolean>(readInitialReduceTransparency);
  const [toastMessage, setToastMessage] = useState<{ id: number; text: string } | null>(null);
  const [options, setOptions] = useState<CommandOptions>({
    mode: 'convert',
    input: '',
    fmt: 'mp4',
    vc: 'libx264',
    ac: 'aac',
    crf: '23',
  });

  const cancelledRef = useRef(false);
  const activeJobItemIdRef = useRef<string | null>(null);
  const queueRef = useRef<MediaItem[]>(queue);
  const outputsRef = useRef<Map<string, SavedOutput>>(new Map());
  const previewUrlsRef = useRef<Map<string, string>>(new Map());
  const toastCounterRef = useRef(0);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const showToast = useCallback((text: string) => {
    toastCounterRef.current += 1;
    setToastMessage({ id: toastCounterRef.current, text });
  }, []);

  // Persist theme and glass preference on documentElement + localStorage.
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

  const toggleTheme = useCallback(() => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Sync live WASM encode progress onto the currently active queue row.
  useEffect(() => {
    const itemId = activeJobItemIdRef.current;
    if (!itemId || !progress) return;
    setQueue(prev =>
      prev.map(q =>
        q.id === itemId && q.status === 'working'
          ? { ...q, progress: Math.min(100, Math.max(0, progress.percent)) }
          : q,
      ),
    );
  }, [progress]);

  // Revoke all blob URLs on unmount to avoid leaking tab RAM.
  useEffect(() => {
    const outputs = outputsRef.current;
    const previews = previewUrlsRef.current;
    return () => {
      outputs.forEach(out => URL.revokeObjectURL(out.url));
      outputs.clear();
      previews.forEach(url => URL.revokeObjectURL(url));
      previews.clear();
    };
  }, []);

  const revokeOutput = useCallback((itemId: string) => {
    const existing = outputsRef.current.get(itemId);
    if (existing) {
      URL.revokeObjectURL(existing.url);
      outputsRef.current.delete(itemId);
    }
  }, []);

  const revokePreview = useCallback((itemId: string) => {
    const existing = previewUrlsRef.current.get(itemId);
    if (existing) {
      URL.revokeObjectURL(existing);
      previewUrlsRef.current.delete(itemId);
    }
  }, []);

  const buildItems = useCallback(
    async (files: File[]): Promise<MediaItem[]> => {
      const oversized = files.filter(f => f.size > LARGE_FILE_THRESHOLD_BYTES);
      if (oversized.length > 0) {
        const names = oversized
          .map(f => `${f.name} (${(f.size / (1024 * 1024)).toFixed(0)} MB)`)
          .join(', ');
        const warning =
          `Large file warning: ${names} exceeds 500 MB. Browser WebAssembly holds media in tab memory and may run out of RAM. Consider the desktop app for large files.`;
        setLargeFileWarning(warning);
        appendLog(`[App] Warning: ${warning}`);
      }

      return Promise.all(
        files.map(async (f) => {
          const id = createItemId();
          const previewUrl = URL.createObjectURL(f);
          previewUrlsRef.current.set(id, previewUrl);
          return {
            id,
            name: f.name,
            sizeBytes: f.size,
            file: f,
            previewUrl,
            probe: await probeHTML5(f),
            status: 'queued' as const,
            progress: 0,
            error: null,
          };
        }),
      );
    },
    [appendLog],
  );

  const enqueueFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      const newItems = await buildItems(files);
      setQueue(prev => [...prev, ...newItems]);
      setActiveFileId(prev => prev ?? newItems[0]?.id ?? null);
      setIsDone(false);
    },
    [buildItems],
  );

  const handleAddFiles = useCallback(async () => {
    const files = await pickFiles();
    await enqueueFiles(files);
  }, [enqueueFiles]);

  const handleDropFiles = useCallback(
    async (files: File[]) => {
      await enqueueFiles(files);
    },
    [enqueueFiles],
  );

  const handleRemoveItem = useCallback(
    (item: MediaItem) => {
      revokeOutput(item.id);
      revokePreview(item.id);
      setQueue(prev => {
        const next = prev.filter(q => q.id !== item.id);
        setActiveFileId(curr => (curr === item.id ? (next[0]?.id ?? null) : curr));
        return next;
      });
    },
    [revokeOutput, revokePreview],
  );

  const handleClearDone = useCallback(() => {
    setQueue(prev => {
      const doneIds = prev.filter(q => q.status === 'done').map(q => q.id);
      doneIds.forEach(id => {
        revokeOutput(id);
        revokePreview(id);
      });
      const remaining = prev.filter(q => q.status !== 'done');
      setActiveFileId(curr =>
        curr && remaining.some(q => q.id === curr) ? curr : (remaining[0]?.id ?? null),
      );
      return remaining;
    });
    setIsDone(false);
  }, [revokeOutput, revokePreview]);

  const handleSaveItem = useCallback(
    (item: MediaItem) => {
      const saved = outputsRef.current.get(item.id);
      if (!saved) {
        setErrorMessage(`Output for "${item.name}" is no longer available. Convert the file again.`);
        return;
      }
      triggerBlobDownload(saved.url, saved.filename);
      showToast(`Saved "${saved.filename}"`);
    },
    [showToast],
  );

  const handleSaveAll = useCallback(
    (doneItems: MediaItem[]) => {
      const available = doneItems
        .map(item => outputsRef.current.get(item.id))
        .filter((entry): entry is SavedOutput => entry !== undefined);
      if (available.length === 0) {
        setErrorMessage('No converted outputs are available to save.');
        return;
      }
      available.forEach((entry, idx) => {
        if (idx === 0) {
          triggerBlobDownload(entry.url, entry.filename);
        } else {
          window.setTimeout(() => {
            triggerBlobDownload(entry.url, entry.filename);
          }, idx * 140);
        }
      });
      showToast(
        available.length === 1
          ? `Saved "${available[0].filename}"`
          : `Saved ${available.length} files`,
      );
    },
    [showToast],
  );

  const handleCancel = useCallback(() => {
    cancelledRef.current = true;
    const activeId = activeJobItemIdRef.current;
    if (activeId) {
      setQueue(prev =>
        prev.map(q => (q.id === activeId ? { ...q, status: 'queued', progress: 0 } : q)),
      );
    }
    setIsDone(false);
    cancel();
    showToast('Stopped');
  }, [cancel, showToast]);

  const handleExecute = useCallback(
    async (jobs: BatchExecutionItem[], isBatch: boolean) => {
      if (jobs.length === 0 || isProcessing) return;
      if (!isReady) {
        const msg = 'FFmpeg WebAssembly is still loading. Wait until the engine is ready.';
        setErrorMessage(msg);
        appendLog(`[App] Error: ${msg}`);
        return;
      }

      cancelledRef.current = false;
      setIsProcessing(true);
      setIsDone(false);
      setErrorMessage(null);

      // Reset statuses for jobs about to run and release any stale outputs for them
      const jobIds = new Set(jobs.map(j => j.item.id));
      jobIds.forEach(id => revokeOutput(id));
      setQueue(prev =>
        prev.map(q => (jobIds.has(q.id) ? { ...q, status: 'queued', progress: 0, error: null } : q)),
      );

      let completedCount = 0;
      let failedCount = 0;
      const completedIds = new Set<string>();
      let lastCompletedName = '';

      try {
        for (let i = 0; i < jobs.length; i += 1) {
          if (cancelledRef.current) break;

          const { item, options: jobOpts } = jobs[i];
          if (!item.file) {
            const msg = `${item.name}: Missing browser file reference.`;
            failedCount += 1;
            setQueue(prev =>
              prev.map(q => (q.id === item.id ? { ...q, status: 'error', error: msg } : q)),
            );
            setErrorMessage(msg);
            continue;
          }

          activeJobItemIdRef.current = item.id;
          setQueue(prev =>
            prev.map(q =>
              q.id === item.id ? { ...q, status: 'working', progress: 0, error: null } : q,
            ),
          );
          setBatchStatus({
            current: i + 1,
            total: jobs.length,
            currentName: item.name,
            currentId: item.id,
          });

          try {
            const jobId = nextJobId();
            const safeInExt = sanitizeVfsExtension(getFileExtension(item.name), 'bin');
            const vfsInputName = `in_${jobId}.${safeInExt}`;
            const durationSec =
              typeof item.probe?.duration === 'number' && Number.isFinite(item.probe.duration)
                ? item.probe.duration
                : undefined;

            const initialPlan = planFFmpegJob(
              { ...jobOpts, input: vfsInputName, output: undefined, durationSec },
              'wasm',
            );

            if (initialPlan.errors.length > 0) {
              throw new Error(`${item.name}: ${initialPlan.errors.join(' ')}`);
            }

            for (const warning of initialPlan.warnings) {
              appendLog(`[Planner] Warning (${item.name}): ${warning}`);
            }

            const safeOutExt = sanitizeVfsExtension(initialPlan.outputExt, 'bin');
            const vfsOutputName = `out_${jobId}.${safeOutExt}`;

            const finalPlan = planFFmpegJob(
              {
                ...jobOpts,
                input: vfsInputName,
                output: vfsOutputName,
                durationSec,
              },
              'wasm',
            );

            if (finalPlan.errors.length > 0) {
              throw new Error(`${item.name}: ${finalPlan.errors.join(' ')}`);
            }

            const blob = await exec({
              args: finalPlan.args,
              inputFile: item.file,
              vfsInputName,
              vfsOutputName,
            });

            if (cancelledRef.current) break;

            if (blob.size === 0) {
              throw new Error(`${item.name}: FFmpeg produced an empty (0-byte) output file.`);
            }

            const downloadName = buildDownloadFilename(item.name, finalPlan.outputExt);
            const url = URL.createObjectURL(blob);
            revokeOutput(item.id);
            outputsRef.current.set(item.id, {
              blob,
              url,
              filename: downloadName,
              sizeBytes: blob.size,
            });

            setQueue(prev =>
              prev.map(q =>
                q.id === item.id
                  ? {
                      ...q,
                      status: 'done',
                      progress: 100,
                      error: null,
                      outputName: downloadName,
                      outputSizeBytes: blob.size,
                    }
                  : q,
              ),
            );

            appendLog(
              `[App] Done ${isBatch ? `[${i + 1}/${jobs.length}] ` : ''}${downloadName} (${(blob.size / 1024).toFixed(1)} kB)`,
            );
            completedCount += 1;
            completedIds.add(item.id);
            lastCompletedName = item.name;
          } catch (err) {
            if (isFFmpegCancelledError(err) || cancelledRef.current) {
              setQueue(prev =>
                prev.map(q => (q.id === item.id ? { ...q, status: 'queued', progress: 0 } : q)),
              );
              appendLog('[App] Conversion cancelled.');
              break;
            }
            const msg = err instanceof Error ? err.message : String(err);
            failedCount += 1;
            setQueue(prev =>
              prev.map(q =>
                q.id === item.id ? { ...q, status: 'error', progress: 0, error: msg } : q,
              ),
            );
            appendLog(`[App] Error: ${msg}`);
            setErrorMessage(msg);
          } finally {
            activeJobItemIdRef.current = null;
          }
        }

        if (!cancelledRef.current && completedCount > 0 && failedCount === 0) {
          const allQueueDone =
            queueRef.current.length > 0 &&
            queueRef.current.every(q => completedIds.has(q.id) || q.status === 'done');
          setIsDone(allQueueDone);
          if (allQueueDone && queueRef.current.length > 1) {
            showToast('All files converted');
          } else if (completedCount === 1) {
            showToast(`Converted "${lastCompletedName}"`);
          } else {
            showToast(`Converted ${completedCount} files`);
          }
        }
      } finally {
        activeJobItemIdRef.current = null;
        setIsProcessing(false);
        setBatchStatus(null);
      }
    },
    [isProcessing, isReady, appendLog, exec, revokeOutput, showToast],
  );

  const activeMediaInfo = activeFileId
    ? (queue.find(q => q.id === activeFileId)?.probe ?? null)
    : null;

  const engineState: EngineState =
    state.step === 'ready'
      ? {
          status: 'ready',
          version: WASM_FFMPEG_VERSION,
        }
      : state.step === 'error'
        ? {
            status: 'error',
            errorMessage: state.errorMessage ?? 'FFmpeg WebAssembly failed to load.',
          }
        : {
            status: 'loading',
            percent: null,
            detail: 'One-time download (~32 MB, cached locally)',
          };

  return (
    <MediaEditor
      capabilities={isReady ? { has_ffmpeg: true, version: WASM_FFMPEG_VERSION } : null}
      engineState={engineState}
      onRetryEngine={retry}
      onAddFiles={handleAddFiles}
      onDropFiles={handleDropFiles}
      onRemoveItem={handleRemoveItem}
      onExecute={handleExecute}
      onCancel={handleCancel}
      onSaveItem={handleSaveItem}
      onSaveAll={handleSaveAll}
      onClearDone={handleClearDone}
      isProcessing={isProcessing}
      isDone={isDone}
      terminalLogs={logs}
      progress={progress}
      queue={queue}
      setQueue={setQueue}
      activeFileId={activeFileId}
      setActiveFileId={setActiveFileId}
      mediaInfo={activeMediaInfo}
      options={options}
      setOptions={setOptions}
      platform="wasm"
      platformLabel="Browser WASM"
      errorMessage={errorMessage}
      onDismissError={() => setErrorMessage(null)}
      warningMessage={largeFileWarning}
      onDismissWarning={() => setLargeFileWarning(null)}
      batchStatus={batchStatus}
      theme={theme}
      onThemeChange={setTheme}
      onToggleTheme={toggleTheme}
      reduceTransparency={reduceTransparency}
      onReduceTransparencyChange={setReduceTransparency}
      toastMessage={toastMessage}
    />
  );
}
