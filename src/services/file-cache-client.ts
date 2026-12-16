// Fork: opens the bundled service's file store over Luna and keeps the call
// open as a subscription, which holds the service up while the app runs.

import { CONFIG } from '../config';
import { FILE_STORE_OPEN_METHOD } from '../../shared/file-store';
import { isLunaAvailable, lunaRequest, type LunaResponse } from './luna';
import { setFileCacheBase } from './file-cache';
import { configureAppWorkerFileCache } from '../workers/app-worker-client';
import { createLogger } from '../utils/logger';

const log = createLogger('FileCache');
const STORE_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/f\/[0-9a-f]{32}\/$/;
const OPEN_TIMEOUT_MS = 10000;

interface OpenResponse extends LunaResponse {
  url?: unknown;
}

let opened = false;

function settle(url: string | null): void {
  setFileCacheBase(url);
  configureAppWorkerFileCache(url);
}

export function openFileCache(): void {
  if (opened) return;
  opened = true;
  if (!isLunaAvailable()) {
    setFileCacheBase(null);
    return;
  }
  let answered = false;
  const timer = setTimeout(() => {
    if (answered) return;
    answered = true;
    log.warn('File store not opened', 'event=filecache.open.failed', 'reason=timeout');
    settle(null);
  }, OPEN_TIMEOUT_MS);
  lunaRequest<OpenResponse>(`luna://${CONFIG.SERVICE_ID}`, {
    method: FILE_STORE_OPEN_METHOD,
    subscribe: true,
    onSuccess: (response) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      const url = typeof response.url === 'string' && STORE_URL.test(response.url) ? response.url : null;
      if (url) log.info('File store opened', 'event=filecache.open.ok');
      else log.warn('File store not opened', 'event=filecache.open.failed', 'reason=invalid');
      settle(url);
    },
    onFailure: (response) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      log.warn('File store not opened', 'event=filecache.open.failed', `reason=${String(response.errorCode ?? 'unknown')}`);
      settle(null);
    },
  });
}
