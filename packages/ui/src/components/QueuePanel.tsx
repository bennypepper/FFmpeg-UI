import { useRef } from 'react';
import { AlertCircle, Check, Film, Music, Upload, X } from 'lucide-react';
import { getPlatformCapabilities } from '@ffmpeg-ui/core';
import type { CommandOptions, RuntimePlatform } from '@ffmpeg-ui/core';
import type { BatchStatus, MediaItem, MediaItemStatus, ProgressInfo } from '../types';
import {
  ALL_VIDEO_FORMAT_LIST,
  AUDIO_FORMAT_LIST,
  estimateOutputBytes,
  formatOutputSummaryLabel,
} from '../lib/format-meta';
import {
  detectMediaType,
  formatBytes,
  formatMmSs,
  getItemDurationSec,
  getItemSizeBytes,
  splitMiddleFilename,
} from '../lib/media-utils';

export interface QueuePanelProps {
  queue: MediaItem[];
  activeFileId: string | null;
  platform: RuntimePlatform;
  isProcessing: boolean;
  progress: ProgressInfo | null;
  batchStatus: BatchStatus | null;
  getItemOpts: (item: MediaItem) => CommandOptions;
  onSelect: (id: string) => void;
  onAddFiles: () => void;
  onRemoveItem: (item: MediaItem, index: number) => void;
  onApplyFormatAll: (fmt: string) => void;
  onSaveItem?: (item: MediaItem) => void;
  saveItemLabel?: string;
}

function resolveRowStatus(
  item: MediaItem,
  isProcessing: boolean,
  batchStatus: BatchStatus | null,
  progress: ProgressInfo | null,
): { status: MediaItemStatus; percent: number } {
  if (item.status) {
    return { status: item.status, percent: item.progress ?? 0 };
  }
  if (
    isProcessing &&
    ((batchStatus?.currentId && batchStatus.currentId === item.id) ||
      (batchStatus?.currentName && batchStatus.currentName === item.name))
  ) {
    return { status: 'working', percent: progress?.percent ?? 0 };
  }
  return { status: 'queued', percent: 0 };
}

export function QueuePanel({
  queue,
  activeFileId,
  platform,
  isProcessing,
  progress,
  batchStatus,
  getItemOpts,
  onSelect,
  onAddFiles,
  onRemoveItem,
  onApplyFormatAll,
  onSaveItem,
  saveItemLabel = 'Save',
}: QueuePanelProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const caps = getPlatformCapabilities(platform);

  if (queue.length === 0) {
    const subtitle =
      platform === 'wasm'
        ? 'Video or audio, as many as you like. Everything stays on this device.'
        : 'Video or audio, as many as you like. Drop them here or browse to begin.';

    return (
      <section id="main" aria-label="Files">
        <div className="card drop">
          <div className="dz" aria-hidden="true">
            <Upload size={34} />
          </div>
          <h1>Drop files to convert</h1>
          <p>{subtitle}</p>
          <button type="button" className="btn primary" onClick={onAddFiles}>
            Choose files
          </button>
        </div>
      </section>
    );
  }

  const firstType = detectMediaType(queue[0]);
  const allSameType = queue.every(item => detectMediaType(item) === firstType);
  const firstFmt = getItemOpts(queue[0]).fmt;
  const sharedFmt = queue.every(item => getItemOpts(item).fmt === firstFmt) ? firstFmt : '';

  const supportedVideoFmts = ALL_VIDEO_FORMAT_LIST.filter(f => caps.videoContainers.includes(f.fmt));

  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, idx: number, id: string) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
      e.preventDefault();
      onSelect(id);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const nextIdx = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
      if (nextIdx >= 0 && nextIdx < queue.length) {
        const nextItem = queue[nextIdx];
        onSelect(nextItem.id);
        const rows = listRef.current?.querySelectorAll<HTMLDivElement>('.row');
        rows?.[nextIdx]?.focus();
      }
    }
  };

  return (
    <section id="main" aria-label="Files">
      <div className="card">
        <div className="qh">
          <h2>
            Queue{' '}
            <span className="mute" style={{ fontWeight: 400 }}>
              {'\u00B7'} {queue.length} file{queue.length === 1 ? '' : 's'}
            </span>
          </h2>
          <div className="qa">
            {queue.length > 1 && (
              <>
                <label className="mute" htmlFor="all-fmt" style={{ fontSize: '13px' }}>
                  Set format for all
                </label>
                <select
                  id="all-fmt"
                  value={sharedFmt}
                  disabled={isProcessing}
                  onChange={e => {
                    if (e.target.value) onApplyFormatAll(e.target.value);
                  }}
                >
                  {!sharedFmt && (
                    <option value="" disabled>
                      Mixed
                    </option>
                  )}
                  {allSameType ? (
                    firstType === 'audio' ? (
                      AUDIO_FORMAT_LIST.map(f => (
                        <option key={f.fmt} value={f.fmt}>
                          {f.label}
                        </option>
                      ))
                    ) : (
                      supportedVideoFmts.map(f => (
                        <option key={f.fmt} value={f.fmt}>
                          {f.label}
                        </option>
                      ))
                    )
                  ) : (
                    <>
                      <optgroup label="Video">
                        {supportedVideoFmts.map(f => (
                          <option key={f.fmt} value={f.fmt}>
                            {f.label}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Audio">
                        {AUDIO_FORMAT_LIST.map(f => (
                          <option key={f.fmt} value={f.fmt}>
                            {f.label}
                          </option>
                        ))}
                      </optgroup>
                    </>
                  )}
                </select>
              </>
            )}
            <button type="button" className="btn sm" onClick={onAddFiles}>
              <Upload size={14} aria-hidden="true" />
              Add files
            </button>
          </div>
        </div>

        <div ref={listRef} id="list" role="listbox" aria-label="Queued files">
          {queue.map((item, idx) => {
            const isSelected = item.id === activeFileId;
            const mediaType = detectMediaType(item);
            const itemOpts = getItemOpts(item);
            const { head, tail } = splitMiddleFilename(item.name, 6);
            const dur = getItemDurationSec(item);
            const sizeBytes = getItemSizeBytes(item);
            const estBytes = estimateOutputBytes(item, itemOpts);
            const { status, percent } = resolveRowStatus(item, isProcessing, batchStatus, progress);

            const metaParts: string[] = [mediaType === 'audio' ? 'Audio' : 'Video'];
            if (dur !== null) metaParts.push(formatMmSs(dur));
            if (sizeBytes !== null) metaParts.push(formatBytes(sizeBytes));

            return (
              <div
                key={item.id}
                className={`row${isSelected ? ' sel' : ''}`}
                role="option"
                aria-selected={isSelected}
                tabIndex={0}
                onClick={() => onSelect(item.id)}
                onKeyDown={e => handleRowKeyDown(e, idx, item.id)}
              >
                <span className="tile" aria-hidden="true">
                  {mediaType === 'audio' ? <Music size={18} /> : <Film size={18} />}
                </span>

                <div style={{ minWidth: 0 }}>
                  <div className="fn" title={item.name}>
                    <span className="nh">{head}</span>
                    <span className="nt">{tail}</span>
                  </div>
                  <div className="meta">{metaParts.join(' \u00B7 ')}</div>
                </div>

                <div className="tg">
                  {formatOutputSummaryLabel(itemOpts)}
                  <small>
                    {item.outputSizeBytes
                      ? formatBytes(item.outputSizeBytes)
                      : estBytes !== null
                        ? `about ${formatBytes(estBytes)}`
                        : 'ready'}
                  </small>
                </div>

                <div className="stt" onClick={e => e.stopPropagation()}>
                  {status === 'working' ? (
                    <>
                      <div className="mini" aria-hidden="true">
                        <i style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
                      </div>
                      <b style={{ fontVariantNumeric: 'tabular-nums' }}>{Math.round(percent)}%</b>
                    </>
                  ) : status === 'done' ? (
                    <>
                      <span className="ok">
                        <Check size={14} aria-hidden="true" />
                        Done
                      </span>
                      {onSaveItem && (
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => onSaveItem(item)}
                        >
                          {saveItemLabel}
                        </button>
                      )}
                    </>
                  ) : status === 'error' ? (
                    <span className="fail" title={item.error ?? 'Conversion failed'}>
                      <AlertCircle size={14} aria-hidden="true" />
                      Failed
                    </span>
                  ) : (
                    'Ready'
                  )}
                </div>

                <button
                  type="button"
                  className="btn icon sm"
                  aria-label={`Remove ${item.name}`}
                  title={`Remove ${item.name}`}
                  disabled={status === 'working'}
                  onClick={e => {
                    e.stopPropagation();
                    onRemoveItem(item, idx);
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
