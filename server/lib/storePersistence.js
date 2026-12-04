'use strict';
/**
 * Bellek içi Firestore eşleniğini Firebase Realtime Database'e kalıcı yazar.
 *
 * Firestore veritabanı olmayan projelerde kullanılır. Sunucu tek örnek çalıştığı için (render.yaml: numInstances 1)
 * bellek doğruluk kaynağıdır; her belge değişikliği birkaç yüz milisaniye içinde tek bir çok yollu PATCH isteğiyle
 * RTDB'ye yazılır, kapanışta (deploy/yeniden başlatma) bekleyen her şey boşaltılır. Açılışta tüm belgeler geri yüklenir.
 *
 * RTDB düzeni:
 *   pmstore/meta               { version, createdAt, updatedAt, docs, migratedAt? }
 *   pmstore/docs/<kodlu yol>    belgenin JSON metni (dizi/boş nesne/özel anahtar sorunları yaşanmaz)
 */
const ROOT = 'pmstore';
const BATCH_PATHS = 1500;

/** Belge yolunu tek bir RTDB anahtarına çevirir ('/', '.', '#', '$', '[', ']', '%' ve kontrol karakterleri kodlanır). */
const encodeKey = (path) => String(path).replace(/[%.#$[\]/\u0000-\u001f\u007f]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
const decodeKey = (key) => String(key).replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

class StorePersistence {
  /**
   * @param {object} o
   * @param {import('./memoryFirestore').MemoryFirestore} o.store
   * @param {ReturnType<import('./rtdbRest').createRtdbClient>} o.client
   * @param {{info:Function,warn:Function,debug:Function}} o.log
   */
  constructor({ store, client, log, delayMs = 300 }) {
    this.store = store;
    this.client = client;
    this.log = log;
    this.delayMs = delayMs;
    this.dirty = new Set();
    this.timer = null;
    this.inflight = null;
    this.failures = 0;
    this.lastError = null;
    this.lastFlushAt = 0;
    this.writes = 0;
    this.detach = null;
  }

  /** RTDB'deki tüm belgeleri belleğe yükler. */
  async load() {
    const meta = await this.client.get(`${ROOT}/meta`);
    const docs = (await this.client.get(`${ROOT}/docs`)) || {};
    let count = 0;
    let bytes = 0;
    let skipped = 0;
    for (const [key, json] of Object.entries(docs)) {
      if (typeof json !== 'string') { skipped += 1; continue; }
      try {
        this.store.loadDocument(decodeKey(key), JSON.parse(json));
        count += 1;
        bytes += json.length;
      } catch (_) { skipped += 1; }
    }
    if (!meta) await this.client.patch(`${ROOT}/meta`, { version: 1, createdAt: Date.now(), updatedAt: Date.now(), docs: count });
    return { docs: count, bytes, skipped, meta: meta || null };
  }

  /** Yazımları dinlemeye başla. */
  attach() {
    if (this.detach) return;
    this.detach = this.store.onWrite((path) => this.mark(path));
  }

  mark(path) {
    this.dirty.add(path);
    this.schedule(this.delayMs);
  }

  schedule(delay) {
    if (this.timer || this.inflight) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush().catch(() => null); }, delay);
    this.timer.unref?.();
  }

  /** Bekleyen değişiklikleri yazar. Hata olursa değişiklikler kuyruğa geri döner ve artan aralıkla yeniden denenir. */
  async flush() {
    if (this.inflight) await this.inflight.catch(() => null);
    if (!this.dirty.size) return 0;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const paths = [...this.dirty].slice(0, BATCH_PATHS);
    for (const p of paths) this.dirty.delete(p);
    const updates = {};
    for (const p of paths) {
      const data = this.store.rawDocument(p);
      updates[`docs/${encodeKey(p)}`] = data === undefined ? null : JSON.stringify(data);
    }
    updates['meta/updatedAt'] = Date.now();
    updates['meta/docs'] = this.store.size;
    this.inflight = this.client.patch(ROOT, updates).then(() => {
      if (this.failures) this.log.info('Realtime Database yazımları yeniden başarılı', { after: this.failures });
      this.failures = 0;
      this.lastError = null;
      this.lastFlushAt = Date.now();
      this.writes += paths.length;
      return paths.length;
    }, (error) => {
      for (const p of paths) this.dirty.add(p);
      this.failures += 1;
      this.lastError = String(error?.message || error).slice(0, 200);
      if (this.failures === 1 || this.failures % 10 === 0) this.log.warn('Realtime Database yazımı başarısız, tekrar denenecek', { attempt: this.failures, error: this.lastError });
      throw error;
    }).finally(() => {
      this.inflight = null;
      if (this.dirty.size) this.schedule(this.failures ? Math.min(30000, 500 * 2 ** Math.min(this.failures, 6)) : 0);
    });
    return this.inflight;
  }

  /** Kapanış: her şey yazılana kadar (veya süre dolana kadar) boşalt. */
  async flushAll({ timeoutMs = 10000 } = {}) {
    const until = Date.now() + timeoutMs;
    while ((this.dirty.size || this.inflight) && Date.now() < until) {
      try { await this.flush(); } catch (_) { await new Promise((r) => setTimeout(r, 300)); }
    }
    return this.dirty.size === 0;
  }

  status() {
    return { pending: this.dirty.size, failures: this.failures, lastError: this.lastError, lastFlushAt: this.lastFlushAt, writes: this.writes };
  }
}

module.exports = { StorePersistence, encodeKey, decodeKey, ROOT };
