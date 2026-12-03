'use strict';
/**
 * Canlı akış: platformdaki dikkat çekici anlar (büyük Crash çıkışları, masa galibiyetleri, kademe atlamaları,
 * haftalık ödüller). Bellekte son 60 olay tutulur; ana sayfaya soketle anında gönderilir.
 * Gizlilik: profil ayarında "Canlı akışta görün" kapalı olan oyuncular akışa hiç yazılmaz.
 */
const { EventEmitter } = require('events');
const users = require('./users');
const log = require('../lib/logger').child('feed');

const MAX = 60;
const items = [];
const events = new EventEmitter();
let seq = 0;

const THRESHOLDS = { crashMult: 5, crashPayout: 2500, tablePayout: 1000 };

async function push(entry) {
  try {
    const user = await users.getUser(entry.uid);
    if (!user || users.isBanned(user) || user.settings?.showInFeed === false) return null;
    const p = users.publicProfile(user);
    const item = {
      id: `${Date.now().toString(36)}${(++seq).toString(36)}`,
      at: Date.now(),
      type: entry.type,
      game: entry.game || '',
      uid: p.uid,
      username: p.username,
      avatar: p.avatar,
      frame: p.frame,
      level: p.level,
      amount: Math.max(0, Math.trunc(entry.amount || 0)),
      mult: entry.mult || 0,
      detail: entry.detail || ''
    };
    items.unshift(item);
    if (items.length > MAX) items.length = MAX;
    events.emit('item', item);
    return item;
  } catch (error) {
    log.warn('Akış olayı eklenemedi', error);
    return null;
  }
}

function list(limit = 20) { return items.slice(0, Math.min(MAX, Math.max(1, limit))); }

/* Kaynak kancaları */
function crashCashout({ uid, multiplier, payout }) {
  if (multiplier >= THRESHOLDS.crashMult || payout >= THRESHOLDS.crashPayout) push({ type: 'crash', game: 'crash', uid, amount: payout, mult: multiplier });
}
function tableWin({ game, uid, payout, bot, reason }) {
  if (payout >= THRESHOLDS.tablePayout) push({ type: 'table', game, uid, amount: payout, detail: bot ? `${bot} Bot` : reason === 'pisti' ? 'pişti' : 'oyuncu' });
}
function levelUp({ uid, level }) {
  if ([10, 25, 45, 65, 85, 100].includes(level)) push({ type: 'level', uid, amount: 0, detail: String(level) });
}
function weeklyPrize({ uid, rank, amount }) { push({ type: 'weekly', uid, amount, detail: String(rank) }); }

module.exports = { push, list, events, crashCashout, tableWin, levelUp, weeklyPrize, THRESHOLDS };
