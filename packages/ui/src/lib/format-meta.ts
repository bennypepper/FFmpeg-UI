import {
  getPlatformCapabilities,
  normalizeAudioCodec,
  parseTimestamp,
  reconcileOptionsForFormat,
} from '@ffmpeg-ui/core';
import type { AudioCodec, CommandOptions, RuntimePlatform, VideoCodec } from '@ffmpeg-ui/core';
import type { MediaInfo, MediaItem } from '../types';
import {
  detectMediaType,
  getItemDurationSec,
  getItemSizeBytes,
  isSourceLossyAudio,
} from './media-utils';

export interface AudioFormatMeta {
  fmt: string;
  label: string;
  codec: AudioCodec;
  lossy: boolean;
  bitrates?: number[];
  defaultBitrate?: number;
  uncompressedRatio?: number;
}

export const AUDIO_FORMAT_LIST: AudioFormatMeta[] = [
  { fmt: 'mp3', label: 'MP3', codec: 'libmp3lame', lossy: true, bitrates: [128, 192, 256, 320], defaultBitrate: 256 },
  { fmt: 'm4a', label: 'AAC', codec: 'aac', lossy: true, bitrates: [128, 192, 256], defaultBitrate: 256 },
  { fmt: 'ogg', label: 'Opus', codec: 'libopus', lossy: true, bitrates: [64, 96, 128, 192], defaultBitrate: 128 },
  { fmt: 'flac', label: 'FLAC', codec: 'flac', lossy: false, uncompressedRatio: 0.55 },
  { fmt: 'wav', label: 'WAV', codec: 'pcm_s16le', lossy: false, uncompressedRatio: 1.0 },
];

export const AUDIO_FORMAT_BY_FMT: Record<string, AudioFormatMeta> = Object.fromEntries(
  AUDIO_FORMAT_LIST.map(m => [m.fmt, m]),
);

export interface VideoFormatMeta {
  fmt: string;
  label: string;
}

export const ALL_VIDEO_FORMAT_LIST: VideoFormatMeta[] = [
  { fmt: 'mp4', label: 'MP4' },
  { fmt: 'mkv', label: 'MKV' },
  { fmt: 'webm', label: 'WebM' },
  { fmt: 'mov', label: 'MOV' },
  { fmt: 'gif', label: 'GIF' },
  { fmt: 'avi', label: 'AVI' },
];

export type VideoQualityTier = 'Small' | 'Balanced' | 'High';

export const VIDEO_QUALITY_TIERS: Record<
  VideoQualityTier,
  { crf: string; mbps: number }
> = {
  Small: { crf: '28', mbps: 2.5 },
  Balanced: { crf: '23', mbps: 5.0 },
  High: { crf: '18', mbps: 9.0 },
};

export function inferVideoQualityTier(crf?: string): VideoQualityTier {
  const n = Number(crf ?? '23');
  if (!Number.isFinite(n)) return 'Balanced';
  if (n >= 27) return 'Small';
  if (n <= 20) return 'High';
  return 'Balanced';
}

export interface PresetDef {
  id: string;
  label: string;
  group: 'primary' | 'secondary';
  type: 'audio' | 'video';
  opts: Partial<CommandOptions>;
}

export const AUDIO_PRESETS: PresetDef[] = [
  {
    id: 'hq-mp3',
    label: 'HQ MP3',
    group: 'primary',
    type: 'audio',
    opts: { mode: 'audio', fmt: 'mp3', ac: 'libmp3lame', ab: '320k' },
  },
  {
    id: 'apple-aac',
    label: 'Apple AAC',
    group: 'primary',
    type: 'audio',
    opts: { mode: 'audio', fmt: 'm4a', ac: 'aac', ab: '256k' },
  },
  {
    id: 'voice-opus',
    label: 'Voice (Opus)',
    group: 'primary',
    type: 'audio',
    opts: { mode: 'audio', fmt: 'ogg', ac: 'libopus', ab: '64k' },
  },
  {
    id: 'lossless-wav',
    label: 'Lossless WAV',
    group: 'secondary',
    type: 'audio',
    opts: { mode: 'audio', fmt: 'wav', ac: 'pcm_s16le', ab: '' },
  },
  {
    id: 'lossless-flac',
    label: 'Lossless FLAC',
    group: 'secondary',
    type: 'audio',
    opts: { mode: 'audio', fmt: 'flac', ac: 'flac', ab: '' },
  },
];

export const VIDEO_PRESETS: PresetDef[] = [
  {
    id: 'tiktok-ig',
    label: 'TikTok / IG',
    group: 'primary',
    type: 'video',
    opts: { mode: 'convert', fmt: 'mp4', vc: 'libx264', ac: 'aac', crf: '23', webOpt: true },
  },
  {
    id: 'youtube',
    label: 'YouTube',
    group: 'primary',
    type: 'video',
    opts: { mode: 'convert', fmt: 'mp4', vc: 'libx264', ac: 'aac', crf: '18', webOpt: true },
  },
  {
    id: 'discord-8mb',
    label: 'Discord < 8 MB',
    group: 'primary',
    type: 'video',
    opts: { mode: 'convert', fmt: 'mp4', vc: 'libx264', ac: 'aac', crf: '30', webOpt: true },
  },
  {
    id: 'archival-mkv',
    label: 'Archival MKV',
    group: 'secondary',
    type: 'video',
    opts: { mode: 'convert', fmt: 'mkv', vc: 'libx265', ac: 'aac', crf: '22' },
  },
];

export function isPresetSupported(preset: PresetDef, platform: RuntimePlatform): boolean {
  const caps = getPlatformCapabilities(platform);
  if (preset.opts.mode && !caps.modes.includes(preset.opts.mode)) return false;
  if (preset.opts.vc && !caps.videoCodecs.includes(preset.opts.vc as VideoCodec)) return false;
  if (preset.opts.ac && !caps.audioCodecs.includes(preset.opts.ac as AudioCodec)) return false;
  if (preset.type === 'video' && preset.opts.fmt && !caps.videoContainers.includes(preset.opts.fmt)) {
    return false;
  }
  if (preset.type === 'audio' && preset.opts.fmt && !caps.audioContainers.includes(preset.opts.fmt)) {
    return false;
  }
  return true;
}

export function getVideoSegmentFormats(platform: RuntimePlatform): VideoFormatMeta[] {
  if (platform === 'wasm') {
    return [
      { fmt: 'mp4', label: 'MP4' },
      { fmt: 'mkv', label: 'MKV' },
      { fmt: 'mov', label: 'MOV' },
      { fmt: 'gif', label: 'GIF' },
    ];
  }
  return [
    { fmt: 'mp4', label: 'MP4' },
    { fmt: 'mkv', label: 'MKV' },
    { fmt: 'webm', label: 'WebM' },
    { fmt: 'mov', label: 'MOV' },
    { fmt: 'gif', label: 'GIF' },
  ];
}

export function getDefaultItemOptions(
  item: Pick<MediaItem, 'name' | 'probe'>,
  baseOptions: CommandOptions,
  platform: RuntimePlatform,
): CommandOptions {
  const type = detectMediaType(item);
  if (type === 'audio') {
    return reconcileOptionsForFormat(
      {
        ...baseOptions,
        mode: 'audio',
        fmt: 'mp3',
        vc: '',
        ac: 'libmp3lame',
        ab: '256k',
        speed: 1,
        vol: 1,
        ts_start: '',
        ts_end: '',
        norm: false,
        noMeta: false,
        noAudio: false,
        custom: '',
      },
      'mp3',
      platform,
    );
  }
  const initialFmt =
    baseOptions.fmt && ['mp4', 'mkv', 'webm', 'mov', 'avi', 'gif'].includes(baseOptions.fmt)
      ? baseOptions.fmt
      : 'mp4';
  const caps = getPlatformCapabilities(platform);
  const safeFmt = caps.videoContainers.includes(initialFmt) ? initialFmt : 'mp4';
  return reconcileOptionsForFormat(
    {
      ...baseOptions,
      mode: safeFmt === 'gif' ? 'gif' : 'convert',
      fmt: safeFmt,
      vc: baseOptions.vc || 'libx264',
      ac: baseOptions.ac || 'aac',
      crf: baseOptions.crf || '23',
      speed: 1,
      vol: 1,
      ts_start: '',
      ts_end: '',
      norm: false,
      noMeta: false,
      noAudio: false,
      custom: '',
    },
    safeFmt,
    platform,
  );
}

const VIDEO_CODEC_SHORT: Record<string, string> = {
  libx264: 'H.264',
  libx265: 'H.265',
  'libvpx-vp9': 'VP9',
  prores_ks: 'ProRes',
  copy: 'Copy',
};

export function formatOutputSummaryLabel(opts: CommandOptions): string {
  if (opts.mode === 'thumbnail') {
    const ext = (opts.thFmt || 'jpg').toUpperCase();
    return `Thumbnail \u00B7 ${ext}`;
  }
  if (opts.mode === 'gif' || opts.fmt === 'gif') {
    const fps = opts.gifFps || opts.gFps || '15';
    return `GIF \u00B7 ${fps} fps`;
  }
  if (opts.mode === 'merge') {
    return `Merge \u00B7 ${(opts.fmt || 'mp4').toUpperCase()}`;
  }
  if (opts.mode === 'remux') {
    return `${(opts.fmt || 'mp4').toUpperCase()} \u00B7 Remux`;
  }
  if (opts.mode === 'audio') {
    const fmt = (opts.fmt || 'mp3').toLowerCase();
    const meta = AUDIO_FORMAT_BY_FMT[fmt];
    const label = meta?.label ?? fmt.toUpperCase();
    const ac = normalizeAudioCodec(opts.ac);
    if (ac === 'copy') return `${label} \u00B7 Copy`;
    if (meta && !meta.lossy) return `${label} \u00B7 lossless`;
    const kbps = parseInt(opts.ab || String(meta?.defaultBitrate ?? 256), 10);
    return `${label} \u00B7 ${Number.isFinite(kbps) ? kbps : 256} kbps`;
  }

  const fmtLabel = (opts.fmt || 'mp4').toUpperCase();
  const vc = (opts.vc || 'libx264').toLowerCase();
  const codecLabel = VIDEO_CODEC_SHORT[vc] ?? vc.toUpperCase();
  if (vc === 'prores_ks' || vc === 'copy') {
    return `${fmtLabel} \u00B7 ${codecLabel}`;
  }
  const tier = inferVideoQualityTier(opts.crf);
  return `${fmtLabel} \u00B7 ${codecLabel} \u00B7 ${tier}`;
}

export function estimateOutputBytes(
  item: Pick<MediaItem, 'name' | 'sizeBytes' | 'file' | 'probe'>,
  opts: CommandOptions,
  mediaInfo?: MediaInfo | null,
): number | null {
  if (opts.mode === 'thumbnail') {
    return (opts.thFmt || 'jpg') === 'png' ? 650_000 : 180_000;
  }

  const rawDuration = getItemDurationSec(item, mediaInfo);
  const srcBytes = getItemSizeBytes(item);
  if (rawDuration === null) {
    return srcBytes;
  }

  const startSec = opts.ts_start ? (parseTimestamp(opts.ts_start) ?? 0) : 0;
  const endSec = opts.ts_end ? (parseTimestamp(opts.ts_end) ?? rawDuration) : rawDuration;
  const span = Math.max(1, endSec > startSec ? endSec - startSec : rawDuration);
  const speed = opts.speed && opts.speed > 0 ? opts.speed : 1;
  const effDur = Math.max(1, span / speed);

  if (opts.mode === 'remux' || (opts.mode === 'convert' && opts.vc === 'copy')) {
    if (srcBytes !== null && rawDuration > 0) {
      return Math.max(10_000, srcBytes * (span / rawDuration));
    }
    return srcBytes;
  }

  if (opts.mode === 'audio') {
    const fmt = (opts.fmt || 'mp3').toLowerCase();
    const meta = AUDIO_FORMAT_BY_FMT[fmt];
    const ac = normalizeAudioCodec(opts.ac);
    if (ac === 'copy' && srcBytes !== null && rawDuration > 0) {
      return Math.max(5_000, srcBytes * (span / rawDuration));
    }
    if (meta && !meta.lossy) {
      return 176_400 * (meta.uncompressedRatio ?? 1) * effDur;
    }
    const kbps = parseInt(opts.ab || String(meta?.defaultBitrate ?? 256), 10);
    return (Number.isFinite(kbps) ? kbps : 256) * 125 * effDur;
  }

  if (opts.mode === 'gif' || opts.fmt === 'gif') {
    const fps = Number(opts.gifFps || opts.gFps || '15') || 15;
    const width = Number(opts.gifW || opts.gW || '480') || 480;
    return 800_000 * (fps / 15) * (width / 480) * effDur;
  }

  const vc = (opts.vc || 'libx264').toLowerCase();
  if (vc === 'prores_ks') {
    return 11_000_000 * effDur;
  }

  const crf = Number(opts.crf ?? '23');
  const safeCrf = Number.isFinite(crf) ? crf : 23;
  // Approximate Mbps curve centered at CRF 23 (~5 Mbps for H.264)
  let videoMbps = 5.0 * 2 ** ((23 - safeCrf) / 6);
  if (vc === 'libx265' || vc === 'libvpx-vp9') {
    videoMbps *= 0.68;
  }
  if (opts.res === '4k') videoMbps *= 2.4;
  else if (opts.res === '720p') videoMbps *= 0.55;
  else if (opts.res === '480p') videoMbps *= 0.32;
  else if (opts.res === '360p') videoMbps *= 0.2;

  const audioBytesPerSec = opts.noAudio ? 0 : 16_000;
  return (videoMbps * 125_000 + audioBytesPerSec) * effDur;
}

export function getSmartAdvisory(
  item: Pick<MediaItem, 'name' | 'probe'>,
  opts: CommandOptions,
): string | null {
  const isAudioFile = detectMediaType(item) === 'audio';
  if (opts.mode === 'audio' && isAudioFile) {
    const fmt = (opts.fmt || 'mp3').toLowerCase();
    const meta = AUDIO_FORMAT_BY_FMT[fmt];
    const ac = normalizeAudioCodec(opts.ac);
    if (ac === 'copy') return null;
    const lossySource = isSourceLossyAudio(item);
    if (meta?.lossy && lossySource) {
      return 'Lossy to lossy re-encode: expect a small quality loss. Choose FLAC or WAV to keep every detail.';
    }
    if (meta && !meta.lossy && lossySource) {
      return 'The source is lossy, so this will be larger without sounding better.';
    }
  }
  if (opts.mode === 'convert' && opts.vc === 'prores_ks') {
    return 'ProRes files are very large. Use H.264 MP4 unless you are editing.';
  }
  return null;
}
