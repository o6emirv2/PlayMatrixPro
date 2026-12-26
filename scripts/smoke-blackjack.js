'use strict';
/* ONE BlackJack testleri (smoke-test.js "blackjack" bölümü). */
const assert = require('assert');

async function run({ connect, emit, next, step, wait, tokens }) {
  const { configService } = require('../server/services/configService');
  const economy = require('../server/services/economy');
  const users = require('../server/services/users');
  const E = require('../server/games/blackjack/engine');
  const blackjack = require('../server/games/blackjack');
  const { st, T, poke } = blackjack._internals;

  /* ------------------------------ Kurallar ------------------------------ */
  const table = (m, dealer, lanes = {}) => ({ shoe: [], dealer, lanes: { m, a: null, b: null, ...lanes } });
  const hand = (lane, n, done) => ({ ...E.createHand(lane, 100, n), done });
  await step('blackjack: el değeri, yumuşak as ve blackjack doğru hesaplanır', async () => {
    assert.deepEqual(E.count(['AS', '6H']), { total: 17, soft: true });
    assert.deepEqual(E.count(['AS', '6H', 'TD']), { total: 17, soft: false });
    assert.deepEqual(E.count(['AS', 'AH', '9D']), { total: 21, soft: true });
    assert.equal(E.isNatural(['AS', 'KH']), true); assert.equal(E.isNatural(['7S', '7H', '7D']), false);
  });
  await step('blackjack: ayakkabı 8 deste (416 kart), kartlar geri konmadan çekilir', async () => {
    const shoe = E.newShoe(); const seen = {};
    for (let i = 0; i < 416; i += 1) { const c = E.draw(shoe); seen[c] = (seen[c] || 0) + 1; }
    assert.equal(shoe.length, 0); assert.equal(Object.keys(seen).length, 52); assert.ok(Object.values(seen).every((n) => n === 8));
  });
  await step('blackjack: sonuçlar (3:2 blackjack, beraberlik, altı kart, batan krupiye, krupiye blackjack\'i)', async () => {
    const of = (t, h) => { const o = E.outcomeOf(t, h); return `${o.outcome}:${o.pays}`; };
    assert.equal(of(table(['AS', 'KH'], ['TD', '9C']), hand('m', 2, 'bj')), 'bj:2.5');
    assert.equal(of(table(['AS', 'KH'], ['AD', 'QC']), hand('m', 2, 'bj')), 'push:1');
    assert.equal(of(table(['TS', 'TH'], ['AD', 'QC']), hand('m', 2, 'stand')), 'lose:0');
    assert.equal(of(table(['2S', '3H', '2D', '4C', '3S', '2H'], ['TD', '5C', '6H']), hand('m', 6, 'six')), 'six:2');
    assert.equal(of(table(['TS', '3H'], ['6D', 'TC', 'KH']), hand('m', 2, 'stand')), 'win:2');
    assert.equal(of(table(['TS', '8H'], ['8D', 'TC']), hand('m', 2, 'stand')), 'push:1');
    assert.equal(of(table(['TS', '8H', '5D'], ['6D', 'TC', 'KH']), hand('m', 3, 'bust')), 'bust:0');
    assert.equal(of(table(['8S', '8H'], ['TD', '9C'], { a: ['AS', 'KH'] }), hand('a', 2, '21')), 'win:2'); // bölünen elde 21 blackjack değildir
  });
  await step('blackjack: yan bahis kazançları doğru sınıflanır', async () => {
    assert.equal(E.perfectPairs(['8S', '8S']), 'perfect'); assert.equal(E.perfectPairs(['8S', '8C']), 'color'); assert.equal(E.perfectPairs(['8S', '8H']), 'mixed'); assert.equal(E.perfectPairs(['TS', 'KS']), '');
    const t3 = (...c) => E.twentyOnePlusThree(c);
    assert.equal(t3('9H', '9H', '9H'), 'suitedTrips'); assert.equal(t3('9H', '9S', '9H'), 'trips'); assert.equal(t3('TH', 'QH', 'JH'), 'straightFlush');
    assert.equal(t3('AS', '2H', '3H'), 'straight'); assert.equal(t3('QS', 'KH', 'AH'), 'straight'); assert.equal(t3('KS', 'AH', '2H'), ''); assert.equal(t3('2C', '9C', 'KC'), 'flush');
    assert.equal(E.crazySeven(['7S', '7S', '7S']), 'threeSuited'); assert.equal(E.crazySeven(['7S', '7H', '7S']), 'three'); assert.equal(E.crazySeven(['7S', '2H', '7S']), 'twoSuited'); assert.equal(E.crazySeven(['7S', '2H', '7H']), 'two'); assert.equal(E.crazySeven(['7S', '2H', '3H']), 'one');
    assert.equal(E.bustBonus(['TS', '6H', 'KH']), '3'); assert.equal(E.bustBonus(['TS', '7H']), '');
  });
  await step('blackjack: ikiye katlama yalnızca ilk iki kartta, bölme aynı değerde bir kez yapılır', async () => {
    const t = table(['TS', 'KH'], ['6D']);
    assert.deepEqual(E.options(t, hand('m', 2, '')), ['hit', 'stand', 'double', 'split']);
    assert.deepEqual(E.options(table(['5S', '6H'], ['6D']), hand('m', 2, '')), ['hit', 'stand', 'double']);
    assert.deepEqual(E.options(table(['5S', '6H', '2H'], ['6D']), hand('m', 3, '')), ['hit', 'stand']);
    const [a, b] = E.split(t, hand('m', 2, ''));
    assert.deepEqual([t.lanes.a, t.lanes.b], [['TS'], ['KH']]); assert.equal(a.lane + b.lane, 'ab');
    t.lanes.a.push('5H'); E.received(t, 'a', [a]); assert.deepEqual(E.options(t, a), ['hit', 'stand']);
    const aces = table(['AS', 'AH'], ['6D']); const [x] = E.split(aces, hand('m', 2, '')); aces.lanes.a.push('5H'); E.received(aces, 'a', [x]); assert.equal(x.done, 'stand');
  });

  /* ------------------------------ Canlı masa ------------------------------ */
  Object.assign(T, { closing: 60, playerCard: 30, dealerCard: 30, settle: 20, split: 20, insure: 2500, peek: 30, reveal: 30, house: 30, result: 120, collect: 40, stake: 700 });
  const script = [];
  const realDraw = E.draw;
  E.draw = (shoe) => script.shift() || realDraw(shoe);
  const uid = { A: 'aliceuid0', B: 'bobbyuid0' };
  const balance = async (who) => (await users.getUser(uid[who], { fresh: true })).balance;
  const sA = await connect(tokens.A, 'blackjack');
  const sB = await connect(tokens.B, 'blackjack');
  const guest = await connect('', 'blackjack').catch(() => null);
  const log = [];
  sA.on('bj:table', (d) => log.push(d));
  const me = { A: null, B: null };
  sA.on('bj:me', (d) => { me.A = d; }); sB.on('bj:me', (d) => { me.B = d; });

  await step('blackjack: masaya girince krupiye eli açar; durum, sınırlar ve ödemeler gelir', async () => {
    const r = await emit(sA, 'bj:subscribe');
    assert.equal(r.ok, true, r.message); assert.equal(r.table.phase, 'bet'); assert.deepEqual(r.table.limits, { minBet: 10, maxBet: 5000, sides: true, sideMax: 1000 });
    assert.equal(r.pays.pp.perfect, 25); assert.equal(r.me.hands.length, 0);
    assert.equal((await emit(sB, 'bj:subscribe')).ok, true);
  });
  await step('blackjack: girişsiz ziyaretçi masayı izler ama bahis yapamaz', async () => {
    if (!guest) return;
    assert.equal((await emit(guest, 'bj:subscribe')).ok, true);
    assert.equal((await emit(guest, 'bj:bets', { main: 100 })).ok, false);
    guest.disconnect();
  });
  const phase = (p, ms = 6000) => (st.phase === p ? Promise.resolve() : next(sA, 'bj:table', (d) => d.phase === p, ms));
  /** Yeni elin bahis süresini bekler ve kartları sıraya koyar: oyuncu, krupiye, oyuncu, kapalı kart, sonra çekilenler. */
  async function open(...cards) {
    await phase('bet', 12000);
    script.splice(0, script.length, ...cards);
    log.length = 0;
  }
  const bet = async (s, bets) => { const r = await emit(s, 'bj:bets', bets); assert.equal(r.ok, true, r.message); return r; };
  const act = (s, move, h = 0) => emit(s, 'bj:act', { move, hand: h });
  const over = async (s = sA) => next(s, 'bj:me', (d) => d.over, 8000);

  await step('blackjack: sınır dışı bahis, tek başına yan bahis ve yetersiz bakiye reddedilir', async () => {
    await open();
    for (const bad of [{ main: 5 }, { main: 5001 }, { main: 100, pp: 1001 }, { main: 100, pp: 5 }, { main: 12.5 }]) assert.equal((await emit(sA, 'bj:bets', bad)).error, 'BET_INVALID');
    assert.equal((await emit(sA, 'bj:bets', { main: 5000 })).error, 'INSUFFICIENT_BALANCE');
    const only = await bet(sA, { pp: 50 }); assert.equal(only.me.bets, null);
    assert.equal((await act(sA, 'hit')).ok, false);
  });

  await step('blackjack: ikiye katlayan ve kart alan aynı kartı alır, ödemeler doğru', async () => {
    await open('5S', '9D', '6H', '8C', 'TS');
    const [a0, b0] = [await balance('A'), await balance('B')];
    await bet(sA, { main: 100, bust: 10 }); await bet(sA, { main: 120, bust: 20 }); await bet(sB, { main: 200, c7: 10 });
    assert.equal(await balance('A'), a0, 'bahis süresinde para çekilmez');
    const results = Promise.all([over(sA), over(sB)]);
    poke(); await phase('decide');
    assert.equal(await balance('A'), a0 - 140);
    assert.deepEqual(me.A.hands[0].options, ['hit', 'stand', 'double']);
    const dbl = await act(sA, 'double'); assert.equal(dbl.ok, true, dbl.message);
    assert.equal((await act(sA, 'hit')).ok, false, 'ikinci karar alınmaz');
    assert.equal((await act(sB, 'hit')).ok, true);
    const [ra, rb] = await results;
    assert.equal(ra.hands[0].bet, 240); assert.equal(ra.hands[0].outcome, 'win'); assert.equal(ra.payout, 480); assert.equal(ra.side.bust.payout, 0);
    assert.equal(rb.payout, 400); assert.equal(rb.side.c7.hit, '');
    await phase('collect'); await wait(150);
    assert.equal(await balance('A'), a0 - 260 + 480); assert.equal(await balance('B'), b0 - 210 + 400);
  });
  await step('blackjack: kapalı kart ve sıradaki kartlar açılmadan gönderilmez', async () => {
    const seen = log.findIndex((d) => d.beat?.type === 'reveal');
    assert.ok(seen > 5);
    for (const d of log.slice(0, seen)) assert.ok(!JSON.stringify(d).includes('8C'), 'kapalı kart sızdı');
    assert.ok(log.slice(0, seen).some((d) => d.dealer.length === 2 && d.dealer[1] === null));
    assert.ok(!JSON.stringify(log.find((d) => d.phase === 'decide').lanes).includes('TS'), 'sıradaki kart sızdı');
  });

  await step('blackjack: bölünen iki el ayrı oynanır, çift ve batma yan bahisleri öder', async () => {
    await open('8S', '6D', '8H', 'TC', /* a */ '3H', /* b */ '9C', /* a */ 'QS', /* krupiye */ 'KH');
    const [a0, b0] = [await balance('A'), await balance('B')];
    await bet(sA, { main: 100, pp: 10, bust: 10 }); await bet(sB, { main: 100 });
    const results = Promise.all([over(sA), over(sB)]);
    poke(); await phase('decide');
    assert.equal(me.A.side.pp.hit, 'mixed'); assert.equal(me.A.side.pp.payout, 70);
    assert.equal((await act(sA, 'split')).ok, true); assert.equal((await act(sB, 'stand')).ok, true);
    await next(sA, 'bj:me', (d) => d.hands.length === 2 && d.hands[0].options.length, 5000);
    assert.deepEqual(me.A.hands.map((h) => `${h.lane}${h.count}${h.options.join('')}`), ['a2hitstand', 'b2hitstand']);
    assert.equal((await act(sA, 'hit', 0)).ok, true); assert.equal((await act(sA, 'stand', 1)).ok, true);
    const [ra, rb] = await results;
    assert.deepEqual(ra.hands.map((h) => h.outcome), ['win', 'win']); assert.equal(ra.side.bust.payout, 20);
    assert.equal(ra.staked, 220); assert.equal(ra.payout, 400 + 70 + 20); assert.equal(rb.payout, 200);
    await phase('collect'); await wait(150);
    assert.equal(await balance('A'), a0 - 220 + 490); assert.equal(await balance('B'), b0 + 100);
  });

  await step('blackjack: krupiye asla başlarsa sigorta sorulur; blackjack çıkarsa sigorta 2:1 öder', async () => {
    await open('TS', 'AD', '9H', 'KC');
    const [a0, b0] = [await balance('A'), await balance('B')];
    await bet(sA, { main: 100 }); await bet(sB, { main: 100 });
    const results = Promise.all([over(sA), over(sB)]);
    poke(); await phase('insure');
    assert.equal((await emit(sA, 'bj:insure', { yes: true })).ok, true); assert.equal((await emit(sB, 'bj:insure', { yes: false })).ok, true);
    const [ra, rb] = await results;
    assert.deepEqual(ra.insurance, { amount: 50, payout: 150 }); assert.equal(ra.payout, 150); assert.equal(rb.payout, 0);
    assert.ok(!log.some((d) => d.phase === 'decide'), 'krupiye blackjack yaptıysa karar sorulmaz');
    await phase('collect'); await wait(150);
    assert.equal(await balance('A'), a0); assert.equal(await balance('B'), b0 - 100);
  });

  await step('blackjack: oyuncunun blackjack\'i 3:2 öder; karar vermeyen kalmış sayılır', async () => {
    await open('AS', '7D', 'KH', 'TC');
    const a0 = await balance('A');
    await bet(sA, { main: 100 });
    let done = over(sA); poke();
    assert.equal((await done).payout, 250);
    await phase('collect'); await wait(150);
    assert.equal(await balance('A'), a0 + 150);
    await open('TS', '7D', '9H', 'TC');
    await bet(sA, { main: 100 });
    done = over(sA); poke(); await phase('decide'); poke();
    const r = await done; assert.equal(r.hands[0].done, 'stand'); assert.equal(r.hands[0].outcome, 'win');
  });

  await step('blackjack: batmadan altı kart kazanır; bakiye yetmezse ikiye katlama reddedilir', async () => {
    await open('2S', 'TD', '3H', 'TC', '2D', '4C', '3S', '2H');
    const b0 = await balance('B');
    await bet(sB, { main: b0 });
    const done = over(sB); poke(); await phase('decide');
    assert.equal((await act(sB, 'double')).error, 'INSUFFICIENT_BALANCE');
    for (let i = 0; i < 4; i += 1) {
      if (i) await next(sB, 'bj:me', (d) => d.hands[0]?.options.length > 0, 5000);
      const r = await act(sB, 'hit'); assert.equal(r.ok, true, r.message);
    }
    const r = await done; assert.equal(r.hands[0].outcome, 'six'); assert.equal(r.payout, b0 * 2);
    await phase('collect'); await wait(150);
    assert.equal(await balance('B'), b0 * 2);
  });

  await step('blackjack: hesaba geç yazılan ikiye katlama masayı bekletmez, para geri verilir', async () => {
    await open('5S', '9D', '6H', '8C', 'TS');
    const a0 = await balance('A');
    await bet(sA, { main: 100 });
    const real = economy.raiseStake;
    economy.raiseStake = async (job) => { const p = await real({ ...job, until: Infinity }); await wait(900); return p; };
    const done = over(sA); poke(); await phase('decide');
    const r = await act(sA, 'double'); economy.raiseStake = real;
    assert.equal(r.ok, false); await wait(350);
    assert.equal((await act(sA, 'stand')).ok, true);
    const end = await done; assert.equal(end.hands[0].bet, 100); assert.equal(end.payout, 0);
    await phase('collect'); await wait(150);
    assert.equal(await balance('A'), a0 - 100);
  });

  await step('blackjack: bahis süresinde bakıma alınırsa para çekilmez, açılınca yeni el başlar', async () => {
    await open();
    const a0 = await balance('A');
    await bet(sA, { main: 100 });
    const stopped = next(sA, 'bj:table', (d) => d.phase === 'paused');
    await configService.update({ maintenance: { games: { blackjack: true } } });
    await stopped; await wait(60);
    assert.equal(await balance('A'), a0); assert.equal((await emit(sA, 'bj:bets', { main: 100 })).error, 'MAINTENANCE');
    const back = next(sA, 'bj:table', (d) => d.phase === 'bet');
    await configService.update({ maintenance: { games: { blackjack: false } } });
    assert.equal((await back).playersCount, 0);
  });

  await step('blackjack: yönetici durdurur, sürdürür; kasa toplamları bahis türüne göre tutar', async () => {
    const s = blackjack.admin.state();
    assert.equal(s.stats.rounds, 7); assert.equal(s.stats.bets, 10);
    assert.equal(s.stats.wagered, Object.values(s.stats.by).reduce((n, x) => n + x.wagered, 0));
    assert.equal(s.stats.houseProfit, s.stats.wagered - s.stats.paid); assert.equal(s.stats.by.insurance.paid, 150); assert.equal(s.stats.by.pp.paid, 70);
    assert.equal(blackjack.admin.pause().pauseRequested, true);
    poke(); await phase('paused', 15000);
    const again = next(sA, 'bj:table', (d) => d.phase === 'bet');
    blackjack.admin.resume(); await again;
    const profile = await users.getUser(uid.A, { fresh: true });
    assert.equal(profile.stats.blackjack.played, 6); assert.equal(profile.hasOpenStakes, false); assert.match(profile.recentGames[0].note, /^Sen 11, krupiye 17$/);
  });

  await step('blackjack: masada kimse yokken eller durur; bahis yokken krupiye masanın elini oynatır', async () => {
    await open('TS', '6D', '2H', 'TC', 'KH');
    poke(); await phase('result', 8000);
    const shown = log.filter((d) => d.beat?.type === 'card').length; assert.equal(shown, 5);
    sA.emit('bj:unsubscribe'); sB.emit('bj:unsubscribe');
    for (let i = 0; i < 60 && st.phase !== 'idle'; i += 1) { if (st.phase === 'bet') poke(); await wait(100); }
    assert.equal(st.phase, 'idle'); assert.equal(st.round, null);
  });

  await step('blackjack: kapanışta yarım kalan elin bahsi tam iade edilir', async () => {
    E.draw = realDraw;
    const a0 = await balance('A');
    await emit(sA, 'bj:subscribe'); await phase('bet'); script.length = 0;
    await bet(sA, { main: 100, t3: 25 }); T.closing = 1200;
    poke(); await phase('close'); await wait(200);
    assert.equal(await balance('A'), a0 - 125);
    await blackjack.shutdown();
    assert.equal(await balance('A'), a0); assert.equal((await users.getUser(uid.A, { fresh: true })).hasOpenStakes, false);
  });
  sA.disconnect(); sB.disconnect();
}

module.exports = { run };
