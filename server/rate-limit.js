// Счётчики частоты в памяти процесса (docs/sync-plan.md §7.4).
//
// Это ограничитель злоупотребления, а не граница безопасности: после
// перезапуска счётчики обнуляются. Окно скользящее, ключ — строка.

export class RateLimiter {
  constructor(now = () => Date.now()) {
    this.now = now;
    this.events = new Map();
  }

  // 0 — можно; иначе Retry-After в секундах (целое >= 1).
  take(bucket, key, limit, windowMs) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('RateLimiter: лимит должен быть целым >= 1');
    }
    const id = `${bucket}\u0000${key}`;
    const at = this.now();
    const list = this.events.get(id) ?? [];
    while (list.length > 0 && list[0] <= at - windowMs) list.shift();
    if (list.length >= limit) {
      this.events.set(id, list);
      const waitMs = list[0] + windowMs - at;
      return Math.max(1, Math.ceil(waitMs / 1000));
    }
    list.push(at);
    this.events.set(id, list);
    return 0;
  }
}
