// HTTP-сервис синхронизации: PUT/GET/HEAD/DELETE /v1/blob
// (docs/sync-plan.md §5, §6, §7.5).
//
// id приходит только заголовком X-Kluchiki-Id, token — только
// Authorization: Bearer. В пути и query их нет, в журнал они не пишутся.
//
// Ответ 404 одинаков для «ячейки нет» и «чужой token»: тело и заголовки
// строятся одной функцией, чтобы байты совпадали.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { BlobCorruptError, BlobStore, tokenMatches } from './blob-store.js';
import { RateLimiter } from './rate-limit.js';

export const DEFAULT_LIMITS = Object.freeze({
  maxBlobBytes: 8388608,
  maxBlobs: 1000,
  putPerHour: 10,
  putPerDay: 30,
  getPerHour: 60,
  requestsPerMinutePerIp: 120,
  maxConcurrentUploads: 4,
});

export const ROUTE = '/v1/blob';
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MINUTE_MS = 60 * 1000;

// Источники, которым разрешён браузерный запрос: боевой сайт Ключиков,
// GitHub Pages Опоры и предпросмотр на машине разработчика (8084 — Опора,
// 8085 — `node scripts/serve.mjs` Ключиков; localhost и 127.0.0.1 — разные
// источники, нужны оба). Порта 8080 здесь нет и не было: предпросмотр
// Ключиков всегда на 8085, а 8080 на машине занят другим проектом.
export const CORS_ORIGINS = new Set([
  'https://kluchiki.testersoulja.space',
  'https://testsoulja.github.io',
  'http://localhost:8084',
  'http://localhost:8085',
  'http://127.0.0.1:8084',
  'http://127.0.0.1:8085',
]);

const ERROR_BODIES = {
  400: '{"error":"bad id"}',
  401: '{"error":"unauthorized"}',
  404: '{"error":"not found"}',
  409: '{"error":"exists"}',
  412: '{"error":"precondition failed"}',
  413: '{"error":"too large"}',
  429: '{"error":"rate limited"}',
  507: '{"error":"no space"}',
  503: '{"error":"busy"}',
  500: '{"error":"internal"}',
};

class TooLargeError extends Error {}

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !CORS_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, HEAD, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Authorization, Content-Type, X-Kluchiki-Id, If-Match, If-None-Match',
    'Access-Control-Expose-Headers': 'ETag, Last-Modified, Content-Length',
    'Access-Control-Max-Age': '600',
  };
}

function clientIp(req) {
  // Доверять X-Forwarded-For можно только потому, что сервис слушает
  // loopback: снаружи его закрывает Caddy, который и дописывает адрес.
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim() !== '') {
    const parts = forwarded.split(',').map((part) => part.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function bearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer ([A-Za-z0-9_-]+)$/.exec(header.trim());
  if (!match || !TOKEN_PATTERN.test(match[1])) return null;
  return match[1];
}

function headerValue(req, name) {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0];
  return typeof value === 'string' ? value.trim() : null;
}

function etagMatches(header, etag) {
  if (header === null) return false;
  const value = header.replace(/^W\//, '').replace(/^"|"$/g, '');
  return value === etag;
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData);
      reject(error);
    };

    function onData(chunk) {
      total += chunk.length;
      if (total > maxBytes) {
        fail(new TooLargeError('тело больше лимита'));
        req.resume(); // дослать остаток, чтобы ответ дошёл
        return;
      }
      chunks.push(chunk);
    }

    req.on('data', onData);
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', fail);
    req.on('aborted', () => fail(new Error('клиент оборвал запрос')));
  });
}

function createLogger(logFile) {
  if (!logFile) {
    return (line) => process.stdout.write(line);
  }
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  return (line) => fs.appendFileSync(logFile, line, 'utf8');
}

export function createSyncServer(options = {}) {
  const dir = options.dir;
  if (typeof dir !== 'string' || dir === '') {
    throw new TypeError('createSyncServer: нужен каталог хранения (dir)');
  }
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };
  const store = new BlobStore(dir);
  const limiter = new RateLimiter(options.now);
  const writeLog = createLogger(options.logFile ?? null);
  const locks = new Map();
  let inFlightUploads = 0;

  async function withLock(key, fn) {
    const previous = locks.get(key) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => gate);
    locks.set(key, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chained) locks.delete(key);
    }
  }

  async function handle(req, res) {
    const startedAt = Date.now();
    let status = 500;
    let bytes = 0;

    const base = corsHeaders(req);
    const send = (code, headers = {}, body = null) => {
      status = code;
      if (res.writableEnded) return;
      res.writeHead(code, { ...base, ...headers });
      if (body === null) {
        res.end();
      } else {
        res.end(body);
      }
    };
    const sendError = (code, extra = {}) => {
      const body = ERROR_BODIES[code] ?? ERROR_BODIES[500];
      send(
        code,
        {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          'X-Content-Type-Options': 'nosniff',
          ...extra,
        },
        body,
      );
    };

    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== ROUTE || url.search !== '') {
        sendError(404);
        return;
      }
      if (req.method === 'OPTIONS') {
        send(204, base);
        return;
      }
      if (!['GET', 'HEAD', 'PUT', 'DELETE'].includes(req.method)) {
        sendError(404);
        return;
      }

      const ipRetry = limiter.take(
        'ip',
        clientIp(req),
        limits.requestsPerMinutePerIp,
        MINUTE_MS,
      );
      if (ipRetry > 0) {
        sendError(429, { 'Retry-After': String(ipRetry) });
        return;
      }

      const id = headerValue(req, 'x-kluchiki-id');
      if (id === null || !ID_PATTERN.test(id)) {
        sendError(400);
        return;
      }
      const token = bearerToken(req);
      if (token === null) {
        sendError(401);
        return;
      }

      if (req.method === 'PUT') {
        const hourRetry = limiter.take('put-hour', id, limits.putPerHour, HOUR_MS);
        if (hourRetry > 0) {
          sendError(429, { 'Retry-After': String(hourRetry) });
          return;
        }
        const dayRetry = limiter.take('put-day', id, limits.putPerDay, DAY_MS);
        if (dayRetry > 0) {
          sendError(429, { 'Retry-After': String(dayRetry) });
          return;
        }

        const declared = headerValue(req, 'content-length');
        if (declared !== null && Number(declared) > limits.maxBlobBytes) {
          sendError(413);
          req.resume();
          return;
        }

        // Счётчик «в полёте»: тело буферизуется в памяти, поэтому число
        // одновременных загрузок ограничено. Слот освобождается по close
        // ответа, в том числе если клиент оборвал соединение.
        if (inFlightUploads >= limits.maxConcurrentUploads) {
          sendError(503, { 'Retry-After': '1' });
          return;
        }
        inFlightUploads += 1;
        res.once('close', () => {
          inFlightUploads -= 1;
        });

        await withLock(id, async () => {
          const existing = await store.stat(id);
          // Token проверяется до условий: иначе 412 на чужой id
          // подтвердил бы, что ячейка существует (§7.5).
          if (existing !== null && !tokenMatches(existing.tokenHash, token)) {
            sendError(404);
            return;
          }

          const ifMatch = headerValue(req, 'if-match');
          const ifNoneMatch = headerValue(req, 'if-none-match');
          let created;
          if (ifMatch !== null) {
            if (existing === null) {
              sendError(404);
              return;
            }
            if (!etagMatches(ifMatch, existing.etag)) {
              sendError(412);
              return;
            }
            created = false;
          } else if (ifNoneMatch === '*') {
            if (existing !== null) {
              sendError(412);
              return;
            }
            created = true;
          } else {
            if (existing !== null) {
              sendError(409);
              return;
            }
            created = true;
          }

          if (created && (await store.count()) >= limits.maxBlobs) {
            sendError(507);
            return;
          }

          let payload;
          try {
            payload = await readBody(req, limits.maxBlobBytes);
          } catch (error) {
            if (error instanceof TooLargeError) {
              sendError(413);
              return;
            }
            throw error;
          }
          if (declared !== null && Number(declared) !== payload.length) {
            sendError(400);
            return;
          }

          const written = await store.put(id, token, payload);
          bytes = payload.length;
          send(created ? 201 : 200, {
            ETag: `"${written.etag}"`,
            'Content-Length': 0,
          });
        });
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        const readRetry = limiter.take('get-hour', id, limits.getPerHour, HOUR_MS);
        if (readRetry > 0) {
          sendError(429, { 'Retry-After': String(readRetry) });
          return;
        }
        const blob = await store.read(id);
        if (blob === null || !tokenMatches(blob.tokenHash, token)) {
          sendError(404);
          return;
        }
        bytes = blob.payload.length;
        send(200, {
          'Content-Type': 'application/vnd.kluchiki.vault',
          'Content-Length': blob.payload.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ETag: `"${blob.etag}"`,
          'Last-Modified': blob.mtime.toUTCString(),
        }, req.method === 'HEAD' ? null : blob.payload);
        return;
      }

      // DELETE
      await withLock(id, async () => {
        const existing = await store.stat(id);
        if (existing === null || !tokenMatches(existing.tokenHash, token)) {
          sendError(404);
          return;
        }
        await store.remove(id);
        send(204);
      });
    } catch (error) {
      if (error instanceof BlobCorruptError) {
        sendError(500);
      } else if (error?.code === 'ENOSPC') {
        sendError(507);
      } else {
        sendError(500);
      }
    } finally {
      const duration = Date.now() - startedAt;
      writeLog(
        `${new Date().toISOString()} ${req.method ?? '-'} ${status} ${bytes} ${duration}ms\n`,
      );
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(ERROR_BODIES[500]);
      }
    });
  });
  server.requestTimeout = 30_000;
  server.store = store;
  server.ensureReady = () => store.init();
  return server;
}
