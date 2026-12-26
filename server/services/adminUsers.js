'use strict';
/**
 * Yönetici kullanıcı işlemleri: arama, ayrıntı, profil düzenleme, seviye, yasaklama, susturma,
 * oturum kapatma, e-posta doğrulama ve hesap silme. Denetim kaydını yol katmanı yazar.
 */
const fb = require('../config/firebase');
const log = require('../lib/logger').child('adminUsers');
const V = require('../lib/validate');
const { fail } = require('../lib/errors');
const catalog = require('../../shared/catalog');
const users = require('./users');
const levels = require('./levels');
const economy = require('./economy');
const rewards = require('./rewards');
const support = require('./support');
const social = require('./social');
const notifications = require('./notifications');
const realtime = require('../realtime/socket');
const { presence } = require('./presence');

const auth = () => fb.get().auth;
const usersCol = () => fb.get().db.collection('users');
/** Firebase'de giriş kaydı kalmamış hesapta işlem yarıda kesilmesin. */
const ignoreMissing = (error) => { if (error.code !== 'auth/user-not-found') throw error; };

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

const FIELD = { recent: 'createdAt', balance: 'balance', level: 'totalWagered', active: 'lastSeenAt' };
const ORDER = {
  recent: (a, b) => b.createdAt - a.createdAt,
  balance: (a, b) => b.balance - a.balance,
  level: (a, b) => b.totalWagered - a.totalWagered,
  active: (a, b) => Number(b.online) - Number(a.online) || b.lastSeenAt - a.lastSeenAt
};
const KEEP = { banned: (u) => u.banned, online: (u) => u.online, muted: (u) => u.muted, unverified: (u) => !u.emailVerified };

/** Arama: UID, tam e-posta ya da kullanıcı adı başlangıcı; boşsa bütün oyuncular. */
async function find(query, { sort, filter, limit }) {
  const read = async (q) => (await q.limit(limit).get()).docs.map((d) => ({ ...d.data(), uid: d.id }));
  if (query.indexOf('@') > 0) return read(usersCol().where('email', '==', query.toLowerCase()));
  if (query) {
    const [byId, byName] = await Promise.all([V.isUid(query) ? users.getUser(query, { fresh: true }) : null, users.findByName(query, limit)]);
    return byId ? [byId, ...byName.filter((u) => u.uid !== byId.uid)] : byName;
  }
  if (filter === 'online') return [...(await users.getMany(presence.onlineUids().slice(0, limit))).values()];
  if (filter === 'banned') return read(usersCol().where('status.banned', '==', true));
  if (filter === 'muted') return read(usersCol().where('status.mutedUntil', '>', Date.now()));
  if (filter === 'unverified') return read(usersCol().where('emailVerified', '==', false));
  return read(usersCol().orderBy(FIELD[sort], 'desc'));
}

/** Süzgeç ve sıralama aramayla birlikte çalışır. */
async function list(input) {
  const sort = V.oneOf(input.sort, Object.keys(ORDER), { fallback: 'recent' });
  const filter = V.oneOf(input.filter, Object.keys(KEEP), { fallback: '' });
  const limit = Math.min(500, Math.max(1, Math.trunc(Number(input.limit) || 50)));
  const rows = await find(V.cleanText(input.q, 120), { sort, filter, limit });
  return rows.map(summaryOf).filter(KEEP[filter] || (() => true)).sort(ORDER[sort]);
}

/** Kullanıcı kaydı; yoksa 404. Yazma işlemleri olmayan belgeyi güncellemeye kalkmasın diye hepsi bundan geçer. */
async function mustGet(uid) {
  const user = await users.getUser(uid, { fresh: true });
  if (!user) throw fail(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
  return user;
}

async function authInfo(uid) {
  const r = await auth().getUser(uid).catch(() => null);
  return r && { providers: (r.providerData || []).map((p) => p.providerId), lastSignInAt: Date.parse(r.metadata?.lastSignInTime) || 0 };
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
    activity: presence.info(uid).activityLabel
  };
}

async function updateProfile(uid, patch) {
  const user = await mustGet(uid);
  const changes = {};
  if (patch.avatar !== undefined) {
    if (!catalog.isAvatar(patch.avatar)) throw fail(400, 'VALIDATION', 'Geçersiz avatar.');
    changes.avatar = patch.avatar;
  }
  if (patch.fullName !== undefined) changes.fullName = V.cleanText(patch.fullName, 60);
  if (patch.resetUsernameChanges) changes.usernameChanges = 0;
  const renamed = patch.username !== undefined && patch.username !== user.username;
  if (renamed) await users.changeUsername(uid, patch.username, { free: true });
  if (Object.keys(changes).length) await usersCol().doc(uid).update({ ...changes, updatedAt: Date.now() });
  users.invalidate(uid);
  realtime.emitToUser(uid, 'profile:changed', {});
  return renamed ? { ...changes, username: patch.username } : changes;
}

async function setLevel(uid, level) {
  const target = levels.wageredForLevel(V.int(level, { min: 1, max: 1000, field: 'Seviye' }));
  const user = await mustGet(uid);
  const previousLevel = levels.levelFromWagered(user.totalWagered);
  const next = levels.levelFromWagered(target);
  await usersCol().doc(uid).update({ totalWagered: target, level: next, updatedAt: Date.now() });
  users.invalidate(uid);
  if (next > previousLevel) economy.events.emit('levelUp', { uid, level: next, previousLevel });
  else realtime.emitToUser(uid, 'profile:changed', {});
  return { level: next, previousLevel, totalWagered: target };
}

/** Bütün cihazlardaki oturumu kapatır. reason: açık sayfalara gönderilen kapanış kodu. */
async function revokeSessions(uid, reason) {
  await mustGet(uid);
  const now = Date.now();
  await usersCol().doc(uid).update({ 'status.sessionsRevokedAt': now, updatedAt: now });
  users.invalidate(uid);
  realtime.disconnectUser(uid, reason);
  await auth().revokeRefreshTokens(uid).catch(ignoreMissing);
}

async function setBan(uid, { banned, reason = '', hours = 0 }) {
  await mustGet(uid);
  const on = V.bool(banned);
  const h = V.num(hours || 0, { min: 0, max: 24 * 3650, field: 'Süre' });
  const banReason = on ? V.cleanText(reason, 200) : '';
  const banUntil = on && h > 0 ? Date.now() + h * 3600000 : 0;
  await usersCol().doc(uid).update({ 'status.banned': on, 'status.banReason': banReason, 'status.banUntil': banUntil, updatedAt: Date.now() });
  users.invalidate(uid);
  // Yasak bu noktada geçerlidir; Firebase yanıt vermese de işlem başarısız sayılmaz
  if (on) await revokeSessions(uid, 'ACCOUNT_BANNED').catch((error) => log.warn('Yasaklanan hesabın Firebase oturumu kapatılamadı', error));
  return { banned: on, banUntil, banReason };
}

async function setMute(uid, { minutes = 0, reason = '' }) {
  const m = V.num(minutes || 0, { min: 0, max: 60 * 24 * 365, field: 'Süre' });
  await mustGet(uid);
  const mutedUntil = m > 0 ? Date.now() + m * 60000 : 0;
  const muteReason = mutedUntil ? V.cleanText(reason, 200) : '';
  await usersCol().doc(uid).update({ 'status.mutedUntil': mutedUntil, 'status.muteReason': muteReason, updatedAt: Date.now() });
  users.invalidate(uid);
  realtime.emitToUser(uid, 'profile:changed', {});
  if (mutedUntil) {
    const until = new Date(mutedUntil).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' });
    notifications.push(uid, { type: 'system', title: 'Sohbet kısıtlaması', body: `Sohbete yazman ${until} tarihine kadar kısıtlandı.${muteReason ? ` Sebep: ${muteReason}` : ''}` }).catch(() => null);
  }
  return { mutedUntil, reason: muteReason };
}

async function verifyEmail(uid) {
  await mustGet(uid);
  await auth().updateUser(uid, { emailVerified: true });
  await users.markEmailVerified(uid);
  let bonus = null;
  try { bonus = await rewards.claimEmailBonus(uid); } catch (error) { bonus = { error: error.code || 'BONUS_FAILED' }; }
  realtime.emitToUser(uid, 'profile:changed', {});
  return { emailVerified: true, bonus };
}

/** Önce giriş kaydı silinir: Firebase yanıt vermezse hiçbir şey eksilmez ve işlem yeniden denenebilir. */
async function remove(uid, confirmName) {
  const user = await mustGet(uid);
  if (String(confirmName || '') !== user.username) throw fail(400, 'VALIDATION', 'Onay için kullanıcı adını birebir yazmalısın.');
  if (user.hasOpenStakes) throw fail(409, 'CONFLICT', 'Kullanıcının süren bir bahsi var. Oyun bitince tekrar dene.');
  await auth().deleteUser(uid).catch(ignoreMissing);
  realtime.disconnectUser(uid, 'ACCOUNT_DELETED');
  await Promise.all([social.removeAllFriends(uid), notifications.clearAll(uid)]);
  const batch = fb.get().db.batch();
  batch.delete(usersCol().doc(uid));
  if (user.usernameLower) batch.delete(fb.get().db.collection('usernames').doc(user.usernameLower));
  await batch.commit();
  users.invalidate(uid);
  return { username: user.username };
}

/** Panel 15 saniyede bir yenilenir; sayımlar bir dakika bellekte tutulur. Sayılamayan değer null döner. */
let countCache = null;
async function counts() {
  if (countCache && Date.now() - countCache.at < 60000) return countCache.value;
  const count = (q) => q.count().get().then((s) => s.data().count, () => null);
  const since = (days) => usersCol().where('createdAt', '>=', Date.now() - days * 86400000);
  const [total, newDay, newWeek, banned] = await Promise.all([count(usersCol()), count(since(1)), count(since(7)), count(usersCol().where('status.banned', '==', true))]);
  countCache = { at: Date.now(), value: { total, newDay, newWeek, banned } };
  return countCache.value;
}

module.exports = { mustGet, list, detail, updateProfile, setLevel, setBan, setMute, revokeSessions, verifyEmail, remove, counts };
