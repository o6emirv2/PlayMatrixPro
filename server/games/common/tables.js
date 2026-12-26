'use strict';
/**
 * Masa altyapısı (Satranç ve Pişti ortak): 2 ya da 4 koltuklu masalar.
 *
 * Masa türleri:
 *   - public  : lobide listelenir, herkes katılabilir (hızlı eşleşme de buradan yapılır)
 *   - private : yalnızca 6 haneli kodla ya da arkadaş davetiyle katılınır
 *   - bot     : oyuncu botlarla oynar (bahisli ya da antrenman)
 *
 * Koltuklar: pos 0…size-1, oyun sırası koltuk sırasıdır. Karşılıklı oturanlar eştir (takım = pos % 2).
 * 2 kişilik oda dolunca oyun başlar. 4 kişilik odada oyuncular takımını seçer: boş koltuğa geçer ya da karşı takımdaki
 * bir oyuncuya yer değiştirme isteği gönderir. Oda dolunca kadro süresi başlar; herkes hazır olunca ya da süre dolunca
 * oyun açılır. Oda sahibi beklemek istemezse boş koltuklara bot oturtabilir (bkz. fillPlan).
 *
 * Para akışı: bahis masaya otururken emanete alınır (economy.placeStake). Oyun bitince tek seferde
 * sonuçlandırılır (economy.settleStake). İptal / iptal edilen oyun / sunucu kapanışı → tam iade.
 * Kazanan takımdaki her oyuncu 2 × bahis × (1 − kesinti) alır. table.bot doluysa rakip evdir: bahis × botun çarpanı.
 * Sunucu çökse bile açık emanetler açılışta iade edilir.
 *
 * Ayrılma: pes eden ya da kopup 60 sn içinde dönmeyen oyuncu bahsini kaybeder. Takımında başka oyuncu varsa yerini
 * bot alır ve oyun sürer, yoksa karşı takım kazanır. Bekleyen odadan kalkan ya da 60 sn dönmeyen oyuncuya bahsi iade edilir.
 *
 * Adil oyun: aynı oyuncular arasındaki günlük ilk 5 maç seviye/haftalık sıralamaya sayılır, sonrakiler sayılmaz.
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
const notifications = require('../../services/notifications');
const botStats = require('../../services/botStats');
const feed = require('../../services/feed');
const { configService } = require('../../services/configService');
const liveStats = require('../../realtime/liveStats');
const realtime = require('../../realtime/socket');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomCode = (n) => { const b = crypto.randomBytes(n); let s = ''; for (let i = 0; i < n; i += 1) s += CODE_CHARS[b[i] % 32]; return s; };

const T = {
  waitTtl: 10 * 60000,
  waitGrace: 60000,
  playGrace: 60000,
  lineup: 30000,
  swap: 20000,
  rematch: 30000,
  purge: 120000
};
const PAIR_DAILY_LIMIT = 5;
const EMOTES = ['Merhaba', 'İyi şanslar', 'Güzel hamle', 'Hay aksi', 'Tebrikler', 'İyi oyundu', 'Teşekkürler', 'Rövanş?'];
const ABORT_REASONS = new Set(['aborted', 'server', 'admin', 'maintenance']);
const OUT_TEXT = {
  resign: 'Oyundan ayrıldın',
  abandon: 'Bağlantın 60 saniye kopuk kaldığı için oyundan düştün',
  timeout: 'Süren üst üste 3 kez dolduğu için oyundan düştün'
};

/** Masanın kendisinden kaynaklanan (kullanıcıdan değil) hatalar: hızlı eşleşmede sıradaki masaya geçilir. */
const tableError = (status, code, message) => Object.assign(fail(status, code, message), { tableLevel: true });

/** Dört kişilik masada botlar adıyla ve avatarıyla ayırt edilir (koltuk sırasıyla). */
const BOT_NAMES = ['Deniz', 'Ada', 'Kaan', 'Defne'];
const BOT_AVATARS = ['e11', 'e13', 'e04', 'e03'];

const teamOf = (p) => p.pos % 2;
const lite = (p) => ({ uid: p.uid, username: p.username, avatar: p.avatar, frame: p.frame, level: p.level, isBot: !!p.bot, tier: p.bot?.tier });
const cleanCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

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
    this.closing = false;
    this.emoteLimiter = createLimiter({ windowMs: 12000, max: 4 });
    this.opLimiter = createLimiter({ windowMs: 60000, max: 30 });
    this.swapLimiter = createLimiter({ windowMs: 60000, max: 6 });
  }

  /* ----------------------------- Alt sınıf kancaları ----------------------------- */
  /** Oyuncunun seçtiği masa boyu ve oyuna özel masa seçenekleri. */
  shape(_input) { return { size: 2 }; }
  /** Katılan oyuncunun masanın kuralını gördüğünü doğrular; onay yoksa hata fırlatır. */
  approve(_table, _input) {}
  /** Tam eşleşme yokken hızlı eşleşmenin önerebileceği oda mı? */
  isNear(_table, _shape) { return false; }
  /** Davet metninde bahisten sonra yazılan masa bilgisi. */
  inviteDetail(table) { return table.size > 2 ? `${table.size} kişilik` : ''; }
  /** Oyun durumunu kurar. order: oynama sırasıyla oyuncular. */
  setup(_table, _order) { throw new Error('setup uygulanmalı'); }
  /** Oyun başladıktan hemen sonra (zamanlayıcılar, botun ilk hamlesi). */
  onStart(_table) {}
  /** Oyuna özel görünüm (kişiye özel olabilir). */
  view(_table, _uid) { return null; }
  /** Oyuna özel zamanlayıcıları temizler. */
  clearGameTimers(_table) {}
  /** Oyun biterken (durum değişmeden hemen önce) oyuna özel değerleri sabitler (ör. saatler). */
  freeze(_table) {}
  /** Oyuncu ilk hamlesini yapmadan çıkarsa iade edilebilir mi? */
  canAbort(_table) { return false; }
  /** Ayrılan oyuncunun yerini bot aldı; sıra ondaysa bot oynar. */
  onTakeover(_table, _player) {}
  /** Yönetici listesi için oyunun geldiği yer (ör. "12. hamle"). */
  progress(_table) { return ''; }
  /** Sonuç sebebinin okunur adı. */
  reasonLabel(reason) {
    return ({ resign: 'Pes etti', abandon: 'Oyunu terk etti', timeout: 'Süre doldu', aborted: 'İptal', server: 'Sunucu bakımı', admin: 'Yönetici kapattı', maintenance: 'Bakım' })[reason] || reason;
  }
  /** Alt sınıfın soket olaylarını eklemesi için. */
  registerSocket(_socket, _handler, _uid) {}

  /* ----------------------------- Yardımcılar ----------------------------- */
  cfg() { return configService.get().games[this.game]; }
  available(c = configService.get()) { return c.games[this.game].enabled && !c.maintenance.site && !c.maintenance.games[this.game]; }
  ensureAvailable() { if (!this.available()) throw fail(403, 'MAINTENANCE', `${this.title} şu an bakımda.`); }

  userRoom(uid) { return `${this.game}:u:${uid}`; }
  emitTo(uid, event, payload) { if (this.io) this.io.to(this.userRoom(uid)).emit(`${this.game}:${event}`, payload); }
  humans(table) { return table.players.filter((p) => !p.bot); }
  playerOf(table, uid) { return table.players.find((p) => p.uid === uid) || null; }
  rivalsOf(table, player) { return table.players.filter((p) => teamOf(p) !== teamOf(player)); }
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

  seatFrom(user, pos) {
    const { uid, username, avatar, frame, level } = users.publicProfile(user);
    return { uid, username, avatar, frame, level, pos, bot: null, stakeId: null, staked: false, graceUntil: 0 };
  }

  /** bot: configService.resolveBot sonucu (kademe, güç, çarpan). */
  botSeat(table, pos, bot) {
    const four = table.size > 2;
    return { uid: `bot_${table.id}_${pos}`, username: four ? `${BOT_NAMES[pos]} Bot` : `${bot.label} Bot`, avatar: four ? BOT_AVATARS[pos] : this.botAvatar, frame: 0, level: 0, pos, bot, graceUntil: 0 };
  }

  /** Boş koltuklar, oda sahibinin karşısından başlayarak. Bahsi yazılmakta olan oyuncunun koltuğu dolu sayılır. */
  freeSeats(table) {
    const taken = new Set([...table.players.map((p) => p.pos), ...table.holds.values()]);
    const host = table.players[0].pos;
    return (table.size > 2 ? [2, 1, 3] : [1]).map((k) => (host + k) % table.size).filter((pos) => !taken.has(pos));
  }

  validBet(input) {
    const c = this.cfg();
    return V.int(input, { min: c.minBet, max: c.maxBet, field: 'Bahis', code: 'BET_INVALID' });
  }

  assertFree(uid) {
    const t = this.activeTableOf(uid);
    if (!t) return;
    if (t.status === 'finished' || t.status === 'cancelled') { this.quit(t, uid); return; }
    throw fail(409, 'CONFLICT', t.status === 'waiting' ? 'Zaten açık bir odan var.' : 'Devam eden bir oyunun var.');
  }

  async withUserLock(uid, fn) {
    if (this.busy.has(uid)) throw fail(409, 'CONFLICT', 'Önceki işlemin sürüyor, birazdan tekrar dene.');
    if (!this.opLimiter(uid)) throw fail(429, 'RATE_LIMITED', 'Çok sık oda açıp kapatıyorsun. Bir dakika sonra tekrar dene.');
    this.busy.add(uid);
    try { return await fn(); } finally { this.busy.delete(uid); }
  }

  newTable({ visibility, bet, shape, practice = false, bot = null, lastStarter = null }) {
    let id; do { id = randomCode(10); } while (this.tables.has(id));
    let code; do { code = randomCode(6); } while (this.byCode.has(code));
    return {
      id, code, visibility, bet, practice, bot, shape, ...shape,
      rakePct: this.cfg().rakePct,
      status: 'waiting', createdAt: Date.now(), startedAt: 0, endedAt: 0, waitUntil: 0,
      players: [], holds: new Map(), lineup: null, swap: null, state: null, result: null, rematch: null, cancelReason: '',
      timers: {}, seq: 0, starter: 0, lastStarter, counted: null
    };
  }

  register(table) {
    this.tables.set(table.id, table);
    if (table.visibility !== 'bot') this.byCode.set(table.code, table.id);
    for (const p of this.humans(table)) this.byUser.set(p.uid, table.id);
  }

  isAt(table, uid) { return this.byUser.get(uid) === table.id; }
  detach(table, uid) { if (this.isAt(table, uid)) this.byUser.delete(uid); }
  clearGrace(uid) { clearTimeout(this.graceTimers.get(uid)); this.graceTimers.delete(uid); }

  /** Bitmiş masadan kalkar; bekleyen rövanş teklifi rakibe kapanmış görünür. */
  quit(table, uid) {
    if (table.rematch && !table.rematch.declined) { table.rematch.declined = uid; this.push(table); }
    this.detach(table, uid);
  }

  prizeFor(table) {
    if (table.practice) return 0;
    if (table.bot) return floorSafe(table.bet * table.bot.payout);
    return floorSafe((2 * table.bet * (100 - table.rakePct)) / 100);
  }

  /* ----------------------------- Para ----------------------------- */
  async stake(table, player) {
    if (table.practice || player.bot) return;
    player.stakeId = `${this.game}_${table.id}_${randomCode(6)}`; // odadan kalkıp yeniden oturan oyuncunun iki bahsi karışmasın
    await economy.placeStake({ uid: player.uid, amount: table.bet, game: this.game, ref: table.id, stakeId: player.stakeId });
    player.staked = true;
  }

  async settle(player, payout, outcome, { countWager = true, extra = {} } = {}) {
    if (!player.staked) return;
    await economy.settleReliably({ uid: player.uid, stakeId: player.stakeId, payout, outcome, game: this.game, countWager: countWager && outcome !== 'refund', extra }, this.closing ? { attempts: 2 } : {});
  }

  /** Maç seviyeye ve haftalık sıralamaya sayılır mı? Karar masa boyunca değişmez. */
  counts(table) {
    if (table.counted === null) table.counted = !!table.bot || this.countPair(table);
    return table.counted;
  }

  countPair(table) {
    const day = dayKey();
    const key = `${day}|${this.humans(table).map((p) => p.uid).sort().join('--')}`;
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
      status: table.status,
      cancelReason: table.cancelReason,
      seq: table.seq,
      startedAt: table.startedAt,
      waitUntil: table.status === 'waiting' ? table.waitUntil : 0,
      ...table.shape,
      bot: table.bot ? { tier: table.bot.tier, payout: table.bot.payout } : null,
      fill: this.fillView(table),
      lineup: table.lineup && { until: table.lineup.until, ready: [...table.lineup.ready] },
      swap: table.swap,
      players: table.players.map((p) => ({ ...lite(p), pos: p.pos, seat: p.seat, left: p.left, connected: !!p.bot || this.isConnected(p.uid), graceUntil: p.graceUntil })),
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
      outcome: mine ? mine.outcome : null, payout: mine ? mine.payout : 0, counted: mine ? mine.counted : false
    };
  }

  push(table) {
    table.seq += 1;
    for (const p of this.humans(table)) if (this.isAt(table, p.uid)) this.emitTo(p.uid, 'table', this.viewFor(table, p.uid));
  }

  /** Lobiden girilebilen odalar: açık, boş koltuğu olan ve sahibi çevrimiçi. */
  openTables() {
    return [...this.tables.values()].filter((t) => t.status === 'waiting' && t.visibility === 'public' && this.freeSeats(t).length && this.isConnected(t.players[0].uid));
  }

  /** Odaya girmeden önce gösterilen özet. */
  roomInfo(t) { return { bet: t.bet, prize: this.prizeFor(t), ...t.shape, seated: t.players.length, host: lite(t.players[0]) }; }

  lobby() {
    return this.openTables().sort((a, b) => b.createdAt - a.createdAt).slice(0, 60).map((t) => ({ id: t.id, ...this.roomInfo(t) }));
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
      const table = this.newTable({ visibility, bet, shape: this.shape(input) });
      const host = this.seatFrom(user, 0);
      table.players.push(host);
      await this.stake(table, host);
      this.register(table);
      this.checkPresence(table);
      this.armWait(table);
      let inviteError = null;
      if (inviteUid) {
        try { await this.sendInvite(table, uid, inviteUid); }
        catch (error) { inviteError = error.message || 'Davet gönderilemedi.'; }
      }
      this.touchLobby();
      this.push(table);
      return { table: this.viewFor(table, uid), inviteError };
    });
  }

  /** Oda bu süre içinde dolmazsa kapanır; masaya oturan her oyuncu süreyi baştan başlatır. */
  armWait(table) {
    this.clearRoomTimers(table);
    table.waitUntil = Date.now() + T.waitTtl;
    table.timers.wait = setTimeout(() => this.cancel(table, 'expired').catch((error) => this.log.error('Masa kapatılamadı', error)), T.waitTtl);
    table.timers.wait.unref?.();
  }

  /** Bekleme odasının sayaçlarını durdurur; kadro ve yer değiştirme isteği kapanır. */
  clearRoomTimers(table) {
    for (const k of ['wait', 'lineup', 'swap']) clearTimeout(table.timers[k]);
    table.lineup = null;
    table.swap = null;
  }

  findJoinable({ id, code } = {}) {
    let table = null;
    if (code) table = this.tables.get(this.byCode.get(cleanCode(code))) || null;
    else if (id) {
      table = this.tables.get(String(id)) || null;
      if (table && table.visibility !== 'public') table = null;
    }
    if (!table || table.visibility === 'bot') throw tableError(404, 'NOT_FOUND', 'Oda bulunamadı.');
    if (table.status !== 'waiting' || !this.freeSeats(table).length) throw tableError(409, 'CONFLICT', 'Bu oda doldu ya da kapandı.');
    return table;
  }

  async join(uid, input = {}) {
    this.ensureAvailable();
    return this.withUserLock(uid, async () => {
      this.assertFree(uid);
      const user = await this.profileFor(uid);
      if (await this.blocked(this.findJoinable(input), user)) throw tableError(403, 'FORBIDDEN', 'Bu odaya katılamazsın.');
      const table = this.findJoinable(input); // profiller okunurken son koltuk dolmuş olabilir
      this.approve(table, input);
      const guest = this.seatFrom(user, this.freeSeats(table)[0]);
      table.holds.set(uid, guest.pos);
      try { await this.stake(table, guest); } finally { table.holds.delete(uid); }
      if (table.status !== 'waiting') {
        await this.settle(guest, table.bet, 'refund');
        throw tableError(409, 'CONFLICT', 'Oda sen girerken kapandı. Bahsin iade edildi.');
      }
      table.players.push(guest);
      this.byUser.set(uid, table.id);
      const full = table.players.length === table.size;
      if (full && table.size === 2) this.start(table);
      else {
        if (full) this.openLineup(table); else this.armWait(table);
        if (!this.isConnected(uid)) this.onDisconnect(uid);
        this.touchLobby();
        this.push(table);
      }
      return { table: this.viewFor(table, uid) };
    });
  }

  /** Masada oturanlardan biriyle engel var mı? */
  async blocked(table, user) {
    for (const p of table.players.slice()) if (social.isBlockedBetween(user, await users.getUser(p.uid))) return true;
    return false;
  }

  /**
   * Aynı bahisli ve aynı kurallı açık odaya sokar. Böyle bir oda yoksa yalnızca puan hedefi farklı olan oda önerilir
   * (offer): oyuncu hedefi görüp onaylarsa join, istemezse alone: true ile yeniden çağrılır ve kendi odası açılır.
   */
  async quick(uid, input = {}) {
    this.ensureAvailable();
    const bet = this.validBet(input.bet);
    const shape = this.shape(input);
    const rooms = this.openTables().filter((t) => t.bet === bet).sort((a, b) => b.players.length - a.players.length || a.createdAt - b.createdAt);
    for (const t of rooms.filter((r) => Object.keys(shape).every((k) => r[k] === shape[k]))) {
      try {
        const res = await this.join(uid, { ...shape, id: t.id });
        return { ...res, matched: true };
      } catch (error) {
        if (!error.tableLevel) throw error;
      }
    }
    const near = input.alone ? [] : rooms.filter((r) => this.isNear(r, shape));
    if (near.length) {
      this.assertFree(uid);
      const user = await this.profileFor(uid);
      for (const t of near) if (!(await this.blocked(t, user)) && t.status === 'waiting' && this.freeSeats(t).length) return { offer: { id: t.id, ...this.roomInfo(t) } };
    }
    const res = await this.create(uid, { ...shape, bet, visibility: 'public' });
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
      const table = this.newTable({ visibility: 'bot', bet, shape: this.shape(input), practice, bot });
      const human = this.seatFrom(user, 0);
      table.players.push(human);
      this.seatBots(table, bot);
      await this.stake(table, human);
      this.register(table);
      this.start(table);
      return { table: this.viewFor(table, uid) };
    });
  }

  seatBots(table, bot) { for (const pos of this.freeSeats(table)) table.players.push(this.botSeat(table, pos, bot)); }

  /**
   * 4 kişilik odada boş koltuklara bot oturtulabilir mi? Bahisler iki durumda dengelidir: takımlarda eşit sayıda
   * oyuncu varsa oyuncular birbirine karşı oynar; bütün oyuncular aynı takımdaysa rakip evdir (house).
   */
  fillPlan(table) {
    if (table.status !== 'waiting' || table.size < 4 || table.lineup || !this.cfg().botEnabled) return null;
    const [a, b] = [0, 1].map((team) => table.players.filter((p) => teamOf(p) === team).length);
    if (a !== b && a && b) return null;
    return { house: a !== b, bot: configService.resolveBot(this.game, { playerLevel: Math.max(...table.players.map((p) => p.level)) }) };
  }

  /** Oda ekranına: botlarla başlanırsa kazananın alacağı tutar. */
  fillView(table) {
    const plan = this.fillPlan(table);
    return plan && { house: plan.house, prize: this.prizeFor({ ...table, bot: plan.house ? plan.bot : null }) };
  }

  fill(uid) {
    this.ensureAvailable();
    const t = this.activeTableOf(uid);
    if (t?.status !== 'waiting' || t.players[0].uid !== uid) throw fail(409, 'CONFLICT', 'Bunu yalnızca oda sahibi yapabilir.');
    if (t.holds.size) throw fail(409, 'CONFLICT', 'Bir oyuncu masaya oturuyor, birazdan tekrar dene.');
    const plan = this.fillPlan(t);
    if (!plan) throw fail(409, 'CONFLICT', 'Botlarla başlamak için takımlardaki oyuncu sayısı eşit olmalı ya da hepiniz aynı takımda oturmalısınız.');
    if (plan.house) t.bot = plan.bot;
    this.seatBots(t, plan.bot);
    this.start(t);
  }

  /* ----------------------------- Takım kurma (4 kişilik oda) ----------------------------- */
  waitingRoomOf(uid) {
    const t = this.activeTableOf(uid);
    if (t?.status !== 'waiting') throw fail(409, 'CONFLICT', 'Bekleyen bir odada değilsin.');
    return t;
  }

  /** Boş bir koltuğa geçer: takım böyle seçilir. */
  changeSeat(uid, input = {}) {
    const t = this.waitingRoomOf(uid);
    const pos = V.int(input.pos, { min: 0, max: t.size - 1, field: 'Koltuk' });
    if (!this.freeSeats(t).includes(pos)) throw fail(409, 'CONFLICT', 'Bu koltuk dolu.');
    this.playerOf(t, uid).pos = pos;
    if ([t.swap?.from, t.swap?.to].includes(uid)) this.closeSwap(t);
    this.push(t);
  }

  /** Karşı takımdaki oyuncuya yer değiştirme isteği gönderir. */
  askSwap(uid, input = {}) {
    const t = this.waitingRoomOf(uid);
    const target = this.playerOf(t, V.uid(input.targetUid));
    if (!target || teamOf(target) === teamOf(this.playerOf(t, uid))) throw fail(409, 'CONFLICT', 'Yalnızca karşı takımdaki bir oyuncuyla yer değiştirebilirsin.');
    if (t.swap) throw fail(409, 'CONFLICT', 'Yanıt bekleyen bir yer değiştirme isteği var.');
    if (!this.isConnected(target.uid)) throw fail(409, 'CONFLICT', `${target.username} şu an bağlı değil.`);
    if (!this.swapLimiter(uid)) throw fail(429, 'RATE_LIMITED', 'Çok sık istek gönderiyorsun. Birazdan tekrar dene.');
    t.swap = { from: uid, to: target.uid, until: Date.now() + T.swap };
    t.timers.swap = setTimeout(() => { this.closeSwap(t); this.push(t); }, T.swap);
    t.timers.swap.unref?.();
    this.push(t);
  }

  /** İsteği alan kabul ya da reddeder, gönderen geri çekebilir. Yerler değişince kadro süresi baştan başlar. */
  answerSwap(uid, input = {}) {
    const t = this.waitingRoomOf(uid);
    const { from, to } = t.swap || {};
    if (uid !== from && uid !== to) throw fail(409, 'CONFLICT', 'Bu isteğin süresi doldu.');
    this.closeSwap(t);
    if (uid === to && V.bool(input.accept)) {
      const [a, b] = [this.playerOf(t, from), this.playerOf(t, to)];
      [a.pos, b.pos] = [b.pos, a.pos];
      if (t.lineup) this.openLineup(t);
    } else if (uid === to) this.emitTo(from, 'notice', { tone: 'info', text: `${this.playerOf(t, to).username} yer değiştirmek istemedi.` });
    this.push(t);
  }

  closeSwap(table) {
    clearTimeout(table.timers.swap);
    table.swap = null;
  }

  /** Oda doldu: takımlar son kez gözden geçirilir. Herkes hazır olunca ya da süre dolunca oyun başlar. */
  openLineup(table) {
    this.clearRoomTimers(table);
    table.lineup = { until: Date.now() + T.lineup, ready: new Set() };
    table.timers.lineup = setTimeout(() => this.closeLineup(table).catch((error) => this.log.error('Kadro tamamlanamadı', error)), T.lineup);
    table.timers.lineup.unref?.();
  }

  /** Süre dolduğunda bağlantısı kopuk olan oyuncunun yeri boşalır; herkes buradaysa oyun başlar. */
  async closeLineup(table) {
    const gone = table.players.filter((p) => !this.isConnected(p.uid));
    if (!gone.length) { this.start(table); return; }
    for (const p of gone) {
      if (table.status !== 'waiting' || !table.players.includes(p)) continue;
      for (const x of table.players) if (x !== p) this.emitTo(x.uid, 'notice', { tone: 'info', text: `${p.username} bağlantısı koptuğu için odadan alındı.` });
      await this.standUp(table, p.uid, 'host_left');
    }
  }

  setReady(uid, input = {}) {
    const t = this.waitingRoomOf(uid);
    if (!t.lineup) throw fail(409, 'CONFLICT', 'Oda henüz dolmadı.');
    if (V.bool(input.ready)) t.lineup.ready.add(uid); else t.lineup.ready.delete(uid);
    if (t.players.every((p) => t.lineup.ready.has(p.uid))) this.start(t); else this.push(t);
  }

  /** Takım kurma olayları; 4 kişilik masası olan oyunlar bağlar. */
  registerTeams(socket, handler, uid) {
    const on = (event, fn) => socket.on(`${this.game}:${event}`, handler(async (d) => fn.call(this, uid, d)));
    on('seat', this.changeSeat);
    on('swap', this.askSwap);
    on('swapReply', this.answerSwap);
    on('ready', this.setReady);
    on('fill', this.fill);
  }

  start(table) {
    this.clearRoomTimers(table);
    table.status = 'playing';
    table.startedAt = Date.now();
    this.stats.started += 1;
    table.starter = table.lastStarter === null ? crypto.randomInt(table.size) : (table.lastStarter + 1) % table.size; // rövanşta sıradaki koltuk başlar
    const turnOf = (p) => (p.pos - table.starter + table.size) % table.size;
    this.setup(table, table.players.slice().sort((a, b) => turnOf(a) - turnOf(b)));
    // Kanca önce çalışır: ilk görünümde hamle süresi hazır olur
    try { this.onStart(table); } catch (error) { this.log.error('Oyun başlatma kancası hatası', error); }
    this.touchLobby();
    this.push(table);
    this.checkPresence(table);
  }

  async cancel(table, reason) {
    if (table.status !== 'waiting') return;
    table.status = 'cancelled';
    table.cancelReason = reason;
    table.endedAt = Date.now();
    this.clearRoomTimers(table);
    this.byCode.delete(table.code);
    this.touchLobby();
    for (const p of table.players) this.clearGrace(p.uid);
    await Promise.all(table.players.map((p) => this.settle(p, table.bet, 'refund')));
    this.push(table);
    for (const p of table.players) this.detach(table, p.uid);
    this.tables.delete(table.id);
  }

  /** Bekleme odasından kalkar, bahsi iade edilir. Oda sahibi kalkarsa oda sıradaki oyuncuya geçer; kimse kalmazsa kapanır. */
  async standUp(table, uid, reason) {
    if (table.players.length === 1) { await this.cancel(table, reason); return; }
    const p = this.playerOf(table, uid);
    const hosted = table.players[0] === p;
    table.players.splice(table.players.indexOf(p), 1);
    this.detach(table, uid);
    this.clearGrace(uid);
    if (table.lineup) this.armWait(table);
    else if ([table.swap?.from, table.swap?.to].includes(uid)) this.closeSwap(table);
    if (hosted) this.emitTo(table.players[0].uid, 'notice', { tone: 'info', text: 'Oda sahibi ayrıldı, oda artık senin.' });
    this.touchLobby();
    this.push(table);
    await this.settle(p, table.bet, 'refund');
  }

  async leave(uid) {
    const t = this.activeTableOf(uid);
    if (!t) return;
    if (t.status === 'waiting') { await this.standUp(t, uid, 'left'); return; }
    const done = t.status === 'playing' ? this.resign(uid) : null; // sonuç hemen işlenir, yalnızca para yazımı beklenir
    this.quit(t, uid);
    await done;
  }

  async resign(uid) {
    const t = this.activeTableOf(uid);
    if (!t || t.status !== 'playing') throw fail(409, 'CONFLICT', 'Devam eden bir oyunun yok.');
    await this.withdraw(t, uid, 'resign');
  }

  /** Oyuncu oyundan çekilir: ilk hamleler yapılmadıysa oyun iptal olur, yoksa oyuncu bahsini kaybeder. */
  async withdraw(table, uid, reason) {
    if (this.canAbort(table)) { await this.finish(table, { reason: 'aborted' }); return; }
    const p = this.playerOf(table, uid);
    if (!this.humans(table).some((x) => x !== p && teamOf(x) === teamOf(p))) { await this.finish(table, { winner: this.rivalsOf(table, p)[0].uid, reason }); return; }
    // Takımında başka oyuncu var: yerini bot alır, oyun sürer
    const outcome = { outcome: 'loss', payout: 0, counted: this.counts(table) };
    p.bot = configService.resolveBot(this.game, { playerLevel: p.level });
    p.left = true;
    p.graceUntil = 0;
    this.clearGrace(uid);
    this.detach(table, uid);
    const text = `${OUT_TEXT[reason]}. Yerini bot aldı, ${table.bet.toLocaleString('tr-TR')} MC bahsini kaybettin.`;
    if (this.isConnected(uid)) this.emitTo(uid, 'out', { text });
    else notifications.push(uid, { type: 'game', title: this.title, body: text }).catch((error) => this.log.warn('Ayrılma bildirimi gönderilemedi', error));
    this.onTakeover(table, p);
    this.push(table);
    await this.payOut(table, p, outcome, reason);
  }

  sendInvite(table, uid, targetUid) {
    return social.sendInvite(uid, { targetUid, game: this.game, title: this.title, roomCode: table.code, bet: table.bet, detail: this.inviteDetail(table) });
  }

  async invite(uid, input = {}) {
    const t = this.activeTableOf(uid);
    if (t?.status !== 'waiting') throw fail(409, 'CONFLICT', 'Davet göndermek için açık bir odan olmalı.');
    await this.sendInvite(t, uid, V.uid(input.targetUid));
  }

  peek(input = {}) {
    const t = this.tables.get(this.byCode.get(cleanCode(input.code)));
    if (!t) throw fail(404, 'NOT_FOUND', 'Bu kodla bir oda bulunamadı.');
    return { status: t.status, ...this.roomInfo(t) };
  }

  emote(uid, input = {}) {
    const t = this.activeTableOf(uid);
    if (!t || (t.status !== 'playing' && t.status !== 'finished')) throw fail(409, 'CONFLICT', 'Masada değilsin.');
    const idx = V.int(input.id, { min: 0, max: EMOTES.length - 1, field: 'Mesaj' });
    if (!this.emoteLimiter(uid)) throw fail(429, 'RATE_LIMITED', 'Biraz yavaşla.');
    const say = (from, id) => { for (const p of this.humans(t)) if (this.isAt(t, p.uid)) this.emitTo(p.uid, 'emote', { from, id, text: EMOTES[id] }); };
    say(uid, idx);
    const bots = t.players.filter((p) => p.bot && !p.left);
    const reply = { 0: 0, 1: 1, 4: 6, 5: 5, 6: 0 }[idx];
    if (bots.length && reply !== undefined && Math.random() < 0.7) {
      const bot = bots[crypto.randomInt(bots.length)];
      setTimeout(() => say(bot.uid, reply), 900 + Math.random() * 900).unref?.();
    }
  }

  async rematch(uid) {
    const t = this.activeTableOf(uid);
    if (!t || t.status !== 'finished' || !t.rematch || t.rematch.declined || Date.now() > t.rematch.until) throw fail(409, 'CONFLICT', 'Rövanş için süre doldu.');
    const humans = this.humans(t);
    t.rematch.requested.add(uid);
    if (t.rematch.starting || !humans.every((p) => t.rematch.requested.has(p.uid))) { this.push(t); return { waiting: true }; }
    t.rematch.starting = true;
    const next = this.newTable({ visibility: 'private', bet: t.bet, shape: t.shape, bot: t.bot, lastStarter: t.starter });
    let broke = '';
    try {
      this.ensureAvailable();
      this.shape(t.shape); // masa boyu bu arada yönetimden kapatıldıysa rövanş başlamaz
      if (humans.length < t.size && !this.cfg().botEnabled) throw fail(403, 'FORBIDDEN', 'Bota karşı bahisli oyun şu an kapalı.');
      for (const p of t.players) next.players.push(p.bot ? this.botSeat(next, p.pos, p.bot) : this.seatFrom(await this.profileFor(p.uid), p.pos));
      for (const p of next.players) await this.stake(next, p).catch((error) => { if (error.code === 'INSUFFICIENT_BALANCE') broke = p.uid; throw error; });
      // Bahisler yazılırken masadan kalkan ya da başka oda açan varsa rövanş başlamaz
      if (t.rematch.declined || !humans.every((p) => this.isAt(t, p.uid))) throw fail(409, 'CONFLICT', 'Masadan kalkan oyuncu olduğu için rövanş başlamadı.');
    } catch (error) {
      if (!error.status) this.log.error('Rövanş başlatılamadı', error);
      await Promise.all(next.players.map((p) => this.settle(p, next.bet, 'refund')));
      t.rematch.declined = t.rematch.declined || 'system';
      this.push(t);
      const reason = (viewer) => (broke ? `${broke === viewer ? 'Bakiyen' : 'Bir oyuncunun bakiyesi'} yetmediği için rövanş başlamadı.` : ['CONFLICT', 'MAINTENANCE', 'FORBIDDEN'].includes(error.code) ? error.message : 'Rövanş başlatılamadı.');
      for (const p of humans) if (p.uid !== uid && this.isAt(t, p.uid)) this.emitTo(p.uid, 'notice', { tone: 'warn', text: reason(p.uid) });
      throw fail(409, 'CONFLICT', reason(uid)); // isteği gönderen oyuncu nedeni bu yanıtta görür
    }
    clearTimeout(t.timers.purge);
    this.tables.delete(t.id);
    this.byCode.delete(t.code);
    this.register(next);
    this.start(next);
    return { table: this.viewFor(next, uid) };
  }

  /* ----------------------------- Bitiş ----------------------------- */
  /** Bir oyuncunun bahsini sonuçlandırır; salon ve bot istatistiklerine, büyük kazançta ana sayfa akışına işler. */
  async payOut(table, p, { outcome, payout, counted }, reason) {
    const aborted = outcome === 'refund' || outcome === 'aborted';
    if (table.bot) botStats.record(this.game, table.bot.tier, { result: aborted ? 'aborted' : outcome, bet: table.bet, payout, practice: table.practice });
    if (table.practice) return;
    if (!aborted) { this.stats.wagered += table.bet; this.stats.paid += payout; }
    await this.settle(p, payout, outcome, { countWager: counted, extra: { opponent: this.rivalsOf(table, p).map((x) => x.username).join(' ve '), note: this.reasonLabel(reason) } });
    if (outcome === 'win') feed.tableWin({ game: this.game, uid: p.uid, payout, rival: table.bot ? `${table.bot.label} Bot` : 'oyuncu' });
  }

  /** Oyunu bitirir, bahisleri sonuçlandırır. winner: kazanan takımdan bir uid (yoksa null), reason: reasonLabel anahtarı. */
  async finish(table, { winner = null, draw = false, reason }) {
    if (table.status !== 'playing') return;
    const humans = this.humans(table);
    try { this.freeze(table); } catch (error) { this.log.warn('Oyun durumu dondurulamadı', error); }
    table.status = 'finished';
    table.endedAt = Date.now();
    this.clearGameTimers(table);
    for (const p of humans) { this.clearGrace(p.uid); p.graceUntil = 0; }
    const aborted = ABORT_REASONS.has(reason);
    const counted = !aborted && !table.practice && this.counts(table);
    const prize = this.prizeFor(table);
    const winners = winner ? teamOf(this.playerOf(table, winner)) : null;
    const outcomes = {};
    for (const p of humans) {
      const outcome = aborted ? (table.practice ? 'aborted' : 'refund') : draw ? 'draw' : teamOf(p) === winners ? 'win' : 'loss';
      const payout = table.practice || outcome === 'loss' ? 0 : outcome === 'win' ? prize : table.bet;
      outcomes[p.uid] = { outcome, payout, counted };
    }
    table.result = { winner: aborted ? null : winner, draw: !aborted && draw, reason, aborted, outcomes };
    this.push(table);
    if (aborted) this.stats.aborted += 1; else this.stats.finished += 1;
    await Promise.all(humans.map((p) => this.payOut(table, p, outcomes[p.uid], reason)));
    if (!aborted && humans.length > 1 && !table.players.some((p) => p.left) && humans.every((p) => this.isAt(table, p.uid) && this.isConnected(p.uid))) {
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

  /** Bahis yazılırken bağlantısı kopan oyuncunun bekleme süresini başlatır. */
  checkPresence(table) { for (const p of this.humans(table)) if (!this.isConnected(p.uid)) this.onDisconnect(p.uid); }

  onDisconnect(uid) {
    const t = this.activeTableOf(uid);
    if (!t) return;
    this.clearGrace(uid);
    if (t.status === 'waiting' || t.status === 'playing') {
      const wait = t.status === 'waiting' ? T.waitGrace : T.playGrace;
      this.playerOf(t, uid).graceUntil = Date.now() + wait;
      const timer = setTimeout(() => {
        this.graceTimers.delete(uid);
        if (this.isConnected(uid) || !this.isAt(t, uid)) return;
        const done = t.status === 'waiting' ? this.standUp(t, uid, 'host_left') : t.status === 'playing' ? this.withdraw(t, uid, 'abandon') : null;
        done?.catch((error) => this.log.error('Kopan oyuncu masadan alınamadı', error));
      }, wait);
      timer.unref?.();
      this.graceTimers.set(uid, timer);
      if (t.status === 'waiting') {
        t.lineup?.ready.delete(uid);
        if ([t.swap?.from, t.swap?.to].includes(uid)) this.closeSwap(t);
        this.touchLobby();
      }
      this.push(t);
    } else if (t.rematch && !t.rematch.declined) {
      t.rematch.declined = uid;
      this.push(t);
    }
  }

  onReconnect(uid) {
    this.clearGrace(uid);
    const t = this.activeTableOf(uid);
    if (!t) return;
    this.playerOf(t, uid).graceUntil = 0;
    if (t.status === 'waiting') this.touchLobby();
    if (t.status === 'waiting' || t.status === 'playing') this.push(t);
  }

  /* ----------------------------- Admin ----------------------------- */
  adminList() {
    return [...this.tables.values()].map((t) => ({
      id: t.id, code: t.visibility === 'bot' ? null : t.code, status: t.status, visibility: t.visibility, bet: t.bet, practice: t.practice, ...t.shape,
      players: t.players.map((p) => ({ ...lite(p), connected: !!p.bot || this.isConnected(p.uid) })),
      createdAt: t.createdAt, startedAt: t.startedAt,
      detail: t.result ? this.reasonLabel(t.result.reason) : t.state ? this.progress(t) : ''
    })).sort((a, b) => (b.startedAt || b.createdAt) - (a.startedAt || a.createdAt));
  }

  adminStats() {
    return { ...this.stats, live: this.live() };
  }

  async adminClose(id) {
    const t = this.tables.get(String(id));
    if (!t) throw fail(404, 'NOT_FOUND', 'Oda bulunamadı.');
    if (t.status === 'waiting') { await this.cancel(t, 'admin'); return; } // oda ekranı nedeni kendisi gösterir
    if (t.status !== 'playing') { this.purge(t); return; }
    await this.finish(t, { reason: 'admin' });
    for (const p of this.humans(t)) this.emitTo(p.uid, 'notice', { tone: 'warn', text: `Oda yönetici tarafından kapatıldı.${t.practice ? '' : ' Bahsin iade edildi.'}` });
  }

  /** Bakım açıldığında bekleyen masaları kapatır; süren oyunlar bitmeye bırakılır. */
  async closeWaiting() {
    const list = [...this.tables.values()].filter((t) => t.status === 'waiting');
    await Promise.allSettled(list.map((t) => this.cancel(t, 'maintenance')));
  }

  async shutdown() {
    this.closing = true;
    const tasks = [];
    for (const t of this.tables.values()) {
      if (t.status === 'waiting') tasks.push(this.cancel(t, 'server'));
      else if (t.status === 'playing') {
        for (const p of this.humans(t)) this.emitTo(p.uid, 'notice', { tone: 'warn', text: `Sunucu bakıma alınıyor. Oyunun iptal edildi${t.practice ? '' : ' ve bahsin iade edildi'}.` });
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
    realtime.onConnection((socket, handler) => {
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
      this.registerSocket(socket, handler, uid);
      socket.on('disconnect', () => { if (uid && tracked) this.socketLeft(uid, socket.id); });
    });
    liveStats.register(g, () => this.live());
    configService.on('change', (next, prev) => {
      if (this.available(prev) && !this.available(next)) this.closeWaiting().catch((error) => this.log.error('Bekleyen masalar kapatılamadı', error));
    });
  }
}

module.exports = { TableManager, TIMINGS: T };
