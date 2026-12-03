import { describe, expect, it } from 'vitest';
import { attributionText, boxAround, candidateName, distanceText, isMuted, parseIndex, parseTile, stopsForSite, tilesInView, type Candidate } from './candidates.ts';

const cand = (over: Partial<Candidate>): Candidate => ({
  id: 'node/1', name: null, kind: 'parking', lat: 44.5, lon: -80.2, site: 'on-0005', dSite: 2, rank: 1,
  access: 'public-parking-hours-unknown', closed: false, reason: 'Public parking, hours unknown', area: null, src: null, ...over,
});

const index = parseIndex({
  version: 'v1', licence: 'ODbL', attribution: ['(c) OpenStreetMap contributors'],
  tiles: [
    { tile: '44_-80', file: '44_-80.json', bbox: [-80, 44, -78, 46] },
    { tile: '44_-82', file: '44_-82.json', bbox: [-82, 44, -80, 46] },
    { tile: '42_-80', file: '42_-80.json', bbox: [-80, 42, -78, 44] },
    { tile: 'bad', file: '../secrets.json', bbox: [-80, 42, -78, 44] },
    { tile: 'short', file: '40_-80.json', bbox: [-80, 40, -78] },
  ],
})!;

describe('candidate index and tiles', () => {
  it('keeps only flat tile file names with a full bbox', () => {
    expect(index.tiles.map((t) => t.file)).toEqual(['44_-80.json', '44_-82.json', '42_-80.json']);
    expect(parseIndex({ tiles: [] })).toBeNull();
  });

  it('loads only the tiles that overlap the view', () => {
    expect(tilesInView(index, { west: -79.7, south: 44.2, east: -79.3, north: 44.8 })).toEqual(['44_-80.json']);
    // Straddling the -80 meridian: both tiles of the 44° row, not the 42° row.
    expect(tilesInView(index, { west: -80.3, south: 44.3, east: -79.9, north: 44.7 })).toEqual(['44_-80.json', '44_-82.json']);
    expect(tilesInView(index, { west: -77.9, south: 46.1, east: -77.5, north: 46.5 })).toEqual([]);
  });

  it('boxAround spans the radius on both axes, wider in longitude at 45°N', () => {
    const b = boxAround(45, -80, 26);
    expect(b.north - 45).toBeCloseTo(26 / 111.32, 5);
    expect(-80 - b.west).toBeGreaterThan(b.north - 45);
    expect(b.east + 80).toBeCloseTo(-80 - b.west, 9);
  });

  it('parses tiles defensively: bad rows dropped, unknown access stays unknown, missing closed counts as closed, unsafe links dropped', () => {
    const rows = parseTile({
      candidates: [
        { id: 'way/1', name: 'A', kind: 'slipway', lat: 44.1, lon: -80.1, site: 's', dSite: 1, rank: 1, access: 'public-parking-hours-unknown', closed: false, reason: 'r', area: null, src: 'https://www.openstreetmap.org/way/1' },
        { id: 'way/2', lat: 44.1, lon: -80.1, site: 's', rank: 2, access: 'open-all-night', src: 'javascript:alert(1)' },
        { id: 'way/3', lat: 'x', lon: -80.1, site: 's', rank: 3 },
      ],
    });
    expect(rows.map((r) => r.id)).toEqual(['way/1', 'way/2']);
    expect(rows[0]!.src).toBe('https://www.openstreetmap.org/way/1');
    expect(rows[1]).toMatchObject({ access: 'unknown', closed: true, src: null });
  });
});

describe('stops for a site', () => {
  it('never puts a likely-closed or permit stop first, and keeps rank order otherwise', () => {
    const list = [
      cand({ id: 'a', rank: 1, closed: true, access: 'check-park-rules' }),
      cand({ id: 'b', rank: 2, access: 'permit-required' }),
      cand({ id: 'c', rank: 4 }),
      cand({ id: 'd', rank: 3 }),
      cand({ id: 'x', rank: 1, site: 'other' }),
      cand({ id: 'c', rank: 4 }), // the same stop from a second tile
    ];
    expect(stopsForSite(list, 'on-0005').map((c) => c.id)).toEqual(['d', 'c', 'a', 'b']);
  });

  it("leaves out the site's own stop (at the forecast point), whatever its rank", () => {
    const list = [cand({ id: 'self', rank: 1, dSite: 0 }), cand({ id: 'near', rank: 2, dSite: 0.4 })];
    expect(stopsForSite(list, 'on-0005').map((c) => c.id)).toEqual(['near']);
  });

  it('greys closed, permit and unknown access, not plain public parking', () => {
    expect(isMuted(cand({}))).toBe(false);
    expect(isMuted(cand({ closed: true }))).toBe(true);
    expect(isMuted(cand({ access: 'permit-required' }))).toBe(true);
    expect(isMuted(cand({ access: 'unknown' }))).toBe(true);
  });

  it('names and distances are plain and coarse', () => {
    expect(candidateName(cand({ kind: 'slipway' }))).toBe('Unnamed boat launch');
    expect(candidateName(cand({ name: 'Bayview Park' }))).toBe('Bayview Park');
    expect(distanceText(0.3)).toBe('under 1 km away');
    expect(distanceText(7.6)).toBe('8 km away');
    expect(attributionText('(c) OpenStreetMap contributors')).toBe('© OpenStreetMap contributors');
  });
});
