// Detent maths for the bottom sheet (UX_DESIGN section 2). Pure, unit-tested.
// The sheet is always `full` px tall and moves by translateY; y = 0 is the Full detent.

export type Detent = 'collapsed' | 'half' | 'full';
export const DETENTS: readonly Detent[] = ['collapsed', 'half', 'full'];
export type DetentHeights = Record<Detent, number>;

export const COLLAPSED_BASE = 152;
const FLICK_VELOCITY = 600; // px/s; above this a release moves one detent in the flick direction
const PROJECTION_S = 0.18; // how far ahead a release is projected

/** Space kept clear at the top for the status pill row (60) and the mode-banner slot (40). */
export const TOP_CHROME = 100;

/**
 * Full is 92% of the viewport (UX_DESIGN), but never taller than the space below the top chrome:
 * the mode banner must stay visible and the pill must not cover sheet content. On an iPhone 15
 * (852 px, 59 px top inset) that makes Full 693 px rather than 784 px.
 */
export function detentHeights(viewportH: number, safeBottom: number, safeTop = 0): DetentHeights {
  const full = Math.min(Math.round(viewportH * 0.92), viewportH - safeTop - TOP_CHROME);
  const collapsed = Math.min(full, COLLAPSED_BASE + safeBottom);
  const half = Math.min(full, Math.max(collapsed, Math.round(viewportH * 0.5)));
  return { collapsed, half, full };
}

/** translateY that shows `detent`. */
export function yFor(detent: Detent, h: DetentHeights): number {
  return h.full - h[detent];
}

/** Visible sheet height for a translateY. */
export function visibleHeight(y: number, h: DetentHeights): number {
  return h.full - y;
}

/** Rubber-band past the ends so a drag never jumps but also never leaves the detent range freely. */
export function clampDrag(y: number, h: DetentHeights): number {
  const min = 0;
  const max = yFor('collapsed', h);
  if (y < min) return min - Math.sqrt(min - y) * 2;
  if (y > max) return max + Math.sqrt(y - max) * 2;
  return y;
}

/** Choose the detent to snap to after a release at `y` moving at `velocity` px/s (+ = down). */
export function pickDetent(y: number, velocity: number, from: Detent, h: DetentHeights): Detent {
  const idx = DETENTS.indexOf(from);
  if (Math.abs(velocity) >= FLICK_VELOCITY) {
    // Down (positive velocity) = towards collapsed = lower index.
    const next = velocity > 0 ? Math.max(0, idx - 1) : Math.min(DETENTS.length - 1, idx + 1);
    const candidate = DETENTS[next] ?? from;
    // If the drag already passed that detent, fall through to nearest-projection.
    const passed = velocity > 0 ? y > yFor(candidate, h) : y < yFor(candidate, h);
    if (!passed) return candidate;
  }
  const projected = y + velocity * PROJECTION_S;
  let best: Detent = from;
  let bestDist = Infinity;
  for (const d of DETENTS) {
    const dist = Math.abs(yFor(d, h) - projected);
    if (dist < bestDist) {
      best = d;
      bestDist = dist;
    }
  }
  return best;
}

export function stepDetent(from: Detent, dir: 1 | -1): Detent {
  const i = Math.min(DETENTS.length - 1, Math.max(0, DETENTS.indexOf(from) + dir));
  return DETENTS[i] ?? from;
}

export type Sample = { t: number; y: number };
const VELOCITY_WINDOW_MS = 100;

/**
 * Release velocity (px/s, + = down) from drag samples. Only samples from the last 100 ms before the
 * release count: a finger that stopped, held, then lifted is a slow release, not a flick.
 */
export function velocityOf(samples: readonly Sample[], releaseT: number): number {
  const recent = samples.filter((s) => releaseT - s.t <= VELOCITY_WINDOW_MS);
  const first = recent[0];
  const last = recent[recent.length - 1];
  if (!first || !last || last.t === first.t) return 0;
  return ((last.y - first.y) / (last.t - first.t)) * 1000;
}
