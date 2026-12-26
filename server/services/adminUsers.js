'use strict';
/**
 * Yönetici kullanıcı işlemleri: arama, ayrıntı, profil düzenleme, seviye, yasaklama, susturma,
 * oturum kapatma, e-posta doğrulama ve hesap silme. Her işlem denetim kaydına yazılır (route katmanında).
 */
const fb = require('../config/firebase');
const V = require('../lib/validate');
const { fail } = require('../lib/errors');
const catalog = require('../../shared/catalog');
const users = require('./users');
const levels = require('./levels');
const economy = require('./economy');
const rewards = require('./rewards');
const support = require('./support');
const realtime = require('../realtime/socket');
const { presence } = require('./presence');

const db = () => fb.get().db;
const auth = () => fb.get().auth;
const usersCol = () => db().collection('users');

function summaryOf(u) {
  const p = levels.progressOf(u.totalWagered);
  return {
    uid: u.uid,
    username: u.username || '',
    email: u.email || '',
    emailVerified: !!u.emailVerified,
    avatar: catalog.isAvatar(u.avatar) ? u.avatar : catalog.DEFAULT_AVATAR,
    frame: Number(u.frame || 0),
    balance: Math.trunc(Number(u.balance) || 0),
    totalWagered: Math.trunc(Number(u.totalWagered) || 0),
    level: p.level,
    tier: p.tier,
    banned: users.isBanned(u),
    muted: users.isMuted(u),
    online: presence.isOnline(u.uid),
    createdAt: u.createdAt || 0,
    lastSeenAt: u.lastSeenAt || 0
  };
}

const SORTS = {
  recent: ['createdAt', 'desc'],
  balance: ['balance', 'desc'],
  level: ['totalWagered', 'desc'],
  active: ['lastSeenAt', 'desc']
};

const ORDER = {
  recent: (a, b) => b.createdAt - a.createdAt,
  balance: (a, b) => b.balance - a.balance,
  level: (a, b) => b.totalWagered - a.totalWagered,
  active: (a, b) => Number(b.online) - Number(a.online) || b.lastSeenAt - a.lastSeenAt
};
const KEEP = { banned: (u) => u.banned, online: (u) => u.online, muted: (u) => u.muted, unverified: (u) => !u.emailVerified };

/** Arama: UID, tam e-posta ya da kullanıcı adı başlangıcı. Boş aramada sıralı liste. Süzgeç ve sıralama aramayla birlikte çalışır. */
async function list({ q = '', sort = 'recent', filter = '', limit = 50 } = {}) {
  const n = Math.min(500, Math.max(1, Math.trunc(Number(limit) || 50)));
  const finish = (rows) => rows.filter(KEEP[filter] || (() => true)).sort(ORDER[sort] || ORDER.recent);
  const query = V.cleanText(String(q || ''), 120).trim();
  const out = new Map();
  if (query) {
    if (V.isUid(query)) {
      const snap = await usersCol().doc(query).get();
      if (snap.exists) out.set(snap.id, { ...snap.data(), uid: snap.id });
    }
    if (query.includes('@')) {
      const snap = await usersCol().where('email', '==', query.toLowerCase()).limit(10).get();
      for (const d of snap.docs) out.set(d.id, { ...d.data(), uid: d.id });
    }
    const lower = V.lowerTr(query).replace(/^@/, '');
    if (lower.length >= 1 && !query.includes('@')) {
      const snap = await usersCol().where('usernameLower', '>=', lower).where('usernameLower', '<=', `${lower}`).limit(n).get();
      for (const d of snap.docs) out.set(d.id, { ...d.data(), uid: d.id });
    }
    return finish([...out.values()].map(summaryOf));
  }
  const WHERE = { banned: ['status.banned', '==', true], muted: ['status.mutedUntil', '>', Date.now()], unverified: ['emailVerified', '==', false] };
  if (WHERE[filter]) {
    const snap = await usersCol().where(...WHERE[filter]).limit(n).get();
    return finish(snap.docs.map((d) => summaryOf({ ...d.data(), uid: d.id })));
  }
  if (filter === 'online') {
    const docs = await users.getMany(presence.onlineUids().slice(0, n));
    return finish([...docs.values()].map(summaryOf));
  }
  const [field, dir] = SORTS[sort] || SORTS.recent;
  const snap = await usersCol().orderBy(field, dir).limit(n).get();
  return snap.docs.map((d) => summaryOf({ ...d.data(), uid: d.id }));
}

/** Kullanıcı kaydı; yoksa 404. Yazma işlemleri olmayan belgeyi güncellemeye kalkmasın diye hepsi bundan geçer. */
async function mustGet(uid) {
  const user = await users.getUser(uid, { fresh: true });
  if (!user) throw fail(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
  return user;
}

async function authInfo(uid) {
  const a = auth();
  if (!a || typeof a.getUser !== 'function') return null;
  try {
    const r = await a.getUser(uid);
    return {
      email: r.email || '',
      emailVerified: !!r.emailVerified,
      disabled: !!r.disabled,
      providers: (r.providerData || []).map((p) => p.providerId),
      createdAt: r.metadata?.creationTime ? Date.parse(r.metadata.creationTime) : 0,
      lastSignInAt: r.metadata?.lastSignInTime ? Date.parse(r.metadata.lastSignInTime) : 0
    };
  } catch (_) { return null; }
}

async function detail(uid) {
  const user = await mustGet(uid);
  const [ledger, authData, tickets] = await Promise.all([
    economy.ledgerFor(uid, 60).catch(() => []),
    authInfo(uid),
    support.listForUser(uid).catch(() => [])
  ]);
  const st = user.status || {};
  return {
    summary: summaryOf(user),
    profile: users.privateProfile(user),
    status: {
      banned: users.isBanned(user), banReason: st.banReason || '', banUntil: Number(st.banUntil || 0),
      mutedUntil: Number(st.mutedUntil || 0), muteReason: st.muteReason || '', sessionsRevokedAt: Number(st.sessionsRevokedAt || 0)
    },
    usernameChanges: Number(user.usernameChanges || 0),
    openStakes: Object.values(user.openStakes || {}),
    auth: authData,
    ledger,
    tickets: tickets.slice(0, 10),
    online: presence.isOnline(uid),
    activity: presence.info(uid).activityLabel
  };
}

async function updateProfile(uid, patch = {}) {
  const user = await mustGet(uid);
  const changes = {};
  if (patch.username !== undefined && patch.username !== user.username) {
    const { username, usernameLower } = V.username(patch.username);
    const ref = usersCol().doc(uid);
    const nameRef = db().collection('usernames').doc(usernameLower);
    await db().runTransaction(async (tx) => {
      const nameSnap = await tx.get(nameRef);
      if (nameSnap.exists && nameSnap.data().uid !== uid) throw fail(409, 'USERNAME_TAKEN');
      tx.set(nameRef, { uid, username, at: Date.now() });
      if (user.usernameLower && user.usernameLower !== usernameLower) tx.delete(db().collection('usernames').doc(user.usernameLower));
      tx.update(ref, { username, usernameLower, updatedAt: Date.now() });
    });
    changes.username = username;
  }
  const rest = {};
  if (patch.fullName !== undefined) rest.fullName = V.cleanText(patch.fullName, 60);
  if (patch.avatar !== undefined) {
    if (!catalog.isAvatar(patch.avatar)) throw fail(400, 'VALIDATION', 'Geçersiz avatar.');
    rest.avatar = patch.avatar;
  }
  if (patch.frame !== undefined) {
    const f = V.int(patch.frame, { min: 0, max: catalog.FRAMES.length, field: 'Çerçeve' });
    rest.frame = f;
  }
  if (patch.resetUsernameChanges) rest.usernameChanges = 0;
  if (Object.keys(rest).length) {
    rest.updatedAt = Date.now();
    await usersCol().doc(uid).update(rest);
  }
  users.invalidate(uid);
  realtime.emitToUser(uid, 'profile:changed', {});
  return { ...changes, ...rest };
}

async function setLevel(uid, level) {
  const L = V.int(level, { min: 1, max: 1000, field: 'Seviye' });
  const target = levels.wageredForLevel(L);
  const user = await mustGet(uid);
  const previousLevel = levels.levelFromWagered(user.totalWagered);
  const next = levels.levelFromWagered(target);
  await usersCol().doc(uid).update({ totalWagered: target, level: next, updatedAt: Date.now() });
  users.invalidate(uid);
  if (next > previousLevel) economy.events.emit('levelUp', { uid, level: next, previousLevel });
  else realtime.emitToUser(uid, 'profile:changed', {});
  return { level: next, previousLevel, totalWagered: target };
}

async function revokeSessions(uid, reason = 'REVOKED') {
  await mustGet(uid);
  const now = Date.now();
  await usersCol().doc(uid).update({ 'status.sessionsRevokedAt': now, updatedAt: now });
  users.invalidate(uid);
  const a = auth();
  if (a && typeof a.revokeRefreshTokens === 'function') await a.revokeRefreshTokens(uid).catch(() => null);
  realtime.disconnectUser(uid, reason);
  return { sessionsRevokedAt: now };
}

async function setBan(uid, { banned, reason = '', hours = 0 } = {}) {
  const user = await mustGet(uid);
  const on = V.bool(banned);
  const h = V.num(hours || 0, { min: 0, max: 24 * 3650, field: 'Süre' });
  const patch = {
    'status.banned': on,
    'status.banReason': on ? V.cleanText(reason, 200) : '',
    'status.banUntil': on && h > 0 ? Date.now() + h * 3600000 : 0,
    updatedAt: Date.now()
  };
  await usersCol().doc(uid).update(patch);
  users.invalidate(uid);
  if (on) await revokeSessions(uid, 'ACCOUNT_BANNED');
  return { banned: on, banUntil: patch['status.banUntil'], banReason: patch['status.banReason'] };
}

async function setMute(uid, { minutes = 0, reason = '' } = {}) {
  const m = V.num(minutes || 0, { min: 0, max: 60 * 24 * 365, field: 'Süre' });
  await mustGet(uid);
  const until = m > 0 ? Date.now() + m * 60000 : 0;
  await usersCol().doc(uid).update({ 'status.mutedUntil': until, 'status.muteReason': until ? V.cleanText(reason, 200) : '', updatedAt: Date.now() });
  users.invalidate(uid);
  realtime.emitToUser(uid, 'profile:changed', {});
  return { mutedUntil: until };
}

async function verifyEmail(uid) {
  await mustGet(uid);
  const a = auth();
  if (a && typeof a.updateUser === 'function') await a.updateUser(uid, { emailVerified: true });
  await users.syncEmailVerified(uid, true);
  let bonus = null;
  try { bonus = await rewards.claimEmailBonus(uid); } catch (error) { bonus = { error: error.code || 'BONUS_FAILED' }; }
  realtime.emitToUser(uid, 'profile:changed', {});
  return { emailVerified: true, bonus };
}

async function remove(uid, confirmName) {
  const user = await mustGet(uid);
  if (String(confirmName || '') !== user.username) throw fail(400, 'VALIDATION', 'Onay için kullanıcı adını birebir yazmalısın.');
  if (user.hasOpenStakes) throw fail(409, 'CONFLICT', 'Kullanıcının süren bir bahsi var. Oyun bitince tekrar dene.');
  realtime.disconnectUser(uid, 'ACCOUNT_DELETED');
  const batch = db().batch();
  batch.delete(usersCol().doc(uid));
  if (user.usernameLower) batch.delete(db().collection('usernames').doc(user.usernameLower));
  await batch.commit();
  users.invalidate(uid);
  const a = auth();
  if (a && typeof a.deleteUser === 'function') await a.deleteUser(uid).catch(() => null);
  return { deleted: true, username: user.username };
}

async function counts() {
  const col = usersCol();
  const safe = async (q) => { try { const s = await q.count().get(); return s.data().count; } catch (_) { return null; } };
  const dayStart = Date.now() - 24 * 3600000;
  const weekStart = Date.now() - 7 * 24 * 3600000;
  const [total, day, week, banned] = await Promise.all([
    safe(col),
    safe(col.where('createdAt', '>=', dayStart)),
    safe(col.where('createdAt', '>=', weekStart)),
    safe(col.where('status.banned', '==', true))
  ]);
  return { total, newDay: day, newWeek: week, banned };
}

module.exports = { mustGet, list, detail, updateProfile, setLevel, setBan, setMute, revokeSessions, verifyEmail, remove, counts, summaryOf };
