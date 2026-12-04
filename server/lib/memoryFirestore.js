'use strict';
/**
 * Firestore Admin API'sinin küçük, bellek içi bir eşleniği.
 * - Yerel geliştirme ve testlerde (FIREBASE_SERVICE_ACCOUNT yokken) tek başına kullanılır.
 * - Üretimde Firestore veritabanı yoksa kalıcı yedek depo olarak kullanılır: her yazım `onWrite` kancasıyla
 *   bildirilir ve server/lib/storePersistence.js değişiklikleri Firebase Realtime Database'e toplu yazar.
 * Desteklenen alt küme: collection/doc/where/orderBy/limit/startAfter/count, get/set/update/delete/create,
 * runTransaction (seri kilit), batch, FieldValue (increment, delete, serverTimestamp, arrayUnion, arrayRemove).
 */
const crypto = require('crypto');

const SENTINEL = Symbol('fieldValue');
const FieldValue = {
  increment: (n) => ({ [SENTINEL]: 'increment', n: Number(n) || 0 }),
  delete: () => ({ [SENTINEL]: 'delete' }),
  serverTimestamp: () => ({ [SENTINEL]: 'serverTimestamp' }),
  arrayUnion: (...items) => ({ [SENTINEL]: 'arrayUnion', items }),
  arrayRemove: (...items) => ({ [SENTINEL]: 'arrayRemove', items })
};

const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const autoId = () => crypto.randomBytes(10).toString('base64url').replace(/[-_]/g, 'x').slice(0, 20);

function getPath(obj, path) {
  return String(path).split('.').reduce((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), obj);
}

function applySentinel(current, value) {
  const kind = value[SENTINEL];
  if (kind === 'increment') return (Number(current) || 0) + value.n;
  if (kind === 'serverTimestamp') return Date.now();
  if (kind === 'arrayUnion') {
    const arr = Array.isArray(current) ? current.slice() : [];
    for (const item of value.items) if (!arr.some((x) => JSON.stringify(x) === JSON.stringify(item))) arr.push(clone(item));
    return arr;
  }
  if (kind === 'arrayRemove') {
    const arr = Array.isArray(current) ? current : [];
    return arr.filter((x) => !value.items.some((item) => JSON.stringify(x) === JSON.stringify(item)));
  }
  return current;
}

function isSentinel(v) { return v && typeof v === 'object' && v[SENTINEL]; }

function setPath(obj, path, value) {
  const keys = String(path).split('.');
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i += 1) {
    if (!cur[keys[i]] || typeof cur[keys[i]] !== 'object' || Array.isArray(cur[keys[i]])) cur[keys[i]] = {};
    cur = cur[keys[i]];
  }
  const last = keys[keys.length - 1];
  if (isSentinel(value)) {
    if (value[SENTINEL] === 'delete') delete cur[last];
    else cur[last] = applySentinel(cur[last], value);
  } else {
    cur[last] = clone(value);
  }
}

function resolveDeep(target, source) {
  // merge:true davranışı — iç içe nesneleri birleştirir, sentinel'leri uygular.
  for (const [k, v] of Object.entries(source)) {
    if (isSentinel(v)) {
      if (v[SENTINEL] === 'delete') delete target[k];
      else target[k] = applySentinel(target[k], v);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (!target[k] || typeof target[k] !== 'object' || Array.isArray(target[k])) target[k] = {};
      resolveDeep(target[k], v);
    } else {
      target[k] = clone(v);
    }
  }
  return target;
}

function stripSentinels(source) {
  const out = {};
  for (const [k, v] of Object.entries(source)) {
    if (isSentinel(v)) {
      if (v[SENTINEL] !== 'delete') out[k] = applySentinel(undefined, v);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = stripSentinels(v);
    else out[k] = clone(v);
  }
  return out;
}

class DocSnapshot {
  constructor(ref, data) { this.ref = ref; this.id = ref.id; this._data = data; this.exists = data !== undefined; }
  data() { return this.exists ? clone(this._data) : undefined; }
  get(field) { return this.exists ? clone(getPath(this._data, field)) : undefined; }
}

class QuerySnapshot {
  constructor(docs) { this.docs = docs; this.size = docs.length; this.empty = docs.length === 0; }
  forEach(fn) { this.docs.forEach(fn); }
}

/** Belge yolu → (koleksiyon yolu, belge kimliği). */
function splitPath(path) {
  const i = path.lastIndexOf('/');
  return [path.slice(0, i), path.slice(i + 1)];
}

class Store {
  constructor() {
    this.docs = new Map();
    this.byCollection = new Map(); // koleksiyon yolu → Set(belge kimliği): sorgular yalnızca ilgili koleksiyonu tarar
    this.lock = Promise.resolve();
    this.listeners = new Set();
  }
  read(path) { return this.docs.get(path); }
  _index(path, present) {
    const [col, id] = splitPath(path);
    let set = this.byCollection.get(col);
    if (present) { if (!set) this.byCollection.set(col, (set = new Set())); set.add(id); }
    else if (set) { set.delete(id); if (!set.size) this.byCollection.delete(col); }
  }
  /** Kalıcı depodan yükleme: dinleyicileri tetiklemeden yazar. */
  load(path, data) { this.docs.set(path, data); this._index(path, true); }
  write(path, data) {
    if (data === undefined) { this.docs.delete(path); this._index(path, false); }
    else { this.docs.set(path, data); this._index(path, true); }
    for (const fn of this.listeners) { try { fn(path); } catch (_) { /* dinleyici hatası yazımı bozmaz */ } }
  }
}

class DocumentReference {
  constructor(db, collectionPath, id) {
    this._db = db; this.id = id; this.path = `${collectionPath}/${id}`; this._collectionPath = collectionPath;
  }
  get parent() { return new CollectionReference(this._db, this._collectionPath); }
  collection(name) { return new CollectionReference(this._db, `${this.path}/${name}`); }
  async get() { return new DocSnapshot(this, clone(this._db._store.read(this.path))); }
  async set(data, options = {}) { this._db._applyWrite({ type: 'set', ref: this, data, options }); return { writeTime: Date.now() }; }
  async create(data) { this._db._applyWrite({ type: 'create', ref: this, data }); return { writeTime: Date.now() }; }
  async update(data) { this._db._applyWrite({ type: 'update', ref: this, data }); return { writeTime: Date.now() }; }
  async delete() { this._db._applyWrite({ type: 'delete', ref: this }); return { writeTime: Date.now() }; }
}

const OPS = {
  '==': (a, b) => JSON.stringify(a) === JSON.stringify(b),
  '!=': (a, b) => a !== undefined && JSON.stringify(a) !== JSON.stringify(b),
  '<': (a, b) => a !== undefined && a < b,
  '<=': (a, b) => a !== undefined && a <= b,
  '>': (a, b) => a !== undefined && a > b,
  '>=': (a, b) => a !== undefined && a >= b,
  'array-contains': (a, b) => Array.isArray(a) && a.some((x) => JSON.stringify(x) === JSON.stringify(b)),
  'in': (a, b) => Array.isArray(b) && b.some((x) => JSON.stringify(x) === JSON.stringify(a))
};

class Query {
  constructor(db, collectionPath, spec = {}) {
    this._db = db; this._collectionPath = collectionPath;
    this._spec = { filters: [], orders: [], limit: 0, startAfter: null, offset: 0, ...spec };
  }
  _with(patch) { return new Query(this._db, this._collectionPath, { ...this._spec, ...patch, filters: patch.filters || this._spec.filters.slice(), orders: patch.orders || this._spec.orders.slice() }); }
  where(field, op, value) {
    if (!OPS[op]) throw new Error(`memoryFirestore: desteklenmeyen operatör ${op}`);
    return this._with({ filters: [...this._spec.filters, { field, op, value }] });
  }
  orderBy(field, dir = 'asc') { return this._with({ orders: [...this._spec.orders, { field, dir }] }); }
  limit(n) { return this._with({ limit: Math.max(0, Number(n) || 0) }); }
  offset(n) { return this._with({ offset: Math.max(0, Number(n) || 0) }); }
  startAfter(...values) {
    if (values.length === 1 && values[0] instanceof DocSnapshot) {
      const snap = values[0];
      values = this._spec.orders.map((o) => (o.field === '__name__' ? snap.id : snap.get(o.field)));
    }
    return this._with({ startAfter: values });
  }
  count() {
    const self = this;
    return { get: async () => { const snap = await self.get(); return { data: () => ({ count: snap.size }) }; } };
  }
  _run() {
    const store = this._db._store;
    const ids = store.byCollection.get(this._collectionPath);
    let rows = [];
    if (ids) for (const id of ids) rows.push({ id, data: store.read(`${this._collectionPath}/${id}`) });
    for (const f of this._spec.filters) {
      rows = rows.filter((r) => OPS[f.op](f.field === '__name__' ? r.id : getPath(r.data, f.field), f.value));
    }
    for (const o of this._spec.orders) {
      if (o.field !== '__name__') rows = rows.filter((r) => getPath(r.data, o.field) !== undefined);
    }
    const orders = this._spec.orders.length ? this._spec.orders : [{ field: '__name__', dir: 'asc' }];
    const valueOf = (r, field) => (field === '__name__' ? r.id : getPath(r.data, field));
    rows.sort((a, b) => {
      for (const o of orders) {
        const va = valueOf(a, o.field); const vb = valueOf(b, o.field);
        if (va === vb) continue;
        const cmp = va < vb ? -1 : 1;
        return o.dir === 'desc' ? -cmp : cmp;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    if (this._spec.startAfter) {
      const cursor = this._spec.startAfter;
      rows = rows.filter((r) => {
        for (let i = 0; i < orders.length && i < cursor.length; i += 1) {
          const v = valueOf(r, orders[i].field); const c = cursor[i];
          if (v === c) continue;
          const after = orders[i].dir === 'desc' ? v < c : v > c;
          return after;
        }
        return false;
      });
    }
    if (this._spec.offset) rows = rows.slice(this._spec.offset);
    if (this._spec.limit) rows = rows.slice(0, this._spec.limit);
    return rows.map((r) => new DocSnapshot(new DocumentReference(this._db, this._collectionPath, r.id), clone(r.data)));
  }
  async get() { return new QuerySnapshot(this._run()); }
}

class CollectionReference extends Query {
  constructor(db, path) { super(db, path); this.path = path; this.id = path.split('/').pop(); }
  doc(id) { return new DocumentReference(this._db, this.path, id ? String(id) : autoId()); }
  async add(data) { const ref = this.doc(); await ref.set(data); return ref; }
}

class Transaction {
  constructor(db) { this._db = db; this._writes = []; }
  async get(refOrQuery) {
    if (refOrQuery instanceof Query) return refOrQuery.get();
    return refOrQuery.get();
  }
  async getAll(...refs) { return Promise.all(refs.map((r) => r.get())); }
  set(ref, data, options = {}) { this._writes.push({ type: 'set', ref, data, options }); return this; }
  create(ref, data) { this._writes.push({ type: 'create', ref, data }); return this; }
  update(ref, data) { this._writes.push({ type: 'update', ref, data }); return this; }
  delete(ref) { this._writes.push({ type: 'delete', ref }); return this; }
}

class WriteBatch extends Transaction {
  async commit() { for (const w of this._writes) this._db._applyWrite(w); this._writes = []; return []; }
}

class MemoryFirestore {
  constructor() { this._store = new Store(); }
  /** Her başarılı yazımdan sonra belge yolu ile çağrılır (kalıcılık katmanı için). */
  onWrite(fn) { this._store.listeners.add(fn); return () => this._store.listeners.delete(fn); }
  /** Kalıcı depodan belge yükler (dinleyicileri tetiklemez). */
  loadDocument(path, data) { this._store.load(String(path), data); }
  /** Belgenin güncel verisi (kopyalanmadan, yalnızca okuma amaçlı). */
  rawDocument(path) { return this._store.read(String(path)); }
  get size() { return this._store.docs.size; }
  /** Tüm belgeler: [yol, veri] çiftleri. */
  entries() { return this._store.docs.entries(); }
  collection(name) { return new CollectionReference(this, name); }
  doc(path) { const parts = String(path).split('/'); const id = parts.pop(); return new DocumentReference(this, parts.join('/'), id); }
  batch() { return new WriteBatch(this); }
  async getAll(...refs) { return Promise.all(refs.map((r) => r.get())); }
  _applyWrite(w) {
    const path = w.ref.path;
    const current = this._store.read(path);
    if (w.type === 'delete') { this._store.write(path, undefined); return; }
    if (w.type === 'create') {
      if (current !== undefined) { const e = new Error('ALREADY_EXISTS'); e.code = 6; throw e; }
      this._store.write(path, stripSentinels(w.data)); return;
    }
    if (w.type === 'set') {
      if (w.options && w.options.merge) this._store.write(path, resolveDeep(clone(current) || {}, w.data));
      else this._store.write(path, stripSentinels(w.data));
      return;
    }
    if (w.type === 'update') {
      if (current === undefined) { const e = new Error('NOT_FOUND'); e.code = 5; throw e; }
      const next = clone(current);
      for (const [k, v] of Object.entries(w.data)) setPath(next, k, v);
      this._store.write(path, next);
    }
  }
  async runTransaction(fn) {
    // Bellek içi işlemler seri kilit ile çalıştırılır: Firestore'un serileştirilebilir yalıtımını taklit eder.
    const run = async () => {
      const tx = new Transaction(this);
      const result = await fn(tx);
      // create çakışmalarını önce kontrol et (atomiklik)
      for (const w of tx._writes) if (w.type === 'create' && this._store.read(w.ref.path) !== undefined) { const e = new Error('ALREADY_EXISTS'); e.code = 6; throw e; }
      for (const w of tx._writes) if (w.type === 'update' && this._store.read(w.ref.path) === undefined && !tx._writes.some((x) => x !== w && x.ref.path === w.ref.path && (x.type === 'set' || x.type === 'create'))) { const e = new Error('NOT_FOUND'); e.code = 5; throw e; }
      for (const w of tx._writes) this._applyWrite(w);
      return result;
    };
    const next = this._store.lock.then(run, run);
    this._store.lock = next.catch(() => undefined);
    return next;
  }
}

module.exports = { MemoryFirestore, FieldValue };
