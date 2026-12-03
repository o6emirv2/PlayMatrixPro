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
      const db = getFirestore(app);
      try { db.settings({ ignoreUndefinedProperties: true }); } catch (_) { /* settings yalnızca bir kez ayarlanabilir */ }
      state = { mode: 'firestore', ready: true, db, auth: getAuth(app), FieldValue, projectId: serviceAccount.project_id };
      log.info('Firebase Admin hazır', { projectId: serviceAccount.project_id });
      return state;
    } catch (error) {
      log.error('Firebase Admin başlatılamadı', error);
    }
  }
  if (!env.isProduction) {
    const { MemoryFirestore, FieldValue } = require('../lib/memoryFirestore');
    state = { mode: 'memory', ready: true, db: new MemoryFirestore(), auth: createDevAuth(), FieldValue, projectId: 'dev-memory' };
    log.warn('Geliştirme modu: bellek içi veritabanı ve DEV kimlik doğrulama kullanılıyor (veriler yeniden başlatmada silinir).');
    return state;
  }
  log.error('FIREBASE_SERVICE_ACCOUNT eksik veya geçersiz. API istekleri 503 döndürecek.');
  state = { mode: 'disabled', ready: false, db: null, auth: null, FieldValue: null, projectId: null };
  return state;
}

module.exports = { init, get: () => init(), parseServiceAccount };
