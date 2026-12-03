// Fetches and parses the ~1 MB OVATION grid off the main thread, and answers with the values near one point.
import { ovationNear, type OvationNear } from './ovation.ts';

export type OvationRequest = { lat: number; lon: number };
export type OvationReply = { ok: true; value: OvationNear } | { ok: false };

const scope = self as unknown as { postMessage(m: OvationReply): void; onmessage: ((e: MessageEvent<OvationRequest>) => void) | null };

scope.onmessage = (e) => {
  const { lat, lon } = e.data;
  fetch('/v1/ovation', { cache: 'no-store', headers: { Accept: 'application/json' } })
    .then((r) => (r.ok ? r.json() : null))
    .then((raw: unknown) => {
      const value = raw === null ? null : ovationNear(raw, lat, lon);
      scope.postMessage(value ? { ok: true, value } : { ok: false });
    })
    .catch(() => scope.postMessage({ ok: false }));
};
