import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
  title?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
  /** Change this key (e.g. activeFileId) to snap the thumb without sliding when switching contexts */
  resetKey?: string | number;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  disabled = false,
  resetKey,
}: SegmentedControlProps<T>) {
  const thumbRef = useRef<HTMLElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const lastResetKeyRef = useRef(resetKey);

  const activeIndex = Math.max(
    0,
    options.findIndex(opt => opt.value === value),
  );

  // Snap thumb immediately when resetKey changes (e.g. selecting a different queue file)
  useLayoutEffect(() => {
    const thumb = thumbRef.current;
    if (!thumb) return;
    if (lastResetKeyRef.current !== resetKey) {
      lastResetKeyRef.current = resetKey;
      thumb.classList.add('no-anim');
      void thumb.offsetWidth;
      thumb.classList.remove('no-anim');
    }
  }, [resetKey, activeIndex]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const enabledIndices = options
      .map((opt, idx) => (opt.disabled ? -1 : idx))
      .filter(idx => idx >= 0);
    if (enabledIndices.length === 0) return;

    const currentPos = enabledIndices.indexOf(activeIndex);
    let targetIdx: number | null = null;

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      const nextPos = currentPos >= 0 ? (currentPos + 1) % enabledIndices.length : 0;
      targetIdx = enabledIndices[nextPos];
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      const prevPos =
        currentPos >= 0
          ? (currentPos - 1 + enabledIndices.length) % enabledIndices.length
          : enabledIndices.length - 1;
      targetIdx = enabledIndices[prevPos];
    } else if (e.key === 'Home') {
      e.preventDefault();
      targetIdx = enabledIndices[0];
    } else if (e.key === 'End') {
      e.preventDefault();
      targetIdx = enabledIndices[enabledIndices.length - 1];
    }

    if (targetIdx !== null && options[targetIdx]) {
      onChange(options[targetIdx].value);
      const buttons = groupRef.current?.querySelectorAll<HTMLButtonElement>('button[role="radio"]');
      buttons?.[targetIdx]?.focus();
    }
  };

  const style = {
    '--n': options.length,
    '--i': activeIndex,
  } as CSSProperties;

  return (
    <div
      ref={groupRef}
      className="seg"
      data-count={options.length}
      role="radiogroup"
      aria-label={ariaLabel}
      style={style}
      onKeyDown={handleKeyDown}
    >
      <i ref={thumbRef} className="seg-thumb" aria-hidden="true" />
      {options.map(opt => {
        const isChecked = opt.value === value;
        const isOptDisabled = disabled || Boolean(opt.disabled);
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={isChecked}
            tabIndex={isChecked ? 0 : -1}
            disabled={isOptDisabled}
            title={opt.title}
            onClick={() => {
              if (!isOptDisabled && !isChecked) onChange(opt.value);
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
