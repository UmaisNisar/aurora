import { describe, expect, it } from 'vitest';
import { clampDrag, detentHeights, pickDetent, stepDetent, velocityOf, visibleHeight, yFor } from './detents.ts';

// iPhone 15: 393x852 CSS px, 34 px home-indicator inset.
const h = detentHeights(852, 34);

describe('detentHeights', () => {
  it('uses 152 px + safe area and 50%; Full is capped below the 100 px top chrome', () => {
    expect(h).toEqual({ collapsed: 186, half: 426, full: 752 });
  });
  it('uses 92% for Full when the viewport is tall enough', () => {
    expect(detentHeights(1400, 0).full).toBe(1288);
  });
  it('keeps Full below the top chrome when the safe-area top is large', () => {
    expect(detentHeights(852, 34, 59).full).toBe(693); // 852 - 59 - 100, not 784
  });
  it('keeps detents ordered on a very short viewport', () => {
    const s = detentHeights(300, 34);
    expect(s.collapsed).toBeLessThanOrEqual(s.half);
    expect(s.half).toBeLessThanOrEqual(s.full);
  });
});

describe('positions', () => {
  it('maps detents to translateY and back', () => {
    expect(yFor('full', h)).toBe(0);
    expect(yFor('half', h)).toBe(326);
    expect(yFor('collapsed', h)).toBe(566);
    expect(visibleHeight(yFor('half', h), h)).toBe(426);
  });
  it('rubber-bands past the ends', () => {
    expect(clampDrag(-16, h)).toBe(-8);
    expect(clampDrag(666, h)).toBe(586);
    expect(clampDrag(200, h)).toBe(200);
  });
});

describe('pickDetent', () => {
  it('snaps to the nearest detent on a slow release', () => {
    expect(pickDetent(300, 0, 'half', h)).toBe('half');
    expect(pickDetent(100, 0, 'half', h)).toBe('full');
    expect(pickDetent(520, 0, 'half', h)).toBe('collapsed');
  });
  it('moves one detent on a flick', () => {
    expect(pickDetent(340, -900, 'half', h)).toBe('full');
    expect(pickDetent(20, 900, 'full', h)).toBe('half');
    expect(pickDetent(580, -900, 'collapsed', h)).toBe('half');
  });
  it('projects past a detent the drag already crossed', () => {
    expect(pickDetent(400, 900, 'full', h)).toBe('collapsed');
  });
  it('steps for keyboard control', () => {
    expect(stepDetent('collapsed', 1)).toBe('half');
    expect(stepDetent('full', 1)).toBe('full');
    expect(stepDetent('collapsed', -1)).toBe('collapsed');
  });
});

describe('release velocity', () => {
  const flick = [{ t: 0, y: 500 }, { t: 40, y: 520 }, { t: 80, y: 560 }];
  it('measures a flick from the last 100 ms', () => {
    expect(velocityOf(flick, 90)).toBe(750);
  });
  it('ignores samples older than 100 ms at release (drag, hold, lift)', () => {
    expect(velocityOf(flick, 400)).toBe(0);
    expect(velocityOf([{ t: 0, y: 0 }, { t: 150, y: 300 }, { t: 160, y: 302 }], 170)).toBe(200);
  });
});
