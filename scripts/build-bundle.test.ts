// Bundle-level checks over the saved raw captures in data/raw (no network).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Bundle } from '../packages/core/src/types/index.ts';
import { parseOpenMeteo, parseSwpcKpForecast, parseSwpcThreeDay } from '../packages/providers/src/index.ts';
import { buildRecorded, buildReplay } from './build-bundle.ts';
import { PREVIOUS_RUN_LAG_H, REPLAYS } from './lib/config.ts';
import { BLOCK_MS, SLOT_MS, isoZ, previousDayOffsets } from './lib/grid.ts';
import { RawStore } from './lib/raw-store.ts';

const RAW = join(import.meta.dirname, '../data/raw');
const recordedDir = readdirSync(RAW).filter((d) => d.startsWith('recorded-')).sort().at(-1)!;
let recorded: Bundle;
let may: Bundle;
const prov = (b: Bundle, id: string) => b.provenance.find((p) => p.id === id);

beforeAll(() => {
  recorded = buildRecorded(recordedDir);
  may = buildReplay(REPLAYS.find((r) => r.id === 'replay-2024-05-10')!);
}, 60_000);

describe('watches', () => {
  it('keeps geomagnetic messages from the 3 days before referenceNow only', () => {
    const ref = Date.parse(may.referenceNow);
    expect(may.watches.length).toBeGreaterThan(0);
    for (const w of may.watches) {
      expect(Date.parse(w.issuedAt)).toBeLessThanOrEqual(ref);
      expect(Date.parse(w.issuedAt)).toBeGreaterThanOrEqual(ref - 3 * 86_400_000);
      expect(w.id).toMatch(/^(WATA|WARK|ALTK|WARSUD|SUMSUD)/);
    }
  });

  it('gives the G4 watch issued 9 May 2024 a UTC-day validity the engine can use', () => {
    const g4 = may.watches.find((w) => w.id === 'WATA99-2024-05-09T17:22:00Z-2024-05-11');
    expect(g4).toMatchObject({ maxG: 4, validFrom: '2024-05-11T00:00:00Z', validTo: '2024-05-12T00:00:00Z', provenanceId: 'swpc-watches-archived' });
    expect(may.watches.filter((w) => w.id.startsWith('WATA')).every((w) => w.validFrom !== null && w.validTo !== null)).toBe(true);
  });

  it('keeps the recorded extended warning with its "Now Valid Until" end', () => {
    expect(recorded.watches.find((w) => w.id === 'WARK04-2026-11-28T19:25:00Z')?.validTo).toBe('2026-11-29T12:00:00Z');
  });

  it('labels watches/warnings as archived forecasts and K-index alerts as observed', () => {
    expect(prov(may, 'swpc-watches-archived')?.origin).toBe('archived-forecast');
    expect(prov(may, 'swpc-alerts-archived')?.origin).toBe('observed');
    for (const w of may.watches) expect(w.provenanceId).toBe(w.id.startsWith('ALTK') || w.id.startsWith('SUMSUD') ? 'swpc-alerts-archived' : 'swpc-watches-archived');
  });
});

describe('SWPC JSON + 3-day text merge (recorded)', () => {
  it('uses JSON values where listed and the same-issue 3-day text only where the JSON is silent', () => {
    const store = new RawStore(join(RAW, recordedDir));
    const json = parseSwpcKpForecast(store.load('swpc-kp-forecast')!);
    const text = parseSwpcThreeDay(store.load('swpc-3day')!);
    if (!json.ok || !text.ok) throw new Error('raw SWPC capture unreadable');
    const kp3h = recorded.activity.scenarios.find((s) => s.id === 'swpc')!.kp3h;
    let fromText = 0;
    kp3h.forEach((v, i) => {
      const t = isoZ(Date.parse(recorded.blockStart) + i * BLOCK_MS);
      const j = json.value.find((r) => r.time === t && r.kind === 'predicted');
      const x = text.value.kp.find((k) => k.time === t);
      if (j) expect(v).toBe(j.kp);
      else { expect(v).toBe(x?.kp ?? null); if (x) fromText++; }
    });
    expect(fromText).toBeGreaterThan(0);
    expect(prov(recorded, 'swpc-3day-text')?.note).toContain(`Supplied ${fromText} of`);
    expect(prov(recorded, 'swpc-kp-forecast')).toMatchObject({ issuedAt: text.value.issuedAt, issuedAtBasis: 'stated' });
  });

  it('counts only GFZ members that have values, and dates them from the published header', () => {
    const n = recorded.activity.scenarios.filter((s) => s.source === 'gfz-ensemble').length;
    expect(recorded.disclosure.some((d) => d.includes(`GFZ Kp ensemble (${n} members with values`))).toBe(true);
    expect(prov(recorded, 'gfz-kp-ensemble')?.issuedAtBasis).toBe('published-header');
  });
});

describe('previous-run offsets (replay 2024-05-10)', () => {
  it('takes each slot from previous_day1 or previous_day2 according to the per-slot cutoff', () => {
    const store = new RawStore(join(RAW, 'replay-2024-05-10'));
    const raw = parseOpenMeteo(store.load('om-previous-runs')!, 'previous runs');
    if (!raw.ok) throw new Error('raw previous-runs capture unreadable');
    const points = JSON.parse(store.load('points')!.body) as { id: string }[];
    const loc = raw.value[points.findIndex((p) => p.id === 'on-0001')]!;
    const gem = may.sites.find((s) => s.id === 'on-0001')!.sky.scenarios.find((s) => s.id === 'gem')!;
    const offsets = previousDayOffsets(may.referenceNow, Date.parse(may.slotStart), may.slots, PREVIOUS_RUN_LAG_H, 2);
    expect(offsets).toContain(1);
    expect(offsets).toContain(2);
    let differs = 0;
    offsets.forEach((n, i) => {
      const hour = isoZ(Math.floor((Date.parse(may.slotStart) + i * SLOT_MS) / 3_600_000) * 3_600_000);
      const k = loc.times.indexOf(hour);
      const d1 = loc.series['cloud_cover_previous_day1_gem_seamless']![k];
      const d2 = loc.series['cloud_cover_previous_day2_gem_seamless']![k];
      expect(gem.total[i]).toBe(n === 1 ? d1 : d2);
      if (d1 !== d2) differs++;
    });
    expect(differs).toBeGreaterThan(0); // otherwise this test could not tell the two offsets apart
  });
});

describe('provenance origins', () => {
  it('replay: nothing presented as recorded or as a forecast except the archived run and watches', () => {
    const origins = Object.fromEntries(may.provenance.map((p) => [p.id, p.origin]));
    expect(origins).toMatchObject({
      'gfz-kp-observed': 'observed', 'clim-kp': 'observed', 'clim-sky': 'observed', 'om-ecmwf-run': 'archived-forecast',
      'om-gem-reconstructed': 'reconstructed', 'om-gfs-reconstructed': 'reconstructed', 'om-era5-observed': 'observed', aacgm: 'derived',
    });
    const recordedIds = may.provenance.filter((p) => p.origin === 'recorded').map((p) => p.id);
    expect(recordedIds).toEqual(['osm-sites']);
    expect(may.disclosure.some((d) => d.startsWith('Sites: access status'))).toBe(true);
  });

  it('recorded: live-captured inputs are recorded, history is observed, mlat is derived', () => {
    for (const p of recorded.provenance) {
      const expected = p.id.startsWith('clim-') ? 'observed' : p.id === 'aacgm' ? 'derived' : 'recorded';
      expect(`${p.id}:${p.origin}`).toBe(`${p.id}:${expected}`);
    }
  });
});
