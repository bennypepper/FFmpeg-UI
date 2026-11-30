import { useMemo, useRef, useState } from 'react';
import { parseTimestamp } from '@ffmpeg-ui/core';
import { formatMmSs, generateWaveformBars } from '../lib/media-utils';

export interface TrimWaveformProps {
  seedId: string;
  durationSec: number | null;
  tsStart: string;
  tsEnd: string;
  disabled?: boolean;
  onChange: (nextStart: string, nextEnd: string) => void;
}

export function TrimWaveform({
  seedId,
  durationSec,
  tsStart,
  tsEnd,
  disabled = false,
  onChange,
}: TrimWaveformProps) {
  const wfRef = useRef<HTMLDivElement>(null);
  const dragEdgeRef = useRef<'start' | 'end' | null>(null);
  const [startDraft, setStartDraft] = useState<string | null>(null);
  const [endDraft, setEndDraft] = useState<string | null>(null);

  const bars = useMemo(() => generateWaveformBars(seedId, 64), [seedId]);

  const totalDur = durationSec && durationSec > 0 ? durationSec : null;
  const parsedStart = tsStart ? (parseTimestamp(tsStart) ?? 0) : 0;
  const parsedEnd = tsEnd ? (parseTimestamp(tsEnd) ?? (totalDur ?? 0)) : (totalDur ?? 0);

  const clampedStart = totalDur ? Math.max(0, Math.min(totalDur, parsedStart)) : Math.max(0, parsedStart);
  const clampedEnd = totalDur
    ? Math.max(clampedStart, Math.min(totalDur, parsedEnd))
    : Math.max(clampedStart, parsedEnd);

  const leftPct = totalDur ? (clampedStart / totalDur) * 100 : 0;
  const widthPct = totalDur ? Math.max(1, ((clampedEnd - clampedStart) / totalDur) * 100) : 100;

  const commitSeconds = (nextStartSec: number, nextEndSec: number, edge: 'start' | 'end') => {
    if (!totalDur) {
      onChange(
        nextStartSec > 0 ? formatMmSs(nextStartSec) : '',
        nextEndSec > 0 ? formatMmSs(nextEndSec) : '',
      );
      return;
    }
    const minSpan = Math.min(1, totalDur);
    let s = Math.max(0, Math.min(totalDur, nextStartSec));
    let e = Math.max(0, Math.min(totalDur, nextEndSec));
    if (e - s < minSpan) {
      if (edge === 'start') s = Math.max(0, e - minSpan);
      else e = Math.min(totalDur, s + minSpan);
    }
    const isFullStart = s <= 0.05;
    const isFullEnd = e >= totalDur - 0.05;
    onChange(isFullStart ? '' : formatMmSs(s), isFullEnd ? '' : formatMmSs(e));
  };

  const secFromPointer = (clientX: number): number => {
    const el = wfRef.current;
    if (!el || !totalDur) return 0;
    const rect = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(frac * totalDur);
  };

  const startEdgeDrag = (e: React.PointerEvent<HTMLButtonElement>, edge: 'start' | 'end') => {
    if (disabled || !totalDur || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragEdgeRef.current = edge;
  };

  const handleEdgeMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const edge = dragEdgeRef.current;
    if (!edge || !totalDur) return;
    const sec = secFromPointer(e.clientX);
    if (edge === 'start') {
      commitSeconds(sec, clampedEnd, 'start');
    } else {
      commitSeconds(clampedStart, sec, 'end');
    }
  };

  const handleEdgeUp = () => {
    dragEdgeRef.current = null;
  };

  const commitTextInput = (edge: 'start' | 'end', raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (edge === 'start') onChange('', tsEnd);
      else onChange(tsStart, '');
      return;
    }
    const parsed = parseTimestamp(trimmed);
    if (parsed === null) return;
    if (edge === 'start') {
      commitSeconds(parsed, totalDur ? clampedEnd : Math.max(parsed, parsedEnd), 'start');
    } else {
      commitSeconds(clampedStart, parsed, 'end');
    }
  };

  const displayedStart = startDraft !== null ? startDraft : formatMmSs(clampedStart);
  const displayedEnd =
    endDraft !== null
      ? endDraft
      : totalDur !== null
        ? formatMmSs(clampedEnd)
        : tsEnd;

  const lengthLabel =
    totalDur !== null ? `Length ${formatMmSs(Math.max(0, clampedEnd - clampedStart))}` : '';

  return (
    <section>
      <h3 style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span>Trim</span>
        {lengthLabel && <span style={{ fontWeight: 400, color: 'var(--mute)' }}>{lengthLabel}</span>}
      </h3>
      <div className="ctl" style={{ marginTop: 4 }}>
        <div ref={wfRef} className="wf" aria-hidden="true">
          {bars.map((h, i) => (
            <i key={i} style={{ height: `${h}px` }} />
          ))}
          <span
            className="wsel"
            style={{
              left: `${leftPct}%`,
              width: `${widthPct}%`,
            }}
          >
            {totalDur !== null && !disabled && (
              <>
                <button
                  type="button"
                  tabIndex={-1}
                  className="wh wh-start"
                  aria-label="Drag trim start"
                  onPointerDown={e => startEdgeDrag(e, 'start')}
                  onPointerMove={handleEdgeMove}
                  onPointerUp={handleEdgeUp}
                  onPointerCancel={handleEdgeUp}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  className="wh wh-end"
                  aria-label="Drag trim end"
                  onPointerDown={e => startEdgeDrag(e, 'end')}
                  onPointerMove={handleEdgeMove}
                  onPointerUp={handleEdgeUp}
                  onPointerCancel={handleEdgeUp}
                />
              </>
            )}
          </span>
        </div>

        <div className="trim">
          <label>
            Start
            <input
              type="text"
              disabled={disabled}
              value={displayedStart}
              placeholder="0:00"
              aria-label="Trim start, minutes and seconds"
              onChange={e => setStartDraft(e.target.value)}
              onBlur={() => {
                if (startDraft !== null) commitTextInput('start', startDraft);
                setStartDraft(null);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && startDraft !== null) {
                  commitTextInput('start', startDraft);
                  setStartDraft(null);
                  e.currentTarget.blur();
                }
              }}
            />
          </label>
          <label>
            End
            <input
              type="text"
              disabled={disabled}
              value={displayedEnd}
              placeholder={totalDur ? formatMmSs(totalDur) : 'End'}
              aria-label="Trim end, minutes and seconds"
              onChange={e => setEndDraft(e.target.value)}
              onBlur={() => {
                if (endDraft !== null) commitTextInput('end', endDraft);
                setEndDraft(null);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && endDraft !== null) {
                  commitTextInput('end', endDraft);
                  setEndDraft(null);
                  e.currentTarget.blur();
                }
              }}
            />
          </label>
        </div>
      </div>
    </section>
  );
}
