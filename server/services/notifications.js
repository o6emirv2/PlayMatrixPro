'use strict';
/** Bildirim merkezi: kişisel bildirimler (users/{uid}/notifications) + herkese duyurular (broadcasts). */
const { EventEmitter } = require('events');
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const { cleanText, docId } = require('../lib/validate');
const users = require('./users');

const events = new EventEmitter();
const MAX_PER_USER = 60;
const SITE_PATH = /^\/(?!\/)[a-zA-Z0-9/_?=&#.-]*$/;

function db() { const s = fb.get(); if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE'); return s.db; }
const col = (uid) => db().collection('users').doc(uid).collection('notifications');
const itemOf = ({ type, title, body, link = '' }) => ({ type, title: cleanText(title, 90), body: cleanText(body, 400), link, at: Date.now(), read: false });

/**
 * Kalıcı bildirim yazar ve çevrimiçiyse anında iletir.
 * type: reward | social | support | system | level | game
 */
async function push(uid, input) {
  const doc = itemOf(input);
  const ref = await col(uid).add(doc);
  events.emit('notify', { uid, item: { id: ref.id, ...doc } });
}

/** Kaydedilmeyen anlık bildirim (oyun daveti). */
function ephemeral(uid, { data = {}, ...input }) {
  const id = `tmp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  events.emit('notify', { uid, item: { id, ...itemOf(input), data, ephemeral: true } });
}

/* ------------------------------ Duyurular ------------------------------ */
/** Son duyurular herkes için aynıdır; her sayfa açılışında yeniden okunmasın diye bir dakika bellekte tutulur. */
let recent = null;
async function recentBroadcasts() {
  if (!recent || Date.now() - recent.at > 60000) recent = { at: Date.now(), items: await listBroadcasts(10) };
  return recent.items.filter((b) => b.active !== false);
}

/** Oyuncunun göreceği duyurular; hesabından bir haftadan eski olanlar gösterilmez. */
async function broadcastsFor(user) {
  const rows = (await recentBroadcasts()).filter((b) => b.at >= user.createdAt - 7 * 86400000);
  return rows.map(({ id, title, body, link = '', at }) => ({ id: `b_${id}`, type: 'system', title, body, link, at, read: at <= Number(user.lastBroadcastReadAt || 0) }));
}

async function broadcast({ title, body, link, actor }) {
  const doc = { title: cleanText(title, 90), body: cleanText(body, 400), link: cleanText(link, 200), at: Date.now(), active: true, actor: { uid: actor.uid, email: actor.email } };
  if (!doc.title || !doc.body) throw fail(400, 'VALIDATION', 'Başlık ve mesaj zorunlu.');
  if (doc.link && !SITE_PATH.test(doc.link)) throw fail(400, 'VALIDATION', 'Bağlantı site içi bir yol olmalı, ör. /games/chess/');
  const ref = await db().collection('broadcasts').add(doc);
  recent = null;
  events.emit('broadcast', { id: `b_${ref.id}`, type: 'system', title: doc.title, body: doc.body, link: doc.link, at: doc.at, read: false });
  return { id: ref.id, ...doc };
}

async function listBroadcasts(limit) {
  const snap = await db().collection('broadcasts').orderBy('at', 'desc').limit(limit).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function setBroadcastActive(id, active) {
  const ref = db().collection('broadcasts').doc(docId(id));
  if (!(await ref.get()).exists) throw fail(404, 'NOT_FOUND', 'Duyuru bulunamadı.');
  await ref.update({ active });
  recent = null;
}

/* ------------------------------ Oyuncunun listesi ------------------------------ */
async function list(uid, limit) {
  const user = await users.getUser(uid);
  const [snap, broadcasts] = await Promise.all([col(uid).orderBy('at', 'desc').limit(MAX_PER_USER + 10).get(), broadcastsFor(user)]);
  const surplus = snap.docs.slice(MAX_PER_USER);
  if (surplus.length) {
    const batch = db().batch();
    surplus.forEach((d) => batch.delete(d.ref));
    batch.commit().catch(() => null);
  }
  const all = [...snap.docs.slice(0, MAX_PER_USER).map((d) => ({ id: d.id, ...d.data() })), ...broadcasts].sort((a, b) => b.at - a.at);
  return { items: all.slice(0, limit), unread: all.filter((i) => !i.read).length };
}

/** Rozet için: yalnızca okunmamış bildirimler sorgulanır. */
async function unreadCount(uid) {
  const user = await users.getUser(uid);
  const [snap, broadcasts] = await Promise.all([col(uid).where('read', '==', false).limit(MAX_PER_USER).get(), broadcastsFor(user)]);
  return snap.size + broadcasts.filter((b) => !b.read).length;
}

async function markBroadcastsRead(uid) {
  await db().collection('users').doc(uid).update({ lastBroadcastReadAt: Date.now() });
  users.invalidate(uid);
}

async function markRead(uid, id) {
  if (String(id).startsWith('b_')) await markBroadcastsRead(uid);
  else await col(uid).doc(docId(id)).update({ read: true }).catch(() => null); // bildirim bu arada silinmiş olabilir
}

async function markAllRead(uid) {
  const snap = await col(uid).where('read', '==', false).limit(400).get();
  const batch = db().batch();
  snap.docs.forEach((d) => batch.update(d.ref, { read: true }));
  await batch.commit();
  await markBroadcastsRead(uid);
}

async function clearAll(uid) {
  const snap = await col(uid).limit(400).get();
  const batch = db().batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
  await markBroadcastsRead(uid);
}

module.exports = { events, push, ephemeral, list, unreadCount, markRead, markAllRead, clearAll, broadcast, listBroadcasts, setBroadcastActive };
