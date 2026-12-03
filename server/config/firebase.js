'use strict';
/**
 * Firebase Admin bağlantısı.
 * - Üretim: FIREBASE_SERVICE_ACCOUNT zorunludur (JSON veya base64 JSON).
 * - Geliştirme: anahtar yoksa bellek içi Firestore + DEV_AUTH=1 ile sahte kimlik doğrulama.
 */
const env = require('./env');
const log = require('../lib/logger').child('firebase');

let state = null;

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
  const parse = (token) => {
    const parts = String(token || '').split(':');
    if (parts[0] !== 'dev' || !parts[1]) return null;
    const uid = parts[1].replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    if (!uid) return null;
    const existing = users.get(uid) || { uid, email: parts[2] || `${uid}@dev.local`, emailVerified: parts[3] !== '0', disabled: false, tokensValidAfterTime: 0 };
    users.set(uid, existing);
    return existing;
  };
  return {
    dev: true,
    async verifyIdToken(token) {
      const u = parse(token);
      if (!u) { const e = new Error('auth/argument-error'); e.code = 'auth/argument-error'; throw e; }
      if (u.disabled) { const e = new Error('auth/user-disabled'); e.code = 'auth/user-disabled'; throw e; }
      const now = Math.floor(Date.now() / 1000);
      return { uid: u.uid, user_id: u.uid, email: u.email, email_verified: !!u.emailVerified, iat: now, auth_time: now, exp: now + 3600, firebase: { sign_in_provider: 'password' } };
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

function init() {
  if (state) return state;
  const serviceAccount = parseServiceAccount(env.firebase.serviceAccountRaw);
  if (serviceAccount) {
    try {
      const { initializeApp, cert, getApps } = require('firebase-admin/app');
      const { getFirestore, FieldValue } = require('firebase-admin/firestore');
      const { getAuth } = require('firebase-admin/auth');
      const app = getApps()[0] || initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id || env.firebase.projectId });
      const dbId = env.firebase.databaseId && env.firebase.databaseId !== '(default)' ? env.firebase.databaseId : '';
      const db = dbId ? getFirestore(app, dbId) : getFirestore(app);
      try { db.settings({ ignoreUndefinedProperties: true }); } catch (_) { /* settings yalnızca bir kez ayarlanabilir */ }
      state = { mode: 'firestore', ready: true, db, auth: getAuth(app), FieldValue, projectId: serviceAccount.project_id, databaseId: dbId || '(default)', dbStatus: 'unknown', dbError: null, lastProbeAt: 0 };
      log.info('Firebase Admin hazır', { projectId: serviceAccount.project_id, databaseId: dbId || '(default)' });
      return state;
    } catch (error) {
      log.error('Firebase Admin başlatılamadı', error);
    }
  }
  if (!env.isProduction) {
    const { MemoryFirestore, FieldValue } = require('../lib/memoryFirestore');
    state = { mode: 'memory', ready: true, db: new MemoryFirestore(), auth: createDevAuth(), FieldValue, projectId: 'dev-memory', databaseId: 'memory', dbStatus: 'ok', dbError: null, lastProbeAt: Date.now() };
    log.warn('Geliştirme modu: bellek içi veritabanı ve DEV kimlik doğrulama kullanılıyor (veriler yeniden başlatmada silinir).');
    return state;
  }
  log.error('FIREBASE_SERVICE_ACCOUNT eksik veya geçersiz. API istekleri 503 döndürecek.');
  state = { mode: 'disabled', ready: false, db: null, auth: null, FieldValue: null, projectId: null, databaseId: null, dbStatus: 'no-credentials', dbError: 'FIREBASE_SERVICE_ACCOUNT eksik', lastProbeAt: Date.now() };
  return state;
}

/**
 * Veritabanına gerçekten erişilebiliyor mu? Firestore veritabanı projede oluşturulmamışsa her istek
 * "5 NOT_FOUND" ile düşer; bu durumda sunucu ayakta kalır, oyunculara bakım ekranı gösterilir ve
 * veritabanı oluşturulunca kendiliğinden tam kapasiteye geçer.
 * Durumlar: ok | missing | denied | datastore | error | no-credentials | unknown
 */
async function probe() {
  const s = init();
  if (s.mode !== 'firestore') return s.dbStatus === 'ok';
  const timeout = new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('Firestore yanıt vermedi (zaman aşımı)'), { code: 'TIMEOUT' })), 12000).unref?.());
  try {
    await Promise.race([s.db.collection('config').doc('system').get(), timeout]);
    s.dbStatus = 'ok';
    s.dbError = null;
  } catch (error) {
    const msg = String(error?.message || error);
    const code = error?.code;
    if (code === 5 || /NOT_FOUND/.test(msg)) s.dbStatus = 'missing';
    else if (code === 7 || /PERMISSION_DENIED/.test(msg)) s.dbStatus = 'denied';
    else if (/Datastore Mode/i.test(msg)) s.dbStatus = 'datastore';
    else s.dbStatus = 'error';
    s.dbError = msg.slice(0, 300);
  }
  s.lastProbeAt = Date.now();
  return s.dbStatus === 'ok';
}

const dbReady = () => { const s = init(); return !!(s.ready && s.dbStatus === 'ok'); };

const SETUP_HELP = {
  missing: 'Firestore veritabanı bulunamadı. Firebase Console → Build → Firestore Database → "Create database" (Native/Standard mod, konum: eur3 veya europe-west1) ile oluşturun. Sunucu 20 saniyede bir tekrar dener ve veritabanı açılınca kendiliğinden devam eder.',
  denied: 'Hizmet hesabının Firestore yetkisi yok. Google Cloud → IAM sayfasında hizmet hesabına "Cloud Datastore User" (veya Firebase Admin) rolünü verin ya da Firebase Console\'dan yeni bir özel anahtar oluşturup FIREBASE_SERVICE_ACCOUNT değerini güncelleyin.',
  datastore: 'Bu projedeki veritabanı Datastore modunda. PlayMatrix Firestore (Native/Standard) modu gerektirir; yeni bir Firestore veritabanı oluşturup FIRESTORE_DATABASE_ID ile adını verin.',
  error: 'Firestore\'a bağlanılamadı. Ağ, kimlik bilgisi ve proje ayarlarını kontrol edin.',
  'no-credentials': 'FIREBASE_SERVICE_ACCOUNT ortam değişkeni eksik veya geçersiz.'
};

module.exports = { init, get: () => init(), parseServiceAccount, probe, dbReady, SETUP_HELP };
