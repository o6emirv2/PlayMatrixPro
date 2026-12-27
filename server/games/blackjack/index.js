'use strict';
/**
 * ONE BLACKJACK — canlı krupiyeli tek masa; oyuncu sayısı sınırsızdır.
 *
 * El akışı: bahis (geri sayım) → kapanış (bahisler hesaptan alınır) → dağıtım → krupiyede as varsa sigorta ve blackjack
 * kontrolü → karar adımları → krupiye → sonuç → kartlar toplanır → yeni el.
 * Karar adımı: herkes sıradaki eli için karar verir, sonra tek ortak kart çekilir ve kart bekleyen herkese gelir.
 * Bölen oyuncu önce birinci elini bitirir; ikinci eli kartını ancak ondan sonra alır. Herkes karar verince adım
 * beklemeden kapanır; süresi dolan oyuncunun sıradaki eli kalmış sayılır.
 *
 * Yayın: her adım 'bj:table' olayıyla masanın bütün açık hâlini ve ekrandaki krupiyenin yapacağı hareketi (beat) taşır.
 * Oyuncunun kendi bahsi ve elleri 'bj:me' ile yalnızca ona gider. Kapalı kart, açılana kadar hiçbir istemciye gönderilmez.
 * Bahis yapan yoksa krupiye izleyenler için sade temel stratejiyle dağıtır; masada kimse yokken eller durur.
 *
 * Para: ana bahis ve yan bahisler kapanışta tek emanet olarak alınır; ikiye katlama, bölme ve sigorta aynı emaneti
 * büyütür. El bitince tek seferde sonuçlanır. Kapanan ya da yarıda kalan elde emanet tam iade edilir.
 */
const crypto = require('crypto');
const Engine = require('./engine');
const { fail } = require('../../lib/errors');
const V = require('../../lib/validate');
const { floorSafe } = require('../../lib/money');
const log = require('../../lib/logger').child('blackjack');
const fb = require('../../config/firebase');
const economy = require('../../services/economy');
const feed = require('../../services/feed');
const users = require('../../services/users');
const { configService } = require('../../services/configService');
const liveStats = require('../../realtime/liveStats');
const realtime = require('../../realtime/socket');

/** Adımların süresi (ms). Krupiyenin ekrandaki hareketleri bu sürelere göre hazırlanmıştır (assets/js/games/dealer.js). */
const T = {
  closing: 2300,   // "Bahisler kapandı"
  playerCard: 1340,
  dealerCard: 1240,
  settle: 500,     // son kart yerine oturur, toplam okunur
  split: 650,
  insure: 9000,
  peek: 1700,
  reveal: 1650,
  house: 1700,     // bahis yokken masanın elinin düşünme süresi
  result: 4600,
  collect: 2600,
  stake: 8000      // hesaptan alınamayan bahis bu süreden sonra ele katılmaz
};
const BET_KEYS = ['main', ...Engine.SIDES];
const MOVES = ['hit', 'stand', 'double', 'split'];
/** Masa bilgisinin biçimi değişince artar: eski sayfa yeni sunucuya bağlanınca hatalı çizmek yerine yenilenmeyi bekler. */
const PROTOCOL = 2;
const SIDE_MIN = Engine.LIMITS.main[0]; // ana bahsin alt sınırı panelden yükseltilse de yan bahisler buradan başlar
const HISTORY_MAX = 40;
const ROOM = 'blackjack';

const blankBy = () => Object.fromEntries([...BET_KEYS, 'insurance'].map((k) => [k, { wagered: 0, paid: 0 }]));
const blankStats = () => ({ rounds: 0, bets: 0, wagered: 0, paid: 0, by: blankBy(), since: Date.now() });

const st = {
  io: null,
  phase: 'idle',   // idle: masada kimse yok · paused: kapalı, bakımda ya da yönetici duraklattı
  seq: 0,
  round: null,
  history: [],
  looping: false,
  held: false,
  closing: false,
  wake: null,
  stats: blankStats(),
  statsLoaded: false,
  playersTimer: null,
  playersAt: 0
};

const cfg = () => configService.get().games.blackjack;
const now = () => Date.now();
const room = () => (st.io ? st.io.to(ROOM) : null);
const userRoom = (uid) => `${ROOM}:u:${uid}`;
const watchers = () => st.io?.sockets.adapter.rooms.get(ROOM)?.size || 0;
const gameAvailable = (c = configService.get()) => c.games.blackjack.enabled && !c.maintenance.games.blackjack && !c.maintenance.site;
const canPlay = () => !st.closing && !st.held && gameAvailable();
const sumBets = (bets) => BET_KEYS.reduce((s, k) => s + bets[k], 0);

/* ------------------------------ Görünüm ------------------------------ */
function limits() {
  const c = cfg();
  return { minBet: c.minBet, maxBet: c.maxBet, sides: c.sideBetsEnabled, sideMin: SIDE_MIN, sideMax: c.sideMax };
}

/** Masanın herkese açık hâli. beat: krupiyenin bu olayda yapacağı hareket. */
function tableView(beat = null) {
  const r = st.round;
  const cards = r?.table.dealer || [];
  return {
    seq: st.seq,
    phase: st.phase,
    roundId: r?.id || '',
    no: r?.no || 0,
    endsAt: r?.endsAt || 0,
    durMs: r?.durMs || 0,
    step: r?.step || 0,
    cards: r?.table.cards || [],
    main: r?.table.main || 0,
    dealer: r?.hole ? [...cards, null] : cards,
    poll: r?.poll || null,
    tally: r?.tally || null,
    waiting: r ? waitingCount(r) : 0,
    limits: limits(),
    history: st.history.slice(0, 14),
    ...totals(),
    beat
  };
}

/** Elde oynayanlar; hesaplar yazılana kadar bahis listesi. */
function entries() {
  const r = st.round;
  if (!r) return [];
  return [...(r.seats.size || !['bet', 'close'].includes(st.phase) ? r.seats : r.bets).values()];
}
const stakedBy = (x) => x.staked ?? sumBets(x.bets);
function totals() { const rows = entries(); return { playersCount: rows.length, staked: rows.reduce((s, x) => s + stakedBy(x), 0) }; }

/** Kararı beklenen el; oyuncunun kararı beklenmiyorsa boş. */
function askedHand(r, seat) {
  const hand = st.phase === 'decide' && Engine.activeOf(seat.hands);
  return hand && !hand.move && Engine.options(r.table, hand).length ? hand : null;
}
const resultOf = (seat) => (seat.payout > seat.staked ? 'win' : seat.payout === seat.staked ? 'push' : 'loss');

/** Oyuncunun kendi bahisleri, elleri ve kazancı. seq: geç ulaşan eski yanıt, yeni durumun üzerine yazılmasın. */
function meView(uid) {
  const r = st.round;
  const seat = r?.seats.get(uid);
  if (!seat) return { seq: st.seq, roundId: r?.id || '', bets: r?.bets.get(uid)?.bets || null, locked: false, hands: [], side: {}, staked: 0 };
  const turn = askedHand(r, seat);
  return {
    seq: st.seq,
    roundId: r.id,
    bets: seat.bets,
    locked: true,
    hands: seat.hands.map((h) => ({ at: h.at, bet: h.bet, doubled: h.doubled, done: h.done, move: h.move, outcome: h.outcome || '', payout: h.payout || 0, options: h === turn ? Engine.options(r.table, h) : [] })),
    side: seat.side,
    insurance: seat.insurance,
    askInsurance: st.phase === 'insure' && seat.insured === null,
    staked: seat.staked,
    payout: seat.payout,
    over: seat.over
  };
}

function playersPayload() {
  const list = entries().map((x) => ({
    ...x.lite,
    amount: stakedBy(x),
    payout: x.payout || 0,
    state: !x.hands ? 'bet' : x.over ? resultOf(x) : askedHand(st.round, x) ? 'think' : 'play'
  })).sort((a, b) => b.amount - a.amount);
  return { roundId: st.round?.id || '', players: list.slice(0, 60), ...totals() };
}

function emitPlayers() {
  if (st.playersTimer || !room()) return;
  st.playersTimer = setTimeout(() => { st.playersTimer = null; st.playersAt = now(); room().emit('bj:players', playersPayload()); }, Math.max(0, 250 - (now() - st.playersAt)));
}

function emitMe(uid) { if (st.io) st.io.to(userRoom(uid)).emit('bj:me', meView(uid)); }
function notify(uid, tone, text) { if (st.io) st.io.to(userRoom(uid)).emit('bj:notice', { tone, text }); }

/** Adımı duyurur: önce oyuncuların kendi elleri, sonra masa. */
function broadcast(beat) {
  st.seq += 1;
  for (const uid of st.round?.seats.keys() || []) emitMe(uid);
  room()?.emit('bj:table', tableView(beat));
}

function setPhase(phase, durMs, beat) {
  const r = st.round;
  st.phase = phase;
  if (r) { r.durMs = durMs; r.endsAt = now() + durMs; }
  broadcast(beat);
  realtime.emitToAdmins('bj:admin', adminState());
}

/* ------------------------------ El döngüsü ------------------------------ */
/** Bekler; poke() ile erken biter. Aynı anda yalnızca el döngüsü bekler. */
const wait = (ms) => new Promise((resolve) => {
  const timer = setTimeout(done, Math.max(0, ms));
  function done() { clearTimeout(timer); st.wake = null; resolve(); }
  st.wake = done;
});
function poke() { st.wake?.(); }

/** Elleri art arda oynatır. Masada kimse kalmazsa ya da oyun kapanırsa durur. */
async function loop() {
  if (st.looping) return;
  st.looping = true;
  while (canPlay() && watchers()) {
    try { await playRound(); }
    catch (error) {
      log.error('El yarıda kaldı, bahisler iade ediliyor', error);
      await refundRound();
      await wait(3000);
    }
  }
  st.looping = false;
  if (st.closing) return;
  st.round = null;
  setPhase(canPlay() ? 'idle' : 'paused', 0, null);
}

async function playRound() {
  const c = cfg();
  const table = Engine.createTable();
  const r = {
    id: `bj${now().toString(36)}${crypto.randomBytes(3).toString('hex')}`,
    no: st.stats.rounds + 1,
    table, hole: '', house: null, bets: new Map(), seats: new Map(), pending: new Set(),
    endsAt: 0, durMs: 0, step: 0, poll: null, tally: null, dead: false
  };
  st.round = r;

  setPhase('bet', c.betSec * 1000, { type: 'open' });
  emitPlayers();
  await wait(c.betSec * 1000);
  if (r.dead || !(r.bets.size || watchers())) return;

  setPhase('close', T.closing, { type: 'close' });
  await Promise.all([takeStakes(r), wait(T.closing)]);
  if (r.dead) return;

  setPhase('deal', 0, null);
  await give(r); await give(r, { house: true }); await give(r); await give(r, { house: true, hidden: true });
  if (r.dead) return;
  const first = Engine.firstSides(table);
  for (const seat of r.seats.values()) {
    seat.hands = [Engine.openHand(table, seat.bets.main)];
    for (const k of Object.keys(first)) if (seat.bets[k]) seat.side[k] = paySide(seat.bets[k], k, first[k]);
    // Oyuncuda BlackJack varsa Eliniz Yandı Bonusu iade edilir: krupiye bu el için kart çekmez
    if (seat.bets.bust && seat.hands[0].done === 'bj') seat.side.bust = { bet: seat.bets.bust, hit: 'back', payout: seat.bets.bust };
  }
  if (!r.seats.size) r.house = Engine.openHand(table, 0);
  broadcast({ type: 'dealt' });
  await wait(T.settle);

  const ace = Engine.value(table.dealer[0]) === 11;
  if (ace && r.seats.size) await askInsurance(r);
  if (r.dead) return;
  if (ace) { setPhase('peek', T.peek, { type: 'peek' }); await wait(T.peek); }
  if (r.dead) return;
  if (!ace || !Engine.isNatural([table.dealer[0], r.hole])) await decide(r);
  if (r.dead) return;

  st.phase = 'dealer';
  table.dealer.push(r.hole);
  r.hole = '';
  broadcast({ type: 'reveal' });
  await wait(T.reveal);
  if (handsOf(r).some(Engine.needsDealer) || [...r.seats.values()].some((s) => s.bets.bust && !s.side.bust)) {
    while (!r.dead && Engine.dealerDraws(table.dealer)) await give(r, { house: true });
  }
  if (r.dead) return;

  finish(r);
  setPhase('result', T.result, { type: 'result' });
  emitPlayers();
  await wait(T.result);
  if (r.dead) return;
  setPhase('collect', T.collect, { type: 'collect' });
  await wait(T.collect);
}

/** Oyuncuların elleri; bahis yapan yoksa masanın kendi eli. */
const seatsOf = (r) => (r.house ? [[r.house]] : [...r.seats.values()].map((s) => s.hands));
const handsOf = (r) => seatsOf(r).flat();

/** Bir kart dağıtır ve krupiyenin hareketi bitene kadar bekler. takers: ortak kartı bekleyen eller; hidden: kapalı kart. */
async function give(r, { house = false, hidden = false, takers = [] } = {}) {
  const { table } = r;
  const card = Engine.draw(table.shoe);
  const to = house ? table.dealer : table.cards;
  if (hidden) r.hole = card; else to.push(card);
  Engine.received(table, takers);
  broadcast({ type: 'card', house, i: hidden ? to.length : to.length - 1 });
  await wait(house ? T.dealerCard : T.playerCard);
}

/** Kararı beklenen oyuncu sayısı. */
const waitingCount = (r) => [...r.seats.values()].filter((s) => (st.phase === 'insure' ? s.insured === null : askedHand(r, s))).length;
const settled = async (r) => { while (r.pending.size) await Promise.allSettled([...r.pending]); };
/** Kararlar tamamlandıysa süre dolmadan devam edilir. */
function hurry(r) { if (st.round === r && ['insure', 'decide'].includes(st.phase) && !r.pending.size && !waitingCount(r)) poke(); }

async function askInsurance(r) {
  for (const seat of r.seats.values()) seat.insured = null;
  setPhase('insure', T.insure, { type: 'insure' });
  await wait(T.insure);
  await settled(r);
}

/** Karar adımları: bütün eller bitene kadar sürer. */
async function decide(r) {
  const { table, house } = r;
  for (; !r.dead && handsOf(r).some((h) => !h.done); r.step += 1) {
    const asked = seatsOf(r).map(Engine.activeOf).filter((h) => h && Engine.options(table, h).length);
    r.poll = null;
    if (asked.length) {
      const ms = house ? T.house : cfg().decideSec * 1000;
      setPhase('decide', ms, { type: 'decide' });
      emitPlayers();
      await wait(ms);
      await settled(r);
      if (r.dead) return;
    }
    st.phase = 'draw';
    if (house) house.move = Engine.advise(Engine.cardsOf(table, house), table.dealer[0]);
    else if (asked.length) r.poll = Object.fromEntries(MOVES.map((m) => [m, asked.filter((h) => (h.move || 'stand') === m).length]));
    const cut = [...r.seats.values()].filter((seat) => seat.hands[0].move === 'split');
    for (const seat of cut) seat.hands = Engine.split(seat.hands[0]);
    if (cut.length) { broadcast({ type: 'split' }); await wait(T.split); }
    const takers = Engine.closeStep(seatsOf(r));
    if (takers.length && !r.dead) await give(r, { takers });
    if (r.dead) return;
    for (const seat of r.seats.values()) if (seat.bets.c7) seat.side.c7 = paySide(seat.bets.c7, 'c7', Engine.crazySeven(Engine.firstThree(table, seat.hands)));
    broadcast({ type: 'drawn' });
    await wait(T.settle);
  }
}

/* ------------------------------ Para ------------------------------ */
const paySide = (bet, key, hit) => ({ bet, hit, payout: hit ? bet * (Engine.SIDE_PAYS[key][hit] + 1) : 0 });

/** Hesaba yazımı en çok T.stake kadar bekler; masa tek bir oyuncunun yavaş yazımı yüzünden durmaz. */
function within(r, job, onLate) {
  r.pending.add(job);
  const done = () => r.pending.delete(job);
  job.then(done, done);
  return Promise.race([job, new Promise((_, reject) => { setTimeout(() => { onLate(); done(); reject(fail(409, 'CONFLICT', 'Hesabına zamanında yazılamadı, bahsin değişmedi.')); }, T.stake).unref(); })]);
}

/** Bahisler kapandı: her oyuncunun toplam bahsi hesabından alınır. Bakiyesi yetmeyen oyuncu bu ele katılmaz. */
async function takeStakes(r) {
  const rows = [...r.bets.values()];
  for (let i = 0; i < rows.length; i += 10) await Promise.all(rows.slice(i, i + 10).map((row) => takeStake(r, row)));
  emitPlayers();
}

async function takeStake(r, { uid, lite, bets }) {
  const amount = sumBets(bets);
  const seat = { uid, lite, bets, staked: amount, back: 0, stakeId: `blackjack_${r.id}_${uid}`, hands: [], side: {}, insurance: null, insured: false, payout: 0, over: false };
  let late = false;
  const job = economy.placeStake({ uid, amount, game: 'blackjack', ref: r.id, stakeId: seat.stakeId }).then(() => {
    if (late || r.dead) return settle(seat, amount, 'refund');
    r.seats.set(uid, seat);
    return null;
  });
  try { await within(r, job, () => { late = true; }); }
  catch (error) {
    if (late || !error.status || error.status >= 500) log.warn('Bahis alınamadı', error);
    notify(uid, 'warn', error.code === 'INSUFFICIENT_BALANCE' ? 'Bakiyen yetmediği için bahsin alınmadı.' : 'Bahsin alınamadı, hesabından tutar düşülmedi.');
    r.bets.delete(uid);
  }
  emitMe(uid);
}

/**
 * İkiye katlama, bölme ve sigorta emaneti büyütür; yazım sürerken adım kapanmaz. Olmazsa undo çalışır.
 * Geç kalan yazım işlemi reddeder (until); araya sıkışıp yazılırsa tutar el sonunda geri verilir (back).
 */
async function raise(r, seat, amount, done, undo) {
  let late = false;
  const job = economy.raiseStake({ uid: seat.uid, stakeId: seat.stakeId, amount, game: 'blackjack', until: now() + T.stake }).then(() => {
    if (late) seat.back += amount;
    else { seat.staked += amount; done(); }
  }, (error) => { if (!late) undo(); throw error; });
  await within(r, job, () => { late = true; undo(); });
}

const settle = (seat, payout, outcome, extra = {}, opts) => economy.settleReliably({ uid: seat.uid, stakeId: seat.stakeId, payout: payout + seat.back, outcome, game: 'blackjack', countWager: outcome !== 'refund', extra }, opts);

/** Sonuçları yazar ve ödemeleri başlatır. */
function finish(r) {
  const { table } = r;
  const house = Engine.count(table.dealer).total;
  const houseText = Engine.isNatural(table.dealer) ? 'blackjack' : house > 21 ? `${house} ile battı` : String(house);
  const bust = Engine.bustBonus(table.dealer);
  r.tally = { win: 0, push: 0, loss: 0 };
  for (const seat of r.seats.values()) {
    if (seat.bets.bust && !seat.side.bust) seat.side.bust = paySide(seat.bets.bust, 'bust', bust);
    if (seat.insurance) seat.insurance.payout = Engine.isNatural(table.dealer) ? seat.insurance.amount * 3 : 0;
    for (const h of seat.hands) { const o = Engine.outcomeOf(table, h); h.outcome = o.outcome; h.payout = floorSafe(h.bet * o.pays); }
    const main = seat.hands.reduce((s, h) => s + h.payout, 0);
    seat.payout = main + Object.values(seat.side).reduce((s, x) => s + x.payout, 0) + (seat.insurance?.payout || 0);
    seat.over = true;
    count(seat, main);
    const mine = seat.hands.map((h) => (h.outcome === 'bj' ? 'blackjack' : Engine.count(Engine.cardsOf(table, h)).total)).join(' ve ');
    r.tally[resultOf(seat)] += 1;
    const outcome = resultOf(seat) === 'push' ? 'draw' : resultOf(seat);
    settle(seat, seat.payout, outcome, { note: `Sen ${mine}, krupiye ${houseText}` }).then((res) => {
      if (outcome === 'win' && res && !res.duplicate) feed.tableWin({ game: 'blackjack', uid: seat.uid, payout: seat.payout, rival: 'krupiye' });
    });
  }
  st.stats.rounds += 1;
  st.history.unshift({ no: r.no, dealer: house, natural: Engine.isNatural(table.dealer), hand: Engine.count(Engine.mainCards(table)).total, at: now() });
  st.history.length = Math.min(st.history.length, HISTORY_MAX);
}

/** Kasa toplamları: her bahis türünün geri ödemesi ayrı izlenir. */
function count(seat, main) {
  const { stats } = st;
  const add = (key, wagered, paid) => { stats.by[key].wagered += wagered; stats.by[key].paid += paid; stats.wagered += wagered; stats.paid += paid; };
  stats.bets += 1;
  add('main', seat.hands.reduce((s, h) => s + h.bet, 0), main);
  for (const [k, x] of Object.entries(seat.side)) add(k, x.bet, x.payout);
  if (seat.insurance) add('insurance', seat.insurance.amount, seat.insurance.payout);
}

/** Yarıda kalan elin sonuçlanmamış bahislerini iade eder. */
async function refundRound(opts) {
  const r = st.round;
  if (!r || r.dead) return 0;
  r.dead = true;
  poke();
  await settled(r);
  const open = [...r.seats.values()].filter((s) => !s.over);
  await Promise.all(open.map((seat) => settle(seat, seat.staked, 'refund', {}, opts)));
  return open.length;
}

/* ------------------------------ Oyuncu işlemleri ------------------------------ */
/** Bahis süresince masadaki bahislerin tamamını değiştirir; ana bahis 0 ise bahis kaldırılır. */
async function setBets(uid, input) {
  if (!gameAvailable()) throw fail(403, 'MAINTENANCE', 'BlackJack şu an kapalı.');
  const r = st.round;
  const open = () => st.round === r && st.phase === 'bet' && now() < r.endsAt;
  if (!r || !open()) throw fail(409, 'CONFLICT', 'Bahisler kapandı. Sonraki eli bekle.');
  const c = cfg();
  const main = V.int(input.main || 0, { min: 0, max: c.maxBet, field: 'Ana bahis', code: 'BET_INVALID' });
  if (!main) { r.bets.delete(uid); emitPlayers(); return { me: meView(uid) }; }
  if (main < c.minBet) throw fail(400, 'BET_INVALID', `Ana bahis en az ${c.minBet} MC olmalı.`);
  const bets = { main };
  for (const k of Engine.SIDES) {
    bets[k] = c.sideBetsEnabled ? V.int(input[k] || 0, { min: 0, max: c.sideMax[k], field: 'Yan bahis', code: 'BET_INVALID' }) : 0;
    if (bets[k] && bets[k] < SIDE_MIN) throw fail(400, 'BET_INVALID', `Yan bahis en az ${SIDE_MIN} MC olmalı.`);
  }
  const user = await users.getUser(uid);
  if (!user) throw fail(403, 'PROFILE_REQUIRED');
  if (users.isBanned(user)) throw fail(403, 'ACCOUNT_BANNED');
  if (user.balance < sumBets(bets)) throw fail(409, 'INSUFFICIENT_BALANCE');
  if (!open()) throw fail(409, 'CONFLICT', 'Bahisler kapandı. Sonraki eli bekle.');
  const { username, avatar, frame, level } = users.publicProfile(user);
  r.bets.set(uid, { uid, lite: { uid, username, avatar, frame, level }, bets });
  emitPlayers();
  return { me: meView(uid) };
}

function seatOf(uid, phase, message) {
  const r = st.round;
  const seat = r?.seats.get(uid);
  if (!seat || st.phase !== phase || now() > r.endsAt) throw fail(409, 'CONFLICT', message);
  return [r, seat];
}

/** Kart al, kal, ikiye katla ya da böl. step ve hand, kararın hangi soruya verildiğini söyler: geç ulaşan karar sonrakine işlenmez. */
async function act(uid, input) {
  const [r, seat] = seatOf(uid, 'decide', 'Karar süresi doldu.');
  const move = V.oneOf(String(input.move), MOVES, { field: 'Karar' });
  if (input.roundId !== r.id || input.step !== r.step) throw fail(409, 'CONFLICT', 'Karar süresi doldu.');
  const hand = Engine.activeOf(seat.hands);
  if (!hand || hand.move) throw fail(409, 'CONFLICT', 'Bu el için kararını verdin.');
  if (seat.hands.indexOf(hand) !== input.hand) throw fail(409, 'CONFLICT', 'Sıra bu elde değil.');
  if (!Engine.options(r.table, hand).includes(move)) throw fail(409, 'CONFLICT', 'Bu elde bunu yapamazsın.');
  hand.move = move;
  if (move === 'double' || move === 'split') {
    await raise(r, seat, hand.bet, () => { if (move === 'double') { hand.bet *= 2; hand.doubled = true; } }, () => { hand.move = ''; });
  }
  emitMe(uid);
  emitPlayers();
  room()?.emit('bj:waiting', { roundId: r.id, waiting: waitingCount(r) });
  hurry(r);
  return { me: meView(uid) };
}

async function insure(uid, input) {
  const [r, seat] = seatOf(uid, 'insure', 'Sigorta süresi doldu.');
  if (seat.insured !== null) throw fail(409, 'CONFLICT', 'Sigorta kararını verdin.');
  seat.insured = V.bool(input.yes);
  if (seat.insured) {
    const amount = Math.floor(seat.bets.main / 2);
    await raise(r, seat, amount, () => { seat.insurance = { amount, payout: 0 }; }, () => { seat.insured = null; });
  }
  emitMe(uid);
  room()?.emit('bj:waiting', { roundId: r.id, waiting: waitingCount(r) });
  hurry(r);
  return { me: meView(uid) };
}

/* ------------------------------ Yönetim ------------------------------ */
const pct = (paid, wagered) => (wagered ? Math.round((paid / wagered) * 10000) / 100 : 0);

function adminState() {
  const r = st.round;
  const { by, ...stats } = st.stats;
  return {
    phase: st.phase,
    paused: st.phase === 'paused',
    pauseRequested: st.held && st.phase !== 'paused',
    watchers: watchers(),
    round: r ? { no: r.no, endsAt: r.endsAt, step: r.step, cards: r.table.cards, main: r.table.main, dealer: r.hole ? [...r.table.dealer, null] : r.table.dealer } : null,
    ...playersPayload(),
    stats: { ...stats, houseProfit: stats.wagered - stats.paid, rtpPct: pct(stats.paid, stats.wagered), by: Object.fromEntries(Object.entries(by).map(([k, x]) => [k, { ...x, rtpPct: pct(x.paid, x.wagered) }])) },
    history: st.history
  };
}

function pause() { st.held = true; if (!st.looping) setPhase('paused', 0, null); return adminState(); }
function resume() {
  if (!gameAvailable()) throw fail(409, 'CONFLICT', 'BlackJack şu an kapalı ya da bakımda. Önce oyunu aç, sonra devam ettir.');
  st.held = false;
  restart();
  return adminState();
}
/** Duran masayı uyandırır: izleyen varsa yeni el açılır. */
function restart() {
  if (st.looping) return;
  st.phase = 'idle';
  if (watchers()) loop(); else setPhase('idle', 0, null);
}

/* ------------------------------ Kalıcı istatistik ------------------------------ */
const statsDoc = () => fb.get().db.collection('config').doc('blackjackStats');

/** Kayıtlı toplamları, açılıştan beri oynanan ellerin üzerine ekler. */
async function loadStats() {
  if (st.statsLoaded) return;
  const d = (await statsDoc().get()).data();
  if (st.statsLoaded) return; // okuma sürerken sıfırlandı ya da başka bir çağrı yükledi
  if (d) {
    for (const k of ['rounds', 'bets', 'wagered', 'paid']) st.stats[k] += Number(d[k]) || 0;
    for (const [k, x] of Object.entries(st.stats.by)) { x.wagered += Number(d.by?.[k]?.wagered) || 0; x.paid += Number(d.by?.[k]?.paid) || 0; }
    st.stats.since = Number(d.since) || st.stats.since;
    st.history = st.history.concat(Array.isArray(d.history) ? d.history : []).slice(0, HISTORY_MAX);
  }
  st.statsLoaded = true;
}
async function saveStats() {
  if (!fb.dbReady()) return;
  try {
    await loadStats(); // açılışta okunamadıysa kayıtlı toplamların üzerine yazılmasın
    await statsDoc().set({ ...st.stats, history: st.history, updatedAt: now() });
  } catch (error) { log.warn('BlackJack istatistikleri yazılamadı', error); }
}
function resetStats() { st.stats = blankStats(); st.statsLoaded = true; saveStats(); return adminState(); }

/* ------------------------------ Kurulum ------------------------------ */
function init(io) {
  st.io = io;
  realtime.onConnection((socket, handler) => {
    const { uid } = socket.data;
    socket.on('bj:subscribe', handler(async (d) => {
      if (d.v !== PROTOCOL) {
        const text = 'Oyun güncellendi. Sayfayı yenile.';
        if (!socket.data.outdated) { socket.data.outdated = true; socket.emit('bj:notice', { tone: 'warn', text }); }
        throw fail(409, 'OUTDATED', text);
      }
      socket.join(ROOM);
      if (uid) socket.join(userRoom(uid));
      if (!st.looping && canPlay()) loop();
      return { table: tableView(), me: uid ? meView(uid) : null, players: playersPayload(), pays: Engine.SIDE_PAYS };
    }, { auth: false }));
    socket.on('bj:unsubscribe', () => socket.leave(ROOM));
    socket.on('bj:bets', handler(async (d) => setBets(uid, d)));
    socket.on('bj:act', handler(async (d) => act(uid, d)));
    socket.on('bj:insure', handler(async (d) => insure(uid, d)));
  });
  liveStats.register('blackjack', () => ({ players: totals().playersCount }));
  configService.on('change', (next, prev) => {
    const was = gameAvailable(prev);
    const is = gameAvailable(next);
    if (!was && is && !st.held) restart();
    if (was && !is && st.phase === 'bet') { st.round.dead = true; poke(); } // bahisler henüz hesaptan alınmadı
    else if (was && !is && !st.looping) setPhase('paused', 0, null);
  });
  setInterval(saveStats, 5 * 60000).unref();
}

async function shutdown() {
  st.closing = true;
  const refunded = await refundRound({ attempts: 2 });
  if (refunded) log.info('Kapanış: açık BlackJack bahisleri iade edildi', { count: refunded });
  st.phase = 'idle';
  await saveStats();
}

module.exports = {
  name: 'blackjack', init, shutdown, loadStats,
  admin: { state: adminState, pause, resume, resetStats },
  _internals: { st, T, poke }
};
