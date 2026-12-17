import { CACHE_FORMAT } from './idb-schema';
import { isPackedCatalog, packCatalog, unpackCatalog } from './catalog-cache-codec';
import { serializedBytes } from '../utils/serialized-bytes';
import { fileCacheActive } from './file-cache';

export const CATALOG_CHUNK_SIZE = 4000;

type RecordValue = Record<string, unknown>;

export function wholeCatalogKey(key: unknown): key is string {
  return typeof key === 'string' && (key.endsWith('|vod_all') || key.endsWith('|series_all'));
}

// Compound keys cannot collide with any of the catalog's string keys.
export function catalogChunkRange(key: string, ranges: typeof IDBKeyRange): IDBKeyRange {
  return ranges.bound([key, -1], [key, Infinity]);
}

export function catalogChunkMeta<T extends object>(meta: T, record: RecordValue) {
  if (!wholeCatalogKey(record.key)) return meta;
  const count = typeof record.chunkCount === 'number' ? record.chunkCount
    : Array.isArray(record.data) ? Math.ceil(record.data.length / CATALOG_CHUNK_SIZE) : 0;
  if (count < 2) return meta;
  return { ...meta, chunkCount: count };
}

/** A chunk record as stored: its items packed by column. */
export function catalogChunk(key: string, index: number, timestamp: unknown, writeId: string, items: unknown[]): RecordValue {
  // Fork: each chunk stored by column, so a large catalog fits the quota.
  return { key: [key, index], format: CACHE_FORMAT.catalog, timestamp, writeId, items: packCatalog(items) };
}

/** Fork: a chunk whose items are in the service's file store under its write id. */
export function isFileChunk(value: unknown): boolean {
  return !!value && typeof value === 'object' && (value as RecordValue).file === 1;
}

/** A whole catalog splits into chunks only above one chunk's size. */
export function isChunkedCatalog(record: RecordValue): boolean {
  return wholeCatalogKey(record.key) && Array.isArray(record.data) && record.data.length > CATALOG_CHUNK_SIZE;
}

// The caller owns the transaction and must abort it if queuing a write throws.
// Fork: with `fileWriteId`, the chunks' items are already in the file store
// under it, and each chunk record only stands in for them.
export function putCatalogRecord(
  store: IDBObjectStore,
  record: RecordValue,
  ranges: typeof IDBKeyRange,
  fileWriteId?: string | null,
): IDBRequest<IDBValidKey> {
  const { key, data, timestamp } = record;
  if (!wholeCatalogKey(key)) return store.put(record);
  store.delete(catalogChunkRange(key, ranges));
  if (!Array.isArray(data) || data.length <= CATALOG_CHUNK_SIZE) return store.put(record);
  store.delete(key);
  // Two replacements can share a timestamp, even across the page and worker.
  const writeId = fileWriteId || newCatalogWriteId();
  let chunkCount = 0;
  for (let i = 0; i < data.length; i += CATALOG_CHUNK_SIZE) {
    store.put(fileWriteId
      ? { key: [key, chunkCount++], format: CACHE_FORMAT.catalog, timestamp, writeId, file: 1 }
      : catalogChunk(key, chunkCount++, timestamp, writeId, data.slice(i, i + CATALOG_CHUNK_SIZE)));
  }
  return store.put({
    ...record, key: [key, -1], data: null, writeId, chunkCount, itemCount: data.length, chunkSize: CATALOG_CHUNK_SIZE,
  });
}

export function newCatalogWriteId(): string {
  return crypto.getRandomValues(new Uint32Array(4)).join('-');
}

interface CatalogHeader extends RecordValue {
  timestamp: number;
  writeId: string;
  itemCount: number;
  chunkSize: number;
  chunkCount: number;
}

export function catalogHeader(key: string, value: unknown): CatalogHeader | null {
  const head = value as CatalogHeader | undefined;
  return head && head.format === CACHE_FORMAT.catalog && Array.isArray(head.key)
    && head.key[0] === key && head.key[1] === -1 && Number.isFinite(head.timestamp)
    && typeof head.writeId === 'string' && head.writeId.length > 0
    && Number.isSafeInteger(head.chunkSize) && head.chunkSize > 0
    && Number.isSafeInteger(head.itemCount) && head.itemCount > head.chunkSize
    && head.chunkCount === Math.ceil(head.itemCount / head.chunkSize) ? head : null;
}

export function catalogItems(key: string, head: CatalogHeader, index: number, value: unknown): unknown[] | null {
  const chunk = value as RecordValue | undefined;
  const items = chunk && chunk.format === CACHE_FORMAT.catalog && chunk.writeId === head.writeId
    && Array.isArray(chunk.key) && chunk.key[0] === key && chunk.key[1] === index
    && chunk.timestamp === head.timestamp ? chunkItems(chunk.items) : null;
  return items && items.length === Math.min(head.chunkSize, head.itemCount - index * head.chunkSize)
    ? items : null;
}

function chunkItems(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  return isPackedCatalog(value) ? unpackCatalog(value) : null;
}

/** Fork: the bytes a whole catalog's chunks take as stored, packed by column. */
export function storedCatalogBytes(key: unknown, data: unknown): number | null {
  if (!wholeCatalogKey(key) || !Array.isArray(data) || data.length <= CATALOG_CHUNK_SIZE) return null;
  return fileCacheActive() ? fileChunkBytes(data.length) : packedChunkBytes(data, key);
}

/** Fork: a whole list's stored bytes, as putCatalogRecord will write it. */
export function wholeCatalogBytes(data: unknown[]): number {
  if (data.length <= CATALOG_CHUNK_SIZE) return serializedBytes(data);
  return fileCacheActive() ? fileChunkBytes(data.length) : packedChunkBytes(data, '');
}

// Fork: with the file store, only the stand-in chunk records count.
const FILE_CHUNK_BYTES = 160;

function fileChunkBytes(length: number): number {
  return Math.ceil(length / CATALOG_CHUNK_SIZE) * FILE_CHUNK_BYTES;
}

// Each chunk as putCatalogRecord stores it, with a write id of the longest
// form and a timestamp of today's width.
function packedChunkBytes(data: unknown[], key: string): number {
  const writeId = '4294967295-4294967295-4294967295-4294967295';
  let bytes = 0;
  for (let i = 0, n = 0; i < data.length; i += CATALOG_CHUNK_SIZE, n++) {
    bytes += serializedBytes(catalogChunk(key, n, Date.now(), writeId, data.slice(i, i + CATALOG_CHUNK_SIZE)));
  }
  return bytes;
}

export function joinCatalogRecord(key: string, flat: RecordValue | undefined, chunks: unknown[]): RecordValue | null {
  if (flat) return flat.format === CACHE_FORMAT.catalog && Array.isArray(flat.data) && !chunks.length ? flat : null;
  const head = catalogHeader(key, chunks[0]);
  if (!head || chunks.length !== head.chunkCount + 1) return null;
  const parts: unknown[][] = [];
  for (let i = 1; i < chunks.length; i++) {
    const items = catalogItems(key, head, i - 1, chunks[i]);
    if (!items) return null;
    parts.push(items);
  }
  const data = new Array<unknown>(head.itemCount);
  let offset = 0;
  for (const part of parts) {
    for (const item of part) data[offset++] = item;
  }
  const record: RecordValue = { ...head, key, data };
  delete record.writeId;
  delete record.chunkSize;
  delete record.chunkCount;
  delete record.itemCount;
  return record;
}
