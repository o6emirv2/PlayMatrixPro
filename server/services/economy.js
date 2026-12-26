'use strict';
/**
 * MC ekonomisi. Tüm bakiye değişiklikleri Firestore işlemleri (transaction) ile atomik yapılır.
 *
 * Oyun bahisleri "emanet" (escrow) modeliyle çalışır:
 *   placeStake  → bakiye düşülür, users.openStakes.<id> kaydı açılır
 *   settleStake → ödeme yapılır, kayıt kapanır, harcanan MC seviye/haftalık aktifliğe işlenir
 * Sunucu yeniden başlarsa açık kalan emanetler açılışta otomatik iade edilir (refundOrphanStakes).
 * Böylece yeniden başlatma, çökme veya dağıtım sırasında hiçbir oyuncu MC kaybetmez.
 */
const { EventEmitter } = require('events');
const fb = require('../config/firebase');
const env = require('../config/env');
const { fail } = require('../lib/errors');
const log = require('../lib/logger').child('economy');
const users = require('./users');
const levels = require('./levels');
const time = require('../lib/time');

const events = new EventEmitter();
events.setMaxListeners(50);

const REASON_LABELS = Object.freeze({
  signup_bonus: 'Kayıt ödülü',
  email_bonus: 'E-posta doğrulama ödülü',
  weekly_reward: 'Haftalık aktiflik ödülü',
  wheel: 'Günlük çark',
  promo: 'Promosyon kodu',
  admin_credit: 'Yönetici: bakiye ekleme',
  admin_debit: 'Yönetici: bakiye düşme',
  admin_set: 'Yönetici: bakiye düzenleme',
  mass_reward: 'Toplu ödül',
  stake_refund: 'Yarım kalan oyun iadesi'
});

function db() {
  const s = fb.get();
  if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE');
  return s.db;
}
const safeKey = (key) => String(key).replace(/[^A-Za-z0-9_.:-]/g, '_').replace(/\//g, '_').slice(0, 300);
const toInt = (v) => Math.trunc(Number(v) || 0);
/** Firestore alan yolu olarak güvenli emanet anahtarı (yalnızca harf, rakam, alt çizgi). */
const stakeKey = (id) => String(id).replace(/[^A-Za-z0-9_]/g, '_').slice(0, 120);

/** Ödül/yönetici gibi oyun dışı kredi. key benzersizdir: aynı key ile ikinci çağrı tekrar ödeme yapmaz. */
async function credit({ uid, amount, reason, key, meta = {}, actor = null, allowNegativeResult = false }) {
  const delta = toInt(amount);
  if (!uid || !delta) throw fail(400, 'VALIDATION', 'Tutar geçersiz.');
  const userRef = db().collection('users').doc(uid);
  const ledgerRef = db().collection('ledger').doc(safeKey(key));
  let result = null;
  await db().runTransaction(async (tx) => {
    const [ledgerSnap, userSnap] = await Promise.all([tx.get(ledgerRef), tx.get(userRef)]);
    if (ledgerSnap.exists) { result = { duplicate: true, balance: toInt(userSnap.data()?.balance) }; return; }
    if (!userSnap.exists) throw fail(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
    const current = toInt(userSnap.data().balance);
    let next = current + delta;
    if (next < 0 && !allowNegativeResult) throw fail(409, 'INSUFFICIENT_BALANCE');
    next = Math.max(0, next);
    tx.update(userRef, { balance: next, updatedAt: Date.now() });
    tx.set(ledgerRef, { uid, delta: next - current, balanceAfter: next, reason, meta, actor: actor ? { uid: actor.uid || '', email: actor.email || '' } : null, at: Date.now() });
    result = { duplicate: false, balance: next, delta: next - current };
  });
  users.invalidate(uid);
  if (!result.duplicate) events.emit('balance', { uid, balance: result.balance, delta: result.delta, reason });
  return result;
}

/** Yönetici: bakiyeyi doğrudan belirli bir değere ayarla. */
async function setBalance({ uid, balance, actor, note = '' }) {
  const target = Math.max(0, toInt(balance));
  const userRef = db().collection('users').doc(uid);
  const ledgerRef = db().collection('ledger').doc();
  let result = null;
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw fail(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
    const current = toInt(snap.data().balance);
    tx.update(userRef, { balance: target, updatedAt: Date.now() });
    tx.set(ledgerRef, { uid, delta: target - current, balanceAfter: target, reason: 'admin_set', meta: { note }, actor: { uid: actor?.uid || '', email: actor?.email || '' }, at: Date.now() });
    result = { balance: target, delta: target - current };
  });
  users.invalidate(uid);
  events.emit('balance', { uid, balance: result.balance, delta: result.delta, reason: 'admin_set' });
  return result;
}

/** Oyun bahsi için emanet aç. */
async function placeStake({ uid, amount, game, ref, stakeId }) {
  const value = toInt(amount);
  if (!uid || value <= 0) throw fail(400, 'BET_INVALID');
  const userRef = db().collection('users').doc(uid);
  const id = stakeKey(stakeId);
  let balance = 0;
  let placed = false;
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw fail(403, 'PROFILE_REQUIRED');
    const user = snap.data();
    if (users.isBanned(user)) throw fail(403, 'ACCOUNT_BANNED');
    placed = false;
    if (user.openStakes && user.openStakes[id]) { balance = toInt(user.balance); return; }
    const current = toInt(user.balance);
    if (current < value) throw fail(409, 'INSUFFICIENT_BALANCE');
    balance = current - value;
    tx.update(userRef, {
      balance,
      [`openStakes.${id}`]: { amount: value, game, ref: String(ref || ''), at: Date.now(), instance: env.instanceId },
      hasOpenStakes: true,
      updatedAt: Date.now()
    });
    placed = true;
  });
  users.invalidate(uid);
  events.emit('balance', { uid, balance, delta: placed ? -value : 0, reason: `${game}_stake` });
  return { balance, stakeId: id };
}

/**
 * Emaneti sonuçlandır.
 * outcome: 'win' | 'loss' | 'draw' | 'refund'
 * countWager: harcanan MC seviye ve haftalık aktifliğe sayılsın mı (iade/iptalde false).
 * extra: { multiplier, opponent, note } → son oyunlar listesine eklenir.
 */
async function settleStake({ uid, stakeId, payout = 0, outcome, game, countWager = true, extra = {} }) {
  const id = stakeKey(stakeId);
  const pay = Math.max(0, toInt(payout));
  const userRef = db().collection('users').doc(uid);
  let result = null;
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) { result = { duplicate: true, missing: true }; return; }
    const user = snap.data();
    const stake = user.openStakes ? user.openStakes[id] : null;
    if (!stake) { result = { duplicate: true, balance: toInt(user.balance) }; return; }
    const amount = toInt(stake.amount);
    const balance = toInt(user.balance) + pay;
    const remaining = Object.keys(user.openStakes || {}).filter((k) => k !== id).length;
    const patch = {
      balance,
      [`openStakes.${id}`]: fb.get().FieldValue.delete(),
      hasOpenStakes: remaining > 0,
      updatedAt: Date.now()
    };
    const previousLevel = levels.levelFromWagered(user.totalWagered);
    let level = previousLevel;
    let wageredTotal = null;
    if (countWager && outcome !== 'refund') {
      const totalWagered = toInt(user.totalWagered) + amount;
      level = levels.levelFromWagered(totalWagered);
      patch.totalWagered = totalWagered;
      patch.level = level;
      wageredTotal = totalWagered;
      const s = (user.stats && user.stats[game]) || {};
      const inc = (k, v = 1) => { patch[`stats.${game}.${k}`] = toInt(s[k]) + v; };
      inc('played');
      inc('wagered', amount);
      if (outcome === 'win') { inc('wins'); inc('won', pay); }
      else if (outcome === 'loss') inc('losses');
      else if (outcome === 'draw' && game !== 'crash') inc('draws');
      if (game === 'crash' && outcome === 'win' && Number(extra.multiplier) > Number(s.best || 0)) patch[`stats.${game}.best`] = Number(extra.multiplier);
    }
    if (outcome !== 'refund' || extra.recordRefund) {
      const entry = { game, outcome, amount, payout: pay, at: Date.now(), ref: String(stake.ref || '').slice(0, 60) };
      if (extra.multiplier) entry.multiplier = Number(extra.multiplier);
      if (extra.opponent) entry.opponent = String(extra.opponent).slice(0, 40);
      if (extra.note) entry.note = String(extra.note).slice(0, 60);
      patch.recentGames = [entry, ...(Array.isArray(user.recentGames) ? user.recentGames : [])].slice(0, 20);
    }
    tx.update(userRef, patch);
    result = { duplicate: false, balance, amount, payout: pay, level, previousLevel, levelUp: level > previousLevel, totalWagered: wageredTotal, username: user.username, avatar: user.avatar, frame: user.frame };
  });
  users.invalidate(uid);
  if (result && !result.duplicate) {
    // Sayılan bahislerde seviye ilerlemesi de gönderilir; istemci halkayı/çubuğu yenilemeden günceller
    const progress = result.totalWagered !== null ? levels.progressOf(result.totalWagered) : null;
    events.emit('balance', { uid, balance: result.balance, delta: result.payout, reason: `${game}_${outcome}`, progress, totalWagered: result.totalWagered });
    if (countWager && outcome !== 'refund') {
      weekly.add(uid, result.amount, result);
      events.emit('settled', { uid, game, outcome, amount: result.amount, payout: result.payout });
    }
    if (result.levelUp) events.emit('levelUp', { uid, level: result.level, previousLevel: result.previousLevel });
  }
  return result;
}

/** Yeniden başlatma sonrası açık kalan emanetleri iade et. */
async function refundOrphanStakes() {
  const s = fb.get();
  if (!s.db) return { refunded: 0 };
  let refunded = 0;
  let total = 0;
  try {
    const snap = await s.db.collection('users').where('hasOpenStakes', '==', true).limit(500).get();
    for (const doc of snap.docs) {
      const stakes = doc.data().openStakes || {};
      for (const [id, stake] of Object.entries(stakes)) {
        if (stake.instance === env.instanceId) continue;
        try {
          const r = await settleStake({ uid: doc.id, stakeId: id, payout: toInt(stake.amount), outcome: 'refund', game: stake.game || 'game', countWager: false, extra: { recordRefund: true, note: 'Sunucu yeniden başlatıldı, bahis iade edildi' } });
          if (r && !r.duplicate) { refunded += 1; total += toInt(stake.amount); events.emit('orphanRefund', { uid: doc.id, amount: toInt(stake.amount), game: stake.game }); }
        } catch (error) { log.error('Emanet iadesi başarısız', { uid: doc.id, id, error }); }
      }
    }
  } catch (error) {
    log.error('Açık emanet taraması başarısız', error);
  }
  if (refunded) log.info('Yarım kalan bahisler iade edildi', { refunded, total });
  return { refunded, total };
}

/* ---------- Haftalık aktiflik birikimi (yazma maliyetini düşürmek için toplu yazılır) ---------- */
const weekly = {
  pending: new Map(),
  add(uid, amount, info = {}) {
    const key = time.weekKey();
    const id = `${key}|${uid}`;
    const row = this.pending.get(id) || { key, uid, wagered: 0, games: 0 };
    row.wagered += toInt(amount);
    row.games += 1;
    row.username = info.username || row.username || '';
    row.avatar = info.avatar || row.avatar || '';
    row.frame = Number(info.frame || row.frame || 0);
    row.level = Number(info.level || row.level || 1);
    this.pending.set(id, row);
  },
  /** Bellekteki henüz yazılmamış değerler (liderlik tablosunu anlık göstermek için). */
  pendingFor(key) { return [...this.pending.values()].filter((r) => r.key === key); },
  async flush() {
    const s = fb.get();
    if (!s.db || !this.pending.size) return 0;
    const rows = [...this.pending.values()];
    this.pending.clear();
    let written = 0;
    for (let i = 0; i < rows.length; i += 400) {
      const batch = s.db.batch();
      for (const r of rows.slice(i, i + 400)) {
        const ref = s.db.collection('weekly').doc(r.key).collection('players').doc(r.uid);
        batch.set(ref, {
          uid: r.uid,
          wagered: s.FieldValue.increment(r.wagered),
          games: s.FieldValue.increment(r.games),
          username: r.username,
          avatar: r.avatar,
          frame: r.frame,
          level: r.level,
          updatedAt: Date.now()
        }, { merge: true });
        written += 1;
      }
      try { await batch.commit(); } catch (error) {
        log.error('Haftalık aktiflik yazılamadı, tekrar denenecek', error);
        for (const r of rows.slice(i, i + 400)) { const id = `${r.key}|${r.uid}`; const cur = this.pending.get(id); if (cur) { cur.wagered += r.wagered; cur.games += r.games; } else this.pending.set(id, r); }
      }
    }
    return written;
  }
};

/**
 * Kullanıcının hesap hareketleri (en yeni önce). (uid, at) bileşik dizini varsa sıralı sorgu kullanılır;
 * dizin henüz kurulmamışsa sırasız sorguya düşülür ve bellekte sıralanır.
 */
let ledgerIndexMissing = false;
async function ledgerFor(uid, limit = 50) {
  const n = Math.min(300, Math.max(1, Math.trunc(limit)));
  const map = (d) => ({ id: d.id, ...d.data(), label: REASON_LABELS[d.data().reason] || d.data().reason });
  if (!ledgerIndexMissing) {
    try {
      const snap = await db().collection('ledger').where('uid', '==', uid).orderBy('at', 'desc').limit(n).get();
      return snap.docs.map(map);
    } catch (error) {
      if (!/index|FAILED_PRECONDITION/i.test(String(error.message || error.code))) throw error;
      ledgerIndexMissing = true;
      log.info('ledger (uid, at) bileşik dizini henüz yok; sırasız sorgu + bellekte sıralama kullanılıyor.');
    }
  }
  const snap = await db().collection('ledger').where('uid', '==', uid).limit(500).get();
  return snap.docs.map(map).sort((a, b) => b.at - a.at).slice(0, n);
}

module.exports = { events, credit, setBalance, placeStake, settleStake, refundOrphanStakes, weekly, ledgerFor, REASON_LABELS, safeKey, stakeKey };
