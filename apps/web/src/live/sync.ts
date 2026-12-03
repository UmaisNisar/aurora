import { decodeSnapshot, sectionInfo, type SectionId, type Snapshot } from '@aurora/bundle';

/** Set by the service worker (sw.js) when it answers from its cache because the network failed. */
export const FALLBACK_HEADER = 'x-aurora-fallback';

/** What one conditional request did to the section held in memory. */
export type SectionOutcome = 'new' | 'same' | 'missing' | 'failed';

export interface RefreshResult {
  /** A held snapshot was added, replaced or removed: the bundle must be rebuilt. */
  changed: boolean;
  /**
   * Space, or any sky or ens shard, was not refreshed on its latest attempt (this call or an earlier one): a network error,
   * any status other than 2xx/304/404, an unreadable body, or the service worker's cached copy. The
   * status line then says "Can't update" (or "Offline") instead of "Live". Climatology is a daily
   * baseline and does not count. A 404 counts as answered: the builder discloses the section as missing.
   */
  notUpdating: boolean;
  outcomes: Partial<Record<SectionId, SectionOutcome>>;
}

const isLiveInput = (s: SectionId) => sectionInfo(s).kind !== 'clim';

/** What the build worker does after a refresh: rebuild only when a held snapshot actually changed. */
export function nextStep(built: boolean, r: RefreshResult, held: number): 'unavailable' | 'unchanged' | 'build' {
  if (held === 0) return 'unavailable';
  return built && !r.changed ? 'unchanged' : 'build';
}

/**
 * Holds the latest snapshot per section and revalidates with If-None-Match. A failed request keeps the
 * last good snapshot (its entries keep their own retrievedAt, so they age honestly). A 404 means the
 * server has no snapshot for that section: it is dropped, and the builder discloses it as missing.
 */
export class LiveSync {
  private readonly held = new Map<SectionId, { etag: string | null; snapshot: Snapshot }>();
  /** Sections whose latest attempt did not get a fresh answer from the server. */
  private readonly unrefreshed = new Set<SectionId>();

  constructor(private readonly fetchFn: typeof fetch, private readonly base = '/v1/snapshot/') {}

  snapshots(): Snapshot[] {
    return [...this.held.values()].map((h) => h.snapshot);
  }

  async refresh(sections: readonly SectionId[]): Promise<RefreshResult> {
    const results = await Promise.all(sections.map((s) => this.one(s)));
    const outcomes: RefreshResult['outcomes'] = {};
    sections.forEach((s, i) => {
      outcomes[s] = results[i]!.outcome;
      if (results[i]!.fresh) this.unrefreshed.delete(s);
      else this.unrefreshed.add(s);
    });
    return {
      changed: results.some((r) => r.changed),
      notUpdating: [...this.unrefreshed].some(isLiveInput),
      outcomes,
    };
  }

  /** `fresh`: the server itself answered with a usable response (2xx, 304 or 404). */
  private async one(section: SectionId): Promise<{ outcome: SectionOutcome; changed: boolean; fresh: boolean }> {
    const prev = this.held.get(section) ?? null;
    let res: Response;
    try {
      // no-store: the page sets If-None-Match itself, so the HTTP cache must not answer for it.
      res = await this.fetchFn(this.base + section, { cache: 'no-store', headers: prev?.etag ? { 'If-None-Match': prev.etag, Accept: 'application/json' } : { Accept: 'application/json' } });
    } catch {
      return { outcome: 'failed', changed: false, fresh: false };
    }
    if (res.status === 304) return { outcome: 'same', changed: false, fresh: true };
    if (res.status === 404) {
      this.held.delete(section);
      return { outcome: 'missing', changed: prev !== null, fresh: true };
    }
    if (!res.ok) return { outcome: 'failed', changed: false, fresh: false };
    const fresh = res.headers.get(FALLBACK_HEADER) === null;
    const etag = res.headers.get('etag');
    if (prev && etag !== null && etag === prev.etag) return { outcome: 'same', changed: false, fresh };
    // Framed or legacy JSON, told apart by the bytes (never the content type), and checked at the trust boundary.
    let body: Snapshot | null;
    try {
      body = decodeSnapshot(new Uint8Array(await res.arrayBuffer()), section);
    } catch {
      return { outcome: 'failed', changed: false, fresh: false };
    }
    if (!body) return { outcome: 'failed', changed: false, fresh: false };
    if (prev && prev.snapshot.fetchedAt === body.fetchedAt) return { outcome: 'same', changed: false, fresh };
    this.held.set(section, { etag, snapshot: body });
    return { outcome: 'new', changed: true, fresh };
  }
}
