import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { DarkClass, SiteEvaluation, SlotView } from '@aurora/core';
import { formatTime, formatTimeRange } from '../lib/format.ts';

const SLOT_MS = 30 * 60_000;
const W = 1000; // viewBox width; the SVG stretches horizontally, strokes do not scale
// Lane geometry (viewBox units = CSS px vertically). Fixed: the strip never changes height.
const LANE = { drive: [0, 10], dark: [16, 14], cloud: [36, 24], act: [66, 40] } as const;
const H = 106;
const DARK_FILL: Record<DarkClass, string> = { 'not-dark': '#2a3a5c', 'twilight-dark': '#141d34', 'fully-dark': '#070b14' };
const DARK_WORD: Record<DarkClass, string> = { 'not-dark': 'Not dark', 'twilight-dark': 'Twilight', 'fully-dark': 'Dark' };
const MOON_OPACITY = { negligible: 0, some: 0.4, bright: 0.85 } as const;

export interface TimelineStripProps {
  evaluation: SiteEvaluation;
  timeZone: string;
  /** Start here instead of at departure (expedition: the app clock). */
  from?: string;
  /** End here instead of at the end of night (expedition: the window end). */
  to?: string;
}

/** Departure → end of night: drive, darkness + moon, cloud per model, activity vs requirement, window. */
export function TimelineStrip({ evaluation: e, timeZone, from, to }: TimelineStripProps) {
  const { slots, t0, t1, models } = useMemo(() => {
    const dep = Date.parse(from ?? e.departure);
    const end = to ? Date.parse(to) : Infinity;
    const all = e.slots.filter((s) => Date.parse(s.time) + SLOT_MS > dep && Date.parse(s.time) < end);
    // End of this night: the last slot of the first dark run after departure. The data can span
    // 36 h (two nights); showing both would squeeze the window into a sliver.
    let lastDark = all.length - 1;
    if (!to) {
      const firstDark = all.findIndex((s) => s.dark !== 'not-dark');
      if (firstDark >= 0) {
        const after = all.findIndex((s, i) => i > firstDark && s.dark === 'not-dark');
        lastDark = after < 0 ? all.length - 1 : after - 1;
      }
    }
    const used = all.slice(0, lastDark + 1);
    const first = used[0];
    const last = used[used.length - 1];
    const ids = [...new Set(used.flatMap((s) => Object.keys(s.ceffByModel)))].sort().slice(0, 3);
    return {
      slots: used,
      t0: first ? Math.min(dep, Date.parse(first.time)) : dep,
      t1: last ? Date.parse(last.time) + SLOT_MS : dep + SLOT_MS,
      models: ids,
    };
  }, [e.slots, e.departure, from, to]);

  const x = (ms: number) => ((ms - t0) / (t1 - t0)) * W;
  const xs = (s: SlotView) => x(Date.parse(s.time));
  const sw = x(t0 + SLOT_MS) - x(t0);
  const kpY = (kp: number) => LANE.act[0] + LANE.act[1] - (Math.min(9, Math.max(0, kp)) / 9) * LANE.act[1];

  const initial = Math.max(0, slots.findIndex((s) => s.inWindow || s.afterArrival));
  const [idx, setIdx] = useState(initial);
  const cur = slots[Math.min(idx, slots.length - 1)];

  if (!cur) return <div className="timeline timeline--empty">No timeline for this destination.</div>;

  const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v)}%`);
  const kp = (v: number | null) => (v === null ? '?' : v.toFixed(1));
  const readout1 = `${formatTime(cur.time, timeZone)} · ${DARK_WORD[cur.dark]}${cur.moonAltDeg > 0 ? `, moon ${cur.moon}` : ', moon down'} · Cloud ${
    models.map((m) => `${m} ${pct(cur.ceffByModel[m])}`).join(' ') || 'no data'
  }`;
  // Replays may stand observed Kp in for a forecast nobody issued: say so on the line itself.
  const actWord = e.flags.includes('reconstructed-activity') ? 'Observed activity (hindsight)' : 'Activity';
  const kpText = cur.kpMedian === null ? `${actWord}: no forecast` : `${actWord} Kp ${kp(cur.kpMin)}–${kp(cur.kpMax)} (median ${kp(cur.kpMedian)})`;
  const readout2 = `${kpText}${cur.kpReq === null ? '' : `, needs ${kp(cur.kpReq)}`}${cur.inWindow ? ' · In window' : cur.inSecondChance ? ' · Second chance' : ''}`;

  const pick = (ev: PointerEvent<HTMLDivElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    const f = Math.min(0.9999, Math.max(0, (ev.clientX - r.left) / r.width));
    const t = t0 + f * (t1 - t0);
    const i = slots.findIndex((s) => Date.parse(s.time) + SLOT_MS > t);
    setIdx(i < 0 ? slots.length - 1 : i);
  };
  const onKey = (ev: KeyboardEvent<HTMLDivElement>) => {
    const next = { ArrowLeft: idx - 1, ArrowRight: idx + 1, Home: 0, End: slots.length - 1 }[ev.key];
    if (next === undefined) return;
    ev.preventDefault();
    setIdx(Math.min(slots.length - 1, Math.max(0, next)));
  };

  const spanH = (t1 - t0) / 3_600_000;
  const hourStep = spanH > 10 ? 3 : spanH > 5 ? 2 : 1;
  const ticks: number[] = [];
  for (let t = Math.ceil(t0 / 3_600_000) * 3_600_000; t < t1; t += hourStep * 3_600_000) ticks.push(t);

  const summary = [
    `Drive ${formatTimeRange(e.departure, e.arrival, timeZone)}.`,
    e.window ? `Viewing window ${formatTimeRange(e.window.start, e.window.end, timeZone)}.` : 'No viewing window.',
    e.secondChance ? `Second chance ${formatTimeRange(e.secondChance.start, e.secondChance.end, timeZone)}.` : '',
  ].join(' ');

  return (
    <div className="timeline">
      <p className="sr-only">{summary}</p>
      <div className="timeline__readout num" aria-hidden="true">
        <span>{readout1}</span>
        <span>{readout2}</span>
      </div>
      <div className="timeline__body">
        <div className="timeline__labels" aria-hidden="true">
          <span style={{ top: LANE.drive[0] }}>Drive</span>
          <span style={{ top: LANE.dark[0] }}>Dark</span>
          <span style={{ top: LANE.cloud[0] + 5 }}>Cloud</span>
          <span style={{ top: LANE.act[0] + 13 }}>Activity</span>
        </div>
        <div
          className="timeline__plot"
          role="slider"
          tabIndex={0}
          aria-label="Timeline, scrub to read values"
          aria-valuemin={0}
          aria-valuemax={slots.length - 1}
          aria-valuenow={Math.min(idx, slots.length - 1)}
          aria-valuetext={`${readout1}. ${readout2}`}
          onKeyDown={onKey}
          onPointerDown={(ev) => {
            ev.currentTarget.setPointerCapture(ev.pointerId);
            pick(ev);
          }}
          onPointerMove={(ev) => ev.currentTarget.hasPointerCapture(ev.pointerId) && pick(ev)}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height={H} aria-hidden="true">
            <rect x={x(Date.parse(e.departure))} y={LANE.drive[0]} width={Math.max(2, x(Date.parse(e.arrival)) - x(Date.parse(e.departure)))} height={LANE.drive[1]} fill="#9aa8c0" opacity={0.55} />
            {slots.map((s) => (
              <g key={s.time}>
                <rect x={xs(s)} y={LANE.dark[0]} width={sw + 0.5} height={LANE.dark[1]} fill={DARK_FILL[s.dark]} />
                {s.moonAltDeg > 0 && <rect x={xs(s)} y={LANE.dark[0]} width={sw + 0.5} height={3} fill="#e8eef8" opacity={MOON_OPACITY[s.moon]} />}
                {models.map((m, mi) => {
                  const c = s.ceffByModel[m];
                  const bh = LANE.cloud[1] / models.length;
                  return <rect key={m} x={xs(s)} y={LANE.cloud[0] + mi * bh} width={sw + 0.5} height={bh - 1} fill={c == null ? '#5d6a82' : '#e8eef8'} opacity={c == null ? 0.2 : (c / 100) * 0.85} />;
                })}
                {s.kpMin !== null && s.kpMax !== null && <rect x={xs(s)} y={kpY(s.kpMax)} width={sw + 0.5} height={Math.max(1, kpY(s.kpMin) - kpY(s.kpMax))} fill="#2bc4c9" opacity={0.35} />}
                {s.kpMedian !== null && <line x1={xs(s)} x2={xs(s) + sw} y1={kpY(s.kpMedian)} y2={kpY(s.kpMedian)} stroke="#2bc4c9" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
                {s.kpReq !== null && <line x1={xs(s)} x2={xs(s) + sw} y1={kpY(s.kpReq)} y2={kpY(s.kpReq)} stroke="#e8eef8" strokeWidth={1} strokeDasharray="3 3" opacity={0.7} vectorEffect="non-scaling-stroke" />}
              </g>
            ))}
            <rect x={0} y={LANE.act[0]} width={W} height={LANE.act[1]} fill="none" stroke="#5d6a82" strokeWidth={0.5} vectorEffect="non-scaling-stroke" />
            {e.secondChance && (
              <rect className="timeline__second" x={x(Date.parse(e.secondChance.start))} y={0} width={x(Date.parse(e.secondChance.end)) - x(Date.parse(e.secondChance.start))} height={H} />
            )}
            {e.window && <rect className="timeline__window" x={x(Date.parse(e.window.start))} y={0} width={x(Date.parse(e.window.end)) - x(Date.parse(e.window.start))} height={H} />}
          </svg>
          <span className="timeline__cursor" style={{ left: `${((xs(cur) + sw / 2) / W) * 100}%` }} aria-hidden="true" />
        </div>
      </div>
      <div className="timeline__axis num" aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} style={{ left: `${(x(t) / W) * 100}%` }}>{formatTime(new Date(t).toISOString(), timeZone).replace(':00', '')}</span>
        ))}
      </div>
    </div>
  );
}
