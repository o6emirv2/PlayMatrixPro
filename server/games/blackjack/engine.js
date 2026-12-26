'use strict';
/**
 * ONE BlackJack motoru (saf fonksiyonlar): bütün oyuncular aynı ilk iki kartla oynar, herkes kendi kararını verir.
 *
 * Kartlar: "<rütbe><renk>" (Pişti ile aynı kodlar): rütbe 2-9, T(10), J, Q, K, A; renk S(maça) H(kupa) D(karo) C(sinek).
 * Yollar (lanes): "m" ortak eldir; çekilen kart o adımda kart isteyen herkese gelir. Bölenlerin iki eli "a" ve "b"
 * yollarında yine ortak kartlarla ilerler. Bir oyuncunun eli, yolunun ilk `count` kartıdır; duran oyuncunun eli büyümez.
 * Kurallar: 8 deste (her elde yeniden karılır), krupiye 16'ya kadar çeker ve bütün 17'lerde kalır, blackjack 3:2,
 * batmadan altı kart otomatik kazanır, aynı değerdeki iki kart bir kez bölünür (aslara birer kart), bölünen elde
 * ikiye katlama yoktur. Krupiyenin açık kartı as ise sigorta (2:1) sorulur; as ya da onluksa blackjack'e hemen bakılır.
 */
const crypto = require('crypto');

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const SUITS = ['S', 'H', 'D', 'C'];
const FULL_DECK = SUITS.flatMap((s) => RANKS.map((r) => `${r}${s}`));
const DECKS = 8;
const SIX = 6;
const DEALER_STANDS = 17;
const LANES = ['m', 'a', 'b'];

/** Yan bahislerin ödemeleri (1'e karşı), en yüksekten düşüğe. Oranlar 8 destede yaklaşık %94–96 geri öder. */
const SIDE_PAYS = Object.freeze({
  pp: { perfect: 25, color: 12, mixed: 6 },
  t3: { suitedTrips: 100, straightFlush: 40, trips: 30, straight: 10, flush: 5 },
  c7: { threeSuited: 1000, three: 150, twoSuited: 25, two: 14, one: 2 },
  bust: { 8: 250, 7: 100, 6: 50, 5: 9, 4: 2, 3: 1 }
});
const SIDES = Object.keys(SIDE_PAYS);

const rank = (c) => c[0];
const suit = (c) => c[1];
const isRed = (c) => 'HD'.includes(suit(c));
const value = (c) => (rank(c) === 'A' ? 11 : 'TJQK'.includes(rank(c)) ? 10 : Number(rank(c)));

const newShoe = () => Array.from({ length: DECKS }, () => FULL_DECK).flat();

/** Desteden rastgele bir kart çeker. */
function draw(shoe) {
  const i = crypto.randomInt(shoe.length);
  const card = shoe[i];
  shoe[i] = shoe[shoe.length - 1];
  shoe.pop();
  return card;
}

/** Elin değeri; as gerektiğinde 1 sayılır. soft: as hâlâ 11 sayılıyor. */
function count(cards) {
  let total = 0; let aces = 0;
  for (const c of cards) { total += value(c); if (rank(c) === 'A') aces += 1; }
  while (total > 21 && aces) { total -= 10; aces -= 1; }
  return { total, soft: aces > 0 };
}
const isNatural = (cards) => cards.length === 2 && count(cards).total === 21;

/* ----------------------------- Masa ve eller ----------------------------- */
const createTable = () => ({ shoe: newShoe(), dealer: [], lanes: { m: [], a: null, b: null } });
const createHand = (lane, bet, n) => ({ lane, count: n, bet, doubled: false, done: '', move: '' });
const cardsOf = (table, hand) => table.lanes[hand.lane].slice(0, hand.count);

/** Oyuncunun eli dağıtıldı: blackjack karar beklemez. */
function openHand(table, bet) {
  const hand = createHand('m', bet, 2);
  if (isNatural(table.lanes.m)) hand.done = 'bj';
  return hand;
}

/** Elin o anki seçenekleri. */
function options(table, hand) {
  if (hand.done) return [];
  const cards = cardsOf(table, hand);
  if (hand.lane !== 'm' || cards.length > 2) return ['hit', 'stand'];
  return ['hit', 'stand', 'double', ...(value(cards[0]) === value(cards[1]) ? ['split'] : [])];
}

/** Bölme: eldeki iki kart iki ayrı yola ayrılır; yollar masada bir kez açılır. */
function split(table, hand) {
  const [x, y] = table.lanes.m;
  table.lanes.a = table.lanes.a || [x];
  table.lanes.b = table.lanes.b || [y];
  return ['a', 'b'].map((lane) => Object.assign(createHand(lane, hand.bet, 1), { move: 'split' }));
}

/** Karar adımı kapandı: kararını vermeyen kalmış sayılır. Dönüş: kart dağıtılacak yollar. */
function closeStep(hands) {
  const open = hands.filter((h) => !h.done);
  for (const h of open) if (!h.move || h.move === 'stand') Object.assign(h, { done: 'stand', move: '' });
  return LANES.filter((lane) => open.some((h) => h.lane === lane && !h.done));
}

/** Yola yeni kart geldi: onu bekleyen ellere işlenir. */
function received(table, lane, hands) {
  for (const h of hands) {
    if (h.lane !== lane || h.done) continue;
    h.count += 1;
    const cards = cardsOf(table, h);
    const { total } = count(cards);
    if (total > 21) h.done = 'bust';
    else if (h.count === SIX) h.done = 'six';
    else if (total === 21) h.done = '21';
    else if (h.move === 'double') h.done = 'double';
    else if (h.move === 'split' && rank(cards[0]) === 'A') h.done = 'stand';
    h.move = '';
  }
}

const dealerDraws = (dealer) => count(dealer).total < DEALER_STANDS;
/** Sonucu krupiyenin eline bağlı el mi? */
const needsDealer = (hand) => ['stand', '21', 'double'].includes(hand.done);

/** Elin sonucu ve bahsin kaç katının geri ödeneceği. */
function outcomeOf(table, hand) {
  const cards = cardsOf(table, hand);
  const mine = count(cards).total;
  const house = count(table.dealer).total;
  const houseNatural = isNatural(table.dealer);
  if (mine > 21) return { outcome: 'bust', pays: 0 };
  if (hand.done === 'bj') return houseNatural ? { outcome: 'push', pays: 1 } : { outcome: 'bj', pays: 2.5 };
  if (houseNatural) return { outcome: 'lose', pays: 0 };
  if (hand.done === 'six') return { outcome: 'six', pays: 2 };
  if (house > 21 || mine > house) return { outcome: 'win', pays: 2 };
  return mine === house ? { outcome: 'push', pays: 1 } : { outcome: 'lose', pays: 0 };
}

/* ----------------------------- Yan bahisler ----------------------------- */
/** Oyuncunun iki kartı: aynı kart, aynı renkten çift ya da karışık çift. */
function perfectPairs([x, y]) {
  if (rank(x) !== rank(y)) return '';
  return suit(x) === suit(y) ? 'perfect' : isRed(x) === isRed(y) ? 'color' : 'mixed';
}

/** Oyuncunun iki kartı ve krupiyenin açık kartıyla poker eli; as başta ve sonda sayılır. */
function twentyOnePlusThree(cards) {
  const v = cards.map((c) => RANKS.indexOf(rank(c))).sort((a, b) => a - b);
  const flush = cards.every((c) => suit(c) === suit(cards[0]));
  const trips = v[0] === v[2];
  const straight = (v[1] === v[0] + 1 && v[2] === v[1] + 1) || (v[0] === 0 && v[1] === 1 && v[2] === 12);
  if (trips) return flush ? 'suitedTrips' : 'trips';
  if (straight) return flush ? 'straightFlush' : 'straight';
  return flush ? 'flush' : '';
}

/** Aynı üç kart içindeki yediler. */
function crazySeven(cards) {
  const sevens = cards.filter((c) => rank(c) === '7');
  if (!sevens.length) return '';
  if (sevens.length === 1) return 'one';
  const suited = sevens.every((c) => suit(c) === suit(sevens[0]));
  return `${sevens.length === 3 ? 'three' : 'two'}${suited ? 'Suited' : ''}`;
}

/** Krupiyenin kaç kartla battığı; batmadıysa boş. */
const bustBonus = (dealer) => (count(dealer).total > 21 ? String(Math.min(8, dealer.length)) : '');

/** İlk üç kartla sonuçlanan yan bahisler. */
function firstSides(table) {
  const three = [...table.lanes.m.slice(0, 2), table.dealer[0]];
  return { pp: perfectPairs(three), t3: twentyOnePlusThree(three), c7: crazySeven(three) };
}

/** Bahis yokken masanın eli için sade temel strateji: kart al ya da kal. */
function advise(cards, up) {
  const { total, soft } = count(cards);
  const d = value(up);
  if (soft) return total <= 17 || (total === 18 && d >= 9) ? 'hit' : 'stand';
  if (total <= 11) return 'hit';
  if (total === 12) return d >= 4 && d <= 6 ? 'stand' : 'hit';
  return total >= 17 || d <= 6 ? 'stand' : 'hit';
}

module.exports = { DECKS, SIDES, SIDE_PAYS, value, count, isNatural, newShoe, draw, createTable, createHand, cardsOf, openHand, options, split, closeStep, received, dealerDraws, needsDealer, outcomeOf, perfectPairs, twentyOnePlusThree, crazySeven, bustBonus, firstSides, advise };
