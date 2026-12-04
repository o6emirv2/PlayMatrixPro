'use strict';
/**
 * Veri deposu testi (üretim modu, sahte Firestore + sahte Realtime Database + sahte Firestore Admin API).
 * Ağa çıkmaz. Senaryolar: RTDB yedek deposuna geçiş, kalıcılık, yeniden açılışta geri yükleme, Firestore otomatik
 * oluşturma, Firestore açılınca otomatik taşıma, geçici hata ve erişilemeyen RTDB. Hiçbir senaryo "error" logu üretmemeli.
 * Çalıştırma: node scripts/smoke-storage.js (npm test bunu da çalıştırır)
 */
const crypto = require('crypto');
const assert = require('assert');

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
process.env.NODE_ENV = 'production';
process.env.LOG_LEVEL = 'info';
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ type: 'service_account', project_id: 'pm-test', private_key_id: 'x', private_key: privateKey, client_email: 'firebase-adminsdk-test@pm-test.iam.gserviceaccount.com', client_id: '1', token_uri: 'https://oauth2.googleapis.com/token' });
process.env.FIREBASE_DATABASE_URL = 'https://pm-test-default-rtdb.europe-west1.firebasedatabase.app';
process.env.FIREBASE_PROJECT_ID = 'pm-test';

const logs = [];
const origLog = console.log; const origErr = console.error;
console.log = (...a) => { logs.push(['out', a.join(' ')]); };
console.error = (...a) => { logs.push(['err', a.join(' ')]); };

const { MemoryFirestore } = require('../server/lib/memoryFirestore');
const { encodeKey, decodeKey, StorePersistence } = require('../server/lib/storePersistence');
const { createRtdbClient } = require('../server/lib/rtdbRest');
const firestoreAdmin = require('../server/lib/firestoreAdmin');
const fb = require('../server/config/firebase');

const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['✓', name]); } catch (error) { results.push(['✗', name, error.stack || error.message]); }
}

/* ---------------- Sahte Realtime Database (REST) ---------------- */
function fakeRtdb() {
  const ctl = { root: {}, fail: 0, down: false, calls: [] };
  const segs = (pathname) => pathname.replace(/\.json$/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const getAt = (parts) => parts.reduce((acc, k) => (acc && typeof acc === 'object' ? acc[k] : undefined), ctl.root);
  const setAt = (parts, value) => {
    if (!parts.length) { ctl.root = value ?? {}; return; }
    let cur = ctl.root;
    for (const k of parts.slice(0, -1)) { if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {}; cur = cur[k]; }
    const last = parts[parts.length - 1];
    if (value === null || value === undefined) delete cur[last]; else cur[last] = value;
  };
  ctl.handle = async (url, init = {}) => {
    const u = new URL(url);
    ctl.calls.push(`${init.method || 'GET'} ${u.pathname}`);
    if (ctl.down) return new Response(JSON.stringify({ error: 'Firebase error. Please ensure that you have the URL of your Firebase Realtime Database instance configured correctly.' }), { status: 404 });
    if (u.searchParams.get('access_token') !== 'test-token') return new Response(JSON.stringify({ error: 'Unauthorized request.' }), { status: 401 });
    if (ctl.fail > 0) { ctl.fail -= 1; return new Response(JSON.stringify({ error: 'boom' }), { status: 500 }); }
    const parts = segs(u.pathname);
    const method = init.method || 'GET';
    if (method === 'GET') { const v = getAt(parts); return new Response(JSON.stringify(v === undefined ? null : v), { status: 200 }); }
    const body = init.body ? JSON.parse(init.body) : null;
    if (method === 'PATCH') { for (const [k, v] of Object.entries(body)) setAt([...parts, ...k.split('/').filter(Boolean)], v); return new Response(JSON.stringify(body), { status: 200 }); }
    if (method === 'PUT') { setAt(parts, body); return new Response(JSON.stringify(body), { status: 200 }); }
    if (method === 'DELETE') { setAt(parts, null); return new Response('null', { status: 200 }); }
    return new Response('{}', { status: 405 });
  };
  return ctl;
}

/* ---------------- Sahte Firestore (bellek içi + "yok/izin yok/geçici hata" kipleri) ---------------- */
function fakeFirestore(mode = 'ok') {
  const mem = new MemoryFirestore();
  const ctl = { mode, mem };
  const guard = () => {
    if (ctl.mode === 'missing') throw Object.assign(new Error('5 NOT_FOUND: '), { code: 5 });
    if (ctl.mode === 'denied') throw Object.assign(new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.'), { code: 7 });
    if (ctl.mode === 'unavailable') throw Object.assign(new Error('14 UNAVAILABLE: No connection established'), { code: 14 });
  };
  const wrapDoc = (d) => Object.assign(Object.create(d), { get: async () => { guard(); return d.get(); }, set: async (...a) => { guard(); return d.set(...a); } });
  ctl.api = {
    collection: (name) => { const c = mem.collection(name); return Object.assign(Object.create(c), { doc: (id) => wrapDoc(c.doc(id)) }); },
    doc: (p) => { guard(); return wrapDoc(mem.doc(p)); },
    batch: () => { guard(); return mem.batch(); },
    runTransaction: (fn) => { guard(); return mem.runTransaction(fn); }
  };
  return ctl;
}

/* ---------------- Sahte Firestore Admin API ---------------- */
const adminApi = { create: 'denied', createCalls: 0, indexCalls: 0, onCreate: null };
async function handleAdminApi(url, init = {}) {
  const u = new URL(url);
  if (/\/databases$/.test(u.pathname) && init.method === 'POST') {
    adminApi.createCalls += 1;
    adminApi.onCreate?.();
    if (adminApi.create === 'ok') return new Response(JSON.stringify({ name: 'projects/pm-test/databases/(default)/operations/op1', done: false }), { status: 200 });
    if (adminApi.create === 'location') return new Response(JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'Invalid locationId' } }), { status: 400 });
    return new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'The caller does not have permission' } }), { status: 403 });
  }
  if (/\/indexes$/.test(u.pathname)) { adminApi.indexCalls += 1; return new Response(JSON.stringify({ error: { status: 'ALREADY_EXISTS', message: 'index exists' } }), { status: 409 }); }
  return new Response('{}', { status: 404 });
}

let rtdb = fakeRtdb();
globalThis.fetch = async (url, init) => {
  const s = String(url);
  if (s.startsWith('https://firestore.googleapis.com/')) return handleAdminApi(s, init);
  if (s.startsWith(process.env.FIREBASE_DATABASE_URL)) return rtdb.handle(s, init);
  throw new Error(`beklenmeyen ağ isteği: ${s}`);
};

function boot(fsMode) {
  fb._internals.reset();
  const s = fb.init();
  fb._internals.setTokenProvider(async () => 'test-token');
  const fake = fakeFirestore(fsMode);
  s.firestore = fake.api;
  s.db = fake.api;
  return { s, fake };
}
const errorLogs = () => logs.filter(([ch, line]) => ch === 'err' || /"level":"error"/.test(line));

// Gerçek sunucuda HTTP sunucusu olay döngüsünü canlı tutar; testte unref'li zamanlayıcılar için döngüyü biz tutarız.
const keepAlive = setInterval(() => {}, 1000);

(async () => {
  await step('RTDB anahtar kodlama: özel karakterler gidiş-dönüş', async () => {
    for (const p of ['users/a.b', 'x/u#1', 'p/$k', 'q/[i]', 'r/50%', 'users/çağrı_ş', 'a/b\nc', 'weekly/2026-W49/players/uid1']) {
      const k = encodeKey(p);
      assert.ok(!/[.#$[\]/\u0000-\u001f]/.test(k), `kodlanmış anahtar yasak karakter içeriyor: ${k}`);
      assert.equal(decodeKey(k), p);
    }
  });

  await step('rtdbRest: yol doğrulama, access_token ve 404 → NOT_FOUND', async () => {
    const c = createRtdbClient({ url: process.env.FIREBASE_DATABASE_URL, getToken: async () => 'test-token' });
    assert.equal(await c.get('pmstore/meta'), null);
    await c.patch('pmstore', { 'meta/a': 1 });
    assert.deepEqual(await c.get('pmstore/meta'), { a: 1 });
    await assert.rejects(() => c.get('bad.path'), (e) => e.code === 'BAD_PATH');
    rtdb.down = true;
    await assert.rejects(() => c.get('pmstore/meta'), (e) => e.code === 'NOT_FOUND');
    rtdb.down = false;
    assert.equal(createRtdbClient({ url: 'http://insecure', getToken: async () => '' }), null);
    rtdb = fakeRtdb();
  });

  await step('kalıcılık: yazımlar toplu yazılır, yeni depoya aynen yüklenir, hata olunca tekrar denenir', async () => {
    const client = createRtdbClient({ url: process.env.FIREBASE_DATABASE_URL, getToken: async () => 'test-token' });
    const store = new MemoryFirestore();
    const quiet = { info() {}, warn() {}, debug() {} };
    const p = new StorePersistence({ store, client, log: quiet, delayMs: 5 });
    await p.load();
    p.attach();
    await store.collection('users').doc('u.1').set({ balance: 1500, list: [1, [2, 3], { a: null }], empty: {}, nested: { 'k.x': 'v' } });
    await store.collection('users').doc('u2').set({ balance: 10 });
    await store.collection('users').doc('u.1').collection('notifications').doc('n1').set({ title: 'Merhaba', read: false });
    await store.runTransaction(async (tx) => { const snap = await tx.get(store.collection('users').doc('u2')); tx.update(snap.ref, { balance: snap.data().balance + 5 }); });
    await store.collection('tmp').doc('gone').set({ x: 1 });
    await store.collection('tmp').doc('gone').delete();
    rtdb.fail = 1;
    await assert.rejects(() => p.flush());
    assert.ok(p.status().pending > 0, 'başarısız yazım kuyrukta kalmalı');
    assert.equal(await p.flushAll({ timeoutMs: 3000 }), true);
    const fresh = new MemoryFirestore();
    const p2 = new StorePersistence({ store: fresh, client, log: quiet });
    const loaded = await p2.load();
    assert.equal(loaded.docs, 3);
    assert.deepEqual((await fresh.collection('users').doc('u.1').get()).data(), { balance: 1500, list: [1, [2, 3], { a: null }], empty: {}, nested: { 'k.x': 'v' } });
    assert.equal((await fresh.collection('users').doc('u2').get()).data().balance, 15);
    assert.equal((await fresh.collection('users/u.1/notifications').get()).size, 1);
    assert.equal((await fresh.collection('tmp').doc('gone').get()).exists, false);
    rtdb = fakeRtdb();
  });

  await step('firestoreAdmin: 403 → oluşturulmaz, konum reddi → sonraki konum, 200 → başlatıldı', async () => {
    adminApi.create = 'denied';
    let r = await firestoreAdmin.createDatabase({ projectId: 'pm-test', getToken: async () => 't' });
    assert.equal(r.started, false); assert.equal(r.reason, 'PERMISSION_DENIED');
    adminApi.create = 'location'; adminApi.createCalls = 0;
    r = await firestoreAdmin.createDatabase({ projectId: 'pm-test', getToken: async () => 't', locations: ['eur3', 'europe-west1'] });
    assert.equal(r.started, false); assert.equal(adminApi.createCalls, 2);
    adminApi.create = 'ok';
    r = await firestoreAdmin.createDatabase({ projectId: 'pm-test', getToken: async () => 't' });
    assert.equal(r.started, true); assert.equal(r.locationId, 'eur3');
    const idx = await firestoreAdmin.ensureIndexes({ projectId: 'pm-test', getToken: async () => 't', indexes: [{ collectionGroup: 'ledger', fields: [] }] });
    assert.equal(idx.existing, 1);
  });

  await step('Firestore yok + oluşturma yetkisi yok → Realtime Database yedek deposu (hazır, hata logu yok)', async () => {
    logs.length = 0;
    adminApi.create = 'denied';
    boot('missing');
    const ok = await fb.connect();
    assert.equal(ok, true);
    const s = fb.get();
    assert.equal(s.mode, 'rtdb'); assert.equal(s.dbStatus, 'ok'); assert.equal(fb.dbReady(), true);
    assert.equal(fb.storageInfo().kind, 'rtdb');
    await s.db.collection('users').doc('alice').set({ username: 'Alice', balance: 1000 });
    await s.db.collection('usernames').doc('alice').set({ uid: 'alice' });
    await s.db.runTransaction(async (tx) => { const snap = await tx.get(s.db.collection('users').doc('alice')); tx.update(snap.ref, { balance: snap.data().balance + 2500 }); });
    assert.equal(await fb.flush({ timeoutMs: 3000 }), true);
    assert.ok(rtdb.root.pmstore?.docs?.[encodeKey('users/alice')], 'RTDB\'ye yazılmalı');
    assert.equal(errorLogs().length, 0, `hata logu üretildi: ${JSON.stringify(errorLogs())}`);
  });

  await step('yeniden açılış: RTDB\'deki veriler geri yüklenir', async () => {
    boot('missing');
    assert.equal(await fb.connect(), true);
    const snap = await fb.get().db.collection('users').doc('alice').get();
    assert.equal(snap.data().balance, 3500);
    assert.equal(fb.storageInfo().docs, 2);
  });

  await step('Firestore oluşturulunca: açılışta veriler otomatik taşınır, işaret yazılır', async () => {
    logs.length = 0;
    const { fake } = boot('ok');
    assert.equal(await fb.connect(), true);
    assert.equal(fb.get().mode, 'firestore');
    const moved = await fake.mem.collection('users').doc('alice').get();
    assert.equal(moved.data().balance, 3500);
    assert.equal((await fake.mem.collection('usernames').doc('alice').get()).data().uid, 'alice');
    const marker = await fake.mem.collection('config').doc('storage').get();
    assert.equal(marker.data().migratedFromRtdb, 2);
    assert.ok(rtdb.root.pmstore.meta.migratedAt > 0);
    assert.equal(errorLogs().length, 0, `hata logu üretildi: ${JSON.stringify(errorLogs())}`);
    // İşaret varken ikinci açılış RTDB'ye hiç dokunmaz
    const before = rtdb.calls.length;
    const s = fb.get();
    fb._internals.reset(); fb.init(); fb._internals.setTokenProvider(async () => 'test-token');
    fb.get().firestore = s.firestore; fb.get().db = s.firestore;
    assert.equal(await fb.connect(), true);
    assert.equal(rtdb.calls.length, before);
  });

  await step('taşındıktan sonra Firestore erişilemezse eski yedekle açılmaz (veri ayrışması önlenir)', async () => {
    boot('missing');
    assert.equal(await fb.connect(), false);
    assert.equal(fb.get().dbStatus, 'retired');
    assert.equal(fb.dbReady(), false);
  });

  await step('Firestore otomatik oluşturma başarılı → Firestore modunda açılır', async () => {
    rtdb = fakeRtdb();
    adminApi.create = 'ok';
    const { fake } = boot('missing');
    adminApi.onCreate = () => { setTimeout(() => { fake.mode = 'ok'; }, 20); };
    assert.equal(await fb.connect({ pollMs: 30, provisionWaitMs: 2000 }), true);
    assert.equal(fb.get().mode, 'firestore');
    adminApi.onCreate = null;
  });

  await step('geçici Firestore hatası yedek depoya geçirmez (yeniden denenir)', async () => {
    rtdb = fakeRtdb();
    boot('unavailable');
    assert.equal(await fb.connect(), false);
    assert.equal(fb.get().dbStatus, 'error');
    assert.equal(fb.get().mode, 'firestore');
  });

  await step('Firestore yok ve RTDB de erişilemez → hazır değil (volatile), uyarı verilir', async () => {
    rtdb = fakeRtdb();
    rtdb.down = true;
    adminApi.create = 'denied';
    boot('missing');
    assert.equal(await fb.connect(), false);
    assert.equal(fb.get().dbStatus, 'volatile');
    rtdb.down = false;
  });

  clearInterval(keepAlive);
  console.log = origLog; console.error = origErr;
  for (const r of results) console.log(r[0], ' ', r[1], r[2] ? `\n    ${r[2]}` : '');
  const failed = results.filter((r) => r[0] === '✗').length;
  console.log(`\n${results.length - failed}/${results.length} depo testi başarılı`);
  process.exitCode = failed ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 100);
})().catch((error) => { console.log = origLog; console.error = origErr; console.error(error); process.exit(1); });
