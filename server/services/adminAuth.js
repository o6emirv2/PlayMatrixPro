'use strict';
/**
 * Yönetici girişi — 3 katman:
 *   1) Firebase oturumu: e-posta ADMIN_EMAILS listesinde (doğrulanmış) veya UID ADMIN_UIDS listesinde
 *   2) Panel şifresi (ADMIN_PASSWORD_HASH, scrypt)
 *   3) Güvenlik PIN'i (ADMIN_PIN_HASH, scrypt)
 * Başarılı girişte sunucu tarafında tutulan, süreli ve boşta kalınca düşen bir oturum anahtarı üretilir.
 * Hatalı denemeler UID ve IP bazında sayılır; 5 hatada 15 dakika kilitlenir ve denetim kaydına yazılır.
 */
const crypto = require('crypto');
const { EventEmitter } = require('events');
const env = require('../config/env');
const { fail } = require('../lib/errors');
const { TtlMap } = require('../lib/ttlMap');
const audit = require('./audit');

const tickets = new TtlMap({ ttlMs: 5 * 60000, max: 1000 });
const sessions = new Map();
const events = new EventEmitter(); // 'end' { token, reason }: oturum bitti; canlı yönetim odasındaki soketler çıkarılır
const failures = new TtlMap({ ttlMs: 15 * 60000, max: 10000 });
const MAX_FAILURES = 5;
const DEV_PASSWORD_HASH = 'dev-only';

/* ---------- scrypt yardımcıları ---------- */
function hashSecret(secret, { N = 16384, r = 8, p = 1 } = {}) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(secret).normalize('NFKC'), salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifySecret(secret, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  try {
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(String(secret || '').normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}

function devFallback(kind, input) {
  if (env.isProduction || !env.devAuth) return false;
  return kind === 'password' ? input === 'dev-admin' : input === '000000';
}

function configured() {
  if (!env.isProduction && env.devAuth) return true;
  return !!(env.admin.passwordHash && env.admin.pinHash);
}

/* ---------- kimlik ---------- */
function isAdminIdentity(decoded) {
  if (!decoded) return false;
  const uid = String(decoded.uid || '');
  const email = String(decoded.email || '').toLowerCase();
  if (uid && env.admin.uids.includes(uid)) return true;
  if (email && decoded.email_verified !== false && env.admin.emails.includes(email)) return true;
  if (!env.isProduction && env.devAuth && uid.startsWith('admin')) return true;
  return false;
}

function lockKey(kind, value) { return `${kind}:${value}`; }
function isLocked(uid, ip) {
  return (failures.get(lockKey('uid', uid)) || 0) >= MAX_FAILURES || (failures.get(lockKey('ip', ip)) || 0) >= MAX_FAILURES * 2;
}
function addFailure(uid, ip) {
  for (const k of [lockKey('uid', uid), lockKey('ip', ip)]) failures.set(k, (failures.get(k) || 0) + 1);
}
function clearFailures(uid) { failures.delete(lockKey('uid', uid)); }

/* ---------- adımlar ---------- */
function start(decoded, ip) {
  if (!configured()) throw fail(503, 'SERVICE_UNAVAILABLE', 'Admin şifreleri sunucuda tanımlı değil (ADMIN_PASSWORD_HASH / ADMIN_PIN_HASH).');
  if (!isAdminIdentity(decoded)) {
    audit.record('admin.login.denied', { actor: { uid: decoded?.uid, email: decoded?.email }, ip, details: { reason: 'not-admin' } });
    throw fail(403, 'FORBIDDEN', 'Bu hesap yönetici olarak tanımlı değil.');
  }
  if (isLocked(decoded.uid, ip)) throw fail(429, 'TOO_MANY_ATTEMPTS', 'Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.');
  const ticket = crypto.randomBytes(24).toString('hex');
  tickets.set(ticket, { uid: decoded.uid, email: decoded.email || '', stage: 'password', ip });
  const email = String(decoded.email || '');
  return { ticket, email: email.replace(/^(.{2}).*(@.*)$/, '$1•••$2'), next: 'password' };
}

function step(decoded, ip, ticketId, kind, value) {
  const t = tickets.get(String(ticketId || ''));
  if (!t || t.uid !== decoded.uid || t.stage !== kind) throw fail(401, 'AUTH_INVALID', 'Güvenlik adımı geçersiz veya süresi doldu. Baştan başla.');
  if (isLocked(decoded.uid, ip)) throw fail(429, 'TOO_MANY_ATTEMPTS', 'Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.');
  const stored = kind === 'password' ? env.admin.passwordHash : env.admin.pinHash;
  const ok = (stored && stored !== DEV_PASSWORD_HASH && verifySecret(value, stored)) || (!stored && devFallback(kind, String(value || '')));
  if (!ok) {
    addFailure(decoded.uid, ip);
    audit.record('admin.login.failed', { actor: { uid: decoded.uid, email: decoded.email }, ip, details: { step: kind } });
    const left = Math.max(0, MAX_FAILURES - (failures.get(lockKey('uid', decoded.uid)) || 0));
    throw fail(403, 'FORBIDDEN', left ? `${kind === 'password' ? 'Şifre' : 'PIN'} hatalı. Kalan deneme: ${left}.` : 'Çok fazla hatalı deneme. 15 dakika kilitlendi.');
  }
  if (kind === 'password') {
    t.stage = 'pin';
    tickets.set(ticketId, t);
    return { ticket: ticketId, next: 'pin' };
  }
  tickets.delete(ticketId);
  clearFailures(decoded.uid);
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const session = { token, uid: decoded.uid, email: decoded.email || '', ip, createdAt: now, lastSeen: now, expiresAt: now + env.admin.sessionHours * 3600000 };
  sessions.set(token, session);
  audit.record('admin.login.success', { actor: { uid: decoded.uid, email: decoded.email }, ip });
  return { sessionToken: token, expiresAt: session.expiresAt, idleMinutes: env.admin.idleMinutes };
}

function validate(token, decoded) {
  const s = sessions.get(String(token || ''));
  if (!s) return null;
  const now = Date.now();
  if (s.uid !== decoded?.uid) return null; // başka hesabın denemesi, sahibinin oturumunu düşürmesin
  if (expired(s, now)) { end(s.token, 'expired'); return null; }
  s.lastSeen = now;
  return s;
}

const expired = (s, now) => s.expiresAt < now || now - s.lastSeen > env.admin.idleMinutes * 60000;
function end(token, reason) { if (sessions.delete(token)) events.emit('end', { token, reason }); }
function logout(token) { end(String(token || ''), 'logout'); }
function activeSessions() { const now = Date.now(); return [...sessions.values()].filter((s) => s.expiresAt > now).map((s) => ({ email: s.email, ip: s.ip, createdAt: s.createdAt, lastSeen: s.lastSeen, expiresAt: s.expiresAt })); }

setInterval(() => { const now = Date.now(); for (const [k, s] of sessions) if (expired(s, now)) end(k, 'expired'); }, 60000).unref();

module.exports = { events, hashSecret, verifySecret, isAdminIdentity, start, step, validate, logout, activeSessions, configured };
