// Восстановление копии с сервера: проверка ответа, расшифровка и тексты
// (docs/sync-plan.md §6). Здесь нет DOM, IndexedDB и сети: байты приходят из
// sync-net.js, а строки проверяются в node --test.

import { VERSION, readVault } from '../../src/vault.js';
import { sha256 } from '../../src/kdf.js';
import { toHex, utf8Decode } from '../../src/bytes.js';
import { unlockWith } from './repo.js';
import {
  etagHash,
  hashPrefix,
  localStamp,
  retryAfterSeconds,
} from './sync.js';
import { entriesCountLabel } from './search.js';

export const RESTORE_NETWORK = [
  'Не удалось проверить сервер.',
  'Копия не скачана. Ничего на этом устройстве не изменено.',
].join('\n\n');

export const RESTORE_NOT_FOUND = [
  'Копии с этим мастер-паролем и кодом сохранения на сервере нет.',
  'Если копия должна быть, проверьте код и пароль. Код — 26 символов; ' +
    'регистр, пробелы и дефисы значения не имеют, буквы I, L и O ' +
    'читаются как 1 и 0. Если пароль менялся без сети, копия могла ' +
    'остаться под прежним паролем.',
].join('\n\n');

export const RESTORE_BAD_CODE =
  'Код не подходит: нужно 26 символов. Регистр, пробелы и дефисы ' +
  'значения не имеют; буквы I, L и O читаются как 1 и 0.';

export const RESTORE_NEWER =
  'Копия сделана более новой версией приложения. Обновите приложение; ' +
  'ничего не изменено.';

export const RESTORE_CORRUPT =
  'Копия не открылась: пароль не подходит или файл повреждён. ' +
  'Ничего не изменено.';

export const RESTORE_INTERNAL =
  'Внутренняя ошибка запроса. Ничего не изменено.';

export const RESTORE_CREATE_WARNING =
  'Старая копия на сервере, если она есть, останется под другим кодом. ' +
  'Новый код её не найдёт. Удалить её можно только старым кодом и старым ' +
  'мастер-паролем.';

export function restoreErrorText(status, retryAfter) {
  switch (status) {
    case 404:
      return RESTORE_NOT_FOUND;
    case 429:
      return `Слишком много запросов. Повторите через ${retryAfterSeconds(
        retryAfter,
      )} с.`;
    case 503:
      return `Сервер занят. Повторите через ${retryAfterSeconds(retryAfter)} с.`;
    case 400:
    case 401:
    case 409:
    case 500:
    case 507:
      return RESTORE_INTERNAL;
    default:
      return RESTORE_NETWORK;
  }
}

function latestUpdated(entries) {
  let latest = null;
  for (const entry of entries) {
    const at = Date.parse(entry.updatedAt);
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest === null ? null : new Date(latest).toISOString();
}

function unsupportedVersion(message) {
  const match = /версия (\d+) не поддерживается/.exec(message);
  if (match) return Number(match[1]) > VERSION;
  return false;
}

// Открывает скачанные байты тем же мастер-паролем. Ничего не пишет:
// вызывающий решает, заменять ли локальный файл.
export async function checkCopy({
  bytes,
  etag = null,
  contentLength = null,
  lastModified = null,
  password,
} = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return { ok: false, text: RESTORE_CORRUPT };
  }
  if (
    Number.isInteger(contentLength) &&
    contentLength >= 0 &&
    contentLength !== bytes.length
  ) {
    return { ok: false, text: RESTORE_CORRUPT };
  }

  const hash = toHex(await sha256(bytes));
  const copyHash = etagHash(etag);
  if (copyHash !== '' && copyHash !== hash) {
    return { ok: false, text: RESTORE_CORRUPT };
  }

  let text;
  try {
    text = utf8Decode(bytes);
  } catch {
    return { ok: false, text: RESTORE_CORRUPT };
  }

  let vault;
  try {
    vault = readVault(text);
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    return {
      ok: false,
      text: unsupportedVersion(message) ? RESTORE_NEWER : RESTORE_CORRUPT,
    };
  }
  if (
    vault.version !== VERSION ||
    vault.slots.some((slot) => slot.version > VERSION)
  ) {
    return { ok: false, text: RESTORE_NEWER };
  }

  let opened;
  try {
    opened = await unlockWith(vault, { kind: 'password', secret: password });
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    return {
      ok: false,
      text: unsupportedVersion(message) ? RESTORE_NEWER : RESTORE_CORRUPT,
    };
  }

  return {
    ok: true,
    vault,
    text,
    opened,
    bytes: bytes.length,
    etag: copyHash,
    lastModified,
    entryCount: opened.entries.length,
    latestUpdatedAt: latestUpdated(opened.entries),
  };
}

// Единственная запись локального файла: store.writeVault делает её одной
// транзакцией, а сюда попадает только уже расшифрованная копия.
export async function writeCopy(store, copy) {
  if (!copy || copy.ok !== true || typeof copy.text !== 'string') {
    throw new Error('writeCopy: копия не проверена');
  }
  await store.writeVault(copy.text);
  return copy.text;
}

// Подтверждение перед записью (§6.4). Числа и даты — подстановки; слова
// не меняются в зависимости от копии.
export function foundCopyText({
  lastModified,
  bytes,
  etag,
  entryCount,
  latestUpdatedAt,
  localExists = false,
  localCount = null,
  lastUploadAt = null,
  lastUploadSeq = 0,
} = {}) {
  const date = localStamp(lastModified) ?? 'неизвестна';
  const latest = localStamp(latestUpdatedAt);
  const size = Number.isInteger(bytes) && bytes >= 0 ? `${bytes} байт` : 'неизвестен';
  const count = Number.isInteger(entryCount) && entryCount >= 0 ? entryCount : 0;

  if (localExists) {
    const lines = ['Заменить хранилище?'];
    lines.push(
      Number.isInteger(localCount) && localCount >= 0
        ? `На этом устройстве сейчас: ${entriesCountLabel(localCount)}.`
        : 'На этом устройстве сейчас есть хранилище, но открыть его этим ' +
            'паролем не удалось; число записей неизвестно.',
    );
    lines.push(
      count === 0
        ? 'В копии нет ни одной записи; хранилище станет пустым. ' +
            `Копия от ${date}, ${size}.`
        : `В копии на сервере: ${entriesCountLabel(count)}, от ${date}, ${size}.`,
    );

    const serverAt = Date.parse(lastModified);
    const localAt = Date.parse(lastUploadAt);
    if (
      Number.isFinite(serverAt) &&
      Number.isFinite(localAt) &&
      serverAt < localAt &&
      Number.isInteger(lastUploadSeq) &&
      lastUploadSeq > 0
    ) {
      lines.push(
        'Копия на сервере старше последней заливки с этого устройства. ' +
          'Записи, сделанные после неё, при замене пропадут. Это может быть ' +
          'откат серверной копии.',
      );
    }

    lines.push(
      'После замены останутся только записи из копии, остальные будут ' +
        'удалены. Стирать заранее ничего не нужно. Отменить нельзя.',
    );
    return lines.join('\n\n');
  }

  const lines = [
    'Найдена копия на сервере.',
    `С сервера: ${size}, записано ${date}, отпечаток ${hashPrefix(etag)}.`,
    `Записей: ${count}.${latest === null ? '' : ` Последняя изменена ${latest}.`}`,
    'Хранилище будет сохранено в этом браузере. Открывать его нужно ' +
      'мастер-паролем, которым создана копия; сам пароль не сохраняется.',
  ];
  return lines.join('\n\n');
}
