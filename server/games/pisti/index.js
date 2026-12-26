'use strict';
/**
 * PİŞTİ — sunucu otoriteli masa motoru: 2 ya da 4 oyuncu (karşılıklı oturanlar eş), 52 ya da 104 kart.
 *
 * Gizlilik: her oyuncu yalnızca kendi elini görür; diğer eller (eşininki de) ve destenin sırası asla istemciye gitmez.
 * Hamle süresi: admin panelindeki "hamle süresi" (varsayılan 20 sn). Süre dolarsa sistem oyuncu adına güvenli
 * bir kart atar; üst üste 3 kez süre dolarsa oyuncu oyundan düşer.
 * Ödeme: oyuncular arası kazanan → 2 × bahis × (1 − kesinti); evin botlarına karşı → bahis × kademe çarpanı; eşitlik → iade.
 */
const crypto = require('crypto');
const Engine = require('./engine');
const Bot = require('./bot');
const { fail } = require('../../lib/errors');
const log = require('../../lib/logger').child('pisti');
const { TableManager } = require('../common/tables');

const MAX_TIMEOUTS = 3;
/** İstemci animasyonlarının süresi (ms): yeni oyuncunun süresi ve botun hamlesi bunların bitmesini bekler. */
const ANIM = { splash: 1500, deal: (players) => 600 + 280 * players, capture: 500, pisti: 1100 };
const REASONS = { score: 'Puan üstünlüğü', tie: 'Puanlar eşit', timeout: 'Üst üste 3 kez süre doldu' };

class PistiTables extends TableManager {
  constructor() {
    super({ game: 'pisti', title: 'Pişti', log, botAvatar: 'e19' });
  }

  reasonLabel(reason) { return REASONS[reason] || super.reasonLabel(reason); }

  shape({ size, decks }) {
    const c = this.cfg();
    const four = Number(size) === 4;
    const double = Number(decks) === 2;
    if (four && !c.fourPlayerEnabled) throw fail(403, 'FORBIDDEN', '4 kişilik masa şu an kapalı.');
    if (double && !c.doubleDeckEnabled) throw fail(403, 'FORBIDDEN', '104 kartlık oyun şu an kapalı.');
    return { size: four ? 4 : 2, decks: double ? 2 : 1 };
  }

  setup(table, order) {
    table.state = {
      g: Engine.create(order.map((p) => p.uid), table.decks),
      seed: crypto.randomBytes(8).toString('hex'),
      turnMs: this.cfg().turnSec * 1000,
      turnDeadline: 0,
      timeouts: {},
      lastPlay: null,
      playSeq: 0,
      final: null,
      timers: {}
    };
  }

  clearGameTimers(table) {
    const s = table.state;
    if (!s) return;
    for (const k of Object.keys(s.timers)) clearTimeout(s.timers[k]);
    s.timers = {};
  }

  onStart(table) { this.beginTurn(table, ANIM.splash + ANIM.deal(table.size)); }

  onTakeover(table, player) { if (table.state.g.turn === player.uid) this.beginTurn(table); }

  /** extraDelay: hamle süresi başlamadan önce ekrandaki animasyona ayrılan süre. */
  beginTurn(table, extraDelay = 0) {
    const s = table.state;
    clearTimeout(s.timers.turn);
    clearTimeout(s.timers.bot);
    if (table.status !== 'playing') return;
    const uid = s.g.turn;
    const player = this.playerOf(table, uid);
    s.turnDeadline = Date.now() + s.turnMs + extraDelay;
    if (player.bot) { this.scheduleBot(table, player, extraDelay); return; }
    s.timers.turn = setTimeout(() => this.onTimeout(table, uid), s.turnMs + extraDelay + 250);
    s.timers.turn.unref?.();
  }

  onTimeout(table, uid) {
    const s = table.state;
    if (table.status !== 'playing' || s.g.turn !== uid) return;
    s.timeouts[uid] = (s.timeouts[uid] || 0) + 1;
    if (s.timeouts[uid] >= MAX_TIMEOUTS) {
      this.withdraw(table, uid, 'timeout').catch((e) => log.error('Süre sonucu hatası', e));
      return;
    }
    const card = Bot.chooseCard(s.g, uid, { mistakePct: 0, memoryPct: 0 }, s.seed);
    const left = MAX_TIMEOUTS - s.timeouts[uid];
    this.emitTo(uid, 'notice', { tone: 'warn', text: left <= 1 ? 'Süren doldu, senin yerine kart atıldı. Bir kez daha olursa oyundan düşersin.' : `Süren doldu, senin yerine kart atıldı. Üst üste ${MAX_TIMEOUTS} kez olursa oyundan düşersin (${s.timeouts[uid]}/${MAX_TIMEOUTS}).` });
    this.applyPlay(table, uid, card);
  }

  scheduleBot(table, { uid, bot: { params } }, extraDelay) {
    const s = table.state;
    const think = Number(params.thinkMs) * (0.65 + Math.random() * 0.7);
    const plays = s.g.plays;
    s.timers.bot = setTimeout(() => {
      if (table.status !== 'playing' || s.g.plays !== plays) return;
      try { this.applyPlay(table, uid, Bot.chooseCard(s.g, uid, params, s.seed)); }
      catch (error) {
        // Bot kart atamazsa masa kilitlenmesin: elindeki ilk kartla devam et
        log.error('Bot kartı oynanamadı', { table: table.id, error });
        if (table.status === 'playing' && s.g.plays === plays) this.applyPlay(table, uid, s.g.hands[uid][0]);
      }
    }, think + extraDelay);
    s.timers.bot.unref?.();
  }

  applyPlay(table, uid, card) {
    const s = table.state;
    const res = Engine.play(s.g, uid, card);
    s.playSeq += 1;
    s.lastPlay = {
      seq: s.playSeq, uid, card, capture: res.capture, pisti: res.pisti,
      takenCount: res.taken.length, revealed: res.revealed, dealt: res.dealt,
      leftover: res.leftover ? { uid: res.leftover.uid, count: res.leftover.cards.length } : null
    };
    if (res.over) {
      const r = Engine.result(s.g);
      s.final = this.byPlayer(s.g, r.scores);
      this.finish(table, { winner: r.winner, draw: r.draw, reason: r.draw ? 'tie' : 'score' })
        .catch((e) => log.error('Oyun sonu hatası', e));
      return;
    }
    this.beginTurn(table, (res.pisti ? ANIM.pisti : res.capture ? ANIM.capture : 0) + (res.dealt ? ANIM.deal(table.size) : 0));
    this.push(table);
  }

  /** Takım değerlerini oyunculara dağıtır; eşler aynı değeri görür. */
  byPlayer(g, teams) { return Object.fromEntries(g.players.map((uid) => [uid, teams[Engine.teamOf(g, uid)]])); }

  async play(uid, input = {}) {
    const t = this.activeTableOf(uid);
    if (!t || t.status !== 'playing') throw fail(409, 'CONFLICT', 'Devam eden bir oyunun yok.');
    const s = t.state;
    const card = String(input.card || '').toUpperCase();
    if (!Engine.isCard(card)) throw fail(400, 'VALIDATION', 'Geçersiz kart.');
    if (s.g.turn !== uid) throw fail(409, 'CONFLICT', 'Sıra sende değil.');
    if (!s.g.hands[uid].includes(card)) throw fail(400, 'VALIDATION', 'Bu kart elinde değil.');
    s.timeouts[uid] = 0;
    this.applyPlay(t, uid, card);
  }

  view(table, uid) {
    const s = table.state;
    const g = s.g;
    const mine = g.players.includes(uid) ? uid : null;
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
      scores: this.byPlayer(g, Engine.score(g, false).map((t) => ({ cards: t.cards, points: t.total, pisti: t.pistiCount }))),
      lastPlay: s.lastPlay,
      log: g.log.slice(-8),
      final: s.final,
      timeouts: mine ? (s.timeouts[mine] || 0) : 0,
      maxTimeouts: MAX_TIMEOUTS
    };
  }

  progress(table) { const { g } = table.state; return `${g.round}/${g.rounds}. el`; }

  registerSocket(socket, handler, uid) {
    socket.on('pisti:play', handler(async (d) => this.play(uid, d)));
    socket.on('pisti:seat', handler(async (d) => this.changeSeat(uid, d)));
    socket.on('pisti:fill', handler(async () => this.fill(uid)));
  }
}

const tables = new PistiTables();

module.exports = {
  name: 'pisti',
  init: (io) => tables.init(io),
  shutdown: () => tables.shutdown(),
  admin: {
    list: () => tables.adminList(),
    stats: () => tables.adminStats(),
    close: (id) => tables.adminClose(id)
  },
  _internals: { tables }
};
