/**
 * On-device storage that never throws. Private mode, blocked storage or a full quota leave the app
 * working for the session. Nothing stored here is ever sent over the network.
 */
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStore(): KeyValueStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Parses stored JSON and hands it to `parse` (which must validate it). Returns `fallback` on any failure. */
export function readJson<T>(key: string, parse: (raw: unknown) => T, fallback: T, store: KeyValueStore | null = defaultStore()): T {
  try {
    const s = store?.getItem(key);
    return s ? parse(JSON.parse(s)) : fallback;
  } catch {
    return fallback;
  }
}

/** true when the value was stored. */
export function writeJson(key: string, value: unknown, store: KeyValueStore | null = defaultStore()): boolean {
  try {
    if (!store) return false;
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
