'use strict';
/** Kullanıcı profili: oluşturma, okuma (önbellekli), güncelleme, herkese açık görünüm. */
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const { TtlMap } = require('../lib/ttlMap');
const V = require('../lib/validate');
const catalog = require('../../shared/catalog');
const levels = require('./levels');
const { configService } = require('./configService');

const cache = new TtlMap({ ttlMs: 15000, max: 20000 });
const lastSeenWrites = new TtlMap({ ttlMs: 5 * 60000, max: 50000 });
const USERNAME_CHANGE_LIMIT = 3;

const emptyStats = () => ({
  crash: { played: 0, wins: 0, losses: 0, wagered: 0, won: 0, best: 0 },
  chess: { played: 0, wins: 0, losses: 0, draws: 0, wagered: 0, won: 0 },
  pisti: { played: 0, wins: 0, losses: 0, draws: 0, wagered: 0, won: 0 }
});

function db() {
  const s = fb.get();
  if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE');
  return s.db;
}
const usersCol = () => db().collection('users');

function invalidate(uid) { cache.delete(uid); }

async function getUser(uid, { fresh = false } = {}) {
  if (!uid) return null;
  if (!fresh) { const hit = cache.get(uid); if (hit !== undefined) return hit; }
  const snap = await usersCol().doc(uid).get();
  const data = snap.exists ? { ...snap.data(), uid } : null;
  cache.set(uid, data);
  return data;
}

function primeCache(uid, data) { if (uid && data) cache.set(uid, { ...data, uid }); }

function isBanned(user) {
  const st = user?.status || {};
  if (!st.banned) return false;
  if (st.banUntil && st.banUntil < Date.now()) return false;
  return true;
}
function isMuted(user) { return Number(user?.status?.mutedUntil || 0) > Date.now(); }

function publicProfile(user, extra = {}) {
  if (!user) return null;
  const p = levels.progressOf(user.totalWagered);
  const stats = user.stats || emptyStats();
  const sum = (k) => ['crash', 'chess', 'pisti'].reduce((acc, g) => acc + Number(stats[g]?.[k] || 0), 0);
  return {
    uid: user.uid,
    username: user.username,
    avatar: catalog.isAvatar(user.avatar) ? user.avatar : catalog.DEFAULT_AVATAR,
    frame: catalog.frameUnlocked(user.frame, p.level) ? Number(user.frame || 0) : 0,
    level: p.level,
    tier: p.tier,
    tierKey: p.tierKey,
    createdAt: user.createdAt || 0,
    stats: {
      played: sum('played'),
      wins: sum('wins'),
      crash: { played: stats.crash?.played || 0, wins: stats.crash?.wins || 0, best: stats.crash?.best || 0 },
      chess: { played: stats.chess?.played || 0, wins: stats.chess?.wins || 0, draws: stats.chess?.draws || 0 },
      pisti: { played: stats.pisti?.played || 0, wins: stats.pisti?.wins || 0, draws: stats.pisti?.draws || 0 }
    },
    ...extra
  };
}

function privateProfile(user) {
  if (!user) return null;
  const p = levels.progressOf(user.totalWagered);
  const cfg = configService.get();
  return {
    ...publicProfile(user),
    email: user.email || '',
    emailVerified: !!user.emailVerified,
    fullName: user.fullName || '',
    balance: Math.max(0, Math.trunc(Number(user.balance) || 0)),
    totalWagered: Math.trunc(Number(user.totalWagered) || 0),
    progress: p,
    statsDetail: user.stats || emptyStats(),
    recentGames: Array.isArray(user.recentGames) ? user.recentGames.slice(0, 20) : [],
    rewards: {
      signup: { amount: cfg.rewards.signup, claimed: !!user.rewards?.signupAt, at: user.rewards?.signupAt || 0 },
      emailVerify: { amount: cfg.rewards.emailVerify, claimed: !!user.rewards?.emailVerifyAt, at: user.rewards?.emailVerifyAt || 0 }
    },
    usernameChangesLeft: Math.max(0, USERNAME_CHANGE_LIMIT - Number(user.usernameChanges || 0)),
    settings: { theme: user.settings?.theme || '', sound: user.settings?.sound !== false, dmPolicy: user.settings?.dmPolicy === 'all' ? 'all' : 'friends', showInFeed: user.settings?.showInFeed !== false },
    blocked: Array.isArray(user.blocked) ? user.blocked.slice(0, 200) : [],
    muted: isMuted(user) ? { until: user.status.mutedUntil, reason: user.status.muteReason || '' } : null,
    lastBroadcastReadAt: Number(user.lastBroadcastReadAt || 0),
    hasOpenStakes: !!user.hasOpenStakes,
    updatedAt: Number(user.updatedAt || 0)
  };
}

/** İlk girişte profil oluşturma + kayıt ödülü (tek işlem). */
async function createProfile({ uid, email, emailVerified, username, fullName }) {
  const { username: name, usernameLower } = V.username(username);
  const full = V.cleanText(fullName || '', 60);
  const cfg = configService.get();
  const signup = cfg.rewards.signup;
  const ref = usersCol().doc(uid);
  const nameRef = db().collection('usernames').doc(usernameLower);
  const ledgerRef = db().collection('ledger').doc(`signup_${uid}`);
  const now = Date.now();
  let created = null;
  await db().runTransaction(async (tx) => {
    const [userSnap, nameSnap] = await Promise.all([tx.get(ref), tx.get(nameRef)]);
    if (userSnap.exists) throw fail(409, 'PROFILE_EXISTS');
    if (nameSnap.exists && nameSnap.data().uid !== uid) throw fail(409, 'USERNAME_TAKEN');
    created = {
      uid,
      email: String(email || '').toLowerCase(),
      emailVerified: !!emailVerified,
      username: name,
      usernameLower,
      fullName: full,
      avatar: catalog.AVATARS[Math.floor(Math.random() * catalog.AVATARS.length)].id,
      frame: 0,
      balance: signup,
      totalWagered: 0,
      level: 1,
      stats: emptyStats(),
      recentGames: [],
      openStakes: {},
      hasOpenStakes: false,
      rewards: { signupAt: now, emailVerifyAt: 0 },
      usernameChanges: 0,
      status: { banned: false, banReason: '', banUntil: 0, mutedUntil: 0, muteReason: '', sessionsRevokedAt: 0 },
      settings: { theme: '', sound: true, dmPolicy: 'friends', showInFeed: true },
      blocked: [],
      lastBroadcastReadAt: now,
      createdAt: now,
      updatedAt: now,
      lastSeenAt: now
    };
    tx.set(ref, created);
    tx.set(nameRef, { uid, username: name, at: now });
    if (signup > 0) tx.set(ledgerRef, { uid, delta: signup, balanceAfter: signup, reason: 'signup_bonus', at: now });
  });
  primeCache(uid, created);
  return created;
}

async function changeUsername(uid, rawName) {
  const { username: name, usernameLower } = V.username(rawName);
  const ref = usersCol().doc(uid);
  const newRef = db().collection('usernames').doc(usernameLower);
  let updated = null;
  await db().runTransaction(async (tx) => {
    const [userSnap, nameSnap] = await Promise.all([tx.get(ref), tx.get(newRef)]);
    if (!userSnap.exists) throw fail(404, 'PROFILE_REQUIRED');
    const user = userSnap.data();
    if (user.usernameLower === usernameLower) {
      if (user.username === name) { updated = user; return; }
      // yalnızca büyük/küçük harf değişikliği: hak düşmez
      tx.update(ref, { username: name, updatedAt: Date.now() });
      tx.set(newRef, { uid, username: name, at: Date.now() });
      updated = { ...user, username: name };
      return;
    }
    if (Number(user.usernameChanges || 0) >= USERNAME_CHANGE_LIMIT) throw fail(409, 'USERNAME_CHANGE_LIMIT');
    if (nameSnap.exists && nameSnap.data().uid !== uid) throw fail(409, 'USERNAME_TAKEN');
    tx.set(newRef, { uid, username: name, at: Date.now() });
    if (user.usernameLower) tx.delete(db().collection('usernames').doc(user.usernameLower));
    const changes = Number(user.usernameChanges || 0) + 1;
    tx.update(ref, { username: name, usernameLower, usernameChanges: changes, updatedAt: Date.now() });
    updated = { ...user, username: name, usernameLower, usernameChanges: changes };
  });
  invalidate(uid);
  return updated;
}

async function isUsernameAvailable(rawName, uid = '') {
  const { usernameLower } = V.username(rawName);
  const snap = await db().collection('usernames').doc(usernameLower).get();
  return !snap.exists || snap.data().uid === uid;
}

async function updateProfile(uid, input = {}) {
  const user = await getUser(uid, { fresh: true });
  if (!user) throw fail(404, 'PROFILE_REQUIRED');
  const patch = { updatedAt: Date.now() };
  if (input.fullName !== undefined) patch.fullName = V.cleanText(input.fullName, 60);
  if (input.avatar !== undefined) {
    if (!catalog.isAvatar(input.avatar)) throw fail(400, 'VALIDATION', 'Avatar geçersiz.');
    patch.avatar = input.avatar;
  }
  if (input.frame !== undefined) {
    const frame = V.int(input.frame, { min: 0, max: 100, field: 'Çerçeve' });
    const level = levels.levelFromWagered(user.totalWagered);
    if (!catalog.frameUnlocked(frame, level)) throw fail(403, 'FORBIDDEN', 'Bu çerçevenin kilidi henüz açılmadı.');
    patch.frame = frame;
  }
  if (input.settings && typeof input.settings === 'object') {
    const s = input.settings;
    if (s.theme !== undefined) patch['settings.theme'] = ['', 'cuha', 'gece', 'bordo', 'obsidyen'].includes(s.theme) ? s.theme : '';
    if (s.sound !== undefined) patch['settings.sound'] = V.bool(s.sound);
    if (s.dmPolicy !== undefined) patch['settings.dmPolicy'] = s.dmPolicy === 'all' ? 'all' : 'friends';
    if (s.showInFeed !== undefined) patch['settings.showInFeed'] = V.bool(s.showInFeed);
  }
  await usersCol().doc(uid).update(patch);
  invalidate(uid);
  return getUser(uid, { fresh: true });
}

/** E-posta doğrulama durumunu Firebase Auth ile eşitler. */
async function syncEmailVerified(uid, verified) {
  const user = await getUser(uid);
  if (!user || !!user.emailVerified === !!verified) return user;
  await usersCol().doc(uid).update({ emailVerified: !!verified, updatedAt: Date.now() });
  invalidate(uid);
  return getUser(uid, { fresh: true });
}

/** Son görülme: yazma maliyetini azaltmak için 5 dakikada en fazla bir kez. */
function touchLastSeen(uid) {
  if (!uid || lastSeenWrites.has(uid)) return;
  lastSeenWrites.set(uid, true);
  const s = fb.get();
  if (!s.db) return;
  s.db.collection('users').doc(uid).update({ lastSeenAt: Date.now() }).catch(() => null);
}

async function findByUsernamePrefix(prefix, limit = 10) {
  const q = V.lowerTr(V.cleanText(prefix, 16));
  if (q.length < 2) return [];
  const snap = await usersCol().where('usernameLower', '>=', q).where('usernameLower', '<=', `${q}`).limit(limit).get();
  return snap.docs.map((d) => ({ ...d.data(), uid: d.id })).filter((u) => !isBanned(u));
}

async function getMany(uids = []) {
  const unique = [...new Set(uids.filter(Boolean))].slice(0, 300);
  const out = new Map();
  const missing = [];
  for (const id of unique) { const hit = cache.get(id); if (hit !== undefined) { if (hit) out.set(id, hit); } else missing.push(id); }
  for (let i = 0; i < missing.length; i += 100) {
    const refs = missing.slice(i, i + 100).map((id) => usersCol().doc(id));
    const snaps = refs.length ? await db().getAll(...refs) : [];
    for (const s of snaps) { const data = s.exists ? { ...s.data(), uid: s.id } : null; cache.set(s.id, data); if (data) out.set(s.id, data); }
  }
  return out;
}

module.exports = {
  getUser, getMany, primeCache, invalidate, createProfile, changeUsername, isUsernameAvailable, updateProfile,
  syncEmailVerified, touchLastSeen, publicProfile, privateProfile, isBanned, isMuted, findByUsernamePrefix,
  emptyStats, USERNAME_CHANGE_LIMIT
};
