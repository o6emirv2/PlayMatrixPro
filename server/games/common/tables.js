'use strict';
/**
 * İki kişilik masa altyapısı (Satranç ve Pişti ortak).
 *
 * Masa türleri:
 *   - public  : lobide listelenir, herkes katılabilir (hızlı eşleşme de buradan yapılır)
 *   - private : yalnızca 6 haneli kodla ya da arkadaş davetiyle katılınır
 *   - bot     : oyuncu bota karşı oynar (bahisli ya da antrenman)
 *
 * Para akışı: bahis masaya otururken emanete alınır (economy.placeStake). Oyun bitince tek seferde
 * sonuçlandırılır (economy.settleStake). İptal / iptal edilen oyun / sunucu kapanışı → tam iade.
 * Sunucu çökse bile açık emanetler açılışta iade edilir.
 *
 * Bağlantı kopması: oyun sırasında 60 sn içinde dönmeyen oyuncu hükmen kaybeder; bekleyen masada ev sahibi
 * 60 sn içinde dönmezse masa kapanır ve bahis iade edilir.
 *
 * Adil oyun: aynı iki oyuncu arasındaki günlük ilk 5 maç seviye/haftalık sıralamaya sayılır, sonrakiler sayılmaz.
 */
const crypto = require('crypto');
const { fail } = require('../../lib/errors');
const V = require('../../lib/validate');
const { dayKey } = require('../../lib/time');
const { floorSafe } = require('../../lib/money');
const { createLimiter } = require('../../lib/ttlMap');
const economy = require('../../services/economy');
const users = require('../../services/users');
const social = require('../../services/social');
const botStats = require('../../services/botStats');
const feed = require('../../services/feed');
const { configService } = require('../../services/configService');
const liveStats = require('../../realtime/liveStats');
const realtime = require('../../realtime/socket');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomCode = (n) => { const b = crypto.randomBytes(n); let s = ''; for (let i = 0; i < n; i += 1) s += CODE_CHARS[b[i] % 32]; return s; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const T = {
  waitTtl: 10 * 60000,
  hostGrace: 60000,
  playGrace: 60000,
  rematch: 30000,
  purge: 120000
};
const PAIR_DAILY_LIMIT = 5;
const EMOTES = ['Merhaba', 'İyi şanslar', 'Güzel hamle', 'Hay aksi', 'Tebrikler', 'İyi oyundu', 'Teşekkürler', 'Rövanş?'];
const ABORT_REASONS = new Set(['aborted', 'server', 'admin', 'maintenance']);

/** Masanın kendisinden kaynaklanan (kullanıcıdan değil) hatalar: hızlı eşleşmede sıradaki masaya geçilir. */
const tableError = (status, code, message) => Object.assign(fail(status, code, message), { tableLevel: true });

const lite = (p) => (p ? { uid: p.uid, username: p.username, avatar: p.avatar, frame: p.frame, level: p.level, isBot: !!p.isBot } : null);

class TableManager {
  /**
   * @param {object} o
   * @param {'chess'|'pisti'} o.game
   * @param {string} o.title       Görünen ad
   * @param {object} o.log         Logger
   * @param {string} o.botAvatar   Bot avatarı (katalog kimliği)
   */
  constructor({ game, title, log, botAvatar }) {
    this.game = game;
    this.title = title;
    this.log = log;
    this.botAvatar = botAvatar;
    this.tables = new Map();
    this.byUser = new Map();
    this.byCode = new Map();
    this.sockets = new Map();
    this.graceTimers = new Map();
    this.busy = new Set();
    this.pairs = new Map();
    this.stats = { started: 0, finished: 0, aborted: 0, wagered: 0, paid: 0, since: Date.now() };
    this.io = null;
    this.lobbyTimer = null;
    this.lobbyDirty = false;
    this.emoteLimiter = createLimiter({ windowMs: 12000, max: 4 });
    this.opLimiter = createLimiter({ windowMs: 60000, max: 30 });
  }

  /* ----------------------------- Alt sınıf kancaları ----------------------------- */
  /** Oyun durumunu kurar (renk/sıra belirleme, dağıtım…). */
  setup(_table) { throw new Error('setup uygulanmalı'); }
  /** Oyun başladıktan hemen sonra (zamanlayıcılar, botun ilk hamlesi). */
  onStart(_table) {}
  /** Oyuna özel görünüm (kişiye özel olabilir). */
  view(_table, _uid) { return null; }
  /** Oyuna özel zamanlayıcıları temizler. */
  clearGameTimers(_table) {}
  /** Oyun biterken (durum değişmeden hemen önce) oyuna özel değerleri sabitler (ör. saatler). */
  freeze(_table) {}
  /** Oyuncu ilk hamlesini yapmadan çıkarsa iade edilebilir mi? */
  canAbort(_table, _uid) { return false; }
  /** Admin listesi için kısa oyun özeti. */
  summary(_table) { return {}; }
  /** Sonuç sebebinin okunur adı. */
  reasonLabel(reason) {
    return ({ resign: 'Pes etti', abandon: 'Oyunu terk etti', timeout: 'Süre doldu', aborted: 'İptal', server: 'Sunucu bakımı', admin: 'Yönetici kapattı', maintenance: 'Bakım' })[reason] || reason;
  }
  /** Alt sınıfın soket olaylarını eklemesi için. */
  registerSocket(_socket, _handler) {}

  /* ----------------------------- Yardımcılar ----------------------------- */
  cfg() { return configService.get().games[this.game]; }
  available() {
    const c = configService.get();
    return !!(c.games[this.game].enabled && !c.maintenance.site && !c.maintenance.games[this.game]);
  }
  ensureAvailable() { if (!this.available()) throw fail(403, 'MAINTENANCE', `${this.title} şu an bakımda.`); }

  userRoom(uid) { return `${this.game}:u:${uid}`; }
  emitTo(uid, event, payload) { if (this.io) this.io.to(this.userRoom(uid)).emit(`${this.game}:${event}`, payload); }
  humans(table) { return table.players.filter((p) => !p.isBot); }
  playerOf(table, uid) { return table.players.find((p) => p.uid === uid) || null; }
  opponentOf(table, uid) { return table.players.find((p) => p.uid !== uid) || null; }
  isConnected(uid) { return (this.sockets.get(uid)?.size || 0) > 0; }
  activeTableOf(uid) {
    const id = this.byUser.get(uid);
    return (id && this.tables.get(id)) || null;
  }

  async profileFor(uid) {
    const user = await users.getUser(uid);
    if (!user) throw fail(403, 'PROFILE_REQUIRED');
    if (users.isBanned(user)) throw fail(403, 'ACCOUNT_BANNED');
    return user;
  }

  seatFrom(user) {
    const p = users.publicProfile(user);
    return { uid: p.uid, username: p.username, avatar: p.avatar, frame: p.frame, level: p.level, isBot: false, stakeId: null, staked: false, settled: false, graceUntil: 0 };
  }

  validBet(input) {
    const c = this.cfg();
    return V.int(input, { min: c.minBet, max: c.maxBet, field: 'Bahis', code: 'BET_INVALID' });
  }

  assertFree(uid) {
    const t = this.activeTableOf(uid);
    if (!t) return;
    if (t.status === 'finished' || t.status === 'cancelled') { this.detach(t, uid); return; }
    throw fail(409, 'CONFLICT', t.status === 'waiting' ? 'Zaten açık bir masan var.' : 'Devam eden bir oyunun var.');
  }

  async withUserLock(uid, fn) {
    if (this.busy.has(uid)) throw fail(409, 'CONFLICT', 'Önceki işlemin sürüyor, birazdan tekrar dene.');
    if (!this.opLimiter(uid)) throw fail(429, 'RATE_LIMITED', 'Çok sık masa açıp kapatıyorsun. Bir dakika sonra tekrar dene.');
    this.busy.add(uid);
    try { return await fn(); } finally { this.busy.delete(uid); }
  }

  newTable({ visibility, bet, practice = false, bot = null }) {
    let id; do { id = randomCode(10); } while (this.tables.has(id));
    let code; do { code = randomCode(6); } while (this.byCode.has(code));
    return {
      id, code, game: this.game, visibility, bet, practice, bot,
      rakePct: this.cfg().rakePct,
      status: 'waiting', createdAt: Date.now(), startedAt: 0, endedAt: 0,
      players: [], state: null, result: null, rematch: null, cancelReason: '',
      timers: {}, seq: 0, joining: null, swapFrom: null
    };
  }

  register(table) {
    this.tables.set(table.id, table);
    if (table.visibility !== 'bot') this.byCode.set(table.code, table.id);
    for (const p of this.humans(table)) this.byUser.set(p.uid, table.id);
  }

  detach(table, uid) {
    if (this.byUser.get(uid) === table.id) this.byUser.delete(uid);
  }

  prizeFor(table) {
    if (table.practice) return 0;
    if (table.bot) return floorSafe(table.bet * table.bot.payout);
    return floorSafe((2 * table.bet * (100 - table.rakePct)) / 100);
  }

  /* ----------------------------- Para ----------------------------- */
  async stake(table, player) {
    if (table.practice || player.isBot) return;
    player.stakeId = `${this.game}_${table.id}_${player.uid}`;
    await economy.placeStake({ uid: player.uid, amount: table.bet, game: this.game, ref: table.id, stakeId: player.stakeId });
    player.staked = true;
  }

  async settle(table, player, payout, outcome, { countWager = true, extra = {} } = {}, attempt = 0) {
    if (!player.staked || player.settled) return null;
    try {
      const res = await economy.settleStake({ uid: player.uid, stakeId: player.stakeId, payout, outcome, game: this.game, countWager: countWager && outcome !== 'refund', extra });
      player.settled = true;
      return res;
    } catch (error) {
      if (attempt < 4) {
        await sleep(400 * 2 ** attempt);
        return this.settle(table, player, payout, outcome, { countWager, extra }, attempt + 1);
      }
      this.log.error('Masa sonuçlandırılamadı (açılışta iade edilecek)', { uid: player.uid, table: table.id, outcome, error });
      return null;
    }
  }

  countPair(table) {
    const ids = this.humans(table).map((p) => p.uid).sort();
    if (ids.length < 2) return true;
    const day = dayKey();
    const key = `${day}|${ids[0]}--${ids[1]}`;
    const n = this.pairs.get(key) || 0;
    if (this.pairs.size > 20000) for (const k of this.pairs.keys()) if (!k.startsWith(day)) this.pairs.delete(k);
    if (n >= PAIR_DAILY_LIMIT) return false;
    this.pairs.set(key, n + 1);
    return true;
  }

  /* ----------------------------- Görünüm ----------------------------- */
  viewFor(table, uid) {
    const me = this.playerOf(table, uid);
    return {
      id: table.id,
      code: table.visibility === 'bot' ? null : table.code,
      visibility: table.visibility,
      bet: table.bet,
      practice: table.practice,
      prize: this.prizeFor(table),
      rakePct: table.bot ? 0 : table.rakePct,
      status: table.status,
      cancelReason: table.cancelReason || '',
      seq: table.seq,
      createdAt: table.createdAt,
      startedAt: table.startedAt,
      endedAt: table.endedAt,
      waitUntil: table.status === 'waiting' ? table.createdAt + T.waitTtl : 0,
      bot: table.bot ? { tier: table.bot.tier, label: table.bot.label, payout: table.bot.payout, scaled: !!table.bot.scaled } : null,
      players: table.players.map((p) => ({ ...lite(p), seat: p.seat, connected: p.isBot || this.isConnected(p.uid), graceUntil: p.graceUntil || 0 })),
      you: me ? me.uid : null,
      result: table.result ? this.resultFor(table, uid) : null,
      rematch: table.rematch ? { until: table.rematch.until, requested: [...table.rematch.requested], declined: table.rematch.declined || null } : null,
      game: table.state ? this.view(table, uid) : null,
      serverNow: Date.now()
    };
  }

  resultFor(table, uid) {
    const r = table.result;
    const mine = r.outcomes[uid] || null;
    return {
      winner: r.winner, draw: r.draw, reason: r.reason, reasonLabel: this.reasonLabel(r.reason), aborted: r.aborted,
      outcome: mine ? mine.outcome : null, payout: mine ? mine.payout : 0, counted: mine ? mine.counted : false,
      settled: !!r.settled, extra: r.extra || null
    };
  }

  push(table) {
    table.seq += 1;
    for (const p of this.humans(table)) this.emitTo(p.uid, 'table', this.viewFor(table, p.uid));
  }

  lobby() {
    const out = [];
    for (const t of this.tables.values()) {
      if (t.status !== 'waiting' || t.visibility !== 'public' || t.joining) continue;
      const host = t.players[0];
      if (!host || !this.isConnected(host.uid)) continue;
      out.push({ id: t.id, bet: t.bet, createdAt: t.createdAt, host: lite(host) });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
  }

  live() {
    let openRooms = 0; let playing = 0; let botGames = 0; let players = 0;
    for (const t of this.tables.values()) {
      if (t.status === 'waiting' && t.visibility === 'public') openRooms += 1;
      if (t.status === 'playing') { playing += 1; players += this.humans(t).length; if (t.bot) botGames += 1; }
    }
    return { openRooms, playing, botGames, players };
  }

  touchLobby() {
    this.lobbyDirty = true;
    if (this.lobbyTimer) return;
    this.lobbyTimer = setTimeout(() => {
      this.lobbyTimer = null;
      if (!this.lobbyDirty || !this.io) return;
      this.lobbyDirty = false;
      this.io.to(`${this.game}:lobby`).emit(`${this.game}:lobby`, { tables: this.lobby(), live: this.live() });
    }, 400);
  }

  /* ----------------------------- Lobi işlemleri ----------------------------- */
  async create(uid, input = {}) {
    this.ensureAvailable();
    return this.withUserLock(uid, async () => {
      this.assertFree(uid);
      const user = await this.profileFor(uid);
      const bet = this.validBet(input.bet);
      const inviteUid = input.invite ? V.uid(input.invite) : '';
      const visibility = input.visibility === 'private' || inviteUid ? 'private' : 'public';
      const table = this.newTable({ visibility, bet });
      const host = this.seatFrom(user);
      table.players.push(host);
      await this.stake(table, host);
      this.register(table);
      table.timers.wait = setTimeout(() => this.cancel(table, 'expired').catch((error) => this.log.error('Masa kapatılamadı', error)), T.waitTtl);
      table.timers.wait.unref?.();
      let inviteError = null;
      if (inviteUid) {
        try { await social.sendInvite(uid, { targetUid: inviteUid, game: this.game, roomCode: table.code, bet }); }
        catch (error) { inviteError = error.message || 'Davet gönderilemedi.'; }
      }
      this.touchLobby();
      this.push(table);
      return { table: this.viewFor(table, uid), inviteError };
    });
  }

  findJoinable({ id, code } = {}) {
    let table = null;
    if (code) {
      const c = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
      table = this.tables.get(this.byCode.get(c)) || null;
    } else if (id) {
      table = this.tables.get(String(id)) || null;
      if (table && table.visibility !== 'public') table = null;
    }
    if (!table || table.visibility === 'bot') throw tableError(404, 'NOT_FOUND', 'Masa bulunamadı.');
    if (table.status !== 'waiting') throw tableError(409, 'CONFLICT', 'Bu masa doldu ya da kapandı.');
    return table;
  }

  async join(uid, input = {}) {
    this.ensureAvailable();
    return this.withUserLock(uid, async () => {
      this.assertFree(uid);
      const table = this.findJoinable(input);
      const host = table.players[0];
      if (host.uid === uid) throw fail(409, 'CONFLICT', 'Kendi masana katılamazsın.');
      if (table.joining) throw tableError(409, 'CONFLICT', 'Bu masaya şu an başka bir oyuncu oturuyor.');
      const user = await this.profileFor(uid);
      const hostUser = await users.getUser(host.uid);
      if (social.isBlockedBetween(user, hostUser)) throw tableError(403, 'FORBIDDEN', 'Bu masaya katılamazsın.');
      table.joining = uid;
      const guest = this.seatFrom(user);
      try { await this.stake(table, guest); } finally { table.joining = null; }
      if (table.status !== 'waiting') {
        await this.settle(table, guest, table.bet, 'refund');
        throw tableError(409, 'CONFLICT', 'Masa sen otururken kapandı. Bahsin iade edildi.');
      }
      table.players.push(guest);
      this.byUser.set(uid, table.id);
      this.start(table);
      return { table: this.viewFor(table, uid) };
    });
  }

  async quick(uid, input = {}) {
    this.ensureAvailable();
    const bet = this.validBet(input.bet);
    const me = await this.profileFor(uid);
    const candidates = [...this.tables.values()]
      .filter((t) => t.status === 'waiting' && t.visibility === 'public' && t.bet === bet && !t.joining && t.players[0] && t.players[0].uid !== uid && this.isConnected(t.players[0].uid))
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const t of candidates) {
      const hostUser = await users.getUser(t.players[0].uid);
      if (social.isBlockedBetween(me, hostUser)) continue;
      try {
        const res = await this.join(uid, { id: t.id });
        return { ...res, matched: true };
      } catch (error) {
        if (!error.tableLevel) throw error;
      }
    }
    const res = await this.create(uid, { bet, visibility: 'public' });
    return { ...res, matched: false };
  }

  async playBot(uid, input = {}) {
    this.ensureAvailable();
    const c = this.cfg();
    const practice = input.practice === true || input.practice === 'true';
    if (practice ? !c.botPracticeEnabled : !c.botEnabled) throw fail(403, 'FORBIDDEN', practice ? 'Antrenman modu şu an kapalı.' : 'Bota karşı bahisli oyun şu an kapalı.');
    return this.withUserLock(uid, async () => {
      this.assertFree(uid);
      const user = await this.profileFor(uid);
      const bet = practice ? 0 : this.validBet(input.bet);
      const level = users.publicProfile(user).level;
      const bot = configService.resolveBot(this.game, { requested: String(input.tier || ''), playerLevel: level, practice });
      const table = this.newTable({ visibility: 'bot', bet, practice, bot });
      const human = this.seatFrom(user);
      const botSeat = { uid: `bot_${table.id}`, username: `${bot.label} Bot`, avatar: this.botAvatar, frame: 0, level: 0, isBot: true, tier: bot.tier, graceUntil: 0 };
      table.players.push(human, botSeat);
      await this.stake(table, human);
      this.register(table);
      this.start(table);
      return { table: this.viewFor(table, uid) };
    });
  }

  start(table) {
    clearTimeout(table.timers.wait);
    table.status = 'playing';
    table.startedAt = Date.now();
    this.stats.started += 1;
    this.setup(table);
    // Kanca önce çalışır: ilk görünümde hamle süresi ve "bot düşünüyor" bilgisi hazır olur
    try { this.onStart(table); } catch (error) { this.log.error('Oyun başlatma kancası hatası', error); }
    this.touchLobby();
    this.push(table);
  }

  async cancel(table, reason = 'cancelled') {
    if (table.status !== 'waiting') return;
    table.status = 'cancelled';
    table.cancelReason = reason;
    table.endedAt = Date.now();
    clearTimeout(table.timers.wait);
    this.byCode.delete(table.code);
    this.touchLobby();
    const host = table.players[0];
    if (host) {
      clearTimeout(this.graceTimers.get(host.uid));
      this.graceTimers.delete(host.uid);
      await this.settle(table, host, table.bet, 'refund');
      this.emitTo(host.uid, 'table', this.viewFor(table, host.uid));
      this.detach(table, host.uid);
    }
    this.tables.delete(table.id);
  }

  async leave(uid) {
    const t = this.activeTableOf(uid);
    if (!t) return { left: true };
    if (t.status === 'waiting') { await this.cancel(t, 'left'); return { left: true }; }
    if (t.status === 'playing') {
      await this.resign(uid);
      if (t.rematch && !t.rematch.declined) { t.rematch.declined = uid; this.push(t); }
      this.detach(t, uid);
      return { left: true };
    }
    if (t.rematch && !t.rematch.declined) { t.rematch.declined = uid; this.push(t); }
    this.detach(t, uid);
    return { left: true };
  }

  async resign(uid) {
    const t = this.activeTableOf(uid);
    if (!t || t.status !== 'playing') throw fail(409, 'CONFLICT', 'Devam eden bir oyunun yok.');
    if (this.canAbort(t, uid)) { await this.finish(t, { reason: 'aborted' }); return { aborted: true }; }
    const opp = this.opponentOf(t, uid);
    await this.finish(t, { winner: opp.uid, reason: 'resign' });
    return { aborted: false };
  }

  async invite(uid, input = {}) {
    const t = this.activeTableOf(uid);
    if (!t || t.status !== 'waiting' || t.players[0].uid !== uid) throw fail(409, 'CONFLICT', 'Davet göndermek için açık bir masan olmalı.');
    await social.sendInvite(uid, { targetUid: V.uid(input.targetUid), game: this.game, roomCode: t.code, bet: t.bet });
    return { sent: true };
  }

  peek(input = {}) {
    const c = String(input.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    const t = this.tables.get(this.byCode.get(c));
    if (!t || t.visibility === 'bot') throw fail(404, 'NOT_FOUND', 'Bu kodla bir masa bulunamadı.');
    return { id: t.id, code: t.code, bet: t.bet, prize: this.prizeFor(t), status: t.status, visibility: t.visibility, host: lite(t.players[0]) };
  }

  emote(uid, input = {}) {
    const t = this.activeTableOf(uid);
    if (!t || (t.status !== 'playing' && t.status !== 'finished')) throw fail(409, 'CONFLICT', 'Masada değilsin.');
    const idx = V.int(input.id, { min: 0, max: EMOTES.length - 1, field: 'Mesaj' });
    if (!this.emoteLimiter(uid)) throw fail(429, 'RATE_LIMITED', 'Biraz yavaşla.');
    for (const p of this.humans(t)) this.emitTo(p.uid, 'emote', { from: uid, id: idx, text: EMOTES[idx] });
    if (t.bot && [0, 1, 4, 5, 6].includes(idx) && Math.random() < 0.7) {
      const reply = { 0: 0, 1: 1, 4: 6, 5: 5, 6: 0 }[idx];
      const botUid = this.opponentOf(t, uid).uid;
      setTimeout(() => this.emitTo(uid, 'emote', { from: botUid, id: reply, text: EMOTES[reply] }), 900 + Math.random() * 900).unref?.();
    }
    return {};
  }

  async rematch(uid) {
    const t = this.activeTableOf(uid);
    if (!t || t.status !== 'finished' || !t.rematch || t.rematch.declined || Date.now() > t.rematch.until) throw fail(409, 'CONFLICT', 'Rövanş için süre doldu.');
    const opp = this.opponentOf(t, uid);
    t.rematch.requested.add(uid);
    if (!t.rematch.requested.has(opp.uid) || t.rematch.starting) { this.push(t); return { waiting: true }; }
    t.rematch.starting = true;
    try {
      this.ensureAvailable();
      const next = this.newTable({ visibility: 'private', bet: t.bet });
      next.swapFrom = t.state ? this.swapInfo(t) : null;
      const order = [opp.uid, uid];
      for (const id of order) {
        if (this.activeTableOf(id) && this.activeTableOf(id) !== t) throw fail(409, 'CONFLICT', 'Oyunculardan biri başka bir masada.');
        next.players.push(this.seatFrom(await this.profileFor(id)));
      }
      const staked = [];
      try {
        for (const p of next.players) { await this.stake(next, p); staked.push(p); }
      } catch (error) {
        for (const p of staked) await this.settle(next, p, next.bet, 'refund');
        throw error;
      }
      clearTimeout(t.timers.purge);
      this.tables.delete(t.id);
      this.byCode.delete(t.code);
      this.register(next);
      this.start(next);
      return { table: this.viewFor(next, uid) };
    } catch (error) {
      t.rematch.declined = 'system';
      t.rematch.error = error.code === 'INSUFFICIENT_BALANCE' ? 'Bakiyesi yetmeyen oyuncu olduğu için rövanş başlamadı.' : (error.message || 'Rövanş başlatılamadı.');
      this.push(t);
      for (const p of this.humans(t)) this.emitTo(p.uid, 'notice', { tone: 'warn', text: t.rematch.error });
      throw error;
    }
  }

  /** Rövanşta renk/sıra değişimi için alt sınıf doldurur. */
  swapInfo(_table) { return null; }

  /* ----------------------------- Bitiş ----------------------------- */
  /**
   * @param {object} o  { winner: uid|null, draw: bool, reason, extra }
   */
  async finish(table, { winner = null, draw = false, reason, extra = null }) {
    if (table.status !== 'playing') return;
    try { this.freeze(table); } catch (error) { this.log.warn('Oyun durumu dondurulamadı', error); }
    table.status = 'finished';
    table.endedAt = Date.now();
    this.clearGameTimers(table);
    for (const p of this.humans(table)) { clearTimeout(this.graceTimers.get(p.uid)); this.graceTimers.delete(p.uid); p.graceUntil = 0; }
    const aborted = ABORT_REASONS.has(reason);
    const humans = this.humans(table);
    const counted = !aborted && !table.practice && (table.bot ? true : this.countPair(table));
    const prize = this.prizeFor(table);
    const outcomes = {};
    for (const p of humans) {
      let outcome; let payout;
      if (table.practice) { outcome = aborted ? 'aborted' : draw ? 'draw' : winner === p.uid ? 'win' : 'loss'; payout = 0; }
      else if (aborted) { outcome = 'refund'; payout = table.bet; }
      else if (draw) { outcome = 'draw'; payout = table.bet; }
      else if (winner === p.uid) { outcome = 'win'; payout = prize; }
      else { outcome = 'loss'; payout = 0; }
      outcomes[p.uid] = { outcome, payout, counted: counted && outcome !== 'refund' };
    }
    table.result = { winner: aborted ? null : winner, draw: !aborted && draw, reason, aborted, outcomes, settled: false, extra };
    this.push(table);
    if (aborted) this.stats.aborted += 1; else this.stats.finished += 1;
    await Promise.all(humans.map((p) => {
      const o = outcomes[p.uid];
      if (table.practice) return null;
      const opp = this.opponentOf(table, p.uid);
      if (!aborted) { this.stats.wagered += table.bet; this.stats.paid += o.payout; }
      return this.settle(table, p, o.payout, o.outcome, { countWager: o.counted, extra: { opponent: opp ? opp.username : '', note: this.reasonLabel(reason) } });
    }));
    table.result.settled = true;
    if (!aborted && !draw && !table.practice && winner) {
      const w = humans.find((p) => p.uid === winner);
      if (w) feed.tableWin({ game: this.game, uid: w.uid, payout: outcomes[w.uid]?.payout || 0, bot: table.bot ? table.bot.label : '' });
    }
    if (table.bot) {
      const human = humans[0];
      const o = human ? outcomes[human.uid] : null;
      botStats.record(this.game, table.bot.tier, { result: aborted ? 'aborted' : o?.outcome, bet: table.bet, payout: o?.payout || 0, practice: table.practice });
    }
    if (!aborted && !table.bot && humans.length === 2 && humans.every((p) => this.byUser.get(p.uid) === table.id && this.isConnected(p.uid))) {
      table.rematch = { until: Date.now() + T.rematch, requested: new Set(), declined: null, starting: false };
    }
    this.touchLobby();
    this.push(table);
    table.timers.purge = setTimeout(() => this.purge(table), T.purge);
    table.timers.purge.unref?.();
  }

  purge(table) {
    clearTimeout(table.timers.purge);
    if (this.tables.get(table.id) !== table) return;
    this.tables.delete(table.id);
    this.byCode.delete(table.code);
    for (const p of table.players) this.detach(table, p.uid);
  }

  /* ----------------------------- Bağlantı ----------------------------- */
  socketJoined(uid, socket) {
    let set = this.sockets.get(uid);
    if (!set) { set = new Set(); this.sockets.set(uid, set); }
    const wasOffline = set.size === 0;
    set.add(socket.id);
    socket.join(this.userRoom(uid));
    if (wasOffline) this.onReconnect(uid);
  }

  socketLeft(uid, socketId) {
    const set = this.sockets.get(uid);
    if (!set || !set.delete(socketId)) return;
    if (set.size === 0) { this.sockets.delete(uid); this.onDisconnect(uid); }
  }

  onDisconnect(uid) {
    const t = this.activeTableOf(uid);
    if (!t) return;
    const p = this.playerOf(t, uid);
    if (!p) return;
    clearTimeout(this.graceTimers.get(uid));
    if (t.status === 'waiting') {
      p.graceUntil = Date.now() + T.hostGrace;
      const timer = setTimeout(() => { this.graceTimers.delete(uid); if (!this.isConnected(uid)) this.cancel(t, 'host_left').catch((error) => this.log.error('Masa kapatılamadı', error)); }, T.hostGrace);
      timer.unref?.();
      this.graceTimers.set(uid, timer);
      this.touchLobby();
    } else if (t.status === 'playing') {
      p.graceUntil = Date.now() + T.playGrace;
      const timer = setTimeout(() => {
        this.graceTimers.delete(uid);
        if (this.isConnected(uid) || t.status !== 'playing') return;
        const done = this.canAbort(t, uid) ? this.finish(t, { reason: 'aborted' }) : this.finish(t, { winner: this.opponentOf(t, uid).uid, reason: 'abandon' });
        done.catch((error) => this.log.error('Terk sonrası sonuçlandırma hatası', error));
      }, T.playGrace);
      timer.unref?.();
      this.graceTimers.set(uid, timer);
      this.push(t);
    } else if (t.rematch && !t.rematch.declined) {
      t.rematch.declined = uid;
      this.push(t);
    }
  }

  onReconnect(uid) {
    clearTimeout(this.graceTimers.get(uid));
    this.graceTimers.delete(uid);
    const t = this.activeTableOf(uid);
    if (!t) return;
    const p = this.playerOf(t, uid);
    if (p) p.graceUntil = 0;
    if (t.status === 'waiting') this.touchLobby();
    if (t.status === 'waiting' || t.status === 'playing') this.push(t);
  }

  /* ----------------------------- Admin ----------------------------- */
  adminList() {
    return [...this.tables.values()].map((t) => ({
      id: t.id, code: t.visibility === 'bot' ? null : t.code, status: t.status, visibility: t.visibility, bet: t.bet, practice: t.practice,
      bot: t.bot ? { tier: t.bot.tier, label: t.bot.label, payout: t.bot.payout } : null,
      players: t.players.map((p) => ({ ...lite(p), connected: p.isBot || this.isConnected(p.uid) })),
      createdAt: t.createdAt, startedAt: t.startedAt, endedAt: t.endedAt,
      result: t.result ? { winner: t.result.winner, draw: t.result.draw, reason: t.result.reason } : null,
      ...this.summary(t)
    })).sort((a, b) => (b.startedAt || b.createdAt) - (a.startedAt || a.createdAt));
  }

  adminStats() {
    return { ...this.stats, live: this.live() };
  }

  async adminClose(id, reason = 'admin') {
    const t = this.tables.get(String(id));
    if (!t) throw fail(404, 'NOT_FOUND', 'Masa bulunamadı.');
    if (t.status === 'waiting') await this.cancel(t, reason);
    else if (t.status === 'playing') await this.finish(t, { reason });
    else this.purge(t);
    for (const p of this.humans(t)) this.emitTo(p.uid, 'notice', { tone: 'warn', text: 'Masa yönetici tarafından kapatıldı. Bahsin iade edildi.' });
    return { closed: true };
  }

  /** Bakım açıldığında bekleyen masaları kapatır; süren oyunlar bitmeye bırakılır. */
  async closeWaiting(reason = 'maintenance') {
    const list = [...this.tables.values()].filter((t) => t.status === 'waiting');
    await Promise.allSettled(list.map((t) => this.cancel(t, reason)));
    return list.length;
  }

  async shutdown() {
    const tasks = [];
    for (const t of this.tables.values()) {
      if (t.status === 'waiting') tasks.push(this.cancel(t, 'server'));
      else if (t.status === 'playing') {
        for (const p of this.humans(t)) this.emitTo(p.uid, 'notice', { tone: 'warn', text: 'Sunucu bakıma alınıyor. Oyunun iptal edildi ve bahsin iade edildi.' });
        tasks.push(this.finish(t, { reason: 'server' }));
      }
    }
    await Promise.allSettled(tasks);
    if (tasks.length) this.log.info(`Kapanış: ${tasks.length} ${this.title} masası iade ile kapatıldı`);
  }

  /* ----------------------------- Kurulum ----------------------------- */
  init(io) {
    this.io = io;
    const g = this.game;
    realtime.onConnection((socket, _io, { handler }) => {
      const uid = socket.data.uid || null;
      let tracked = false;
      socket.on(`${g}:hello`, handler(async () => {
        socket.join(`${g}:lobby`);
        if (uid && !tracked) { tracked = true; this.socketJoined(uid, socket); }
        const t = uid ? this.activeTableOf(uid) : null;
        return { lobby: this.lobby(), live: this.live(), table: t ? this.viewFor(t, uid) : null, emotes: EMOTES };
      }, { auth: false }));
      socket.on(`${g}:lobby`, handler(async () => ({ lobby: this.lobby(), live: this.live() }), { auth: false }));
      socket.on(`${g}:peek`, handler(async (d) => ({ table: this.peek(d) }), { auth: false }));
      socket.on(`${g}:create`, handler(async (d) => this.create(uid, d)));
      socket.on(`${g}:join`, handler(async (d) => this.join(uid, d)));
      socket.on(`${g}:quick`, handler(async (d) => this.quick(uid, d)));
      socket.on(`${g}:bot`, handler(async (d) => this.playBot(uid, d)));
      socket.on(`${g}:leave`, handler(async () => this.leave(uid)));
      socket.on(`${g}:resign`, handler(async () => this.resign(uid)));
      socket.on(`${g}:rematch`, handler(async () => this.rematch(uid)));
      socket.on(`${g}:invite`, handler(async (d) => this.invite(uid, d)));
      socket.on(`${g}:emote`, handler(async (d) => this.emote(uid, d)));
      socket.on(`${g}:state`, handler(async () => { const t = this.activeTableOf(uid); return { table: t ? this.viewFor(t, uid) : null }; }));
      this.registerSocket(socket, handler, uid);
      socket.on('disconnect', () => { if (uid && tracked) this.socketLeft(uid, socket.id); });
    });
    liveStats.register(g, () => this.live());
    configService.on('change', (next, prev) => {
      const was = prev.games[g].enabled && !prev.maintenance.site && !prev.maintenance.games[g];
      const is = next.games[g].enabled && !next.maintenance.site && !next.maintenance.games[g];
      if (was && !is) this.closeWaiting('maintenance').catch((error) => this.log.error('Bekleyen masalar kapatılamadı', error));
    });
  }
}

module.exports = { TableManager, EMOTES, TIMINGS: T, PAIR_DAILY_LIMIT, randomCode };
