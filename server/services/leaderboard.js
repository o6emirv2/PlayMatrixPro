'use strict';
/** Liderlik tabloları: seviye (toplam harcanan MC), haftalık aktiflik, bakiye. Okuma maliyeti için önbellekli. */
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const time = require('../lib/time');
const users = require('./users');
const rewards = require('./rewards');

const SIZE = 20;
const cache = new Map();

/** Sonucu kısa süre bellekte tutar; aynı anda gelen istekler tek sorguyu paylaşır. */
function cached(key, ttlMs, load) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.job;
  const job = load();
  cache.set(key, { job, exp: Date.now() + ttlMs });
  job.catch(() => cache.delete(key));
  return job;
}

/** Bu haftanın ilk 50'si: liderlik tablosu, ödül merkezi ve yönetim paneli aynı sonucu kullanır. */
function weekly() {
  const week = time.weekKey();
  return cached('weekly', 20000, async () => ({ week, rows: await rewards.weeklyStandings(week, 50) }))
    .then((r) => (r.week === week ? r.rows : [])); // hafta yeni döndüyse eski sıralama gösterilmez
}

async function topUsers(field, valueOf) {
  const s = fb.get();
  if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE');
  const snap = await s.db.collection('users').orderBy(field, 'desc').limit(SIZE + 15).get();
  return snap.docs.map((d) => ({ ...d.data(), uid: d.id })).filter((u) => u.username && !users.isBanned(u)).slice(0, SIZE).map((u, i) => {
    const { uid, username, avatar, frame, level, tier } = users.publicProfile(u);
    return { rank: i + 1, uid, username, avatar, frame, level, tier, value: valueOf(u, level) };
  });
}

/** tab: level | balance | weekly */
async function get(tab) {
  if (tab === 'weekly') return { resetsAt: time.nextWeekReset(), items: (await weekly()).slice(0, SIZE).map((r) => ({ ...r, value: r.wagered })) };
  if (tab === 'balance') return { items: await cached(tab, 60000, () => topUsers('balance', (u) => Math.trunc(u.balance || 0))) };
  return { items: await cached(tab, 60000, () => topUsers('totalWagered', (_u, level) => level)) };
}

module.exports = { get, weekly };
