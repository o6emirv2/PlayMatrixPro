'use strict';
/**
 * Ödüller: kayıt (profil oluşturulurken), e-posta doğrulama (kullanıcı başına bir kez),
 * haftalık aktiflik (Pazartesi 00:00 TSİ sıfırlanır, önceki haftanın ilk 3'üne ödül).
 */
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const log = require('../lib/logger').child('rewards');
const time = require('../lib/time');
const users = require('./users');
const economy = require('./economy');
const feed = require('./feed');
const notifications = require('./notifications');
const { configService } = require('./configService');

function db() { const s = fb.get(); if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE'); return s.db; }

/** Doğrulama Firebase Auth kaydından teyit edilir; ödül tek seferliktir. */
async function claimEmailBonus(uid) {
  const record = await fb.get().auth.getUser(uid);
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

/** Bir haftanın sıralaması; silinmiş ve yasaklı hesaplar yer almaz. */
async function weeklyStandings(weekKey, limit) {
  const snap = await db().collection('weekly').doc(weekKey).collection('players').orderBy('wagered', 'desc').limit(limit + 10).get();
  const totals = new Map(snap.docs.map((d) => { const { wagered = 0, games = 0, updatedAt = 0 } = d.data(); return [d.id, { uid: d.id, wagered, games, updatedAt }]; }));
  // Henüz veritabanına yazılmamış birikimler
  for (const p of economy.weekly.pendingFor(weekKey)) {
    const row = totals.get(p.uid) || { uid: p.uid, wagered: 0, games: 0, updatedAt: Date.now() };
    totals.set(p.uid, { ...row, wagered: row.wagered + p.wagered, games: row.games + p.games });
  }
  const rows = [...totals.values()].sort((a, b) => b.wagered - a.wagered || a.updatedAt - b.updatedAt).slice(0, limit + 10);
  const profiles = await users.getMany(rows.map((r) => r.uid));
  return rows
    .filter(({ uid }) => profiles.has(uid) && !users.isBanned(profiles.get(uid)))
    .slice(0, limit)
    .map(({ uid, wagered, games }, i) => {
      const { username, avatar, frame, level } = users.publicProfile(profiles.get(uid));
      return { rank: i + 1, uid, username, avatar, frame, level, wagered, games };
    });
}

/**
 * Bir haftanın ödüllerini dağıtır. Kazananlar ilk denemede kesinleşip kaydedilir: dağıtım yarıda kalırsa
 * sonraki deneme aynı listeyle sürer ve daha önce ödenen oyuncuya ikinci kez ödeme yapılmaz.
 */
async function distributeWeekly(weekKey, { actor = null } = {}) {
  const cfg = configService.get().rewards.weekly;
  if (!cfg.enabled) return { skipped: true, reason: 'disabled' };
  await economy.weekly.flush();
  const ref = db().collection('weeklyRewards').doc(weekKey);
  let skipped = '';
  let winners = null;
  await db().runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    skipped = '';
    winners = current?.winners || null;
    if (current?.status === 'done') { skipped = 'done'; return; }
    if (current?.status === 'running' && Date.now() - current.startedAt < 10 * 60000) { skipped = 'running'; return; }
    tx.set(ref, { weekKey, status: 'running', startedAt: Date.now(), actor: actor && { uid: actor.uid, email: actor.email } }, { merge: true });
  });
  if (skipped) return { skipped: true, reason: skipped };
  if (!winners) {
    const eligible = (await weeklyStandings(weekKey, 10)).filter((row) => row.wagered >= cfg.minWager).slice(0, 3);
    winners = eligible.map((row) => ({ ...row, amount: cfg.prizes[row.rank - 1] || 0 }));
    await ref.update({ winners });
  }
  for (const { uid, rank, amount, wagered } of winners) {
    if (amount > 0) await payWeekly(weekKey, { uid, rank, amount, wagered });
  }
  await ref.update({ status: 'done', finishedAt: Date.now() });
  log.info('Haftalık ödüller dağıtıldı', { weekKey, winners: winners.map((w) => ({ uid: w.uid, rank: w.rank, amount: w.amount })) });
  return { weekKey, winners };
}

async function payWeekly(weekKey, { uid, rank, amount, wagered }) {
  try {
    const paid = await economy.credit({ uid, amount, reason: 'weekly_reward', key: `weekly_${weekKey}_${rank}`, meta: { weekKey, rank, wagered } });
    if (paid.duplicate) return;
  } catch (error) {
    if (error.status !== 404) throw error; // zamanlayıcı yeniden dener
    log.warn('Haftalık ödülün sahibi hesabını silmiş', { weekKey, uid });
    return;
  }
  feed.weeklyPrize({ uid, rank, amount });
  notifications.push(uid, { type: 'reward', title: `Haftanın ${rank}. oyuncusu sensin`, body: `${weekKey} haftası aktiflik ödülü olarak ${amount.toLocaleString('tr-TR')} MC hesabına eklendi.` }).catch(() => null);
}

async function weeklyHistory(limit) {
  const snap = await db().collection('weeklyRewards').orderBy('weekKey', 'desc').limit(limit).get();
  return snap.docs.map((d) => ({ winners: [], ...d.data() }));
}

/** Biten haftanın ödüllerini kendiliğinden dağıtır; dağıtılmış hafta için veritabanına yeniden sorulmaz. */
function startScheduler() {
  let settled = '';
  const tick = async () => {
    const week = time.previousWeekKey();
    if (week === settled) return;
    const snap = await db().collection('weeklyRewards').doc(week).get();
    if (snap.data()?.status === 'done') settled = week;
    else await distributeWeekly(week);
  };
  const run = () => tick().catch((error) => log.error('Haftalık ödüller dağıtılamadı, yeniden denenecek', error));
  setTimeout(run, 20000).unref();
  setInterval(run, 5 * 60000).unref();
}

module.exports = { claimEmailBonus, weeklyStandings, distributeWeekly, weeklyHistory, startScheduler };
