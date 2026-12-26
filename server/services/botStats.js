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
let loaded = false;

function record(game, tier, { result, bet, payout, practice }) {
  const row = data[game][tier];
  if (practice) { row.practice += 1; dirty = true; return; }
  if (result === 'aborted') { row.aborted += 1; dirty = true; return; }
  row.games += 1;
  if (result === 'win') row.wins += 1;
  else if (result === 'loss') row.losses += 1;
  else if (result === 'draw') row.draws += 1;
  row.wagered += bet;
  row.paid += payout;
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

const statsDoc = () => fb.get().db.collection('config').doc('botStats');

/** Kayıtlı toplamları, açılıştan beri oynanan oyunların üzerine ekler. */
async function load() {
  if (loaded) return;
  const saved = (await statsDoc().get()).data();
  if (loaded) return; // okuma sürerken sıfırlandı ya da başka bir çağrı yükledi
  if (saved) {
    data.since = Number(saved.since) || data.since;
    for (const g of GAMES) for (const l of BOT_LEVELS) for (const k of Object.keys(data[g][l])) data[g][l][k] += Number(saved[g]?.[l]?.[k]) || 0;
  }
  loaded = true;
}

async function save() {
  if (!dirty || !fb.dbReady()) return;
  dirty = false;
  try {
    await load(); // açılışta okunamadıysa kayıtlı toplamların üzerine yazılmasın
    await statsDoc().set(structuredClone(data));
  } catch (error) { dirty = true; log.warn('Bot istatistikleri yazılamadı', error); }
}

async function reset() {
  data = fresh();
  loaded = true;
  dirty = true;
  await save();
  return view();
}

function start() { setInterval(save, 5 * 60000).unref(); }

module.exports = { record, view, load, save, reset, start };
