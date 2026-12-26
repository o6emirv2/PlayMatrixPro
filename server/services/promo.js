'use strict';
/** Promosyon kodları: admin tarafından oluşturulur, kullanıcı başına bir kez ve atomik limit kontrolüyle kullanılır. */
const crypto = require('crypto');
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const V = require('../lib/validate');
const users = require('./users');
const economy = require('./economy');
const levels = require('./levels');
const { configService } = require('./configService');

function db() { const s = fb.get(); if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE'); return s.db; }
const CODE_RE = /^[A-Z0-9_-]{4,24}$/;
const normalizeCode = (v) => String(v || '').trim().toUpperCase().replace(/\s+/g, '').slice(0, 24);
/** Biçimi bozuk kod veritabanına hiç sorulmaz. */
function validCode(raw) {
  const code = normalizeCode(raw);
  if (!CODE_RE.test(code)) throw fail(404, 'PROMO_NOT_FOUND');
  return code;
}
const codeRef = (code) => db().collection('promoCodes').doc(code);

function generateCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // karıştırılan I, O, 0 ve 1 yok
  return `PM-${Array.from({ length: 8 }, () => alphabet[crypto.randomInt(0, alphabet.length)]).join('')}`;
}

function view({ code, amount, maxUses, uses, expiresAt, active, minLevel, requireVerified, note }) {
  let state = 'active';
  if (!active) state = 'inactive';
  else if (expiresAt && expiresAt < Date.now()) state = 'expired';
  else if (maxUses && uses >= maxUses) state = 'exhausted';
  return { code, amount, maxUses, uses, expiresAt, active, minLevel, requireVerified, note, state };
}

async function create(input, actor) {
  const code = normalizeCode(input.code) || generateCode();
  if (!CODE_RE.test(code)) throw fail(400, 'VALIDATION', 'Kod 4–24 karakter olmalı; harf, rakam, - ve _ kullanılabilir.');
  const amount = V.int(input.amount, { min: 1, max: 10_000_000, field: 'Tutar' });
  const maxUses = V.int(input.maxUses ?? 0, { min: 0, max: 1_000_000, field: 'Kullanım limiti' });
  const minLevel = V.int(input.minLevel ?? 1, { min: 1, max: 500, field: 'Minimum seviye' });
  const hours = V.int(input.durationHours ?? 0, { min: 0, max: 24 * 365, field: 'Geçerlilik' });
  const doc = {
    code, amount, maxUses, uses: 0, minLevel,
    expiresAt: hours ? Date.now() + hours * 3600000 : 0,
    active: true,
    requireVerified: input.requireVerified !== undefined ? V.bool(input.requireVerified) : configService.get().promo.requireVerified,
    note: V.cleanText(input.note, 120),
    createdAt: Date.now(),
    createdBy: { uid: actor.uid, email: actor.email }
  };
  const ref = codeRef(code);
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) throw fail(409, 'CONFLICT', 'Bu kod zaten var.');
    tx.set(ref, doc);
  });
  return view(doc);
}

async function update(code, patch, actor) {
  const ref = codeRef(validCode(code));
  const snap = await ref.get();
  if (!snap.exists) throw fail(404, 'PROMO_NOT_FOUND');
  const next = { updatedAt: Date.now(), updatedBy: { uid: actor.uid, email: actor.email } };
  if (patch.active !== undefined) next.active = V.bool(patch.active);
  if (patch.amount !== undefined) next.amount = V.int(patch.amount, { min: 1, max: 10_000_000, field: 'Tutar' });
  if (patch.maxUses !== undefined) next.maxUses = V.int(patch.maxUses, { min: 0, max: 1_000_000, field: 'Kullanım limiti' });
  if (patch.expiresAt !== undefined) next.expiresAt = V.int(patch.expiresAt, { min: 0, max: 8_000_000_000_000, field: 'Bitiş' });
  if (patch.minLevel !== undefined) next.minLevel = V.int(patch.minLevel, { min: 1, max: 500, field: 'Minimum seviye' });
  if (patch.requireVerified !== undefined) next.requireVerified = V.bool(patch.requireVerified);
  if (patch.note !== undefined) next.note = V.cleanText(patch.note, 120);
  await ref.update(next);
  return view({ ...snap.data(), ...next });
}

/** Silinen kodu döndürür. */
async function remove(rawCode) {
  const code = validCode(rawCode);
  await codeRef(code).delete();
  return code;
}

async function list() {
  const snap = await db().collection('promoCodes').orderBy('createdAt', 'desc').limit(300).get();
  return snap.docs.map((d) => view(d.data()));
}

async function claims(code) {
  const snap = await db().collection('promoClaims').where('code', '==', validCode(code)).limit(300).get();
  return snap.docs.map((d) => d.data()).sort((a, b) => b.at - a.at);
}

async function claim(uid, rawCode) {
  const code = validCode(rawCode);
  const promoRef = codeRef(code);
  const claimRef = db().collection('promoClaims').doc(`${code}_${uid}`);
  const userRef = db().collection('users').doc(uid);
  const ledgerRef = db().collection('ledger').doc(`promo_${code}_${uid}`);
  let result = null;
  await db().runTransaction(async (tx) => {
    const [promoSnap, claimSnap, userSnap] = await Promise.all([tx.get(promoRef), tx.get(claimRef), tx.get(userRef)]);
    if (!promoSnap.exists) throw fail(404, 'PROMO_NOT_FOUND');
    if (!userSnap.exists) throw fail(403, 'PROFILE_REQUIRED');
    const promo = promoSnap.data();
    const user = userSnap.data();
    if (users.isBanned(user)) throw fail(403, 'ACCOUNT_BANNED');
    if (claimSnap.exists) throw fail(409, 'PROMO_USED');
    if (!promo.active) throw fail(409, 'PROMO_INACTIVE');
    if (promo.expiresAt && promo.expiresAt < Date.now()) throw fail(409, 'PROMO_EXPIRED');
    if (promo.maxUses && Number(promo.uses || 0) >= promo.maxUses) throw fail(409, 'PROMO_LIMIT');
    if (promo.requireVerified !== false && !user.emailVerified) throw fail(403, 'EMAIL_NOT_VERIFIED', 'Promosyon kodu kullanmak için önce e-posta adresini doğrula.');
    const level = levels.levelFromWagered(user.totalWagered);
    if (level < Number(promo.minLevel || 1)) throw fail(403, 'PROMO_LEVEL', `Bu kod için en az ${promo.minLevel}. seviye olmalısın.`);
    const amount = Math.trunc(promo.amount);
    const balance = Math.trunc(user.balance || 0) + amount;
    tx.update(promoRef, { uses: Number(promo.uses || 0) + 1, lastUsedAt: Date.now() });
    tx.set(claimRef, { code, uid, username: user.username, amount, at: Date.now() });
    tx.update(userRef, { balance, updatedAt: Date.now() });
    tx.set(ledgerRef, { uid, delta: amount, balanceAfter: balance, reason: 'promo', meta: { code }, at: Date.now() });
    result = { code, amount, balance };
  });
  users.invalidate(uid);
  economy.events.emit('balance', { uid, balance: result.balance, delta: result.amount, reason: 'promo' });
  return result;
}

module.exports = { create, update, remove, list, claims, claim, generateCode };
