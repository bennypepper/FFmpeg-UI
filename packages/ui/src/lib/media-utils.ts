import type { MediaInfo, MediaItem } from '../types';

export const RE_VIDEO = /\.(mp4|mkv|mov|avi|webm|flv|wmv|m4v|ts|3gp|ogv|gif|mpg|mpeg)$/i;
export const RE_AUDIO = /\.(mp3|wav|ogg|oga|flac|m4a|aac|opus|wma|aiff|aif|alac|ape|wv|mka|ac3)$/i;
const RE_LOSSLESS_EXT = /\.(wav|flac|aiff|aif|alac|ape|wv|pcm)$/i;
const RE_LOSSLESS_CODEC = /(pcm|flac|alac)/i;
const RE_COVER_ART_CODEC = /^(mjpeg|png|bmp|webp|gif|jpeg2000|tiff)$/i;

export type DetectedMediaType = 'video' | 'audio';

function isCoverArtVideoStream(probe?: MediaInfo | null): boolean {
  if (!probe?.video_codec || !probe.audio_codec) return false;
  if (!RE_COVER_ART_CODEC.test(probe.video_codec.trim())) return false;
  const fps = probe.fps;
  return fps === undefined || !Number.isFinite(fps) || fps <= 0 || fps >= 1000;
}

export function detectMediaType(item: Pick<MediaItem, 'name' | 'probe'>): DetectedMediaType {
  // Known audio-only containers (e.g. .opus, .mp3, .flac, .m4a) often carry embedded
  // MJPEG/PNG cover art streams; classify them as audio before inspecting video_codec.
  if (RE_AUDIO.test(item.name)) return 'audio';
  if (item.probe?.video_codec && !isCoverArtVideoStream(item.probe)) return 'video';
  if (item.probe?.audio_codec && !RE_VIDEO.test(item.name)) return 'audio';
  return 'video';
}

export function isSourceLossyAudio(item: Pick<MediaItem, 'name' | 'probe'>): boolean {
  if (item.probe?.audio_codec && RE_LOSSLESS_CODEC.test(item.probe.audio_codec)) {
    return false;
  }
  if (RE_LOSSLESS_EXT.test(item.name)) return false;
  return true;
}

export function getItemSizeBytes(item: Pick<MediaItem, 'sizeBytes' | 'file' | 'probe'>): number | null {
  if (typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) && item.sizeBytes > 0) {
    return item.sizeBytes;
  }
  if (item.file && Number.isFinite(item.file.size) && item.file.size > 0) {
    return item.file.size;
  }
  const mb = item.probe?.size_mb !== undefined ? Number(item.probe.size_mb) : NaN;
  if (Number.isFinite(mb) && mb > 0) {
    return mb * 1024 * 1024;
  }
  return null;
}

export function getItemDurationSec(item: Pick<MediaItem, 'probe'>, mediaInfo?: MediaInfo | null): number | null {
  const dur = item.probe?.duration ?? mediaInfo?.duration;
  if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) return dur;
  const parsed = Number(dur);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Formats byte counts with non-breaking space so units never wrap onto a second line.
 */
export function formatBytes(bytes: number): string {
  const safe = Math.max(0, bytes);
  if (safe >= 1e9) return `${(safe / 1e9).toFixed(2)}\u00A0GB`;
  if (safe >= 1e6) return `${(safe / 1e6).toFixed(safe >= 1e8 ? 0 : 1)}\u00A0MB`;
  if (safe >= 1e3) return `${Math.round(safe / 1e3)}\u00A0kB`;
  return `${Math.round(safe)}\u00A0B`;
}

export function formatMmSs(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatTimestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return [hrs, mins, secs].map(n => String(n).padStart(2, '0')).join(':');
}

export function formatChannels(channels: number): string {
  if (channels === 1) return 'mono';
  if (channels === 2) return 'stereo';
  if (channels === 6) return '5.1';
  if (channels === 8) return '7.1';
  return `${channels}ch`;
}

export function formatSpeedBadge(speed: string | number): string {
  if (typeof speed === 'string') return speed.endsWith('x') ? speed : `${speed}x`;
  return `${speed.toFixed(1)}x`;
}

/**
 * Splits filename into head (ellipsis-truncatable) and tail (always visible, including extension).
 */
export function splitMiddleFilename(name: string, tailChars = 6): { head: string; tail: string } {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  const cut = Math.max(0, base.length - tailChars);
  return {
    head: base.slice(0, cut),
    tail: base.slice(cut) + ext,
  };
}

/**
 * Converts UI volume in dB (-20..+20 dB) to linear gain (0.1..10.0) for CommandOptions.vol.
 * 0 dB maps cleanly to 1.0 (unity).
 */
export function dbToLinearVol(db: number): number {
  const clamped = Math.max(-20, Math.min(20, Math.round(db)));
  if (clamped === 0) return 1.0;
  return Math.min(10.0, Math.max(0.01, Number((10 ** (clamped / 20)).toFixed(3))));
}

/**
 * Converts CommandOptions.vol linear gain to integer dB (-20..+20).
 */
export function linearVolToDb(vol?: number): number {
  if (vol === undefined || !Number.isFinite(vol) || Math.abs(vol - 1.0) < 1e-4) return 0;
  if (vol <= 0) return -20;
  return Math.max(-20, Math.min(20, Math.round(20 * Math.log10(vol))));
}

/**
 * Deterministic 64-bar waveform heights derived from an item's stable string ID.
 */
export function generateWaveformBars(seedId: string, count = 64): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seedId.length; i++) {
    hash ^= seedId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let s = Math.abs(hash) % 233280;
  const bars: number[] = [];
  for (let i = 0; i < count; i++) {
    s = (s * 9301 + 49297) % 233280;
    bars.push(14 + Math.round(Math.abs(Math.sin(i / 6)) * 26 + (s / 233280) * 14));
  }
  return bars;
}

export function buildSourceSummary(
  item: Pick<MediaItem, 'name' | 'sizeBytes' | 'file' | 'probe'>,
  mediaInfo?: MediaInfo | null,
): string {
  const probe = item.probe ?? mediaInfo;
  const type = detectMediaType({ name: item.name, probe });
  const parts: string[] = [type === 'audio' ? 'Audio' : 'Video'];

  const dur = getItemDurationSec(item, mediaInfo);
  if (dur !== null) parts.push(formatMmSs(dur));

  const bytes = getItemSizeBytes(item);
  if (bytes !== null) parts.push(formatBytes(bytes));

  if (type === 'video') {
    if (probe?.video_codec && probe.video_codec !== 'html5_video') {
      parts.push(probe.video_codec.toUpperCase());
    }
    if (probe?.width && probe?.height) {
      parts.push(`${probe.width}x${probe.height}`);
    }
    if (probe?.fps && Number.isFinite(probe.fps) && probe.fps > 0) {
      parts.push(`${Math.round(probe.fps)} fps`);
    }
  } else {
    if (probe?.audio_codec && probe.audio_codec !== 'html5_audio') {
      parts.push(probe.audio_codec.toUpperCase());
    }
    if (probe?.bitrate_kbps && Number(probe.bitrate_kbps) > 0) {
      parts.push(`~${Math.round(Number(probe.bitrate_kbps))} kbps`);
    }
    if (probe?.sample_rate && Number(probe.sample_rate) > 0) {
      const khz = Number(probe.sample_rate) / 1000;
      const khzText = Number.isInteger(khz) ? `${khz} kHz` : `${khz.toFixed(1)} kHz`;
      parts.push(probe.channels ? `${khzText}, ${formatChannels(probe.channels)}` : khzText);
    }
  }

  return parts.join(' \u00B7 ');
}
