import { useEffect, useId, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  createSpring,
  createSpringRunner,
  detectLensSupport,
  isSolidTransparencyActive,
  mountLensFilter,
  sanitizeFilterId,
} from '../lib/lens';
import type { MountedLensFilter, SpringRunner } from '../lib/lens';

const KW = 41;
const KH = 27;
const RS = 0.6;

export interface LiquidSliderProps {
  id?: string;
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  value: number;
  unit?: string;
  hint?: string;
  disabled?: boolean;
  reduceTransparency?: boolean;
  onChange: (value: number) => void;
}

function getDecimals(step: number): number {
  const parts = String(step).split('.');
  return parts.length > 1 ? parts[1].length : 0;
}

function snapValue(v: number, min: number, max: number, step: number, decimals: number): number {
  const clamped = Math.min(max, Math.max(min, Math.round((v - min) / step) * step + min));
  return Number(clamped.toFixed(decimals));
}

export function LiquidSlider({
  id,
  label,
  min,
  max,
  step,
  defaultValue,
  value,
  unit = '',
  hint,
  disabled = false,
  reduceTransparency = false,
  onChange,
}: LiquidSliderProps) {
  const reactId = useId();
  const railId = id ?? `sl-${reactId}`;
  const filterId = sanitizeFilterId(`sl_${reactId}`);
  const decimals = getDecimals(step);

  const railRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLElement>(null);
  const thumbRef = useRef<HTMLElement>(null);

  const valueRef = useRef(value);
  const minRef = useRef(min);
  const maxRef = useRef(max);
  const stepRef = useRef(step);
  const decimalsRef = useRef(decimals);
  const disabledRef = useRef(disabled);
  const solidRef = useRef(reduceTransparency);
  const onChangeRef = useRef(onChange);

  const dragRef = useRef(false);
  const pressSpringRef = useRef<ReturnType<typeof createSpring> | null>(null);
  const runnerRef = useRef<SpringRunner | null>(null);
  const drawRef = useRef<(() => void) | null>(null);

  const [draftText, setDraftText] = useState<string | null>(null);

  useEffect(() => {
    valueRef.current = value;
    minRef.current = min;
    maxRef.current = max;
    stepRef.current = step;
    decimalsRef.current = decimals;
    disabledRef.current = disabled;
    solidRef.current = reduceTransparency;
    onChangeRef.current = onChange;
  }, [value, min, max, step, decimals, disabled, reduceTransparency, onChange]);

  // Mount SVG lens filter, spring loop, and ResizeObserver
  useEffect(() => {
    const rail = railRef.current;
    const fill = fillRef.current;
    const thumb = thumbRef.current;
    if (!rail || !fill || !thumb) return;

    const pr = createSpring(2000, 80, 0);
    pressSpringRef.current = pr;

    const lensAvailable = detectLensSupport();
    let mountedFilter: MountedLensFilter | null = null;
    if (lensAvailable) {
      mountedFilter = mountLensFilter(filterId, KW, KH, 0.42, 'slider');
    }

    const draw = () => {
      const w = rail.clientWidth;
      const mn = minRef.current;
      const mx = maxRef.current;
      const span = mx - mn || 1;
      const frac = Math.min(1, Math.max(0, (valueRef.current - mn) / span));
      const pd = (KW * RS) / 2;
      const c = w > 2 * pd ? pd + (w - 2 * pd) * frac : pd;
      const p = Math.max(0, Math.min(1, pr.x));

      const solid = solidRef.current || isSolidTransparencyActive();
      const useLens = Boolean(mountedFilter && !solid);

      thumb.style.transform = `translateX(${c - KW / 2}px) scale(${RS + (1 - RS) * pr.x})`;
      fill.style.width = `${c}px`;
      thumb.style.setProperty('--ta', String(useLens ? 0.96 - 0.84 * p : 0.96));
      thumb.style.setProperty('--sa', String(0.18 + 0.12 * p));

      const filterUrl = useLens && mountedFilter ? `url(#${mountedFilter.id})` : 'none';
      thumb.style.backdropFilter = filterUrl;
      (thumb.style as CSSStyleDeclaration & { webkitBackdropFilter: string }).webkitBackdropFilter = filterUrl;

      if (useLens && mountedFilter) {
        mountedFilter.setScale(64 * p);
      }
    };

    drawRef.current = draw;
    const runner = createSpringRunner([pr], draw, () => dragRef.current);
    runnerRef.current = runner;

    const ro = new ResizeObserver(() => draw());
    ro.observe(rail);
    draw();

    return () => {
      ro.disconnect();
      runner.stop();
      runnerRef.current = null;
      drawRef.current = null;
      mountedFilter?.unmount();
      pressSpringRef.current = null;
    };
  }, [filterId]);

  // Redraw when controlled value, range, or solid transparency changes
  useEffect(() => {
    valueRef.current = value;
    solidRef.current = reduceTransparency;
    drawRef.current?.();
  }, [value, min, max, reduceTransparency]);

  const emitValue = (raw: number) => {
    const snapped = snapValue(raw, minRef.current, maxRef.current, stepRef.current, decimalsRef.current);
    if (snapped === valueRef.current) return;
    valueRef.current = snapped;
    drawRef.current?.();
    onChangeRef.current(snapped);
  };

  const updateFromClientX = (clientX: number) => {
    const rail = railRef.current;
    if (!rail) return;
    const rect = rail.getBoundingClientRect();
    const pd = (KW * RS) / 2;
    const usable = Math.max(1, rect.width - 2 * pd);
    const frac = Math.min(1, Math.max(0, (clientX - rect.left - pd) / usable));
    emitValue(minRef.current + (maxRef.current - minRef.current) * frac);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabledRef.current || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = true;
    if (pressSpringRef.current) {
      pressSpringRef.current.t = 1;
      runnerRef.current?.kick();
    }
    // Intentionally do NOT call focus() on mouse pointerdown so :focus-visible outline stays keyboard-only
    updateFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    updateFromClientX(e.clientX);
  };

  const endDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = false;
    if (pressSpringRef.current) {
      pressSpringRef.current.t = 0;
      runnerRef.current?.kick();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabledRef.current) return;
    const stepMap: Record<string, number> = {
      ArrowLeft: -1,
      ArrowDown: -1,
      ArrowRight: 1,
      ArrowUp: 1,
      PageUp: 10,
      PageDown: -10,
    };
    const mult = stepMap[e.key];
    if (mult !== undefined) {
      e.preventDefault();
      emitValue(valueRef.current + mult * stepRef.current);
    } else if (e.key === 'Home') {
      e.preventDefault();
      emitValue(minRef.current);
    } else if (e.key === 'End') {
      e.preventDefault();
      emitValue(maxRef.current);
    }
  };

  const handleNumberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setDraftText(raw);
    const parsed = parseFloat(raw);
    if (Number.isFinite(parsed)) {
      emitValue(parsed);
    }
  };

  const handleNumberBlur = () => {
    if (draftText !== null) {
      const parsed = parseFloat(draftText);
      if (Number.isFinite(parsed)) {
        emitValue(parsed);
      }
    }
    setDraftText(null);
  };

  const tickPercent = Math.min(100, Math.max(0, ((defaultValue - min) / (max - min || 1)) * 100));
  const isAtDefault = Math.abs(value - defaultValue) < 1e-6;

  return (
    <div className="ctl">
      <div className="cl">
        <label htmlFor={railId}>{label}</label>
        <span className="cv">
          <input
            className="num"
            type="number"
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            value={draftText !== null ? draftText : value}
            aria-label={`${label} value`}
            onChange={handleNumberChange}
            onBlur={handleNumberBlur}
          />
          {unit}
          <button
            type="button"
            className="btn icon sm"
            hidden={isAtDefault}
            disabled={disabled}
            aria-label={`Reset ${label}`}
            title={`Reset ${label}`}
            onClick={() => emitValue(defaultValue)}
          >
            <RotateCcw size={14} aria-hidden="true" />
          </button>
        </span>
      </div>

      <div
        ref={railRef}
        id={railId}
        className="sl"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={unit ? `${value}${unit}` : String(value)}
        aria-disabled={disabled || undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={handleKeyDown}
      >
        <i className="sl-rail" aria-hidden="true">
          <b ref={fillRef} className="sl-fill" />
          <b className="sl-tick" style={{ left: `${tickPercent}%` }} />
        </i>
        <i ref={thumbRef} className="sl-thumb" aria-hidden="true" />
      </div>

      {hint && <div className="hint mute">{hint}</div>}
    </div>
  );
}
