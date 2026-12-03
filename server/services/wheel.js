'use strict';
/** Günlük çark: her gün 00:00 (TSİ) yenilenir. Sonuç sunucuda kriptografik rastgelelikle belirlenir. */
const crypto = require('crypto');
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const time = require('../lib/time');
const users = require('./users');
const economy = require('./economy');
const { configService } = require('./configService');

function db() { const s = fb.get(); if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE'); return s.db; }

function pickSegment(segments) {
  const total = segments.reduce((sum, s) => sum + s.weight, 0);
  let roll = (crypto.randomInt(0, 1_000_000_000) / 1_000_000_000) * total;
  for (let i = 0; i < segments.length; i += 1) { roll -= segments[i].weight; if (roll < 0) return i; }
  return segments.length - 1;
}

async function status(uid) {
  const cfg = configService.get().wheel;
  const day = time.dayKey();
  const snap = await db().collection('wheelSpins').doc(`${uid}_${day}`).get();
  return {
    enabled: cfg.enabled,
    requireVerified: cfg.requireVerified,
    available: cfg.enabled && !snap.exists,
    spunToday: snap.exists,
    lastPrize: snap.exists ? snap.data().amount : 0,
    nextResetAt: time.nextDayReset(),
    segments: cfg.segments.map((s) => ({ amount: s.amount }))
  };
}

async function spin(uid) {
  const cfg = configService.get().wheel;
  if (!cfg.enabled) throw fail(403, 'WHEEL_DISABLED');
  const user = await users.getUser(uid, { fresh: true });
  if (!user) throw fail(403, 'PROFILE_REQUIRED');
  if (cfg.requireVerified && !user.emailVerified) throw fail(403, 'EMAIL_NOT_VERIFIED', 'Çarkı çevirmek için önce e-posta adresini doğrula.');
  const day = time.dayKey();
  const segments = cfg.segments;
  const index = pickSegment(segments);
  const amount = segments[index].amount;
  const spinRef = db().collection('wheelSpins').doc(`${uid}_${day}`);
  const userRef = db().collection('users').doc(uid);
  const ledgerRef = db().collection('ledger').doc(`wheel_${uid}_${day}`);
  let balance = 0;
  await db().runTransaction(async (tx) => {
    const [spinSnap, userSnap] = await Promise.all([tx.get(spinRef), tx.get(userRef)]);
    if (spinSnap.exists) throw fail(409, 'WHEEL_USED', undefined, { nextResetAt: time.nextDayReset() });
    if (!userSnap.exists) throw fail(403, 'PROFILE_REQUIRED');
    if (users.isBanned(userSnap.data())) throw fail(403, 'ACCOUNT_BANNED');
    balance = Math.trunc(userSnap.data().balance || 0) + amount;
    tx.set(spinRef, { uid, day, amount, index, at: Date.now() });
    tx.update(userRef, { balance, updatedAt: Date.now() });
    tx.set(ledgerRef, { uid, delta: amount, balanceAfter: balance, reason: 'wheel', meta: { day, index }, at: Date.now() });
  });
  users.invalidate(uid);
  economy.events.emit('balance', { uid, balance, delta: amount, reason: 'wheel' });
  return { index, amount, balance, nextResetAt: time.nextDayReset(), segments: segments.map((s) => ({ amount: s.amount })) };
}

module.exports = { status, spin, pickSegment };
