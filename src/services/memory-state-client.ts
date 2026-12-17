// Fork: the TV's available memory, which only the bundled service may read.

import { CONFIG } from '../config';
import { MEMORY_STATE_METHOD } from '../../shared/memory-state';
import { isLunaAvailable, lunaRequest, type LunaResponse } from './luna';

const TIMEOUT_MS = 5000;

interface StateResponse extends LunaResponse {
  availableKb?: unknown;
}

/** Available memory in MiB, or null when the service can't tell. */
export function availableMemoryMb(): Promise<number | null> {
  if (!isLunaAvailable()) return Promise.resolve(null);
  return new Promise((resolve) => {
    let answered = false;
    const answer = (mb: number | null): void => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      resolve(mb);
    };
    const timer = setTimeout(() => answer(null), TIMEOUT_MS);
    lunaRequest<StateResponse>(`luna://${CONFIG.SERVICE_ID}`, {
      method: MEMORY_STATE_METHOD,
      onSuccess: (response) => {
        const kb = response.availableKb;
        answer(typeof kb === 'number' && isFinite(kb) && kb >= 0 ? Math.floor(kb / 1024) : null);
      },
      onFailure: () => answer(null),
    });
  });
}
