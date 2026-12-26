'use strict';
/** Kullanıcı profili: oluşturma, okuma (önbellekli), güncelleme, herkese açık görünüm. */
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const { TtlMap } = require('../lib/ttlMap');
const { isProfane } = require('../lib/textFilter');
const V = require('../lib/validate');
const catalog = require('../../shared/catalog');
const levels = require('./levels');
const { configService, THEMES } = require('./configService');

const cache = new TtlMap({ ttlMs: 15000, max: 20000 });
const lastSeenWrites = new TtlMap({ ttlMs: 5 * 60000, max: 50000 });
const USERNAME_CHANGE_LIMIT = 3;
const GAMES = ['blackjack', 'crash', 'chess', 'pisti'];

const emptyStats = () => ({
  blackjack: { played: 0, wins: 0, losses: 0, draws: 0, wagered: 0, won: 0 },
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
const nameDoc = (key) => db().collection('usernames').doc(key);

function invalidate(uid) { cache.delete(uid); }

async function getUser(uid, { fresh = false } = {}) {
  if (!uid) return null;
  if (!fresh) { const hit = cache.get(uid); if (hit !== undefined) return hit; }
  const snap = await usersCol().doc(uid).get();
  const data = snap.exists ? { ...snap.data(), uid } : null;
  cache.set(uid, data);
  return data;
}

async function getMany(uids) {
  const unique = [...new Set(uids.filter(Boolean))].slice(0, 300);
  const out = new Map();
  const missing = [];
  for (const id of unique) { const hit = cache.get(id); if (hit !== undefined) { if (hit) out.set(id, hit); } else missing.push(id); }
  for (let i = 0; i < missing.length; i += 100) {
    const snaps = await db().getAll(...missing.slice(i, i + 100).map((id) => usersCol().doc(id)));
    for (const s of snaps) { const data = s.exists ? { ...s.data(), uid: s.id } : null; cache.set(s.id, data); if (data) out.set(s.id, data); }
  }
  return out;
}

function isBanned(user) {
  const st = user?.status || {};
  return !!st.banned && !(st.banUntil && st.banUntil < Date.now());
}
function isMuted(user) { return Number(user?.status?.mutedUntil || 0) > Date.now(); }

function publicProfile(user) {
  const p = levels.progressOf(user.totalWagered);
  const stats = { ...emptyStats(), ...user.stats };
  const sum = (k) => GAMES.reduce((total, g) => total + Number(stats[g][k] || 0), 0);
  const pick = (g, extra) => ({ played: stats[g].played || 0, wins: stats[g].wins || 0, [extra]: stats[g][extra] || 0 });
  return {
    uid: user.uid,
    username: user.username,
    avatar: catalog.isAvatar(user.avatar) ? user.avatar : catalog.DEFAULT_AVATAR,
    frame: catalog.frameUnlocked(user.frame, p.level) ? Number(user.frame || 0) : 0,
    level: p.level,
    tier: p.tier,
    tierKey: p.tierKey,
    createdAt: user.createdAt || 0,
    stats: { played: sum('played'), wins: sum('wins'), blackjack: pick('blackjack', 'draws'), crash: pick('crash', 'best'), chess: pick('chess', 'draws'), pisti: pick('pisti', 'draws') }
  };
}

function privateProfile(user) {
  const { rewards } = configService.get();
  return {
    ...publicProfile(user),
    email: user.email || '',
    emailVerified: !!user.emailVerified,
    fullName: user.fullName || '',
    balance: Math.max(0, Math.trunc(Number(user.balance) || 0)),
    totalWagered: Math.trunc(Number(user.totalWagered) || 0),
    progress: levels.progressOf(user.totalWagered),
    statsDetail: { ...emptyStats(), ...user.stats },
    recentGames: Array.isArray(user.recentGames) ? user.recentGames.slice(0, 20) : [],
    rewards: {
      signup: { amount: rewards.signup, claimed: !!user.rewards?.signupAt, at: user.rewards?.signupAt || 0 },
      emailVerify: { amount: rewards.emailVerify, claimed: !!user.rewards?.emailVerifyAt, at: user.rewards?.emailVerifyAt || 0 }
    },
    usernameChangesLeft: Math.max(0, USERNAME_CHANGE_LIMIT - Number(user.usernameChanges || 0)),
    settings: { theme: user.settings?.theme || '', dmPolicy: user.settings?.dmPolicy === 'all' ? 'all' : 'friends', showInFeed: user.settings?.showInFeed !== false },
    blocked: Array.isArray(user.blocked) ? user.blocked.slice(0, 200) : [],
    muted: isMuted(user) ? { until: user.status.mutedUntil, reason: user.status.muteReason || '' } : null,
    updatedAt: Number(user.updatedAt || 0)
  };
}

/* ------------------------------ Kullanıcı adı ------------------------------ */
/** Biçim, yetkili taklidi ve küfür denetiminden geçmiş ad. */
function allowedName(rawName) {
  const name = V.username(rawName);
  if (isProfane(name.username)) throw fail(400, 'USERNAME_RESERVED');
  return name;
}

/** Ad, yalnızca ı/i farkıyla aynı okunan biçimleriyle birlikte başka bir oyuncuda olmamalıdır. */
async function assertNameFree(tx, name, uid) {
  const snaps = await Promise.all(V.nameKeys(name).map((key) => tx.get(nameDoc(key))));
  if (snaps.some((s) => s.exists && s.data().uid !== uid)) throw fail(409, 'USERNAME_TAKEN');
}

async function isUsernameAvailable(rawName) {
  const snaps = await db().getAll(...V.nameKeys(allowedName(rawName).username).map(nameDoc));
  return snaps.every((s) => !s.exists);
}

/** Oyuncunun kendi değişikliği hakkından düşer; yöneticinin yaptığı (free) düşmez. */
async function changeUsername(uid, rawName, { free = false } = {}) {
  const { username, usernameLower } = allowedName(rawName);
  const ref = usersCol().doc(uid);
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw fail(403, 'PROFILE_REQUIRED');
    const user = snap.data();
    if (user.username === username) return;
    await assertNameFree(tx, username, uid);
    const patch = { username, usernameLower, updatedAt: Date.now() };
    const sameKey = user.usernameLower === usernameLower; // yalnızca büyük/küçük harf değişikliği hak düşürmez
    if (!free && !sameKey) {
      const used = Number(user.usernameChanges || 0);
      if (used >= USERNAME_CHANGE_LIMIT) throw fail(409, 'USERNAME_CHANGE_LIMIT');
      patch.usernameChanges = used + 1;
    }
    if (user.usernameLower && !sameKey) tx.delete(nameDoc(user.usernameLower));
    tx.set(nameDoc(usernameLower), { uid, username, at: Date.now() });
    tx.update(ref, patch);
  });
  invalidate(uid);
}

/** Ad başlangıcıyla arama; büyük/küçük harf ve ı/i farkı gözetilmez. */
async function findByName(prefix, limit) {
  const variants = V.nameVariants(prefix).filter(Boolean);
  const snaps = await Promise.all(variants.map((v) => usersCol().where('usernameLower', '>=', v).where('usernameLower', '<=', `${v}\uf8ff`).limit(limit).get()));
  const found = new Map();
  for (const snap of snaps) for (const d of snap.docs) found.set(d.id, { ...d.data(), uid: d.id });
  return [...found.values()];
}

/* ------------------------------ Oluşturma ve güncelleme ------------------------------ */
/** İlk girişte profil oluşturma + kayıt ödülü (tek işlem). */
async function createProfile({ uid, email, emailVerified, username: rawName, fullName }) {
  const { username, usernameLower } = allowedName(rawName);
  const signup = configService.get().rewards.signup;
  const ref = usersCol().doc(uid);
  const now = Date.now();
  const profile = {
    uid,
    email: String(email || '').toLowerCase(),
    emailVerified: !!emailVerified,
    username,
    usernameLower,
    fullName: V.cleanText(fullName, 60),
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
    settings: { theme: '', dmPolicy: 'friends', showInFeed: true },
    blocked: [],
    lastBroadcastReadAt: now,
    createdAt: now,
    updatedAt: now,
    lastSeenAt: now
  };
  await db().runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) throw fail(409, 'PROFILE_EXISTS');
    await assertNameFree(tx, username, uid);
    tx.set(ref, profile);
    tx.set(nameDoc(usernameLower), { uid, username, at: now });
    if (signup > 0) tx.set(db().collection('ledger').doc(`signup_${uid}`), { uid, delta: signup, balanceAfter: signup, reason: 'signup_bonus', at: now });
  });
  cache.set(uid, profile);
  return profile;
}

async function updateProfile(uid, input) {
  const patch = { updatedAt: Date.now() };
  if (input.fullName !== undefined) patch.fullName = V.cleanText(input.fullName, 60);
  if (input.avatar !== undefined) {
    if (!catalog.isAvatar(input.avatar)) throw fail(400, 'VALIDATION', 'Avatar geçersiz.');
    patch.avatar = input.avatar;
  }
  if (input.frame !== undefined) {
    const frame = V.int(input.frame, { field: 'Çerçeve' });
    const user = await getUser(uid, { fresh: true });
    if (!catalog.frameUnlocked(frame, levels.levelFromWagered(user.totalWagered))) throw fail(403, 'FORBIDDEN', 'Bu çerçevenin kilidi henüz açılmadı.');
    patch.frame = frame;
  }
  const { theme, dmPolicy, showInFeed } = input.settings || {};
  if (theme !== undefined) patch['settings.theme'] = THEMES.includes(theme) ? theme : '';
  if (dmPolicy !== undefined) patch['settings.dmPolicy'] = dmPolicy === 'all' ? 'all' : 'friends';
  if (showInFeed !== undefined) patch['settings.showInFeed'] = V.bool(showInFeed);
  await usersCol().doc(uid).update(patch);
  return getUser(uid, { fresh: true });
}

/** Firebase'de doğrulanan e-posta adresini profile işler. */
async function markEmailVerified(uid) {
  await usersCol().doc(uid).update({ emailVerified: true, updatedAt: Date.now() });
  invalidate(uid);
}

/** Son görülme: yazma maliyetini azaltmak için 5 dakikada en fazla bir kez. */
function touchLastSeen(uid) {
  if (lastSeenWrites.has(uid)) return;
  lastSeenWrites.set(uid, true);
  usersCol().doc(uid).update({ lastSeenAt: Date.now() }).catch(() => null);
}

module.exports = {
  getUser, getMany, findByName, invalidate, createProfile, changeUsername, isUsernameAvailable, updateProfile,
  markEmailVerified, touchLastSeen, publicProfile, privateProfile, isBanned, isMuted
};
