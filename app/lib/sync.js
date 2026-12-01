// Тексты и правила «Сохранить онлайн» (docs/sync-plan.md §4.1, §4.7, §5).
//
// Здесь нет DOM, IndexedDB и сети: строки проверяются в node --test, а
// сетевой вызов живёт в sync-net.js — единственном файле app/ с fetch.

export const SYNC_BLOB_LIMIT = 8388608;

export const P1_TEXT = 'Копии на сервере нет. Отправить зашифрованный файл?';

export const P2_TEXT =
  'Копия на сервере уже совпадает с этой. Отправлять нечего.';

export const P4_TEXT = [
  'Не удалось проверить сервер.',
  'Копия не отправлена. Данные на этом устройстве не изменены.',
].join('\n\n');

export const P6_TEXT =
  'Копия на сервере появилась или изменилась, пока вы решали. ' +
  'Ничего не перезаписано.';

export const P7_TEXT = 'Сервер не подтвердил доступ к ячейке. Копия не отправлена.';

export const OVERSIZE_TEXT = 'Файл больше 8 МиБ; сервер такой не примет.';

export const NETWORK_TEXT =
  'Сервер недоступен. Копия на устройстве не изменилась.';

export const CARD_NEW = Object.freeze({
  title: 'Код сохранения',
  label: 'Код сохранения (26 символов):',
  paragraphs: Object.freeze([
    'Эти 26 символов — единственный способ открыть копию с другого ' +
      'устройства. Сфотографируйте или перепишите и положите туда, где ' +
      'храните документы. Без кода копию не открыть никому, включая нас.',
    'Вместе с мастер-паролем код указывает на копию на сервере. Позже ' +
      'его можно открыть в настройках: «Код сохранения» → «Показать».',
    'Держите код отдельно от пароля: на бумаге, в другом менеджере ' +
      'паролей или в файле. В самом хранилище кода нет.',
    'Если код потерян, копию на сервере не найти даже с мастер-паролем.',
    'Браузер может удалить данные сайта. Приложение просит браузер не делать ' +
      'этого, когда браузер умеет; браузер может отказать. На iPhone добавьте ' +
      'приложение на экран «Домой»: Safari удаляет данные сайта, не ' +
      'добавленного туда, после 7 дней без открытия. Очистка данных сайта ' +
      'удаляет и хранилище, и код. Записанный отдельно код переживёт очистку.',
  ]),
});

export const CARD_SHOW = Object.freeze({
  title: 'Код сохранения',
  paragraphs: Object.freeze([
    'Кто увидел код и знает мастер-пароль, тот найдёт копию на сервере. ' +
      'Записанный отдельно код нужен, если данные браузера удалят.',
  ]),
});

export const CARD_MISSING =
  'Код не сохранён на этом устройстве. Введите его из своей записи или создайте новый.';

// 26 символов → группы по четыре, как в записи кода (§4.1). Дефисы только для
// чтения; в настройках лежат 26 символов без них.
export function groupSyncCode(code) {
  const clean = String(code ?? '')
    .replace(/[\s-]/g, '')
    .toUpperCase();
  return clean.replace(/(.{4})(?=.)/g, '$1-');
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

// Время по часам устройства, без Intl: человек видит своё время.
export function localStamp(value) {
  if (typeof value !== 'string' || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-` +
    `${pad2(date.getDate())} ${pad2(date.getHours())}:` +
    `${pad2(date.getMinutes())}`
  );
}

export function uploadState(settings = {}) {
  const at = settings['sync.lastUploadAt'];
  const bytes = settings['sync.lastUploadBytes'];
  const stamp = localStamp(at);
  if (!stamp) return { saved: false, text: 'не сохранено' };
  const size =
    Number.isInteger(bytes) && bytes >= 0 ? `, ${bytes} байт` : '';
  return { saved: true, text: `сохранено ${stamp}${size}` };
}

export function persistenceState(settings = {}) {
  const value = settings['sync.persisted'];
  if (value === 'granted') {
    return { code: value, text: 'браузер обещал хранить данные' };
  }
  if (value === 'denied') {
    return {
      code: value,
      text: 'браузер отказал: данные могут исчезнуть при нехватке места или очистке',
    };
  }
  if (value === 'unsupported') {
    return {
      code: value,
      text: 'браузер не умеет помечать хранилище постоянным',
    };
  }
  return { code: 'unknown', text: 'ещё не проверялось' };
}

export function persistenceValue(result) {
  if (result === true) return 'granted';
  if (result === false) return 'denied';
  return 'unsupported';
}

export function retryAfterSeconds(value) {
  const seconds = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(seconds) || seconds < 0) return 60;
  return seconds;
}

export function uploadErrorText(status, retryAfter) {
  switch (status) {
    case 400:
      return 'Внутренняя ошибка кода сохранения. Копия не отправлена.';
    case 401:
    case 409:
      return 'Внутренняя ошибка запроса. Копия не отправлена.';
    case 404:
      return P7_TEXT;
    case 412:
      return P6_TEXT;
    case 413:
      return OVERSIZE_TEXT;
    case 429:
      return (
        'Слишком много сохранений. Повторите через ' +
        `${retryAfterSeconds(retryAfter)} с.`
      );
    case 507:
      return 'На сервере нет места для новой копии.';
    default:
      return NETWORK_TEXT;
  }
}

// ETag сервера — SHA-256 тела в кавычках; сравниваем без кавычек и W/.
export function etagHash(value) {
  return String(value ?? '')
    .replace(/^W\//, '')
    .replace(/^"|"$/g, '')
    .toLowerCase();
}

export function sameEtag(etag, bodyHash) {
  return etagHash(etag) === String(bodyHash ?? '').toLowerCase();
}

export function hashPrefix(etag) {
  const hash = etagHash(etag);
  return hash === '' ? '—' : hash.slice(0, 8);
}

export function overwriteText({ lastModified, size, etag, lastUploadAt } = {}) {
  const date = localStamp(lastModified) ?? 'неизвестна';
  const bytes = Number.isInteger(size) && size >= 0 ? `${size} байт` : 'неизвестен';
  const serverAt = Date.parse(lastModified);
  const localAt = Date.parse(lastUploadAt);

  // Первая заливка с этого устройства (или метаданные очищены): слова про
  // «старше последней заливки» были бы неправдой, откат сравнивать не с чем.
  if (!Number.isFinite(localAt)) {
    return `На сервере уже есть копия от ${date}. Перезаписать её своей?`;
  }

  const parts = [
    'На сервере уже есть копия.',
    `Дата: ${date}. Размер: ${bytes}. Отпечаток: ${hashPrefix(etag)}.\n` +
      'Она отличается от копии на этом устройстве.',
  ];
  if (Number.isFinite(serverAt)) {
    if (serverAt > localAt) parts.push('Копия на сервере новее.');
    else if (serverAt < localAt) {
      parts.push('Копия на сервере старше последней заливки. Возможен откат.');
    }
  }
  parts.push(
    'Перезаписать её копией с этого устройства? Записи, сделанные на ' +
      'другом устройстве после этой даты, пропадут.',
  );
  return parts.join('\n\n');
}

export function savedText({ at, size, etag } = {}) {
  const stamp = localStamp(at) ?? 'неизвестна';
  const bytes = Number.isInteger(size) && size >= 0 ? `${size} байт` : 'неизвестен';
  return [
    'Копия сохранена.',
    `Дата: ${stamp}. Размер: ${bytes}. Отпечаток: ${hashPrefix(etag)}.\n` +
      'Код сохранения не показывается: вы записали его отдельно.',
  ].join('\n\n');
}

export function persistenceWarning(value) {
  const reason =
    value === 'denied'
      ? 'Браузер отказался считать хранилище постоянным.'
      : 'Этот браузер не умеет помечать хранилище постоянным.';
  return [
    'Браузер может удалить данные сайта: когда ему не хватает места или вы ' +
      'давно не открывали приложение.',
    reason,
    'На iPhone Safari удаляет данные сайта, не добавленного на экран ' +
      '«Домой», после 7 дней без открытия. Добавьте приложение на экран ' +
      '«Домой» и открывайте его хотя бы раз в неделю.',
    'Очистка данных сайта в настройках браузера удаляет и хранилище, и код ' +
      'сохранения. Записанный отдельно код — единственное, что это переживёт.',
  ].join('\n\n');
}
