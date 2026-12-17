import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { createFileStore, resolveCacheDir, type FileStore } from './server';
import { registerFileStoreService, type FileStoreMsg } from './service';

const stores: FileStore[] = [];
const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filestore-'));
  dirs.push(dir);
  return dir;
}

function open(store: FileStore): Promise<string> {
  stores.push(store);
  return new Promise((resolve, reject) => store.open((error, url) => (error ? reject(error) : resolve(url))));
}

function request(method: string, url: string, body?: string): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(parts).toString(), headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('file store', () => {
  it('writes, reads, and deletes a file', async () => {
    const dir = tempDir();
    const url = await open(createFileStore(dir, 'tok'));
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/f\/tok\/$/);
    expect((await request('PUT', url + 'c.a.1', '{"a":1}')).status).toBe(204);
    const read = await request('GET', url + 'c.a.1');
    expect(read.status).toBe(200);
    expect(read.body).toBe('{"a":1}');
    expect(read.headers['access-control-allow-origin']).toBe('*');
    expect((await request('DELETE', url + 'c.a.1')).status).toBe(204);
    expect((await request('GET', url + 'c.a.1')).status).toBe(404);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('refuses a caller without the token, and a bad name', async () => {
    const url = await open(createFileStore(tempDir(), 'tok'));
    const other = url.replace('/tok/', '/other/');
    expect((await request('PUT', other + 'c.a', 'x')).status).toBe(404);
    expect((await request('GET', url + '..%2Fx')).status).toBe(400);
    expect((await request('PUT', url + '.hidden', 'x')).status).toBe(400);
  });

  it('prunes a prefix but keeps the current write', async () => {
    const dir = tempDir();
    const url = await open(createFileStore(dir, 'tok'));
    for (const name of ['c.k.1.0', 'c.k.1.1', 'c.k.2.0', 'c.j.1.0']) await request('PUT', url + name, 'x');
    expect((await request('DELETE', url + '?prefix=c.k.&keep=c.k.2.')).status).toBe(204);
    expect(fs.readdirSync(dir).sort()).toEqual(['c.j.1.0', 'c.k.2.0']);
    await request('DELETE', url + '?prefix=');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('answers a preflight for a write', async () => {
    const url = await open(createFileStore(tempDir(), 'tok'));
    const reply = await request('OPTIONS', url + 'c.a');
    expect(reply.status).toBe(204);
    expect(reply.headers['access-control-allow-methods']).toContain('PUT');
  });

  it('finds the first writable directory', () => {
    const dir = tempDir();
    const file = path.join(dir, 'file');
    fs.writeFileSync(file, 'x');
    expect(resolveCacheDir([path.join(file, 'below'), path.join(dir, 'cache')])).toBe(path.join(dir, 'cache'));
  });
});

describe('openFileStore', () => {
  function service() {
    const handlers: Record<string, (msg: FileStoreMsg) => void> = {};
    const held: string[] = [];
    const completed: unknown[] = [];
    return {
      handlers, held, completed,
      register(method: string, handler: (msg: FileStoreMsg) => void) { handlers[method] = handler; },
      activityManager: {
        create(name: string, callback: (activity: unknown) => void) { held.push(name); callback({ activityId: 1 }); },
        complete(activity: unknown, callback: () => void) { completed.push(activity); callback(); },
      },
    };
  }

  function call(svc: ReturnType<typeof service>, sender: string, subscription: boolean) {
    const listeners: Record<string, () => void> = {};
    return new Promise<{ reply: Record<string, unknown>; cancel: () => void }>((resolve) => {
      svc.handlers.openFileStore({
        sender,
        isSubscription: subscription,
        on: (event: string, listener: () => void) => { listeners[event] = listener; },
        respond: (reply: unknown) => resolve({ reply: reply as Record<string, unknown>, cancel: () => listeners.cancel?.() }),
      });
    });
  }

  it('answers the app with the store and holds the service while subscribed', async () => {
    const svc = service();
    const store = createFileStore(tempDir(), 'tok');
    stores.push(store);
    registerFileStoreService(svc, 'com.example.app', store);
    const { reply, cancel } = await call(svc, 'com.example.app', true);
    expect(reply.returnValue).toBe(true);
    expect(String(reply.url)).toMatch(/\/f\/tok\/$/);
    expect(svc.held).toEqual(['fileStoreKeepAlive']);
    cancel();
    expect(svc.completed).toHaveLength(1);
  });

  it('denies another caller', async () => {
    const svc = service();
    registerFileStoreService(svc, 'com.example.app', createFileStore(tempDir(), 'tok'));
    const { reply } = await call(svc, 'com.example.other', false);
    expect(reply).toMatchObject({ returnValue: false, errorCode: 'denied' });
  });
});
