'use strict';
/**
 * Kimlik uç noktaları.
 * - E-posta ile giriş/kayıt istemcide Firebase Auth SDK ile yapılır.
 * - Kullanıcı adı ile giriş: e-posta adresini istemciye sızdırmamak için sunucu şifreyi Firebase'e doğrulatır
 *   ve tek kullanımlık "custom token" döndürür.
 * - /me/bootstrap: Firebase hesabı açıldıktan sonra profil + kayıt ödülü oluşturur.
 */
const express = require('express');
const env = require('../config/env');
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const V = require('../lib/validate');
const { TtlMap } = require('../lib/ttlMap');
const log = require('../lib/logger').child('auth');
const users = require('../services/users');
const { configService } = require('../services/configService');
const { requireAuth } = require('../middleware/auth');
const { limiter, visitorKey } = require('../middleware/security');
const realtime = require('../realtime/socket');

const router = express.Router();
const signupsByVisitor = new TtlMap({ ttlMs: 24 * 3600000, max: 50000 });
const failedByName = new TtlMap({ ttlMs: 30 * 60000, max: 50000 });

const loginLimiter = limiter({ windowMs: 15 * 60000, max: 12, code: 'TOO_MANY_ATTEMPTS' });

/** Şifreyi Firebase'e doğrulatır: doğruysa hesabın UID'si, yanlışsa boş metin döner. */
async function verifyPasswordWithFirebase(email, password) {
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(env.firebase.web.apiKey)}`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Referer: `${env.siteUrl}/` },
      body: JSON.stringify({ email, password, returnSecureToken: false }),
      signal: AbortSignal.timeout(8000)
    });
  } catch (error) {
    log.error('Firebase giriş servisine ulaşılamadı', error);
    throw fail(503, 'SERVICE_UNAVAILABLE');
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.localId) return data.localId;
  const code = String(data?.error?.message || '').split(' ')[0];
  if (code === 'TOO_MANY_ATTEMPTS_TRY_LATER') throw fail(429, 'TOO_MANY_ATTEMPTS');
  if (code === 'USER_DISABLED') throw fail(403, 'ACCOUNT_BANNED');
  if (['INVALID_LOGIN_CREDENTIALS', 'INVALID_PASSWORD', 'EMAIL_NOT_FOUND', 'INVALID_EMAIL'].includes(code)) return '';
  log.warn('Beklenmeyen Firebase giriş yanıtı', { status: res.status, code });
  throw fail(503, 'SERVICE_UNAVAILABLE', 'Giriş servisi şu an yanıt vermiyor. E-posta adresinle giriş yapmayı dene.');
}

async function passwordMatches(uid, password) {
  const { auth } = fb.get();
  if (auth.dev) return true; // geliştirme kimlik doğrulamasında şifre yoktur
  const record = await auth.getUser(uid).catch((error) => { if (error.code !== 'auth/user-not-found') throw error; });
  return !!record?.email && await verifyPasswordWithFirebase(record.email, password) === uid;
}

/** Kullanıcı adı + şifre ile giriş → custom token. */
router.post('/auth/login', loginLimiter, async (req, res) => {
  const identifier = V.cleanText(req.body?.identifier, 64);
  const password = String(req.body?.password || '');
  if (!identifier || !password || password.length > 128) throw fail(400, 'LOGIN_FAILED');
  if (identifier.includes('@')) throw fail(400, 'VALIDATION', 'E-posta ile giriş doğrudan yapılır.');
  const s = fb.get();
  if (!s.db || !s.auth) throw fail(503, 'SERVICE_UNAVAILABLE');
  const name = V.lowerTr(identifier);
  const failures = failedByName.get(name) || 0;
  if (failures >= 8) throw fail(429, 'TOO_MANY_ATTEMPTS');
  // "Ismail" hem "ısmail" hem "ismail" olabilir: şifre hangisine aitse o hesap açılır
  const found = await Promise.all(V.nameKeys(identifier).map((key) => s.db.collection('usernames').doc(key).get()));
  for (const { uid } of found.filter((snap) => snap.exists).map((snap) => snap.data())) {
    if (await passwordMatches(uid, password)) {
      failedByName.delete(name);
      return res.json({ ok: true, customToken: await s.auth.createCustomToken(uid) });
    }
  }
  failedByName.set(name, failures + 1);
  throw fail(401, 'LOGIN_FAILED');
});

router.get('/auth/username-available', limiter({ windowMs: 60000, max: 40 }), async (req, res) => {
  try {
    const available = await users.isUsernameAvailable(req.query.name);
    res.json({ ok: true, available });
  } catch (error) {
    if (error.status === 400) return res.json({ ok: true, available: false, reason: error.message });
    throw error;
  }
});

/** Profil oluşturma (ilk giriş). Profil varsa mevcut profili döndürür. */
router.post('/me/bootstrap', limiter({ windowMs: 3600000, max: 20 }), requireAuth, async (req, res) => {
  const existing = await users.getUser(req.uid, { fresh: true });
  if (existing) {
    realtime.attachProfile(req.uid);
    return res.json({ ok: true, created: false, profile: users.privateProfile(existing) });
  }
  const visitor = visitorKey(req);
  const signups = signupsByVisitor.get(visitor) || 0;
  if (env.isProduction && signups >= configService.get().security.maxSignupsPerIp) throw fail(429, 'RATE_LIMITED', 'Bu ağdan bugün çok fazla hesap oluşturuldu. Yarın tekrar dene.');
  const created = await users.createProfile({
    uid: req.uid,
    email: req.auth.email || '',
    emailVerified: !!req.auth.email_verified,
    username: req.body?.username,
    fullName: req.body?.fullName
  });
  signupsByVisitor.set(visitor, signups + 1);
  realtime.attachProfile(req.uid);
  res.status(201).json({ ok: true, created: true, profile: users.privateProfile(created) });
});

/** Yalnızca geliştirme: sahte oturum. */
if (env.devAuth) {
  router.post('/dev/login', async (req, res) => {
    const name = V.cleanText(req.body?.name || 'oyuncu', 24).replace(/[^a-zA-Z0-9_]/g, '') || 'oyuncu';
    const uid = `${name.toLowerCase()}uid0`.slice(0, 40).padEnd(8, '0');
    const verified = req.body?.verified !== false;
    res.json({ ok: true, token: `dev:${uid}:${name.toLowerCase()}@dev.local:${verified ? 1 : 0}:${Date.now()}`, uid });
  });
}

module.exports = router;
