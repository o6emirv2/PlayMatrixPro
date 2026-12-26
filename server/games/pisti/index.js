'use strict';
/**
 * PİŞTİ — sunucu otoriteli masa motoru (2 oyuncu, tek deste, 6 el).
 *
 * Gizlilik: her oyuncu yalnızca kendi elini görür; rakibin eli ve destenin sırası asla istemciye gitmez.
 * Hamle süresi: admin panelindeki "hamle süresi" (varsayılan 20 sn). Süre dolarsa sistem oyuncu adına güvenli
 * bir kart atar; üst üste 3 kez süre dolarsa oyuncu hükmen kaybeder.
 * Ödeme: PvP kazanan → 2 × bahis × (1 − kesinti); bota karşı kazanma → bahis × kademe çarpanı; eşitlik → iade.
 */
const crypto = require('crypto');
const express = require('express');
const Engine = require('./engine');
const Bot = require('./bot');
const { fail } = require('../../lib/errors');
const log = require('../../lib/logger').child('pisti');
const { TableManager } = require('../common/tables');
const botStats = require('../../services/botStats');

const MAX_TIMEOUTS = 3;
const REASONS = { score: 'Puan üstünlüğü', tie: 'Puanlar eşit', timeout: 'Üst üste 3 kez süre doldu' };

class PistiTables extends TableManager {
  constructor() {
    super({ game: 'pisti', title: 'Pişti', log, botAvatar: 'e19' });
  }

  reasonLabel(reason) { return REASONS[reason] || super.reasonLabel(reason); }

  setup(table) {
    const [a, b] = table.players;
    let first;
    if (table.swapFrom && table.swapFrom.first) first = table.players.find((p) => p.uid !== table.swapFrom.first) || a;
    else first = Math.random() < 0.5 ? a : b;
    const second = first === a ? b : a;
    first.seat = 'first';
    second.seat = 'second';
    table.state = {
      g: Engine.create([first.uid, second.uid]),
      seed: crypto.randomBytes(8).toString('hex'),
      turnMs: this.cfg().turnSec * 1000,
      turnDeadline: 0,
      timeouts: {},
      lastPlay: null,
      playSeq: 0,
      final: null,
      botThinking: false,
      timers: {}
    };
  }

  swapInfo(table) { return { first: table.state.g.players[0] }; }

  clearGameTimers(table) {
    const s = table.state;
    if (!s) return;
    for (const k of Object.keys(s.timers)) clearTimeout(s.timers[k]);
    s.timers = {};
    s.botThinking = false;
  }

  onStart(table) { this.beginTurn(table, 900); }

  beginTurn(table, extraDelay = 0) {
    const s = table.state;
    clearTimeout(s.timers.turn);
    clearTimeout(s.timers.bot);
    if (table.status !== 'playing') return;
    const uid = s.g.turn;
    const player = this.playerOf(table, uid);
    s.turnDeadline = Date.now() + s.turnMs + extraDelay;
    if (player && player.isBot) { this.scheduleBot(table, extraDelay); return; }
    s.timers.turn = setTimeout(() => this.onTimeout(table, uid), s.turnMs + extraDelay + 250);
    s.timers.turn.unref?.();
  }

  onTimeout(table, uid) {
    const s = table.state;
    if (table.status !== 'playing' || s.g.turn !== uid) return;
    s.timeouts[uid] = (s.timeouts[uid] || 0) + 1;
    if (s.timeouts[uid] >= MAX_TIMEOUTS) {
      this.finish(table, { winner: this.opponentOf(table, uid).uid, reason: 'timeout' }).catch((e) => log.error('Süre sonucu hatası', e));
      return;
    }
    const card = Bot.chooseCard(s.g, uid, { mistakePct: 0, memoryPct: 0 }, s.seed);
    const left = MAX_TIMEOUTS - s.timeouts[uid];
    this.emitTo(uid, 'notice', { tone: 'warn', text: left <= 1 ? 'Süren doldu, senin yerine kart atıldı. Bir kez daha olursa oyunu kaybedersin.' : `Süren doldu, senin yerine kart atıldı. Üst üste ${MAX_TIMEOUTS} kez olursa oyunu kaybedersin (${s.timeouts[uid]}/${MAX_TIMEOUTS}).` });
    this.applyPlay(table, uid, card, { auto: true });
  }

  scheduleBot(table, extraDelay = 0) {
    const s = table.state;
    const bot = table.players.find((p) => p.isBot);
    if (!bot || s.g.turn !== bot.uid) return;
    s.botThinking = true;
    const params = table.bot.params;
    let think = Number(params.thinkMs || 1000) * (0.65 + Math.random() * 0.7);
    if (s.lastPlay && s.lastPlay.capture) think += 450;
    const plays = s.g.plays;
    s.timers.bot = setTimeout(() => {
      s.botThinking = false;
      if (table.status !== 'playing' || s.g.turn !== bot.uid || s.g.plays !== plays) return;
      try {
        const card = Bot.chooseCard(s.g, bot.uid, params, s.seed);
        this.applyPlay(table, bot.uid, card);
      } catch (error) { log.error('Bot kartı oynanamadı', { table: table.id, error }); }
    }, think + extraDelay);
    s.timers.bot.unref?.();
  }

  applyPlay(table, uid, card, { auto = false } = {}) {
    const s = table.state;
    const res = Engine.play(s.g, uid, card);
    s.playSeq += 1;
    s.lastPlay = {
      seq: s.playSeq, uid, card, auto, capture: res.capture, pisti: res.pisti, top: res.top,
      takenCount: res.taken.length, revealed: res.revealed, dealt: res.dealt,
      leftover: res.leftover ? { uid: res.leftover.uid, count: res.leftover.cards.length } : null
    };
    if (res.over) {
      const r = Engine.result(s.g);
      s.final = r.scores;
      this.finish(table, { winner: r.winner, draw: r.draw, reason: r.draw ? 'tie' : 'score', extra: { scores: r.scores } })
        .catch((e) => log.error('Oyun sonu hatası', e));
      return res;
    }
    this.beginTurn(table, res.dealt ? 1200 : res.capture ? 500 : 0);
    this.push(table);
    return res;
  }

  async play(uid, input = {}) {
    const t = this.activeTableOf(uid);
    if (!t || t.status !== 'playing') throw fail(409, 'CONFLICT', 'Devam eden bir oyunun yok.');
    const s = t.state;
    const card = String(input.card || '').toUpperCase();
    if (!Engine.isCard(card)) throw fail(400, 'BAD_REQUEST', 'Geçersiz kart.');
    if (s.g.turn !== uid) throw fail(409, 'CONFLICT', 'Sıra sende değil.');
    if (!s.g.hands[uid].includes(card)) throw fail(400, 'BAD_REQUEST', 'Bu kart elinde değil.');
    s.timeouts[uid] = 0;
    const res = this.applyPlay(t, uid, card);
    return { capture: res.capture, pisti: res.pisti, seq: t.seq };
  }

  view(table, uid) {
    const s = table.state;
    const g = s.g;
    const mine = g.players.includes(uid) ? uid : null;
    const live = Engine.score(g, false);
    const scores = {};
    for (const p of g.players) scores[p] = { cards: live[p].cards, points: live[p].total, pisti: live[p].pistiCount };
    const lp = s.lastPlay;
    return {
      hand: mine ? g.hands[mine].slice() : [],
      handCounts: Object.fromEntries(g.players.map((p) => [p, g.hands[p].length])),
      pile: { count: g.pile.length, hidden: g.hidden, top: g.pile.slice(Math.max(g.hidden, g.pile.length - 3)) },
      deckCount: g.deck.length,
      turn: table.status === 'playing' ? g.turn : null,
      turnDeadline: table.status === 'playing' ? s.turnDeadline : 0,
      turnMs: s.turnMs,
      round: g.round,
      rounds: g.rounds,
      first: g.players[0],
      scores,
      lastPlay: lp ? { seq: lp.seq, uid: lp.uid, card: lp.card, auto: lp.auto, capture: lp.capture, pisti: lp.pisti, takenCount: lp.takenCount, revealed: lp.revealed, dealt: lp.dealt, leftover: lp.leftover } : null,
      log: g.log.slice(-8),
      final: s.final,
      timeouts: mine ? (s.timeouts[mine] || 0) : 0,
      maxTimeouts: MAX_TIMEOUTS,
      botThinking: s.botThinking
    };
  }

  summary(table) {
    if (!table.state) return {};
    const g = table.state.g;
    const live = Engine.score(g, false);
    return { round: g.round, deckCount: g.deck.length, turn: g.turn, scores: Object.fromEntries(g.players.map((p) => [p, live[p].total])) };
  }

  registerSocket(socket, handler, uid) {
    socket.on('pisti:play', handler(async (d) => this.play(uid, d)));
  }
}

const tables = new PistiTables();

const router = express.Router();
router.get('/live', (_req, res) => res.json({ ok: true, live: tables.live(), lobby: tables.lobby() }));

async function init(io) {
  await botStats.load();
  botStats.start();
  tables.init(io);
}

async function shutdown() {
  await tables.shutdown();
  await botStats.save(true);
}

module.exports = {
  name: 'pisti',
  router,
  init,
  shutdown,
  onDatabaseReady: () => botStats.load(),
  admin: {
    list: () => tables.adminList(),
    stats: () => tables.adminStats(),
    close: (id) => tables.adminClose(id),
    botStats: () => botStats.view(),
    resetBotStats: () => botStats.reset()
  },
  _internals: { tables }
};
