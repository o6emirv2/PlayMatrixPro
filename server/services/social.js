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
events.setMaxListeners(50);

const MAX_FRIENDS = 200;
const MAX_PENDING_OUT = 50;
const GLOBAL_BUFFER = 120;
const DM_PAGE = 40;
const friendCache = new TtlMap({ ttlMs: 60000, max: 20000 });
const invites = new TtlMap({ ttlMs: 120000, max: 5000 });
const lastMessageAt = new Map();
const recentTexts = new TtlMap({ ttlMs: 60000, max: 20000 });
const chatMinuteLimiter = createLimiter({ windowMs: 60000, max: 20 });
const dmMinuteLimiter = createLimiter({ windowMs: 60000, max: 40 });
const requestLimiter = createLimiter({ windowMs: 3600000, max: 40 });
const inviteLimiter = createLimiter({ windowMs: 60000, max: 10 });
let globalBuffer = [];

function db() { const s = fb.get(); if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE'); return s.db; }
const pairId = (a, b) => [a, b].sort().join('--');
const profileLite = (u) => { const p = users.publicProfile(u); return p ? { uid: p.uid, username: p.username, avatar: p.avatar, frame: p.frame, level: p.level } : null; };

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

async function resolveTarget(input) {
  if (input.uid && V.isUid(input.uid)) return users.getUser(input.uid);
  if (input.username) {
    const { usernameLower } = V.username(input.username);
    const snap = await db().collection('usernames').doc(usernameLower).get();
    if (!snap.exists) return null;
    return users.getUser(snap.data().uid);
  }
  return null;
}

async function sendRequest(uid, input) {
  if (!requestLimiter(uid)) throw fail(429, 'RATE_LIMITED');
  const me = await requireActiveUser(uid);
  const target = await resolveTarget(input);
  if (!target || users.isBanned(target)) throw fail(404, 'NOT_FOUND', 'Oyuncu bulunamadı.');
  if (target.uid === uid) throw fail(400, 'VALIDATION', 'Kendine arkadaşlık isteği gönderemezsin.');
  if (isBlockedBetween(me, target)) throw fail(403, 'FORBIDDEN', 'Bu oyuncuya istek gönderilemiyor.');
  const docs = await friendDocs(uid);
  if (docs.filter((d) => d.status === 'accepted').length >= MAX_FRIENDS) throw fail(409, 'CONFLICT', `En fazla ${MAX_FRIENDS} arkadaşın olabilir.`);
  if (docs.filter((d) => d.status === 'pending' && d.requester === uid).length >= MAX_PENDING_OUT) throw fail(409, 'CONFLICT', 'Bekleyen istek sayın çok fazla.');
  const ref = db().collection('friendships').doc(pairId(uid, target.uid));
  let outcome = 'sent';
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const d = snap.data();
      if (d.status === 'accepted') { outcome = 'already'; return; }
      if (d.requester === uid) { outcome = 'pending'; return; }
      tx.update(ref, { status: 'accepted', acceptedAt: Date.now() });
      outcome = 'accepted';
      return;
    }
    tx.set(ref, { members: [uid, target.uid].sort(), requester: uid, status: 'pending', createdAt: Date.now() });
  });
  invalidateFriends(uid, target.uid);
  if (outcome === 'sent') {
    notifications.push(target.uid, { type: 'social', title: 'Yeni arkadaşlık isteği', body: `${me.username} seni arkadaş olarak eklemek istiyor.`, link: '/?panel=social&tab=requests', data: { fromUid: uid } }).catch(() => null);
    events.emit('friends:changed', { uids: [uid, target.uid] });
  } else if (outcome === 'accepted') {
    notifications.push(target.uid, { type: 'social', title: 'Arkadaşlık kabul edildi', body: `${me.username} ile artık arkadaşsınız.`, link: '/?panel=social&tab=friends', data: { fromUid: uid } }).catch(() => null);
    events.emit('friends:changed', { uids: [uid, target.uid] });
  }
  return { outcome, target: profileLite(target) };
}

async function respondRequest(uid, otherUid, accept) {
  V.uid(otherUid);
  const ref = db().collection('friendships').doc(pairId(uid, otherUid));
  let done = false;
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw fail(404, 'NOT_FOUND', 'İstek bulunamadı.');
    const d = snap.data();
    if (d.status !== 'pending' || d.requester === uid) throw fail(409, 'CONFLICT', 'Bu istek yanıtlanamaz.');
    if (accept) tx.update(ref, { status: 'accepted', acceptedAt: Date.now() });
    else tx.delete(ref);
    done = true;
  });
  invalidateFriends(uid, otherUid);
  if (done && accept) {
    const me = await users.getUser(uid);
    notifications.push(otherUid, { type: 'social', title: 'Arkadaşlık kabul edildi', body: `${me?.username || 'Bir oyuncu'} isteğini kabul etti.`, link: '/?panel=social&tab=friends' }).catch(() => null);
  }
  events.emit('friends:changed', { uids: [uid, otherUid] });
  return { accepted: !!accept };
}

async function removeFriend(uid, otherUid) {
  V.uid(otherUid);
  const ref = db().collection('friendships').doc(pairId(uid, otherUid));
  const snap = await ref.get();
  if (snap.exists && snap.data().members.includes(uid)) await ref.delete();
  invalidateFriends(uid, otherUid);
  events.emit('friends:changed', { uids: [uid, otherUid] });
  return true;
}

async function block(uid, targetUid) {
  V.uid(targetUid);
  if (targetUid === uid) throw fail(400, 'VALIDATION', 'Kendini engelleyemezsin.');
  const me = await requireActiveUser(uid);
  if ((me.blocked || []).length >= 200) throw fail(409, 'CONFLICT', 'Engel listen dolu.');
  await db().collection('users').doc(uid).update({ blocked: fb.get().FieldValue.arrayUnion(targetUid) });
  users.invalidate(uid);
  await removeFriend(uid, targetUid).catch(() => null);
  return true;
}

async function unblock(uid, targetUid) {
  V.uid(targetUid);
  await db().collection('users').doc(uid).update({ blocked: fb.get().FieldValue.arrayRemove(targetUid) });
  users.invalidate(uid);
  return true;
}

async function blockedList(uid) {
  const me = await users.getUser(uid);
  const ids = Array.isArray(me?.blocked) ? me.blocked : [];
  const profiles = await users.getMany(ids);
  return ids.map((id) => profiles.get(id)).filter(Boolean).map(profileLite);
}

async function search(uid, query) {
  const rows = await users.findByUsernamePrefix(query, 12);
  const me = await users.getUser(uid);
  const docs = await friendDocs(uid);
  return rows.filter((u) => u.uid !== uid && !isBlockedBetween(me, u)).map((u) => {
    const d = docs.find((x) => x.members.includes(u.uid));
    const relation = !d ? 'none' : d.status === 'accepted' ? 'friend' : d.requester === uid ? 'outgoing' : 'incoming';
    return { ...profileLite(u), relation, ...presence.info(u.uid) };
  });
}

/** Oyuncu kartındaki düğmeler için iki oyuncu arasındaki durum. */
async function relation(uid, otherUid) {
  V.uid(otherUid);
  if (uid === otherUid) return { relation: 'self', blocked: false, canMessage: false };
  const [me, target, docs] = await Promise.all([requireActiveUser(uid), users.getUser(otherUid), friendDocs(uid)]);
  if (!target) throw fail(404, 'NOT_FOUND', 'Oyuncu bulunamadı.');
  const d = docs.find((x) => x.members.includes(otherUid));
  const canMessage = await canDM(me, target).then(() => true, () => false);
  return {
    relation: !d ? 'none' : d.status === 'accepted' ? 'friend' : d.requester === uid ? 'outgoing' : 'incoming',
    blocked: (me.blocked || []).includes(otherUid),
    canMessage
  };
}

/* ------------------------------ Genel sohbet ------------------------------ */
async function loadGlobal() {
  try {
    const snap = await db().collection('chatGlobal').orderBy('at', 'desc').limit(GLOBAL_BUFFER).get();
    globalBuffer = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((m) => !m.deleted).reverse();
  } catch (error) { if (error.status !== 503) log.error('Genel sohbet geçmişi yüklenemedi', error); }
}

function globalHistory() { return globalBuffer.filter((m) => !m.deleted).slice(-100); }

async function sendGlobal(uid, rawText) {
  const cfg = configService.get().chat;
  if (!cfg.enabled) throw fail(403, 'MAINTENANCE', 'Genel sohbet şu an kapalı.');
  const user = await requireActiveUser(uid);
  if (users.isMuted(user)) throw fail(403, 'ACCOUNT_MUTED', `Sohbet yetkin ${new Date(user.status.mutedUntil).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })} tarihine kadar kısıtlı.`);
  if (cfg.requireVerified && !user.emailVerified) throw fail(403, 'EMAIL_NOT_VERIFIED', 'Sohbete yazmak için e-posta adresini doğrula.');
  const text = V.cleanText(rawText, cfg.maxLength);
  if (!text) throw fail(400, 'VALIDATION', 'Mesaj boş olamaz.');
  const last = lastMessageAt.get(uid) || 0;
  const wait = cfg.slowModeSec * 1000 - (Date.now() - last);
  if (wait > 0) throw fail(429, 'RATE_LIMITED', `Yavaş mod açık: ${Math.ceil(wait / 1000)} sn sonra tekrar yazabilirsin.`);
  if (!chatMinuteLimiter(uid)) throw fail(429, 'RATE_LIMITED');
  const prev = recentTexts.get(uid) || [];
  if (looksLikeSpam(text, prev)) throw fail(429, 'RATE_LIMITED', 'Aynı mesajı tekrar gönderemezsin.');
  const filtered = filterMessage(text, { bannedWords: cfg.bannedWords, allowLinks: cfg.allowLinks });
  const lite = profileLite(user);
  const msg = { ...lite, text: filtered.text, flagged: filtered.flagged, at: Date.now(), deleted: false };
  const ref = db().collection('chatGlobal').doc();
  await ref.set(msg);
  lastMessageAt.set(uid, msg.at);
  recentTexts.set(uid, [V.lowerTr(text).replace(/\s+/g, ' ').trim(), ...prev].slice(0, 3));
  const item = { id: ref.id, ...msg };
  globalBuffer.push(item);
  if (globalBuffer.length > GLOBAL_BUFFER) globalBuffer = globalBuffer.slice(-GLOBAL_BUFFER);
  events.emit('global:new', item);
  return item;
}

async function deleteGlobal(messageId, actor, { isAdmin = false } = {}) {
  const id = String(messageId || '').slice(0, 40);
  const msg = globalBuffer.find((m) => m.id === id);
  const ref = db().collection('chatGlobal').doc(id);
  if (!isAdmin) {
    const owner = msg ? msg.uid : (await ref.get()).data()?.uid;
    if (owner !== actor.uid) throw fail(403, 'FORBIDDEN');
    if (msg && Date.now() - msg.at > 10 * 60000) throw fail(409, 'CONFLICT', 'Mesajlar yalnızca ilk 10 dakika içinde silinebilir.');
  }
  await ref.update({ deleted: true, deletedBy: actor.uid, deletedAt: Date.now() }).catch(() => null);
  if (msg) msg.deleted = true;
  events.emit('global:deleted', { id });
  return true;
}

async function clearGlobal() {
  const ids = globalBuffer.map((m) => m.id);
  globalBuffer = [];
  for (let i = 0; i < ids.length; i += 400) {
    const batch = db().batch();
    ids.slice(i, i + 400).forEach((id) => batch.update(db().collection('chatGlobal').doc(id), { deleted: true, deletedAt: Date.now() }));
    await batch.commit().catch(() => null);
  }
  events.emit('global:cleared', {});
  return ids.length;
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
const sentByCid = new Map();
const CID_TTL_MS = 10 * 60 * 1000;
function sendDM(uid, peerUid, rawText, cid = '') {
  const id = String(cid || '').replace(/[^\w-]/g, '').slice(0, 40);
  if (!id) return writeDM(uid, peerUid, rawText);
  const key = `${uid}:${id}`;
  const known = sentByCid.get(key);
  if (known) return known.job;
  const now = Date.now();
  if (sentByCid.size > 500) for (const [k, v] of sentByCid) if (now - v.at > CID_TTL_MS) sentByCid.delete(k);
  const job = writeDM(uid, peerUid, rawText, id);
  sentByCid.set(key, { at: now, job });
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
  const cfg = configService.get().chat;
  const text = V.cleanText(rawText, 500);
  if (!text) throw fail(400, 'VALIDATION', 'Mesaj boş olamaz.');
  const filtered = filterMessage(text, { bannedWords: cfg.bannedWords, allowLinks: true });
  const threadId = pairId(uid, peerUid);
  const threadRef = db().collection('dmThreads').doc(threadId);
  const msgRef = threadRef.collection('messages').doc();
  const msg = { from: uid, to: peerUid, text: filtered.text, at: Date.now() };
  const batch = db().batch();
  batch.set(msgRef, msg);
  batch.set(threadRef, {
    members: [uid, peerUid].sort(),
    last: { text: filtered.text.slice(0, 120), from: uid, at: msg.at },
    updatedAt: msg.at,
    unread: { [peerUid]: fb.get().FieldValue.increment(1) }
  }, { merge: true });
  await batch.commit();
  const item = { id: msgRef.id, threadId, ...msg };
  events.emit('dm:new', { item, from: profileLite(me), cid });
  return item;
}

/** peerUnread: karşı tarafın henüz görmediği mesaj sayısı; note: yazmak mümkün değilse nedeni. */
async function dmHistory(uid, peerUid, before = 0) {
  V.uid(peerUid);
  const threadRef = db().collection('dmThreads').doc(pairId(uid, peerUid));
  let q = threadRef.collection('messages').orderBy('at', 'desc');
  if (before) q = q.startAfter(Number(before));
  const [snap, thread, me, peer] = await Promise.all([q.limit(DM_PAGE).get(), threadRef.get(), users.getUser(uid), users.getUser(peerUid)]);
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

async function dmThreads(uid) {
  const snap = await db().collection('dmThreads').where('members', 'array-contains', uid).limit(150).get();
  const threads = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 80);
  const peers = threads.map((t) => t.members.find((m) => m !== uid));
  const profiles = await users.getMany(peers);
  const me = await users.getUser(uid);
  return threads.map((t) => {
    const peer = t.members.find((m) => m !== uid);
    const u = profiles.get(peer);
    if (!u || isBlockedBetween(me, u)) return null;
    return { peer: { ...profileLite(u), ...presence.info(peer) }, last: t.last || null, unread: Number(t.unread?.[uid] || 0), updatedAt: t.updatedAt || 0 };
  }).filter(Boolean);
}

async function markDMRead(uid, peerUid) {
  V.uid(peerUid);
  await db().collection('dmThreads').doc(pairId(uid, peerUid)).update({ [`unread.${uid}`]: 0 }).catch(() => null);
  events.emit('dm:read', { uid, peerUid });
  return true;
}

async function unreadDMCount(uid) {
  const snap = await db().collection('dmThreads').where('members', 'array-contains', uid).limit(150).get();
  return snap.docs.reduce((sum, d) => sum + Number(d.data().unread?.[uid] || 0), 0);
}

/* ------------------------------ Raporlama ------------------------------ */
async function report(uid, input) {
  const me = await requireActiveUser(uid);
  const target = input.targetUid && V.isUid(input.targetUid) ? await users.getUser(input.targetUid) : null;
  if (!target) throw fail(404, 'NOT_FOUND', 'Raporlanan oyuncu bulunamadı.');
  const doc = {
    reporter: { uid, username: me.username },
    target: { uid: target.uid, username: target.username },
    scope: ['global', 'dm', 'profile', 'game'].includes(input.scope) ? input.scope : 'profile',
    messageId: V.cleanText(input.messageId || '', 60),
    text: V.cleanText(input.text || '', 500),
    reason: V.cleanText(input.reason || 'Uygunsuz davranış', 200),
    status: 'open',
    at: Date.now()
  };
  if (doc.scope === 'global' && doc.messageId) {
    const m = globalBuffer.find((x) => x.id === doc.messageId);
    if (m) doc.text = m.text;
  }
  await db().collection('reports').add(doc);
  touchReports();
  events.emit('report', doc);
  return true;
}

/** Şikâyet listesi de destek talepleri gibi kısa süre bellekte tutulur; yeni şikâyet ve karar önbelleği sıfırlar. */
const REPORT_CACHE_MS = 60000;
let reportCache = null;
let reportVersion = 0;
function touchReports() { reportCache = null; reportVersion += 1; }
async function listReports(status = 'open', limit = 100) {
  let rows = reportCache && Date.now() - reportCache.at < REPORT_CACHE_MS ? reportCache.rows : null;
  if (!rows) {
    const v = reportVersion;
    const snap = await db().collection('reports').orderBy('at', 'desc').limit(300).get();
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (v === reportVersion) reportCache = { at: Date.now(), rows };
  }
  return rows.filter((r) => status === 'all' || r.status === status).slice(0, limit);
}

async function resolveReport(id, actor, action, note = '') {
  const ref = db().collection('reports').doc(String(id));
  if (!(await ref.get()).exists) throw fail(404, 'NOT_FOUND', 'Şikâyet bulunamadı.');
  await ref.update({ status: 'resolved', resolvedAt: Date.now(), resolvedBy: { uid: actor.uid, email: actor.email }, action, note: V.cleanText(note, 200) });
  touchReports();
  return true;
}

/* ------------------------------ Oyun davetleri ------------------------------ */
async function sendInvite(uid, input) {
  if (!inviteLimiter(uid)) throw fail(429, 'RATE_LIMITED');
  const targetUid = V.uid(input.targetUid);
  const game = V.oneOf(input.game, ['chess', 'pisti'], { field: 'Oyun' });
  const roomCode = V.str(input.roomCode, { min: 4, max: 12, field: 'Oda kodu', pattern: /^[A-Z0-9]+$/ });
  const me = await requireActiveUser(uid);
  const target = await users.getUser(targetUid);
  if (!target || users.isBanned(target)) throw fail(404, 'NOT_FOUND', 'Oyuncu bulunamadı.');
  if (isBlockedBetween(me, target)) throw fail(403, 'FORBIDDEN');
  if (!(await areFriends(uid, targetUid))) throw fail(403, 'FORBIDDEN', 'Yalnızca arkadaşlarını davet edebilirsin.');
  const id = crypto.randomBytes(8).toString('hex');
  const invite = { id, from: profileLite(me), to: targetUid, game, roomCode, bet: Math.max(0, Math.trunc(Number(input.bet) || 0)), at: Date.now(), expiresAt: Date.now() + 120000 };
  invites.set(id, invite);
  const gameName = game === 'chess' ? 'Satranç' : 'Pişti';
  notifications.ephemeral(targetUid, { type: 'invite', title: `${gameName} daveti`, body: `${me.username} seni ${invite.bet ? `${invite.bet.toLocaleString('tr-TR')} MC bahisli ` : ''}bir ${gameName} masasına çağırıyor.`, link: `/games/${game}/?join=${roomCode}`, data: { inviteId: id, game, roomCode, bet: invite.bet, from: invite.from, expiresAt: invite.expiresAt } });
  return invite;
}

/** Oyuncuya gelen, süresi dolmamış davetler (bildirimi kaçıran Sosyal Merkez'den katılabilsin). */
function pendingInvites(uid) { return invites.values().filter((i) => i.to === uid).sort((a, b) => b.at - a.at); }

function respondInvite(uid, inviteId, accept) {
  const invite = invites.get(String(inviteId || ''));
  if (!invite || invite.to !== uid) throw fail(404, 'NOT_FOUND', 'Davetin süresi dolmuş.');
  invites.delete(invite.id);
  if (!accept) notifications.ephemeral(invite.from.uid, { type: 'invite', title: 'Davet reddedildi', body: 'Davet ettiğin oyuncu şu an katılamıyor.' });
  return { game: invite.game, roomCode: invite.roomCode, accepted: !!accept };
}

/* ------------------------------ Saklama temizliği ------------------------------ */
async function retentionSweep() {
  const s = fb.get();
  if (!s.db) return;
  const cfg = configService.get().chat;
  try {
    const cutoff = Date.now() - cfg.retentionDays * 86400000;
    const snap = await s.db.collection('chatGlobal').where('at', '<', cutoff).limit(400).get();
    if (snap.size) { const b = s.db.batch(); snap.docs.forEach((d) => b.delete(d.ref)); await b.commit(); }
    globalBuffer = globalBuffer.filter((m) => m.at >= cutoff);
    const dmCutoff = Date.now() - cfg.dmRetentionDays * 86400000;
    const stale = await s.db.collection('dmThreads').where('updatedAt', '<', dmCutoff).limit(50).get();
    for (const t of stale.docs) {
      const msgs = await t.ref.collection('messages').limit(400).get();
      const b = s.db.batch();
      msgs.docs.forEach((m) => b.delete(m.ref));
      if (msgs.size < 400) b.delete(t.ref);
      await b.commit();
    }
  } catch (error) { log.error('Sohbet saklama temizliği başarısız', error); }
}

let sweepTimer = null;
function startMaintenance() {
  if (sweepTimer) return;
  sweepTimer = setInterval(retentionSweep, 6 * 3600000);
  sweepTimer.unref();
  setTimeout(retentionSweep, 60000).unref();
}

module.exports = {
  events, listFriends, friendUids, areFriends, relation, sendRequest, respondRequest, removeFriend, block, unblock, blockedList, search,
  loadGlobal, globalHistory, sendGlobal, deleteGlobal, clearGlobal,
  sendDM, dmHistory, dmThreads, markDMRead, unreadDMCount, report, listReports, resolveReport,
  sendInvite, respondInvite, pendingInvites, startMaintenance, invalidateFriends, isBlockedBetween, profileLite
};
