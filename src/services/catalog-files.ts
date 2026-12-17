// Fork: a whole catalog's chunks as files in the service's file store. The
// database keeps the header and one small stand-in per chunk, so every check
// on the chunk records still holds; reads swap the stand-ins for the files.

import {
  CATALOG_CHUNK_SIZE, catalogChunk, isChunkedCatalog, isFileChunk, newCatalogWriteId,
} from './catalog-chunks';
import {
  eachLimited, fileCacheActive, fileCacheSettled, fileKey, getCacheFile, pruneCacheFiles, putCacheFile,
} from './file-cache';
import { createLogger } from '../utils/logger';

const log = createLogger('FileCache');
const PARALLEL = 4;

type RecordValue = Record<string, unknown>;

function prefix(key: string): string {
  return `c.${fileKey(key)}.`;
}

function chunkName(key: string, writeId: string, index: number): string {
  return `${prefix(key)}${writeId}.${String(index)}`;
}

/**
 * Writes a whole catalog's chunks as files, before the database write that
 * points at them. Null when the catalog is not chunked or the store is not
 * there, and the chunks then go in the database as before.
 */
export async function storeCatalogFiles(record: RecordValue): Promise<string | null> {
  // A write before the store opens goes to the database: only reads wait for it.
  if (!isChunkedCatalog(record) || !fileCacheActive()) return null;
  const key = record.key as string;
  const data = record.data as unknown[];
  const writeId = newCatalogWriteId();
  const starts: number[] = [];
  for (let i = 0; i < data.length; i += CATALOG_CHUNK_SIZE) starts.push(i);
  try {
    await eachLimited(starts, PARALLEL, (start, index) => putCacheFile(
      chunkName(key, writeId, index),
      JSON.stringify(catalogChunk(key, index, record.timestamp, writeId, data.slice(start, start + CATALOG_CHUNK_SIZE))),
    ));
    return writeId;
  } catch (error) {
    log.warn('Catalog files not written', 'event=filecache.write.failed', 'kind=catalog', error);
    void dropCatalogWrite(key, writeId);
    return null;
  }
}

/** Once the database points at `writeId`, every older write of the catalog goes. */
export function keepCatalogWrite(key: string, writeId: string): Promise<void> {
  return pruneCacheFiles(prefix(key), `${prefix(key)}${writeId}.`);
}

/** The database write failed: its files go. */
export function dropCatalogWrite(key: string, writeId: string): Promise<void> {
  return pruneCacheFiles(`${prefix(key)}${writeId}.`);
}

export function dropAllCacheFiles(): Promise<void> {
  return pruneCacheFiles('');
}

/** A stand-in chunk replaced by its file; left as it is when the file is gone. Throws when the store cannot answer. */
export async function loadFileChunk(value: unknown): Promise<unknown> {
  if (!isFileChunk(value)) return value;
  const chunk = value as RecordValue;
  const [key, index] = chunk.key as [string, number];
  if (typeof key !== 'string' || typeof index !== 'number' || typeof chunk.writeId !== 'string') return value;
  await fileCacheSettled();
  const text = await getCacheFile(chunkName(key, chunk.writeId, index));
  if (text === null) return value;
  try {
    const stored = JSON.parse(text) as RecordValue;
    return stored && stored.writeId === chunk.writeId ? stored : value;
  } catch {
    return value;
  }
}

/** Every stand-in among a catalog's records replaced by its file. */
export async function loadFileChunks(records: unknown[]): Promise<unknown[]> {
  if (!records.some(isFileChunk)) return records;
  const loaded = records.slice();
  await eachLimited(loaded, PARALLEL, async (value, i) => {
    loaded[i] = await loadFileChunk(value);
  });
  return loaded;
}
