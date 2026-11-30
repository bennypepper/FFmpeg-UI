import { useState } from 'react';
import {
  AlertTriangle,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  Info,
  Music,
} from 'lucide-react';
import {
  AUDIO_CODEC_CONSTRAINTS,
  getCompatibleCodecs,
  getPlatformCapabilities,
  normalizeAudioCodec,
  reconcileOptionsForFormat,
  validateOptions,
} from '@ffmpeg-ui/core';
import type {
  AudioCodec,
  CommandOptions,
  HwAccel,
  ProcessingMode,
  RuntimePlatform,
  VideoCodec,
} from '@ffmpeg-ui/core';
import type { MediaInfo, MediaItem } from '../types';
import {
  AUDIO_FORMAT_BY_FMT,
  AUDIO_FORMAT_LIST,
  AUDIO_PRESETS,
  VIDEO_PRESETS,
  VIDEO_QUALITY_TIERS,
  estimateOutputBytes,
  formatOutputSummaryLabel,
  getSmartAdvisory,
  getVideoSegmentFormats,
  inferVideoQualityTier,
  isPresetSupported,
} from '../lib/format-meta';
import type { PresetDef, VideoQualityTier } from '../lib/format-meta';
import {
  buildSourceSummary,
  dbToLinearVol,
  detectMediaType,
  formatBytes,
  getItemDurationSec,
  getItemSizeBytes,
  linearVolToDb,
  splitMiddleFilename,
} from '../lib/media-utils';
import { LiquidSlider } from './LiquidSlider';
import { LiquidSwitch } from './LiquidSwitch';
import { SegmentedControl } from './SegmentedControl';
import { TrimWaveform } from './TrimWaveform';

export interface InspectorPanelProps {
  item: MediaItem | null;
  mediaInfo: MediaInfo | null;
  options: CommandOptions;
  activePresetId: string | null;
  touched: boolean;
  platform: RuntimePlatform;
  reduceTransparency: boolean;
  outputDir?: string | null;
  onPickOutputDir?: () => void;
  onChangeOptions: (next: CommandOptions, meta?: { presetId?: string | null; touched?: boolean }) => void;
  onResetAll: () => void;
}

const VIDEO_CODEC_LABELS: Record<VideoCodec, string> = {
  libx264: 'H.264 (libx264)',
  libx265: 'H.265 (libx265)',
  'libvpx-vp9': 'VP9 (libvpx-vp9)',
  prores_ks: 'Apple ProRes',
  copy: 'Copy (no re-encode)',
};

const AUDIO_CODEC_LABELS: Record<AudioCodec, string> = {
  aac: 'AAC',
  libmp3lame: 'MP3 (libmp3lame)',
  libopus: 'Opus (libopus)',
  flac: 'FLAC (lossless)',
  pcm_s16le: 'WAV (PCM 16-bit)',
  copy: 'Copy (no re-encode)',
};

const HWACCEL_LABELS: Record<HwAccel, string> = {
  none: 'None (CPU)',
  cuda: 'NVIDIA CUDA',
  qsv: 'Intel QSV',
};

const STANDARD_SAMPLE_RATES = [8000, 12000, 16000, 24000, 44100, 48000, 96000];
const CHANNEL_OPTIONS = [
  { value: '1', label: 'Mono (1ch)', count: 1 },
  { value: '2', label: 'Stereo (2ch)', count: 2 },
  { value: '6', label: '5.1 Surround', count: 6 },
];

const THUMB_FMT_OPTIONS: Array<{ value: 'jpg' | 'png' | 'webp'; label: string }> = [
  { value: 'jpg', label: 'JPG' },
  { value: 'png', label: 'PNG' },
  { value: 'webp', label: 'WebP' },
];

export function InspectorPanel({
  item,
  mediaInfo,
  options,
  activePresetId,
  touched,
  platform,
  reduceTransparency,
  outputDir,
  onPickOutputDir,
  onChangeOptions,
  onResetAll,
}: InspectorPanelProps) {
  const [showPreview, setShowPreview] = useState(false);

  if (!item) {
    return (
      <aside id="insp" className="glass strong" aria-label="Settings for the selected file">
        <p className="mute" style={{ margin: '6px 0' }}>
          Select a file to adjust its settings.
        </p>
      </aside>
    );
  }

  const caps = getPlatformCapabilities(platform);
  const mediaType = detectMediaType(item);
  const isAudioFile = mediaType === 'audio';
  const isWorking = item.status === 'working';

  const mode = options.mode;
  const isAudioMode = mode === 'audio';
  const isConvert = mode === 'convert';
  const isRemux = mode === 'remux';
  const isGif = mode === 'gif' || (isConvert && options.fmt === 'gif');
  const isThumbnail = mode === 'thumbnail';
  const isMerge = mode === 'merge';

  const compat = getCompatibleCodecs(options.fmt || (isAudioMode ? 'mp3' : 'mp4'), platform);
  const normalizedAc = normalizeAudioCodec(options.ac) as AudioCodec;
  const acConstraints = AUDIO_CODEC_CONSTRAINTS[normalizedAc] ?? AUDIO_CODEC_CONSTRAINTS.aac;
  const isVideoCopy = isConvert && options.vc === 'copy';
  const isAudioCopy = normalizedAc === 'copy';

  const durationSec = getItemDurationSec(item, mediaInfo);
  const validation = validateOptions(
    { ...options, durationSec: durationSec ?? options.durationSec },
    platform,
  );
  const advisory = getSmartAdvisory(item, options);

  const patch = (partial: Partial<CommandOptions>) => {
    onChangeOptions({ ...options, ...partial }, { presetId: null, touched: true });
  };

  const handleFormatSelect = (newFmt: string) => {
    const next = reconcileOptionsForFormat(options, newFmt, platform);
    // Keep sensible default audio bitrate for lossy audio formats
    if (next.mode === 'audio') {
      const meta = AUDIO_FORMAT_BY_FMT[next.fmt];
      if (meta?.lossy) {
        const curBr = parseInt(next.ab || '', 10);
        if (!meta.bitrates?.includes(curBr)) {
          next.ab = `${meta.defaultBitrate ?? 256}k`;
        }
      }
    }
    onChangeOptions(next, { presetId: null, touched: true });
  };

  const handleTaskChange = (nextMode: ProcessingMode) => {
    if (!caps.modes.includes(nextMode)) return;
    if (nextMode === 'audio') {
      const next = reconcileOptionsForFormat(
        { ...options, mode: 'audio', fmt: 'mp3', ac: 'libmp3lame', ab: '256k' },
        'mp3',
        platform,
      );
      onChangeOptions(next, { presetId: null, touched: true });
      return;
    }
    if (nextMode === 'gif') {
      onChangeOptions(reconcileOptionsForFormat(options, 'gif', platform), { presetId: null, touched: true });
      return;
    }
    if (nextMode === 'thumbnail') {
      onChangeOptions(
        {
          ...options,
          mode: 'thumbnail',
          thFmt: options.thFmt || 'jpg',
          thTime: options.thTime || '00:00:01',
          thQ: options.thQ || '2',
        },
        { presetId: null, touched: true },
      );
      return;
    }
    const targetFmt =
      options.fmt && caps.videoContainers.includes(options.fmt) && options.fmt !== 'gif'
        ? options.fmt
        : 'mp4';
    const next = reconcileOptionsForFormat({ ...options, mode: nextMode }, targetFmt, platform);
    onChangeOptions(next, { presetId: null, touched: true });
  };

  const handleApplyPreset = (preset: PresetDef) => {
    const merged: CommandOptions = { ...options, ...preset.opts };
    const reconciled = reconcileOptionsForFormat(merged, merged.fmt, platform);
    onChangeOptions(reconciled, { presetId: preset.id, touched: false });
  };

  // Presets filtered for current file type & platform
  const presetPool = (isAudioFile ? AUDIO_PRESETS : VIDEO_PRESETS).filter(p =>
    isPresetSupported(p, platform),
  );
  const primaryPresets = presetPool.filter(p => p.group === 'primary');
  const secondaryPresets = presetPool.filter(p => p.group === 'secondary');

  // Output format segments
  const audioSegments = AUDIO_FORMAT_LIST.map(f => ({ value: f.fmt, label: f.label }));
  const videoSegments = getVideoSegmentFormats(platform).map(f => ({ value: f.fmt, label: f.label }));
  const remuxSegments = getVideoSegmentFormats(platform)
    .filter(f => f.fmt !== 'gif')
    .map(f => ({ value: f.fmt, label: f.label }));

  const currentAudioMeta = AUDIO_FORMAT_BY_FMT[(options.fmt || 'mp3').toLowerCase()];
  const currentAudioBr = parseInt(options.ab || String(currentAudioMeta?.defaultBitrate ?? 256), 10);
  const currentQualityTier = inferVideoQualityTier(options.crf);

  const showTrim = isConvert || isAudioMode || isRemux || isGif;
  const showAdjust = (isConvert && !isVideoCopy) || (isAudioMode && !isAudioCopy) || isGif;
  const showVolume =
    !isGif &&
    !isThumbnail &&
    !isRemux &&
    !isMerge &&
    !options.noAudio &&
    !isAudioCopy;

  const speedVal = options.speed ?? 1;
  const volDb = linearVolToDb(options.vol);
  const crfVal = Number.isFinite(Number(options.crf)) ? Number(options.crf) : 23;

  const allowedSampleRates = STANDARD_SAMPLE_RATES.filter(sr => {
    if (acConstraints.allowedSampleRates) return acConstraints.allowedSampleRates.includes(sr);
    if (acConstraints.maxSampleRate) return sr <= acConstraints.maxSampleRate;
    return true;
  });
  const allowedChannels = CHANNEL_OPTIONS.filter(
    ch => !acConstraints.maxChannels || ch.count <= acConstraints.maxChannels,
  );

  const { head, tail } = splitMiddleFilename(item.name, 6);
  const sourceSummary = buildSourceSummary(item, mediaInfo);
  const srcBytes = getItemSizeBytes(item);
  const estBytes = estimateOutputBytes(item, options, mediaInfo);

  return (
    <aside id="insp" className="glass strong" aria-label="Settings for the selected file">
      {/* Header */}
      <div className="ih">
        <span className="tile" aria-hidden="true">
          {isAudioFile ? <Music size={18} /> : <Film size={18} />}
        </span>
        <div className="fn" title={item.name}>
          <span className="nh">{head}</span>
          <span className="nt">{tail}</span>
        </div>
        {item.previewUrl && (
          <button
            type="button"
            className="btn icon sm"
            aria-pressed={showPreview}
            aria-label={showPreview ? 'Hide media preview' : 'Preview media'}
            title={showPreview ? 'Hide preview' : 'Preview'}
            onClick={() => setShowPreview(v => !v)}
          >
            {showPreview ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
          </button>
        )}
      </div>

      <div className="srcl" title={sourceSummary}>
        {sourceSummary}
      </div>

      {/* Collapsible inline media preview */}
      {showPreview && item.previewUrl && (
        <div className="preview-box">
          {isAudioFile ? (
            <audio key={item.id} controls src={item.previewUrl} />
          ) : (
            <video key={item.id} controls src={item.previewUrl} />
          )}
        </div>
      )}

      {/* Scrollable Inspector Body */}
      <div className="ibody">
        <fieldset disabled={isWorking}>
          {/* Presets */}
          <div className="ph">
            <h3>Presets</h3>
            {touched && !activePresetId && (
              <span className="tag">
                Custom
                <button type="button" className="lnk" onClick={onResetAll}>
                  Reset
                </button>
              </span>
            )}
          </div>
          <div className="chips">
            {primaryPresets.map(p => (
              <button
                key={p.id}
                type="button"
                className="btn sm chip"
                aria-pressed={activePresetId === p.id}
                onClick={() => handleApplyPreset(p)}
              >
                {p.label}
              </button>
            ))}
            {secondaryPresets.length > 0 && <span className="sep" aria-hidden="true" />}
            {secondaryPresets.map(p => (
              <button
                key={p.id}
                type="button"
                className="btn sm chip"
                aria-pressed={activePresetId === p.id}
                onClick={() => handleApplyPreset(p)}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* 2-col Output + Trim */}
          <div className="cols">
            <section>
              <div className="hrow">
                <h3>Output</h3>
                {!isAudioFile && (
                  <select
                    className="sm"
                    aria-label="Processing task"
                    value={isGif ? 'gif' : mode}
                    onChange={e => handleTaskChange(e.target.value as ProcessingMode)}
                  >
                    <option value="convert">Convert</option>
                    <option value="audio">Extract audio</option>
                    <option value="remux">Remux (copy)</option>
                    <option value="thumbnail">Thumbnail</option>
                    <option value="gif">GIF</option>
                    {caps.modes.includes('merge') && <option value="merge">Merge queue</option>}
                  </select>
                )}
              </div>

              {/* Audio output format */}
              {isAudioMode && (
                <>
                  <SegmentedControl
                    ariaLabel="Output format"
                    options={audioSegments}
                    value={(options.fmt || 'mp3').toLowerCase()}
                    resetKey={`${item.id}:audio`}
                    disabled={isWorking}
                    onChange={handleFormatSelect}
                  />
                  {currentAudioMeta?.lossy && !isAudioCopy && (
                    <div className="ctl">
                      <div className="cl">
                        <label htmlFor="s-br">Bitrate</label>
                        <select
                          id="s-br"
                          value={
                            currentAudioMeta.bitrates?.includes(currentAudioBr)
                              ? currentAudioBr
                              : (currentAudioMeta.defaultBitrate ?? 256)
                          }
                          onChange={e => patch({ ab: `${e.target.value}k` })}
                        >
                          {(currentAudioMeta.bitrates ?? [128, 192, 256, 320]).map(b => (
                            <option key={b} value={b}>
                              {b} kbps
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="hint mute">
                        Higher sounds closer to the original, in a bigger file.
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Video Convert or GIF format */}
              {(isConvert || isGif) && (
                <>
                  <SegmentedControl
                    ariaLabel="Output format"
                    options={videoSegments}
                    value={
                      videoSegments.some(s => s.value === options.fmt)
                        ? options.fmt
                        : (videoSegments[0]?.value ?? 'mp4')
                    }
                    resetKey={`${item.id}:video`}
                    disabled={isWorking}
                    onChange={handleFormatSelect}
                  />
                  {platform === 'wasm' && (
                    <div className="hint mute">H.265 and VP9 are available in the desktop app.</div>
                  )}

                  {isConvert && !isVideoCopy && options.vc !== 'prores_ks' && (
                    <div className="ctl">
                      <div className="cl">
                        <label htmlFor="s-q">Quality</label>
                        <select
                          id="s-q"
                          value={currentQualityTier}
                          onChange={e => {
                            const tier = e.target.value as VideoQualityTier;
                            patch({ crf: VIDEO_QUALITY_TIERS[tier].crf });
                          }}
                        >
                          {(['Small', 'Balanced', 'High'] as const).map(tier => (
                            <option key={tier} value={tier}>
                              {tier}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  {isConvert && platform !== 'wasm' && compat.video.length > 1 && (
                    <div className="ctl">
                      <div className="cl">
                        <label htmlFor="s-vc">Video codec</label>
                        <select
                          id="s-vc"
                          value={options.vc || compat.defaultVideo || 'libx264'}
                          onChange={e => patch({ vc: e.target.value })}
                        >
                          {compat.video.map(vc => (
                            <option key={vc} value={vc}>
                              {VIDEO_CODEC_LABELS[vc]}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  {isGif && (
                    <div className="adv-grid" style={{ marginTop: 10 }}>
                      <div className="adv-field">
                        <label htmlFor="s-gfps">Frame rate</label>
                        <select
                          id="s-gfps"
                          value={options.gifFps || options.gFps || '15'}
                          onChange={e => patch({ gifFps: e.target.value, gFps: e.target.value })}
                        >
                          {['8', '10', '12', '15', '20', '24', '30'].map(v => (
                            <option key={v} value={v}>
                              {v} fps
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="adv-field">
                        <label htmlFor="s-gw">Width</label>
                        <select
                          id="s-gw"
                          value={options.gifW || options.gW || '480'}
                          onChange={e => patch({ gifW: e.target.value, gW: e.target.value })}
                        >
                          {['240', '320', '480', '640', '720'].map(v => (
                            <option key={v} value={v}>
                              {v} px
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="adv-field">
                        <label htmlFor="s-gloop">Looping</label>
                        <select
                          id="s-gloop"
                          value={options.gLoop ?? '0'}
                          onChange={e => patch({ gLoop: e.target.value })}
                        >
                          <option value="0">Loop forever</option>
                          <option value="1">Play once</option>
                        </select>
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Remux format */}
              {isRemux && (
                <>
                  <SegmentedControl
                    ariaLabel="Remux container"
                    options={remuxSegments}
                    value={
                      remuxSegments.some(s => s.value === options.fmt)
                        ? options.fmt
                        : (remuxSegments[0]?.value ?? 'mp4')
                    }
                    resetKey={`${item.id}:remux`}
                    disabled={isWorking}
                    onChange={fmt => patch({ fmt })}
                  />
                  <div className="hint mute">Lossless container repack with no re-encoding.</div>
                </>
              )}

              {/* Thumbnail config */}
              {isThumbnail && (
                <>
                  <SegmentedControl
                    ariaLabel="Thumbnail image format"
                    options={THUMB_FMT_OPTIONS}
                    value={((options.thFmt || 'jpg').toLowerCase() as 'jpg' | 'png' | 'webp')}
                    resetKey={`${item.id}:thumb`}
                    disabled={isWorking}
                    onChange={thFmt => patch({ thFmt })}
                  />
                  <div className="adv-grid" style={{ marginTop: 10 }}>
                    <div className="adv-field">
                      <label htmlFor="s-thtime">Timestamp</label>
                      <input
                        id="s-thtime"
                        className="txt"
                        type="text"
                        value={options.thTime ?? '00:00:01'}
                        placeholder="00:00:01"
                        onChange={e => patch({ thTime: e.target.value })}
                      />
                    </div>
                    {(options.thFmt || 'jpg') !== 'png' && (
                      <div className="adv-field">
                        <label htmlFor="s-thq">Quality (1-31)</label>
                        <input
                          id="s-thq"
                          className="txt"
                          type="number"
                          min={1}
                          max={31}
                          value={options.thQ ?? '2'}
                          onChange={e => patch({ thQ: e.target.value })}
                        />
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Merge mode (local-server only) */}
              {isMerge && (
                <>
                  <SegmentedControl
                    ariaLabel="Merge output format"
                    options={remuxSegments}
                    value={
                      remuxSegments.some(s => s.value === options.fmt)
                        ? options.fmt
                        : (remuxSegments[0]?.value ?? 'mp4')
                    }
                    resetKey={`${item.id}:merge`}
                    disabled={isWorking}
                    onChange={fmt => patch({ fmt })}
                  />
                  <div className="hint mute">Concatenates all queued files in order on the local server.</div>
                </>
              )}
            </section>

            {/* Trim column */}
            {showTrim && (
              <TrimWaveform
                seedId={item.id}
                durationSec={durationSec}
                tsStart={options.ts_start || ''}
                tsEnd={options.ts_end || ''}
                disabled={isWorking}
                onChange={(ts_start, ts_end) => patch({ ts_start, ts_end })}
              />
            )}
          </div>

          {/* Adjust sliders */}
          {showAdjust && (
            <>
              <h3>Adjust</h3>
              <div className="cols">
                <div>
                  <LiquidSlider
                    label="Speed"
                    min={0.25}
                    max={4}
                    step={0.05}
                    defaultValue={1}
                    value={speedVal}
                    unit={'\u00D7'}
                    hint="1x keeps the original speed."
                    disabled={isWorking}
                    reduceTransparency={reduceTransparency}
                    onChange={speed => patch({ speed })}
                  />
                </div>
                {showVolume && (
                  <div>
                    <LiquidSlider
                      label="Volume"
                      min={-20}
                      max={20}
                      step={1}
                      defaultValue={0}
                      value={volDb}
                      unit="dB"
                      hint="0 dB keeps the original level."
                      disabled={isWorking}
                      reduceTransparency={reduceTransparency}
                      onChange={db => patch({ vol: dbToLinearVol(db) })}
                    />
                  </div>
                )}
              </div>
            </>
          )}

          {/* Collapsible Advanced */}
          <details className="adv">
            <summary>Advanced</summary>

            {/* Primary switches */}
            <div className="cols">
              {showVolume && (
                <div className="tgl">
                  <span>
                    <b>Even out loudness</b>
                    <small>Keeps quiet and loud parts more consistent (Loudnorm).</small>
                  </span>
                  <LiquidSwitch
                    checked={Boolean(options.norm)}
                    onChange={norm => patch({ norm })}
                    ariaLabel="Even out loudness"
                    disabled={isWorking}
                    reduceTransparency={reduceTransparency}
                  />
                </div>
              )}

              <div className="tgl">
                <span>
                  <b>Remove tags and cover art</b>
                  <small>Strips metadata such as title, artist and artwork.</small>
                </span>
                <LiquidSwitch
                  checked={Boolean(options.noMeta)}
                  onChange={noMeta => patch({ noMeta })}
                  ariaLabel="Remove tags and cover art"
                  disabled={isWorking}
                  reduceTransparency={reduceTransparency}
                />
              </div>

              {(isConvert || isRemux) && (
                <div className="tgl">
                  <span>
                    <b>Remove audio track</b>
                    <small>Exports video silently without an audio stream.</small>
                  </span>
                  <LiquidSwitch
                    checked={Boolean(options.noAudio)}
                    onChange={noAudio => patch({ noAudio })}
                    ariaLabel="Remove audio track"
                    disabled={isWorking}
                    reduceTransparency={reduceTransparency}
                  />
                </div>
              )}

              {(isConvert || isRemux) && options.fmt === 'mp4' && (
                <div className="tgl">
                  <span>
                    <b>Web optimize</b>
                    <small>Moves metadata to start of MP4 for faster streaming.</small>
                  </span>
                  <LiquidSwitch
                    checked={Boolean(options.webOpt)}
                    onChange={webOpt => patch({ webOpt })}
                    ariaLabel="Web optimize"
                    disabled={isWorking}
                    reduceTransparency={reduceTransparency}
                  />
                </div>
              )}
            </div>

            {/* Video tuning */}
            {isConvert && !isVideoCopy && (
              <>
                <div className="adv-grid">
                  <div className="adv-field">
                    <label htmlFor="adv-res">Resolution</label>
                    <select
                      id="adv-res"
                      value={options.res || 'original'}
                      onChange={e => patch({ res: e.target.value })}
                    >
                      <option value="original">Original</option>
                      <option value="4k">4K (2160p)</option>
                      <option value="1080p">1080p</option>
                      <option value="720p">720p</option>
                      <option value="480p">480p</option>
                      <option value="360p">360p</option>
                    </select>
                  </div>

                  <div className="adv-field">
                    <label htmlFor="adv-fps">Frame rate</label>
                    <select
                      id="adv-fps"
                      value={options.fps || 'original'}
                      onChange={e => patch({ fps: e.target.value })}
                    >
                      <option value="original">Original</option>
                      <option value="24">24 fps</option>
                      <option value="25">25 fps</option>
                      <option value="30">30 fps</option>
                      <option value="60">60 fps</option>
                    </select>
                  </div>

                  <div className="adv-field">
                    <label htmlFor="adv-rot">Rotate / flip</label>
                    <select
                      id="adv-rot"
                      value={options.rotate || ''}
                      onChange={e => patch({ rotate: e.target.value })}
                    >
                      <option value="">None</option>
                      <option value="cw90">90 deg CW</option>
                      <option value="ccw90">90 deg CCW</option>
                      <option value="180">180 deg</option>
                      <option value="fliph">Flip horizontal</option>
                      <option value="flipv">Flip vertical</option>
                    </select>
                  </div>

                  {['libx264', 'libx265'].includes(options.vc || 'libx264') &&
                    (options.hwaccel || 'none') === 'none' && (
                      <div className="adv-field">
                        <label htmlFor="adv-preset">Encode preset</label>
                        <select
                          id="adv-preset"
                          value={options.preset || ''}
                          onChange={e => patch({ preset: e.target.value })}
                        >
                          <option value="">Medium</option>
                          <option value="ultrafast">Ultrafast</option>
                          <option value="veryfast">Veryfast</option>
                          <option value="fast">Fast</option>
                          <option value="slow">Slow</option>
                          <option value="veryslow">Veryslow</option>
                        </select>
                      </div>
                    )}

                  {platform === 'wasm' && (
                    <div className="adv-field">
                      <label htmlFor="adv-vc-wasm">Video codec</label>
                      <select
                        id="adv-vc-wasm"
                        value={options.vc || compat.defaultVideo || 'libx264'}
                        onChange={e => patch({ vc: e.target.value })}
                      >
                        {compat.video.map(vc => (
                          <option key={vc} value={vc}>
                            {VIDEO_CODEC_LABELS[vc]}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {caps.videoContainers.includes('avi') && (
                    <div className="adv-field">
                      <label htmlFor="adv-fmt-all">Container</label>
                      <select
                        id="adv-fmt-all"
                        value={options.fmt || 'mp4'}
                        onChange={e => handleFormatSelect(e.target.value)}
                      >
                        {caps.videoContainers
                          .filter(c => c !== 'gif')
                          .map(c => (
                            <option key={c} value={c}>
                              {c.toUpperCase()}
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                </div>

                {options.vc !== 'prores_ks' && (
                  <LiquidSlider
                    label="CRF quality"
                    min={0}
                    max={51}
                    step={1}
                    defaultValue={23}
                    value={crfVal}
                    hint="Lower CRF means sharper quality and a larger file."
                    disabled={isWorking}
                    reduceTransparency={reduceTransparency}
                    onChange={val => patch({ crf: String(val) })}
                  />
                )}

                <div className="chips" style={{ marginTop: 8 }}>
                  {(
                    [
                      { key: 'deint', label: 'Deinterlace' },
                      { key: 'gray', label: 'Grayscale' },
                      { key: 'den', label: 'Denoise' },
                      { key: 'sharp', label: 'Sharpen' },
                    ] as const
                  ).map(flt => (
                    <button
                      key={flt.key}
                      type="button"
                      className="btn sm chip"
                      aria-pressed={Boolean(options[flt.key])}
                      onClick={() => patch({ [flt.key]: !options[flt.key] })}
                    >
                      {flt.label}
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* Audio tuning */}
            {(isAudioMode || (isConvert && !options.noAudio)) && (
              <div className="adv-grid">
                <div className="adv-field">
                  <label htmlFor="adv-ac">Audio codec</label>
                  <select
                    id="adv-ac"
                    value={normalizedAc}
                    onChange={e => {
                      const nextAc = normalizeAudioCodec(e.target.value) as AudioCodec;
                      const nextC = AUDIO_CODEC_CONSTRAINTS[nextAc];
                      const nextPatch: Partial<CommandOptions> = { ac: nextAc };
                      if (nextAc === 'copy') {
                        nextPatch.ab = '';
                        nextPatch.sr = '';
                        nextPatch.ch = '';
                      } else if (nextC && !nextC.supportsBitrate) {
                        nextPatch.ab = '';
                      }
                      patch(nextPatch);
                    }}
                  >
                    {compat.audio.map(ac => (
                      <option key={ac} value={ac}>
                        {AUDIO_CODEC_LABELS[ac]}
                      </option>
                    ))}
                  </select>
                </div>

                {!isAudioCopy && (
                  <>
                    <div className="adv-field">
                      <label htmlFor="adv-sr">Sample rate</label>
                      <select
                        id="adv-sr"
                        value={options.sr || ''}
                        onChange={e => patch({ sr: e.target.value })}
                      >
                        <option value="">Auto</option>
                        {allowedSampleRates.map(sr => (
                          <option key={sr} value={String(sr)}>
                            {sr} Hz
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="adv-field">
                      <label htmlFor="adv-ch">Channels</label>
                      <select
                        id="adv-ch"
                        value={options.ch || ''}
                        onChange={e => patch({ ch: e.target.value })}
                      >
                        <option value="">Auto</option>
                        {allowedChannels.map(ch => (
                          <option key={ch.value} value={ch.value}>
                            {ch.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Hardware Acceleration, Threads & Output Folder (Desktop / Local Server) */}
            {platform !== 'wasm' ? (
              <>
                <div className="adv-grid">
                  {isConvert && !isVideoCopy && (
                    <div className="adv-field">
                      <label htmlFor="adv-hw">Hardware acceleration</label>
                      <select
                        id="adv-hw"
                        value={options.hwaccel || 'none'}
                        onChange={e => patch({ hwaccel: e.target.value as HwAccel })}
                      >
                        {caps.hwaccels.map(hw => (
                          <option key={hw} value={hw}>
                            {HWACCEL_LABELS[hw]}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="adv-field">
                    <label htmlFor="adv-threads">Threads</label>
                    <select
                      id="adv-threads"
                      value={options.threads || 'auto'}
                      onChange={e => patch({ threads: e.target.value })}
                    >
                      <option value="auto">Auto</option>
                      <option value="1">1</option>
                      <option value="2">2</option>
                      <option value="4">4</option>
                      <option value="8">8</option>
                      <option value="16">16</option>
                    </select>
                  </div>
                </div>

                {onPickOutputDir && (
                  <div className="dir-row">
                    <span className="dir-path" title={outputDir || 'Ask when converting'}>
                      Output: {outputDir || 'Ask when converting'}
                    </span>
                    <button type="button" className="btn sm" onClick={onPickOutputDir}>
                      <FolderOpen size={14} aria-hidden="true" />
                      Folder
                    </button>
                  </div>
                )}

                <p className="mute hint">
                  Custom raw CLI arguments are disabled on desktop and local server for security.
                </p>
              </>
            ) : (
              <>
                <div className="adv-field" style={{ marginTop: 10 }}>
                  <label htmlFor="adv-custom">Custom FFmpeg arguments (sandboxed WASM)</label>
                  <input
                    id="adv-custom"
                    className="txt"
                    type="text"
                    value={options.custom || ''}
                    placeholder="e.g. -bufsize 2M"
                    onChange={e => patch({ custom: e.target.value })}
                  />
                </div>
                <p className="mute hint">
                  The browser version uses a single thread. The desktop app can use hardware acceleration and multiple threads.
                </p>
              </>
            )}
          </details>
        </fieldset>
      </div>

      {/* Pinned Output Summary Card */}
      <div className="ifoot">
        <div className="sum" id="sum">
          <div className="big">{formatOutputSummaryLabel(options)}</div>
          <div className="mute">
            {estBytes !== null
              ? srcBytes !== null
                ? `About ${formatBytes(estBytes)}, from ${formatBytes(srcBytes)}`
                : `About ${formatBytes(estBytes)}`
              : srcBytes !== null
                ? `Source size ${formatBytes(srcBytes)}`
                : 'Output estimate unavailable'}
          </div>

          {validation.errors.map((err, i) => (
            <div key={`err-${i}`} className="note err" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{err}</span>
            </div>
          ))}

          {validation.warnings.map((warn, i) => (
            <div key={`warn-${i}`} className="note warn">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{warn}</span>
            </div>
          ))}

          {validation.errors.length === 0 && advisory && (
            <div className="note">
              <Info size={15} aria-hidden="true" />
              <span>{advisory}</span>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
