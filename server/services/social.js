'use strict';
/**
 * Sosyal Merkez: arkadaşlık, engelleme, genel sohbet, özel mesajlar (DM), raporlama, oyun davetleri.
 * Genel sohbet son 120 mesajı bellekte tutar (okuma maliyeti yok), Firestore'a da yazar.
 */
const crypto = require('crypto');
const { EventEmitter } = require('events');
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const V = require('../lib/validate');
const log = require('../lib/logger').child('social');
const { TtlMap, createLimiter } = require('../lib/ttlMap');
const { filterMessage, looksLikeSpam } = require('../lib/textFilter');
const users = require('./users');
const notifications = require('./notifications');
const { presence } = require('./presence');
const { configService } = require('./configService');

const events = new EventEmitter();

const MAX_FRIENDS = 200;
const MAX_PENDING_OUT = 50;
const GLOBAL_BUFFER = 120;
const DM_PAGE = 40;
const friendCache = new TtlMap({ ttlMs: 60000, max: 20000 });
const INVITE_TTL_MS = 120000;
const invites = new TtlMap({ ttlMs: INVITE_TTL_MS, max: 5000 });
const lastMessageAt = new TtlMap({ ttlMs: 120000, max: 20000 });
const recentTexts = new TtlMap({ ttlMs: 60000, max: 20000 });
const chatMinuteLimiter = createLimiter({ windowMs: 60000, max: 20 });
const dmMinuteLimiter = createLimiter({ windowMs: 60000, max: 40 });
const requestLimiter = createLimiter({ windowMs: 3600000, max: 40 });
const inviteLimiter = createLimiter({ windowMs: 60000, max: 10 });
let globalBuffer = [];

function db() { const s = fb.get(); if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE'); return s.db; }
const pairId = (a, b) => [a, b].sort().join('--');
const profileLite = (u) => { const { uid, username, avatar, frame, level } = users.publicProfile(u); return { uid, username, avatar, frame, level }; };

async function requireActiveUser(uid) {
  const user = await users.getUser(uid);
  if (!user) throw fail(403, 'PROFILE_REQUIRED');
  if (users.isBanned(user)) throw fail(403, 'ACCOUNT_BANNED');
  return user;
}

function isBlockedBetween(a, b) {
  return (Array.isArray(a?.blocked) && a.blocked.includes(b?.uid)) || (Array.isArray(b?.blocked) && b.blocked.includes(a?.uid));
}

/* ------------------------------ Arkadaşlık ------------------------------ */
async function friendDocs(uid) {
  const hit = friendCache.get(uid);
  if (hit) return hit;
  const snap = await db().collection('friendships').where('members', 'array-contains', uid).limit(400).get();
  const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  friendCache.set(uid, docs);
  return docs;
}

function invalidateFriends(...uids) { uids.forEach((u) => friendCache.delete(u)); }

async function friendUids(uid) {
  const docs = await friendDocs(uid);
  return docs.filter((d) => d.status === 'accepted').map((d) => d.members.find((m) => m !== uid)).filter(Boolean);
}

async function areFriends(a, b) {
  const docs = await friendDocs(a);
  return docs.some((d) => d.status === 'accepted' && d.members.includes(b));
}

async function listFriends(uid) {
  const docs = await friendDocs(uid);
  const others = docs.map((d) => d.members.find((m) => m !== uid)).filter(Boolean);
  const profiles = await users.getMany(others);
  const rows = { friends: [], incoming: [], outgoing: [] };
  for (const d of docs) {
    const other = d.members.find((m) => m !== uid);
    const u = profiles.get(other);
    if (!u) continue;
    const base = { ...profileLite(u), since: d.acceptedAt || d.createdAt || 0, ...presence.info(other) };
    if (d.status === 'accepted') rows.friends.push(base);
    else if (d.requester === uid) rows.outgoing.push(base);
    else rows.incoming.push(base);
  }
  rows.friends.sort((a, b) => Number(b.online) - Number(a.online) || a.username.localeCompare(b.username, 'tr'));
  rows.incoming.sort((a, b) => b.since - a.since);
  rows.outgoing.sort((a, b) => b.since - a.since);
  return { ...rows, counts: { friends: rows.friends.length, incoming: rows.incoming.length, outgoing: rows.outgoing.length, online: rows.friends.filter((f) => f.online).length } };
}

/** Arkadaş listesi dolu olan taraf varsa anlaşılır hata verir. */
async function assertFriendRoom(uid, otherUid) {
  const [mine, theirs] = await Promise.all([friendUids(uid), friendUids(otherUid)]);
  if (mine.length >= MAX_FRIENDS) throw fail(409, 'CONFLICT', `En fazla ${MAX_FRIENDS} arkadaşın olabilir.`);
  if (theirs.length >= MAX_FRIENDS) throw fail(409, 'CONFLICT', 'Bu oyuncunun arkadaş listesi dolu.');
}

async function sendRequest(uid, targetUid) {
  V.uid(targetUid);
  if (targetUid === uid) throw fail(400, 'VALIDATION', 'Kendine arkadaşlık isteği gönderemezsin.');
  if (!requestLimiter(uid)) throw fail(429, 'RATE_LIMITED');
  const me = await requireActiveUser(uid);
  const target = await users.getUser(targetUid);
  if (!target || users.isBanned(target)) throw fail(404, 'NOT_FOUND', 'Oyuncu bulunamadı.');
  if (isBlockedBetween(me, target)) throw fail(403, 'FORBIDDEN', 'Bu oyuncuya istek gönderilemiyor.');
  await assertFriendRoom(uid, targetUid);
  const waiting = (await friendDocs(uid)).filter((d) => d.status === 'pending' && d.requester === uid);
  if (waiting.length >= MAX_PENDING_OUT) throw fail(409, 'CONFLICT', 'Bekleyen istek sayın çok fazla.');
  const ref = db().collection('friendships').doc(pairId(uid, targetUid));
  let outcome = '';
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    outcome = 'sent';
    if (snap.exists) {
      const d = snap.data();
      if (d.status === 'accepted') { outcome = 'already'; return; }
      if (d.requester === uid) { outcome = 'pending'; return; }
      tx.update(ref, { status: 'accepted', acceptedAt: Date.now() });
      outcome = 'accepted';
      return;
    }
    tx.set(ref, { members: [uid, targetUid].sort(), requester: uid, status: 'pending', createdAt: Date.now() });
  });
  invalidateFriends(uid, targetUid);
  if (outcome === 'sent') {
    notifications.push(targetUid, { type: 'social', title: 'Yeni arkadaşlık isteği', body: `${me.username} seni arkadaş olarak eklemek istiyor.`, link: '/?panel=social&tab=requests' }).catch(() => null);
    events.emit('friends:changed', { uids: [uid, targetUid] });
  } else if (outcome === 'accepted') {
    notifications.push(targetUid, { type: 'social', title: 'Arkadaşlık kabul edildi', body: `${me.username} ile artık arkadaşsınız.`, link: '/?panel=social&tab=friends' }).catch(() => null);
    events.emit('friends:changed', { uids: [uid, targetUid] });
  }
  return { outcome };
}

async function respondRequest(uid, otherUid, accept) {
  V.uid(otherUid);
  const me = await requireActiveUser(uid);
  if (accept) await assertFriendRoom(uid, otherUid);
  const ref = db().collection('friendships').doc(pairId(uid, otherUid));
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw fail(404, 'NOT_FOUND', 'İstek bulunamadı.');
    const d = snap.data();
    if (d.status !== 'pending' || d.requester === uid) throw fail(409, 'CONFLICT', 'Bu istek yanıtlanamaz.');
    if (accept) tx.update(ref, { status: 'accepted', acceptedAt: Date.now() });
    else tx.delete(ref);
  });
  invalidateFriends(uid, otherUid);
  if (accept) notifications.push(otherUid, { type: 'social', title: 'Arkadaşlık kabul edildi', body: `${me.username} isteğini kabul etti.`, link: '/?panel=social&tab=friends' }).catch(() => null);
  events.emit('friends:changed', { uids: [uid, otherUid] });
}

/** Arkadaşlığı ya da bekleyen isteği kaldırır; kayıt yoksa karşı tarafa boşuna olay gönderilmez. */
async function removeFriend(uid, otherUid) {
  V.uid(otherUid);
  const ref = db().collection('friendships').doc(pairId(uid, otherUid));
  if (!(await ref.get()).exists) return;
  await ref.delete();
  invalidateFriends(uid, otherUid);
  events.emit('friends:changed', { uids: [uid, otherUid] });
}

/** Silinen hesabın arkadaşlıklarını ve bekleyen isteklerini kaldırır. */
async function removeAllFriends(uid) {
  const docs = await friendDocs(uid);
  await Promise.all(docs.map((d) => removeFriend(uid, d.members.find((m) => m !== uid))));
}

async function block(uid, targetUid) {
  V.uid(targetUid);
  if (targetUid === uid) throw fail(400, 'VALIDATION', 'Kendini engelleyemezsin.');
  const me = await requireActiveUser(uid);
  if ((me.blocked || []).length >= 200) throw fail(409, 'CONFLICT', 'Engel listen dolu.');
  await db().collection('users').doc(uid).update({ blocked: fb.get().FieldValue.arrayUnion(targetUid) });
  users.invalidate(uid);
  await removeFriend(uid, targetUid);
}

async function unblock(uid, targetUid) {
  V.uid(targetUid);
  await db().collection('users').doc(uid).update({ blocked: fb.get().FieldValue.arrayRemove(targetUid) });
  users.invalidate(uid);
}

async function blockedList(uid) {
  const me = await users.getUser(uid);
  const ids = Array.isArray(me?.blocked) ? me.blocked : [];
  const profiles = await users.getMany(ids);
  return ids.map((id) => profiles.get(id)).filter(Boolean).map(profileLite);
}

/** İki oyuncu arasındaki durum: none | friend | outgoing | incoming */
function relationFrom(docs, uid, otherUid) {
  const d = docs.find((x) => x.members.includes(otherUid));
  if (!d) return 'none';
  if (d.status === 'accepted') return 'friend';
  return d.requester === uid ? 'outgoing' : 'incoming';
}

async function search(uid, query) {
  const name = V.cleanText(query, 16);
  if (name.length < 2) return [];
  const [rows, me, docs] = await Promise.all([users.findByName(name, 12), users.getUser(uid), friendDocs(uid)]);
  return rows.filter((u) => u.uid !== uid && !users.isBanned(u) && !isBlockedBetween(me, u))
    .slice(0, 12)
    .map((u) => ({ ...profileLite(u), relation: relationFrom(docs, uid, u.uid), ...presence.info(u.uid) }));
}

/** Oyuncu kartındaki düğmeler için iki oyuncu arasındaki durum. */
async function relation(uid, otherUid) {
  V.uid(otherUid);
  if (uid === otherUid) return { relation: 'self', blocked: false, canMessage: false };
  const [me, target, docs] = await Promise.all([requireActiveUser(uid), users.getUser(otherUid), friendDocs(uid)]);
  if (!target) throw fail(404, 'NOT_FOUND', 'Oyuncu bulunamadı.');
  return {
    relation: relationFrom(docs, uid, otherUid),
    blocked: (me.blocked || []).includes(otherUid),
    canMessage: await canDM(me, target).then(() => true, () => false)
  };
}

/* ------------------------------ Genel sohbet ------------------------------ */
/** Kayıtlı son mesajları belleğe alır; açılıştan bu yana yazılmış olanlar korunur. */
async function loadGlobal() {
  const snap = await db().collection('chatGlobal').orderBy('at', 'desc').limit(GLOBAL_BUFFER).get();
  const known = new Set(globalBuffer.map((m) => m.id));
  const saved = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((m) => !m.deleted && !known.has(m.id)).reverse();
  globalBuffer = [...saved, ...globalBuffer].slice(-GLOBAL_BUFFER);
}

const globalHistory = () => globalBuffer.filter((m) => !m.deleted).slice(-100);

async function sendGlobal(uid, rawText) {
  const cfg = configService.get().chat;
  if (!cfg.enabled) throw fail(403, 'MAINTENANCE', 'Genel sohbet şu an kapalı.');
  const user = await requireActiveUser(uid);
  if (users.isMuted(user)) throw fail(403, 'ACCOUNT_MUTED', `Sohbet yetkin ${new Date(user.status.mutedUntil).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })} tarihine kadar kısıtlı.`);
  if (cfg.requireVerified && !user.emailVerified) throw fail(403, 'EMAIL_NOT_VERIFIED', 'Sohbete yazmak için e-posta adresini doğrula.');
  const text = V.cleanText(rawText, cfg.maxLength);
  if (!text) throw fail(400, 'VALIDATION', 'Mesaj boş olamaz.');
  const wait = cfg.slowModeSec * 1000 - (Date.now() - (lastMessageAt.get(uid) || 0));
  if (wait > 0) throw fail(429, 'RATE_LIMITED', `Yavaş mod açık: ${Math.ceil(wait / 1000)} sn sonra tekrar yazabilirsin.`);
  if (!chatMinuteLimiter(uid)) throw fail(429, 'RATE_LIMITED');
  const prev = recentTexts.get(uid) || [];
  if (looksLikeSpam(text, prev)) throw fail(429, 'RATE_LIMITED', 'Aynı mesajı tekrar gönderemezsin.');
  const msg = { ...profileLite(user), text: filterMessage(text, { bannedWords: cfg.bannedWords, allowLinks: cfg.allowLinks }), at: Date.now() };
  const ref = db().collection('chatGlobal').doc();
  // Süre yazmadan önce başlatılır: aynı anda gönderilen ikinci mesaj yavaş moddan kaçamaz
  lastMessageAt.set(uid, msg.at);
  try { await ref.set(msg); } catch (error) { lastMessageAt.delete(uid); throw error; }
  recentTexts.set(uid, [V.lowerTr(text).replace(/\s+/g, ' ').trim(), ...prev].slice(0, 3));
  const item = { id: ref.id, ...msg };
  globalBuffer.push(item);
  if (globalBuffer.length > GLOBAL_BUFFER) globalBuffer = globalBuffer.slice(-GLOBAL_BUFFER);
  events.emit('global:new', item);
  return item;
}

async function deleteGlobal(messageId, actor, { isAdmin = false } = {}) {
  const id = V.docId(messageId);
  const msg = await globalMessage(id);
  if (!msg) throw fail(404, 'NOT_FOUND', 'Mesaj bulunamadı.');
  if (!isAdmin) {
    if (msg.uid !== actor.uid) throw fail(403, 'FORBIDDEN');
    if (Date.now() - msg.at > 10 * 60000) throw fail(409, 'CONFLICT', 'Mesajlar yalnızca ilk 10 dakika içinde silinebilir.');
  }
  await db().collection('chatGlobal').doc(id).update({ deleted: true, deletedBy: actor.uid, deletedAt: Date.now() });
  msg.deleted = true;
  events.emit('global:deleted', { id });
}

/** Bellekteki mesaj; orada yoksa kayıtlı hâli. */
const globalMessage = async (id) => globalBuffer.find((m) => m.id === id) || (await db().collection('chatGlobal').doc(id).get()).data();

async function clearGlobal() {
  const cleared = new Set(globalBuffer);
  const batch = db().batch();
  cleared.forEach((m) => batch.update(db().collection('chatGlobal').doc(m.id), { deleted: true, deletedAt: Date.now() }));
  await batch.commit();
  globalBuffer = globalBuffer.filter((m) => !cleared.has(m));
  events.emit('global:cleared');
}

/* ------------------------------ Özel mesajlar ------------------------------ */
async function canDM(me, target) {
  if (!target || users.isBanned(target)) throw fail(404, 'NOT_FOUND', 'Oyuncu bulunamadı.');
  if (isBlockedBetween(me, target)) throw fail(403, 'FORBIDDEN', 'Bu oyuncuya mesaj gönderemezsin.');
  const cfg = configService.get().chat;
  const friendsOnly = cfg.dmFriendsOnly || target.settings?.dmPolicy !== 'all';
  if (friendsOnly && !(await areFriends(me.uid, target.uid))) throw fail(403, 'FORBIDDEN', 'Yalnızca arkadaşlarına özel mesaj gönderebilirsin.');
  return true;
}

/** Aynı istemci numarasıyla (cid) gelen mesaj bir kez yazılır: kopan bağlantıda "tekrar dene" mesajı çoğaltmaz. */
const sentByCid = new TtlMap({ ttlMs: 10 * 60000, max: 20000 });
function sendDM(uid, peerUid, rawText, cid = '') {
  const id = String(cid || '').replace(/[^\w-]/g, '').slice(0, 40);
  if (!id) return writeDM(uid, peerUid, rawText);
  const key = `${uid}:${id}`;
  const known = sentByCid.get(key);
  if (known) return known;
  const job = writeDM(uid, peerUid, rawText, id);
  sentByCid.set(key, job);
  job.catch(() => sentByCid.delete(key)); // reddedilen mesaj yeniden denenebilir
  return job;
}

async function writeDM(uid, peerUid, rawText, cid = '') {
  V.uid(peerUid);
  if (peerUid === uid) throw fail(400, 'VALIDATION');
  if (!dmMinuteLimiter(uid)) throw fail(429, 'RATE_LIMITED');
  const me = await requireActiveUser(uid);
  if (users.isMuted(me)) throw fail(403, 'ACCOUNT_MUTED');
  const target = await users.getUser(peerUid);
  await canDM(me, target);
  const clean = V.cleanText(rawText, 500);
  if (!clean) throw fail(400, 'VALIDATION', 'Mesaj boş olamaz.');
  const text = filterMessage(clean, { bannedWords: configService.get().chat.bannedWords, allowLinks: true });
  const threadRef = db().collection('dmThreads').doc(pairId(uid, peerUid));
  const msgRef = threadRef.collection('messages').doc();
  const msg = { from: uid, to: peerUid, text, at: Date.now() };
  const batch = db().batch();
  batch.set(msgRef, msg);
  batch.set(threadRef, {
    members: [uid, peerUid].sort(),
    last: { text: V.cleanText(text, 120), from: uid, at: msg.at },
    updatedAt: msg.at,
    unread: { [peerUid]: fb.get().FieldValue.increment(1) }
  }, { merge: true });
  await batch.commit();
  const item = { id: msgRef.id, ...msg };
  events.emit('dm:new', { item, from: profileLite(me), cid });
  return item;
}

/** peerUnread: karşı tarafın henüz görmediği mesaj sayısı; note: yazmak mümkün değilse nedeni. */
/** before: "daha eski" sayfası için ilk mesajın zamanı; aynı milisaniyedeki mesaj atlanmasın diye eşitlik dahildir, tekrarları istemci ayıklar. */
async function dmHistory(uid, peerUid, before = 0) {
  V.uid(peerUid);
  const threadRef = db().collection('dmThreads').doc(pairId(uid, peerUid));
  const all = threadRef.collection('messages').orderBy('at', 'desc');
  const [snap, thread, me, peer] = await Promise.all([(before > 0 ? all.where('at', '<=', before) : all).limit(DM_PAGE).get(), threadRef.get(), users.getUser(uid), users.getUser(peerUid)]);
  const cutoff = Date.now() - configService.get().chat.dmRetentionDays * 86400000;
  const items = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((m) => m.at >= cutoff).reverse();
  const unread = (thread.exists && thread.data().unread) || {};
  if (Number(unread[uid] || 0) > 0) markDMRead(uid, peerUid).catch(() => null);
  let note = '';
  try { await canDM(me, peer); if (users.isMuted(me)) note = 'Mesaj yetkin şu an kısıtlı.'; } catch (error) { note = error.status ? error.message : ''; }
  // süresi dolmuş mesajları fırsat buldukça temizle
  if (snap.size && snap.docs.some((d) => d.data().at < cutoff)) {
    const batch = db().batch();
    snap.docs.filter((d) => d.data().at < cutoff).forEach((d) => batch.delete(d.ref));
    batch.commit().catch(() => null);
  }
  return { items, hasMore: snap.size === DM_PAGE && items.length === snap.size, peerUnread: Number(unread[peerUid] || 0), note };
}

/** Görünen konuşmalar: karşı tarafın hesabı duruyor ve arada engel yok. Rozet ile liste aynı kayıtları sayar. */
async function visibleThreads(uid, wanted = () => true) {
  const snap = await db().collection('dmThreads').where('members', 'array-contains', uid).limit(150).get();
  const threads = snap.docs.map((d) => {
    const t = d.data();
    return { peerUid: t.members.find((m) => m !== uid), last: t.last, unread: Number(t.unread?.[uid] || 0), updatedAt: t.updatedAt };
  }).filter(wanted);
  const [me, peers] = await Promise.all([users.getUser(uid), users.getMany(threads.map((t) => t.peerUid))]);
  return threads.map((t) => ({ ...t, peer: peers.get(t.peerUid) })).filter((t) => t.peer && !isBlockedBetween(me, t.peer));
}

async function dmThreads(uid) {
  const threads = (await visibleThreads(uid)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 80);
  return threads.map(({ peer, peerUid, last, unread, updatedAt }) => ({ peer: { ...profileLite(peer), ...presence.info(peerUid) }, last, unread, updatedAt }));
}

const unreadDMCount = async (uid) => (await visibleThreads(uid, (t) => t.unread > 0)).reduce((sum, t) => sum + t.unread, 0);

/** Konuşma hiç başlamadıysa karşı tarafa "Görüldü" olayı gönderilmez. */
async function markDMRead(uid, peerUid) {
  V.uid(peerUid);
  const updated = await db().collection('dmThreads').doc(pairId(uid, peerUid)).update({ [`unread.${uid}`]: 0 }).then(() => true, () => false);
  if (updated) events.emit('dm:read', { uid, peerUid });
}

/* ------------------------------ Raporlama ------------------------------ */
/** Profil ya da genel sohbet mesajı şikâyeti. Mesaj metni bildirenden değil sunucudaki kayıttan alınır. */
async function report(uid, input) {
  const me = await requireActiveUser(uid);
  const target = await users.getUser(V.uid(input.targetUid));
  if (!target) throw fail(404, 'NOT_FOUND', 'Raporlanan oyuncu bulunamadı.');
  const messageId = input.messageId ? V.docId(input.messageId) : '';
  const message = messageId ? await globalMessage(messageId) : null;
  if (messageId && message?.uid !== target.uid) throw fail(404, 'NOT_FOUND', 'Mesaj bulunamadı.');
  await db().collection('reports').add({
    reporter: { uid, username: me.username },
    target: { uid: target.uid, username: target.username },
    scope: message ? 'global' : 'profile',
    messageId,
    text: message?.text || '',
    reason: V.cleanText(input.reason || 'Uygunsuz davranış', 200),
    status: 'open',
    at: Date.now()
  });
  touchReports();
  events.emit('report');
}

/** Şikâyet listesi de destek talepleri gibi kısa süre bellekte tutulur; yeni şikâyet ve karar önbelleği sıfırlar. */
const REPORT_CACHE_MS = 60000;
let reportCache = null;
let reportVersion = 0;
function touchReports() { reportCache = null; reportVersion += 1; }
async function listReports(status, limit) {
  let rows = reportCache && Date.now() - reportCache.at < REPORT_CACHE_MS ? reportCache.rows : null;
  if (!rows) {
    const v = reportVersion;
    const snap = await db().collection('reports').orderBy('at', 'desc').limit(300).get();
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (v === reportVersion) reportCache = { at: Date.now(), rows };
  }
  return rows.filter((r) => r.status === status).slice(0, limit);
}

async function getReport(id) {
  const snap = await db().collection('reports').doc(V.docId(id)).get();
  if (!snap.exists) throw fail(404, 'NOT_FOUND', 'Şikâyet bulunamadı.');
  return { id: snap.id, ...snap.data() };
}

async function resolveReport(id, actor, action, note) {
  await db().collection('reports').doc(id).update({ status: 'resolved', resolvedAt: Date.now(), resolvedBy: { uid: actor.uid, email: actor.email }, action, note: V.cleanText(note, 200) });
  touchReports();
}

/* ------------------------------ Oyun davetleri ------------------------------ */
/** Oda sahibinin arkadaşına gönderdiği davet; yalnızca masa yöneticisi (games/common/tables.js) çağırır. */
async function sendInvite(uid, { targetUid, game, title, roomCode, bet, detail }) {
  if (!inviteLimiter(uid)) throw fail(429, 'RATE_LIMITED');
  const me = await requireActiveUser(uid);
  const target = await users.getUser(targetUid);
  if (!target || users.isBanned(target)) throw fail(404, 'NOT_FOUND', 'Oyuncu bulunamadı.');
  if (isBlockedBetween(me, target)) throw fail(403, 'FORBIDDEN');
  if (!(await areFriends(uid, targetUid))) throw fail(403, 'FORBIDDEN', 'Yalnızca arkadaşlarını davet edebilirsin.');
  const id = crypto.randomBytes(8).toString('hex');
  const invite = { id, from: profileLite(me), to: targetUid, game, roomCode, bet, expiresAt: Date.now() + INVITE_TTL_MS };
  invites.set(id, invite);
  notifications.ephemeral(targetUid, { type: 'invite', title: `${title} daveti`, body: `${me.username} seni ${bet.toLocaleString('tr-TR')} MC bahisli${detail ? `, ${detail}` : ''} bir ${title} odasına çağırıyor.`, link: `/games/${game}/?join=${roomCode}`, data: { inviteId: id, game, roomCode, bet, from: invite.from, expiresAt: invite.expiresAt } });
}

/** Oyuncuya gelen, süresi dolmamış davetler (bildirimi kaçıran Sosyal Merkez'den katılabilsin). */
const pendingInvites = (uid) => invites.values().filter((i) => i.to === uid).sort((a, b) => b.expiresAt - a.expiresAt);

function respondInvite(uid, inviteId, accept) {
  const invite = invites.get(String(inviteId || ''));
  if (!invite || invite.to !== uid) throw fail(404, 'NOT_FOUND', 'Davetin süresi dolmuş.');
  invites.delete(invite.id);
  if (!accept) notifications.ephemeral(invite.from.uid, { type: 'invite', title: 'Davet reddedildi', body: 'Davet ettiğin oyuncu şu an katılamıyor.' });
}

/* ------------------------------ Saklama temizliği ------------------------------ */
/** Sorguya uyan belgeleri sayfa sayfa siler; hepsi bittiyse true döner. */
async function purge(query) {
  for (let page = 0; page < 10; page += 1) {
    const snap = await query.limit(400).get();
    const batch = db().batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    if (snap.size < 400) return true;
  }
  return false;
}

async function retentionSweep() {
  const cfg = configService.get().chat;
  const daysAgo = (days) => Date.now() - days * 86400000;
  const cutoff = daysAgo(cfg.retentionDays);
  await purge(db().collection('chatGlobal').where('at', '<', cutoff));
  globalBuffer = globalBuffer.filter((m) => m.at >= cutoff);
  const stale = await db().collection('dmThreads').where('updatedAt', '<', daysAgo(cfg.dmRetentionDays)).limit(200).get();
  for (const t of stale.docs) if (await purge(t.ref.collection('messages'))) await t.ref.delete();
}

function startMaintenance() {
  const sweep = () => retentionSweep().catch((error) => log.error('Sohbet saklama temizliği başarısız', error));
  setTimeout(sweep, 60000).unref();
  setInterval(sweep, 6 * 3600000).unref();
}

module.exports = {
  events, listFriends, friendUids, areFriends, relation, sendRequest, respondRequest, removeFriend, removeAllFriends, block, unblock, blockedList, search,
  loadGlobal, globalHistory, sendGlobal, deleteGlobal, clearGlobal,
  sendDM, dmHistory, dmThreads, markDMRead, unreadDMCount, report, listReports, getReport, resolveReport,
  sendInvite, respondInvite, pendingInvites, startMaintenance, isBlockedBetween
};
