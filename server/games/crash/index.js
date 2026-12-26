'use strict';
/**
 * CRASH — sunucu otoriteli tur motoru.
 *
 * Tur akışı: betting (geri sayım) → running (çarpan yükselir) → crashed (sonuç) → betting …
 * Çarpan formülü: m(t) = e^(0.00006 · hız · t_ms). Patlama noktası tur başlamadan sunucuda belirlenir ve gizli tutulur.
 *
 * Çarpan kontrolü (admin):
 *   - "edge" modu: kasa avantajı (%) ile matematiksel dağılım  P(çarpan ≥ x) = (1 − avantaj) / x
 *   - "table" modu: ağırlıklı aralık tablosu
 *   - Elle kuyruk: sıradaki turların patlama noktaları tek tek belirlenebilir
 *   - Turu hemen bitir / sonraki turdan sonra duraklat / devam ettir
 * Maksimum çarpan (varsayılan 100x) aşılamaz; tur maksimuma ulaşırsa açık bahisler o çarpandan otomatik kapatılır.
 */
const crypto = require('crypto');
const express = require('express');
const { fail } = require('../../lib/errors');
const V = require('../../lib/validate');
const { floorSafe, floor2 } = require('../../lib/money');
const log = require('../../lib/logger').child('crash');
const fb = require('../../config/firebase');
const economy = require('../../services/economy');
const feed = require('../../services/feed');
const users = require('../../services/users');
const { configService } = require('../../services/configService');
const liveStats = require('../../realtime/liveStats');
const realtime = require('../../realtime/socket');

const GROWTH = 0.00006;
const CRASHED_HOLD_MS = 3200;
const BET_CLOSE_EARLY_MS = 250;
const HISTORY_MAX = 50;

const st = {
  io: null,
  phase: 'idle',
  round: null,
  history: [],
  timers: { next: null, crash: null, tick: null, auto: new Map() },
  pauseRequested: false,
  paused: false,
  stats: { rounds: 0, wagered: 0, paid: 0, bets: 0, since: Date.now() },
  playersEmitTimer: null,
  lastPlayersEmit: 0
};

const cfg = () => configService.get().games.crash;
const now = () => Date.now();
const round2 = floor2;
const multAt = (elapsedMs, speed) => Math.exp(GROWTH * speed * Math.max(0, elapsedMs));
const timeFor = (m, speed) => Math.log(Math.max(1, m)) / (GROWTH * speed);
const rand01 = () => crypto.randomBytes(6).readUIntBE(0, 6) / 2 ** 48; // [0, 1)

/* ------------------------------ Patlama noktası ------------------------------ */
function pickFromEdge(edgePct, max) {
  const e = Math.min(0.99, Math.max(0, edgePct / 100));
  const r = rand01();
  const raw = (1 - e) / (1 - r);
  const point = raw < 1 ? 1 : round2(raw);
  return Math.min(point, max);
}

function pickFromTable(rows, max) {
  const valid = rows.filter((r) => r.weight > 0);
  const total = valid.reduce((s, r) => s + r.weight, 0);
  let roll = rand01() * total;
  let row = valid[valid.length - 1];
  for (const r of valid) { roll -= r.weight; if (roll < 0) { row = r; break; } }
  const point = row.min + rand01() * (row.max - row.min);
  return Math.min(max, Math.max(1, round2(point)));
}

async function nextCrashPoint() {
  if (Array.isArray(cfg().queue) && cfg().queue.length) {
    let first = null;
    try {
      await configService.update((cur) => {
        const queue = cur.games.crash.queue;
        if (!queue.length) return null;
        first = queue[0];
        return { games: { crash: { queue: queue.slice(1) } } };
      }, { uid: 'crash-engine' });
    } catch (error) { log.error('Kuyruk güncellenemedi', error); }
    if (first !== null) return { point: Math.min(cfg().maxMultiplier, Math.max(1, round2(first))), source: 'manual' };
  }
  const c = cfg();
  const max = c.maxMultiplier;
  if (c.mode === 'table') return { point: pickFromTable(c.riskTable, max), source: 'table' };
  return { point: pickFromEdge(c.houseEdge, max), source: 'edge' };
}

/* ------------------------------ Yayın yardımcıları ------------------------------ */
const room = () => (st.io ? st.io.to('crash') : null);

function publicBet(b) {
  return { uid: b.uid, username: b.username, avatar: b.avatar, frame: b.frame, level: b.level, slot: b.slot, amount: b.amount, status: b.status === 'pending' ? 'active' : b.status, cashedAt: b.cashedAt || 0, payout: b.payout || 0 };
}

function playersPayload() {
  const bets = st.round ? [...st.round.bets.values()].filter((b) => b.status !== 'refunded' && b.status !== 'failed') : [];
  const list = bets.map(publicBet).sort((a, b) => (b.cashedAt ? 1 : 0) - (a.cashedAt ? 1 : 0) || b.amount - a.amount);
  return {
    roundId: st.round?.id || '',
    players: list.slice(0, 80),
    playersCount: new Set(bets.map((b) => b.uid)).size,
    totals: { bets: bets.length, amount: bets.reduce((s, b) => s + b.amount, 0), paid: bets.reduce((s, b) => s + (b.payout || 0), 0) }
  };
}

function emitPlayers(force = false) {
  const r = room();
  if (!r) return;
  const send = () => { st.lastPlayersEmit = now(); st.playersEmitTimer = null; r.emit('crash:players', playersPayload()); };
  if (force) { clearTimeout(st.playersEmitTimer); send(); return; }
  if (st.playersEmitTimer) return;
  const wait = Math.max(0, 200 - (now() - st.lastPlayersEmit));
  st.playersEmitTimer = setTimeout(send, wait);
}

function publicState(uid = '') {
  const c = cfg();
  const r = st.round;
  const mine = uid && r ? [...r.bets.values()].filter((b) => b.uid === uid && b.status !== 'refunded' && b.status !== 'failed').map((b) => ({ ...publicBet(b), autoCashout: b.autoCashout })) : [];
  return {
    phase: st.phase,
    roundId: r?.id || '',
    countdownEndsAt: r?.countdownEndsAt || 0,
    countdownMs: r?.countdownMs || c.countdownSec * 1000,
    startedAt: r?.startedAt || 0,
    crashPoint: st.phase === 'crashed' ? r?.crashPoint : null,
    capped: st.phase === 'crashed' ? !!r?.capped : false,
    speed: r?.speed || c.speed,
    maxMultiplier: c.maxMultiplier,
    serverTime: now(),
    limits: { minBet: c.minBet, maxBet: c.maxBet, maxWinPerBet: c.maxWinPerBet },
    history: st.history.slice(0, 30).map((h) => ({ roundId: h.roundId, point: h.point, capped: h.capped })),
    ...playersPayload(),
    myBets: mine
  };
}

/* ------------------------------ Tur döngüsü ------------------------------ */
function clearTimers() {
  clearTimeout(st.timers.next); clearTimeout(st.timers.crash); clearInterval(st.timers.tick);
  for (const t of st.timers.auto.values()) clearTimeout(t);
  st.timers.auto.clear();
}

function gameAvailable() {
  const c = configService.get();
  return c.games.crash.enabled && !c.maintenance.games.crash && !c.maintenance.site;
}

async function startBetting() {
  clearTimers();
  if (st.pauseRequested || !gameAvailable()) {
    st.phase = 'paused'; st.paused = true; st.pauseRequested = false; st.round = null;
    room()?.emit('crash:paused', { serverTime: now() });
    realtime.emitToAdmins('crash:admin', adminState());
    return;
  }
  st.paused = false;
  const c = cfg();
  const { point, source } = await nextCrashPoint();
  st.round = {
    id: `cr${now().toString(36)}${crypto.randomBytes(3).toString('hex')}`,
    crashPoint: point,
    capped: point >= c.maxMultiplier,
    source,
    speed: c.speed,
    maxMultiplier: c.maxMultiplier,
    countdownMs: c.countdownSec * 1000,
    countdownEndsAt: now() + c.countdownSec * 1000,
    startedAt: 0,
    crashedAt: 0,
    bets: new Map()
  };
  st.phase = 'betting';
  room()?.emit('crash:round', { roundId: st.round.id, countdownEndsAt: st.round.countdownEndsAt, countdownMs: st.round.countdownMs, serverTime: now(), maxMultiplier: c.maxMultiplier, limits: { minBet: c.minBet, maxBet: c.maxBet, maxWinPerBet: c.maxWinPerBet } });
  emitPlayers(true);
  st.timers.next = setTimeout(startRunning, c.countdownSec * 1000);
  realtime.emitToAdmins('crash:admin', adminState());
}

function startRunning() {
  const r = st.round;
  if (!r || st.phase !== 'betting') return;
  st.phase = 'running';
  r.startedAt = now();
  const crashDelay = timeFor(r.crashPoint, r.speed);
  // otomatik çıkışlar ve bahis başı maksimum kazanç sınırı
  const maxWin = cfg().maxWinPerBet;
  for (const bet of r.bets.values()) {
    if (bet.status !== 'active') continue;
    let target = bet.autoCashout || 0;
    const capTarget = Math.max(1.01, round2(maxWin / bet.amount));
    bet.capTarget = capTarget;
    if (!target || capTarget < target) target = capTarget;
    // Hedef, patlama noktasına eşitse çıkış geçerlidir: P(çarpan ≥ x) = (1 − avantaj) / x dağılımıyla birebir uyumlu
    if (target && target <= r.crashPoint) {
      const t = setTimeout(() => cashoutBet(bet, target, 'auto'), timeFor(target, r.speed));
      st.timers.auto.set(bet.key, t);
    }
  }
  room()?.emit('crash:start', { roundId: r.id, startedAt: r.startedAt, speed: r.speed, serverTime: now() });
  st.timers.crash = setTimeout(() => crash(), crashDelay);
  st.timers.tick = setInterval(() => {
    if (st.phase !== 'running') return;
    room()?.emit('crash:tick', { roundId: r.id, m: round2(Math.min(r.crashPoint, multAt(now() - r.startedAt, r.speed))), serverTime: now() });
  }, 1000);
  realtime.emitToAdmins('crash:admin', adminState());
}

async function crash({ forced = false } = {}) {
  const r = st.round;
  if (!r || st.phase !== 'running') return;
  clearTimeout(st.timers.crash); clearInterval(st.timers.tick);
  for (const t of st.timers.auto.values()) clearTimeout(t);
  st.timers.auto.clear();
  if (forced) { r.crashPoint = Math.max(1, round2(Math.min(r.crashPoint, multAt(now() - r.startedAt, r.speed)))); r.capped = false; }
  st.phase = 'crashed';
  r.crashedAt = now();
  const settle = [];
  for (const bet of r.bets.values()) {
    if (bet.status === 'active') {
      if (r.capped) { cashoutBet(bet, r.crashPoint, 'max'); continue; }
      bet.status = 'lost';
      bet.payout = 0;
      countBet(bet);
      settle.push(bet);
    } else if (bet.status === 'pending') bet.lateRefund = true;
  }
  st.history.unshift({ roundId: r.id, point: r.crashPoint, capped: r.capped, at: r.crashedAt, source: r.source, bets: r.bets.size });
  if (st.history.length > HISTORY_MAX) st.history.length = HISTORY_MAX;
  room()?.emit('crash:crash', { roundId: r.id, point: r.crashPoint, capped: r.capped, at: r.crashedAt, serverTime: now() });
  emitPlayers(true);
  st.timers.next = setTimeout(startBetting, CRASHED_HOLD_MS);
  // kayıpları toplu sonuçlandır
  st.stats.rounds += 1;
  for (let i = 0; i < settle.length; i += 10) {
    await Promise.all(settle.slice(i, i + 10).map((bet) => settleWithRetry(bet, 0, 'loss')));
  }
  realtime.emitToAdmins('crash:admin', adminState());
}

/* ------------------------------ Bahis işlemleri ------------------------------ */
async function settleWithRetry(bet, payout, outcome, attempt = 0) {
  try {
    const res = await economy.settleStake({ uid: bet.uid, stakeId: bet.stakeId, payout, outcome, game: 'crash', countWager: outcome !== 'refund', extra: outcome === 'win' ? { multiplier: bet.cashedAt } : {} });
    bet.settled = true;
    return res;
  } catch (error) {
    if (attempt < 4) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      return settleWithRetry(bet, payout, outcome, attempt + 1);
    }
    log.error('Crash sonuçlandırma başarısız (açılışta iade edilecek)', { uid: bet.uid, stakeId: bet.stakeId, outcome, error });
    return null;
  }
}

/** Kasa toplamları bahis sonuçlanınca işlenir: tur sürerken de oran ve kasa neti doğru kalır, iptal edilen bahis sayılmaz. */
function countBet(bet) {
  st.stats.bets += 1;
  st.stats.wagered += bet.amount;
  st.stats.paid += bet.payout;
}

function cashoutBet(bet, multiplier, mode) {
  const r = st.round;
  if (!r || bet.roundId !== r.id || bet.status !== 'active') return null;
  const m = round2(multiplier);
  bet.status = 'cashed';
  bet.cashedAt = m;
  bet.payout = floorSafe(bet.amount * m);
  bet.cashMode = mode;
  clearTimeout(st.timers.auto.get(bet.key));
  st.timers.auto.delete(bet.key);
  countBet(bet);
  room()?.emit('crash:cashout', { roundId: r.id, uid: bet.uid, username: bet.username, slot: bet.slot, multiplier: m, payout: bet.payout, mode });
  emitPlayers();
  settleWithRetry(bet, bet.payout, 'win').then((res) => {
    if (res && !res.duplicate) {
      realtime.emitToUser(bet.uid, 'crash:won', { roundId: r.id, slot: bet.slot, multiplier: m, payout: bet.payout, balance: res.balance, mode });
      feed.crashCashout({ uid: bet.uid, multiplier: m, payout: bet.payout });
    }
  });
  return bet;
}

async function placeBet(uid, input) {
  if (!gameAvailable()) throw fail(403, 'MAINTENANCE', 'Crash şu an kapalı.');
  const r = st.round;
  if (!r || st.phase !== 'betting' || now() > r.countdownEndsAt - BET_CLOSE_EARLY_MS) throw fail(409, 'CONFLICT', 'Bahis süresi doldu. Sonraki turu bekle.');
  const c = cfg();
  const slot = V.oneOf(Number(input.slot), [1, 2], { field: 'Bahis paneli' });
  const amount = V.int(input.amount, { min: c.minBet, max: c.maxBet, field: 'Bahis', code: 'BET_INVALID' });
  let autoCashout = 0;
  if (input.autoCashout !== undefined && input.autoCashout !== null && input.autoCashout !== '' && Number(input.autoCashout) !== 0) {
    autoCashout = V.num(input.autoCashout, { min: 1.01, max: c.maxMultiplier, field: 'Otomatik çıkış' });
  }
  const key = `${uid}:${slot}`;
  if (r.bets.has(key)) throw fail(409, 'CONFLICT', 'Bu panelde zaten bahsin var.');
  const user = await users.getUser(uid);
  if (!user) throw fail(403, 'PROFILE_REQUIRED');
  if (users.isBanned(user)) throw fail(403, 'ACCOUNT_BANNED');
  const lite = users.publicProfile(user);
  const bet = { key, roundId: r.id, uid, slot, amount, autoCashout, username: lite.username, avatar: lite.avatar, frame: lite.frame, level: lite.level, stakeId: `crash_${r.id}_${uid}_${slot}_${crypto.randomBytes(3).toString('hex')}`, status: 'pending', placedAt: now(), payout: 0 };
  r.bets.set(key, bet);
  let res;
  try {
    res = await economy.placeStake({ uid, amount, game: 'crash', ref: r.id, stakeId: bet.stakeId });
  } catch (error) {
    r.bets.delete(key);
    throw error;
  }
  if (bet.lateRefund || st.round !== r || st.phase !== 'betting') {
    // tur, emanet yazılırken başladı: bahsi iade et
    bet.status = 'refunded';
    r.bets.delete(key);
    await settleWithRetry(bet, amount, 'refund');
    throw fail(409, 'CONFLICT', 'Tur başladığı için bahsin iade edildi. Sonraki tura tekrar dene.');
  }
  bet.status = 'active';
  emitPlayers();
  return { bet: { ...publicBet(bet), autoCashout }, balance: res.balance };
}

async function cancelBet(uid, input) {
  const r = st.round;
  const slot = Number(input.slot);
  const bet = r && r.bets.get(`${uid}:${slot}`);
  if (!bet) throw fail(404, 'NOT_FOUND', 'İptal edilecek bahis bulunamadı.');
  if (st.phase !== 'betting' || bet.status !== 'active') throw fail(409, 'CONFLICT', 'Tur başladıktan sonra bahis iptal edilemez.');
  bet.status = 'refunded';
  r.bets.delete(bet.key);
  const res = await settleWithRetry(bet, bet.amount, 'refund');
  emitPlayers();
  return { balance: res?.balance };
}

function cashout(uid, input) {
  const r = st.round;
  if (!r || st.phase !== 'running') throw fail(409, 'CONFLICT', 'Şu an çıkış alınamaz.');
  const slot = Number(input.slot);
  const bet = r.bets.get(`${uid}:${slot}`);
  if (!bet || bet.status !== 'active') throw fail(409, 'CONFLICT', bet?.status === 'cashed' ? 'Bu bahiste zaten çıkış aldın.' : 'Aktif bahsin yok.');
  const live = round2(multAt(now() - r.startedAt, r.speed));
  if (live >= r.crashPoint) throw fail(409, 'CONFLICT', 'Geç kaldın, tur patladı.');
  const m = Math.min(live, bet.capTarget || live); // bahis başı en yüksek kazanç sınırı elle çıkışta da geçerlidir
  const cashed = cashoutBet(bet, Math.max(1, m), 'manual');
  return { multiplier: cashed.cashedAt, payout: cashed.payout };
}

/* ------------------------------ Admin ------------------------------ */
function adminState() {
  const c = cfg();
  const r = st.round;
  const rtp = st.stats.wagered ? Math.round((st.stats.paid / st.stats.wagered) * 10000) / 100 : 0;
  return {
    phase: st.phase,
    paused: st.paused,
    pauseRequested: st.pauseRequested,
    round: r ? { id: r.id, crashPoint: r.crashPoint, capped: r.capped, source: r.source, countdownEndsAt: r.countdownEndsAt, countdownMs: r.countdownMs, startedAt: r.startedAt, speed: r.speed, currentMultiplier: st.phase === 'running' ? round2(multAt(now() - r.startedAt, r.speed)) : null } : null,
    bets: r ? [...r.bets.values()].map((b) => ({ ...publicBet(b), autoCashout: b.autoCashout })) : [],
    queue: c.queue,
    mode: c.mode,
    houseEdge: c.houseEdge,
    maxMultiplier: c.maxMultiplier,
    stats: { ...st.stats, houseProfit: st.stats.wagered - st.stats.paid, rtpPct: rtp },
    history: st.history.slice(0, 50),
    serverTime: now()
  };
}

function forceCrashNow() {
  if (st.phase !== 'running') throw fail(409, 'CONFLICT', 'Yalnızca devam eden tur bitirilebilir.');
  crash({ forced: true });
  return adminState();
}

function setNextPoint(point) {
  const c = cfg();
  const p = V.num(point, { min: 1, max: c.maxMultiplier, field: 'Çarpan' });
  if (st.phase === 'betting' && st.round) {
    st.round.crashPoint = round2(p);
    st.round.capped = st.round.crashPoint >= c.maxMultiplier;
    st.round.source = 'manual-live';
    return { appliedTo: st.round.id, state: adminState() };
  }
  return null;
}

function pause() { st.pauseRequested = true; if (st.phase === 'idle') st.paused = true; return adminState(); }
function resume() {
  if (!gameAvailable()) throw fail(409, 'CONFLICT', 'Crash şu an kapalı ya da bakımda. Önce oyunu aç, sonra devam ettir.');
  st.pauseRequested = false;
  if (st.phase === 'paused' || st.phase === 'idle') startBetting();
  return adminState();
}

/** Belirli bir mod/avantaj için simülasyon: admin "beklenen dağılımı" görsün. */
function simulate({ mode, houseEdge, riskTable, maxMultiplier, rounds = 20000 }) {
  const max = Number(maxMultiplier) || cfg().maxMultiplier;
  const n = Math.min(100000, Math.max(1000, Math.trunc(rounds)));
  const buckets = { '1.00': 0, '1.01-1.99': 0, '2-4.99': 0, '5-9.99': 0, '10-49.99': 0, '50-99.99': 0, [`${max}+`]: 0 };
  let sum2 = 0;
  for (let i = 0; i < n; i += 1) {
    const p = mode === 'table' ? pickFromTable(riskTable || cfg().riskTable, max) : pickFromEdge(Number(houseEdge ?? cfg().houseEdge), max);
    if (p >= 2) sum2 += 1;
    if (p >= max) buckets[`${max}+`] += 1;
    else if (p === 1) buckets['1.00'] += 1;
    else if (p < 2) buckets['1.01-1.99'] += 1;
    else if (p < 5) buckets['2-4.99'] += 1;
    else if (p < 10) buckets['5-9.99'] += 1;
    else if (p < 50) buckets['10-49.99'] += 1;
    else buckets['50-99.99'] += 1;
  }
  const pct = (v) => Math.round((v / n) * 10000) / 100;
  return { rounds: n, distributionPct: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, pct(v)])), rtpAt2xPct: Math.round((sum2 / n) * 2 * 10000) / 100 };
}

/* ------------------------------ Kalıcı istatistik ------------------------------ */
async function loadStats() {
  const s = fb.get();
  if (!s.db) return;
  try {
    const snap = await s.db.collection('config').doc('crashStats').get();
    if (snap.exists) {
      const d = snap.data();
      st.stats = { rounds: Number(d.rounds || 0), wagered: Number(d.wagered || 0), paid: Number(d.paid || 0), bets: Number(d.bets || 0), since: Number(d.since || Date.now()) };
      st.history = Array.isArray(d.history) ? d.history.slice(0, HISTORY_MAX) : [];
    }
  } catch (error) { log.warn('Crash istatistikleri yüklenemedi', error); }
}
async function saveStats() {
  if (!fb.dbReady()) return;
  const s = fb.get();
  if (!s.db) return;
  try { await s.db.collection('config').doc('crashStats').set({ ...st.stats, history: st.history.slice(0, HISTORY_MAX), updatedAt: Date.now() }); } catch (error) { log.warn('Crash istatistikleri yazılamadı', error); }
}
function resetStats() { st.stats = { rounds: 0, wagered: 0, paid: 0, bets: 0, since: Date.now() }; saveStats(); return adminState(); }

/* ------------------------------ Kurulum ------------------------------ */
const router = express.Router();
router.get('/state', (_req, res) => res.json({ ok: true, state: publicState() }));

let statsTimer = null;
async function init(io, { dbReady = true } = {}) {
  st.io = io;
  if (dbReady) await loadStats();
  realtime.onConnection((socket, _io, { handler }) => {
    socket.on('crash:subscribe', handler(async () => { socket.join('crash'); return { state: publicState(socket.data.uid || '') }; }, { auth: false }));
    socket.on('crash:unsubscribe', () => socket.leave('crash'));
    socket.on('crash:bet', handler(async (data) => placeBet(socket.data.uid, data)));
    socket.on('crash:cancel', handler(async (data) => cancelBet(socket.data.uid, data)));
    socket.on('crash:cashout', handler(async (data) => cashout(socket.data.uid, data)));
    socket.on('crash:history', handler(async () => ({ history: st.history.slice(0, HISTORY_MAX).map((h) => ({ roundId: h.roundId, point: h.point, capped: h.capped, at: h.at })) }), { auth: false }));
  });
  liveStats.register('crash', () => ({ phase: st.phase, lastPoint: st.history[0]?.point || 0, players: playersPayload().playersCount }));
  configService.on('change', (next, prev) => {
    const wasAvailable = prev.games.crash.enabled && !prev.maintenance.games.crash && !prev.maintenance.site;
    const isAvailable = next.games.crash.enabled && !next.maintenance.games.crash && !next.maintenance.site;
    if (!wasAvailable && isAvailable && st.phase === 'paused' && !st.pauseRequested) startBetting();
    if (wasAvailable && !isAvailable && st.phase === 'betting') {
      // bakım açıldı: bekleyen bahisleri iade et ve duraklat
      const r = st.round;
      if (r) for (const bet of r.bets.values()) if (bet.status === 'active') { bet.status = 'refunded'; settleWithRetry(bet, bet.amount, 'refund'); }
      startBetting();
    }
  });
  statsTimer = setInterval(saveStats, 5 * 60000);
  statsTimer.unref();
  startBetting();
}

async function shutdown() {
  clearTimers();
  const r = st.round;
  if (r && (st.phase === 'betting' || st.phase === 'running')) {
    const tasks = [];
    for (const bet of r.bets.values()) if (bet.status === 'active') { bet.status = 'refunded'; tasks.push(settleWithRetry(bet, bet.amount, 'refund', 3)); }
    await Promise.all(tasks);
    log.info('Kapanış: açık Crash bahisleri iade edildi', { count: tasks.length });
  }
  st.phase = 'idle';
  await saveStats();
}

module.exports = {
  name: 'crash', router, init, shutdown, onDatabaseReady: loadStats,
  admin: { state: adminState, forceCrashNow, setNextPoint, pause, resume, simulate, resetStats },
  _internals: { pickFromEdge, pickFromTable, multAt, timeFor, st }
};
