import type { Dispatch, SetStateAction } from 'react';
import type { CommandOptions, RuntimePlatform } from '@ffmpeg-ui/core';

export type MediaItemStatus = 'queued' | 'working' | 'done' | 'error';

export interface MediaInfo {
  format_name?: string;
  duration?: number;
  size_mb?: number | string;
  bitrate_kbps?: number | string;
  video_codec?: string;
  audio_codec?: string;
  width?: number;
  height?: number;
  fps?: number;
  sample_rate?: number | string;
  channels?: number;
}

export interface MediaItem {
  id: string;
  name: string;
  path?: string;
  sizeBytes?: number;
  previewUrl?: string;
  file?: File;
  probe?: MediaInfo | null;
  status?: MediaItemStatus;
  progress?: number;
  error?: string | null;
  outputName?: string;
  outputPath?: string;
  outputSizeBytes?: number;
}

export interface BatchExecutionItem {
  item: MediaItem;
  options: CommandOptions;
}

export interface ProgressInfo {
  percent: number;
  fps?: number;
  frame?: number;
  speed?: string | number;
  sizeMb?: number;
  etaSec?: number;
  timeSec?: number;
}

export interface BatchStatus {
  current: number;
  total: number;
  currentName?: string;
  currentId?: string;
}

export interface EngineState {
  status: 'loading' | 'ready' | 'missing' | 'error';
  percent?: number | null;
  detail?: string | null;
  version?: string | null;
  errorMessage?: string | null;
}

export interface MediaEditorProps {
  // Core state
  queue: MediaItem[];
  setQueue: Dispatch<SetStateAction<MediaItem[]>>;
  activeFileId: string | null;
  setActiveFileId: Dispatch<SetStateAction<string | null>>;
  mediaInfo: MediaInfo | null;
  options: CommandOptions;
  setOptions: Dispatch<SetStateAction<CommandOptions>>;

  // Actions
  onAddFiles: () => void;
  onDropFiles: (files: File[]) => void;
  onExecute: (jobs: BatchExecutionItem[], isBatch: boolean) => void | Promise<void>;
  onCancel: () => void;
  onRemoveItem?: (item: MediaItem) => void;

  // Processing & logs
  isProcessing: boolean;
  isDone: boolean;
  terminalLogs: string[];
  progress: ProgressInfo | null;
  batchStatus?: BatchStatus | null;

  // Engine & platform
  capabilities?: { has_ffmpeg: boolean; version: string } | null;
  engineState?: EngineState;
  onRetryEngine?: () => void;
  platform?: RuntimePlatform;
  platformLabel?: string;
  headerBlurb?: string;

  // Per-file & batch save / clear
  onSaveItem?: (item: MediaItem) => void;
  onSaveAll?: (doneItems: MediaItem[]) => void;
  onClearDone?: () => void;
  saveItemLabel?: string;
  saveAllLabel?: string;

  // Optional Desktop / Server output folder
  outputDir?: string | null;
  onPickOutputDir?: () => void;

  // Alerts & links
  errorMessage?: string | null;
  onDismissError?: () => void;
  warningMessage?: string | null;
  onDismissWarning?: () => void;
  onOpenExternalUrl?: (url: string) => void;

  // Appearance & host integration
  theme?: 'dark' | 'light';
  onThemeChange?: (theme: 'dark' | 'light') => void;
  onToggleTheme?: () => void;
  reduceTransparency?: boolean;
  onReduceTransparencyChange?: (solid: boolean) => void;
  showInternalHeader?: boolean;
  enableWindowDragRegion?: boolean;
  isExternalDragOver?: boolean;
  toastMessage?: { id: number; text: string } | null;
}
