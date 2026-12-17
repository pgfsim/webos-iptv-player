/**
 * Fork: registers openFileStore, which only the app may call. The app keeps
 * the call open as a subscription while it runs, and the service holds an
 * activity until every subscription is cancelled, so webOS does not stop it
 * between cache reads.
 */

import { appMethod, lunaFailure, type AppMsg, type LunaRegistry } from '../luna-reply';
import { createKeepAlive, type ActivityManagerLike } from '../keep-alive';
import { createLogger } from '../logger';
import { FILE_STORE_OPEN_METHOD } from '../shared/file-store';
import { createFileStore, resolveCacheDir, type FileStore } from './server';

const log = createLogger('filestore');

interface LunaService extends LunaRegistry<FileStoreMsg> {
  activityManager?: ActivityManagerLike;
}

export type FileStoreMsg = AppMsg<{ subscribe?: unknown }> & {
  isSubscription?: boolean;
  on?: (event: string, listener: () => void) => void;
};

export function registerFileStoreService(service: LunaService, appId: string, store?: FileStore | null): void {
  const keepAlive = createKeepAlive(() => service.activityManager, 'fileStoreKeepAlive', log);
  let files: FileStore | null | undefined = store;
  let subscribers = 0;

  appMethod(service, appId, FILE_STORE_OPEN_METHOD, log, (_payload, respond, msg) => {
    if (files === undefined) {
      const dir = resolveCacheDir(['/media/internal/iptv-cache']);
      files = dir ? createFileStore(dir) : null;
    }
    if (!files) {
      log.warn('openFileStore outcome=failed reason=no_dir');
      respond(lunaFailure('no_dir', 'No writable cache directory'));
      return;
    }
    const subscribed = !!(msg as FileStoreMsg).isSubscription;
    if (subscribed) {
      subscribers++;
      keepAlive.hold();
      const on = (msg as FileStoreMsg).on;
      if (typeof on === 'function') {
        on.call(msg, 'cancel', () => {
          subscribers = Math.max(0, subscribers - 1);
          if (!subscribers) keepAlive.release();
        });
      }
    }
    files.open((error, url) => {
      if (error) {
        log.warn('openFileStore outcome=failed reason=bind');
        respond(lunaFailure('bind_failed', 'File store unavailable'));
        return;
      }
      respond({ returnValue: true, url: url, subscribed: subscribed });
    });
  });
}
