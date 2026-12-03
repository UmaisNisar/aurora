// The service worker's push and notificationclick handlers, run in a fake worker scope (no browser can be sent a
// real push in a test). The template's build placeholders are filled the way vite.config.ts fills them.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

type Handler = (e: Record<string, unknown>) => void;

function loadWorker(clients: { url: string; focus: () => Promise<unknown>; navigate: (u: string) => Promise<unknown> }[] = []) {
  const handlers = new Map<string, Handler>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: 'https://aurora.test' },
    addEventListener: (type: string, h: Handler) => handlers.set(type, h),
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }) },
    clients: { matchAll: async () => clients, openWindow: async (u: string) => void opened.push(u), claim: async () => undefined },
    skipWaiting: async () => undefined,
  };
  const src = readFileSync(new URL('./sw.js', import.meta.url), 'utf8').replace('__AURORA_VERSION__', 'test').replace('__AURORA_SHELL__', '[]');
  new Function('self', 'caches', src)(self, {});
  const fire = async (type: string, e: Record<string, unknown>) => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({ ...e, waitUntil: (p: Promise<unknown>) => { done = p; } });
    await done;
  };
  return { fire, shown, opened };
}

const pushData = (v: unknown) => ({ json: () => (typeof v === 'string' ? JSON.parse(v) : v) });

describe('service worker push', () => {
  it('shows the declarative payload\'s title, body and tag', async () => {
    const w = loadWorker();
    await w.fire('push', { data: pushData({ web_push: 8030, notification: { title: 'Aurora: activity tonight', body: 'Activity is forecast to reach your threshold tonight. Open Aurora to check clouds.', navigate: '/', tag: '2026-11-29' } }) });
    expect(w.shown).toEqual([{ title: 'Aurora: activity tonight', options: expect.objectContaining({ body: 'Activity is forecast to reach your threshold tonight. Open Aurora to check clouds.', tag: '2026-11-29' }) }]);
  });
  it.each([['no data', null], ['not JSON', pushData('{oops')], ['no notification', pushData({ web_push: 8030 })]])('always shows a notification: %s', async (_n, data) => {
    const w = loadWorker();
    await w.fire('push', { data });
    expect(w.shown).toEqual([{ title: 'Aurora', options: expect.objectContaining({ body: 'Activity update. Open Aurora to check clouds.' }) }]);
  });
  it('a click focuses an open window at the main view, or opens one', async () => {
    const focus = vi.fn(async () => client);
    const navigate = vi.fn(async () => client);
    const client = { url: 'https://aurora.test/some/where', focus, navigate };
    const close = vi.fn();
    const withWindow = loadWorker([client]);
    await withWindow.fire('notificationclick', { notification: { close } });
    expect(close).toHaveBeenCalled();
    expect(focus).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('https://aurora.test/');
    const none = loadWorker([]);
    await none.fire('notificationclick', { notification: { close } });
    expect(none.opened).toEqual(['https://aurora.test/']);
  });
});
