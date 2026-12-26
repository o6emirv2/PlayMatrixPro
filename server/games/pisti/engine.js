'use strict';
/**
 * Pişti motoru (saf fonksiyonlar): 2 ya da 4 oyuncu, 52 ya da 104 kart, puan hedefi.
 *
 * Kartlar: "<rütbe><renk>" — rütbe: 2-9, T(10), J(vale), Q(kız), K(papaz), A(as); renk: S(maça) H(kupa) D(karo) C(sinek).
 * Takım: 4 oyuncuda karşılıklı oturanlar eştir, aldıkları kartlar ve puanları ortaktır. 2 oyuncuda herkes tek başınadır.
 * Dağıtım: yere deste başına 4 kart (en üstteki açık, diğerleri kapalı; açık kart vale olamaz), her oyuncuya 4 kart.
 * Eller bitince desteden 4'er kart dağıtılır; iki deste boyunda da kart artmaz.
 * Alma: yerdeki en üst kartla aynı rütbe ya da vale atan oyuncu yerdeki tüm kartları alır.
 * Pişti: yerde tek kart varken aynı rütbeyle almak +10, vale üstüne vale +20.
 * Puan: her as 1, her vale 1, her sinek 2'li 2, her karo 10'lu 3 puan; alındığı anda takımın havuzuna yazılır.
 * Deste bitince yerde kalan kartlar son alana, kart çoğunluğunun 3 puanı çok kart alana gider.
 * Bitiş: havuzu puan hedefine ilk ulaşan ya da geçen takım o anda kazanır. Kimse ulaşmadıysa kartlar yeniden karılır,
 * havuzlar korunur ve sıradaki oyuncu başlar. Puan her seferinde tek takıma yazıldığından oyun berabere bitmez.
 */
const crypto = require('crypto');

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const SUITS = ['S', 'H', 'D', 'C'];
const FULL_DECK = SUITS.flatMap((s) => RANKS.map((r) => `${r}${s}`));
const HAND = 4;
const MAJORITY = 3;
const TARGET = Object.freeze({ min: 50, max: 500 });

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

/** Yeni oyun. players: oynama sırasıyla uid listesi (2 ya da 4), decks: deste sayısı (1 ya da 2), target: puan hedefi. */
function create(players, decks, target) {
  const g = {
    players: players.slice(),
    decks,
    target,
    deckNo: 0,
    hands: {},
    teams: [0, 1].map(() => ({ cards: [], score: { cards: 0, aces: 0, jacks: 0, twoClubs: 0, tenDiamonds: 0, majority: 0, pisti: 0, pistiCount: 0, total: 0 } })),
    plays: 0,
    log: [],
    over: false,
    winner: null
  };
  openDeck(g);
  return g;
}

/** Kartları karıp yeni desteyi açar. Her destede sıradaki oyuncu başlar; takımların puan havuzu korunur. */
function openDeck(g) {
  const deck = shuffle(Array.from({ length: g.decks }, () => FULL_DECK).flat());
  const pile = deck.splice(deck.length - 4 * g.decks);
  const open = pile.length - 1;
  if (rank(pile[open]) === 'J') { // açık kart vale olamaz: destedeki rastgele bir kartla yer değiştirir
    const others = deck.flatMap((c, i) => (rank(c) === 'J' ? [] : [i]));
    const i = others[crypto.randomInt(others.length)];
    [pile[open], deck[i]] = [deck[i], pile[open]];
  }
  for (const team of g.teams) team.cards = [];
  Object.assign(g, {
    deck,
    pile,
    hidden: open,
    turn: g.players[g.deckNo % g.players.length],
    lastCapturer: null,
    deckNo: g.deckNo + 1,
    round: 1,
    rounds: deck.length / (HAND * g.players.length),
    seen: [pile[open]]
  });
  deal(g);
}

/** Her oyuncuya desteden 4 kart verir. */
function deal(g) { for (const uid of g.players) g.hands[uid] = g.deck.splice(g.deck.length - HAND); }

/** Pişti'de elindeki her kart oynanabilir; yalnızca sıra ve kartın elde olması aranır. */
const canPlay = (g, uid, card) => !g.over && g.turn === uid && g.hands[uid].includes(card);

/** Kartları ve ek puanı takımın havuzuna yazar; hedefe ulaşıldıysa oyunu bitirir. Dönüş: kazanılan puan. */
function credit(g, team, { cards = [], pisti = 0, majority = 0 }) {
  const { cards: won, score: s } = g.teams[team];
  const before = s.total;
  won.push(...cards);
  s.cards += cards.length;
  for (const c of cards) s[{ A: 'aces', J: 'jacks' }[rank(c)] || { '2C': 'twoClubs', TD: 'tenDiamonds' }[c]] += cardPoints(c);
  s.pisti += pisti;
  if (pisti) s.pistiCount += 1;
  s.majority += majority;
  s.total = s.aces + s.jacks + s.twoClubs + s.tenDiamonds + s.majority + s.pisti;
  if (s.total >= g.target) { g.over = true; g.winner = g.players[team]; }
  return s.total - before;
}

/**
 * Kart oynar. Dönüş: { capture, pisti (0|10|20), taken: [kartlar], revealed: [kapalı kartlar], gain, dealt, deckEnd, over }
 * deckEnd: deste bittiyse { leftover: { uid, cards, gain } | null, majority: { uid, points } | null }
 */
function play(g, uid, card) {
  if (!canPlay(g, uid, card)) throw new Error('ILLEGAL');
  const hand = g.hands[uid];
  hand.splice(hand.indexOf(card), 1);
  g.plays += 1;
  g.seen.push(card);
  const top = g.pile[g.pile.length - 1] || null;
  const res = { capture: false, pisti: 0, taken: [], revealed: [], gain: 0, dealt: false, deckEnd: null, over: false };
  if (top && (rank(card) === rank(top) || rank(card) === 'J')) {
    res.capture = true;
    if (g.pile.length === 1 && rank(card) === rank(top)) res.pisti = rank(card) === 'J' ? 20 : 10;
    res.revealed = g.pile.slice(0, g.hidden);
    res.taken = g.pile.concat(card);
    g.seen.push(...res.revealed);
    g.pile = [];
    g.hidden = 0;
    g.lastCapturer = uid;
    res.gain = credit(g, teamOf(g, uid), { cards: res.taken, pisti: res.pisti });
  } else {
    g.pile.push(card);
  }
  g.turn = nextOf(g, uid); // eller bittiğinde sıra ilk oyuncuya dönmüş olur; dağıtımdan sonra yine o başlar
  g.log.push({ uid, card, capture: res.capture, pisti: res.pisti, count: res.taken.length });
  if (g.log.length > 12) g.log.shift();
  if (!g.over && !g.players.some((p) => g.hands[p].length)) {
    res.dealt = true;
    if (g.deck.length) { deal(g); g.round += 1; } else res.deckEnd = closeDeck(g);
  }
  if (g.over) { res.over = true; res.dealt = false; }
  return res;
}

/** Deste bitti: yerde kalanlar ve çoğunluk puanı yazılır. Hedefe ulaşan yoksa yeni deste açılır. */
function closeDeck(g) {
  const end = { leftover: null, majority: null };
  if (g.pile.length && g.lastCapturer) {
    const cards = g.pile.slice();
    g.pile = [];
    g.hidden = 0;
    end.leftover = { uid: g.lastCapturer, cards, gain: credit(g, teamOf(g, g.lastCapturer), { cards }) };
  }
  const [a, b] = g.teams.map((t) => t.cards.length);
  if (!g.over && a !== b) {
    const team = a > b ? 0 : 1;
    credit(g, team, { majority: MAJORITY });
    end.majority = { uid: g.players[team], points: MAJORITY };
  }
  if (!g.over) openDeck(g);
  return end;
}

module.exports = { HAND, TARGET, rank, isCard, cardPoints, create, play, teamOf, nextOf };
