// Fork: the bundled service's file store, for caches too large for the
// TV's browser storage quota. The page opens it over Luna and tells the app
// worker its address; both then read and write it over loopback HTTP.

let base: string | null = null;
let settled = false;
let waiters: Array<() => void> = [];

const SETTLE_TIMEOUT_MS = 15000;

export function fileCacheActive(): boolean {
  return base !== null;
}

/** The store's address once settled (null for none); undefined before. */
export function fileCacheSettledUrl(): string | null | undefined {
  return settled ? base : undefined;
}

/** Records the store's address, or null when there is none. */
export function setFileCacheBase(url: string | null): void {
  base = url;
  settled = true;
  const callbacks = waiters;
  waiters = [];
  for (const callback of callbacks) callback();
}

/**
 * Resolves once the store was opened or refused, so a read of a record kept
 * as a file never races the open. Only such records exist where it opens.
 */
export function fileCacheSettled(): Promise<boolean> {
  if (settled) return Promise.resolve(base !== null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(), SETTLE_TIMEOUT_MS);
    const finish = (): void => {
      clearTimeout(timer);
      const index = waiters.indexOf(finish);
      if (index >= 0) waiters.splice(index, 1);
      resolve(base !== null);
    };
    waiters.push(finish);
  });
}

export class FileCacheError extends Error {
  constructor(readonly reason: string) {
    super(`File cache ${reason}`);
    this.name = 'FileCacheError';
  }
}

function url(name: string): string {
  if (base === null) throw new FileCacheError('unavailable');
  return base + name;
}

export async function putCacheFile(name: string, body: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url(name), { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body });
  } catch (error) {
    throw error instanceof FileCacheError ? error : new FileCacheError('unreachable');
  }
  if (!response.ok) throw new FileCacheError(`status_${String(response.status)}`);
}

/** A file's text, or null when it does not exist. Throws when the store cannot answer. */
export async function getCacheFile(name: string): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch(url(name));
  } catch (error) {
    throw error instanceof FileCacheError ? error : new FileCacheError('unreachable');
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new FileCacheError(`status_${String(response.status)}`);
  return response.text();
}

/** Deletes every file named with the prefix, except those named with `keep`. */
export async function pruneCacheFiles(prefix: string, keep = ''): Promise<void> {
  if (base === null) return;
  try {
    await fetch(`${base}?prefix=${encodeURIComponent(prefix)}&keep=${encodeURIComponent(keep)}`, { method: 'DELETE' });
  } catch {
    // The next write of the same record prunes again.
  }
}

// Two 32-bit FNV-1a hashes: a short, file-safe name for a cache key.
export function fileKey(key: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x5bd1e995) >>> 0;
  }
  return (`0000000${a.toString(16)}`).slice(-8) + (`0000000${b.toString(16)}`).slice(-8);
}

/** Runs the tasks a few at a time; rejects with the first failure. */
export async function eachLimited<T>(items: T[], limit: number, run: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      await run(items[index], index);
    }
  };
  const lanes: Promise<void>[] = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) lanes.push(lane());
  await Promise.all(lanes);
}
