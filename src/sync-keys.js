// Вывод ключей синхронизации: K, id и token (docs/sync-plan.md §3.4).
//
// Только WebCrypto и стандартные объекты: тот же код работает в браузере.
// Формулы не настраиваются — соль и info вшиты константами, иначе вектор
// §3.6 перестал бы что-либо доказывать.
//
//   K     = PBKDF2-HMAC-SHA256(UTF8(NFKC(пароль)), UTF8("kluchiki/sync/id.v1"), 600000, 32)
//   id    = base64url( HMAC-SHA256(K, S)[0..16] )                    — 22 символа
//   token = base64url( HMAC-SHA256(K, "kluchiki/sync/auth.v1" ‖ S) ) — 43 символа

import { assertBytes, concatBytes, toBase64url, utf8 } from './bytes.js';
import { pbkdf2Sha256, secretToBytes } from './kdf.js';

export const SYNC_ITERATIONS = 600000;
export const SYNC_ID_SALT = 'kluchiki/sync/id.v1';
export const SYNC_AUTH_INFO = 'kluchiki/sync/auth.v1';
export const SYNC_ID_BYTES = 16;
export const SYNC_S_BYTES = 16;
export const SYNC_TOKEN_BYTES = 32;
export const SYNC_ID_CHARS = 22;
export const SYNC_TOKEN_CHARS = 43;
export const SYNC_CODE_CHARS = 26;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export async function hmacSha256(keyBytes, dataBytes) {
  assertBytes(keyBytes, 'HMAC: ключ');
  assertBytes(dataBytes, 'HMAC: данные');
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    dataBytes,
  );
  return new Uint8Array(signature);
}

// K зависит только от пароля: S в KDF не входит (§3.4).
export async function deriveSyncK(password) {
  return pbkdf2Sha256(
    secretToBytes(password),
    utf8(SYNC_ID_SALT),
    SYNC_ITERATIONS,
    SYNC_TOKEN_BYTES,
  );
}

export async function deriveSyncId(kBytes, sBytes) {
  assertBytes(kBytes, 'id: K');
  if (!(sBytes instanceof Uint8Array) || sBytes.length !== SYNC_S_BYTES) {
    throw new TypeError(`id: S должен быть ${SYNC_S_BYTES} байт`);
  }
  const mac = await hmacSha256(kBytes, sBytes);
  return toBase64url(mac.subarray(0, SYNC_ID_BYTES));
}

export async function deriveSyncToken(kBytes, sBytes) {
  assertBytes(kBytes, 'token: K');
  if (!(sBytes instanceof Uint8Array) || sBytes.length !== SYNC_S_BYTES) {
    throw new TypeError(`token: S должен быть ${SYNC_S_BYTES} байт`);
  }
  const mac = await hmacSha256(
    kBytes,
    concatBytes(utf8(SYNC_AUTH_INFO), sBytes),
  );
  return toBase64url(mac);
}

// Один вызов на пару «пароль + код»: K считается один раз.
export async function deriveSyncKeys(password, sBytes) {
  if (!(sBytes instanceof Uint8Array) || sBytes.length !== SYNC_S_BYTES) {
    throw new TypeError(`deriveSyncKeys: S должен быть ${SYNC_S_BYTES} байт`);
  }
  const k = await deriveSyncK(password);
  const [id, token] = await Promise.all([
    deriveSyncId(k, sBytes),
    deriveSyncToken(k, sBytes),
  ]);
  return { k, id, token };
}

// S → 26 символов Crockford (§3.3): 128 бит, 5 бит на символ, хвост нулевой.
export function encodeSyncCode(sBytes) {
  assertBytes(sBytes, 'encodeSyncCode');
  if (sBytes.length !== SYNC_S_BYTES) {
    throw new TypeError(`encodeSyncCode: нужно ${SYNC_S_BYTES} байт`);
  }
  let out = '';
  let value = 0;
  let bits = 0;
  for (const byte of sBytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31];
  return out;
}

// Карта ввода: нижний регистр, дефисы и пробелы; I/L → 1, O → 0; U запрещён.
function normalizeSyncCode(text) {
  if (typeof text !== 'string') {
    throw new TypeError('decodeSyncCode: ожидалась строка');
  }
  const stripped = text.toUpperCase().replace(/[\s-]/g, '');
  if (stripped.includes('U')) {
    throw new Error('decodeSyncCode: символ U не входит в алфавит');
  }
  return stripped.replace(/[IL]/g, '1').replace(/O/g, '0');
}

export function decodeSyncCode(text) {
  const code = normalizeSyncCode(text);
  if (code.length !== SYNC_CODE_CHARS) {
    throw new Error(
      `decodeSyncCode: ожидалось ${SYNC_CODE_CHARS} символов, пришло ${code.length}`,
    );
  }
  const out = new Uint8Array(SYNC_S_BYTES);
  let value = 0;
  let bits = 0;
  let index = 0;
  for (const ch of code) {
    const digit = CROCKFORD.indexOf(ch);
    if (digit < 0) throw new Error(`decodeSyncCode: символ вне алфавита: ${ch}`);
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (value >>> bits) & 0xff;
      value &= (1 << bits) - 1;
    }
  }
  if (index !== out.length) throw new Error('decodeSyncCode: неверная длина');
  // 26 × 5 = 130 бит, из них 128 значащих: два хвостовых бита обязаны быть 0.
  if (bits > 0 && value !== 0) {
    throw new Error('decodeSyncCode: ненулевые хвостовые биты');
  }
  return out;
}
