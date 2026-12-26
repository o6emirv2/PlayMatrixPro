'use strict';
/**
 * Pişti botu — dürüst oynar: başkasının elini ve destenin sırasını görmez.
 * Yalnızca kendi elini, yerdeki açık kartı ve "hatırladığı" oynanmış kartları kullanır.
 *   mistakePct : bu olasılıkla rastgele kart atar (insan hatası)
 *   memoryPct  : oynanan her kartı bu olasılıkla hatırlar (oyun boyunca tutarlı)
 * Karar: alabiliyorsa yerdeki kartların değerini ve pişti fırsatını tartar; alamıyorsa sıradaki rakibin
 * yeri alma ve pişti yapma olasılığını hesaplayıp beklenen kaybı en aza indiren kartı atar. Puan hedefini tamamlayan
 * bir kartı varsa beklemeden onu oynar.
 */
const { HAND, rank, cardPoints, teamOf, nextOf } = require('./engine');

const MAJORITY_WEIGHT = 0.12;
const HIDDEN_CARD_VALUE = 0.32; // kapalı bir kartın ortalama puan beklentisi (deste başına yaklaşık 16 puan / 50 kart)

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

  const { pile, seen, decks } = game;
  const top = pile[pile.length - 1] || null;
  // Bilinen kartlar rütbe rütbe sayılır (çift destede aynı kart iki kez bulunur): elindekiler, yerin açık en üst kartı, belleğinden geçenler
  const known = {};
  let knownCount = 0;
  const learn = (c) => { known[rank(c)] = (known[rank(c)] || 0) + 1; knownCount += 1; };
  hand.forEach(learn);
  seen.forEach((c, i) => { if ((top && i === seen.length - 1) || memory >= 1 || fnv(`${seed}:${uid}:${i}`) / 4294967296 < memory) learn(c); });
  const unknownCount = 52 * decks - knownCount;
  const countUnknown = (r) => 4 * decks - (known[r] || 0);
  const rivalCards = game.hands[nextOf(game, uid)].length || (game.deck.length ? HAND : 0);
  const jacksOut = countUnknown('J');
  const perCard = MAJORITY_WEIGHT / decks;
  const openVal = pileValue(pile.slice(game.hidden));
  const pileVal = openVal + game.hidden * HIDDEN_CARD_VALUE;
  const missing = game.target - game.teams[teamOf(game, uid)].score.total;

  let best = null;
  for (const c of hand) {
    let score = 0;
    const r = rank(c);
    const captures = top && (r === rank(top) || r === 'J');
    if (captures) {
      const pisti = pile.length === 1 && r === rank(top) ? (r === 'J' ? 20 : 10) : 0;
      if (openVal + cardPoints(c) + pisti >= missing) return c;
      score = pileVal + cardPoints(c) + (pile.length + 1) * perCard + pisti;
      // valeyi küçük bir yığın için harcamak gelecekteki esnekliği yok eder
      if (r === 'J' && rank(top) !== 'J') score -= pile.length <= 2 && pileVal < 1.5 ? 2.6 : 1.1;
    } else {
      const sameOut = countUnknown(r);
      if (!top) {
        // boş yere atılan kart: sıradaki rakip aynı rütbeyle pişti yapabilir
        const pSame = pAny(unknownCount, sameOut, rivalCards);
        const pJack = r === 'J' ? 0 : pAny(unknownCount, jacksOut, rivalCards);
        const pisti = r === 'J' ? 20 : 10;
        score = -(pSame * (pisti + cardPoints(c) + perCard) + (1 - pSame) * pJack * (cardPoints(c) + perCard));
      } else {
        const danger = r === 'J' ? jacksOut : sameOut + jacksOut;
        score = -(pAny(unknownCount, danger, rivalCards) * (pileVal + cardPoints(c) + (pile.length + 1) * perCard));
      }
      // değerli kartları ve valeleri elde tutmak tercih edilir
      score -= cardPoints(c) * 0.25 + (r === 'J' ? 1.4 : 0);
    }
    score += Math.random() * 0.01;
    if (!best || score > best.score) best = { c, score };
  }
  return best.c;
}

module.exports = { chooseCard };
