// Файловое хранилище блобов синхронизации (docs/sync-plan.md §7.3).
//
// На диске нет ни id, ни token: имя файла — SHA-256(id) в hex, в заголовке
// лежит SHA-256(token). Заголовок 80 байт, дальше — ровно байты kluchiki.vault.
//
//   смещение 0   4   "KLK1"
//   смещение 4   1   версия 1
//   смещение 5   3   резерв, нули
//   смещение 8   32  SHA-256(token)
//   смещение 40  32  SHA-256(payload)
//   смещение 72  8   длина payload, uint64 BE
//   смещение 80  N   payload

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const BLOB_MAGIC = Buffer.from('KLK1', 'ascii');
export const BLOB_VERSION = 1;
export const BLOB_HEADER_BYTES = 80;

const MAGIC_OFFSET = 0;
const VERSION_OFFSET = 4;
const RESERVED_OFFSET = 5;
const TOKEN_HASH_OFFSET = 8;
const PAYLOAD_HASH_OFFSET = 40;
const LENGTH_OFFSET = 72;

export class BlobCorruptError extends Error {}

function sha256(data) {
  return createHash('sha256').update(data).digest();
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function tokenHash(token) {
  return sha256(Buffer.from(token, 'utf8'));
}

// Постоянное по времени сравнение: длины равны по построению (32 байта).
export function tokenMatches(expectedHash, token) {
  return timingSafeEqual(expectedHash, tokenHash(token));
}

async function syncDirectory(dir) {
  // На Linux каталог открывается и fsync-ается; на Windows это не нужно
  // и не всегда разрешено — ошибку доступа к каталогу здесь глотаем.
  let handle;
  try {
    handle = await fs.promises.open(dir, 'r');
    await handle.sync();
  } catch (error) {
    if (!['EISDIR', 'EPERM', 'EACCES', 'EBADF', 'EINVAL'].includes(error.code)) {
      throw error;
    }
  } finally {
    await handle?.close();
  }
}

function parseHeader(header, fileSize) {
  if (header.length !== BLOB_HEADER_BYTES) {
    throw new BlobCorruptError('заголовок короче 80 байт');
  }
  if (!header.subarray(MAGIC_OFFSET, MAGIC_OFFSET + 4).equals(BLOB_MAGIC)) {
    throw new BlobCorruptError('нет магии KLK1');
  }
  if (header[VERSION_OFFSET] !== BLOB_VERSION) {
    throw new BlobCorruptError('неизвестная версия блоба');
  }
  for (let i = RESERVED_OFFSET; i < TOKEN_HASH_OFFSET; i++) {
    if (header[i] !== 0) throw new BlobCorruptError('резерв не нулевой');
  }
  const payloadLength = Number(header.readBigUInt64BE(LENGTH_OFFSET));
  if (payloadLength < 0 || BLOB_HEADER_BYTES + payloadLength !== fileSize) {
    throw new BlobCorruptError('длина payload не совпала с размером файла');
  }
  return {
    tokenHash: header.subarray(TOKEN_HASH_OFFSET, TOKEN_HASH_OFFSET + 32),
    payloadHash: header.subarray(PAYLOAD_HASH_OFFSET, PAYLOAD_HASH_OFFSET + 32),
    payloadLength,
  };
}

export class BlobStore {
  constructor(dir) {
    if (typeof dir !== 'string' || dir === '') {
      throw new TypeError('BlobStore: нужен каталог хранения');
    }
    this.dir = dir;
    this.blobsDir = path.join(dir, 'blobs');
  }

  async init() {
    await fs.promises.mkdir(this.blobsDir, { recursive: true });
  }

  // Адрес файла в памяти; id на диск не попадает.
  pathFor(id) {
    const digest = sha256Hex(Buffer.from(id, 'utf8'));
    return {
      digest,
      file: path.join(this.blobsDir, digest.slice(0, 2), `${digest}.blob`),
    };
  }

  async stat(id) {
    const { file } = this.pathFor(id);
    let handle;
    try {
      handle = await fs.promises.open(file, 'r');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    try {
      const info = await handle.stat();
      const header = Buffer.alloc(BLOB_HEADER_BYTES);
      const { bytesRead } = await handle.read(header, 0, BLOB_HEADER_BYTES, 0);
      if (bytesRead !== BLOB_HEADER_BYTES) {
        throw new BlobCorruptError('файл короче заголовка');
      }
      const parsed = parseHeader(header, info.size);
      return {
        etag: parsed.payloadHash.toString('hex'),
        tokenHash: parsed.tokenHash,
        length: parsed.payloadLength,
        mtime: info.mtime,
      };
    } finally {
      await handle.close();
    }
  }

  async read(id) {
    const { file } = this.pathFor(id);
    let handle;
    try {
      handle = await fs.promises.open(file, 'r');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    try {
      const info = await handle.stat();
      const header = Buffer.alloc(BLOB_HEADER_BYTES);
      const { bytesRead } = await handle.read(header, 0, BLOB_HEADER_BYTES, 0);
      if (bytesRead !== BLOB_HEADER_BYTES) {
        throw new BlobCorruptError('файл короче заголовка');
      }
      const parsed = parseHeader(header, info.size);
      const payload = Buffer.alloc(parsed.payloadLength);
      if (parsed.payloadLength > 0) {
        const read = await handle.read(payload, 0, parsed.payloadLength, BLOB_HEADER_BYTES);
        if (read.bytesRead !== parsed.payloadLength) {
          throw new BlobCorruptError('payload короче заголовка');
        }
      }
      // Хеш в заголовке — не украшение: битый файл не должен уйти клиенту.
      if (!sha256(payload).equals(parsed.payloadHash)) {
        throw new BlobCorruptError('SHA-256(payload) не совпал');
      }
      return {
        payload,
        etag: parsed.payloadHash.toString('hex'),
        tokenHash: parsed.tokenHash,
        mtime: info.mtime,
      };
    } finally {
      await handle.close();
    }
  }

  async put(id, token, payload) {
    const { file } = this.pathFor(id);
    const shard = path.dirname(file);
    await fs.promises.mkdir(shard, { recursive: true });

    const header = Buffer.alloc(BLOB_HEADER_BYTES);
    BLOB_MAGIC.copy(header, MAGIC_OFFSET);
    header[VERSION_OFFSET] = BLOB_VERSION;
    tokenHash(token).copy(header, TOKEN_HASH_OFFSET);
    const payloadDigest = sha256(payload);
    payloadDigest.copy(header, PAYLOAD_HASH_OFFSET);
    header.writeBigUInt64BE(BigInt(payload.length), LENGTH_OFFSET);

    const temporary = path.join(
      shard,
      `.tmp-${process.pid}-${randomBytes(8).toString('hex')}`,
    );
    const handle = await fs.promises.open(temporary, 'wx');
    try {
      await handle.writeFile(Buffer.concat([header, payload]));
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.promises.rename(temporary, file);
      await syncDirectory(shard);
    } catch (error) {
      await fs.promises.unlink(temporary).catch(() => {});
      throw error;
    }
    return { etag: payloadDigest.toString('hex'), mtime: new Date() };
  }

  async remove(id) {
    const { file } = this.pathFor(id);
    try {
      await fs.promises.unlink(file);
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
    return true;
  }

  // Лимит блобов считается по диску: после перезапуска счётчик не врёт.
  async count() {
    let total = 0;
    let shards = [];
    try {
      shards = await fs.promises.readdir(this.blobsDir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return 0;
      throw error;
    }
    for (const shard of shards) {
      if (!shard.isDirectory()) continue;
      const files = await fs.promises.readdir(
        path.join(this.blobsDir, shard.name),
      );
      total += files.filter((name) => name.endsWith('.blob')).length;
    }
    return total;
  }
}
