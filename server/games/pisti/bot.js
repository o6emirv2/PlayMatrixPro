'use strict';
/**
 * Pişti botu — dürüst oynar: rakibin elini ve destenin sırasını görmez.
 * Yalnızca kendi elini, yerdeki açık kartı ve "hatırladığı" oynanmış kartları kullanır.
 *   mistakePct : bu olasılıkla rastgele kart atar (insan hatası)
 *   memoryPct  : oynanan her kartı bu olasılıkla hatırlar (oyun boyunca tutarlı)
 * Karar: alabiliyorsa yerdeki kartların değerini ve pişti fırsatını tartar; alamıyorsa rakibin bir
 * sonraki elde yeri alma ve pişti yapma olasılığını hesaplayıp beklenen kaybı en aza indiren kartı atar.
 */
const { rank, cardPoints, other } = require('./engine');

const MAJORITY_WEIGHT = 0.12;
const HIDDEN_CARD_VALUE = 0.32; // kapalı bir kartın ortalama puan beklentisi (16 puan / ~50 kart)

function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h;
}

/** Rakibin k kartlık elinde, U bilinmeyen kart içindeki m "tehlikeli" karttan en az biri olma olasılığı. */
function pAny(U, m, k) {
  if (m <= 0 || k <= 0 || U <= 0) return 0;
  if (m >= U) return 1;
  let none = 1;
  for (let i = 0; i < k; i += 1) {
    if (U - i <= 0) break;
    none *= Math.max(0, (U - m - i)) / (U - i);
  }
  return 1 - none;
}

const pileValue = (cards) => cards.reduce((s, c) => s + cardPoints(c), 0);

function chooseCard(game, uid, params = {}, seed = '') {
  const hand = game.hands[uid];
  if (!hand || !hand.length) return null;
  if (hand.length === 1) return hand[0];
  const mistake = Math.min(90, Math.max(0, Number(params.mistakePct) || 0)) / 100;
  if (Math.random() < mistake) return hand[Math.floor(Math.random() * hand.length)];
  const memory = Math.min(100, Math.max(0, Number(params.memoryPct ?? 100))) / 100;

  const pile = game.pile;
  const top = pile[pile.length - 1] || null;
  const visiblePile = pile.slice(game.hidden);
  // Hatırlanan kartlar: elindekiler + açık en üst kart + belleğinden geçenler
  const known = new Set(hand);
  if (top) known.add(top);
  for (const c of game.seen) if (memory >= 1 || (fnv(`${seed}:${c}`) / 4294967296) < memory) known.add(c);
  const unknownCount = 52 - known.size;
  const countUnknown = (r) => { let n = 4; for (const c of known) if (rank(c) === r) n -= 1; return Math.max(0, n); };
  const opp = other(game, uid);
  const oppCards = game.hands[opp].length || (game.deck.length ? 4 : 0);
  const lastCardOfGame = game.deck.length === 0 && game.hands[opp].length === 0 && hand.length === 1;
  const jacksOut = countUnknown('J');
  const pileVal = pileValue(visiblePile) + game.hidden * HIDDEN_CARD_VALUE;

  let best = null;
  for (const c of hand) {
    let score = 0;
    const r = rank(c);
    const captures = top && (r === rank(top) || r === 'J');
    if (captures) {
      score = pileVal + cardPoints(c) + (pile.length + 1) * MAJORITY_WEIGHT;
      if (pile.length === 1 && r === rank(top)) score += r === 'J' ? 20 : 10;
      // valeyi küçük bir yığın için harcamak gelecekteki esnekliği yok eder
      if (r === 'J' && rank(top) !== 'J') score -= pile.length <= 2 && pileVal < 1.5 ? 2.6 : 1.1;
    } else if (lastCardOfGame) {
      score = -(cardPoints(c) * 0.5);
    } else {
      const after = pile.length + 1;
      const value = pileVal + cardPoints(c) + after * MAJORITY_WEIGHT;
      const sameOut = countUnknown(r);
      if (!top) {
        // boş yere atılan kart: rakip aynı rütbeyle pişti yapabilir
        const pSame = pAny(unknownCount, sameOut, oppCards);
        const pJack = r === 'J' ? 0 : pAny(unknownCount, jacksOut, oppCards);
        const pisti = r === 'J' ? 20 : 10;
        score = -(pSame * (pisti + cardPoints(c) + MAJORITY_WEIGHT) + (1 - pSame) * pJack * (cardPoints(c) + MAJORITY_WEIGHT));
      } else {
        const danger = r === 'J' ? jacksOut : sameOut + jacksOut;
        score = -(pAny(unknownCount, danger, oppCards) * value);
      }
      // değerli kartları ve valeleri elde tutmak tercih edilir
      score -= cardPoints(c) * 0.25 + (r === 'J' ? 1.4 : 0);
    }
    score += Math.random() * 0.01;
    if (!best || score > best.score) best = { c, score };
  }
  return best.c;
}

module.exports = { chooseCard, pAny };
