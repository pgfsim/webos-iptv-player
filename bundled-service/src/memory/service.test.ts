import { describe, expect, it } from 'vitest';
import type { AppMsg } from '../luna-reply';
import { registerMemoryStateService } from './service';

const MEMINFO = 'MemTotal:        1500000 kB\nMemFree:           20000 kB\nMemAvailable:     300000 kB\n';

function call(read: Parameters<typeof registerMemoryStateService>[2], sender = 'com.example.app') {
  const handlers: Record<string, (msg: AppMsg<object>) => void> = {};
  registerMemoryStateService({ register: (method, handler) => { handlers[method] = handler; } }, 'com.example.app', read);
  return new Promise<Record<string, unknown>>((resolve) => {
    handlers.memoryState({ sender, respond: (reply: unknown) => resolve(reply as Record<string, unknown>) } as AppMsg<object>);
  });
}

describe('memoryState', () => {
  it('answers the app with the available and total memory', async () => {
    const reply = await call((_path, done) => done(null, MEMINFO));
    expect(reply).toEqual({ returnValue: true, availableKb: 300000, totalKb: 1500000 });
  });

  it('fails when meminfo cannot be read or parsed', async () => {
    expect(await call((_path, done) => done(new Error('nope')))).toMatchObject({ returnValue: false, errorCode: 'unavailable' });
    expect(await call((_path, done) => done(null, 'MemTotal: 1 kB\n'))).toMatchObject({ returnValue: false });
  });

  it('denies another caller', async () => {
    const reply = await call((_path, done) => done(null, MEMINFO), 'com.example.other');
    expect(reply).toMatchObject({ returnValue: false, errorCode: 'denied' });
  });
});
