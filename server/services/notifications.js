'use strict';
/** Bildirim merkezi: kişisel bildirimler (users/{uid}/notifications) + herkese duyurular (broadcasts). */
const { EventEmitter } = require('events');
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const { cleanText } = require('../lib/validate');
const users = require('./users');

const events = new EventEmitter();
events.setMaxListeners(50);
const TYPES = ['reward', 'social', 'invite', 'support', 'system', 'level', 'game'];
const MAX_PER_USER = 60;

function db() { const s = fb.get(); if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE'); return s.db; }
const col = (uid) => db().collection('users').doc(uid).collection('notifications');

function normalize(input = {}) {
  return {
    type: TYPES.includes(input.type) ? input.type : 'system',
    title: cleanText(input.title || 'Bildirim', 90),
    body: cleanText(input.body || '', 300),
    link: /^\/(?!\/)[a-zA-Z0-9/_?=&#.-]*$/.test(String(input.link || '')) ? String(input.link) : '',
    data: input.data && typeof input.data === 'object' ? JSON.parse(JSON.stringify(input.data)) : {},
    at: Date.now(),
    read: false
  };
}

/** Kalıcı bildirim yazar ve çevrimiçiyse anında iletir. */
async function push(uid, input) {
  if (!uid) return null;
  const doc = normalize(input);
  const ref = col(uid).doc();
  await ref.set(doc);
  const item = { id: ref.id, ...doc };
  events.emit('notify', { uid, item });
  return item;
}

/** Kalıcı olmayan anlık bildirim (ör. oyun daveti). */
function ephemeral(uid, input) {
  const item = { id: `tmp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, ...normalize(input), ephemeral: true };
  events.emit('notify', { uid, item });
  return item;
}

async function list(uid, limit = 30) {
  const user = await users.getUser(uid);
  const lastRead = Number(user?.lastBroadcastReadAt || 0);
  const [personalSnap, broadcastSnap] = await Promise.all([
    col(uid).orderBy('at', 'desc').limit(MAX_PER_USER + 10).get(),
    db().collection('broadcasts').orderBy('at', 'desc').limit(10).get()
  ]);
  const personal = personalSnap.docs.map((d) => ({ id: d.id, ...d.data(), scope: 'personal' }));
  if (personal.length > MAX_PER_USER) {
    const batch = db().batch();
    personal.slice(MAX_PER_USER).forEach((n) => batch.delete(col(uid).doc(n.id)));
    batch.commit().catch(() => null);
  }
  const createdAt = Number(user?.createdAt || 0);
  const broadcasts = broadcastSnap.docs.map((d) => ({ id: `b_${d.id}`, ...d.data(), scope: 'broadcast' }))
    .filter((b) => b.active !== false && b.at >= createdAt - 7 * 86400000)
    .map((b) => ({ id: b.id, type: 'system', title: b.title, body: b.body, link: b.link || '', at: b.at, read: b.at <= lastRead, scope: 'broadcast' }));
  const items = [...personal.slice(0, MAX_PER_USER), ...broadcasts].sort((a, b) => b.at - a.at).slice(0, limit);
  return { items, unread: items.filter((i) => !i.read).length };
}

async function markRead(uid, id) {
  if (String(id).startsWith('b_')) return markAllBroadcastsRead(uid);
  await col(uid).doc(String(id).slice(0, 60)).update({ read: true }).catch(() => null);
  return true;
}

async function markAllBroadcastsRead(uid) {
  await db().collection('users').doc(uid).update({ lastBroadcastReadAt: Date.now() });
  users.invalidate(uid);
  return true;
}

async function markAllRead(uid) {
  const snap = await col(uid).where('read', '==', false).limit(100).get();
  const batch = db().batch();
  snap.docs.forEach((d) => batch.update(d.ref, { read: true }));
  batch.update(db().collection('users').doc(uid), { lastBroadcastReadAt: Date.now() });
  await batch.commit();
  users.invalidate(uid);
  return snap.size;
}

async function clearAll(uid) {
  const snap = await col(uid).limit(200).get();
  const batch = db().batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  batch.update(db().collection('users').doc(uid), { lastBroadcastReadAt: Date.now() });
  await batch.commit();
  users.invalidate(uid);
  return snap.size;
}

async function broadcast({ title, body, link = '', actor }) {
  const doc = { title: cleanText(title, 90), body: cleanText(body, 400), link: /^\/(?!\/)[a-zA-Z0-9/_?=&#.-]*$/.test(String(link || '').trim()) ? String(link).trim() : '', at: Date.now(), active: true, actor: actor ? { uid: actor.uid, email: actor.email } : null };
  if (!doc.title || !doc.body) throw fail(400, 'VALIDATION', 'Başlık ve mesaj zorunlu.');
  if (String(link || '').trim() && !doc.link) throw fail(400, 'VALIDATION', 'Bağlantı site içi bir yol olmalı, ör. /games/chess/');
  const ref = await db().collection('broadcasts').add(doc);
  events.emit('broadcast', { id: `b_${ref.id}`, type: 'system', title: doc.title, body: doc.body, link: doc.link, at: doc.at, read: false, scope: 'broadcast' });
  return { id: ref.id, ...doc };
}

async function listBroadcasts(limit = 30) {
  const snap = await db().collection('broadcasts').orderBy('at', 'desc').limit(limit).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function setBroadcastActive(id, active) {
  const ref = db().collection('broadcasts').doc(String(id));
  if (!(await ref.get()).exists) throw fail(404, 'NOT_FOUND', 'Duyuru bulunamadı.');
  await ref.update({ active: !!active });
  return true;
}

module.exports = { events, push, ephemeral, list, markRead, markAllRead, clearAll, broadcast, listBroadcasts, setBroadcastActive };
