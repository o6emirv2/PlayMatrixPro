'use strict';
const { EventEmitter } = require('events');
/** Destek talepleri: kullanıcı oluşturur ve yanıtlar, admin yanıtlar/kapatır. Her yanıt bildirim üretir. */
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
  const snap = await col().orderBy('updatedAt', 'desc').limit(300).get();
  const rows = snap.docs.map(view);
  if (v === version) cache = { at: Date.now(), rows };
  return rows;
}

const view = (doc) => { const d = doc.data ? { id: doc.id, ...doc.data() } : doc; return { id: d.id, uid: d.uid, username: d.username, email: d.email, subject: d.subject, category: d.category, status: d.status, messages: d.messages || [], createdAt: d.createdAt, updatedAt: d.updatedAt, lastFrom: d.lastFrom, unreadForUser: !!d.unreadForUser }; };

async function create(uid, input) {
  if (!createLimiterHour(uid)) throw fail(429, 'RATE_LIMITED', 'Kısa sürede çok fazla talep oluşturdun. Biraz sonra tekrar dene.');
  const user = await users.getUser(uid);
  if (!user) throw fail(403, 'PROFILE_REQUIRED');
  const subject = V.str(input.subject, { min: 4, max: 90, field: 'Konu' });
  const category = CATEGORIES.includes(input.category) ? input.category : 'Diğer';
  const message = V.str(input.message, { min: 10, max: 2000, field: 'Mesaj', multiline: true });
  const open = await col().where('uid', '==', uid).limit(30).get();
  if (open.docs.filter((d) => d.data().status !== 'closed').length >= MAX_OPEN) throw fail(409, 'CONFLICT', `Aynı anda en fazla ${MAX_OPEN} açık talebin olabilir.`);
  const now = Date.now();
  const doc = { uid, username: user.username, email: user.email || '', subject, category, status: 'open', messages: [{ from: 'user', text: message, at: now }], createdAt: now, updatedAt: now, lastFrom: 'user', unreadForUser: false };
  const ref = await col().add(doc);
  touch();
  events.emit('ticket', { id: ref.id, subject, uid });
  return view({ id: ref.id, ...doc });
}

async function listForUser(uid) {
  const snap = await col().where('uid', '==', uid).limit(50).get();
  return snap.docs.map(view).sort((a, b) => b.updatedAt - a.updatedAt);
}

async function reply(uid, id, text, { admin = null } = {}) {
  if (!admin && !replyLimiter(uid)) throw fail(429, 'RATE_LIMITED');
  const ref = col().doc(String(id).slice(0, 40));
  const body = V.str(text, { min: 1, max: 2000, field: 'Mesaj', multiline: true });
  let ticket = null;
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw fail(404, 'NOT_FOUND', 'Talep bulunamadı.');
    const d = snap.data();
    if (!admin && d.uid !== uid) throw fail(404, 'NOT_FOUND', 'Talep bulunamadı.');
    if (!admin && d.status === 'closed') throw fail(409, 'CONFLICT', 'Kapalı talebe yanıt yazılamaz. Yeni talep oluştur.');
    const messages = [...(d.messages || []), admin ? { from: 'admin', text: body, at: Date.now(), by: admin.email || 'Destek' } : { from: 'user', text: body, at: Date.now() }].slice(-100);
    const patch = { messages, updatedAt: Date.now(), lastFrom: admin ? 'admin' : 'user', status: admin ? 'answered' : 'open', unreadForUser: !!admin };
    tx.update(ref, patch);
    ticket = view({ id: snap.id, ...d, ...patch });
  });
  touch();
  if (admin) notifications.push(ticket.uid, { type: 'support', title: 'Destek talebin yanıtlandı', body: `"${ticket.subject}" talebine yeni bir yanıt var.`, link: `/?panel=support&ticket=${ticket.id}` }).catch(() => null);
  else events.emit('ticket', { id: ticket.id, subject: ticket.subject, uid, reply: true });
  return ticket;
}

async function markSeen(uid, id) {
  const ref = col().doc(String(id).slice(0, 40));
  const snap = await ref.get();
  if (snap.exists && snap.data().uid === uid && snap.data().unreadForUser) await ref.update({ unreadForUser: false });
  return true;
}

async function setStatus(id, status, actor, uid = null) {
  const ref = col().doc(String(id).slice(0, 40));
  const snap = await ref.get();
  if (!snap.exists || (uid && snap.data().uid !== uid)) throw fail(404, 'NOT_FOUND', 'Talep bulunamadı.');
  const next = V.oneOf(status, ['open', 'answered', 'closed'], { field: 'Durum' });
  const updatedAt = Date.now();
  await ref.update({ status: next, updatedAt, closedBy: next === 'closed' ? (actor?.email || 'user') : null });
  touch();
  return view({ id: snap.id, ...snap.data(), status: next, updatedAt });
}

async function listAll({ status = 'active', limit = 100 } = {}) {
  return (await recentTickets()).filter((t) => status === 'all' || (status === 'active' ? t.status !== 'closed' : t.status === status)).slice(0, limit);
}

/** Tek talep (bildirimden ya da kullanıcı ayrıntısından doğrudan açmak için; kapalı talepler de gelir). */
async function get(id) {
  const snap = await col().doc(String(id).slice(0, 40)).get();
  if (!snap.exists) throw fail(404, 'NOT_FOUND', 'Talep bulunamadı.');
  return view(snap);
}

/** Bekleyen iş sayıları: yanıt bekleyen ve aktif talepler. */
async function pending() {
  const rows = (await recentTickets()).filter((t) => t.status !== 'closed');
  return { open: rows.filter((t) => t.status === 'open').length, active: rows.length };
}

module.exports = { events, CATEGORIES, create, listForUser, reply, markSeen, setStatus, listAll, get, pending };
