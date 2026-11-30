export interface Spring {
  x: number;
  v: number;
  t: number;
  step: (h: number) => void;
  done: () => boolean;
}

export function createSpring(k: number, c: number, initial = 0): Spring {
  return {
    x: initial,
    v: 0,
    t: initial,
    step(h: number) {
      this.v += (k * (this.t - this.x) - c * this.v) * h;
      this.x += this.v * h;
    },
    done() {
      return Math.abs(this.t - this.x) < 5e-4 && Math.abs(this.v) < 5e-3;
    },
  };
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function isSolidTransparencyActive(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.glass === 'solid') {
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
  }
  return false;
}

interface NavigatorWithUAData extends Navigator {
  userAgentData?: {
    brands?: Array<{ brand: string; version: string }>;
  };
}

let cachedLensSupport: boolean | null = null;

/**
 * Chromium supports SVG filters inside `backdrop-filter: url(#id)`.
 * Checks `navigator.userAgentData` first, with a UA fallback for non-secure LAN HTTP
 * (e.g. `local-server-web` over `http://192.168.x.x`) while excluding Safari and Firefox.
 */
export function detectLensSupport(): boolean {
  if (cachedLensSupport !== null) return cachedLensSupport;
  if (typeof window === 'undefined' || typeof CSS === 'undefined' || typeof CSS.supports !== 'function') {
    return false;
  }
  if (!CSS.supports('backdrop-filter', 'blur(1px)')) {
    cachedLensSupport = false;
    return false;
  }

  const nav = navigator as NavigatorWithUAData;
  const brands = nav.userAgentData?.brands;
  let isChromium = false;
  if (Array.isArray(brands) && brands.length > 0) {
    isChromium = brands.some(b => /Chromium/i.test(b.brand));
  } else {
    const ua = navigator.userAgent || '';
    isChromium = /(Chrome|Chromium|Edg)\//.test(ua) && !/Firefox/.test(ua);
  }

  cachedLensSupport = isChromium;
  return isChromium;
}

export interface SpringRunner {
  kick: () => void;
  stop: () => void;
}

/**
 * 240Hz sub-stepped spring animation loop. Snaps immediately when `prefers-reduced-motion` is active.
 */
export function createSpringRunner(
  springs: Spring[],
  draw: () => void,
  isHeld: () => boolean,
): SpringRunner {
  let raf = 0;
  let last = 0;
  let disposed = false;

  const tick = (now: number) => {
    if (disposed) {
      raf = 0;
      return;
    }
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    const steps = Math.max(1, Math.ceil(dt * 240));
    last = now;
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      for (const s of springs) s.step(h);
    }
    draw();
    if (springs.every(s => s.done()) && !isHeld()) {
      raf = 0;
    } else {
      raf = requestAnimationFrame(tick);
    }
  };

  return {
    kick() {
      if (disposed) return;
      if (prefersReducedMotion()) {
        for (const s of springs) {
          s.x = s.t;
          s.v = 0;
        }
        draw();
        return;
      }
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    },
    stop() {
      disposed = true;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    },
  };
}

export interface LensMaps {
  displacementUrl: string;
  specularUrl: string;
}

type LensProfile = 'switch' | 'slider';

const mapCache = new Map<string, LensMaps>();

function buildMapDataUrl(
  W: number,
  H: number,
  band: number,
  profile: LensProfile,
  specular: boolean,
): string {
  const scale = 2;
  const w = W * scale;
  const h = H * scale;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(w, h);
  const data = img.data;
  const R = H / 2;

  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const px = (i + 0.5) / scale;
      const py = (j + 0.5) / scale;
      const dx = Math.min(Math.max(px, R), W - R) - px;
      const dy = R - py;
      const d = Math.hypot(dx, dy);
      const depth = R - d;
      const k = (j * w + i) * 4;

      let r = 128;
      let g = 128;
      let b = 128;
      let a = 255;

      if (specular) {
        r = 255;
        g = 255;
        b = 255;
        a = 0;
        if (depth >= 0 && d > 0) {
          const c = Math.max(0, ((-dx + dy) * 0.7071) / d);
          a = 255 * Math.max(0, 1 - depth / 1.6) * c * c;
        }
      } else if (depth > 0 && depth < band * R && d > 0) {
        const t = depth / (band * R);
        const v =
          profile === 'switch'
            ? ((1 - t) ** 2 * (1 - 3 * t)) / 0.99
            : (1 - t) ** 2.2;
        r = 128 + (127 * v * dx) / d;
        g = 128 + (127 * v * dy) / d;
      }

      data[k] = r;
      data[k + 1] = g;
      data[k + 2] = b;
      data[k + 3] = a;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

export function getLensMaps(
  W: number,
  H: number,
  band: number,
  profile: LensProfile,
): LensMaps {
  const key = `${W}x${H}:${band}:${profile}`;
  const cached = mapCache.get(key);
  if (cached) return cached;

  const maps: LensMaps = {
    displacementUrl: buildMapDataUrl(W, H, band, profile, false),
    specularUrl: buildMapDataUrl(W, H, band, profile, true),
  };
  mapCache.set(key, maps);
  return maps;
}

export const LENS_SVG_HOST_ID = 'lg-fx';

export interface MountedLensFilter {
  id: string;
  setScale: (scale: number) => void;
  unmount: () => void;
}

export function sanitizeFilterId(rawId: string): string {
  return `lg_${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

export function mountLensFilter(
  filterId: string,
  W: number,
  H: number,
  band: number,
  profile: LensProfile,
): MountedLensFilter | null {
  if (typeof document === 'undefined' || !detectLensSupport()) return null;
  const host = document.getElementById(LENS_SVG_HOST_ID);
  if (!host) return null;

  const maps = getLensMaps(W, H, band, profile);
  if (!maps.displacementUrl || !maps.specularUrl) return null;

  const ns = 'http://www.w3.org/2000/svg';
  const existing = document.getElementById(filterId);
  if (existing) existing.remove();

  const filter = document.createElementNS(ns, 'filter');
  filter.id = filterId;
  filter.setAttribute('color-interpolation-filters', 'sRGB');

  const feImgMap = document.createElementNS(ns, 'feImage');
  feImgMap.setAttribute('href', maps.displacementUrl);
  feImgMap.setAttribute('x', '0');
  feImgMap.setAttribute('y', '0');
  feImgMap.setAttribute('width', String(W));
  feImgMap.setAttribute('height', String(H));
  feImgMap.setAttribute('preserveAspectRatio', 'none');
  feImgMap.setAttribute('result', 'm');

  const feDisp = document.createElementNS(ns, 'feDisplacementMap');
  feDisp.setAttribute('in', 'SourceGraphic');
  feDisp.setAttribute('in2', 'm');
  feDisp.setAttribute('scale', '0');
  feDisp.setAttribute('xChannelSelector', 'R');
  feDisp.setAttribute('yChannelSelector', 'G');
  feDisp.setAttribute('result', 'b');

  const feSat = document.createElementNS(ns, 'feColorMatrix');
  feSat.setAttribute('in', 'b');
  feSat.setAttribute('type', 'saturate');
  feSat.setAttribute('values', '6');
  feSat.setAttribute('result', 's');

  const feImgSpec = document.createElementNS(ns, 'feImage');
  feImgSpec.setAttribute('href', maps.specularUrl);
  feImgSpec.setAttribute('x', '0');
  feImgSpec.setAttribute('y', '0');
  feImgSpec.setAttribute('width', String(W));
  feImgSpec.setAttribute('height', String(H));
  feImgSpec.setAttribute('preserveAspectRatio', 'none');
  feImgSpec.setAttribute('result', 'r');

  const feComp = document.createElementNS(ns, 'feComposite');
  feComp.setAttribute('in', 's');
  feComp.setAttribute('in2', 'r');
  feComp.setAttribute('operator', 'in');
  feComp.setAttribute('result', 'c');

  const feTransfer = document.createElementNS(ns, 'feComponentTransfer');
  feTransfer.setAttribute('in', 'r');
  feTransfer.setAttribute('result', 'w');
  const feFuncA = document.createElementNS(ns, 'feFuncA');
  feFuncA.setAttribute('type', 'linear');
  feFuncA.setAttribute('slope', '.55');
  feTransfer.appendChild(feFuncA);

  const feMerge = document.createElementNS(ns, 'feMerge');
  for (const input of ['b', 'c', 'w']) {
    const node = document.createElementNS(ns, 'feMergeNode');
    node.setAttribute('in', input);
    feMerge.appendChild(node);
  }

  filter.append(feImgMap, feDisp, feSat, feImgSpec, feComp, feTransfer, feMerge);
  host.appendChild(filter);

  return {
    id: filterId,
    setScale(val: number) {
      feDisp.setAttribute('scale', val.toFixed(2));
    },
    unmount() {
      filter.remove();
    },
  };
}
