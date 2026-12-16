/**
 * Fork: the loopback file store for the app's large caches. Each file is
 * named by the app and written whole, through a temporary file and a
 * rename, so a reader never sees half of one. Only a caller holding the
 * token, which the app gets over Luna, may use it.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { mkdirRecursive } from '../compat';
import { createLogger } from '../logger';
import { FILE_STORE_ROUTE, isFileStoreName, isFileStorePrefix } from '../shared/file-store';

const log = createLogger('filestore');
const MAX_FILE_BYTES = 64 * 1024 * 1024;

export interface FileStore {
  /** Binds on first use; answers the store's base URL. */
  open(done: (error: Error | null, url: string) => void): void;
  close(): void;
  readonly dir: string;
}

export function resolveCacheDir(candidates: string[]): string | null {
  for (let i = 0; i < candidates.length; i++) {
    const dir = candidates[i];
    try {
      mkdirRecursive(dir);
      const probe = path.join(dir, '.probe');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return dir;
    } catch {
      log.info('cache dir candidate not writable: ' + dir);
    }
  }
  return null;
}

function cors(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  };
  if (extra) for (const key in extra) headers[key] = extra[key];
  return headers;
}

function query(search: string): Record<string, string> {
  const result: Record<string, string> = {};
  const parts = search.split('&');
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const at = parts[i].indexOf('=');
    const key = at < 0 ? parts[i] : parts[i].slice(0, at);
    try {
      result[decodeURIComponent(key)] = at < 0 ? '' : decodeURIComponent(parts[i].slice(at + 1));
    } catch {
      // A malformed pair is ignored.
    }
  }
  return result;
}

export function createFileStore(dir: string, token?: string): FileStore {
  const secret = token || randomBytes(16).toString('hex');
  let server: http.Server | null = null;
  let url = '';
  let waiting: Array<(error: Error | null, url: string) => void> = [];
  let tempCount = 0;

  function reply(res: http.ServerResponse, status: number, body?: string): void {
    res.writeHead(status, cors({ 'Content-Type': 'text/plain' }));
    res.end(body || '');
  }

  function get(name: string, res: http.ServerResponse): void {
    const file = path.join(dir, name);
    fs.stat(file, (error, stat) => {
      if (error || !stat.isFile()) {
        reply(res, 404);
        return;
      }
      res.writeHead(200, cors({ 'Content-Type': 'application/json', 'Content-Length': String(stat.size) }));
      const stream = fs.createReadStream(file);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    });
  }

  function put(name: string, req: http.IncomingMessage, res: http.ServerResponse): void {
    const temp = path.join(dir, '.tmp-' + String(process.pid) + '-' + String(++tempCount));
    const out = fs.createWriteStream(temp);
    let bytes = 0;
    let failed = false;
    const fail = (status: number): void => {
      if (failed) return;
      failed = true;
      out.destroy();
      fs.unlink(temp, () => { /* gone */ });
      reply(res, status);
    };
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_FILE_BYTES) {
        fail(413);
        req.destroy();
      }
    });
    req.on('aborted', () => fail(400));
    out.on('error', () => fail(507));
    out.on('finish', () => {
      if (failed) return;
      fs.rename(temp, path.join(dir, name), (error) => {
        if (error) {
          fs.unlink(temp, () => { /* gone */ });
          reply(res, 507);
          return;
        }
        reply(res, 204);
      });
    });
    req.pipe(out);
  }

  function remove(name: string, res: http.ServerResponse): void {
    fs.unlink(path.join(dir, name), (error) => {
      reply(res, error && error.code !== 'ENOENT' ? 500 : 204);
    });
  }

  function prune(prefix: string, keep: string, res: http.ServerResponse): void {
    fs.readdir(dir, (error, names) => {
      if (error) {
        reply(res, 500);
        return;
      }
      let removed = 0;
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (!isFileStoreName(name) || name.indexOf(prefix) !== 0) continue;
        if (keep && name.indexOf(keep) === 0) continue;
        try {
          fs.unlinkSync(path.join(dir, name));
          removed++;
        } catch {
          // Already gone.
        }
      }
      if (removed) log.info('pruned files=' + String(removed));
      reply(res, 204);
    });
  }

  function handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const raw = req.url || '';
    const at = raw.indexOf('?');
    const pathname = at < 0 ? raw : raw.slice(0, at);
    const base = FILE_STORE_ROUTE + secret + '/';
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors({
        'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Max-Age': '600',
      }));
      res.end();
      return;
    }
    if (pathname.indexOf(base) !== 0) {
      reply(res, 404);
      return;
    }
    const name = pathname.slice(base.length);
    if (!name && req.method === 'DELETE') {
      const params = query(at < 0 ? '' : raw.slice(at + 1));
      const prefix = params.prefix || '';
      const keep = params.keep || '';
      if (!isFileStorePrefix(prefix) || !isFileStorePrefix(keep)) reply(res, 400);
      else prune(prefix, keep, res);
      return;
    }
    if (!isFileStoreName(name)) {
      reply(res, 400);
      return;
    }
    if (req.method === 'GET') get(name, res);
    else if (req.method === 'PUT') put(name, req, res);
    else if (req.method === 'DELETE') remove(name, res);
    else reply(res, 405);
  }

  return {
    dir: dir,
    open(done) {
      if (url) {
        done(null, url);
        return;
      }
      waiting.push(done);
      if (server) return;
      const candidate = http.createServer(handle);
      server = candidate;
      const finish = (error: Error | null): void => {
        const callbacks = waiting;
        waiting = [];
        for (let i = 0; i < callbacks.length; i++) callbacks[i](error, url);
      };
      candidate.on('error', (error: Error) => {
        if (url) return;
        server = null;
        finish(error);
      });
      candidate.listen(0, '127.0.0.1', () => {
        const address = candidate.address() as { port: number };
        url = 'http://127.0.0.1:' + String(address.port) + FILE_STORE_ROUTE + secret + '/';
        log.info('file store ready port=' + String(address.port));
        finish(null);
      });
    },
    close() {
      if (server) server.close();
      server = null;
      url = '';
    },
  };
}
