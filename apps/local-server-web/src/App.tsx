import { useCallback, useEffect, useRef, useState } from 'react';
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

interface CapabilitiesResponse {
  has_ffmpeg: boolean;
  has_ffprobe?: boolean;
  version: string;
  encoders?: string[];
  hwaccel?: string[];
}

interface AuthTokenResponse {
  token?: string;
}

interface UploadResponse {
  file_id?: string;
  stored_name?: string;
  original_name?: string;
  preview_url?: string;
  probe?: MediaInfo | null;
}

interface JobStartResponse {
  job_id?: string;
  command?: string;
}

interface ProgressEventPayload {
  job_id?: string;
  status?: 'processing' | 'done' | 'error' | 'cancelled';
  progress?: number;
  fps?: number;
  frame?: number;
  size_mb?: number;
  eta_sec?: number;
  done?: boolean;
  error?: string | null;
  output?: string;
}

type StreamOutcome = 'done' | 'cancelled';

const THEME_STORAGE_KEY = 'ffmpeg-ui-theme';
const GLASS_STORAGE_KEY = 'ffmpeg-ui-glass';
const SERVER_UNREACHABLE_MSG =
  'Unable to reach the local Flask server (http://127.0.0.1:5000). Start the local server and retry.';

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return fallback;
}

function withTokenQuery(url: string, token: string): string {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}token=${encodeURIComponent(token)}`;
}

function authHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  return {
    'X-Local-Token': token,
    ...extra,
  };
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

async function readApiJson<T>(res: Response, fallbackContext: string): Promise<T> {
  const contentType = res.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');

  if (!res.ok) {
    let detail = `${fallbackContext} (HTTP ${res.status})`;
    if (isJson) {
      try {
        const body = (await res.json()) as { error?: unknown; message?: unknown };
        if (typeof body.error === 'string' && body.error.trim()) {
          detail = body.error;
        } else if (typeof body.message === 'string' && body.message.trim()) {
          detail = body.message;
        }
      } catch {
        // Non-parseable JSON error payload; fall back to HTTP status detail
      }
    } else {
      try {
        const text = (await res.text()).trim();
        if (text && text.length < 240 && !text.startsWith('<')) {
          detail = `${detail}: ${text}`;
        }
      } catch {
        // Ignore body read failure
      }
    }
    throw new Error(detail);
  }

  if (!isJson) {
    throw new Error(`${fallbackContext}: server returned a non-JSON response`);
  }

  return (await res.json()) as T;
}

function buildStructuredConvertOptions(opts: CommandOptions): Record<string, unknown> {
  const { input: _input, output: _output, custom: _custom, ...rest } = opts;
  void _input;
  void _output;
  void _custom;
  return rest;
}

function triggerSingleDownload(jobId: string, token: string): void {
  const anchor = document.createElement('a');
  anchor.href = withTokenQuery(`/download/${encodeURIComponent(jobId)}`, token);
  anchor.download = '';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

async function triggerBatchZipDownload(jobIds: string[], token: string): Promise<void> {
  const res = await fetch('/download-all', {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ job_ids: jobIds }),
  });

  if (!res.ok) {
    await readApiJson<never>(res, 'Failed to download batch ZIP');
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = 'batch_converted.zip';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
}

function formatProgressLog(payload: ProgressEventPayload): string {
  const parts: string[] = [];
  if (typeof payload.frame === 'number' && payload.frame > 0) {
    parts.push(`frame=${payload.frame}`);
  }
  if (typeof payload.fps === 'number' && payload.fps > 0) {
    parts.push(`fps=${payload.fps.toFixed(1)}`);
  }
  if (typeof payload.size_mb === 'number' && payload.size_mb > 0) {
    parts.push(`size=${payload.size_mb.toFixed(2)}MB`);
  }
  if (typeof payload.progress === 'number') {
    parts.push(`progress=${payload.progress.toFixed(1)}%`);
  }
  if (typeof payload.eta_sec === 'number' && payload.eta_sec > 0) {
    parts.push(`eta=${Math.round(payload.eta_sec)}s`);
  }
  return parts.join(' ');
}

export default function App() {
  const [capabilities, setCapabilities] = useState<{ has_ffmpeg: boolean; version: string } | null>(null);
  const [serverBootstrapState, setServerBootstrapState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [serverError, setServerError] = useState<string | null>(null);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const [queue, setQueue] = useState<MediaItem[]>([]);
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDone, setIsDone] = useState(false);
  const [terminalLogs, setTerminalLogs] = useState<string[]>([]);
  const [progress, setProgress] = useState<ProgressInfo | null>(null);
  const [batchStatus, setBatchStatus] = useState<BatchStatus | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(readInitialTheme);
  const [reduceTransparency, setReduceTransparency] = useState<boolean>(readInitialReduceTransparency);
  const [toastMessage, setToastMessage] = useState<{ id: number; text: string } | null>(null);
  const [options, setOptions] = useState<CommandOptions>({
    mode: 'convert',
    fmt: 'mp4',
    vc: 'libx264',
    ac: 'aac',
    hwaccel: 'none',
  });

  const authTokenRef = useRef<string | null>(null);
  const currentJobIdRef = useRef<string | null>(null);
  const activeJobItemIdRef = useRef<string | null>(null);
  const queueRef = useRef<MediaItem[]>(queue);
  const eventSourceRef = useRef<EventSource | null>(null);
  const cancelRequestedRef = useRef(false);
  const cancelStreamRef = useRef<(() => void) | null>(null);
  const completedJobsRef = useRef<Map<string, string>>(new Map());
  const toastCounterRef = useRef(0);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const appendLog = useCallback((line: string) => {
    setTerminalLogs(prev => [...prev.slice(-199), line]);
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

  const toggleTheme = useCallback(() => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const fetchAuthToken = useCallback(async (): Promise<string> => {
    let res: Response;
    try {
      res = await fetch('/auth/token', { cache: 'no-store' });
    } catch {
      throw new Error(SERVER_UNREACHABLE_MSG);
    }

    const data = await readApiJson<AuthTokenResponse>(res, 'Failed to authenticate with local server');
    if (typeof data.token !== 'string' || !data.token.trim()) {
      throw new Error('Local server returned an empty authentication token.');
    }

    authTokenRef.current = data.token;
    return data.token;
  }, []);

  const ensureAuthToken = useCallback(async (): Promise<string> => {
    if (authTokenRef.current) {
      return authTokenRef.current;
    }
    return fetchAuthToken();
  }, [fetchAuthToken]);

  const handleRetryServer = useCallback(() => {
    setServerBootstrapState('loading');
    setServerError(null);
    setBootstrapAttempt(prev => prev + 1);
  }, []);

  // Bootstrap auth token and server capabilities on mount (and on explicit retry)
  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      try {
        await fetchAuthToken();
      } catch (err: unknown) {
        if (!cancelled) {
          const msg = getErrorMessage(err, SERVER_UNREACHABLE_MSG);
          setServerBootstrapState('error');
          setServerError(msg);
          setErrorMessage(msg);
          appendLog(`[Error] ${msg}`);
        }
        return;
      }

      try {
        const res = await fetch('/capabilities');
        const data = await readApiJson<CapabilitiesResponse>(res, 'Failed to load server capabilities');
        if (cancelled) return;
        setCapabilities({
          has_ffmpeg: Boolean(data.has_ffmpeg),
          version: data.version || 'unknown',
        });
        setServerBootstrapState('ready');
        if (!data.has_ffmpeg) {
          const msg = 'FFmpeg was not detected on the local server PATH. Install FFmpeg and restart the server.';
          setServerError(msg);
          setErrorMessage(msg);
        } else {
          setServerError(null);
          setErrorMessage(null);
          appendLog(`[System] Local server FFmpeg ${data.version || 'ready'}`);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          const msg = getErrorMessage(err, 'Failed to load FFmpeg capabilities from local server.');
          setServerBootstrapState('error');
          setServerError(msg);
          setErrorMessage(msg);
          appendLog(`[Error] ${msg}`);
        }
      }
    };

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, [appendLog, bootstrapAttempt, fetchAuthToken]);

  // Ensure any active EventSource is closed on unmount
  useEffect(() => {
    return () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      cancelStreamRef.current = null;
    };
  }, []);

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;

      setErrorMessage(null);
      let token: string;
      try {
        token = await ensureAuthToken();
      } catch (err: unknown) {
        const msg = getErrorMessage(err, SERVER_UNREACHABLE_MSG);
        setErrorMessage(msg);
        appendLog(`[Error] ${msg}`);
        return;
      }

      const uploadedItems: MediaItem[] = [];
      const uploadErrors: string[] = [];

      for (const file of files) {
        try {
          const formData = new FormData();
          formData.append('file', file);

          const res = await fetch('/upload', {
            method: 'POST',
            headers: authHeaders(token),
            body: formData,
          });
          const data = await readApiJson<UploadResponse>(res, `Upload failed for "${file.name}"`);

          if (!data.stored_name) {
            throw new Error(`Upload response for "${file.name}" did not include stored_name.`);
          }

          const previewUrl = data.preview_url
            ? withTokenQuery(data.preview_url, token)
            : withTokenQuery(`/uploads/${encodeURIComponent(data.stored_name)}`, token);

          uploadedItems.push({
            id: data.file_id || crypto.randomUUID(),
            name: data.original_name || file.name,
            path: data.stored_name,
            sizeBytes: file.size,
            previewUrl,
            probe: data.probe ?? null,
            status: 'queued',
            progress: 0,
            error: null,
          });
        } catch (err: unknown) {
          const msg = getErrorMessage(err, `Failed to upload "${file.name}"`);
          uploadErrors.push(msg);
          appendLog(`[Error] ${msg}`);
        }
      }

      if (uploadedItems.length > 0) {
        setQueue(prev => [...prev, ...uploadedItems]);
        setActiveFileId(prev => prev ?? uploadedItems[0].id);
        setIsDone(false);
      }

      if (uploadErrors.length > 0) {
        setErrorMessage(uploadErrors.join(' | '));
      }
    },
    [appendLog, ensureAuthToken],
  );

  const handleRemoveItem = useCallback((item: MediaItem) => {
    completedJobsRef.current.delete(item.id);
    setQueue(prev => {
      const next = prev.filter(q => q.id !== item.id);
      setActiveFileId(curr => (curr === item.id ? (next[0]?.id ?? null) : curr));
      return next;
    });
  }, []);

  const handleClearDone = useCallback(() => {
    setQueue(prev => {
      prev.forEach(q => {
        if (q.status === 'done') completedJobsRef.current.delete(q.id);
      });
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
      const jobId = completedJobsRef.current.get(item.id);
      if (!jobId) {
        setErrorMessage(`Output for "${item.name}" is unavailable. Convert the file again.`);
        return;
      }
      try {
        const token = await ensureAuthToken();
        triggerSingleDownload(jobId, token);
        showToast(`Saving "${item.name}"`);
      } catch (err: unknown) {
        const msg = getErrorMessage(err, `Failed to save "${item.name}"`);
        setErrorMessage(msg);
      }
    },
    [ensureAuthToken, showToast],
  );

  const handleSaveAll = useCallback(
    async (doneItems: MediaItem[]) => {
      const jobIds = doneItems
        .map(item => completedJobsRef.current.get(item.id))
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
      if (jobIds.length === 0) {
        setErrorMessage('No converted outputs are available to save.');
        return;
      }
      try {
        const token = await ensureAuthToken();
        if (jobIds.length === 1) {
          triggerSingleDownload(jobIds[0], token);
          showToast('Saving file');
        } else {
          appendLog(`[Batch] Downloading ${jobIds.length} outputs as batch_converted.zip`);
          await triggerBatchZipDownload(jobIds, token);
          showToast(`Saved ${jobIds.length} files as ZIP`);
        }
      } catch (err: unknown) {
        const msg = getErrorMessage(err, 'Failed to download converted files.');
        setErrorMessage(msg);
        appendLog(`[Error] ${msg}`);
      }
    },
    [appendLog, ensureAuthToken, showToast],
  );

  const streamJobProgress = useCallback(
    (jobId: string, token: string, itemId: string | null): Promise<{ outcome: StreamOutcome; output?: string }> => {
      return new Promise((resolve, reject) => {
        if (eventSourceRef.current) {
          eventSourceRef.current.close();
          eventSourceRef.current = null;
        }

        const es = new EventSource(withTokenQuery(`/progress/${encodeURIComponent(jobId)}`, token));
        eventSourceRef.current = es;
        let settled = false;
        let lastLoggedPct = -10;

        const finish = (outcome: { outcome: StreamOutcome; output?: string } | Error) => {
          if (settled) return;
          settled = true;
          es.close();
          if (eventSourceRef.current === es) {
            eventSourceRef.current = null;
          }
          cancelStreamRef.current = null;
          if (outcome instanceof Error) {
            reject(outcome);
          } else {
            resolve(outcome);
          }
        };

        cancelStreamRef.current = () => {
          finish({ outcome: 'cancelled' });
        };

        es.onmessage = (event: MessageEvent<string>) => {
          let payload: ProgressEventPayload;
          try {
            payload = JSON.parse(event.data) as ProgressEventPayload;
          } catch {
            appendLog('[Warning] Ignored malformed progress event from server');
            return;
          }

          if (payload.status === 'processing') {
            const pct = typeof payload.progress === 'number' ? Math.min(100, Math.max(0, payload.progress)) : 0;
            setProgress({
              percent: pct,
              fps: typeof payload.fps === 'number' ? payload.fps : undefined,
              frame: typeof payload.frame === 'number' ? payload.frame : undefined,
              sizeMb: typeof payload.size_mb === 'number' ? payload.size_mb : undefined,
              etaSec: typeof payload.eta_sec === 'number' ? payload.eta_sec : undefined,
            });
            if (itemId) {
              setQueue(prev =>
                prev.map(q => (q.id === itemId && q.status === 'working' ? { ...q, progress: pct } : q)),
              );
            }
            if (pct - lastLoggedPct >= 5) {
              lastLoggedPct = pct;
              const line = formatProgressLog(payload);
              if (line) appendLog(line);
            }
          } else if (payload.status === 'done') {
            setProgress({
              percent: 100,
              fps: typeof payload.fps === 'number' ? payload.fps : undefined,
              frame: typeof payload.frame === 'number' ? payload.frame : undefined,
              sizeMb: typeof payload.size_mb === 'number' ? payload.size_mb : undefined,
              etaSec: 0,
            });
            finish({ outcome: 'done', output: payload.output });
          } else if (payload.status === 'cancelled') {
            finish({ outcome: 'cancelled' });
          } else if (payload.status === 'error') {
            const errMsg = payload.error || 'FFmpeg processing failed on local server.';
            finish(new Error(errMsg));
          }
        };

        es.onerror = () => {
          if (cancelRequestedRef.current) {
            finish({ outcome: 'cancelled' });
            return;
          }
          finish(new Error('Lost connection to local server while streaming progress.'));
        };
      });
    },
    [appendLog],
  );

  const handleExecute = useCallback(
    async (jobs: BatchExecutionItem[], isBatch: boolean) => {
      if (jobs.length === 0 || isProcessing) return;

      cancelRequestedRef.current = false;
      setErrorMessage(null);
      setIsProcessing(true);
      setIsDone(false);
      setProgress({ percent: 0 });
      setBatchStatus(null);

      try {
        const token = await ensureAuthToken();
        const isMerge = jobs[0]?.options.mode === 'merge';

        if (isMerge) {
          const mergeItems = isBatch && jobs.length >= 2 ? jobs.map(j => j.item) : queue;
          if (mergeItems.length < 2) {
            throw new Error('Need at least 2 files in the queue to merge.');
          }
          const missingPath = mergeItems.find(item => !item.path);
          if (missingPath) {
            throw new Error(`File "${missingPath.name}" is missing its uploaded server reference.`);
          }

          setBatchStatus({ current: 1, total: 1, currentName: 'Merged Output' });
          const res = await fetch('/merge', {
            method: 'POST',
            headers: authHeaders(token, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              files: mergeItems.map(item => ({ stored_name: item.path })),
              output_format: jobs[0].options.fmt || 'mp4',
              force_reencode: false,
            }),
          });
          const data = await readApiJson<JobStartResponse>(res, 'Merge request failed');
          if (!data.job_id) {
            throw new Error('Server did not return a job ID for merge.');
          }
          if (data.command) {
            appendLog(`[Command] ${data.command}`);
          }

          currentJobIdRef.current = data.job_id;
          const { outcome } = await streamJobProgress(data.job_id, token, null);
          currentJobIdRef.current = null;

          if (outcome === 'cancelled' || cancelRequestedRef.current) {
            appendLog('[Cancelled] Merge job cancelled.');
            setIsDone(false);
            return;
          }

          triggerSingleDownload(data.job_id, token);
          setIsDone(true);
          showToast('Merged file saved');
          return;
        }

        const jobItemIds = new Set(jobs.map(j => j.item.id));
        jobItemIds.forEach(id => completedJobsRef.current.delete(id));
        setQueue(prev =>
          prev.map(q =>
            jobItemIds.has(q.id) ? { ...q, status: 'queued', progress: 0, error: null } : q,
          ),
        );

        let completedCount = 0;
        let failedCount = 0;
        const completedIds = new Set<string>();
        let lastCompletedName = '';

        for (let i = 0; i < jobs.length; i += 1) {
          if (cancelRequestedRef.current) {
            break;
          }

          const { item, options: itemOptions } = jobs[i];
          if (!item.path) {
            const msg = `File "${item.name}" is missing its uploaded server reference.`;
            failedCount += 1;
            setQueue(prev =>
              prev.map(q => (q.id === item.id ? { ...q, status: 'error', progress: 0, error: msg } : q)),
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
          setProgress({ percent: 0 });

          try {
            const res = await fetch('/convert', {
              method: 'POST',
              headers: authHeaders(token, { 'Content-Type': 'application/json' }),
              body: JSON.stringify({
                stored_name: item.path,
                original_name: item.name,
                options: buildStructuredConvertOptions(itemOptions),
              }),
            });
            const data = await readApiJson<JobStartResponse>(res, `Conversion failed to start for "${item.name}"`);
            if (!data.job_id) {
              throw new Error(`Server did not return a job ID for "${item.name}".`);
            }
            if (data.command) {
              appendLog(`[Command] ${data.command}`);
            }

            currentJobIdRef.current = data.job_id;
            const { outcome, output } = await streamJobProgress(data.job_id, token, item.id);
            currentJobIdRef.current = null;

            if (outcome === 'cancelled' || cancelRequestedRef.current) {
              setQueue(prev =>
                prev.map(q => (q.id === item.id ? { ...q, status: 'queued', progress: 0 } : q)),
              );
              appendLog(`[Cancelled] Stopped during "${item.name}".`);
              setIsDone(false);
              return;
            }

            completedJobsRef.current.set(item.id, data.job_id);
            setQueue(prev =>
              prev.map(q =>
                q.id === item.id
                  ? {
                      ...q,
                      status: 'done',
                      progress: 100,
                      error: null,
                      outputName: output ?? q.outputName,
                    }
                  : q,
              ),
            );
            completedCount += 1;
            completedIds.add(item.id);
            lastCompletedName = item.name;
            appendLog(`[Done] Finished "${item.name}"`);
          } catch (err: unknown) {
            if (cancelRequestedRef.current) {
              setQueue(prev =>
                prev.map(q => (q.id === item.id ? { ...q, status: 'queued', progress: 0 } : q)),
              );
              break;
            }
            const msg = getErrorMessage(err, `Conversion failed for "${item.name}"`);
            failedCount += 1;
            setQueue(prev =>
              prev.map(q =>
                q.id === item.id ? { ...q, status: 'error', progress: 0, error: msg } : q,
              ),
            );
            setErrorMessage(msg);
            appendLog(`[Error] ${msg}`);
          } finally {
            currentJobIdRef.current = null;
            activeJobItemIdRef.current = null;
          }
        }

        if (!cancelRequestedRef.current && completedCount > 0 && failedCount === 0) {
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
      } catch (err: unknown) {
        const msg = getErrorMessage(err, 'Conversion failed on local server.');
        setErrorMessage(msg);
        appendLog(`[Error] ${msg}`);
        setIsDone(false);
      } finally {
        currentJobIdRef.current = null;
        activeJobItemIdRef.current = null;
        setIsProcessing(false);
        setProgress(null);
        setBatchStatus(null);
      }
    },
    [appendLog, ensureAuthToken, isProcessing, queue, showToast, streamJobProgress],
  );

  const handleCancel = useCallback(async () => {
    cancelRequestedRef.current = true;
    const jobId = currentJobIdRef.current;
    const itemId = activeJobItemIdRef.current;

    if (itemId) {
      setQueue(prev =>
        prev.map(q => (q.id === itemId ? { ...q, status: 'queued', progress: 0 } : q)),
      );
    }

    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (cancelStreamRef.current) {
      cancelStreamRef.current();
      cancelStreamRef.current = null;
    }

    if (jobId) {
      try {
        const token = await ensureAuthToken();
        const res = await fetch('/cancel', {
          method: 'POST',
          headers: authHeaders(token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ job_id: jobId }),
        });
        await readApiJson<{ ok?: boolean }>(res, 'Failed to cancel active job');
      } catch (err: unknown) {
        const msg = getErrorMessage(err, 'Failed to send cancel request to local server.');
        setErrorMessage(msg);
        appendLog(`[Error] ${msg}`);
      }
    }

    currentJobIdRef.current = null;
    activeJobItemIdRef.current = null;
    setIsProcessing(false);
    setIsDone(false);
    setProgress(null);
    setBatchStatus(null);
    showToast('Stopped');
  }, [appendLog, ensureAuthToken, showToast]);

  const handleOpenFilePicker = useCallback(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'audio/*,video/*';
    input.onchange = (event: Event) => {
      const target = event.target as HTMLInputElement | null;
      const selected = Array.from(target?.files ?? []);
      void handleUploadFiles(selected);
    };
    input.click();
  }, [handleUploadFiles]);

  const activeMediaInfo: MediaInfo | null = activeFileId
    ? queue.find(item => item.id === activeFileId)?.probe ?? null
    : null;

  const engineState: EngineState =
    serverBootstrapState === 'loading'
      ? {
          status: 'loading',
          detail: 'Connecting to local server...',
        }
      : serverBootstrapState === 'error'
        ? {
            status: 'error',
            errorMessage: serverError ?? SERVER_UNREACHABLE_MSG,
          }
        : capabilities?.has_ffmpeg
          ? {
              status: 'ready',
              version: capabilities.version,
            }
          : {
              status: 'missing',
              errorMessage: serverError ?? 'FFmpeg not detected on local server PATH.',
            };

  return (
    <MediaEditor
      capabilities={capabilities}
      engineState={engineState}
      onRetryEngine={handleRetryServer}
      onAddFiles={handleOpenFilePicker}
      onDropFiles={files => {
        void handleUploadFiles(files);
      }}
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
      isProcessing={isProcessing}
      isDone={isDone}
      terminalLogs={terminalLogs}
      progress={progress}
      batchStatus={batchStatus}
      queue={queue}
      setQueue={setQueue}
      activeFileId={activeFileId}
      setActiveFileId={setActiveFileId}
      mediaInfo={activeMediaInfo}
      options={options}
      setOptions={setOptions}
      platform="local-server"
      platformLabel="Local Server"
      errorMessage={errorMessage}
      onDismissError={() => setErrorMessage(null)}
      theme={theme}
      onThemeChange={setTheme}
      onToggleTheme={toggleTheme}
      reduceTransparency={reduceTransparency}
      onReduceTransparencyChange={setReduceTransparency}
      toastMessage={toastMessage}
    />
  );
}
