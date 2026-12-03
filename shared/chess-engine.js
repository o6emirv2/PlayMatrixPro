/*
 * PlayMatrix satranç motoru (0x88 tahta). Hem sunucuda (require) hem tarayıcıda (window.PMChess) çalışır.
 * Tam kurallar: rok, geçerken alma, terfi, şah/mat/pat, 50 hamle, üç kez tekrar, yetersiz materyal.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PMChess = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const WHITE = 'w';
  const BLACK = 'b';
  const PAWN = 'p'; const KNIGHT = 'n'; const BISHOP = 'b'; const ROOK = 'r'; const QUEEN = 'q'; const KING = 'k';
  const DEFAULT_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  const PAWN_OFFSETS = { w: [-16, -32, -17, -15], b: [16, 32, 17, 15] };
  const PIECE_OFFSETS = {
    n: [-18, -33, -31, -14, 18, 33, 31, 14],
    b: [-17, -15, 17, 15],
    r: [-16, 1, 16, -1],
    q: [-17, -16, -15, 1, 17, 16, 15, -1],
    k: [-17, -16, -15, 1, 17, 16, 15, -1]
  };
  const FLAGS = { NORMAL: 1, CAPTURE: 2, BIG_PAWN: 4, EP_CAPTURE: 8, PROMOTION: 16, KSIDE_CASTLE: 32, QSIDE_CASTLE: 64 };
  const RANK_1 = 7; const RANK_2 = 6; const RANK_7 = 1; const RANK_8 = 0;
  const ROOKS = {
    w: [{ square: 112, flag: FLAGS.QSIDE_CASTLE }, { square: 119, flag: FLAGS.KSIDE_CASTLE }],
    b: [{ square: 0, flag: FLAGS.QSIDE_CASTLE }, { square: 7, flag: FLAGS.KSIDE_CASTLE }]
  };
  const SQUARES = {};
  for (let r = 0; r < 8; r += 1) for (let f = 0; f < 8; f += 1) SQUARES['abcdefgh'[f] + (8 - r)] = r * 16 + f;

  const rank = (i) => i >> 4;
  const file = (i) => i & 15;
  const algebraic = (i) => 'abcdefgh'[file(i)] + '87654321'[rank(i)];
  const swap = (c) => (c === WHITE ? BLACK : WHITE);

  function validateFen(fen) {
    const parts = String(fen || '').trim().split(/\s+/);
    if (parts.length !== 6) return false;
    const rows = parts[0].split('/');
    if (rows.length !== 8) return false;
    for (const row of rows) {
      let sum = 0;
      for (const ch of row) { if (/[1-8]/.test(ch)) sum += Number(ch); else if (/[prnbqkPRNBQK]/.test(ch)) sum += 1; else return false; }
      if (sum !== 8) return false;
    }
    if (!/^[wb]$/.test(parts[1]) || !/^(-|[KQkq]{1,4})$/.test(parts[2]) || !/^(-|[a-h][36])$/.test(parts[3])) return false;
    return (parts[0].match(/K/g) || []).length === 1 && (parts[0].match(/k/g) || []).length === 1;
  }

  function create(fen = DEFAULT_FEN) {
    let board = new Array(128);
    let kings = { w: -1, b: -1 };
    let turn = WHITE;
    let castling = { w: 0, b: 0 };
    let epSquare = -1;
    let halfMoves = 0;
    let moveNumber = 1;
    let history = [];
    let positionCount = new Map();

    function put(piece, sq) { board[sq] = piece; if (piece.type === KING) kings[piece.color] = sq; }

    function load(f) {
      if (!validateFen(f)) return false;
      const tokens = f.split(/\s+/);
      board = new Array(128); kings = { w: -1, b: -1 }; history = []; positionCount = new Map();
      let sq = 0;
      for (const ch of tokens[0]) {
        if (ch === '/') sq += 8;
        else if (/\d/.test(ch)) sq += Number(ch);
        else { const color = ch < 'a' ? WHITE : BLACK; put({ type: ch.toLowerCase(), color }, sq); sq += 1; }
      }
      turn = tokens[1];
      castling = { w: 0, b: 0 };
      if (tokens[2].includes('K')) castling.w |= FLAGS.KSIDE_CASTLE;
      if (tokens[2].includes('Q')) castling.w |= FLAGS.QSIDE_CASTLE;
      if (tokens[2].includes('k')) castling.b |= FLAGS.KSIDE_CASTLE;
      if (tokens[2].includes('q')) castling.b |= FLAGS.QSIDE_CASTLE;
      epSquare = tokens[3] === '-' ? -1 : SQUARES[tokens[3]];
      halfMoves = Number(tokens[4]);
      moveNumber = Number(tokens[5]);
      positionCount.set(positionKey(), 1);
      return true;
    }

    function positionKey() {
      let s = '';
      let empty = 0;
      for (let i = 0; i < 128; i += 1) {
        if (i & 0x88) { i += 7; continue; }
        const p = board[i];
        if (!p) empty += 1;
        else { if (empty) { s += empty; empty = 0; } s += p.color === WHITE ? p.type.toUpperCase() : p.type; }
        if (((i + 1) & 0x88)) { if (empty) { s += empty; empty = 0; } if (i !== 119) s += '/'; }
      }
      let c = '';
      if (castling.w & FLAGS.KSIDE_CASTLE) c += 'K';
      if (castling.w & FLAGS.QSIDE_CASTLE) c += 'Q';
      if (castling.b & FLAGS.KSIDE_CASTLE) c += 'k';
      if (castling.b & FLAGS.QSIDE_CASTLE) c += 'q';
      return `${s} ${turn} ${c || '-'} ${epSquare === -1 ? '-' : algebraic(epSquare)}`;
    }

    function fenString() { return `${positionKey()} ${halfMoves} ${moveNumber}`; }

    function attacked(color, sq) {
      // pawns
      if (color === WHITE) {
        for (const o of [15, 17]) { const s = sq + o; if (!(s & 0x88) && board[s] && board[s].color === WHITE && board[s].type === PAWN) return true; }
      } else {
        for (const o of [-15, -17]) { const s = sq + o; if (!(s & 0x88) && board[s] && board[s].color === BLACK && board[s].type === PAWN) return true; }
      }
      for (const o of PIECE_OFFSETS.n) { const s = sq + o; if (!(s & 0x88) && board[s] && board[s].color === color && board[s].type === KNIGHT) return true; }
      for (const o of PIECE_OFFSETS.k) { const s = sq + o; if (!(s & 0x88) && board[s] && board[s].color === color && board[s].type === KING) return true; }
      for (const o of PIECE_OFFSETS.b) {
        let s = sq + o;
        while (!(s & 0x88)) { const p = board[s]; if (p) { if (p.color === color && (p.type === BISHOP || p.type === QUEEN)) return true; break; } s += o; }
      }
      for (const o of PIECE_OFFSETS.r) {
        let s = sq + o;
        while (!(s & 0x88)) { const p = board[s]; if (p) { if (p.color === color && (p.type === ROOK || p.type === QUEEN)) return true; break; } s += o; }
      }
      return false;
    }

    const kingAttacked = (color) => kings[color] !== -1 && attacked(swap(color), kings[color]);

    function buildMove(from, to, flags, promotion) {
      const move = { color: turn, from, to, flags, piece: board[from].type };
      if (promotion) { move.flags |= FLAGS.PROMOTION; move.promotion = promotion; }
      if (board[to]) move.captured = board[to].type;
      else if (flags & FLAGS.EP_CAPTURE) move.captured = PAWN;
      return move;
    }

    function addMove(moves, from, to, flags) {
      if (board[from].type === PAWN && (rank(to) === RANK_8 || rank(to) === RANK_1)) {
        for (const p of [QUEEN, ROOK, BISHOP, KNIGHT]) moves.push(buildMove(from, to, flags, p));
      } else moves.push(buildMove(from, to, flags));
    }

    function generate({ legal = true, square = -1, capturesOnly = false } = {}) {
      const moves = [];
      const us = turn; const them = swap(us);
      const first = square >= 0 ? square : 0;
      const last = square >= 0 ? square : 119;
      for (let i = first; i <= last; i += 1) {
        if (i & 0x88) { i += 7; continue; }
        const piece = board[i];
        if (!piece || piece.color !== us) continue;
        if (piece.type === PAWN) {
          const off = PAWN_OFFSETS[us];
          if (!capturesOnly) {
            const s1 = i + off[0];
            if (!(s1 & 0x88) && !board[s1]) {
              addMove(moves, i, s1, FLAGS.NORMAL);
              const s2 = i + off[1];
              const second = us === WHITE ? RANK_2 : RANK_7;
              if (rank(i) === second && !board[s2]) addMove(moves, i, s2, FLAGS.BIG_PAWN);
            }
          } else {
            const s1 = i + off[0];
            if (!(s1 & 0x88) && !board[s1] && (rank(s1) === RANK_8 || rank(s1) === RANK_1)) addMove(moves, i, s1, FLAGS.NORMAL);
          }
          for (const k of [2, 3]) {
            const s = i + off[k];
            if (s & 0x88) continue;
            if (board[s] && board[s].color === them) addMove(moves, i, s, FLAGS.CAPTURE);
            else if (s === epSquare) addMove(moves, i, s, FLAGS.EP_CAPTURE);
          }
        } else {
          for (const o of PIECE_OFFSETS[piece.type]) {
            let s = i;
            for (;;) {
              s += o;
              if (s & 0x88) break;
              if (!board[s]) { if (!capturesOnly) addMove(moves, i, s, FLAGS.NORMAL); }
              else { if (board[s].color === them) addMove(moves, i, s, FLAGS.CAPTURE); break; }
              if (piece.type === KNIGHT || piece.type === KING) break;
            }
          }
        }
      }
      // rok
      if (!capturesOnly && (square < 0 || square === kings[us]) && castling[us]) {
        const k = kings[us];
        if (castling[us] & FLAGS.KSIDE_CASTLE) {
          const t = k + 2;
          if (!board[k + 1] && !board[t] && !attacked(them, k) && !attacked(them, k + 1) && !attacked(them, t)) addMove(moves, k, t, FLAGS.KSIDE_CASTLE);
        }
        if (castling[us] & FLAGS.QSIDE_CASTLE) {
          const t = k - 2;
          if (!board[k - 1] && !board[k - 2] && !board[k - 3] && !attacked(them, k) && !attacked(them, k - 1) && !attacked(them, t)) addMove(moves, k, t, FLAGS.QSIDE_CASTLE);
        }
      }
      if (!legal) return moves;
      const out = [];
      for (const m of moves) { make(m); if (!kingAttacked(us)) out.push(m); unmake(); }
      return out;
    }

    function make(move) {
      const us = turn; const them = swap(us);
      history.push({ move, kings: { w: kings.w, b: kings.b }, turn, castling: { w: castling.w, b: castling.b }, epSquare, halfMoves, moveNumber });
      board[move.to] = board[move.from];
      board[move.from] = undefined;
      if (move.flags & FLAGS.EP_CAPTURE) board[us === WHITE ? move.to + 16 : move.to - 16] = undefined;
      if (move.flags & FLAGS.PROMOTION) board[move.to] = { type: move.promotion, color: us };
      if (board[move.to].type === KING) {
        kings[us] = move.to;
        if (move.flags & FLAGS.KSIDE_CASTLE) { board[move.to - 1] = board[move.to + 1]; board[move.to + 1] = undefined; }
        else if (move.flags & FLAGS.QSIDE_CASTLE) { board[move.to + 1] = board[move.to - 2]; board[move.to - 2] = undefined; }
        castling[us] = 0;
      }
      if (castling[us]) for (const r of ROOKS[us]) if (move.from === r.square && (castling[us] & r.flag)) { castling[us] ^= r.flag; break; }
      if (castling[them]) for (const r of ROOKS[them]) if (move.to === r.square && (castling[them] & r.flag)) { castling[them] ^= r.flag; break; }
      epSquare = (move.flags & FLAGS.BIG_PAWN) ? (us === BLACK ? move.to - 16 : move.to + 16) : -1;
      if (move.piece === PAWN || (move.flags & (FLAGS.CAPTURE | FLAGS.EP_CAPTURE))) halfMoves = 0; else halfMoves += 1;
      if (us === BLACK) moveNumber += 1;
      turn = them;
    }

    function unmake() {
      const old = history.pop();
      if (!old) return null;
      const move = old.move;
      kings = old.kings; turn = old.turn; castling = old.castling; epSquare = old.epSquare; halfMoves = old.halfMoves; moveNumber = old.moveNumber;
      const us = turn; const them = swap(us);
      board[move.from] = { type: move.piece, color: us }; // terfi de geri alınır
      board[move.to] = undefined;
      if (move.flags & FLAGS.CAPTURE) board[move.to] = { type: move.captured, color: them };
      else if (move.flags & FLAGS.EP_CAPTURE) board[us === BLACK ? move.to - 16 : move.to + 16] = { type: PAWN, color: them };
      if (move.flags & (FLAGS.KSIDE_CASTLE | FLAGS.QSIDE_CASTLE)) {
        let rookTo; let rookFrom;
        if (move.flags & FLAGS.KSIDE_CASTLE) { rookTo = move.to + 1; rookFrom = move.to - 1; } else { rookTo = move.to - 2; rookFrom = move.to + 1; }
        board[rookTo] = board[rookFrom];
        board[rookFrom] = undefined;
      }
      return move;
    }

    function san(move, moves) {
      let out = '';
      if (move.flags & FLAGS.KSIDE_CASTLE) out = 'O-O';
      else if (move.flags & FLAGS.QSIDE_CASTLE) out = 'O-O-O';
      else {
        if (move.piece !== PAWN) {
          let ambiguities = 0; let sameRank = 0; let sameFile = 0;
          for (const m of moves) {
            if (m.piece === move.piece && m.from !== move.from && m.to === move.to) {
              ambiguities += 1;
              if (rank(m.from) === rank(move.from)) sameRank += 1;
              if (file(m.from) === file(move.from)) sameFile += 1;
            }
          }
          let dis = '';
          if (ambiguities > 0) {
            if (sameRank > 0 && sameFile > 0) dis = algebraic(move.from);
            else if (sameFile > 0) dis = algebraic(move.from)[1];
            else dis = algebraic(move.from)[0];
          }
          out += move.piece.toUpperCase() + dis;
        }
        if (move.flags & (FLAGS.CAPTURE | FLAGS.EP_CAPTURE)) { if (move.piece === PAWN) out += algebraic(move.from)[0]; out += 'x'; }
        out += algebraic(move.to);
        if (move.flags & FLAGS.PROMOTION) out += `=${move.promotion.toUpperCase()}`;
      }
      make(move);
      if (kingAttacked(turn)) out += generate().length === 0 ? '#' : '+';
      unmake();
      return out;
    }

    function pretty(move, moves) {
      const flags = [];
      for (const [k, v] of Object.entries({ n: FLAGS.NORMAL, c: FLAGS.CAPTURE, b: FLAGS.BIG_PAWN, e: FLAGS.EP_CAPTURE, p: FLAGS.PROMOTION, k: FLAGS.KSIDE_CASTLE, q: FLAGS.QSIDE_CASTLE })) if (move.flags & v) flags.push(k);
      return { color: move.color, from: algebraic(move.from), to: algebraic(move.to), piece: move.piece, captured: move.captured, promotion: move.promotion, flags: flags.join(''), san: moves ? san(move, moves) : undefined };
    }

    function insufficientMaterial() {
      const pieces = {}; const bishops = []; let count = 0;
      for (let i = 0; i < 128; i += 1) {
        if (i & 0x88) { i += 7; continue; }
        const p = board[i];
        if (p) { pieces[p.type] = (pieces[p.type] || 0) + 1; if (p.type === BISHOP) bishops.push((rank(i) + file(i)) % 2); count += 1; }
      }
      if (count === 2) return true;
      if (count === 3 && (pieces[BISHOP] === 1 || pieces[KNIGHT] === 1)) return true;
      if (count === pieces[BISHOP] + 2) { const s = bishops.reduce((a, b) => a + b, 0); return s === 0 || s === bishops.length; }
      return false;
    }

    const api = {
      load(f) { return load(f); },
      fen: fenString,
      positionKey,
      turn: () => turn,
      get(sq) { const p = board[SQUARES[sq]]; return p ? { type: p.type, color: p.color } : null; },
      board() {
        const out = [];
        for (let r = 0; r < 8; r += 1) { const row = []; for (let f = 0; f < 8; f += 1) { const p = board[r * 16 + f]; row.push(p ? { type: p.type, color: p.color, square: algebraic(r * 16 + f) } : null); } out.push(row); }
        return out;
      },
      moves({ square, verbose = true } = {}) {
        const list = generate({ square: square ? SQUARES[square] : -1 });
        if (!verbose) return list;
        const all = generate();
        return list.map((m) => pretty(m, all));
      },
      move(input) {
        let m = null;
        const all = generate();
        if (typeof input === 'string') m = all.find((x) => san(x, all).replace(/[+#]/g, '') === input.replace(/[+#]/g, ''));
        else {
          const from = SQUARES[input.from]; const to = SQUARES[input.to];
          const promo = String(input.promotion || 'q').toLowerCase();
          m = all.find((x) => x.from === from && x.to === to && (!(x.flags & FLAGS.PROMOTION) || x.promotion === promo));
        }
        if (!m) return null;
        const out = pretty(m, all);
        make(m);
        const key = positionKey();
        positionCount.set(key, (positionCount.get(key) || 0) + 1);
        return out;
      },
      undo() {
        const key = positionKey();
        const m = unmake();
        if (!m) return null;
        const c = positionCount.get(key) || 0;
        if (c <= 1) positionCount.delete(key); else positionCount.set(key, c - 1);
        return pretty(m);
      },
      inCheck: () => kingAttacked(turn),
      isCheckmate: () => kingAttacked(turn) && generate().length === 0,
      isStalemate: () => !kingAttacked(turn) && generate().length === 0,
      isInsufficientMaterial: insufficientMaterial,
      isThreefold: () => (positionCount.get(positionKey()) || 0) >= 3,
      isFiftyMove: () => halfMoves >= 100,
      isDraw() { return api.isStalemate() || insufficientMaterial() || api.isThreefold() || api.isFiftyMove(); },
      isGameOver() { return generate().length === 0 || api.isDraw(); },
      /** Oyun sonucu: { over, winner: 'w'|'b'|null, reason } */
      outcome() {
        const legal = generate();
        if (legal.length === 0) return kingAttacked(turn) ? { over: true, winner: swap(turn), reason: 'checkmate' } : { over: true, winner: null, reason: 'stalemate' };
        if (insufficientMaterial()) return { over: true, winner: null, reason: 'insufficient' };
        if (api.isThreefold()) return { over: true, winner: null, reason: 'threefold' };
        if (api.isFiftyMove()) return { over: true, winner: null, reason: 'fifty' };
        return { over: false, winner: null, reason: '' };
      },
      /** Bir renk yalnızca şahla mı kaldı ya da mat edemeyecek kadar az materyali mi var? (süre bitiminde berabere kararı) */
      cannotMate(color) {
        let minor = 0;
        for (let i = 0; i < 128; i += 1) {
          if (i & 0x88) { i += 7; continue; }
          const p = board[i];
          if (!p || p.color !== color || p.type === KING) continue;
          if (p.type === PAWN || p.type === ROOK || p.type === QUEEN) return false;
          minor += 1;
        }
        return minor <= 1;
      },
      historyLength: () => history.length,
      // Yapay zekâ için düşük seviyeli arayüz
      _internal: { generate, make, unmake, kingAttacked, attacked, boardRef: () => board, kings: () => kings, FLAGS, SQUARES, algebraic, rank, file }
    };
    if (!load(fen)) load(DEFAULT_FEN);
    return api;
  }

  return { create, validateFen, DEFAULT_FEN, SQUARES };
});
