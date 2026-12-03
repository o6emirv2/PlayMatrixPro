'use strict';
/**
 * Satranç yapay zekâsı: negamax + alfa-beta + yinelemeli derinleştirme + sessizlik araması (quiescence).
 * Değerlendirme: materyal + taş-kare tabloları (oyun ortası / oyun sonu şah tablosu).
 * Zorluk: derinlik, hata (blunder) yüzdesi ve düşünme süresi admin panelinden ayarlanır.
 */
const Engine = require('../../../shared/chess-engine');

const VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const PST = {
  p: [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
  n: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
  b: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
  r: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0],
  q: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
  k: [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20],
  ke: [-50, -40, -30, -20, -20, -30, -40, -50, -30, -20, -10, 0, 0, -10, -20, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -30, 0, 0, 0, 0, -30, -30, -50, -30, -30, -30, -30, -30, -30, -50]
};
const MATE = 100000;

function evaluate(I, turn) {
  const board = I.boardRef();
  let score = 0;
  let phase = 0;
  for (let i = 0; i < 128; i += 1) {
    if (i & 0x88) { i += 7; continue; }
    const p = board[i];
    if (p && p.type !== 'p' && p.type !== 'k') phase += VALUE[p.type];
  }
  const endgame = phase <= 2600;
  for (let i = 0; i < 128; i += 1) {
    if (i & 0x88) { i += 7; continue; }
    const p = board[i];
    if (!p) continue;
    const r = i >> 4; const f = i & 15;
    const idx = p.color === 'w' ? r * 8 + f : (7 - r) * 8 + f;
    const table = p.type === 'k' && endgame ? PST.ke : PST[p.type];
    const v = VALUE[p.type] + table[idx];
    score += p.color === 'w' ? v : -v;
  }
  return turn === 'w' ? score : -score;
}

function orderMoves(moves, pvMove, killers) {
  for (const m of moves) {
    let s = 0;
    if (pvMove && m.from === pvMove.from && m.to === pvMove.to && m.promotion === pvMove.promotion) s = 1e7;
    else if (m.captured) s = 1e6 + VALUE[m.captured] * 10 - VALUE[m.piece];
    else if (killers && killers.some((k) => k && k.from === m.from && k.to === m.to)) s = 9e5;
    if (m.promotion) s += 8e5 + VALUE[m.promotion];
    m._s = s;
  }
  moves.sort((a, b) => b._s - a._s);
  return moves;
}

function createSearch(game, { deadline }) {
  const I = game._internal;
  let nodes = 0;
  let aborted = false;
  const killers = [];
  const timeUp = () => { if ((nodes & 1023) === 0 && Date.now() > deadline) aborted = true; return aborted; };

  function quiesce(alpha, beta, depthLeft) {
    nodes += 1;
    if (timeUp()) return 0;
    const turn = game.turn();
    const stand = evaluate(I, turn);
    if (stand >= beta) return beta;
    if (stand > alpha) alpha = stand;
    if (depthLeft <= 0) return alpha;
    const caps = orderMoves(I.generate({ capturesOnly: true }), null, null);
    for (const m of caps) {
      I.make(m);
      const score = -quiesce(-beta, -alpha, depthLeft - 1);
      I.unmake();
      if (aborted) return 0;
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  function negamax(depth, alpha, beta, ply, useQ) {
    nodes += 1;
    if (timeUp()) return 0;
    if (depth <= 0) return useQ ? quiesce(alpha, beta, 6) : evaluate(I, game.turn());
    const moves = I.generate();
    if (!moves.length) return I.kingAttacked(game.turn()) ? -MATE + ply : 0;
    orderMoves(moves, null, killers[ply]);
    let best = -Infinity;
    for (const m of moves) {
      I.make(m);
      const score = -negamax(depth - 1, -beta, -alpha, ply + 1, useQ);
      I.unmake();
      if (aborted) return 0;
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) {
        if (!m.captured) { killers[ply] = killers[ply] || []; killers[ply].unshift(m); killers[ply].length = Math.min(2, killers[ply].length); }
        break;
      }
    }
    return best;
  }

  /**
   * Kök araması. margin = Infinity → tüm hamleler tam pencereyle (kesin puan) aranır.
   * Aksi hâlde en iyi puanın margin kadar altındaki hamleler kesin puan alır, diğerleri üst sınır olarak kalır.
   * repeat2: iki kez görülmüş konumlar (tekrarı üçlü tekrar beraberliği demek) → bu hamlelerin puanı 0.
   */
  function root(depth, pvMove, useQ, margin, repeat2) {
    const moves = orderMoves(I.generate(), pvMove, null);
    const scored = [];
    let best = -Infinity;
    for (const m of moves) {
      I.make(m);
      let score; let exact = true;
      if (repeat2 && repeat2.has(game.positionKey())) score = 0;
      else {
        const floor = margin === Infinity || best === -Infinity ? -Infinity : best - margin;
        score = -negamax(depth - 1, -Infinity, -floor, 1, useQ);
        exact = score > floor;
      }
      I.unmake();
      if (aborted) return null;
      scored.push({ m, score, exact });
      if (score > best) best = score;
    }
    return scored;
  }

  return { root, quiesceAt: (d) => quiesce(-Infinity, Infinity, d), get nodes() { return nodes; }, get aborted() { return aborted; } };
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const toPublic = (I, m) => ({ from: I.algebraic(m.from), to: I.algebraic(m.to), promotion: m.promotion || undefined });

/** Hata hamlesi için hızlı (1 katlı + sessizlik) puanlar: yüzeyde makul görünen ama derinde kötü hamleler. */
function shallowScores(game, I, moves) {
  const search = createSearch(game, { deadline: Date.now() + 400 });
  const out = [];
  for (const m of moves) { I.make(m); out.push({ m, score: -search.quiesceAt(4) }); I.unmake(); }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * opts: { depth (1–5), nextDepth, deeperPct (yumuşak geçiş), blunderPct (0–90), thinkMs, repeat2: [konum anahtarları] }
 */
function chooseMove(fen, opts = {}) {
  const game = Engine.create(fen);
  const I = game._internal;
  const legal = I.generate();
  if (!legal.length) return null;
  if (legal.length === 1) return toPublic(I, legal[0]);
  let depth = Math.min(5, Math.max(1, Math.trunc(opts.depth || 2)));
  if (opts.nextDepth && Math.random() * 100 < Number(opts.deeperPct || 0)) depth = Math.min(5, Math.max(1, Math.trunc(opts.nextDepth)));
  const blunder = Math.min(90, Math.max(0, Number(opts.blunderPct) || 0)) / 100;
  const fullmove = Number(String(fen).split(' ')[5]) || 1;
  const opening = fullmove <= 6;
  const useQ = depth >= 2;
  const margin = depth <= 2 ? Infinity : (opening ? 18 : 1);
  const repeat2 = Array.isArray(opts.repeat2) && opts.repeat2.length ? new Set(opts.repeat2) : null;
  const budget = Math.min(6000, Math.max(400, Number(opts.thinkMs || 1200) * 1.6));
  const search = createSearch(game, { deadline: Date.now() + budget });

  // Hata (blunder): seviyeye göre bazen en iyi olmayan ama makul görünen bir hamle oynanır.
  if (blunder && Math.random() < blunder) {
    const shallow = shallowScores(game, I, legal);
    const top = shallow[0].score;
    const pool = shallow.slice(1, depth <= 1 ? 10 : depth === 2 ? 6 : 4).filter((r) => r.score > top - (depth <= 1 ? 600 : depth === 2 ? 350 : 180));
    if (pool.length) return toPublic(I, pick(pool).m);
  }

  let ranked = null;
  let pv = null;
  for (let d = 1; d <= depth; d += 1) {
    const r = search.root(d, pv, useQ, d === depth ? margin : 1, repeat2);
    if (!r) break;
    ranked = r;
    let bestEntry = r[0];
    for (const x of r) if (x.score > bestEntry.score) bestEntry = x;
    pv = bestEntry.m;
    if (Math.abs(bestEntry.score) > MATE - 100) break;
  }
  if (!ranked) return toPublic(I, pick(legal));
  const exact = ranked.filter((x) => x.exact);
  // Kolay/orta seviyede değerlendirme gürültüsü (tüm puanlar kesin olduğundan güvenli)
  const noise = depth <= 1 ? 70 : depth === 2 ? 22 : 0;
  if (noise && margin === Infinity) for (const x of exact) if (Math.abs(x.score) < MATE - 100) x.score += Math.round((Math.random() * 2 - 1) * noise);
  let best = -Infinity;
  for (const x of exact) if (x.score > best) best = x.score;
  const window = opening && depth >= 3 ? 15 : 0;
  const candidates = exact.filter((x) => x.score >= best - window);
  return toPublic(I, pick(candidates.length ? candidates : exact).m);
}

module.exports = { chooseMove, evaluate };
