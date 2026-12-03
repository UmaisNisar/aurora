import { describe, expect, it } from 'vitest';
import { MAX_ENTRIES, MAX_HEADER_BYTES, SNAPSHOT_MAGIC, decodeSnapshot, encodeSnapshot, readFrame, toRawSnapshot, type RawSnapshot, type RawSnapshotEntry } from './snapshot-codec.ts';
import type { Snapshot } from './snapshot.ts';

const enc = new TextEncoder();
const cat = (...parts: (string | Uint8Array)[]) => {
  const bs = parts.map((p) => (typeof p === 'string' ? enc.encode(p) : p));
  const out = new Uint8Array(bs.reduce((n, b) => n + b.byteLength, 0));
  let at = 0;
  for (const b of bs) {
    out.set(b, at);
    at += b.byteLength;
  }
  return out;
};
const entry = (key: string, body: Uint8Array | string, extra: Partial<RawSnapshotEntry> = {}): RawSnapshotEntry => ({
  key, url: `https://x.test/${key}`, requestBody: null, status: 200, retrievedAt: '2026-11-30T03:00:00Z', headers: { 'content-type': 'application/json' },
  body: typeof body === 'string' ? enc.encode(body) : body, ...extra,
});
const snap = (entries: RawSnapshotEntry[], section: RawSnapshot['section'] = 'sky'): RawSnapshot => ({
  section, fetchedAt: '2026-11-30T03:05:00Z', failures: [{ key: 'om-ensemble', reason: 'HTTP 503', at: '2026-11-30T03:05:00Z' }], entries,
});

// A ~3 MB body whose bytes cycle through every value (so it is not valid UTF-8 either).
const BIG = Uint8Array.from({ length: 3 * 1024 * 1024 + 7 }, (_, i) => (i * 31) & 0xff);
const TEXT = {
  utf8: 'Ω ö € 😀 snow at −5 °C',
  crlf: '{"a":1}\r\n{"b":"\\r\\n"}\r\n',
  empty: '',
  magic: `${SNAPSHOT_MAGIC}{"schema":2,"section":"sky","entries":[]}\n${SNAPSHOT_MAGIC}`,
};

/** A framed value with a hand-written header line and body bytes, for malformed cases. */
const framed = (header: unknown, body: Uint8Array | string = 'abc') => cat(SNAPSHOT_MAGIC, typeof header === 'string' ? header : JSON.stringify(header), '\n', body);
const goodHeader = (o: Record<string, unknown> = {}, e: Record<string, unknown> = {}) => ({
  schema: 2, section: 'space', fetchedAt: '2026-11-30T03:05:00Z', failures: [],
  entries: [{ key: 'k', url: 'u', requestBody: null, status: 200, retrievedAt: '2026-11-30T03:00:00Z', headers: {}, bytes: 3, ...e }], ...o,
});

describe('framed snapshot codec', () => {
  it('round-trips every body byte for byte, and re-encoding what was read gives identical bytes', () => {
    const s = snap([...Object.entries(TEXT).map(([k, t]) => entry(k, t)), entry('big', BIG), entry('form', '{}', { requestBody: 'latitude=44.3%2C45.1' })]);
    const bytes = encodeSnapshot(s);
    expect(new TextDecoder().decode(bytes.subarray(0, SNAPSHOT_MAGIC.length))).toBe(SNAPSHOT_MAGIC);
    const read = readFrame(bytes, 'sky')!;
    expect(read).toEqual(s);
    expect(read.entries.find((e) => e.key === 'big')!.body).toEqual(BIG);
    expect(encodeSnapshot(read)).toEqual(bytes);
  }, 30_000); // multi-MB bodies: ~2 s alone, over 5 s on a loaded machine

  it('decodes to the in-memory Snapshot with bodies as UTF-8 text', () => {
    const s = snap(Object.entries(TEXT).map(([k, t]) => entry(k, t)));
    const d = decodeSnapshot(encodeSnapshot(s), 'sky')!;
    expect(d.schema).toBe(1);
    expect(d.failures).toEqual(s.failures);
    expect(Object.fromEntries(d.entries.map((e) => [e.key, e.body]))).toEqual(TEXT);
    expect(d.entries[0]).toEqual({ ...entry('utf8', ''), body: TEXT.utf8 });
  });

  it('keeps invalid UTF-8 bytes exactly in the frame reader (they are only replaced when decoded on the phone)', () => {
    const odd = new Uint8Array([0xff, 0xfe, 0xc3, 0x0d, 0xe2, 0x82]);
    const bytes = encodeSnapshot(snap([entry('odd', odd), entry('after', 'ok')]));
    expect(readFrame(bytes, 'sky')!.entries.map((e) => e.body)).toEqual([odd, enc.encode('ok')]);
    expect(decodeSnapshot(bytes, 'sky')!.entries.map((e) => e.body)).toEqual([new TextDecoder().decode(odd), 'ok']);
  });

  it('reads the legacy plain-JSON format (schema 1), leading whitespace allowed', () => {
    const legacy: Snapshot = { schema: 1, section: 'space', fetchedAt: '2026-11-30T03:05:00Z', failures: [], entries: [{ ...entry('k', ''), body: TEXT.crlf }] };
    expect(decodeSnapshot(enc.encode(` \r\n\t${JSON.stringify(legacy)}`), 'space')).toEqual(legacy);
    expect(readFrame(enc.encode(JSON.stringify(legacy)), 'space')).toBeNull();
    expect(decodeSnapshot(encodeSnapshot(toRawSnapshot(legacy)), 'space')).toEqual(legacy);
  });

  it('accepts a header of exactly 64 KiB', () => {
    const base = JSON.stringify(goodHeader({ fetchedAt: '' })).length;
    expect(readFrame(framed(goodHeader({ fetchedAt: 'x'.repeat(MAX_HEADER_BYTES - base) })), 'space')).not.toBeNull();
  });

  it('refuses to encode what the phone would reject', () => {
    expect(() => encodeSnapshot(snap(Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => entry(`k${i}`, ''))))).toThrow();
    expect(() => encodeSnapshot({ ...snap([]), fetchedAt: 'x'.repeat(MAX_HEADER_BYTES) })).toThrow();
    expect(encodeSnapshot(snap(Array.from({ length: MAX_ENTRIES }, (_, i) => entry(`k${i}`, ''))))).toBeInstanceOf(Uint8Array);
  });

  const base = JSON.stringify(goodHeader({ fetchedAt: '' })).length;
  const legacyOk = { schema: 1, section: 'space', fetchedAt: 't', failures: [], entries: [] };
  const MALFORMED: [string, Uint8Array][] = [
    ['empty input', new Uint8Array(0)],
    ['garbage', enc.encode('<html>502 Bad Gateway</html>')],
    ['no magic', cat(JSON.stringify(goodHeader()), '\n', 'abc')],
    ['another version of the magic', cat('AURORA-SNAPSHOT/3\n', JSON.stringify(goodHeader()), '\n', 'abc')],
    ['magic only', enc.encode(SNAPSHOT_MAGIC)],
    ['no newline after the header', cat(SNAPSHOT_MAGIC, JSON.stringify(goodHeader()))],
    ['header over 64 KiB', framed(goodHeader({ fetchedAt: 'x'.repeat(MAX_HEADER_BYTES - base + 1) }))],
    ['header not JSON', framed('{"schema":2,')],
    ['header not an object', framed('[2]')],
    ['schema 1 in a frame', framed(goodHeader({ schema: 1 }))],
    ['wrong section', framed(goodHeader({ section: 'sky' }))],
    ['fetchedAt not a string', framed(goodHeader({ fetchedAt: 5 }))],
    ['failures malformed', framed(goodHeader({ failures: [{ key: 'k', at: 't' }] }))],
    ['entries not an array', framed(goodHeader({ entries: {} }))],
    ['more than 32 entries', framed(goodHeader({ entries: Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ({ ...goodHeader().entries[0], key: `k${i}`, bytes: 0 })) }), '')],
    ['duplicate keys', framed(goodHeader({ entries: [{ ...goodHeader().entries[0], bytes: 1 }, { ...goodHeader().entries[0], bytes: 2 }] }))],
    ['negative bytes', framed(goodHeader({}, { bytes: -1 }), '')],
    ['fractional bytes', framed(goodHeader({}, { bytes: 1.5 }))],
    ['bytes as a string', framed(goodHeader({}, { bytes: '3' }))],
    ['bytes missing', framed(goodHeader({}, { bytes: undefined }), '')],
    ['bytes past the safe integers', framed(goodHeader({}, { bytes: 2 ** 53 }))],
    ['trailing bytes', framed(goodHeader(), 'abcd')],
    ['truncated body', framed(goodHeader(), 'ab')],
    ['status not a number', framed(goodHeader({}, { status: '200' }))],
    ['headers not an object', framed(goodHeader({}, { headers: [] }))],
    ['key not a string', framed(goodHeader({}, { key: 1 }))],
    ['url missing', framed(goodHeader({}, { url: undefined }))],
    ['retrievedAt missing', framed(goodHeader({}, { retrievedAt: null }))],
    ['requestBody not a string or null', framed(goodHeader({}, { requestBody: 7 }))],
    ['legacy with the wrong schema', enc.encode(JSON.stringify({ ...legacyOk, schema: 2 }))],
    ['legacy for another section', enc.encode(JSON.stringify({ ...legacyOk, section: 'sky' }))],
    ['legacy entry without a body', enc.encode(JSON.stringify({ ...legacyOk, entries: [{ ...goodHeader().entries[0], bytes: undefined }] }))],
    ['legacy cut short', enc.encode(JSON.stringify(legacyOk).slice(0, -1))],
  ];
  it.each(MALFORMED)('rejects the whole section: %s', (_, bytes) => {
    expect(decodeSnapshot(bytes, 'space')).toBeNull();
    expect(readFrame(bytes, 'space')).toBeNull();
  });

  it('the well-formed controls for the malformed cases are accepted', () => {
    expect(readFrame(framed(goodHeader()), 'space')!.entries[0]!.body).toEqual(enc.encode('abc'));
    expect(decodeSnapshot(enc.encode(JSON.stringify(legacyOk)), 'space')).toEqual(legacyOk);
  });

  it('a well-formed snapshot for another section is null', () => {
    const bytes = encodeSnapshot(snap([entry('k', 'x')], 'sky'));
    expect(decodeSnapshot(bytes, 'space')).toBeNull();
    expect(readFrame(bytes, 'ens')).toBeNull();
  });
});
