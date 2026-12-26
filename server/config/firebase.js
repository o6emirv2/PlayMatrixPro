'use strict';
/**
 * Firebase Admin bağlantısı ve veri deposu seçimi.
 *
 * Üretimde depo önceliği:
 *  1) Firestore (Native/Standard) — asıl depo.
 *  2) Projede Firestore veritabanı yoksa sunucu önce onu kendisi oluşturmayı dener (Firestore Admin API).
 *  3) Bu mümkün olmazsa (ör. hizmet hesabının yetkisi yok) veriler Firebase Realtime Database'de kalıcı tutulur
 *     ("rtdb" modu): bellek içi Firestore eşleniği + her değişikliğin RTDB'ye toplu yazımı. Site bakımda beklemez.
 *     Firestore sonradan oluşturulursa sunucu bir sonraki açılışta RTDB'deki verileri Firestore'a kendiliğinden taşır.
 *
 * Geliştirme: anahtar yoksa bellek içi Firestore + DEV_AUTH=1 ile sahte kimlik doğrulama.
 *
 * dbStatus: connecting | provisioning | ok | missing | denied | datastore | error | volatile | retired | no-credentials
 */
const fs = require('fs');
const path = require('path');
const env = require('./env');
const log = require('../lib/logger').child('firebase');
const { createRtdbClient } = require('../lib/rtdbRest');
const { StorePersistence, decodeKey, ROOT: RTDB_ROOT } = require('../lib/storePersistence');
const firestoreAdmin = require('../lib/firestoreAdmin');

let state = null;
let app = null;
let persistence = null;
let watchTimer = null;
let provisionTried = false;
let token = { value: '', exp: 0 };
let tokenOverride = null; // yalnızca testler

/** Firestore yerine yedek depoya geçilmesini gerektiren kalıcı (yapılandırma) durumları. Geçici ağ hataları hariç. */
const FALLBACK_STATUSES = new Set(['missing', 'denied', 'datastore']);
const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

function parseServiceAccount(raw) {
  const text = String(raw || '').trim();
  if (!text || text.startsWith('<')) return null;
  const tryParse = (value) => { try { const o = JSON.parse(value); return o && o.private_key && o.client_email ? o : null; } catch { return null; } };
  let parsed = tryParse(text);
  if (!parsed) parsed = tryParse(Buffer.from(text, 'base64').toString('utf8'));
  if (parsed && typeof parsed.private_key === 'string') parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
  return parsed;
}

function createDevAuth() {
  const users = new Map();
  const parse = (tok) => {
    const parts = String(tok || '').split(':');
    if (parts[0] !== 'dev' || !parts[1]) return null;
    const uid = parts[1].replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    if (!uid) return null;
    const existing = users.get(uid) || { uid, email: parts[2] || `${uid}@dev.local`, emailVerified: parts[3] !== '0', disabled: false, tokensValidAfterTime: 0 };
    users.set(uid, existing);
    return existing;
  };
  return {
    dev: true,
    async verifyIdToken(tok) {
      const u = parse(tok);
      if (!u) { const e = new Error('auth/argument-error'); e.code = 'auth/argument-error'; throw e; }
      if (u.disabled) { const e = new Error('auth/user-disabled'); e.code = 'auth/user-disabled'; throw e; }
      const now = Math.floor(Date.now() / 1000);
      const issued = Math.floor(Number(String(tok).split(':')[4] || 0) / 1000) || now; // giriş anı (varsa): oturum kapatma testleri için
      return { uid: u.uid, user_id: u.uid, email: u.email, email_verified: !!u.emailVerified, iat: issued, auth_time: issued, exp: now + 3600, firebase: { sign_in_provider: 'password' } };
    },
    async getUser(uid) {
      const u = users.get(uid);
      if (!u) { const e = new Error('auth/user-not-found'); e.code = 'auth/user-not-found'; throw e; }
      return { ...u, metadata: { creationTime: new Date().toUTCString(), lastSignInTime: new Date().toUTCString() } };
    },
    async getUserByEmail(email) {
      for (const u of users.values()) if (u.email === String(email).toLowerCase()) return { ...u };
      const e = new Error('auth/user-not-found'); e.code = 'auth/user-not-found'; throw e;
    },
    async updateUser(uid, patch) { const u = users.get(uid) || { uid }; Object.assign(u, patch); users.set(uid, u); return { ...u }; },
    async revokeRefreshTokens(uid) { const u = users.get(uid); if (u) u.tokensValidAfterTime = Date.now(); },
    async createCustomToken(uid) { return `dev:${uid}`; },
    async generatePasswordResetLink(email) { return `https://example.invalid/reset?email=${encodeURIComponent(email)}`; },
    async generateEmailVerificationLink(email) { return `https://example.invalid/verify?email=${encodeURIComponent(email)}`; },
    async deleteUser(uid) { users.delete(uid); },
    _users: users
  };
}

/** Hizmet hesabının OAuth2 erişim belirteci (REST çağrıları için, süresi dolmadan önbellekten). */
async function getAccessToken() {
  if (tokenOverride) return tokenOverride();
  if (token.value && token.exp - 120000 > Date.now()) return token.value;
  if (!app) throw new Error('Firebase Admin başlatılmadı');
  const t = await app.options.credential.getAccessToken();
  token = { value: t.access_token, exp: Date.now() + Math.max(300, Number(t.expires_in) || 3600) * 1000 };
  return token.value;
}

function rtdbClient() {
  return createRtdbClient({ url: env.firebase.web.databaseURL, getToken: getAccessToken });
}

function init() {
  if (state) return state;
  const serviceAccount = parseServiceAccount(env.firebase.serviceAccountRaw);
  if (serviceAccount) {
    try {
      const { initializeApp, cert, getApps } = require('firebase-admin/app');
      const { getFirestore, FieldValue } = require('firebase-admin/firestore');
      const { getAuth } = require('firebase-admin/auth');
      app = getApps()[0] || initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id || env.firebase.projectId });
      const dbId = env.firebase.databaseId && env.firebase.databaseId !== '(default)' ? env.firebase.databaseId : '';
      const firestore = dbId ? getFirestore(app, dbId) : getFirestore(app);
      try { firestore.settings({ ignoreUndefinedProperties: true }); } catch (_) { /* settings yalnızca bir kez ayarlanabilir */ }
      state = {
        mode: 'firestore', ready: true, db: firestore, firestore, auth: getAuth(app), FieldValue,
        projectId: serviceAccount.project_id, databaseId: dbId || '(default)',
        dbStatus: 'connecting', dbError: null, lastProbeAt: 0,
        storage: { kind: 'firestore', since: 0, docs: null, firestoreAvailable: null, fallbackReason: '' }
      };
      log.info('Firebase Admin hazır', { projectId: serviceAccount.project_id, databaseId: dbId || '(default)' });
      return state;
    } catch (error) {
      log.error('Firebase Admin başlatılamadı (FIREBASE_SERVICE_ACCOUNT değerini kontrol edin)', error);
    }
  }
  if (!env.isProduction) {
    const { MemoryFirestore, FieldValue } = require('../lib/memoryFirestore');
    state = {
      mode: 'memory', ready: true, db: new MemoryFirestore(), firestore: null, auth: createDevAuth(), FieldValue,
      projectId: 'dev-memory', databaseId: 'memory', dbStatus: 'ok', dbError: null, lastProbeAt: Date.now(),
      storage: { kind: 'memory', since: Date.now(), docs: 0, firestoreAvailable: false, fallbackReason: 'development' }
    };
    log.info('Geliştirme modu: bellek içi veritabanı ve DEV kimlik doğrulama (veriler yeniden başlatmada silinir).');
    return state;
  }
  log.error('FIREBASE_SERVICE_ACCOUNT eksik veya geçersiz. Render → Environment bölümüne hizmet hesabı JSON\'unu ekleyin.');
  state = {
    mode: 'disabled', ready: false, db: null, firestore: null, auth: null, FieldValue: null, projectId: null, databaseId: null,
    dbStatus: 'no-credentials', dbError: 'FIREBASE_SERVICE_ACCOUNT eksik', lastProbeAt: Date.now(),
    storage: { kind: 'none', since: 0, docs: null, firestoreAvailable: null, fallbackReason: 'no-credentials' }
  };
  return state;
}

/** Firestore'a tek okuma ile erişilebilirlik testi. */
async function probeFirestore() {
  const s = init();
  if (!s.firestore) return { ok: false, status: 'no-credentials', error: 'Firestore yok' };
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('Firestore yanıt vermedi (zaman aşımı)'), { code: 'TIMEOUT' })), 12000); timer.unref?.(); });
  try {
    await Promise.race([s.firestore.collection('config').doc('system').get(), timeout]);
    return { ok: true, status: 'ok', error: null };
  } catch (error) {
    const msg = String(error?.message || error);
    const code = error?.code;
    let status = 'error';
    if (code === 5 || /NOT_FOUND/.test(msg)) status = 'missing';
    else if (code === 7 || /PERMISSION_DENIED/.test(msg)) status = 'denied';
    else if (/Datastore Mode/i.test(msg)) status = 'datastore';
    return { ok: false, status, error: msg.slice(0, 300) };
  } finally { clearTimeout(timer); }
}

/**
 * Sağlık/yeniden deneme için: veritabanı şu an kullanılabilir mi?
 * Yedek depoda (rtdb) çalışırken her zaman true döner.
 */
async function probe() {
  const s = init();
  if (s.mode !== 'firestore') return dbReady();
  const r = await probeFirestore();
  s.dbStatus = r.status;
  s.dbError = r.error;
  s.lastProbeAt = Date.now();
  return r.ok;
}

const dbReady = () => { const s = init(); return !!(s.ready && s.db && s.dbStatus === 'ok'); };

/** firebase/firestore.indexes.json içindeki bileşik dizinler. */
function loadIndexes() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'firebase', 'firestore.indexes.json'), 'utf8')).indexes || []; }
  catch (_) { return []; }
}

/** RTDB yedek deposundaki belgeleri Firestore'a kopyalar (400'lük gruplar; grup hata verirse tek tek). */
async function copyToFirestore(firestore, docs) {
  const entries = Object.entries(docs || {}).filter(([, v]) => typeof v === 'string');
  let moved = 0;
  let failed = 0;
  for (let i = 0; i < entries.length; i += 400) {
    const chunk = [];
    for (const [key, json] of entries.slice(i, i + 400)) {
      try { chunk.push([decodeKey(key), JSON.parse(json)]); } catch (_) { failed += 1; }
    }
    const batch = firestore.batch();
    for (const [docPath, data] of chunk) batch.set(firestore.doc(docPath), data);
    try { await batch.commit(); moved += chunk.length; }
    catch (_) {
      for (const [docPath, data] of chunk) {
        try { await firestore.doc(docPath).set(data); moved += 1; } catch (__) { failed += 1; }
      }
    }
  }
  if (failed) log.warn(`Taşıma sırasında ${failed} kayıt Firestore'a yazılamadı (yedek kopyaları Realtime Database'de duruyor).`);
  return moved;
}

/**
 * Firestore ilk kez kullanılıyorsa: RTDB yedek deposunda veri varsa taşı ve bileşik dizinleri kur.
 * Bir kez yapılır; config/storage belgesi işaret olarak kalır.
 */
async function afterFirestoreReady() {
  const s = state;
  const marker = s.firestore.collection('config').doc('storage');
  let snap;
  try { snap = await marker.get(); } catch (_) { return; }
  if (snap.exists) return;
  let moved = 0;
  let canMark = true;
  const client = rtdbClient();
  if (client) {
    try {
      const meta = await client.get(`${RTDB_ROOT}/meta`);
      if (meta && !meta.migratedAt) {
        const docs = (await client.get(`${RTDB_ROOT}/docs`)) || {};
        moved = await copyToFirestore(s.firestore, docs);
        await client.patch(`${RTDB_ROOT}/meta`, { migratedAt: Date.now(), migratedDocs: moved });
        log.info(`Realtime Database yedek deposundaki ${moved} kayıt Firestore'a taşındı.`);
      }
    } catch (error) {
      // RTDB hiç yoksa (404) taşınacak veri de yoktur; başka bir hata varsa bir sonraki açılışta tekrar denenir.
      if (error.code !== 'NOT_FOUND') { canMark = false; log.info('Yedek depo kontrolü ertelendi; bir sonraki açılışta tekrar denenecek.', { reason: String(error.message || error).slice(0, 160) }); }
    }
  }
  const indexes = await firestoreAdmin.ensureIndexes({ projectId: s.projectId, databaseId: s.databaseId, getToken: getAccessToken, indexes: loadIndexes() }).catch(() => ({ created: 0, existing: 0, failed: 0 }));
  if (canMark) await marker.set({ initializedAt: Date.now(), migratedFromRtdb: moved, indexes, version: 1 }).catch(() => null);
}

/** Firestore'u kullanamıyoruz: RTDB destekli kalıcı bellek deposuna geç. */
async function activateFallback(reason) {
  const s = state;
  const client = rtdbClient();
  if (!client) {
    s.dbStatus = 'volatile';
    s.dbError = 'FIREBASE_DATABASE_URL geçersiz';
    log.warn('Firestore kullanılamıyor ve Realtime Database adresi geçersiz. Firebase Console\'dan Firestore veritabanı oluşturun.', { reason });
    return false;
  }
  const { MemoryFirestore, FieldValue } = require('../lib/memoryFirestore');
  const store = new MemoryFirestore();
  const p = new StorePersistence({ store, client, log });
  let loaded;
  try {
    const meta = await client.get(`${RTDB_ROOT}/meta`);
    if (meta && meta.migratedAt) {
      // Veriler daha önce Firestore'a taşındı; eski kopyayla açmak veri ayrışmasına yol açar.
      s.dbStatus = 'retired';
      s.dbError = 'Yedek depo Firestore\'a taşınmış durumda';
      log.warn('Firestore şu an erişilemiyor; veriler daha önce Firestore\'a taşındığı için yedek depoyla açılmıyor. Firestore erişimi düzelince servis kendiliğinden açılır.', { reason });
      return false;
    }
    loaded = await p.load();
  } catch (error) {
    s.dbStatus = 'volatile';
    s.dbError = String(error?.message || error).slice(0, 300);
    log.warn('Firestore kullanılamıyor ve Realtime Database\'e de ulaşılamadı. Firebase Console\'dan Firestore veritabanı oluşturun; servis 60 sn\'de bir yeniden dener.', { reason, rtdb: s.dbError });
    return false;
  }
  p.attach();
  persistence = p;
  s.db = store;
  s.FieldValue = FieldValue;
  s.mode = 'rtdb';
  s.dbStatus = 'ok';
  s.dbError = null;
  s.lastProbeAt = Date.now();
  s.storage = { kind: 'rtdb', since: Date.now(), docs: loaded.docs, firestoreAvailable: false, fallbackReason: reason };
  log.info(`Veri deposu hazır: Firebase Realtime Database (${loaded.docs} kayıt yüklendi). Firestore oluşturulduğunda veriler bir sonraki açılışta otomatik taşınır.`, { reason, bytes: loaded.bytes });
  watchFirestore();
  return true;
}

/** Yedek depodayken Firestore'un oluşturulup oluşturulmadığını arada bir kontrol et (yalnızca bilgi amaçlı). */
function watchFirestore() {
  if (watchTimer) return;
  watchTimer = setInterval(async () => {
    const r = await probeFirestore().catch(() => ({ ok: false }));
    if (r.ok && !state.storage.firestoreAvailable) {
      state.storage.firestoreAvailable = true;
      log.info('Firestore veritabanı artık erişilebilir. Servis bir sonraki yeniden başlatmada (deploy/restart) verileri otomatik olarak Firestore\'a taşıyacak.');
    }
  }, 10 * 60000);
  watchTimer.unref?.();
}

/**
 * Açılışta veri deposunu hazırlar. true → depo kullanılabilir. false → geçici sorun (çağıran tekrar dener).
 */
async function connect({ provisionWaitMs = 180000, pollMs = 5000 } = {}) {
  const s = init();
  if (s.mode !== 'firestore') return dbReady();
  if (s.dbStatus === 'ok') return true;
  let r = await probeFirestore();
  if (!r.ok && r.status === 'missing' && !provisionTried) {
    provisionTried = true;
    s.dbStatus = 'provisioning';
    const created = await firestoreAdmin.createDatabase({ projectId: s.projectId, databaseId: s.databaseId, getToken: getAccessToken });
    if (created.started) {
      log.info(created.exists ? 'Firestore veritabanı oluşturuluyor; hazır olması bekleniyor…' : `Firestore veritabanı otomatik oluşturuldu (konum: ${created.locationId}); hazır olması bekleniyor…`);
      const until = Date.now() + provisionWaitMs;
      while (!r.ok && Date.now() < until) { await sleep(pollMs); r = await probeFirestore(); }
    } else {
      log.info('Firestore veritabanı projede yok ve otomatik oluşturulamadı; Realtime Database yedek deposu kullanılacak.', { reason: created.reason || created.status || 'unknown' });
    }
  }
  s.lastProbeAt = Date.now();
  if (r.ok) {
    s.mode = 'firestore';
    s.db = s.firestore;
    s.dbStatus = 'ok';
    s.dbError = null;
    s.storage = { kind: 'firestore', since: Date.now(), docs: null, firestoreAvailable: true, fallbackReason: '' };
    await afterFirestoreReady().catch(() => null);
    log.info('Veri deposu hazır: Firestore', { projectId: s.projectId, databaseId: s.databaseId });
    return true;
  }
  if (FALLBACK_STATUSES.has(r.status)) return activateFallback(r.status);
  s.dbStatus = r.status;
  s.dbError = r.error;
  return false;
}

/** Kapanışta yedek depoya bekleyen yazımları boşaltır. */
async function flush(opts) { return persistence ? persistence.flushAll(opts) : true; }

function storageInfo() {
  const s = init();
  return { ...s.storage, mode: s.mode, status: s.dbStatus, persistence: persistence ? persistence.status() : null };
}

const SETUP_HELP = {
  connecting: 'Veritabanına bağlanılıyor…',
  provisioning: 'Firestore veritabanı oluşturuluyor, en fazla birkaç dakika sürer.',
  missing: 'Firestore veritabanı bulunamadı. Firebase Console → Build → Firestore Database → "Create database" ile oluşturun.',
  denied: 'Hizmet hesabının Firestore yetkisi yok. Firebase Console\'dan yeni bir özel anahtar oluşturup FIREBASE_SERVICE_ACCOUNT değerini güncelleyin.',
  datastore: 'Bu projedeki veritabanı Datastore modunda. PlayMatrix Firestore (Native/Standard) modu gerektirir.',
  volatile: 'Firestore yok ve Realtime Database\'e ulaşılamıyor. Firebase Console → Build → Firestore Database → "Create database" ile Firestore oluşturun (konum: eur3).',
  retired: 'Veriler Firestore\'a taşınmış ama Firestore şu an erişilemiyor. Firebase Console\'da Firestore veritabanını ve hizmet hesabı yetkisini kontrol edin.',
  error: 'Veritabanına geçici olarak ulaşılamıyor; sunucu otomatik olarak yeniden deniyor.',
  'no-credentials': 'FIREBASE_SERVICE_ACCOUNT ortam değişkeni eksik veya geçersiz.'
};

module.exports = { init, get: () => init(), parseServiceAccount, probe, connect, dbReady, flush, storageInfo, getAccessToken, SETUP_HELP, _internals: { copyToFirestore, activateFallback, afterFirestoreReady, probeFirestore, setTokenProvider: (fn) => { tokenOverride = fn; }, reset: () => { state = null; persistence = null; provisionTried = false; if (watchTimer) clearInterval(watchTimer); watchTimer = null; } } };
