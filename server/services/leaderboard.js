'use strict';
/** Liderlik tabloları: seviye (toplam harcanan MC), haftalık aktiflik, bakiye. Okuma maliyeti için önbellekli. */
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const time = require('../lib/time');
const users = require('./users');
const rewards = require('./rewards');

const cache = new Map();
const TTL = { level: 60000, balance: 60000, weekly: 20000 };

function db() { const s = fb.get(); if (!s.db) throw fail(503, 'SERVICE_UNAVAILABLE'); return s.db; }

async function topUsers(field, limit) {
  const snap = await db().collection('users').orderBy(field, 'desc').limit(limit + 15).get();
  return snap.docs.map((d) => ({ ...d.data(), uid: d.id })).filter((u) => !users.isBanned(u) && u.username).slice(0, limit);
}

async function get(tab = 'level', limit = 20) {
  const key = tab === 'weekly' ? `weekly:${time.weekKey()}` : tab;
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  let value;
  if (tab === 'weekly') {
    const week = time.weekKey();
    const rows = await rewards.weeklyStandings(week, limit);
    value = { tab, weekKey: week, resetsAt: time.nextWeekReset(), items: rows.map((r) => ({ ...r, value: r.wagered })) };
  } else {
    const field = tab === 'balance' ? 'balance' : 'totalWagered';
    const rows = await topUsers(field, limit);
    value = {
      tab,
      items: rows.map((u, i) => {
        const p = users.publicProfile(u);
        return { rank: i + 1, uid: u.uid, username: p.username, avatar: p.avatar, frame: p.frame, level: p.level, tier: p.tier, value: tab === 'balance' ? Math.trunc(u.balance || 0) : p.level };
      })
    };
  }
  value.generatedAt = Date.now();
  cache.set(key, { value, exp: Date.now() + (TTL[tab] || 30000) });
  return value;
}

function invalidate() { cache.clear(); }

module.exports = { get, invalidate };
