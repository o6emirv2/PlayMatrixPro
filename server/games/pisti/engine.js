'use strict';
/**
 * Pişti motoru (2 oyuncu, tek deste, saf fonksiyonlar).
 *
 * Kartlar: "<rütbe><renk>" — rütbe: 2-9, T(10), J(vale), Q(kız), K(papaz), A(as); renk: S(maça) H(kupa) D(karo) C(sinek).
 * Dağıtım: yere 4 kart (3 kapalı + 1 açık; açık kart vale olamaz), her oyuncuya 4 kart. Eller bitince desteden 4'er kart.
 * Alma: yerdeki en üst kartla aynı rütbe ya da vale atan oyuncu yerdeki tüm kartları alır.
 * Pişti: yerde tek kart varken aynı rütbeyle almak +10, vale üstüne vale +20.
 * Puan: her as 1, her vale 1, sinek 2'li 2, karo 10'lu 3, kart çoğunluğu (27+) 3 puan. Son kalan kartlar son alana gider.
 */
const crypto = require('crypto');

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const SUITS = ['S', 'H', 'D', 'C'];
const FULL_DECK = SUITS.flatMap((s) => RANKS.map((r) => `${r}${s}`));
const HAND = 4;

const rank = (c) => c[0];
const suit = (c) => c[1];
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

/**
 * Yeni oyun. players: [firstUid, secondUid] — ilk oynayan dizinin ilk elemanıdır.
 */
function create(players, deck = shuffle(FULL_DECK)) {
  const d = deck.slice();
  const pile = d.splice(d.length - 4, 4);
  // açık kart vale olmamalı: valeyi desteye karıştırıp vale olmayan bir kartla değiştir
  let guard = 0;
  while (rank(pile[3]) === 'J' && guard < 60) {
    const idx = d.findIndex((c) => rank(c) !== 'J');
    const tmp = pile[3]; pile[3] = d[idx]; d[idx] = tmp;
    guard += 1;
  }
  const hands = {};
  for (const uid of players) hands[uid] = d.splice(d.length - HAND, HAND);
  const captured = {};
  for (const uid of players) captured[uid] = { cards: [], pisti: 0, jackPisti: 0 };
  return {
    players: players.slice(),
    deck: d,
    pile,
    hidden: 3,
    hands,
    captured,
    turn: players[0],
    lastCapturer: null,
    round: 1,
    rounds: 1 + Math.floor(d.length / (HAND * players.length)),
    plays: 0,
    seen: [pile[3]],
    log: [],
    over: false
  };
}

const other = (g, uid) => g.players.find((p) => p !== uid);

/** Oynanabilir mi? Pişti'de elindeki her kart oynanabilir. */
function canPlay(g, uid, card) {
  return !g.over && g.turn === uid && (g.hands[uid] || []).includes(card);
}

/**
 * Kart oynar. Dönüş: { card, capture, pisti (0|10|20), taken: [kartlar], revealed: [kapalı kartlar], dealt: bool, over: bool }
 */
function play(g, uid, card) {
  if (!canPlay(g, uid, card)) throw new Error('ILLEGAL');
  const hand = g.hands[uid];
  hand.splice(hand.indexOf(card), 1);
  g.plays += 1;
  g.seen.push(card);
  const top = g.pile[g.pile.length - 1] || null;
  const res = { uid, card, capture: false, pisti: 0, taken: [], revealed: [], dealt: false, over: false, top };
  if (top && (rank(card) === rank(top) || rank(card) === 'J')) {
    res.capture = true;
    if (g.pile.length === 1 && rank(card) === rank(top)) {
      res.pisti = rank(card) === 'J' ? 20 : 10;
      if (res.pisti === 20) g.captured[uid].jackPisti += 1; else g.captured[uid].pisti += 1;
    }
    if (g.hidden > 0) res.revealed = g.pile.slice(0, g.hidden);
    res.taken = g.pile.concat(card);
    g.captured[uid].cards.push(...res.taken);
    for (const c of res.revealed) g.seen.push(c);
    g.pile = [];
    g.hidden = 0;
    g.lastCapturer = uid;
  } else {
    g.pile.push(card);
  }
  g.turn = other(g, uid);
  g.log.push({ uid, card, capture: res.capture, pisti: res.pisti, count: res.taken.length });
  if (g.log.length > 12) g.log.shift();
  // eller bitti mi?
  if (g.players.every((p) => g.hands[p].length === 0)) {
    if (g.deck.length >= HAND * g.players.length) {
      // dağıtım her zaman ilk oyuncudan başlar; sıra zaten ilk oyuncuya dönmüştür
      for (const p of g.players) g.hands[p] = g.deck.splice(g.deck.length - HAND, HAND);
      g.round += 1;
      res.dealt = true;
    } else {
      // son: yerde kalanlar son alana
      if (g.pile.length && g.lastCapturer) {
        res.leftover = { uid: g.lastCapturer, cards: g.pile.slice() };
        if (g.hidden > 0) res.revealed = res.revealed.concat(g.pile.slice(0, g.hidden));
        g.captured[g.lastCapturer].cards.push(...g.pile);
        g.pile = [];
        g.hidden = 0;
      }
      g.over = true;
      res.over = true;
    }
  }
  return res;
}

/** Puan dökümü. withMajority=false ise çoğunluk puanı (oyun bitmeden) eklenmez. */
function score(g, withMajority = true) {
  const out = {};
  for (const uid of g.players) {
    const c = g.captured[uid];
    const aces = c.cards.filter((x) => rank(x) === 'A').length;
    const jacks = c.cards.filter((x) => rank(x) === 'J').length;
    const twoClubs = c.cards.includes('2C') ? 2 : 0;
    const tenDiamonds = c.cards.includes('TD') ? 3 : 0;
    const pisti = c.pisti * 10 + c.jackPisti * 20;
    out[uid] = { cards: c.cards.length, aces, jacks, twoClubs, tenDiamonds, majority: 0, pisti, pistiCount: c.pisti + c.jackPisti, total: 0 };
  }
  if (withMajority) {
    const [a, b] = g.players;
    if (out[a].cards > out[b].cards) out[a].majority = 3;
    else if (out[b].cards > out[a].cards) out[b].majority = 3;
  }
  for (const uid of g.players) {
    const s = out[uid];
    s.total = s.aces + s.jacks + s.twoClubs + s.tenDiamonds + s.majority + s.pisti;
  }
  return out;
}

/** Kazanan: { winner: uid|null, draw: bool, scores } */
function result(g) {
  const scores = score(g, true);
  const [a, b] = g.players;
  if (scores[a].total === scores[b].total) return { winner: null, draw: true, scores };
  return { winner: scores[a].total > scores[b].total ? a : b, draw: false, scores };
}

module.exports = { RANKS, SUITS, FULL_DECK, HAND, rank, suit, isCard, cardPoints, shuffle, create, play, score, result, other, canPlay };
