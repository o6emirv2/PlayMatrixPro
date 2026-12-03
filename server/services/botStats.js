'use strict';
/**
 * Bota karşı oyun istatistikleri (admin panelinde zorluk ayarı için).
 * Her oyun ve kademe için: oyun sayısı, oyuncu galibiyet/mağlubiyet/beraberlik, toplam bahis ve ödeme.
 * Bellekte tutulur, 5 dakikada bir `config/botStats` belgesine yazılır.
 */
const fb = require('../config/firebase');
const log = require('../lib/logger').child('botStats');
const { BOT_LEVELS } = require('./configService');

const GAMES = ['chess', 'pisti'];
const blank = () => ({ games: 0, wins: 0, losses: 0, draws: 0, aborted: 0, wagered: 0, paid: 0, practice: 0 });
const fresh = () => {
  const out = { since: Date.now() };
  for (const g of GAMES) { out[g] = {}; for (const l of BOT_LEVELS) out[g][l] = blank(); }
  return out;
};

let data = fresh();
let dirty = false;
let timer = null;
let loaded = false;

function record(game, tier, { result, bet = 0, payout = 0, practice = false }) {
  const row = data[game]?.[tier];
  if (!row) return;
  if (practice) { row.practice += 1; dirty = true; return; }
  if (result === 'aborted') { row.aborted += 1; dirty = true; return; }
  row.games += 1;
  if (result === 'win') row.wins += 1;
  else if (result === 'loss') row.losses += 1;
  else if (result === 'draw') row.draws += 1;
  row.wagered += Math.max(0, Math.trunc(bet));
  row.paid += Math.max(0, Math.trunc(payout));
  dirty = true;
}

function view() {
  const out = { since: data.since, games: {} };
  for (const g of GAMES) {
    out.games[g] = {};
    for (const l of BOT_LEVELS) {
      const r = data[g][l];
      out.games[g][l] = {
        ...r,
        winRate: r.games ? Math.round((r.wins / r.games) * 1000) / 10 : 0,
        rtp: r.wagered ? Math.round((r.paid / r.wagered) * 1000) / 10 : 0,
        houseNet: r.wagered - r.paid
      };
    }
  }
  return out;
}

async function load() {
  if (loaded || !fb.dbReady()) return;
  try {
    const db = fb.get().db;
    const snap = await db.collection('config').doc('botStats').get();
    loaded = true;
    if (!snap.exists) return;
    const saved = snap.data() || {};
    const next = fresh();
    next.since = Number(saved.since) || next.since;
    for (const g of GAMES) for (const l of BOT_LEVELS) Object.assign(next[g][l], blank(), saved[g]?.[l] || {});
    data = next;
  } catch (error) { log.warn('Bot istatistikleri okunamadı', error); }
}

async function save(force = false) {
  if ((!dirty && !force) || !fb.dbReady()) return;
  try {
    const db = fb.get().db;
    if (!db) return;
    dirty = false;
    await db.collection('config').doc('botStats').set(JSON.parse(JSON.stringify(data)));
  } catch (error) { dirty = true; log.warn('Bot istatistikleri yazılamadı', error); }
}

function reset() { data = fresh(); dirty = true; return save(true).then(view); }

function start() {
  if (timer) return;
  timer = setInterval(() => save(), 5 * 60000);
  timer.unref();
}

module.exports = { record, view, load, save, reset, start };
