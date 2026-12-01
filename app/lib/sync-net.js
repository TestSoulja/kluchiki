// Сеть синхронизации: единственное место в app/, где есть fetch и адрес
// сервера (решение 01.12.2026, docs/sync-plan.md §5, §7.5).
//
// id и token идут только заголовками, путь всегда /v1/blob: в URL нет ни
// id, ни token, ни query. Ответы не печатаются и не логируются: в них нет
// ни S, ни пароля, но тело — зашифрованное хранилище, и лишний след ему не
// нужен. Ошибка сети возвращается как status 0, а не исключением.

export const SYNC_ORIGIN = 'https://kluchiki-sync.testersoulja.space';
export const SYNC_BLOB_URL = `${SYNC_ORIGIN}/v1/blob`;
export const SYNC_CONTENT_TYPE = 'application/vnd.kluchiki.vault';

function header(response, name) {
  if (!response || !response.headers) return null;
  const value =
    typeof response.headers.get === 'function'
      ? response.headers.get(name)
      : response.headers[name];
  return typeof value === 'string' ? value : null;
}

function byteSize(value) {
  if (value === null || value === '') return null;
  const size = Number(value);
  return Number.isInteger(size) && size >= 0 ? size : null;
}

async function send({
  method,
  id,
  token,
  body,
  etag,
  fetchImpl,
  readBody = false,
}) {
  const headers = {
    'X-Kluchiki-Id': id,
    Authorization: `Bearer ${token}`,
  };
  if (method === 'PUT') {
    headers['Content-Type'] = SYNC_CONTENT_TYPE;
    if (etag === null || etag === undefined) {
      // Создание не должно лечь поверх чужого блоба (§5.3).
      headers['If-None-Match'] = '*';
    } else {
      // Перезапись не должна затереть копию, изменившуюся после HEAD.
      headers['If-Match'] = etag;
    }
  }
  const init = {
    method,
    headers,
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  };
  if (body !== undefined) init.body = body;
  const doFetch = fetchImpl ?? ((url, options) => fetch(url, options));
  let response;
  try {
    response = await doFetch(SYNC_BLOB_URL, init);
  } catch {
    const failed = {
      status: 0,
      etag: null,
      lastModified: null,
      size: null,
      retryAfter: null,
    };
    if (readBody) failed.bytes = null;
    return failed;
  }
  const result = {
    status: response.status,
    etag: header(response, 'etag'),
    lastModified: header(response, 'last-modified'),
    size: byteSize(header(response, 'content-length')),
    retryAfter: header(response, 'retry-after'),
  };
  if (readBody) {
    result.bytes = null;
    if (response.ok && typeof response.arrayBuffer === 'function') {
      try {
        result.bytes = new Uint8Array(await response.arrayBuffer());
      } catch {
        // Тело не прочиталось: статус 200 без байтов равносилен порче.
      }
    }
  }
  return result;
}

export function syncHead({ id, token, fetchImpl }) {
  return send({ method: 'HEAD', id, token, fetchImpl });
}

export function syncGet({ id, token, fetchImpl }) {
  return send({ method: 'GET', id, token, fetchImpl, readBody: true });
}

export function syncPut({ id, token, body, etag = null, fetchImpl }) {
  return send({ method: 'PUT', id, token, body, etag, fetchImpl });
}
