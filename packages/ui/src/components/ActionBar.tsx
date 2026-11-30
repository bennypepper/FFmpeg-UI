import { Check, Download, Play, Square } from 'lucide-react';
import type { BatchStatus, EngineState, MediaItem, ProgressInfo } from '../types';
import { formatBytes, formatMmSs, formatSpeedBadge } from '../lib/media-utils';

export interface ActionBarProps {
  queue: MediaItem[];
  activeItem: MediaItem | null;
  engineState: EngineState;
  isProcessing: boolean;
  progress: ProgressInfo | null;
  batchStatus: BatchStatus | null;
  totalEstimatedBytes: number | null;
  onConvertAll: () => void;
  onConvertSelected: () => void;
  onCancel: () => void;
  onClearDone?: () => void;
  onSaveAll?: (doneItems: MediaItem[]) => void;
  saveAllLabel?: string;
}

function pluralFiles(n: number): string {
  return `${n} file${n === 1 ? '' : 's'}`;
}

export function ActionBar({
  queue,
  activeItem,
  engineState,
  isProcessing,
  progress,
  batchStatus,
  totalEstimatedBytes,
  onConvertAll,
  onConvertSelected,
  onCancel,
  onClearDone,
  onSaveAll,
  saveAllLabel = 'Save all',
}: ActionBarProps) {
  if (queue.length === 0) return null;

  const doneItems = queue.filter(item => item.status === 'done');
  const pendingItems = queue.filter(item => item.status !== 'done');
  const pendingCount = pendingItems.length;

  // 1. Engine loading state
  if (engineState.status === 'loading') {
    const hasPct = engineState.percent != null && Number.isFinite(engineState.percent);
    const pct = hasPct ? Math.min(100, Math.max(0, Math.round(engineState.percent!))) : null;
    const sub =
      engineState.detail ??
      (pct !== null ? `One-time download, ${pct}%` : 'Preparing FFmpeg engine...');

    return (
      <div id="actionbar" className="glass" role="region" aria-label="Conversion actions">
        <div className="bl">
          <b>Getting the engine ready...</b>
          <div className="mute">{sub}</div>
          <div className={`pbar${pct === null ? ' indet' : ''}`}>
            <i style={{ width: `${pct ?? 40}%` }} />
          </div>
        </div>
        <button type="button" className="btn primary" disabled>
          Convert {pluralFiles(pendingCount || queue.length)}
        </button>
      </div>
    );
  }

  // 2. Actively processing state
  if (isProcessing) {
    const currentIdx = batchStatus ? Math.max(1, batchStatus.current) : 1;
    const totalCount = batchStatus ? Math.max(1, batchStatus.total) : 1;
    const itemPct = Math.min(100, Math.max(0, progress?.percent ?? 0));
    const overallPct = Math.round((((currentIdx - 1) + itemPct / 100) / totalCount) * 100);
    const activeName = batchStatus?.currentName ?? activeItem?.name ?? '';

    const telemetryParts: string[] = [];
    if (progress?.fps && progress.fps > 0) telemetryParts.push(`${Math.round(progress.fps)} fps`);
    if (progress?.speed != null && progress.speed !== '') telemetryParts.push(formatSpeedBadge(progress.speed));
    if (progress?.etaSec != null && progress.etaSec > 0) telemetryParts.push(`${formatMmSs(progress.etaSec)} left`);

    const subText = telemetryParts.length > 0
      ? `${activeName ? `${activeName} \u00B7 ` : ''}${telemetryParts.join(' \u00B7 ')}`
      : activeName || 'Processing...';

    return (
      <div id="actionbar" className="glass" role="region" aria-label="Conversion progress">
        <div className="bl">
          <b>
            {totalCount > 1
              ? `Converting ${currentIdx} of ${totalCount}`
              : 'Converting file'}
          </b>
          <span className="mute ell">{subText}</span>
          <div
            className="pbar"
            role="progressbar"
            aria-valuenow={overallPct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <i style={{ width: `${overallPct}%` }} />
          </div>
        </div>
        <b className="pct">{overallPct}%</b>
        <button type="button" className="btn" onClick={onCancel}>
          <Square size={14} fill="currentColor" aria-hidden="true" />
          Stop
        </button>
      </div>
    );
  }

  // 3. All files converted state
  if (pendingCount === 0 && doneItems.length > 0) {
    return (
      <div id="actionbar" className="glass" role="region" aria-label="Completed conversions">
        <div className="bl">
          <b>
            <Check size={16} aria-hidden="true" />
            All {pluralFiles(doneItems.length)} converted
          </b>
          <div className="mute">Ready to save</div>
        </div>
        {onClearDone && (
          <button type="button" className="btn" onClick={onClearDone}>
            Clear
          </button>
        )}
        {onSaveAll && (
          <button type="button" className="btn primary" onClick={() => onSaveAll(doneItems)}>
            <Download size={16} aria-hidden="true" />
            {saveAllLabel}
          </button>
        )}
      </div>
    );
  }

  // 4. Ready to convert state
  const engineBlocked = engineState.status === 'missing' || engineState.status === 'error';
  const showConvertSelected =
    pendingCount > 1 && activeItem !== null && activeItem.status !== 'done';

  return (
    <div id="actionbar" className="glass" role="region" aria-label="Conversion actions">
      <div className="bl">
        <b>{pluralFiles(pendingCount)} ready</b>
        <div className="mute">
          {totalEstimatedBytes !== null && totalEstimatedBytes > 0
            ? `About ${formatBytes(totalEstimatedBytes)} in total`
            : 'Ready to convert'}
        </div>
      </div>

      {doneItems.length > 0 && onClearDone && (
        <button type="button" className="btn sm-cta" onClick={onClearDone}>
          Clear done
        </button>
      )}

      {showConvertSelected && (
        <button
          type="button"
          className="btn sm-cta"
          disabled={engineBlocked}
          onClick={onConvertSelected}
          title={`Convert only ${activeItem.name}`}
        >
          Selected
        </button>
      )}

      <button
        type="button"
        className="btn primary"
        disabled={engineBlocked || pendingCount === 0}
        onClick={onConvertAll}
      >
        <Play size={14} fill="currentColor" aria-hidden="true" />
        Convert {pluralFiles(pendingCount)}
      </button>
    </div>
  );
}
