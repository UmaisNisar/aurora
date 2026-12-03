import { useEffect, useState } from 'react';
import { sectionInfo, type FetchFailure, type SectionId, type ServiceStatus } from '@aurora/bundle';
import { formatAge, formatTime } from '../lib/format.ts';
import { SECTIONS } from './schedule.ts';

const KIND_NAME = { space: 'Space weather', sky: 'Cloud forecasts', ens: 'Ensemble cloud forecast' } as const;
/** "Cloud forecasts", "Cloud forecasts, part 2", "Sky climatology (1 of 3)". */
export function sectionName(id: SectionId): string {
  const { kind, shard, year } = sectionInfo(id);
  return `${kind === 'clim' ? `Sky climatology (${year + 1} of 3)` : KIND_NAME[kind]}${shard ? `, part ${shard + 1}` : ''}`;
}
/** The sections the server reported, in schedule order (the server lists the ones its catalog uses). */
const reported = (s: ServiceStatus) => SECTIONS.filter((id) => id in s.sections);
const PROVIDER = (key: string) => (key.startsWith('swpc') ? 'NOAA SWPC' : key.startsWith('gfz') ? 'GFZ' : key.startsWith('om') ? 'Open-Meteo' : 'a provider');

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Only what the panel reads, checked at the trust boundary. Unknown section ids are ignored. */
export function parseStatus(v: unknown): ServiceStatus | null {
  if (!isObj(v) || v.schema !== 1 || typeof v.now !== 'string' || !isObj(v.sections)) return null;
  const sections = v.sections;
  const ok = SECTIONS.filter((s) => s in sections).every((s) => {
    const x = sections[s];
    return x === null || (isObj(x) && (x.fetchedAt === null || typeof x.fetchedAt === 'string') && Array.isArray(x.failures) &&
      x.failures.every((f) => isObj(f) && typeof f.key === 'string' && typeof f.reason === 'string' && typeof f.at === 'string'));
  });
  return ok ? (v as unknown as ServiceStatus) : null;
}

/** One plain-words line per section, e.g. "Cloud forecasts: last fetched 9:40 PM (12 min ago). No recent failures." */
export function statusLines(s: ServiceStatus, timeZone: string): string[] {
  const nowMs = Date.parse(s.now);
  const lines = reported(s).map((id) => {
    const sec = s.sections[id];
    if (!sec || !sec.fetchedAt) return `${sectionName(id)}: not fetched yet.`;
    const age = formatAge((nowMs - Date.parse(sec.fetchedAt)) / 60_000);
    const fails = sec.failures.map((f: FetchFailure) => `${PROVIDER(f.key)} (${f.key}): ${f.reason} at ${formatTime(f.at, timeZone)}`);
    return `${sectionName(id)}: last fetched ${formatTime(sec.fetchedAt, timeZone)} (${age}). ${fails.length ? `Failed in that run: ${fails.join('; ')}.` : 'No failures in that run.'}`;
  });
  lines.push(s.routing === 'ors' ? 'Road drive times: available on the server.' : 'Road drive times: not available on the server.');
  return lines;
}

/**
 * The live status line. A copy served from the phone's cache can mean no network or a failing server,
 * so it only says "Offline" when the browser reports no network; otherwise the neutral wording.
 */
export function liveLine(fromCache: boolean, online: boolean, time: string): string {
  if (!fromCache) return `Live · data from ${time}`;
  return online ? `Can't update · data from ${time}` : `Offline — data from ${time}`;
}

export type StatusLoad = { status: 'idle' | 'loading' | 'error' } | { status: 'ready'; value: ServiceStatus };

/**
 * GET /v1/status once each time `open` turns true, never on a timer: the server's KV store allows only
 * 1,000 list calls a day.
 */
export function useServiceStatus(open: boolean): StatusLoad {
  const [load, setLoad] = useState<StatusLoad>({ status: 'idle' });
  useEffect(() => {
    if (!open) return;
    setLoad({ status: 'loading' });
    const ac = new AbortController();
    fetch('/v1/status', { signal: ac.signal, headers: { Accept: 'application/json' } })
      .then(async (res) => {
        const s = res.ok ? parseStatus(await res.json()) : null;
        setLoad(s ? { status: 'ready', value: s } : { status: 'error' });
      })
      .catch(() => !ac.signal.aborted && setLoad({ status: 'error' }));
    return () => ac.abort();
  }, [open]);
  return open ? load : { status: 'idle' };
}
