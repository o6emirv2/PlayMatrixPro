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

const configured = () => env.devAuth || !!(env.admin.passwordHash && env.admin.pinHash);

/** Yalnızca geliştirme ortamında, hash tanımlı değilse sabit değerler geçerlidir. */
function secretMatches(kind, value) {
  const stored = kind === 'password' ? env.admin.passwordHash : env.admin.pinHash;
  if (stored) return verifySecret(value, stored);
  return env.devAuth && value === (kind === 'password' ? 'dev-admin' : '000000');
}

/* ---------- kimlik ---------- */
function isAdminIdentity({ uid, email, email_verified: verified }) {
  if (env.admin.uids.includes(uid)) return true;
  if (email && verified !== false && env.admin.emails.includes(email.toLowerCase())) return true;
  return env.devAuth && uid.startsWith('admin');
}

const failuresOf = (key) => failures.get(key) || 0;
function assertUnlocked(uid, ip) {
  if (failuresOf(`uid:${uid}`) >= MAX_FAILURES || failuresOf(`ip:${ip}`) >= MAX_FAILURES * 2) throw fail(429, 'TOO_MANY_ATTEMPTS', 'Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.');
}

/* ---------- adımlar ---------- */
function start(decoded, ip) {
  if (!configured()) throw fail(503, 'SERVICE_UNAVAILABLE', 'Admin şifreleri sunucuda tanımlı değil (ADMIN_PASSWORD_HASH / ADMIN_PIN_HASH).');
  if (!isAdminIdentity(decoded)) {
    audit.record('admin.login.denied', { actor: decoded, ip });
    audit.runtimeEvent('warn', 'admin', `Yetkisiz hesap yönetici girişi denedi: ${decoded.email || decoded.uid} (${ip})`);
    throw fail(403, 'FORBIDDEN', 'Bu hesap yönetici olarak tanımlı değil.');
  }
  assertUnlocked(decoded.uid, ip);
  const ticket = crypto.randomBytes(24).toString('hex');
  tickets.set(ticket, { uid: decoded.uid, stage: 'password' });
  return { ticket };
}

/** kind: 'password' | 'pin' */
function step(decoded, ip, ticket, kind, value) {
  const t = tickets.get(ticket);
  if (!t || t.uid !== decoded.uid || t.stage !== kind) throw fail(401, 'AUTH_INVALID', 'Güvenlik adımı geçersiz veya süresi doldu. Baştan başla.');
  assertUnlocked(decoded.uid, ip);
  if (!secretMatches(kind, value)) {
    for (const key of [`uid:${decoded.uid}`, `ip:${ip}`]) failures.set(key, failuresOf(key) + 1);
    audit.record('admin.login.failed', { actor: decoded, ip, details: { step: kind } });
    audit.runtimeEvent('warn', 'admin', `Yönetici girişinde hatalı ${kind === 'password' ? 'şifre' : 'PIN'}: ${decoded.email || decoded.uid} (${ip})`);
    const left = Math.max(0, MAX_FAILURES - failuresOf(`uid:${decoded.uid}`));
    throw fail(403, 'FORBIDDEN', left ? `${kind === 'password' ? 'Şifre' : 'PIN'} hatalı. Kalan deneme: ${left}.` : 'Çok fazla hatalı deneme. 15 dakika kilitlendi.');
  }
  if (kind === 'password') { tickets.set(ticket, { ...t, stage: 'pin' }); return { ticket }; }
  tickets.delete(ticket);
  failures.delete(`uid:${decoded.uid}`);
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const session = { token, uid: decoded.uid, email: decoded.email || '', ip, createdAt: now, lastSeen: now, expiresAt: now + env.admin.sessionHours * 3600000 };
  sessions.set(token, session);
  audit.record('admin.login.success', { actor: decoded, ip });
  return { sessionToken: token, expiresAt: session.expiresAt };
}

function validate(token, decoded) {
  const s = sessions.get(token);
  const now = Date.now();
  if (!s || s.uid !== decoded.uid) return null; // başka hesabın denemesi, sahibinin oturumunu düşürmesin
  if (expired(s, now)) { end(s.token, 'expired'); return null; }
  s.lastSeen = now;
  return s;
}

const expired = (s, now) => s.expiresAt < now || now - s.lastSeen > env.admin.idleMinutes * 60000;
function end(token, reason) { if (sessions.delete(token)) events.emit('end', { token, reason }); }
function logout(token) { end(token, 'logout'); }
function activeSessions() {
  const now = Date.now();
  return [...sessions.values()].filter((s) => !expired(s, now)).map(({ email, ip, createdAt, lastSeen, expiresAt }) => ({ email, ip, createdAt, lastSeen, expiresAt }));
}

setInterval(() => { const now = Date.now(); for (const [k, s] of sessions) if (expired(s, now)) end(k, 'expired'); }, 60000).unref();

module.exports = { events, hashSecret, verifySecret, isAdminIdentity, start, step, validate, logout, activeSessions, configured };
