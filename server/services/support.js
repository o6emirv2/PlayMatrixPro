'use strict';
/** Destek talepleri: kullanıcı oluşturur ve yanıtlar, admin yanıtlar/kapatır. Her yanıt bildirim üretir. */
const { EventEmitter } = require('events');
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const V = require('../lib/validate');
const { createLimiter } = require('../lib/ttlMap');
const users = require('./users');
const notifications = require('./notifications');

const events = new EventEmitter();
const CATEGORIES = ['Hesap', 'Bakiye ve ödüller', 'Oyunlar', 'Sohbet ve şikâyet', 'Teknik sorun', 'Diğer'];
const createLimiterHour = createLimiter({ windowMs: 3600000, max: 4 });
const replyLimiter = createLimiter({ windowMs: 60000, max: 6 });
const MAX_OPEN = 3;

function db() { const s = fb.get(); if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE'); return s.db; }
const col = () => db().collection('supportTickets');
const view = ({ id, uid, username, email, subject, category, status, messages, createdAt, updatedAt, unreadForUser }) => ({ id, uid, username, email, subject, category, status, messages, createdAt, updatedAt, unreadForUser });
const rowsOf = (snap) => snap.docs.map((d) => view({ id: d.id, ...d.data() }));
/** Oyuncuya giden görünüm: yanıtı yazan yöneticinin e-posta adresi yer almaz. */
const forPlayer = (ticket) => ({ ...ticket, messages: ticket.messages.map(({ from, text, at }) => ({ from, text, at })) });

/**
 * Yönetim panelinin talep listesi kısa süre bellekte tutulur: panel açıkken her yenilemede yüzlerce belge
 * okunup Firestore kotası tükenmesin. Her yeni talep, yanıt ve durum değişikliği önbelleği sıfırlar.
 */
const CACHE_MS = 60000;
let cache = null;
let version = 0;
function touch() { cache = null; version += 1; }
async function recentTickets() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const v = version;
  const rows = rowsOf(await col().orderBy('updatedAt', 'desc').limit(300).get());
  if (v === version) cache = { at: Date.now(), rows };
  return rows;
}

async function openCount(uid) {
  const snaps = await Promise.all(['open', 'answered'].map((status) => col().where('uid', '==', uid).where('status', '==', status).limit(MAX_OPEN).get()));
  return snaps.reduce((sum, snap) => sum + snap.size, 0);
}

async function create(uid, input) {
  const user = await users.getUser(uid);
  const subject = V.str(input.subject, { min: 4, max: 90, field: 'Konu' });
  const category = CATEGORIES.includes(input.category) ? input.category : 'Diğer';
  const text = V.str(input.message, { min: 10, max: 2000, field: 'Mesaj', multiline: true });
  if (await openCount(uid) >= MAX_OPEN) throw fail(409, 'CONFLICT', `Aynı anda en fazla ${MAX_OPEN} açık talebin olabilir.`);
  if (!createLimiterHour(uid)) throw fail(429, 'RATE_LIMITED', 'Kısa sürede çok fazla talep oluşturdun. Biraz sonra tekrar dene.');
  const now = Date.now();
  const doc = { uid, username: user.username, email: user.email || '', subject, category, status: 'open', messages: [{ from: 'user', text, at: now }], createdAt: now, updatedAt: now, unreadForUser: false };
  const ref = await col().add(doc);
  touch();
  events.emit('ticket', { id: ref.id, subject });
  return forPlayer(view({ id: ref.id, ...doc }));
}

async function listForUser(uid) {
  const rows = rowsOf(await col().where('uid', '==', uid).limit(50).get());
  return rows.map(forPlayer).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Rozet için: yalnızca okunmamış yanıtı olan talepler sorgulanır. */
const unreadCount = async (uid) => (await col().where('uid', '==', uid).where('unreadForUser', '==', true).limit(50).get()).size;

/** Oyuncunun (uid) ya da yöneticinin (admin) yanıtı. */
async function reply(id, rawText, { uid = '', admin = null }) {
  if (!admin && !replyLimiter(uid)) throw fail(429, 'RATE_LIMITED');
  const ref = col().doc(V.docId(id));
  const text = V.str(rawText, { min: 1, max: 2000, field: 'Mesaj', multiline: true });
  let ticket = null;
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.data();
    if (!d || (!admin && d.uid !== uid)) throw fail(404, 'NOT_FOUND', 'Talep bulunamadı.');
    if (!admin && d.status === 'closed') throw fail(409, 'CONFLICT', 'Kapalı talebe yanıt yazılamaz. Yeni talep oluştur.');
    const at = Date.now();
    const message = admin ? { from: 'admin', text, at, by: admin.email || 'Destek' } : { from: 'user', text, at };
    const patch = { messages: [...d.messages, message].slice(-100), updatedAt: at, status: admin ? 'answered' : 'open', unreadForUser: !!admin };
    tx.update(ref, patch);
    ticket = view({ id: snap.id, ...d, ...patch });
  });
  touch();
  if (admin) notifications.push(ticket.uid, { type: 'support', title: 'Destek talebin yanıtlandı', body: `"${ticket.subject}" talebine yeni bir yanıt var.`, link: `/?panel=support&ticket=${ticket.id}` }).catch(() => null);
  else events.emit('ticket', { id: ticket.id, subject: ticket.subject, reply: true });
  return admin ? ticket : forPlayer(ticket);
}

/** Tek talep (bildirimden ya da kullanıcı ayrıntısından doğrudan açmak için; kapalı talepler de gelir). */
async function get(id) {
  const snap = await col().doc(V.docId(id)).get();
  if (!snap.exists) throw fail(404, 'NOT_FOUND', 'Talep bulunamadı.');
  return view({ id: snap.id, ...snap.data() });
}

async function ownTicket(uid, id) {
  const ticket = await get(id);
  if (ticket.uid !== uid) throw fail(404, 'NOT_FOUND', 'Talep bulunamadı.');
  return ticket;
}

async function markSeen(uid, id) {
  const ticket = await ownTicket(uid, id);
  if (ticket.unreadForUser) await col().doc(ticket.id).update({ unreadForUser: false });
}

async function setStatus(id, status) {
  const ticket = await get(id);
  const patch = { status, updatedAt: Date.now() };
  await col().doc(ticket.id).update(patch);
  touch();
  return { ...ticket, ...patch };
}

/** Oyuncu kendi talebini kapatır. */
async function close(uid, id) {
  await ownTicket(uid, id);
  await setStatus(id, 'closed');
}

async function listAll({ status, limit }) {
  const wanted = { all: () => true, active: (t) => t.status !== 'closed' }[status] || ((t) => t.status === status);
  return (await recentTickets()).filter(wanted).slice(0, limit);
}

/** Bekleyen iş sayıları: yanıt bekleyen ve aktif talepler. */
async function pending() {
  const active = (await recentTickets()).filter((t) => t.status !== 'closed');
  return { open: active.filter((t) => t.status === 'open').length, active: active.length };
}

module.exports = { events, CATEGORIES, create, listForUser, unreadCount, reply, markSeen, setStatus, close, listAll, get, pending };
