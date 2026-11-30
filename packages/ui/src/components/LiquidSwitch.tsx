import { useEffect, useId, useRef } from 'react';
import {
  createSpring,
  createSpringRunner,
  detectLensSupport,
  isSolidTransparencyActive,
  mountLensFilter,
  sanitizeFilterId,
} from '../lib/lens';
import type { MountedLensFilter, SpringRunner } from '../lib/lens';

const W = 50;
const TW = 48;
const TH = 34;
const PAD = 3;
const RS = 0.65;
const PS = 0.9;
const C0 = PAD + (TW * RS) / 2;
const C1 = W - PAD - (TW * RS) / 2;

export interface LiquidSwitchProps {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
  reduceTransparency?: boolean;
}

export function LiquidSwitch({
  id,
  checked,
  onChange,
  ariaLabel,
  disabled = false,
  reduceTransparency = false,
}: LiquidSwitchProps) {
  const reactId = useId();
  const filterId = sanitizeFilterId(`sw_${reactId}`);

  const btnRef = useRef<HTMLButtonElement>(null);
  const trackRef = useRef<HTMLElement>(null);
  const thumbRef = useRef<HTMLElement>(null);

  const checkedRef = useRef(checked);
  const onChangeRef = useRef(onChange);
  const disabledRef = useRef(disabled);
  const solidRef = useRef(reduceTransparency);

  const dragRef = useRef<{ x: number; p: number; moved: boolean } | null>(null);
  const swallowClickRef = useRef(false);
  const filterRef = useRef<MountedLensFilter | null>(null);
  const runnerRef = useRef<SpringRunner | null>(null);

  const springsRef = useRef<{
    trv: ReturnType<typeof createSpring>;
    prs: ReturnType<typeof createSpring>;
    tnt: ReturnType<typeof createSpring>;
  } | null>(null);

  useEffect(() => {
    checkedRef.current = checked;
    onChangeRef.current = onChange;
    disabledRef.current = disabled;
    solidRef.current = reduceTransparency;
  }, [checked, onChange, disabled, reduceTransparency]);

  // Mount SVG lens filter & spring loop
  useEffect(() => {
    const thumb = thumbRef.current;
    const track = trackRef.current;
    if (!thumb || !track) return;

    const initialVal = checkedRef.current ? 1 : 0;
    const trv = createSpring(1000, 80, initialVal);
    const prs = createSpring(2000, 80, 0);
    const tnt = createSpring(1000, 80, initialVal);
    springsRef.current = { trv, prs, tnt };

    const lensAvailable = detectLensSupport();
    let mountedFilter: MountedLensFilter | null = null;
    if (lensAvailable) {
      mountedFilter = mountLensFilter(filterId, TW, TH, 0.41, 'switch');
      filterRef.current = mountedFilter;
    }

    const draw = () => {
      const solid = solidRef.current || isSolidTransparencyActive();
      const useLens = Boolean(mountedFilter && !solid);
      const p = Math.max(0, Math.min(1, prs.x));

      thumb.style.transform = `translateX(${C0 + (C1 - C0) * trv.x - TW / 2}px) scale(${RS + (PS - RS) * prs.x})`;
      thumb.style.setProperty('--ta', String(useLens ? 0.96 - 0.84 * p : 0.96));
      thumb.style.setProperty('--sa', String(0.2 + 0.12 * p));

      const filterUrl = useLens && mountedFilter ? `url(#${mountedFilter.id})` : 'none';
      thumb.style.backdropFilter = filterUrl;
      (thumb.style as CSSStyleDeclaration & { webkitBackdropFilter: string }).webkitBackdropFilter = filterUrl;

      track.style.setProperty('--tint', String(Math.max(0, Math.min(1, tnt.x))));
      if (useLens && mountedFilter) {
        mountedFilter.setScale(32 * (0.4 + 0.5 * p));
      }
    };

    const runner = createSpringRunner([trv, prs, tnt], draw, () => Boolean(dragRef.current));
    runnerRef.current = runner;
    draw();

    return () => {
      runner.stop();
      runnerRef.current = null;
      mountedFilter?.unmount();
      filterRef.current = null;
      springsRef.current = null;
    };
  }, [filterId]);

  // Sync controlled `checked` & `reduceTransparency` changes into the spring loop
  useEffect(() => {
    const sp = springsRef.current;
    const runner = runnerRef.current;
    if (!sp || !runner) return;
    if (!dragRef.current) {
      sp.trv.t = checked ? 1 : 0;
      sp.tnt.t = checked ? 1 : 0;
    }
    runner.kick();
  }, [checked, reduceTransparency]);

  const commit = (next: boolean) => {
    const sp = springsRef.current;
    if (sp) {
      sp.trv.t = next ? 1 : 0;
      sp.tnt.t = next ? 1 : 0;
      runnerRef.current?.kick();
    }
    if (next !== checkedRef.current) {
      onChangeRef.current(next);
    }
  };

  const handleClick = () => {
    if (disabledRef.current) return;
    if (swallowClickRef.current) return;
    commit(!checkedRef.current);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabledRef.current || e.button !== 0) return;
    const sp = springsRef.current;
    if (!sp) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, p: sp.trv.x, moved: false };
    sp.prs.t = 1;
    runnerRef.current?.kick();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    const sp = springsRef.current;
    if (!drag || !sp) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 3) return;
    drag.moved = true;
    let p = drag.p + dx / (C1 - C0);
    if (p < 0) p *= 0.35;
    if (p > 1) p = 1 + (p - 1) * 0.35;
    sp.trv.x = p;
    sp.trv.t = p;
    sp.trv.v = 0;
    sp.tnt.t = p > 0.5 ? 1 : 0;
    runnerRef.current?.kick();
  };

  const endDrag = () => {
    const drag = dragRef.current;
    const sp = springsRef.current;
    if (!drag || !sp) return;
    dragRef.current = null;
    sp.prs.t = 0;
    if (drag.moved) {
      const next = sp.trv.x > 0.5;
      swallowClickRef.current = true;
      window.setTimeout(() => {
        swallowClickRef.current = false;
      }, 60);
      commit(next);
    } else {
      runnerRef.current?.kick();
    }
  };

  return (
    <button
      ref={btnRef}
      id={id}
      type="button"
      className="sw"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <i ref={trackRef} className="sw-track" aria-hidden="true" />
      <i ref={thumbRef} className="sw-thumb" aria-hidden="true" />
    </button>
  );
}
