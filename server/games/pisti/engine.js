'use strict';
/**
 * Pişti motoru (saf fonksiyonlar): 2 ya da 4 oyuncu, 52 ya da 104 kart.
 *
 * Kartlar: "<rütbe><renk>" — rütbe: 2-9, T(10), J(vale), Q(kız), K(papaz), A(as); renk: S(maça) H(kupa) D(karo) C(sinek).
 * Takım: 4 oyuncuda karşılıklı oturanlar eştir, aldıkları kartlar ve puanları ortaktır. 2 oyuncuda herkes tek başınadır.
 * Dağıtım: yere deste başına 4 kart (en üstteki açık, diğerleri kapalı; açık kart vale olamaz), her oyuncuya 4 kart.
 * Eller bitince desteden 4'er kart dağıtılır; iki deste boyunda da kart artmaz.
 * Alma: yerdeki en üst kartla aynı rütbe ya da vale atan oyuncu yerdeki tüm kartları alır.
 * Pişti: yerde tek kart varken aynı rütbeyle almak +10, vale üstüne vale +20.
 * Puan: her as 1, her vale 1, her sinek 2'li 2, her karo 10'lu 3, kart çoğunluğu 3 puan. Yerde kalan son kartlar son alana gider.
 */
const crypto = require('crypto');

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const SUITS = ['S', 'H', 'D', 'C'];
const FULL_DECK = SUITS.flatMap((s) => RANKS.map((r) => `${r}${s}`));
const HAND = 4;
const MAJORITY = 3;

const rank = (c) => c[0];
const isCard = (c) => typeof c === 'string' && c.length === 2 && RANKS.includes(c[0]) && SUITS.includes(c[1]);

function cardPoints(c) {
  if (c === '2C') return 2;
  if (c === 'TD') return 3;
  if (rank(c) === 'A' || rank(c) === 'J') return 1;
  return 0;
}

function shuffle(cards) {
  const a = cards.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const teamOf = (g, uid) => g.players.indexOf(uid) % 2;
const nextOf = (g, uid) => g.players[(g.players.indexOf(uid) + 1) % g.players.length];

/** Yeni oyun. players: oynama sırasıyla uid listesi (2 ya da 4), decks: deste sayısı (1 ya da 2). */
function create(players, decks = 1) {
  const deck = shuffle(Array.from({ length: decks }, () => FULL_DECK).flat());
  const pile = deck.splice(deck.length - 4 * decks);
  const open = pile.length - 1;
  if (rank(pile[open]) === 'J') { // açık kart vale olamaz: destedeki rastgele bir kartla yer değiştirir
    const others = deck.flatMap((c, i) => (rank(c) === 'J' ? [] : [i]));
    const i = others[crypto.randomInt(others.length)];
    [pile[open], deck[i]] = [deck[i], pile[open]];
  }
  const g = {
    players: players.slice(),
    decks,
    deck,
    pile,
    hidden: open,
    hands: {},
    teams: [0, 1].map(() => ({ cards: [], pisti: 0, jackPisti: 0 })),
    turn: players[0],
    lastCapturer: null,
    round: 1,
    rounds: deck.length / (HAND * players.length),
    plays: 0,
    seen: [pile[open]],
    log: [],
    over: false
  };
  deal(g);
  return g;
}

/** Her oyuncuya desteden 4 kart verir. */
function deal(g) { for (const uid of g.players) g.hands[uid] = g.deck.splice(g.deck.length - HAND); }

/** Pişti'de elindeki her kart oynanabilir; yalnızca sıra ve kartın elde olması aranır. */
const canPlay = (g, uid, card) => !g.over && g.turn === uid && g.hands[uid].includes(card);

/**
 * Kart oynar. Dönüş: { capture, pisti (0|10|20), taken: [kartlar], revealed: [kapalı kartlar], dealt, over, leftover? }
 */
function play(g, uid, card) {
  if (!canPlay(g, uid, card)) throw new Error('ILLEGAL');
  const hand = g.hands[uid];
  const mine = g.teams[teamOf(g, uid)];
  hand.splice(hand.indexOf(card), 1);
  g.plays += 1;
  g.seen.push(card);
  const top = g.pile[g.pile.length - 1] || null;
  const res = { capture: false, pisti: 0, taken: [], revealed: [], dealt: false, over: false };
  if (top && (rank(card) === rank(top) || rank(card) === 'J')) {
    res.capture = true;
    if (g.pile.length === 1 && rank(card) === rank(top)) {
      res.pisti = rank(card) === 'J' ? 20 : 10;
      if (res.pisti === 20) mine.jackPisti += 1; else mine.pisti += 1;
    }
    res.revealed = g.pile.slice(0, g.hidden);
    res.taken = g.pile.concat(card);
    mine.cards.push(...res.taken);
    g.seen.push(...res.revealed);
    g.pile = [];
    g.hidden = 0;
    g.lastCapturer = uid;
  } else {
    g.pile.push(card);
  }
  g.turn = nextOf(g, uid); // eller bittiğinde sıra ilk oyuncuya dönmüş olur; dağıtımdan sonra yine o başlar
  g.log.push({ uid, card, capture: res.capture, pisti: res.pisti, count: res.taken.length });
  if (g.log.length > 12) g.log.shift();
  if (g.players.some((p) => g.hands[p].length)) return res;
  if (g.deck.length) {
    deal(g);
    g.round += 1;
    res.dealt = true;
    return res;
  }
  if (g.pile.length && g.lastCapturer) { // yerde kalanlar son alana gider
    res.leftover = { uid: g.lastCapturer, cards: g.pile.slice() };
    g.teams[teamOf(g, g.lastCapturer)].cards.push(...g.pile);
    g.pile = [];
    g.hidden = 0;
  }
  g.over = true;
  res.over = true;
  return res;
}

/** İki takımın puan dökümü. withMajority=false ise çoğunluk puanı (oyun bitmeden) eklenmez. */
function score(g, withMajority = true) {
  const count = (cards, test) => cards.filter(test).length;
  return g.teams.map(({ cards, pisti, jackPisti }, i) => {
    const s = {
      cards: cards.length,
      aces: count(cards, (c) => rank(c) === 'A'),
      jacks: count(cards, (c) => rank(c) === 'J'),
      twoClubs: count(cards, (c) => c === '2C') * 2,
      tenDiamonds: count(cards, (c) => c === 'TD') * 3,
      majority: withMajority && cards.length > g.teams[1 - i].cards.length ? MAJORITY : 0,
      pisti: pisti * 10 + jackPisti * 20,
      pistiCount: pisti + jackPisti
    };
    s.total = s.aces + s.jacks + s.twoClubs + s.tenDiamonds + s.majority + s.pisti;
    return s;
  });
}

/** Oyun sonu: { winner: kazanan takımdan bir oyuncu ya da null, draw, scores: [takım, takım] } */
function result(g) {
  const scores = score(g);
  const diff = scores[0].total - scores[1].total;
  return { winner: diff ? g.players[diff > 0 ? 0 : 1] : null, draw: !diff, scores };
}

module.exports = { HAND, rank, isCard, cardPoints, create, play, score, result, teamOf, nextOf };
