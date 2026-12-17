import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CACHE_FORMAT, CATALOG_STORE, DB_NAME, DB_VERSION, EPG_STORE, PLAYLIST_STORE, SEARCH_INDEX_STORE,
} from '../services/idb-schema';
import { CATALOG_CHUNK_SIZE, storedCatalogBytes, wholeCatalogBytes } from '../services/catalog-chunks';
import { setFileCacheBase } from '../services/file-cache';
import { IdbSearchCacheReader } from './search-cache-reader';
import { decodeFileJson, encodeFileJson } from './index-files';

const BASE = `http://127.0.0.1:1/f/${'a'.repeat(32)}/`;
const TIMEOUT = 5000;
const KEY = 'acc|vod_all';

let files: Map<string, string>;
let failPuts = false;
let unreachable = false;

function fakeFetch(input: string, init?: { method?: string; body?: string }): Promise<Response> {
  if (unreachable) return Promise.reject(new TypeError('Failed to fetch'));
  const url = new URL(input);
  const name = url.pathname.slice(new URL(BASE).pathname.length);
  const method = init?.method ?? 'GET';
  if (method === 'PUT') {
    if (failPuts) return Promise.resolve(new Response('', { status: 507 }));
    files.set(name, init!.body!);
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  if (method === 'DELETE') {
    const prefix = url.searchParams.get('prefix') ?? '';
    const keep = url.searchParams.get('keep') ?? '';
    for (const file of [...files.keys()]) {
      if (file.startsWith(prefix) && !(keep && file.startsWith(keep))) files.delete(file);
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  const body = files.get(name);
  return Promise.resolve(body === undefined ? new Response('', { status: 404 }) : new Response(body, { status: 200 }));
}

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      for (const store of [PLAYLIST_STORE, CATALOG_STORE, EPG_STORE, SEARCH_INDEX_STORE]) {
        request.result.createObjectStore(store, { keyPath: store === EPG_STORE ? 'url' : 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function stored(db: IDBDatabase, store: string): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result as Array<Record<string, unknown>>);
    request.onerror = () => reject(request.error);
  });
}

function movies(count: number, tag = 'a'): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({ accountId: 'acc', streamId: `${tag}${i}`, name: `Title ${i}` }));
}

function catalog(data: unknown[], timestamp = 5): Record<string, unknown> {
  return { key: KEY, format: CACHE_FORMAT.catalog, timestamp, data };
}

beforeEach(() => {
  files = new Map();
  failPuts = false;
  unreachable = false;
  vi.stubGlobal('fetch', fakeFetch);
  setFileCacheBase(BASE);
});

afterEach(() => {
  setFileCacheBase(null);
  vi.unstubAllGlobals();
});

describe('catalogs in the file store', () => {
  it('keeps the chunks as files and reads the whole list back', async () => {
    const factory = new IDBFactory();
    const db = await openDb(factory);
    const reader = new IdbSearchCacheReader(factory, IDBKeyRange);
    const list = movies(CATALOG_CHUNK_SIZE * 2 + 5);
    await reader.write(CATALOG_STORE, catalog(list), TIMEOUT);
    const records = await stored(db, CATALOG_STORE);
    expect(records).toHaveLength(4);
    expect(records.filter(record => 'items' in record)).toEqual([]);
    expect(files.size).toBe(3);
    expect((await reader.read({ store: CATALOG_STORE, key: KEY }, TIMEOUT))?.data).toEqual(list);
    db.close();
  });

  it('drops the files of the write it replaced', async () => {
    const factory = new IDBFactory();
    const db = await openDb(factory);
    const reader = new IdbSearchCacheReader(factory, IDBKeyRange);
    await reader.write(CATALOG_STORE, catalog(movies(CATALOG_CHUNK_SIZE + 1)), TIMEOUT);
    const next = movies(CATALOG_CHUNK_SIZE + 1, 'b');
    await reader.write(CATALOG_STORE, catalog(next, 6), TIMEOUT);
    await vi.waitFor(() => expect(files.size).toBe(2));
    expect((await reader.read({ store: CATALOG_STORE, key: KEY }, TIMEOUT))?.data).toEqual(next);
    db.close();
  });

  it('stores the chunks in the database when the file store refuses them', async () => {
    failPuts = true;
    const factory = new IDBFactory();
    const db = await openDb(factory);
    const reader = new IdbSearchCacheReader(factory, IDBKeyRange);
    const list = movies(CATALOG_CHUNK_SIZE + 1);
    await reader.write(CATALOG_STORE, catalog(list), TIMEOUT);
    expect((await stored(db, CATALOG_STORE)).filter(record => 'items' in record)).toHaveLength(2);
    expect((await reader.read({ store: CATALOG_STORE, key: KEY }, TIMEOUT))?.data).toEqual(list);
    db.close();
  });

  it('reads a catalog whose files are gone as missing, and fails a read the store cannot answer', async () => {
    const factory = new IDBFactory();
    const db = await openDb(factory);
    const reader = new IdbSearchCacheReader(factory, IDBKeyRange);
    await reader.write(CATALOG_STORE, catalog(movies(CATALOG_CHUNK_SIZE + 1)), TIMEOUT);
    unreachable = true;
    await expect(reader.read({ store: CATALOG_STORE, key: KEY }, TIMEOUT)).rejects.toThrow('read_failed');
    unreachable = false;
    files.clear();
    expect(await reader.read({ store: CATALOG_STORE, key: KEY }, TIMEOUT)).toBeNull();
    db.close();
  });

  it('counts only the stand-in chunks against the browser quota', () => {
    const list = movies(CATALOG_CHUNK_SIZE * 3);
    expect(wholeCatalogBytes(list)).toBeLessThan(1000);
    expect(storedCatalogBytes(KEY, list)).toBeLessThan(1000);
    setFileCacheBase(null);
    expect(wholeCatalogBytes(list)).toBeGreaterThan(10000);
  });
});

describe('search indexes in the file store', () => {
  function index(): Record<string, unknown> {
    return {
      key: `${CATALOG_STORE}|${KEY}|5|v1`, sourceStore: CATALOG_STORE, sourceKey: KEY, sourceTimestamp: 5,
      format: 1, length: 2, fields: 1, text: 'x'.repeat(2000), ends: new Uint32Array([1000, 2000]),
      groups: new Uint16Array([3, 4]), groupNames: ['g1', 'g2'], byteSize: 1024, cacheCategory: 'search',
    };
  }

  it('keeps an index as a file, typed arrays included, behind a small stand-in', async () => {
    const factory = new IDBFactory();
    const db = await openDb(factory);
    const reader = new IdbSearchCacheReader(factory, IDBKeyRange);
    const value = index();
    await reader.write(SEARCH_INDEX_STORE, value, TIMEOUT);
    const [stub] = await stored(db, SEARCH_INDEX_STORE);
    expect(stub).toMatchObject({ key: value.key, byteSize: 1024, cacheCategory: 'search' });
    expect(stub.text).toBeUndefined();
    expect(stub.ends).toBeUndefined();
    const read = await reader.read({ store: SEARCH_INDEX_STORE, key: value.key as string }, TIMEOUT);
    expect(read?.text).toBe(value.text);
    expect(read?.ends).toEqual(value.ends);
    expect(read?.ends).toBeInstanceOf(Uint32Array);
    expect(read?.groups).toBeInstanceOf(Uint16Array);
    expect(read?.groupNames).toEqual(['g1', 'g2']);
    expect(read?.file).toBeUndefined();
    db.close();
  });

  it('round-trips typed arrays through a file', () => {
    const value = { a: new Float64Array([1.5, -2]), b: new Int32Array(new Uint8Array(12).buffer, 4, 2), c: [1, 'x'] };
    const decoded = decodeFileJson(encodeFileJson(value)) as typeof value;
    expect(decoded.a).toEqual(value.a);
    expect(decoded.b).toBeInstanceOf(Int32Array);
    expect(Array.from(decoded.b)).toEqual([0, 0]);
    expect(decoded.c).toEqual([1, 'x']);
  });
});
