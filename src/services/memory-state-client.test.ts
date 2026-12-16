import { beforeEach, describe, expect, it, vi } from 'vitest';

const luna = vi.hoisted(() => ({
  available: true,
  reply: null as null | { ok: boolean; body: Record<string, unknown> },
  calls: [] as Array<{ uri: string; method?: string }>,
}));

vi.mock('./luna', () => ({
  isLunaAvailable: () => luna.available,
  lunaRequest: (uri: string, options: { method?: string; onSuccess?: (r: unknown) => void; onFailure?: (r: unknown) => void }) => {
    luna.calls.push({ uri, method: options.method });
    const reply = luna.reply;
    if (reply) (reply.ok ? options.onSuccess : options.onFailure)?.({ returnValue: reply.ok, ...reply.body });
    return { cancel: () => undefined };
  },
}));

import { availableMemoryMb } from './memory-state-client';

describe('availableMemoryMb (fork)', () => {
  beforeEach(() => {
    luna.available = true;
    luna.reply = null;
    luna.calls = [];
  });

  it('asks the bundled service and answers in MiB', async () => {
    luna.reply = { ok: true, body: { availableKb: 300 * 1024 + 100, totalKb: 1 } };
    expect(await availableMemoryMb()).toBe(300);
    expect(luna.calls).toEqual([{ uri: expect.stringMatching(/^luna:\/\//), method: 'memoryState' }]);
  });

  it('answers null when the service fails, answers nonsense, or Luna is missing', async () => {
    luna.reply = { ok: false, body: {} };
    expect(await availableMemoryMb()).toBeNull();
    luna.reply = { ok: true, body: { availableKb: 'lots' } };
    expect(await availableMemoryMb()).toBeNull();
    luna.available = false;
    expect(await availableMemoryMb()).toBeNull();
  });

  it('answers null when the service never replies', async () => {
    vi.useFakeTimers();
    const pending = availableMemoryMb();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toBeNull();
    vi.useRealTimers();
  });
});
