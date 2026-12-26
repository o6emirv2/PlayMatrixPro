'use strict';
/** Kimlik doğrulama ara katmanları. Firebase ID token'ı Authorization: Bearer başlığıyla gelir (çerez kullanılmaz). */
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const users = require('../services/users');
const adminAuth = require('../services/adminAuth');

const tokenCache = new Map();
let lastPrune = Date.now();

function bearer(req) {
  const h = String(req.headers.authorization || '');
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

async function verifyToken(token) {
  if (!token || token.length > 4096) return null;
  const now = Date.now();
  if (now - lastPrune > 60000) { for (const [k, v] of tokenCache) if (v.exp * 1000 <= now) tokenCache.delete(k); lastPrune = now; }
  const hit = tokenCache.get(token);
  if (hit && hit.exp * 1000 > now) return hit;
  const s = fb.get();
  if (!s.auth) throw fail(503, 'SERVICE_UNAVAILABLE');
  try {
    const decoded = await s.auth.verifyIdToken(token);
    if (tokenCache.size > 20000) tokenCache.delete(tokenCache.keys().next().value);
    tokenCache.set(token, decoded);
    return decoded;
  } catch (error) {
    // Google'ın imza anahtarları indirilemediyse belirteç geçersiz sayılmaz; oyuncunun oturumu kapanmamalı
    if (/fetching public keys/i.test(String(error.message))) throw fail(503, 'SERVICE_UNAVAILABLE');
    return null;
  }
}

async function attach(req) {
  if (req.auth !== undefined) return req.auth;
  req.auth = await verifyToken(bearer(req));
  return req.auth;
}

async function requireAuth(req, _res, next) {
  const decoded = await attach(req);
  if (!decoded) throw fail(401, 'AUTH_INVALID');
  req.uid = decoded.uid;
  next();
}

/**
 * Oturum "tüm cihazlardan çık" ya da yönetici işlemiyle kapatıldı mı? Belirteç zamanı saniye çözünürlüğünde
 * olduğu için aynı saniyede yeniden giriş yapan kullanıcı dışarıda kalmasın diye saniye bazında karşılaştırılır.
 */
function sessionRevoked(user, decoded) {
  const revokedAt = Number(user?.status?.sessionsRevokedAt || 0);
  return revokedAt > 0 && Number(decoded?.iat || 0) < Math.floor(revokedAt / 1000);
}

function checkUserStatus(user, decoded) {
  if (users.isBanned(user)) {
    const st = user.status || {};
    throw fail(403, 'ACCOUNT_BANNED', `Hesabın askıya alındı${st.banReason ? `: ${st.banReason}` : '.'}${st.banUntil ? ` Bitiş: ${new Date(st.banUntil).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })}` : ''}`);
  }
  if (sessionRevoked(user, decoded)) throw fail(401, 'AUTH_INVALID', 'Oturumun sonlandırıldı. Lütfen tekrar giriş yap.');
}

async function requireUser(req, res, next) {
  const decoded = await attach(req);
  if (!decoded) throw fail(401, 'AUTH_INVALID');
  const user = await users.getUser(decoded.uid);
  if (!user) throw fail(403, 'PROFILE_REQUIRED');
  checkUserStatus(user, decoded);
  if (decoded.email_verified && !user.emailVerified) users.markEmailVerified(decoded.uid).catch(() => null);
  users.touchLastSeen(decoded.uid);
  req.uid = decoded.uid;
  req.user = user;
  next();
}

async function requireAdmin(req, _res, next) {
  const decoded = await attach(req);
  if (!decoded) throw fail(401, 'AUTH_INVALID');
  if (!adminAuth.isAdminIdentity(decoded)) throw fail(403, 'FORBIDDEN');
  const session = adminAuth.validate(req.headers['x-admin-session'], decoded);
  if (!session) throw fail(401, 'AUTH_INVALID', 'Yönetici oturumu yok veya süresi doldu. Tekrar giriş yap.');
  req.uid = decoded.uid;
  req.admin = { uid: decoded.uid, email: decoded.email || session.email, session };
  next();
}

module.exports = { verifyToken, requireAuth, requireUser, requireAdmin, sessionRevoked };
