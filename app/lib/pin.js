// Пинкод из 4 цифр: быстрый вход на этом устройстве.
//
// Пинкод — не слот файла kluchiki.vault и в файл не попадает: формат не
// меняется (docs/format.md §2.5). На устройстве в IndexedDB лежит запись
// {salt, iv, wrappedKey, attempts, createdAt, version}: ключ хранилища (MK)
// завёрнут ключом из пинкода. KEK — PBKDF2-HMAC-SHA256, 600 000 итераций,
// соль 16 байт; обёртка — AES-256-GCM; AAD — метка и идентификатор
// хранилища (id слота мастер-пароля).
//
// Идентификатор — id слота пароля, а не его соль и не ключ: смена
// мастер-пароля этот id сохраняет, поэтому обёртку не нужно пересобирать и
// пинкод продолжает работать. Добавление и удаление других слотов id тоже
// не меняет. Пинкод без слота пароля не создаётся: мастер-пароль остаётся
// обязательным путём входа.
//
// Здесь нет DOM и IndexedDB: те же функции проверяются в node --test.
// Честная граница: 4 цифры — 10 000 вариантов; локальный счётчик попыток
// обходит тот, у кого устройство. Это удобство, а не полная защита.

import { aesGcmEncrypt, aesGcmDecrypt, IV_BYTES, TAG_BYTES } from '../../src/aead.js';
import { pbkdf2Sha256 } from '../../src/kdf.js';
import {
  assertBytes,
  bytesEqual,
  concatBytes,
  fromBase64url,
  randomBytes,
  toBase64url,
  utf8,
} from '../../src/bytes.js';
import { MK_BYTES } from '../../src/slots.js';

export const PIN_LENGTH = 4;
export const PIN_VERSION = 1;
export const PIN_MAX_ATTEMPTS = 5;
export const PIN_ITERATIONS = 600000;
export const PIN_SALT_BYTES = 16;
export const PIN_WRAPPED_BYTES = MK_BYTES + TAG_BYTES;
export const PIN_AAD_LABEL = 'kluchiki-pin-v1';
export const PIN_SETTING_KEY = 'pin';

// Один и тот же текст в приложении, README и docs/pin.md. Менять только
// вместе с ними.
export const PIN_WARNING =
  'Пинкод — 4 цифры, это 10 000 вариантов. Его подбирают быстро, а ' +
  'локальную защиту обходит тот, у кого устройство. С пинкодом Kluchiki — ' +
  'заметки на пароле, а не хранилище паролей. Полная защита — мастер-пароль';

export const PIN_MESSAGES = Object.freeze({
  removed:
    'пинкод удалён из-за ошибок, введи пароль и добавь пинкод заново',
  noPasswordSlot:
    'пинкод не добавлен: в файле нет способа входа паролем, а без него ' +
    'мастер-пароль не проверить',
  wrongMaster: 'не удалось расшифровать: пароль не подходит или файл изменён',
  wrongCurrent: 'текущий пинкод не подошёл',
});

export class PinError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'PinError';
    this.code = code;
  }
}

// Отсортировано: сверка идёт с Object.keys(record).sort().
const RECORD_KEYS = ['attempts', 'createdAt', 'iv', 'salt', 'version', 'wrappedKey'];

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Ровно 4 цифры ASCII. Ни букв, ни пробелов, ни кодов из другого письма.
export function isPinText(text) {
  return typeof text === 'string' && /^[0-9]{4}$/.test(text);
}

export function assertPinText(text) {
  if (!isPinText(text)) {
    throw new TypeError(`пинкод: нужно ровно ${PIN_LENGTH} цифры 0–9`);
  }
  return text;
}

// Строка для поля: оставить только цифры и не длиннее четырёх.
export function filterPinDigits(text) {
  return String(text ?? '')
    .replace(/[^0-9]/g, '')
    .slice(0, PIN_LENGTH);
}

// Идентификатор хранилища для AAD: id слота мастер-пароля. Стабилен при
// смене мастер-пароля (id сохраняется) и при добавлении/удалении других
// слотов. Без слота пароля пинкод не создаётся.
export function pinVaultId(vault) {
  if (!vault || !Array.isArray(vault.slots) || vault.slots.length === 0) {
    throw new PinError('no-vault', 'пинкод: нет хранилища со слотами');
  }
  const slot = vault.slots.find((candidate) => candidate.kind === 'password');
  if (!slot || typeof slot.id !== 'string' || slot.id === '') {
    throw new PinError('no-password-slot', PIN_MESSAGES.noPasswordSlot);
  }
  return slot.id;
}

// AAD = метка + идентификатор хранилища. id слота уже уникален и
// закодирован base64url, поэтому дополнительное хеширование не нужно:
// границы строки однозначны.
export function pinAadBytes(vault) {
  return utf8(`${PIN_AAD_LABEL}:${pinVaultId(vault)}`);
}

export async function derivePinKek(pin, salt, iterations = PIN_ITERATIONS) {
  assertPinText(pin);
  assertBytes(salt, 'пинкод: соль');
  if (salt.length !== PIN_SALT_BYTES) {
    throw new Error(`пинкод: соль должна быть ${PIN_SALT_BYTES} байт`);
  }
  if (!Number.isSafeInteger(iterations) || iterations < 1) {
    throw new RangeError('пинкод: iterations должно быть целым > 0');
  }
  return pbkdf2Sha256(utf8(pin), salt, iterations, 32);
}

export function isPinRecord(record) {
  if (!isPlainObject(record)) return false;
  const keys = Object.keys(record).sort();
  if (keys.length !== RECORD_KEYS.length) return false;
  for (let i = 0; i < RECORD_KEYS.length; i++) {
    if (keys[i] !== RECORD_KEYS[i]) return false;
  }
  if (record.version !== PIN_VERSION) return false;
  if (!Number.isSafeInteger(record.attempts)) return false;
  if (record.attempts < 0 || record.attempts > PIN_MAX_ATTEMPTS) return false;
  if (typeof record.createdAt !== 'string' || record.createdAt === '') return false;
  if (typeof record.salt !== 'string') return false;
  if (typeof record.iv !== 'string') return false;
  if (typeof record.wrappedKey !== 'string') return false;
  try {
    if (fromBase64url(record.salt).length !== PIN_SALT_BYTES) return false;
    if (fromBase64url(record.iv).length !== IV_BYTES) return false;
    if (fromBase64url(record.wrappedKey).length !== PIN_WRAPPED_BYTES) return false;
  } catch {
    return false;
  }
  return true;
}

// Из настроек устройства: битая или чужая запись считается отсутствующей,
// иначе экран входа показывал бы пинкод, который не может сработать.
export function readPinRecord(value) {
  return isPinRecord(value) ? value : null;
}

export async function createPinRecord({
  pin,
  masterKey,
  vault,
  salt,
  iv,
  iterations = PIN_ITERATIONS,
  createdAt,
}) {
  assertPinText(pin);
  assertBytes(masterKey, 'пинкод: MK');
  if (masterKey.length !== MK_BYTES) {
    throw new RangeError(`пинкод: MK должен быть ${MK_BYTES} байт`);
  }
  const saltValue = salt === undefined ? randomBytes(PIN_SALT_BYTES) : Uint8Array.from(salt);
  const kek = await derivePinKek(pin, saltValue, iterations);
  let sealed;
  try {
    sealed = await aesGcmEncrypt(kek, masterKey, pinAadBytes(vault), iv);
  } finally {
    kek.fill(0);
  }
  const record = {
    salt: toBase64url(saltValue),
    iv: toBase64url(sealed.iv),
    wrappedKey: toBase64url(concatBytes(sealed.ct, sealed.tag)),
    attempts: 0,
    createdAt: createdAt ?? new Date().toISOString(),
    version: PIN_VERSION,
  };
  if (!isPinRecord(record)) throw new Error('пинкод: запись не прошла проверку');
  return record;
}

// Разворачивает MK. Неверный пинкод и подменённая запись неразличимы:
// оба — PinError('wrong') без подробностей. iterations — только для
// тестовых векторов; рабочие записи всегда PIN_ITERATIONS.
export async function unwrapPinRecord(
  record,
  pin,
  vault,
  { iterations = PIN_ITERATIONS } = {},
) {
  if (!isPinRecord(record)) throw new PinError('wrong', 'пинкод: запись повреждена');
  assertPinText(pin);
  const salt = fromBase64url(record.salt);
  const iv = fromBase64url(record.iv);
  const wrapped = fromBase64url(record.wrappedKey);
  const ct = wrapped.slice(0, MK_BYTES);
  const tag = wrapped.slice(MK_BYTES);
  const kek = await derivePinKek(pin, salt, iterations);
  let masterKey;
  try {
    masterKey = await aesGcmDecrypt(kek, iv, ct, tag, pinAadBytes(vault));
  } catch {
    throw new PinError('wrong', 'пинкод не подошёл');
  } finally {
    kek.fill(0);
  }
  if (masterKey.length !== MK_BYTES) {
    masterKey.fill(0);
    throw new PinError('wrong', 'пинкод: MK не 32 байта');
  }
  return masterKey;
}

// Счётчик: успех обнуляет; пятая ошибка подряд возвращает null — запись
// удаляется, и вход остаётся только мастер-паролем и другими слотами.
export function recordAfterPinAttempt(record, ok) {
  if (!isPinRecord(record)) return null;
  if (ok) return { ...record, attempts: 0 };
  const attempts = record.attempts + 1;
  if (attempts >= PIN_MAX_ATTEMPTS) return null;
  return { ...record, attempts };
}

export function pinAttemptsLeft(record) {
  if (!isPinRecord(record)) return 0;
  return Math.max(0, PIN_MAX_ATTEMPTS - record.attempts);
}

// Сверка «текущий пинкод» для смены: разворачивает MK и сравнивает с
// ключом открытой сессии. Возвращает true/false, ничего не пишет.
export async function verifyPin(vault, record, pin, masterKey) {
  let unwrapped;
  try {
    unwrapped = await unwrapPinRecord(record, pin, vault);
  } catch {
    return false;
  }
  const same = bytesEqual(unwrapped, masterKey);
  unwrapped.fill(0);
  return same;
}
