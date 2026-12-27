'use strict';
/**
 * ONE BlackJack motoru (saf fonksiyonlar): bütün oyuncular aynı ilk iki kartla oynar, herkes kendi kararını verir.
 *
 * Kartlar: "<rütbe><renk>" (Pişti ile aynı kodlar): rütbe 2-9, T(10), J, Q, K, A; renk S(maça) H(kupa) D(karo) C(sinek).
 * Ortak sıra (table.cards): ilk iki kart ve sonradan çekilen bütün kartlar. Her adımda tek kart çekilir, o adımda kart
 * bekleyen herkese gelir. El, kartlarının sıradaki yerlerini tutar (hand.at); duran oyuncunun eli büyümez.
 * Bölünen iki el sırayla oynanır: birinci el bitmeden ikincisi ne kart alır ne de karar sorar.
 * Kurallar: 8 deste (her elde yeniden karılır), krupiye 16'ya kadar çeker ve bütün 17'lerde kalır, blackjack 3:2,
 * batmadan altı kart otomatik kazanır, her elin ilk iki kartında ikiye katlanır, aynı değerdeki iki kart bir kez
 * bölünür (aslara birer kart). Krupiyenin açık kartı as ise sigorta (2:1) sorulur ve blackjack'e hemen bakılır.
 * Onluksa bakılmaz: blackjack herkes oynadıktan sonra açılır, katlanan ve bölünen bahisler de kaybeder.
 */
const crypto = require('crypto');

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const SUITS = ['S', 'H', 'D', 'C'];
const FULL_DECK = SUITS.flatMap((s) => RANKS.map((r) => `${r}${s}`));
const DECKS = 8;
const SIX = 6;
const DEALER_STANDS = 17;

/** Yan bahislerin ödemeleri (1'e karşı), en yüksekten düşüğe. 8 destede uzun vadede yaklaşık %94–96'sı geri döner. */
const SIDE_PAYS = Object.freeze({
  pp: { perfect: 25, color: 12, mixed: 6 },
  t3: { suitedTrips: 100, straightFlush: 40, trips: 30, straight: 10, flush: 5 },
  c7: { threeSuited: 2000, three: 500, twoSuited: 150, two: 25, one: 5 },
  bust: { 8: 250, 7: 100, 6: 50, 5: 9, 4: 2, 3: 1 }
});
const SIDES = Object.keys(SIDE_PAYS);
/** Her bahsin limiti (MC): [en az, en çok]. Panelden daraltılabilir ama aşılamaz. */
const LIMITS = Object.freeze({ main: [20, 100_000], pp: [20, 10_000], t3: [20, 5000], c7: [20, 500], bust: [20, 2000] });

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
/** main: bölmeyenlerin eli ortak sıranın ilk kaç kartı; masayı izleyen de bu eli görür. */
const createTable = () => ({ shoe: newShoe(), dealer: [], cards: [], main: 2 });
/** cut: bölünerek açılan el. */
const createHand = (at, bet, cut = false) => ({ at, bet, cut, doubled: false, done: '', move: '' });
const cardsOf = (table, hand) => hand.at.map((i) => table.cards[i]);
const mainCards = (table) => table.cards.slice(0, table.main);
/** Oyuncunun sıradaki eli. */
const activeOf = (hands) => hands.find((h) => !h.done);

/** Oyuncunun eli dağıtıldı: blackjack karar beklemez. */
function openHand(table, bet) {
  const hand = createHand([0, 1], bet);
  if (isNatural(cardsOf(table, hand))) hand.done = 'bj';
  return hand;
}

/** Elin o anki seçenekleri. Bölünen el ikinci kartını karar sorulmadan alır. */
function options(table, hand) {
  if (hand.done || hand.at.length < 2) return [];
  if (hand.at.length > 2) return ['hit', 'stand'];
  const [x, y] = cardsOf(table, hand);
  return ['hit', 'stand', 'double', ...(!hand.cut && value(x) === value(y) ? ['split'] : [])];
}

/** Bölme: iki kart iki ayrı ele ayrılır. */
const split = (hand) => hand.at.map((i) => createHand([i], hand.bet, true));

/**
 * Karar adımı kapandı: kararını vermeyen kalmış sayılır. seats: oyuncuların elleri.
 * Dönüş: kart bekleyen eller; birinci elinde kalan oyuncunun ikinci eli bu adımın kartını alır.
 */
function closeStep(seats) {
  return seats.map((hands) => {
    const h = activeOf(hands);
    if (h && h.at.length > 1 && (!h.move || h.move === 'stand')) Object.assign(h, { done: 'stand', move: '' });
    return activeOf(hands);
  }).filter(Boolean);
}

/** Ortak sıraya eklenen son kart, onu bekleyen ellere işlenir. */
function received(table, takers) {
  const last = table.cards.length - 1;
  for (const h of takers) {
    h.at.push(last);
    if (!h.cut) table.main = h.at.length;
    const cards = cardsOf(table, h);
    const { total } = count(cards);
    if (total > 21) h.done = 'bust';
    else if (cards.length === SIX) h.done = 'six';
    else if (total === 21) h.done = '21';
    else if (h.move === 'double') h.done = 'double';
    else if (h.cut && rank(cards[0]) === 'A') h.done = 'stand';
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
  if (hand.done === 'six') return { outcome: 'six', pays: 2 };
  if (hand.done === 'bj') return houseNatural ? { outcome: 'push', pays: 1 } : { outcome: 'bj', pays: 2.5 };
  if (houseNatural) return { outcome: 'lose', pays: 0 };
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

/** Ele ilk karttan başlayarak art arda gelen yediler: ilk kart, ilk iki kart ya da ilk üç kart. */
function crazySeven(cards) {
  const other = cards.findIndex((c) => rank(c) !== '7');
  const sevens = other < 0 ? cards : cards.slice(0, other);
  if (sevens.length < 2) return sevens.length ? 'one' : '';
  return `${sevens.length === 3 ? 'three' : 'two'}${sevens.every((c) => suit(c) === suit(sevens[0])) ? 'Suited' : ''}`;
}
/** Oyuncuya gelen ilk üç kart; bölen oyuncuda üçüncüsü, ilk eline gelen karttır. */
const firstThree = (table, [hand]) => table.cards.slice(0, hand.at.includes(2) ? 3 : 2);

/** Krupiyenin kaç kartla battığı; batmadıysa boş. */
const bustBonus = (dealer) => (count(dealer).total > 21 ? String(Math.min(8, dealer.length)) : '');

/** Kartlar dağıtılınca belli olan yan bahisler. Crazy 7, elin üçüncü kartıyla yükselebilir. */
function firstSides(table) {
  const two = table.cards.slice(0, 2);
  return { pp: perfectPairs(two), t3: twentyOnePlusThree([...two, table.dealer[0]]), c7: crazySeven(two) };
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

module.exports = { DECKS, SIDES, SIDE_PAYS, LIMITS, value, count, isNatural, newShoe, draw, createTable, createHand, cardsOf, mainCards, activeOf, openHand, options, split, closeStep, received, dealerDraws, needsDealer, outcomeOf, perfectPairs, twentyOnePlusThree, crazySeven, firstThree, bustBonus, firstSides, advise };
