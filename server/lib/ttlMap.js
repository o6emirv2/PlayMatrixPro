'use strict';
/** Süreli anahtar-değer deposu ve basit kayan pencere hız sınırlayıcı. */

class TtlMap {
  constructor({ ttlMs = 60000, max = 10000 } = {}) { this.ttlMs = ttlMs; this.max = max; this.map = new Map(); }
  set(key, value, ttlMs = this.ttlMs) {
    this.map.delete(key);
    this.map.set(key, { value, exp: Date.now() + ttlMs });
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return value;
  }
  get(key) {
    const item = this.map.get(key);
    if (!item) return undefined;
    if (item.exp <= Date.now()) { this.map.delete(key); return undefined; }
    return item.value;
  }
  has(key) { return this.get(key) !== undefined; }
  delete(key) { return this.map.delete(key); }
  values() { this.prune(); return [...this.map.values()].map((x) => x.value); }
  entries() { this.prune(); return [...this.map.entries()].map(([k, x]) => [k, x.value]); }
  get size() { this.prune(); return this.map.size; }
  prune() { const now = Date.now(); for (const [k, x] of this.map) if (x.exp <= now) this.map.delete(k); }
}

/** limit(key) → true ise izin verilir. windowMs içinde en fazla `max` olay. */
function createLimiter({ windowMs, max }) {
  const hits = new Map();
  let lastSweep = Date.now();
  return function allow(key) {
    const now = Date.now();
    if (now - lastSweep > windowMs * 2) {
      for (const [k, arr] of hits) if (!arr.length || arr[arr.length - 1] < now - windowMs) hits.delete(k);
      lastSweep = now;
    }
    const arr = (hits.get(key) || []).filter((t) => t > now - windowMs);
    if (arr.length >= max) { hits.set(key, arr); return false; }
    arr.push(now);
    hits.set(key, arr);
    return true;
  };
}

module.exports = { TtlMap, createLimiter };
