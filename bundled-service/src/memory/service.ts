/**
 * Fork: registers memoryState, which only the app may call: the TV's free
 * memory from /proc/meminfo, so the app warms Search only when it fits.
 */

import * as fs from 'fs';
import { appMethod, lunaFailure, type AppMsg, type LunaRegistry } from '../luna-reply';
import { createLogger } from '../logger';
import { MEMORY_STATE_METHOD, parseMemInfo } from '../shared/memory-state';

const log = createLogger('memory');

type ReadText = (path: string, done: (error: Error | null, text?: string) => void) => void;

const readProc: ReadText = (path, done) => {
  fs.readFile(path, 'utf8', (error, text) => done(error, text));
};

export function registerMemoryStateService(service: LunaRegistry<AppMsg<object>>, appId: string, read: ReadText = readProc): void {
  appMethod(service, appId, MEMORY_STATE_METHOD, log, (_payload, respond) => {
    read('/proc/meminfo', (error, text) => {
      const state = error || text === undefined ? null : parseMemInfo(text);
      if (!state) {
        log.warn('memoryState outcome=failed reason=' + (error ? 'read' : 'parse'));
        respond(lunaFailure('unavailable', 'Memory state unavailable'));
        return;
      }
      respond({ returnValue: true, availableKb: state.availableKb, totalKb: state.totalKb });
    });
  });
}
