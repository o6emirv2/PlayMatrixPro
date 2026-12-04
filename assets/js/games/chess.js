/* Satranç istemcisi: tahta, sürükle-bırak ve tıkla-oyna, terfi seçimi, saatler, hamle listesi, beraberlik ve PGN. */
import '../../../shared/chess-engine.js?v=4';
import { h, icon, prefersReducedMotion } from '../core/dom.js?v=4';
import { toast } from '../core/ui.js?v=4';
import { createTableClient } from './tables.js?v=4';
import { injectPieceSprite, pieceEl, PIECE_NAMES } from './chess-pieces.js?v=4';

const Engine = () => window.PMChess;
const FILES = 'abcdefgh';
const TR = { K: 'Ş', Q: 'V', R: 'K', B: 'F', N: 'A' };
const trSan = (s) => String(s || '').replace(/^[KQRBN]/, (m) => TR[m]).replace(/=([QRBN])/, (_, p) => `=${TR[p]}`);
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };

const RULES = [
  ['Masa kurma:', 'Bota karşı hemen oynayabilir, lobideki açık masalara oturabilir ya da kodla özel masa açıp arkadaşını davet edebilirsin.'],
  ['Bahis:', 'Bahis en az 500, en çok 5.000 MC\'dir. Oturduğunda bahsin emanete alınır; oyun bitince kazanana ödenir.'],
  ['Kazanç:', 'Oyuncuya karşı kazanan iki bahsin toplamını alır. Bota karşı kazanırsan bahsin, botun kademe çarpanıyla ödenir. Beraberlik ve iptalde bahis iade edilir.'],
  ['Saat:', 'Her oyuncunun süresi masa ayarındaki kadardır. Saatler iki taraf da ilk hamlesini yapınca işlemeye başlar. Süresi biten kaybeder; rakibinde mat edecek taş yoksa oyun berabere biter.'],
  ['İlk hamle:', 'İlk hamle için 30 saniyen var. Yapılmazsa oyun iptal edilir ve bahisler iade edilir.'],
  ['Kurallar:', 'Rok, geçerken alma ve terfi dahil tüm resmi kurallar geçerlidir. Mat, pat, yetersiz taş, üçlü tekrar ve 50 hamle kuralı otomatik uygulanır.'],
  ['Bağlantı:', 'Oyun sırasında bağlantın koparsa 60 saniye içinde dönmelisin; dönmezsen oyunu hükmen kaybedersin.'],
  ['Bot gücü:', 'Bahisli bot oyunlarında botun gücünü seviyen belirler: seviyen yükseldikçe bot güçlenir. İstersen daha zor bir botu seçip daha yüksek çarpanla oynayabilirsin.'],
  ['Adil oyun:', 'Aynı rakiple aynı gün oynanan ilk 5 maç seviyene ve haftalık sıralamaya sayılır.']
];

const B = {
  root: null, board: null, squares: new Map(), engine: null, view: null, ctx: null,
  flipped: false, manualFlip: false, selected: null, targets: [], pending: null, drag: null,
  lastKey: '', focus: 'e2', clockTimer: 0, banner: null, promo: null
};

const myColor = (v = B.view) => v?.game?.myColor || null;
const orientation = () => {
  const base = myColor() === 'b' ? 'b' : 'w';
  return B.manualFlip ? (base === 'w' ? 'b' : 'w') : base;
};
const canMove = () => {
  const v = B.view;
  return !!(v && v.status === 'playing' && myColor() && v.game.turn === myColor() && !B.pending);
};

function squareAt(fileIdx, rankIdx) { return `${FILES[fileIdx]}${rankIdx + 1}`; }

/* ------------------------------ Tahta ------------------------------ */
function buildBoard(stage) {
  injectPieceSprite();
  const board = h('div', { class: 'ch-board', role: 'grid', 'aria-label': 'Satranç tahtası' });
  B.squares.clear();
  for (let i = 0; i < 64; i += 1) {
    const sq = h('div', { class: 'ch-sq', role: 'gridcell', tabindex: '-1' });
    board.append(sq);
  }
  const frame = h('div', { class: 'ch-frame' }, board);
  B.banner = h('div', { class: 'ch-banner', hidden: true, 'aria-live': 'polite' });
  stage.append(h('div', { class: 'ch-wrap' }, frame, B.banner));
  B.board = board;
  board.addEventListener('pointerdown', onPointerDown);
  board.addEventListener('keydown', onKey);
  board.addEventListener('contextmenu', (e) => e.preventDefault());
}

/** Kare elemanlarına kare adlarını yönelime göre atar ve tahtayı çizer. */
function layout() {
  const o = orientation();
  const cells = [...B.board.children].filter((el) => el.classList.contains('ch-sq'));
  B.squares.clear();
  cells.forEach((el, i) => {
    const row = Math.floor(i / 8); const col = i % 8;
    const fileIdx = o === 'w' ? col : 7 - col;
    const rankIdx = o === 'w' ? 7 - row : row;
    const name = squareAt(fileIdx, rankIdx);
    el.dataset.sq = name;
    el.className = `ch-sq ${(fileIdx + rankIdx) % 2 === 0 ? 'is-dark' : 'is-light'}`;
    B.squares.set(name, el);
    el.replaceChildren();
    if (row === 7) el.append(h('span', { class: 'ch-coord ch-file' }, FILES[fileIdx]));
    if (col === 0) el.append(h('span', { class: 'ch-coord ch-rank' }, String(rankIdx + 1)));
  });
}

function render({ animate = null } = {}) {
  if (!B.board || !B.engine) return;
  layout();
  const v = B.view;
  const g = v.game;
  const last = g.lastMove;
  const checkSq = g.check ? kingSquare(B.engine.turn()) : null;
  for (const [name, el] of B.squares) {
    const p = B.engine.get(name);
    if (last && (last.from === name || last.to === name)) el.classList.add('is-last');
    if (checkSq === name) el.classList.add('is-check');
    if (B.selected === name) el.classList.add('is-sel');
    const target = B.targets.find((m) => m.to === name);
    if (target) el.classList.add(target.captured ? 'is-capture' : 'is-target');
    if (p) {
      const pc = pieceEl(p.color, p.type);
      el.append(pc);
      el.setAttribute('aria-label', `${name}, ${p.color === 'w' ? 'beyaz' : 'siyah'} ${PIECE_NAMES[p.type]}`);
    } else el.setAttribute('aria-label', name);
    el.tabIndex = name === B.focus ? 0 : -1;
  }
  if (animate && !prefersReducedMotion()) animateMove(animate.from, animate.to);
  paintBanner();
}

function kingSquare(color) {
  for (const row of B.engine.board()) for (const p of row) if (p && p.type === 'k' && p.color === color) return p.square;
  return null;
}

function animateMove(from, to) {
  const a = B.squares.get(from); const b = B.squares.get(to);
  const pc = b?.querySelector('.ch-pc');
  if (!a || !b || !pc) return;
  const ra = a.getBoundingClientRect(); const rb = b.getBoundingClientRect();
  const dx = ra.left - rb.left; const dy = ra.top - rb.top;
  pc.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], { duration: 170, easing: 'cubic-bezier(.2,.8,.2,1)' });
}

function paintBanner() {
  const v = B.view; const g = v?.game; const el = B.banner;
  if (!el) return;
  if (!g || v.status !== 'playing' || !g.firstMoveUntil) { el.hidden = true; return; }
  const left = Math.max(0, Math.ceil((g.firstMoveUntil - B.ctx.serverNow()) / 1000));
  const mine = g.turn === myColor();
  el.hidden = false;
  el.classList.toggle('is-urgent', mine && left <= 10);
  el.textContent = mine ? `İlk hamleni yap: ${left} sn` : `Rakibin ilk hamlesi bekleniyor: ${left} sn`;
}

/* ------------------------------ Seçim ve hamle ------------------------------ */
function select(square) {
  const p = B.engine.get(square);
  if (!p || p.color !== myColor() || !canMove()) { clearSelection(); return; }
  B.selected = square;
  B.targets = B.engine.moves({ square, verbose: true });
  render();
}

function clearSelection(repaint = true) {
  B.selected = null; B.targets = [];
  if (repaint) render();
}

async function tryMove(from, to) {
  const candidates = B.targets.filter((m) => m.from === from && m.to === to);
  if (!candidates.length) return false;
  let promotion;
  if (candidates.some((m) => m.promotion)) {
    promotion = await choosePromotion(to);
    if (!promotion) { render(); return true; }
  }
  const prevFen = B.engine.fen();
  const local = B.engine.move({ from, to, promotion });
  if (!local) return false;
  B.pending = { from, to, prevFen };
  B.selected = null; B.targets = [];
  B.focus = to;
  playSound(local);
  render({ animate: { from, to } });
  const res = await B.ctx.act('move', { from, to, promotion }, { quiet: true });
  B.pending = null;
  if (!res.ok) {
    toast({ title: res.message || 'Hamle yapılamadı.', tone: 'error' });
    B.engine = Engine().create(B.view.game.fen);
    render();
  }
  return true;
}

function choosePromotion(to) {
  return new Promise((resolve) => {
    const color = myColor();
    const el = B.squares.get(to);
    const close = (val) => { overlay.remove(); document.removeEventListener('keydown', onEsc); resolve(val); };
    const onEsc = (e) => { if (e.key === 'Escape') close(null); };
    const opts = ['q', 'r', 'b', 'n'].map((t) => h('button', { type: 'button', class: 'ch-promo-opt', 'aria-label': PIECE_NAMES[t], on: { click: () => close(t) } }, pieceEl(color, t)));
    const box = h('div', { class: 'ch-promo', role: 'dialog', 'aria-label': 'Terfi seç' }, ...opts);
    const overlay = h('div', { class: 'ch-promo-layer', on: { pointerdown: (e) => { if (e.target === overlay) close(null); } } }, box);
    const r = el.getBoundingClientRect(); const fr = B.board.parentElement.getBoundingClientRect(); const br = B.board.getBoundingClientRect();
    const top = r.top - fr.top;
    const lower = r.top - br.top > br.height / 2;
    box.style.setProperty('--x', `${r.left - fr.left}px`);
    box.style.setProperty('--y', `${lower ? top - r.height * 3 : top}px`);
    box.style.setProperty('--s', `${r.width}px`);
    box.classList.toggle('is-up', lower);
    B.board.parentElement.append(overlay);
    document.addEventListener('keydown', onEsc);
    opts[0].focus();
  });
}

function playSound(mv) {
  const s = B.ctx.sound;
  if (!mv) return;
  if (mv.san && /#$/.test(mv.san)) s.play('win');
  else if (mv.san && /\+$/.test(mv.san)) s.play('notify');
  else if (mv.captured) s.play('capture');
  else s.play('move');
}

/* ------------------------------ İşaretçi (sürükle / tıkla) ------------------------------ */
function squareFromPoint(x, y) {
  const el = document.elementFromPoint(x, y);
  return el?.closest?.('.ch-sq')?.dataset.sq || null;
}

function onPointerDown(e) {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  const sqEl = e.target.closest('.ch-sq');
  if (!sqEl) return;
  const name = sqEl.dataset.sq;
  B.focus = name;
  if (B.selected && B.targets.some((m) => m.to === name)) { e.preventDefault(); tryMove(B.selected, name); return; }
  const p = B.engine.get(name);
  if (!p || p.color !== myColor() || !canMove()) { if (B.selected) clearSelection(); return; }
  e.preventDefault();
  const wasSelected = B.selected === name;
  select(name);
  const pc = B.squares.get(name)?.querySelector('.ch-pc');
  if (!pc) return;
  B.drag = { from: name, startX: e.clientX, startY: e.clientY, ghost: null, pc, moved: false, wasSelected, id: e.pointerId };
  B.board.setPointerCapture(e.pointerId);
  B.board.addEventListener('pointermove', onPointerMove);
  B.board.addEventListener('pointerup', onPointerUp);
  B.board.addEventListener('pointercancel', onPointerCancel);
}

function onPointerMove(e) {
  const d = B.drag; if (!d || e.pointerId !== d.id) return;
  if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 5) return;
  if (!d.moved) {
    d.moved = true;
    const size = B.squares.get(d.from).getBoundingClientRect().width;
    d.ghost = d.pc.cloneNode(true);
    d.ghost.classList.add('ch-ghost');
    d.ghost.style.setProperty('--gs', `${size * 1.08}px`);
    document.body.append(d.ghost);
    d.pc.classList.add('is-lifted');
  }
  d.ghost.style.setProperty('--gx', `${e.clientX}px`);
  d.ghost.style.setProperty('--gy', `${e.clientY}px`);
  const over = squareFromPoint(e.clientX, e.clientY);
  for (const el of B.squares.values()) el.classList.toggle('is-hover', el.dataset.sq === over && B.targets.some((m) => m.to === over));
}

function endDrag() {
  const d = B.drag; if (!d) return null;
  B.drag = null;
  d.ghost?.remove();
  d.pc.classList.remove('is-lifted');
  B.board.removeEventListener('pointermove', onPointerMove);
  B.board.removeEventListener('pointerup', onPointerUp);
  B.board.removeEventListener('pointercancel', onPointerCancel);
  for (const el of B.squares.values()) el.classList.remove('is-hover');
  return d;
}

function onPointerUp(e) {
  const d = endDrag(); if (!d) return;
  if (!d.moved) { if (d.wasSelected) clearSelection(); return; }
  const to = squareFromPoint(e.clientX, e.clientY);
  if (to && to !== d.from && B.targets.some((m) => m.to === to)) tryMove(d.from, to);
  else render();
}

function onPointerCancel() { endDrag(); render(); }

/* ------------------------------ Klavye ------------------------------ */
function onKey(e) {
  const keys = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  if (keys[e.key]) {
    e.preventDefault();
    const [df, dr] = keys[e.key];
    const flip = orientation() === 'b' ? -1 : 1;
    const f = Math.min(7, Math.max(0, FILES.indexOf(B.focus[0]) + df * flip));
    const r = Math.min(7, Math.max(0, Number(B.focus[1]) - 1 + dr * flip));
    B.focus = squareAt(f, r);
    for (const [name, el] of B.squares) el.tabIndex = name === B.focus ? 0 : -1;
    B.squares.get(B.focus)?.focus();
    return;
  }
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    const name = B.focus;
    if (B.selected && B.targets.some((m) => m.to === name)) tryMove(B.selected, name);
    else if (B.selected === name) clearSelection();
    else select(name);
    requestAnimationFrame(() => B.squares.get(B.focus)?.focus());
  } else if (e.key === 'Escape' && B.selected) clearSelection();
}

/* ------------------------------ Saat ------------------------------ */
function fmtClock(ms) {
  const t = Math.max(0, ms);
  if (t < 10000) return `0:${String(Math.floor(t / 1000)).padStart(2, '0')},${Math.floor((t % 1000) / 100)}`;
  const s = Math.ceil(t / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function clockRemaining(color) {
  const v = B.view; const g = v?.game; if (!g) return 0;
  const base = g.clocks[color];
  if (v.status !== 'playing' || g.running !== color) return base;
  return base - (B.ctx.serverNow() - v.serverNow);
}

function tickClocks() {
  for (const el of document.querySelectorAll('.ch-clock')) {
    const c = el.dataset.color;
    const ms = clockRemaining(c);
    el.textContent = fmtClock(ms);
    const g = B.view?.game;
    el.classList.toggle('is-active', !!g && B.view.status === 'playing' && g.turn === c);
    el.classList.toggle('is-low', ms < 20000 && !!g && B.view.status === 'playing');
  }
  paintBanner();
}

/* ------------------------------ Masa arayüzü sözleşmesi ------------------------------ */
const ui = {
  mount(stage, ctx) {
    B.ctx = ctx;
    B.manualFlip = false;
    buildBoard(stage);
    clearInterval(B.clockTimer);
    B.clockTimer = setInterval(tickClocks, 100);
  },
  unmount() {
    clearInterval(B.clockTimer);
    endDrag();
    B.board = null; B.engine = null; B.view = null; B.selected = null; B.targets = []; B.lastKey = '';
  },
  update(view, ctx, prev) {
    B.ctx = ctx;
    const g = view.game;
    if (!g) return;
    const prevPlies = prev?.game?.plies ?? -1;
    B.view = view;
    if (B.pending && g.plies <= (prev?.game?.plies ?? 0)) return; // kendi hamlemizin onayı bekleniyor
    B.engine = Engine().create(g.fen);
    const key = `${view.id}:${g.plies}`;
    let animate = null;
    if (B.lastKey && key !== B.lastKey && g.lastMove && g.plies === prevPlies + 1) {
      const mine = g.history.length && g.turn !== myColor();
      if (!mine) { animate = g.lastMove; playSound({ san: g.lastMove.san, captured: /x/.test(g.lastMove.san) }); }
    }
    if (!B.lastKey || view.id !== (prev?.id)) B.focus = myColor() === 'b' ? 'e7' : 'e2';
    B.lastKey = key;
    if (B.selected && (view.status !== 'playing' || g.turn !== myColor())) { B.selected = null; B.targets = []; }
    else if (B.selected) B.targets = B.engine.moves({ square: B.selected, verbose: true });
    render({ animate });
  },
  isTurn(p, view) { return view.status === 'playing' && view.game && p.seat === view.game.turn; },
  canAbort(view) { return !!view.game && view.game.plies < 2; },
  seatExtra(p, view) {
    const g = view.game; if (!g || !p.seat) return null;
    const caps = (g.captured?.[p.seat] || []).slice().sort((a, b) => VALUE[b] - VALUE[a]);
    const diff = (g.material || 0) * (p.seat === 'w' ? 1 : -1);
    const enemy = p.seat === 'w' ? 'b' : 'w';
    return [
      h('div', { class: 'ch-caps', 'aria-label': 'Alınan taşlar' }, caps.map((t) => pieceEl(enemy, t, 'ch-cap')), diff > 0 ? h('span', { class: 'ch-adv' }, `+${diff}`) : null),
      h('div', { class: 'clock ch-clock', data: { color: p.seat } }, fmtClock(clockRemaining(p.seat)))
    ];
  },
  sidePanel(view, ctx) {
    const g = view.game; if (!g) return [];
    const me = myColor();
    let status;
    if (view.status === 'finished') status = view.result?.reasonLabel || 'Oyun bitti';
    else if (g.turn === me) status = g.check ? 'Şah! Sıra sende' : 'Sıra sende';
    else if (view.bot && g.botThinking) status = `${view.bot.label} Bot düşünüyor`;
    else status = g.check ? 'Rakibe şah çektin' : 'Rakibin düşünüyor';
    const pairs = [];
    for (let i = 0; i < g.history.length; i += 2) pairs.push([g.history[i], g.history[i + 1]]);
    const list = h('ol', { class: 'ch-moves', 'aria-label': 'Hamleler' }, pairs.map(([w, b], i) => h('li', {},
      h('span', { class: 'ch-mn' }, `${i + 1}.`),
      h('span', { class: `ch-mv ${i * 2 === g.history.length - 1 ? 'is-cur' : ''}` }, trSan(w)),
      h('span', { class: `ch-mv ${i * 2 + 1 === g.history.length - 1 ? 'is-cur' : ''}` }, b ? trSan(b) : ''))));
    requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; list.scrollLeft = list.scrollWidth; });
    const out = [
      h('div', { class: `tb-status ${g.turn === me && view.status === 'playing' ? 'is-mine' : ''}` }, status),
      h('div', { class: 'ch-moves-head' }, h('span', { class: 'mini-label' }, 'Hamleler'), h('span', { class: 'faint small' }, `${Math.round(g.initialMs / 60000)} dk + ${Math.round(g.incrementMs / 1000)} sn`)),
      g.history.length ? list : h('p', { class: 'faint small ch-moves-empty' }, me === 'w' ? 'Beyazla başlıyorsun. İlk hamle senin.' : me === 'b' ? 'Siyahla oynuyorsun. Beyazın ilk hamlesini bekle.' : 'Oyun başladı.')
    ];
    if (view.status === 'playing' && g.drawOffer) {
      if (g.drawOffer === view.you) out.push(h('div', { class: 'ch-offer' }, h('span', {}, 'Beraberlik teklifin rakipte.'), h('button', { class: 'btn btn-xs btn-line', type: 'button', on: { click: () => ctx.act('draw', { action: 'cancel' }) } }, 'Geri al')));
      else out.push(h('div', { class: 'ch-offer is-in' }, h('span', {}, 'Rakibin beraberlik teklif ediyor.'),
        h('div', { class: 'ch-offer-actions' },
          h('button', { class: 'btn btn-xs btn-gold', type: 'button', on: { click: () => ctx.act('draw', { action: 'accept' }) } }, 'Kabul et'),
          h('button', { class: 'btn btn-xs btn-line', type: 'button', on: { click: () => ctx.act('draw', { action: 'decline' }) } }, 'Reddet'))));
    }
    return out;
  },
  actions(view, ctx) {
    const g = view.game; if (!g) return [];
    const out = [h('button', { class: 'icon-btn', type: 'button', title: 'Tahtayı çevir', 'aria-label': 'Tahtayı çevir', on: { click: () => { B.manualFlip = !B.manualFlip; render(); } } }, icon('arrow-down-up'))];
    if (view.status === 'playing') {
      const disabled = g.plies < 2 || !!g.drawOffer || g.drawOffersLeft <= 0;
      out.push(h('button', { class: 'btn btn-line btn-sm', type: 'button', disabled, title: g.drawOffersLeft <= 0 ? 'Teklif hakkın bitti' : undefined, on: { click: () => ctx.act('draw', { action: 'offer' }) } }, icon('handshake'), 'Beraberlik'));
    }
    return out;
  },
  resultExtra(view) {
    const g = view.game; if (!g || !g.history.length) return null;
    return h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => copyPgn(view) } }, icon('copy'), 'PGN olarak kopyala');
  }
};

function copyPgn(view) {
  const g = view.game;
  const white = view.players.find((p) => p.seat === 'w')?.username || 'Beyaz';
  const black = view.players.find((p) => p.seat === 'b')?.username || 'Siyah';
  const r = view.result;
  const winnerSeat = r?.winner ? view.players.find((p) => p.uid === r.winner)?.seat : null;
  const result = r ? (r.draw ? '1/2-1/2' : winnerSeat === 'w' ? '1-0' : winnerSeat === 'b' ? '0-1' : '*') : '*';
  const d = new Date(view.startedAt || Date.now());
  const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  let moves = '';
  g.history.forEach((san, i) => { moves += `${i % 2 === 0 ? `${i / 2 + 1}. ` : ''}${san} `; });
  const pgn = `[Event "PlayMatrix Satranç"]\n[Site "playmatrix.com.tr"]\n[Date "${date}"]\n[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n\n${moves}${result}\n`;
  navigator.clipboard.writeText(pgn).then(() => toast({ title: 'PGN kopyalandı', tone: 'ok', timeout: 2200 })).catch(() => toast({ title: 'Kopyalanamadı', tone: 'error' }));
}

const client = createTableClient({
  game: 'chess',
  title: 'Satranç',
  rules: RULES,
  tagline: 'Bota karşı, açık masada ya da arkadaşınla; bahisli ya da antrenman.',
  settingsText: (c) => `${c.clockMin} dk + ${c.incrementSec} sn`,
  ui
});

client.start().catch((error) => console.error('[Satranç] başlatılamadı', error));
