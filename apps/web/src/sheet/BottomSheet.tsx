import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { animate, motion, useMotionValue } from 'motion/react';
import { clampDrag, detentHeights, pickDetent, stepDetent, velocityOf, yFor, type Detent, type DetentHeights, type Sample } from './detents.ts';
import './sheet.css';

export interface BottomSheetProps {
  detent: Detent;
  onDetentChange: (d: Detent) => void;
  /** Fixed 152 px region under the grabber: the collapsed answer. Drags always move the sheet. */
  header: ReactNode;
  /** Body below the header. Scrolls inside at Half/Full; pulls the sheet down only from scrollTop 0. */
  children: ReactNode;
  label: string;
  /** Reports the visible sheet height after each snap (not per frame), for map framing. */
  onSettledHeight?: (px: number) => void;
  /** When this changes, the body scrolls back to the top (a new briefing starts at its header). */
  scrollKey?: string;
}

const DETENT_NAME: Record<Detent, string> = { collapsed: 'collapsed', half: 'half height', full: 'full height' };
const SPRING = { type: 'spring', stiffness: 420, damping: 42, mass: 1 } as const;
const DRAG_SLOP = 5;
const HEADER_H = 152; // matches .sheet__header in sheet.css

function useDetentHeights(): DetentHeights {
  const probe = useRef<HTMLDivElement | null>(null);
  const read = (): DetentHeights => {
    const el = probe.current;
    return detentHeights(window.innerHeight, el?.offsetHeight ?? 0, el?.offsetWidth ?? 0);
  };
  const [h, setH] = useState<DetentHeights>(() => detentHeights(window.innerHeight, 0));
  useLayoutEffect(() => {
    // Reads both insets in one probe: height = bottom inset, width = top inset.
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;height:env(safe-area-inset-bottom,0px);width:env(safe-area-inset-top,0px)';
    document.body.appendChild(el);
    probe.current = el;
    const update = () => setH(read());
    update();
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      el.remove();
    };
  }, []);
  return h;
}


export function BottomSheet({ detent, onDetentChange, header, children, label, onSettledHeight, scrollKey }: BottomSheetProps) {
  const h = useDetentHeights();
  const y = useMotionValue(yFor(detent, h));
  const bodyRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  // Empty/loading states centre inside the Half-visible part of the body, so they never move.
  useLayoutEffect(() => {
    sectionRef.current?.style.setProperty('--sheet-half-body', `${h.half - HEADER_H}px`);
  }, [h]);
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [scrollKey]);
  const drag = useRef<{ startPointer: number; startY: number; active: boolean; samples: Sample[] } | null>(null);
  const suppressClick = useRef(false);

  // Snap to the detent whenever it (or the viewport) changes.
  useEffect(() => {
    const target = yFor(detent, h);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const controls = animate(y, target, reduce ? { duration: 0 } : SPRING);
    onSettledHeight?.(h[detent]);
    return () => controls.stop();
  }, [detent, h, y, onSettledHeight]);

  const begin = (pointerY: number) => {
    drag.current = { startPointer: pointerY, startY: y.get(), active: false, samples: [] };
  };
  const move = (pointerY: number): boolean => {
    const d = drag.current;
    if (!d) return false;
    const dy = pointerY - d.startPointer;
    if (!d.active && Math.abs(dy) < DRAG_SLOP) return false;
    d.active = true;
    const next = clampDrag(d.startY + dy, h);
    y.set(next);
    d.samples.push({ t: performance.now(), y: next });
    if (d.samples.length > 12) d.samples.shift();
    return true;
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (!d?.active) return;
    suppressClick.current = true;
    const v = velocityOf(d.samples, performance.now());
    const next = pickDetent(y.get(), v, detent, h);
    if (next === detent) animate(y, yFor(detent, h), { ...SPRING, velocity: v });
    else onDetentChange(next);
  };

  // Header: pointer events (touch, pen and mouse). Capture only once it is a real drag, so taps
  // still reach buttons inside the header.
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    suppressClick.current = false;
    begin(e.clientY);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (move(e.clientY) && !e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId);
  };

  // Body: touch events so a pull-down at scrollTop 0 can take over from native scrolling.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    let startY = 0;
    let atTop = false;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t || e.touches.length > 1) return;
      startY = t.clientY;
      atTop = el.scrollTop <= 0;
      drag.current = null;
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      if (!drag.current) {
        if (!atTop || t.clientY - startY <= DRAG_SLOP) return;
        begin(startY);
      }
      if (move(t.clientY) && e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  });

  const onGrabberKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      onDetentChange(stepDetent(detent, e.key === 'ArrowUp' ? 1 : -1));
    }
  };
  const cycle = () => onDetentChange(detent === 'full' ? 'collapsed' : stepDetent(detent, 1));

  return (
    <motion.section ref={sectionRef} className="sheet glass" aria-label={label} style={{ y, height: h.full }}>
      <div
        className="sheet__header chrome"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onClickCapture={(e) => {
          if (suppressClick.current) {
            e.stopPropagation();
            suppressClick.current = false;
          }
        }}
      >
        <button
          type="button"
          className="sheet__grabber"
          aria-label={`Sheet, ${DETENT_NAME[detent]}. Use arrow keys or activate to resize.`}
          aria-expanded={detent !== 'collapsed'}
          onClick={cycle}
          onKeyDown={onGrabberKey}
        />
        {header}
      </div>
      <div
        ref={bodyRef}
        className={`sheet__body${detent === 'collapsed' ? '' : ' sheet__body--scroll'}`}
        inert={detent === 'collapsed'}
      >
        {children}
        <div aria-hidden="true" style={{ height: h.full - h[detent] }} />
      </div>
    </motion.section>
  );
}
