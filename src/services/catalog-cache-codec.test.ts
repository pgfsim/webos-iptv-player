import { describe, expect, it } from 'vitest';
import { isPackedCatalog, packCatalog, readCatalogData, unpackCatalog } from './catalog-cache-codec';
import { serializedBytes } from '../utils/serialized-bytes';
import { sameCatalogItems } from '../utils/catalog-items';
import {
  CATALOG_CHUNK_SIZE, joinCatalogRecord, putCatalogRecord, storedCatalogBytes, wholeCatalogBytes,
} from './catalog-chunks';
import { CACHE_FORMAT } from './idb-schema';

function movies(count: number): Array<Record<string, string | number>> {
  return Array.from({ length: count }, (_, i) => ({
    accountId: 'acc-1234567890abcd',
    streamId: String(100000 + i),
    name: `Film number ${i}`,
    poster: i % 7 === 0 ? '' : `https://image.tmdb.org/t/p/w600_and_h900_bestv2/poster${i}.jpg`,
    rating: String(i % 10),
    categoryId: String(i % 40),
    containerExtension: i % 3 ? 'mkv' : 'mp4',
    ...(i % 5 ? { addedAt: 1700000000000 + i } : {}),
    ...(i % 4 ? {} : { year: 1990 + (i % 30) }),
  }));
}

describe('catalog cache codec', () => {
  it('gives back the same items after packing', () => {
    const items = movies(500);
    const packed = packCatalog(items);
    expect(isPackedCatalog(packed)).toBe(true);
    const back = unpackCatalog(packed as never);
    expect(sameCatalogItems(back, items)).toBe(true);
    expect(back).toEqual(items);
  });

  it('stores a movie list in well under two thirds of its size', () => {
    const items = movies(5000);
    expect(serializedBytes(packCatalog(items))).toBeLessThan(serializedBytes(items) * 0.6);
  });

  it('keeps URLs that are not split, numbers in URL columns, and empty values', () => {
    const items = [
      { id: 'a', url: 'https://cdn.example.com/a/b/1.jpg' },
      { id: 'b', url: 7 },
      { id: 'c', url: 'short' },
      { id: 'd', url: 'https://cdn.example.com/a/b/' },
      { id: 'e' },
    ];
    expect(unpackCatalog(packCatalog(items) as never)).toEqual(items);
  });

  it('leaves lists it cannot pack as they are', () => {
    const nested = [{ id: '1', tags: ['x'] }, { id: '2', tags: [] }];
    expect(packCatalog(nested)).toBe(nested);
    const marker = { code: 'empty', retryAt: 1 };
    expect(packCatalog(marker)).toBe(marker);
    expect(packCatalog([{ id: '1' }])).toEqual([{ id: '1' }]);
    expect(readCatalogData(marker)).toBe(marker);
  });
});

describe('packed catalog chunks', () => {
  function capture(): { puts: Array<Record<string, unknown>>; store: IDBObjectStore } {
    const puts: Array<Record<string, unknown>> = [];
    const store = {
      put: (value: Record<string, unknown>) => { puts.push(value); return {} as IDBRequest<IDBValidKey>; },
      delete: () => ({}) as IDBRequest<undefined>,
    } as unknown as IDBObjectStore;
    return { puts, store };
  }
  const ranges = { bound: () => ({}) } as unknown as typeof IDBKeyRange;

  it('writes each chunk of a whole catalog packed and reads it back as items', () => {
    const list = movies(CATALOG_CHUNK_SIZE + 10);
    const { puts, store } = capture();
    putCatalogRecord(store, { key: 'a|vod_all', format: CACHE_FORMAT.catalog, timestamp: 5, data: list }, ranges);
    const head = puts[puts.length - 1];
    const chunks = puts.slice(0, -1);
    expect(chunks).toHaveLength(2);
    expect(chunks.every(chunk => isPackedCatalog(chunk.items))).toBe(true);
    const joined = joinCatalogRecord('a|vod_all', undefined, [head, ...chunks]);
    expect(joined?.data).toEqual(list);
  });

  it('still reads chunks stored as plain items', () => {
    const list = movies(CATALOG_CHUNK_SIZE + 1);
    const { puts, store } = capture();
    putCatalogRecord(store, { key: 'a|vod_all', format: CACHE_FORMAT.catalog, timestamp: 5, data: list }, ranges);
    const head = puts[puts.length - 1];
    const chunks = puts.slice(0, -1).map(chunk =>
      (isPackedCatalog(chunk.items) ? { ...chunk, items: unpackCatalog(chunk.items) } : chunk));
    expect(joinCatalogRecord('a|vod_all', undefined, [head, ...chunks])?.data).toEqual(list);
  });

  it('counts a whole catalog at its packed size', () => {
    const list = movies(CATALOG_CHUNK_SIZE * 3);
    expect(wholeCatalogBytes(list)).toBeLessThan(serializedBytes(list) * 0.6);
    // Only the key's own length differs.
    expect(Math.abs(storedCatalogBytes('a|vod_all', list)! - wholeCatalogBytes(list))).toBeLessThan(100);
    expect(storedCatalogBytes('a|vod_streams|1', list)).toBeNull();
    expect(wholeCatalogBytes(list.slice(0, 3))).toBe(serializedBytes(list.slice(0, 3)));
  });
});
