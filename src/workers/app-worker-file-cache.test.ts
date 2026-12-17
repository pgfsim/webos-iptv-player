import { afterEach, describe, expect, it, vi } from 'vitest';
import { setFileCacheBase } from '../services/file-cache';
import { runAppWorkerTask, terminateAppWorker } from './app-worker-client';

class FakeWorker {
  static posted: Array<Record<string, unknown>> = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  postMessage(message: Record<string, unknown>): void {
    FakeWorker.posted.push(message);
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  terminate(): void {}
}

afterEach(() => {
  terminateAppWorker('test');
  setFileCacheBase(null);
  FakeWorker.posted = [];
  vi.unstubAllGlobals();
});

describe('app worker file store', () => {
  // Fork: an idle worker is replaced, and the new one must still find the files.
  it('tells every new worker the file store before its first task', () => {
    vi.stubGlobal('document', { baseURI: 'http://host/app/index.html' });
    vi.stubGlobal('Worker', FakeWorker);
    const url = `http://127.0.0.1:1/f/${'c'.repeat(32)}/`;
    setFileCacheBase(url);
    void runAppWorkerTask('cache.release-held', { token: 't1' }).catch(() => undefined);
    terminateAppWorker('idle');
    void runAppWorkerTask('cache.release-held', { token: 't2' }).catch(() => undefined);
    expect(FakeWorker.posted.map(message => [message.task, message.payload])).toEqual([
      ['cache.file-store', { url }],
      ['cache.release-held', { token: 't1' }],
      ['cache.file-store', { url }],
      ['cache.release-held', { token: 't2' }],
    ]);
  });
});
