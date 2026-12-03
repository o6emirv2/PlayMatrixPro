'use strict';
/**
 * Ödüller:
 *  - Kayıt ödülü: profil oluşturulurken (users.createProfile) tek işlemde verilir.
 *  - E-posta doğrulama ödülü: Firebase Auth'ta e-posta doğrulandığında bir kez verilir.
 *  - Haftalık aktiflik ödülü: her Pazartesi 00:00 (TSİ) bir önceki haftanın en çok MC harcayan ilk 3 oyuncusuna.
 */
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const log = require('../lib/logger').child('rewards');
const time = require('../lib/time');
const users = require('./users');
const economy = require('./economy');
const notifications = require('./notifications');
const { configService } = require('./configService');

function db() { const s = fb.get(); if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE'); return s.db; }

/** Doğrulama Firebase Auth kaydından teyit edilir; ödül tek seferliktir. */
async function claimEmailBonus(uid) {
  const s = fb.get();
  const record = await s.auth.getUser(uid);
  if (!record.emailVerified) throw fail(403, 'EMAIL_NOT_VERIFIED');
  const amount = configService.get().rewards.emailVerify;
  const userRef = db().collection('users').doc(uid);
  const ledgerRef = db().collection('ledger').doc(`email_${uid}`);
  let result = null;
  await db().runTransaction(async (tx) => {
    const [snap, ledgerSnap] = await Promise.all([tx.get(userRef), tx.get(ledgerRef)]);
    if (!snap.exists) throw fail(403, 'PROFILE_REQUIRED');
    const user = snap.data();
    if (user.rewards?.emailVerifyAt || ledgerSnap.exists) {
      if (!user.emailVerified) tx.update(userRef, { emailVerified: true });
      result = { claimed: false, already: true, balance: Math.trunc(user.balance || 0) };
      return;
    }
    const balance = Math.trunc(user.balance || 0) + amount;
    tx.update(userRef, { balance, emailVerified: true, 'rewards.emailVerifyAt': Date.now(), updatedAt: Date.now() });
    if (amount > 0) tx.set(ledgerRef, { uid, delta: amount, balanceAfter: balance, reason: 'email_bonus', at: Date.now() });
    result = { claimed: true, amount, balance };
  });
  users.invalidate(uid);
  if (result.claimed) {
    economy.events.emit('balance', { uid, balance: result.balance, delta: result.amount, reason: 'email_bonus' });
    notifications.push(uid, { type: 'reward', title: 'E-posta doğrulandı', body: `${result.amount.toLocaleString('tr-TR')} MC doğrulama ödülün hesabına eklendi.` }).catch(() => null);
  }
  return result;
}

/** Bir haftanın sıralamasını döndürür (yasaklı hesaplar hariç). */
async function weeklyStandings(weekKey, limit = 10) {
  const snap = await db().collection('weekly').doc(weekKey).collection('players').orderBy('wagered', 'desc').limit(Math.min(50, limit + 10)).get();
  const rows = snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
  // henüz diske yazılmamış birikimleri ekle
  const pending = economy.weekly.pendingFor(weekKey);
  for (const p of pending) {
    const row = rows.find((r) => r.uid === p.uid);
    if (row) { row.wagered = Number(row.wagered || 0) + p.wagered; row.games = Number(row.games || 0) + p.games; }
    else rows.push({ uid: p.uid, wagered: p.wagered, games: p.games, username: p.username, avatar: p.avatar, frame: p.frame, level: p.level });
  }
  rows.sort((a, b) => Number(b.wagered || 0) - Number(a.wagered || 0) || Number(a.updatedAt || 0) - Number(b.updatedAt || 0));
  const profiles = await users.getMany(rows.slice(0, limit + 10).map((r) => r.uid));
  return rows
    .filter((r) => { const u = profiles.get(r.uid); return !u || !users.isBanned(u); })
    .slice(0, limit)
    .map((r, i) => {
      const u = profiles.get(r.uid);
      const pub = u ? users.publicProfile(u) : null;
      return { rank: i + 1, uid: r.uid, username: pub?.username || r.username || 'Oyuncu', avatar: pub?.avatar || r.avatar || 'e01', frame: pub?.frame ?? r.frame ?? 0, level: pub?.level || r.level || 1, wagered: Math.trunc(r.wagered || 0), games: Math.trunc(r.games || 0) };
    });
}

/** Önceki haftanın ödüllerini (bir kez) dağıtır. Admin elle de tetikleyebilir. */
async function distributeWeekly(weekKey = time.previousWeekKey(), { actor = null, force = false } = {}) {
  const cfg = configService.get().rewards.weekly;
  if (!cfg.enabled && !force) return { skipped: true, reason: 'disabled' };
  await economy.weekly.flush();
  const docRef = db().collection('weeklyRewards').doc(weekKey);
  let claimed = false;
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    if (snap.exists && snap.data().status === 'done') return;
    if (snap.exists && snap.data().status === 'running' && Date.now() - Number(snap.data().startedAt || 0) < 10 * 60000) return;
    tx.set(docRef, { weekKey, status: 'running', startedAt: Date.now(), actor: actor ? { uid: actor.uid, email: actor.email } : null });
    claimed = true;
  });
  if (!claimed) return { skipped: true, reason: 'already-distributed' };
  const standings = await weeklyStandings(weekKey, 10);
  const winners = [];
  for (const row of standings) {
    if (winners.length >= 3) break;
    if (row.wagered < cfg.minWager) continue;
    const rank = winners.length + 1;
    const amount = cfg.prizes[rank - 1] || 0;
    if (amount <= 0) { winners.push({ ...row, rank, amount: 0 }); continue; }
    try {
      const r = await economy.credit({ uid: row.uid, amount, reason: 'weekly_reward', key: `weekly_${weekKey}_${rank}`, meta: { weekKey, rank, wagered: row.wagered } });
      winners.push({ ...row, rank, amount, duplicate: r.duplicate });
      if (!r.duplicate) require('./feed').weeklyPrize({ uid: row.uid, rank, amount });
      if (!r.duplicate) notifications.push(row.uid, { type: 'reward', title: `Haftanın ${rank}. oyuncusu sensin`, body: `${weekKey} haftası aktiflik ödülü olarak ${amount.toLocaleString('tr-TR')} MC hesabına eklendi.` }).catch(() => null);
    } catch (error) { log.error('Haftalık ödül verilemedi', { weekKey, uid: row.uid, error }); }
  }
  await docRef.set({ weekKey, status: 'done', finishedAt: Date.now(), winners, actor: actor ? { uid: actor.uid, email: actor.email } : null }, { merge: true });
  log.info('Haftalık ödüller dağıtıldı', { weekKey, winners: winners.map((w) => ({ uid: w.uid, rank: w.rank, amount: w.amount })) });
  return { weekKey, winners };
}

async function weeklyHistory(limit = 8) {
  const snap = await db().collection('weeklyRewards').orderBy('weekKey', 'desc').limit(limit).get();
  return snap.docs.map((d) => d.data());
}

let timer = null;
function startScheduler() {
  if (timer) return;
  const tick = async () => {
    try {
      const prev = time.previousWeekKey();
      const snap = await db().collection('weeklyRewards').doc(prev).get();
      if (!snap.exists || snap.data().status !== 'done') await distributeWeekly(prev);
    } catch (error) { if (error.status !== 503) log.error('Haftalık ödül zamanlayıcısı hatası', error); }
  };
  setTimeout(tick, 20000).unref();
  timer = setInterval(tick, 5 * 60000);
  timer.unref();
}

module.exports = { claimEmailBonus, weeklyStandings, distributeWeekly, weeklyHistory, startScheduler };
