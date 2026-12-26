'use strict';
/**
 * SATRANÇ — sunucu otoriteli masa motoru.
 *
 * Modlar: bota karşı (bahisli / antrenman), açık masa (lobi + hızlı eşleşme), özel masa (kod / arkadaş daveti).
 * Kurallar: tüm FIDE hamle kuralları (rok, geçerken alma, terfi), mat, pat, yetersiz materyal, üçlü tekrar, 50 hamle.
 * Saat: admin panelinden ayarlanan süre + artış (Fischer). Saatler iki taraf da ilk hamlesini yaptıktan sonra işler;
 * ilk hamle için 30 sn verilir, yapılmazsa oyun iptal edilir ve bahisler iade edilir.
 * Süre biten oyuncu kaybeder; rakibinin mat edecek materyali yoksa oyun berabere biter.
 * Ödeme: PvP kazanan → 2 × bahis × (1 − kesinti); bota karşı kazanma → bahis × kademe çarpanı; beraberlik → iade.
 */
const Engine = require('../../../shared/chess-engine');
const { fail } = require('../../lib/errors');
const log = require('../../lib/logger').child('chess');
const { TableManager } = require('../common/tables');
const aiPool = require('./aiPool');
const { evaluate } = require('./ai');

const FIRST_MOVE_MS = 30000;
const MAX_DRAW_OFFERS = 3;
const SQUARE = /^[a-h][1-8]$/;
const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const REASONS = {
  checkmate: 'Şah mat', stalemate: 'Pat', insufficient: 'Yetersiz materyal', threefold: 'Üçlü tekrar', fifty: '50 hamle kuralı',
  agreement: 'Anlaşmalı beraberlik', timeout: 'Süre bitti', timeout_draw: 'Süre bitti, rakipte mat materyali yok'
};

class ChessTables extends TableManager {
  constructor() {
    super({ game: 'chess', title: 'Satranç', log, botAvatar: 'e24' });
  }

  reasonLabel(reason) { return REASONS[reason] || super.reasonLabel(reason); }

  colorOf(table, uid) {
    const s = table.state;
    if (!s) return null;
    if (s.colors.w === uid) return 'w';
    if (s.colors.b === uid) return 'b';
    return null;
  }

  setup(table) {
    const c = this.cfg();
    const [a, b] = table.players;
    const white = table.lastStarter ? table.players.find((p) => p.uid !== table.lastStarter) : Math.random() < 0.5 ? a : b;
    const black = white === a ? b : a;
    white.seat = 'w';
    black.seat = 'b';
    const clock = c.clockMin * 60000;
    table.state = {
      engine: Engine.create(),
      colors: { w: white.uid, b: black.uid },
      clocks: { w: clock, b: clock },
      incrementMs: c.incrementSec * 1000,
      turnStartedAt: Date.now(),
      firstMoveDeadline: Date.now() + FIRST_MOVE_MS,
      plies: 0,
      history: [],
      lastMove: null,
      captured: { w: [], b: [] },
      drawOffer: null,
      offers: {},
      botThinking: false,
      timers: {}
    };
  }

  starterOf(table) { return table.state.colors.w; }

  canAbort(table) { return table.state.plies < 2; }

  clearGameTimers(table) {
    const s = table.state;
    if (!s) return;
    for (const k of Object.keys(s.timers)) clearTimeout(s.timers[k]);
    s.timers = {};
    s.botThinking = false;
  }

  freeze(table) {
    const s = table.state;
    if (!s || s.plies < 2) return;
    const color = s.engine.turn();
    s.clocks[color] = this.remaining(table, color);
  }

  remaining(table, color, now = Date.now()) {
    const s = table.state;
    const running = table.status === 'playing' && s.plies >= 2 && s.engine.turn() === color;
    return Math.max(0, s.clocks[color] - (running ? now - s.turnStartedAt : 0));
  }

  view(table, uid) {
    const s = table.state;
    const now = Date.now();
    const turn = s.engine.turn();
    return {
      fen: s.engine.fen(),
      turn,
      colors: s.colors,
      myColor: this.colorOf(table, uid),
      history: s.history,
      lastMove: s.lastMove,
      check: s.engine.inCheck(),
      clocks: { w: this.remaining(table, 'w', now), b: this.remaining(table, 'b', now) },
      running: table.status === 'playing' && s.plies >= 2 ? turn : null,
      firstMoveUntil: table.status === 'playing' && s.plies < 2 ? s.firstMoveDeadline : 0,
      incrementMs: s.incrementMs,
      drawOffer: s.drawOffer,
      drawOffersLeft: Math.max(0, MAX_DRAW_OFFERS - (s.offers[uid] || 0)),
      botThinking: s.botThinking,
      plies: s.plies,
      captured: s.captured,
      material: this.materialDiff(s)
    };
  }

  materialDiff(s) {
    const sum = (arr) => arr.reduce((acc, p) => acc + (PIECE_VALUE[p] || 0), 0);
    return sum(s.captured.w) - sum(s.captured.b);
  }

  progress(table) { return `${Math.ceil(table.state.plies / 2)}. hamle`; }

  onStart(table) {
    this.armTimers(table);
    this.maybeBot(table);
  }

  /** Sıradaki taraf için ilk hamle / bayrak zamanlayıcısını kurar. */
  armTimers(table) {
    const s = table.state;
    clearTimeout(s.timers.first);
    clearTimeout(s.timers.flag);
    if (table.status !== 'playing') return;
    if (s.plies < 2) {
      s.timers.first = setTimeout(() => {
        if (table.status === 'playing' && table.state.plies < 2) this.finish(table, { reason: 'aborted' }).catch((e) => log.error('İptal hatası', e));
      }, Math.max(0, s.firstMoveDeadline - Date.now()) + 50);
    } else {
      const color = s.engine.turn();
      s.timers.flag = setTimeout(() => this.checkFlag(table), this.remaining(table, color) + 60);
    }
    for (const k of ['first', 'flag']) s.timers[k]?.unref?.();
  }

  checkFlag(table) {
    if (table.status !== 'playing') return false;
    const s = table.state;
    if (s.plies < 2) return false;
    const color = s.engine.turn();
    if (this.remaining(table, color) > 0) { this.armTimers(table); return false; }
    s.clocks[color] = 0;
    const other = color === 'w' ? 'b' : 'w';
    const done = s.engine.cannotMate(other)
      ? this.finish(table, { draw: true, reason: 'timeout_draw' })
      : this.finish(table, { winner: s.colors[other], reason: 'timeout' });
    done.catch((e) => log.error('Süre sonucu hatası', e));
    return true;
  }

  /** Hamleyi uygular (insan ya da bot). */
  applyMove(table, color, input) {
    const s = table.state;
    if (s.engine.turn() !== color) throw fail(409, 'CONFLICT', 'Sıra sende değil.');
    if (this.checkFlag(table)) throw fail(409, 'CONFLICT', 'Süren doldu.');
    const now = Date.now();
    const mv = s.engine.move({ from: input.from, to: input.to, promotion: input.promotion });
    if (!mv) throw fail(400, 'VALIDATION', 'Bu hamle kurallara uygun değil.');
    if (s.plies >= 2) {
      s.clocks[color] = Math.max(0, s.clocks[color] - (now - s.turnStartedAt)) + s.incrementMs;
    }
    s.plies += 1;
    s.turnStartedAt = now;
    if (s.plies < 2) s.firstMoveDeadline = now + FIRST_MOVE_MS;
    s.history.push(mv.san);
    s.lastMove = { from: mv.from, to: mv.to, san: mv.san };
    if (mv.captured) s.captured[color].push(mv.captured);
    const offeredBy = s.drawOffer;
    if (offeredBy && offeredBy !== s.colors[color]) s.drawOffer = null; // hamle yapmak teklifi reddeder
    const outcome = s.engine.outcome();
    if (outcome.over) {
      this.finish(table, outcome.winner ? { winner: s.colors[outcome.winner], reason: outcome.reason } : { draw: true, reason: outcome.reason })
        .catch((e) => log.error('Oyun sonu hatası', e));
      return mv;
    }
    if (offeredBy && !s.drawOffer) this.emitTo(offeredBy, 'notice', { tone: 'info', text: 'Rakibin hamlesini yaptı, beraberlik teklifin geçersiz kaldı.' });
    this.armTimers(table);
    this.maybeBot(table); // görünümden önce: istemci "Bot düşünüyor" durumunu bu gönderimde görür
    this.push(table);
    return mv;
  }

  async move(uid, input = {}) {
    const t = this.activeTableOf(uid);
    if (!t || t.status !== 'playing') throw fail(409, 'CONFLICT', 'Devam eden bir oyunun yok.');
    const color = this.colorOf(t, uid);
    if (!color) throw fail(403, 'FORBIDDEN');
    const from = String(input.from || '');
    const to = String(input.to || '');
    if (!SQUARE.test(from) || !SQUARE.test(to)) throw fail(400, 'VALIDATION', 'Geçersiz kare.');
    const promotion = input.promotion ? String(input.promotion).toLowerCase() : undefined;
    if (promotion && !['q', 'r', 'b', 'n'].includes(promotion)) throw fail(400, 'VALIDATION', 'Geçersiz terfi.');
    const mv = this.applyMove(t, color, { from, to, promotion });
    return { san: mv.san, seq: t.seq };
  }

  /* ----------------------------- Bot ----------------------------- */
  botColor(table) {
    const bot = table.players.find((p) => p.isBot);
    return bot ? bot.seat : null;
  }

  maybeBot(table) {
    if (!table.bot || table.status !== 'playing') return;
    const s = table.state;
    const color = this.botColor(table);
    if (s.engine.turn() !== color || s.botThinking) return;
    s.botThinking = true;
    const ply = s.plies;
    const started = Date.now();
    const params = table.bot.params;
    aiPool.requestMove(s.engine.fen(), { ...params, repeat2: s.engine.seenTwice() }).catch((error) => {
      log.error('Bot hatası, yedek hamle kullanılacak', error);
      return null;
    }).then((found) => {
      const mv = found || this.anyMove(s);
      if (table.status !== 'playing' || s.plies !== ply) return;
      const remaining = s.plies >= 2 ? this.remaining(table, color) : FIRST_MOVE_MS;
      let think = Number(params.thinkMs || 1000) * (0.6 + Math.random() * 0.8);
      if (s.plies < 8) think *= 0.55;
      if (remaining < 30000) think *= 0.25;
      const wait = Math.max(0, Math.min(think, remaining - 1500) - (Date.now() - started));
      s.timers.bot = setTimeout(() => {
        s.botThinking = false;
        if (table.status !== 'playing' || s.plies !== ply) return;
        if (!mv) { log.warn('Bot hamle bulamadı', { table: table.id }); return; }
        if (this.checkFlag(table)) return;
        try { this.applyMove(table, color, mv); }
        catch (error) {
          // Geçersiz hamle gelirse oyun kilitlenmesin: kurallı herhangi bir hamleyle devam et
          log.error('Bot hamlesi uygulanamadı', { table: table.id, error });
          const alt = this.anyMove(s);
          if (alt && table.status === 'playing' && s.plies === ply) { try { this.applyMove(table, color, alt); } catch (e) { log.error('Yedek bot hamlesi uygulanamadı', { table: table.id, error: e }); } }
        }
      }, wait);
      s.timers.bot.unref?.();
    }).catch((error) => { s.botThinking = false; log.error('Bot hatası', error); });
  }

  /** Yapay zekâ yanıt vermezse kullanılacak kurallı bir hamle (önce taş alan). */
  anyMove(s) {
    const list = s.engine.moves();
    if (!list.length) return null;
    const m = list.find((x) => x.captured) || list[Math.floor(Math.random() * list.length)];
    return { from: m.from, to: m.to, promotion: m.promotion };
  }

  botAcceptsDraw(table) {
    const s = table.state;
    const color = this.botColor(table);
    const score = evaluate(s.engine._internal, color);
    if (score <= -150) return true;
    if (s.plies >= 60 && Math.abs(score) <= 40) return true;
    if (s.engine.cannotMate(color) && s.engine.cannotMate(color === 'w' ? 'b' : 'w')) return true;
    return false;
  }

  /* ----------------------------- Beraberlik ----------------------------- */
  async draw(uid, input = {}) {
    const t = this.activeTableOf(uid);
    if (!t || t.status !== 'playing') throw fail(409, 'CONFLICT', 'Devam eden bir oyunun yok.');
    const s = t.state;
    const color = this.colorOf(t, uid);
    if (!color) throw fail(403, 'FORBIDDEN');
    const action = String(input.action || '');
    if (action === 'offer') {
      if (s.plies < 2) throw fail(409, 'CONFLICT', 'İlk hamlelerden önce beraberlik teklif edilemez.');
      if (s.drawOffer === uid) throw fail(409, 'CONFLICT', 'Teklifin zaten rakipte.');
      if (s.drawOffer) { await this.finishDraw(t); return; }
      if ((s.offers[uid] || 0) >= MAX_DRAW_OFFERS) throw fail(409, 'CONFLICT', 'Bu oyunda beraberlik teklif hakkın bitti.');
      s.offers[uid] = (s.offers[uid] || 0) + 1;
      s.drawOffer = uid;
      this.push(t);
      if (t.bot) {
        s.timers.drawReply = setTimeout(() => {
          if (t.status !== 'playing' || s.drawOffer !== uid) return;
          if (this.botAcceptsDraw(t)) this.finishDraw(t).catch((e) => log.error('Oyun sonu hatası', e));
          else {
            s.drawOffer = null;
            this.push(t);
            this.emitTo(uid, 'notice', { tone: 'info', text: `${t.bot.label} Bot beraberliği kabul etmedi.` });
          }
        }, 1200 + Math.random() * 1200);
        s.timers.drawReply.unref?.();
      }
      return;
    }
    if (action === 'accept') {
      if (!s.drawOffer || s.drawOffer === uid) throw fail(409, 'CONFLICT', 'Kabul edilecek bir teklif yok.');
      await this.finishDraw(t);
      return;
    }
    if (action === 'decline') {
      if (!s.drawOffer || s.drawOffer === uid) throw fail(409, 'CONFLICT', 'Reddedilecek bir teklif yok.');
      const from = s.drawOffer;
      s.drawOffer = null;
      this.push(t);
      this.emitTo(from, 'notice', { tone: 'info', text: 'Rakibin beraberlik teklifini reddetti.' });
      return;
    }
    if (action === 'cancel') {
      if (s.drawOffer !== uid) throw fail(409, 'CONFLICT', 'Geri alınacak bir teklif yok.');
      s.drawOffer = null;
      this.push(t);
      return;
    }
    throw fail(400, 'VALIDATION');
  }

  finishDraw(table) { return this.finish(table, { draw: true, reason: 'agreement' }); }

  registerSocket(socket, handler, uid) {
    socket.on('chess:move', handler(async (d) => this.move(uid, d)));
    socket.on('chess:draw', handler(async (d) => this.draw(uid, d)));
  }
}

const tables = new ChessTables();

module.exports = {
  name: 'chess',
  init: (io) => tables.init(io),
  shutdown: () => Promise.all([tables.shutdown(), aiPool.close()]),
  admin: {
    list: () => tables.adminList(),
    stats: () => tables.adminStats(),
    close: (id) => tables.adminClose(id)
  },
  _internals: { tables }
};
