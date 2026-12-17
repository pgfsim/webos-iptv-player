// Fork: a search index as a file in the service's file store. The database
// keeps a small stand-in with the index's bookkeeping, so its accounting
// and replacement work as before; a read swaps the stand-in for the file.

import {
  fileCacheActive, fileCacheSettled, fileKey, getCacheFile, pruneCacheFiles, putCacheFile,
} from '../services/file-cache';
import { createLogger } from '../utils/logger';

const log = createLogger('FileCache');

type RecordValue = Record<string, unknown>;

const TYPED: Record<string, new (buffer: ArrayBuffer) => ArrayBufferView> = {
  Int8Array, Uint8Array, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array,
};
const TYPED_TAG = '$typed';
// Fields this long, and every array or object, live only in the file.
const MAX_STUB_STRING = 512;

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, Array.prototype.slice.call(bytes, i, i + 0x8000) as number[]);
  }
  return btoa(binary);
}

function fromBase64(text: string): ArrayBuffer {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** JSON that keeps typed arrays. */
export function encodeFileJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!ArrayBuffer.isView(item)) return item;
    const name = item.constructor.name;
    if (!TYPED[name]) return item;
    return { [TYPED_TAG]: name, b: base64(new Uint8Array(item.buffer, item.byteOffset, item.byteLength)) };
  });
}

export function decodeFileJson(text: string): unknown {
  return JSON.parse(text, (_key, item: unknown) => {
    if (!item || typeof item !== 'object') return item;
    const tagged = item as RecordValue;
    const Typed = typeof tagged[TYPED_TAG] === 'string' ? TYPED[tagged[TYPED_TAG] as string] : undefined;
    return Typed && typeof tagged.b === 'string' ? new Typed(fromBase64(tagged.b)) : item;
  });
}

function prefixOf(value: RecordValue): string | null {
  if (typeof value.sourceStore !== 'string' || typeof value.sourceKey !== 'string') return null;
  return `i.${fileKey(`${value.sourceStore}|${value.sourceKey}|`)}.`;
}

function isHeavy(value: unknown): boolean {
  return typeof value === 'string' ? value.length > MAX_STUB_STRING : !!value && typeof value === 'object';
}

/**
 * Writes an index as a file and answers the stand-in to store in its place;
 * null when the file store is not there or refused it.
 */
export async function storeIndexFile(value: RecordValue): Promise<RecordValue | null> {
  const prefix = prefixOf(value);
  if (!prefix || typeof value.key !== 'string' || !fileCacheActive()) return null;
  const name = `${prefix}${fileKey(value.key)}`;
  try {
    await putCacheFile(name, encodeFileJson(value));
  } catch (error) {
    log.warn('Index file not written', 'event=filecache.write.failed', 'kind=index', error);
    return null;
  }
  const stub: RecordValue = { file: name };
  for (const field of Object.keys(value)) if (!isHeavy(value[field])) stub[field] = value[field];
  return stub;
}

export function isIndexStub(value: unknown): value is RecordValue & { file: string } {
  return !!value && typeof value === 'object' && typeof (value as RecordValue).file === 'string';
}

/** Once the database holds the stand-in, the source's older index files go. */
export function keepIndexFile(stub: RecordValue): Promise<void> {
  const prefix = prefixOf(stub);
  return prefix && typeof stub.file === 'string' ? pruneCacheFiles(prefix, stub.file) : Promise.resolve();
}

export function dropIndexFile(stub: RecordValue): Promise<void> {
  return typeof stub.file === 'string' ? pruneCacheFiles(stub.file) : Promise.resolve();
}

/** The whole index for a stand-in; null when its file is gone. Throws when the store cannot answer. */
export async function loadIndexFile(stub: RecordValue & { file: string }): Promise<RecordValue | null> {
  await fileCacheSettled();
  const text = await getCacheFile(stub.file);
  if (text === null) return null;
  let stored: unknown;
  try {
    stored = decodeFileJson(text);
  } catch {
    return null;
  }
  if (!stored || typeof stored !== 'object' || (stored as RecordValue).key !== stub.key) return null;
  const record: RecordValue = { ...(stored as RecordValue) };
  for (const field of Object.keys(stub)) if (field !== 'file') record[field] = stub[field];
  return record;
}
