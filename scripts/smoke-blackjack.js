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
  const table = (cards, dealer) => ({ shoe: [], dealer, cards, main: 2 });
  /** Ortak sıranın verilen yerlerindeki kartlardan oluşan el; bölünen elin ilk kartı tektir. */
  const hand = (at, done = '', cut = false) => ({ ...E.createHand(at, 100, cut), done });
  /** Kararları işler, sıradaki kartı bekleyenlere dağıtır. */
  const deal = (t, seats, card) => { const takers = E.closeStep(seats); if (takers.length) { t.cards.push(card); E.received(t, takers); } return takers.length; };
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
    assert.equal(of(table(['AS', 'KH'], ['TD', '9C']), hand([0, 1], 'bj')), 'bj:2.5');
    assert.equal(of(table(['AS', 'KH'], ['AD', 'QC']), hand([0, 1], 'bj')), 'push:1');
    assert.equal(of(table(['AS', 'KH'], ['TD', '5C', '6H']), hand([0, 1], 'bj')), 'bj:2.5'); // krupiyenin üç kartlı 21'i blackjack değildir
    assert.equal(of(table(['TS', 'TH'], ['AD', 'QC']), hand([0, 1], 'stand')), 'lose:0');
    assert.equal(of(table(['TS', '5H', '6H'], ['KD', 'AC']), hand([0, 1, 2], '21')), 'lose:0');
    assert.equal(of(table(['2S', '3H', '2D', '4C', '3S', '2H'], ['TD', '5C', '6H']), hand([0, 1, 2, 3, 4, 5], 'six')), 'six:2');
    assert.equal(of(table(['2S', '3H', '2D', '4C', '3S', '2H'], ['TD', 'AC']), hand([0, 1, 2, 3, 4, 5], 'six')), 'six:2'); // altı kart her koşulda kazanır
    assert.equal(of(table(['TS', '3H'], ['6D', 'TC', 'KH']), hand([0, 1], 'stand')), 'win:2');
    assert.equal(of(table(['TS', '8H'], ['8D', 'TC']), hand([0, 1], 'stand')), 'push:1');
    assert.equal(of(table(['TS', '8H', '5D'], ['6D', 'TC', 'KH']), hand([0, 1, 2], 'bust')), 'bust:0');
    assert.equal(of(table(['AS', 'AH', 'KH'], ['TD', '9C']), hand([0, 2], '21', true)), 'win:2'); // bölünen elde 21 blackjack değildir
  });
  await step('blackjack: yan bahis kazançları doğru sınıflanır', async () => {
    assert.equal(E.perfectPairs(['8S', '8S']), 'perfect'); assert.equal(E.perfectPairs(['8S', '8C']), 'color'); assert.equal(E.perfectPairs(['8S', '8H']), 'mixed'); assert.equal(E.perfectPairs(['TS', 'KS']), '');
    const t3 = (...c) => E.twentyOnePlusThree(c);
    assert.equal(t3('9H', '9H', '9H'), 'suitedTrips'); assert.equal(t3('9H', '9S', '9H'), 'trips'); assert.equal(t3('TH', 'QH', 'JH'), 'straightFlush');
    assert.equal(t3('AS', '2H', '3H'), 'straight'); assert.equal(t3('QS', 'KH', 'AH'), 'straight'); assert.equal(t3('KS', 'AH', '2H'), ''); assert.equal(t3('2C', '9C', 'KC'), 'flush');
    assert.equal(E.bustBonus(['TS', '6H', 'KH']), '3'); assert.equal(E.bustBonus(['TS', '7H']), '');
  });
  await step('blackjack: Crazy 7 ilk karttan başlayarak art arda gelen yedileri sayar; bölen oyuncuda üçüncü kart ilk elinkidir', async () => {
    const c7 = (...c) => E.crazySeven(c);
    assert.equal(c7('7S', '7S', '7S'), 'threeSuited'); assert.equal(c7('7S', '7H', '7S'), 'three'); assert.equal(c7('7S', '7S', '9H'), 'twoSuited'); assert.equal(c7('7S', '7H'), 'two');
    assert.equal(c7('7S', '2H'), 'one'); assert.equal(c7('7S', '2H', '7S'), 'one'); assert.equal(c7('2H', '7S', '7S'), '');
    const t = table(['7S', '7H', '7D', '3C'], ['6D']);
    assert.deepEqual(E.firstThree(t, [hand([0, 1, 2, 3], 'stand')]), ['7S', '7H', '7D']);
    assert.deepEqual(E.firstThree(t, [hand([0, 1], 'stand')]), ['7S', '7H']);
    assert.deepEqual(E.firstThree(t, [hand([0, 2], 'stand', true), hand([1, 3], 'stand', true)]), ['7S', '7H', '7D']);
  });
  await step('blackjack: yan bahis ödemeleri ve limitler tablodaki gibi', async () => {
    assert.deepEqual(E.SIDE_PAYS, {
      pp: { perfect: 25, color: 12, mixed: 6 },
      t3: { suitedTrips: 100, straightFlush: 40, trips: 30, straight: 10, flush: 5 },
      c7: { threeSuited: 2000, three: 500, twoSuited: 150, two: 25, one: 5 },
      bust: { 8: 250, 7: 100, 6: 50, 5: 9, 4: 2, 3: 1 }
    });
    assert.deepEqual(E.LIMITS, { main: [20, 100000], pp: [20, 10000], t3: [20, 5000], c7: [20, 500], bust: [20, 2000] });
  });
  await step('blackjack: ikiye katlama her elin ilk iki kartında, bölme aynı değerde bir kez yapılır', async () => {
    const t = table(['TS', 'KH', '6H'], ['6D']);
    assert.deepEqual(E.options(t, hand([0, 1])), ['hit', 'stand', 'double', 'split']);
    assert.deepEqual(E.options(table(['5S', '6H'], ['6D']), hand([0, 1])), ['hit', 'stand', 'double']);
    assert.deepEqual(E.options(t, hand([0, 1, 2])), ['hit', 'stand']);
    assert.deepEqual(E.options(t, hand([0], '', true)), [], 'tek kartlı ele karar sorulmaz');
    assert.deepEqual(E.options(table(['TS', 'KH', 'QH'], ['6D']), hand([0, 2], '', true)), ['hit', 'stand', 'double'], 'bölünen el yeniden bölünmez');
  });
  await step('blackjack: bölünen ikinci el, birincisi bitmeden kart almaz; aslara birer kart gelir', async () => {
    const t = table(['8S', '8H'], ['6D']);
    const mine = E.split(E.openHand(t, 100)); const other = [E.openHand(t, 50)];
    const view = () => [...mine, ...other].map((x) => `${E.cardsOf(t, x).join('')}${x.done ? `:${x.done}` : ''}`).join(' ');
    other[0].move = 'hit';
    assert.equal(deal(t, [mine, other], '3C'), 2); assert.equal(view(), '8S3C 8H 8S8H3C');
    mine[0].move = 'hit'; other[0].move = 'stand';
    assert.equal(deal(t, [mine, other], '4D'), 1); assert.equal(view(), '8S3C4D 8H 8S8H3C:stand'); assert.equal(t.main, 3);
    mine[0].move = 'stand';
    assert.equal(deal(t, [mine, other], 'TD'), 1); assert.equal(view(), '8S3C4D:stand 8HTD 8S8H3C:stand', 'kalan elin ardından kart ikinci ele gelir');
    mine[1].move = 'double';
    assert.equal(deal(t, [mine, other], '9C'), 1); assert.equal(mine[1].done, 'bust'); assert.equal(deal(t, [mine, other], '2C'), 0);
    const aces = table(['AS', 'AH'], ['6D']); const pair = E.split(E.openHand(aces, 100));
    deal(aces, [pair], '5H'); assert.deepEqual(pair.map((x) => x.done), ['stand', '']); deal(aces, [pair], 'KH');
    assert.deepEqual(pair.map((x) => x.done), ['stand', '21']); assert.equal(E.outcomeOf({ ...aces, dealer: ['6D', 'TC', '2S'] }, pair[1]).pays, 2);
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
    const note = new Promise((resolve) => { sA.once('bj:notice', resolve); });
    assert.equal((await emit(sA, 'bj:subscribe')).error, 'OUTDATED', 'eski sayfa masaya alınmaz');
    assert.match((await note).text, /Sayfayı yenile/, 'eski sayfaya yenilemesi söylenir');
    const r = await emit(sA, 'bj:subscribe', { v: 2 });
    assert.equal(r.ok, true, r.message); assert.equal(r.table.phase, 'bet'); assert.deepEqual(r.table.limits, { minBet: 20, maxBet: 100000, sides: true, sideMin: 20, sideMax: { pp: 10000, t3: 5000, c7: 500, bust: 2000 } });
    assert.equal(r.pays.pp.perfect, 25); assert.equal(r.me.hands.length, 0);
    assert.equal((await emit(sB, 'bj:subscribe', { v: 2 })).ok, true);
  });
  await step('blackjack: girişsiz ziyaretçi masayı izler ama bahis yapamaz', async () => {
    if (!guest) return;
    assert.equal((await emit(guest, 'bj:subscribe', { v: 2 })).ok, true);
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
  const act = (s, move, h = 0) => emit(s, 'bj:act', { roundId: st.round?.id, step: st.round?.step, move, hand: h });
  /** Oyuncunun verilen elinin sırası gelene kadar bekler. */
  const turn = (who, h) => { const mine = (d) => d.hands[h]?.options.length > 0; return mine(me[who]) && st.phase === 'decide' ? me[who] : next(who === 'A' ? sA : sB, 'bj:me', mine, 6000); };
  const over = async (s = sA) => next(s, 'bj:me', (d) => d.over, 8000);

  await step('blackjack: sınır dışı bahis, tek başına yan bahis ve yetersiz bakiye reddedilir', async () => {
    await open();
    const main = 100;
    for (const bad of [{ main: 19 }, { main: 100001 }, { main: 20.5 }, { main, pp: 19 }, { main, pp: 10001 }, { main, t3: 5001 }, { main, c7: 501 }, { main, bust: 2001 }]) assert.equal((await emit(sA, 'bj:bets', bad)).error, 'BET_INVALID', JSON.stringify(bad));
    assert.equal((await emit(sA, 'bj:bets', { main: 5000 })).error, 'INSUFFICIENT_BALANCE');
    const only = await bet(sA, { pp: 50 }); assert.equal(only.me.bets, null);
    assert.equal((await act(sA, 'hit')).ok, false);
  });

  await step('blackjack: ikiye katlayan ve kart alan aynı kartı alır, ödemeler doğru', async () => {
    await open('5S', '9D', '6H', '8C', 'TS');
    const [a0, b0] = [await balance('A'), await balance('B')];
    await bet(sA, { main: 100, bust: 30 }); await bet(sA, { main: 120, bust: 20 }); await bet(sB, { main: 200, c7: 20 });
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
    assert.equal(await balance('A'), a0 - 260 + 480); assert.equal(await balance('B'), b0 - 220 + 400);
  });
  await step('blackjack: kapalı kart ve sıradaki kartlar açılmadan gönderilmez', async () => {
    const seen = log.findIndex((d) => d.beat?.type === 'reveal');
    assert.ok(seen > 5);
    for (const d of log.slice(0, seen)) assert.ok(!JSON.stringify(d).includes('8C'), 'kapalı kart sızdı');
    assert.ok(log.slice(0, seen).some((d) => d.dealer.length === 2 && d.dealer[1] === null));
    assert.deepEqual(log.find((d) => d.phase === 'decide').cards, ['5S', '6H'], 'sıradaki kart sızdı');
  });

  await step('blackjack: bölünen iki el sırayla oynanır; ikinci el, birincisi bitince ve herkesin kararından sonra kart alır', async () => {
    await open('TS', '6D', 'KH', 'TC', /* A 1. el, B */ '3H', /* A 1. el */ '4S', /* A 2. el */ '9C', /* A 2. el, katladı */ '2D', /* krupiye */ 'KD');
    const [a0, b0] = [await balance('A'), await balance('B')];
    await bet(sA, { main: 100, pp: 20, bust: 20 }); await bet(sB, { main: 100 });
    const results = Promise.all([over(sA), over(sB)]);
    poke(); await phase('decide');
    const hands = () => me.A.hands.map((x) => `${x.at.join('')}${x.done ? `:${x.done}` : ''}${x.options.length ? `?${x.options.join('/')}` : ''}`);
    assert.deepEqual(hands(), ['01?hit/stand/double/split']); assert.equal(me.A.side.pp.hit, '');
    assert.equal((await act(sA, 'split')).ok, true); assert.deepEqual(hands(), ['01'], 'eller, öteki oyuncular karar verince ayrılır');
    await wait(80); assert.equal(st.phase, 'decide', 'öteki oyuncunun kararı beklenir');
    assert.equal((await act(sB, 'hit')).ok, true);
    await turn('A', 0); assert.deepEqual(hands(), ['02?hit/stand/double', '1'], 'ilk kart birinci ele gelir, karar yalnızca ona sorulur');
    assert.deepEqual(me.B.hands[0].at, [0, 1, 2]); assert.equal(me.B.hands[0].done, 'bust');
    assert.match((await act(sA, 'hit', 1)).message, /Sıra bu elde değil/);
    const step = st.round.step;
    assert.equal((await act(sA, 'hit', 0)).ok, true);
    await turn('A', 0); assert.deepEqual(hands(), ['023?hit/stand', '1'], 'kart isteyen birinci el sırada kalır');
    assert.match((await emit(sA, 'bj:act', { roundId: st.round.id, step, move: 'hit', hand: 0 })).message, /süresi doldu/, 'geç ulaşan karar sonraki soruya işlenmez');
    assert.equal((await act(sA, 'stand', 0)).ok, true);
    await turn('A', 1); assert.deepEqual(hands(), ['023:stand', '14?hit/stand/double'], 'birinci el bitince kart ikinci ele gelir');
    assert.equal((await act(sA, 'double', 1)).ok, true);
    const [ra, rb] = await results;
    assert.deepEqual(hands(), ['023:stand', '145:21']); assert.deepEqual(ra.hands.map((x) => [x.outcome, x.bet, x.payout]), [['win', 100, 200], ['win', 200, 400]]);
    assert.equal(ra.side.bust.payout, 40); assert.equal(ra.staked, 340); assert.equal(ra.payout, 640); assert.equal(rb.payout, 0);
    const polls = log.filter((d) => d.beat?.type === 'card' && d.poll).map((d) => d.poll);
    assert.deepEqual(polls[0], { hit: 1, stand: 0, double: 0, split: 1 }); assert.deepEqual(polls[2], { hit: 0, stand: 1, double: 0, split: 0 });
    assert.deepEqual(log.findLast((d) => d.phase === 'result').tally, { win: 1, push: 0, loss: 1 });
    await phase('collect'); await wait(150);
    assert.equal(await balance('A'), a0 - 340 + 640); assert.equal(await balance('B'), b0 - 100);
  });
  await step('blackjack: iki oyuncu da bölerse eller birbirini beklemeden, aynı ortak kartlarla ilerler', async () => {
    await open('8S', '7D', '8H', 'TC', /* ikisinin 1. eli */ 'TH', /* A 2., B 1. */ '5C', /* A 2., B 2. */ 'QS');
    await bet(sA, { main: 100 }); await bet(sB, { main: 100 });
    const results = Promise.all([over(sA), over(sB)]);
    poke(); await phase('decide');
    await act(sA, 'split'); await act(sB, 'split');
    await turn('A', 0); await turn('B', 0);
    await act(sA, 'stand', 0); await act(sB, 'hit', 0);
    await turn('A', 1); assert.equal(me.B.hands[0].done, 'bust'); assert.deepEqual(me.B.hands.map((x) => x.options.length), [0, 0], 'ikinci eli kart bekleyen oyuncuya karar sorulmaz');
    await act(sA, 'hit', 1);
    await turn('B', 1); assert.deepEqual(me.A.hands[1].at, [1, 3, 4]); assert.deepEqual(me.B.hands[1].at, [1, 4]);
    await act(sB, 'stand', 1);
    const [ra, rb] = await results;
    assert.deepEqual(ra.hands.map((x) => x.outcome), ['win', 'bust']); assert.deepEqual(rb.hands.map((x) => x.outcome), ['bust', 'win']);
    assert.equal(ra.payout, 200); assert.equal(rb.payout, 200);
  });
  await step('blackjack: çift ve batma yan bahisleri öder', async () => {
    await open('8S', '6D', '8H', 'TC', 'KH');
    await bet(sA, { main: 100, pp: 20, bust: 20 });
    const done = over(sA); poke(); await phase('decide');
    assert.deepEqual(me.A.side.pp, { bet: 20, hit: 'mixed', payout: 140 });
    await act(sA, 'stand');
    const r = await done; assert.equal(r.side.bust.payout, 40); assert.equal(r.payout, 200 + 140 + 40);
  });

  await step('blackjack: Crazy 7 üçüncü kartla yükselir; duran oyuncu ilk iki kartının ödemesini alır', async () => {
    await open('7H', '9D', '7H', '8C', '7H');
    const [a0, b0] = [await balance('A'), await balance('B')];
    await bet(sA, { main: 100, c7: 20 }); await bet(sB, { main: 100, c7: 20 });
    const results = Promise.all([over(sA), over(sB)]);
    poke(); await phase('decide');
    assert.deepEqual(me.A.side.c7, { bet: 20, hit: 'twoSuited', payout: 20 * 151 });
    const third = next(sA, 'bj:table', (d) => d.beat?.type === 'card' && d.beat.i === 2).then(() => me.A.side.c7.hit);
    assert.equal((await act(sA, 'hit')).ok, true); assert.equal((await act(sB, 'stand')).ok, true);
    assert.equal(await third, 'twoSuited', 'ödeme, kart masaya inmeden yükselmez');
    const [ra, rb] = await results;
    assert.deepEqual(ra.side.c7, { bet: 20, hit: 'threeSuited', payout: 20 * 2001 }); assert.equal(ra.payout, 200 + 40020);
    assert.equal(rb.side.c7.hit, 'twoSuited'); assert.equal(rb.payout, 3020);
    await phase('collect'); await wait(150);
    assert.equal(await balance('A'), a0 - 120 + 40220); assert.equal(await balance('B'), b0 - 120 + 3020);
  });
  await step('blackjack: 7-7 bölünürse ilk ele gelen yedi üçüncü yedi sayılır', async () => {
    await open('7S', 'TD', '7H', '7C', /* A 1. el, B */ '7D', /* A 2. el */ '2C');
    await bet(sA, { main: 100, c7: 20 }); await bet(sB, { main: 100, c7: 20 });
    const results = Promise.all([over(sA), over(sB)]);
    poke(); await phase('decide');
    assert.equal((await act(sA, 'split')).ok, true); assert.equal((await act(sB, 'hit')).ok, true);
    await turn('A', 0); await act(sA, 'stand', 0);
    await turn('A', 1); await act(sA, 'stand', 1);
    const [ra, rb] = await results;
    assert.equal(ra.side.c7.hit, 'three'); assert.equal(ra.payout, 20 * 501);
    assert.equal(rb.side.c7.hit, 'three'); assert.equal(rb.payout, 20 * 501 + 200, 'kart isteyene de aynı kart gelir: 21');
  });
  await step('blackjack: krupiye asla başlayıp blackjack yaparsa üçüncü kart çekilmez, 7-7 kendi ödemesini alır', async () => {
    await open('7S', 'AD', '7H', 'KC', '7D');
    await bet(sA, { main: 100, c7: 20, bust: 20 });
    const done = over(sA); poke(); await phase('insure'); await emit(sA, 'bj:insure', { yes: false });
    const r = await done; assert.equal(r.side.c7.hit, 'two'); assert.equal(r.side.bust.payout, 0); assert.equal(r.payout, 20 * 26);
    assert.ok(!log.some((d) => d.phase === 'decide'));
  });
  await step('blackjack: krupiye onlukla başlarsa karta bakılmaz; blackjack herkes oynadıktan sonra açılır ve katlanan bahsi de alır', async () => {
    await open('5S', 'KD', '6H', 'AC', 'TS');
    const [a0, b0] = [await balance('A'), await balance('B')];
    await bet(sA, { main: 100 }); await bet(sB, { main: 100 });
    const results = Promise.all([over(sA), over(sB)]);
    poke(); await phase('decide');
    assert.ok(!log.some((d) => ['insure', 'peek'].includes(d.phase)), 'onlukta sigorta ve kontrol yok');
    assert.ok(!JSON.stringify(log).includes('AC'), 'kapalı as sızdı');
    await act(sA, 'double'); await act(sB, 'stand');
    const [ra, rb] = await results;
    assert.deepEqual([ra.hands[0].done, ra.hands[0].outcome, ra.staked, ra.payout], ['21', 'lose', 200, 0]); assert.equal(rb.payout, 0);
    assert.equal(log.findLast((d) => d.phase === 'result').dealer.length, 2);
    await phase('collect'); await wait(150);
    assert.equal(await balance('A'), a0 - 200); assert.equal(await balance('B'), b0 - 100);
  });
  await step('blackjack: iki taraf da blackjack yaparsa bahis iade edilir, karar sorulmaz', async () => {
    await open('AS', 'QD', 'KH', 'AC');
    const a0 = await balance('A');
    await bet(sA, { main: 100 });
    const done = over(sA); poke();
    const r = await done; assert.equal(r.hands[0].outcome, 'push'); assert.equal(r.payout, 100);
    assert.ok(!log.some((d) => ['decide', 'insure', 'peek'].includes(d.phase)));
    await phase('collect'); await wait(150); assert.equal(await balance('A'), a0);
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

  await step('blackjack: oyuncunun blackjack\'i 3:2 öder, Eliniz Yandı Bonusu iade edilir; karar vermeyen kalmış sayılır', async () => {
    await open('AS', '6D', 'KH', 'TC');
    const a0 = await balance('A');
    await bet(sA, { main: 100, bust: 50 });
    let done = over(sA); poke();
    const bj = await done; assert.equal(bj.payout, 250 + 50);
    assert.deepEqual(bj.side.bust, { bet: 50, hit: 'back', payout: 50 }, 'oyuncuda blackjack varsa Eliniz Yandı Bonusu iade edilir');
    await phase('collect'); await wait(150);
    assert.equal(log.find((d) => d.phase === 'result').dealer.length, 2, 'krupiye boşuna kart çekmez');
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
      await turn('B', 0);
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

  await step('blackjack: yönetici limitleri daraltır, tablodakini aşamaz; eski sürümün kaydındaki limitler yenilenir', async () => {
    const save = async (patch) => (await configService.update({ games: { blackjack: patch } })).games.blackjack;
    const full = { ...configService.get().games.blackjack };
    let c = await save({ minBet: 1000, maxBet: 200000, sideMax: { c7: 100, pp: 99999, bust: 1 } });
    assert.deepEqual([c.minBet, c.maxBet, c.sideMax], [1000, 100000, { pp: 10000, t3: 5000, c7: 100, bust: 20 }]);
    await open();
    assert.equal((await emit(sA, 'bj:bets', { main: 999 })).error, 'BET_INVALID'); assert.equal((await emit(sA, 'bj:bets', { main: 1000, c7: 101 })).error, 'BET_INVALID');
    assert.deepEqual((await bet(sA, { main: 1000, c7: 20 })).me.bets, { main: 1000, pp: 0, t3: 0, c7: 20, bust: 0 }, 'yan bahsin alt sınırı ana bahisle yükselmez');
    await bet(sA, {});
    c = await save({ minBet: 10, maxBet: 5000, sideMax: 1000 });
    assert.deepEqual(c, full);
  });

  await step('blackjack: yönetici durdurur, sürdürür; kasa toplamları bahis türüne göre tutar', async () => {
    const s = blackjack.admin.state();
    assert.equal(s.stats.rounds, 14); assert.equal(s.stats.bets, 21);
    assert.equal(s.stats.wagered, Object.values(s.stats.by).reduce((n, x) => n + x.wagered, 0));
    assert.equal(s.stats.houseProfit, s.stats.wagered - s.stats.paid); assert.equal(s.stats.by.insurance.paid, 150); assert.equal(s.stats.by.pp.paid, 140); assert.equal(s.stats.by.c7.paid, 40020 + 3020 + 10020 + 10020 + 520);
    assert.equal(blackjack.admin.pause().pauseRequested, true);
    poke(); await phase('paused', 15000);
    const again = next(sA, 'bj:table', (d) => d.phase === 'bet');
    blackjack.admin.resume(); await again;
    const profile = await users.getUser(uid.A, { fresh: true });
    assert.equal(profile.stats.blackjack.played, 13); assert.equal(profile.hasOpenStakes, false); assert.match(profile.recentGames[0].note, /^Sen 11, krupiye 17$/);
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
    await emit(sA, 'bj:subscribe', { v: 2 }); await phase('bet'); script.length = 0;
    await bet(sA, { main: 100, t3: 25 }); T.closing = 1200;
    poke(); await phase('close'); await wait(200);
    assert.equal(await balance('A'), a0 - 125);
    await blackjack.shutdown();
    assert.equal(await balance('A'), a0); assert.equal((await users.getUser(uid.A, { fresh: true })).hasOpenStakes, false);
  });
  sA.disconnect(); sB.disconnect();
}

module.exports = { run };
