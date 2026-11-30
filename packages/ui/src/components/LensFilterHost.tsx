import { LENS_SVG_HOST_ID } from '../lib/lens';

/**
 * Single hidden SVG container holding active `<filter>` elements for Chromium
 * Liquid Glass backdrop refraction. Must remain mounted without `display: none`.
 */
export function LensFilterHost() {
  return (
    <svg
      id={LENS_SVG_HOST_ID}
      width="0"
      height="0"
      style={{ position: 'absolute', pointerEvents: 'none' }}
      aria-hidden="true"
    />
  );
}
