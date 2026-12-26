/* Satranç ekranı: mermer ya da ceviz tahta, 3B taşlar, sürükle-bırak ve tıkla-oyna, terfi seçimi, saatler, hamle şeridi,
   geçmişe bakma, görünüm seçimi, beraberlik ve PGN. Tahta her güncellemede yeniden kurulmaz; yalnızca değişen kareler çizilir. */
import '../../../shared/chess-engine.js?v=7';
import { h, icon, prefersReducedMotion } from '../core/dom.js?v=7';
import { toast, openDrawer } from '../core/ui.js?v=7';
import { createTableClient, ruleText, reasonText } from './tables.js?v=7';
import { injectPieceSprite, pieceEl, PIECE_NAMES } from './chess-pieces.js?v=7';

const Engine = () => window.PMChess;
const FILES = 'abcdefgh';
const TR = { K: 'Ş', Q: 'V', R: 'K', B: 'F', N: 'A' };
const trSan = (s) => String(s || '').replace(/^[KQRBN]/, (m) => TR[m]).replace(/=([QRBN])/, (_, p) => `=${TR[p]}`);
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const BOARDS = [
  { id: 'gece', name: 'Gece mavisi' },
  { id: 'zumrut', name: 'Zümrüt' },
  { id: 'ametist', name: 'Ametist' },
  { id: 'ceviz', name: 'Ceviz' }
];
const SETS = [{ id: '3d', name: '3B taşlar' }, { id: 'klasik', name: 'Klasik çizim' }];

const rules = (c) => {
  const t = ruleText(c);
  return [
    ['Oda kurma:', 'Bota karşı hemen oynayabilir, lobideki açık odalara girebilir ya da kodla özel oda açıp arkadaşını davet edebilirsin.'],
    ['Bahis:', `${t.bet} Odaya girdiğinde bahsin emanete alınır; oyun bitince kazanana ödenir.`],
    ['Kazanç:', `${t.prize} Beraberlik ve iptalde bahis iade edilir.`],
    ['Saat:', `Her oyuncunun süresi ${c.clockMin || 10} dakikadır${c.incrementSec ? `; her hamlede ${c.incrementSec} saniye eklenir` : ''}. Saatler iki taraf da ilk hamlesini yapınca işlemeye başlar. Süresi biten kaybeder; rakibinde mat edecek taş yoksa oyun berabere biter.`],
    ['İlk hamle:', 'İlk hamle için 30 saniyen var. Yapılmazsa oyun iptal edilir ve bahisler iade edilir.'],
    ['Kurallar:', 'Rok, geçerken alma ve terfi dahil tüm resmi kurallar geçerlidir. Mat, pat, yetersiz taş, üçlü tekrar ve 50 hamle kuralı otomatik uygulanır.'],
    ['Bağlantı:', 'Oyun sırasında bağlantın koparsa 60 saniye içinde dönmelisin; dönmezsen oyunu hükmen kaybedersin.'],
    ['Bot gücü:', t.bot],
    ['Adil oyun:', 'Aynı rakiple aynı gün oynanan ilk 5 maç seviyene ve haftalık sıralamaya sayılır.']
  ];
};

const B = {
  board: null, frame: null, squares: new Map(), layoutFor: '', engine: null, view: null, ctx: null,
  manualFlip: false, selected: null, targets: [], pending: null, drag: null, promo: null,
  lastKey: '', focus: 'e2', clockTimer: 0, beep: 0, review: null
};
/** Oyunun her hamleden sonraki konumları; geçmişe bakınca doldurulur, yeni hamlede yalnızca eksik kısım eklenir. */
const past = { id: '', engine: null, list: [] };

const myColor = (v = B.view) => v?.game?.myColor || null;
const orientation = () => {
  const base = myColor() === 'b' ? 'b' : 'w';
  return B.manualFlip ? (base === 'w' ? 'b' : 'w') : base;
};
const canMove = () => {
  const v = B.view;
  return !!(v && v.status === 'playing' && myColor() && v.game.turn === myColor() && !B.pending && B.review === null);
};
const squareAt = (f, r) => `${FILES[f]}${r + 1}`;

/* ------------------------------ Tahta ------------------------------ */
function buildBoard(stage) {
  injectPieceSprite();
  const board = h('div', { class: 'ch-board', role: 'group', 'aria-label': 'Satranç tahtası. Ok tuşlarıyla gez, Enter ile seç ve oyna.' });
  for (let i = 0; i < 64; i += 1) board.append(h('div', { class: 'ch-sq', role: 'button', tabindex: '-1' }));
  const frame = h('div', { class: 'ch-frame', data: { board: savedLook('pm_board', BOARDS) } }, board);
  document.documentElement.dataset.pieces = savedLook('pm_pieces', SETS);
  stage.append(frame);
  B.board = board; B.frame = frame; B.layoutFor = ''; B.squares.clear();
  board.addEventListener('pointerdown', onPointerDown);
  board.addEventListener('keydown', onKey);
  board.addEventListener('contextmenu', (e) => e.preventDefault());
}

/** Kayıtlı görünüm seçimi; yoksa listenin ilki. */
function savedLook(key, list) {
  try { const id = localStorage.getItem(key); if (list.some((x) => x.id === id)) return id; } catch (_) { /* yoksay */ }
  return list[0].id;
}
/** Tahta ve taş görünümü: seçim anında uygulanır ve bu cihazda hatırlanır. */
function openLook() {
  const group = (title, key, list, thumb, apply) => {
    const buttons = list.map((x) => h('button', { class: 'ch-look', type: 'button', 'aria-pressed': String(savedLook(key, list) === x.id), on: { click: () => {
      try { localStorage.setItem(key, x.id); } catch (_) { /* yoksay */ }
      apply(x.id);
      B.ctx.sound.play('move');
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(list[i].id === x.id)));
    } } }, thumb(x.id), h('span', {}, x.name)));
    return [h('h3', {}, title), h('div', { class: 'ch-look-grid' }, buttons)];
  };
  const mini = (attrs) => h('span', { class: 'ch-mini', data: attrs, 'aria-hidden': 'true' }, pieceEl('b', 'k'), pieceEl('w', 'n'));
  openDrawer({ title: 'Görünüm', className: 'tb-details', content: h('div', { class: 'ch-looks' },
    group('Tahta', 'pm_board', BOARDS, (id) => mini({ board: id }), (id) => { if (B.frame) B.frame.dataset.board = id; }),
    group('Taşlar', 'pm_pieces', SETS, (id) => mini({ board: 'gece', pieces: id }), (id) => { document.documentElement.dataset.pieces = id; })) });
}

/** Kare adlarını yönelime göre atar. Yalnızca oyun başında ve tahta çevrilince çalışır. */
function layout(o) {
  B.layoutFor = o;
  B.squares.clear();
  [...B.board.children].forEach((el, i) => {
    const row = Math.floor(i / 8); const col = i % 8;
    const f = o === 'w' ? col : 7 - col;
    const r = o === 'w' ? 7 - row : row;
    const name = squareAt(f, r);
    el.dataset.sq = name;
    el.className = `ch-sq ${(f + r) % 2 === 0 ? 'is-dark' : 'is-light'}`;
    el.replaceChildren();
    if (row === 7) el.append(h('span', { class: 'ch-coord ch-file', 'aria-hidden': 'true' }, FILES[f]));
    if (col === 0) el.append(h('span', { class: 'ch-coord ch-rank', 'aria-hidden': 'true' }, String(r + 1)));
    B.squares.set(name, { el, code: '', pc: null, label: '' });
  });
}

function positions() {
  const v = B.view; const hist = v.game.history;
  if (past.id !== v.id) { past.id = v.id; past.engine = Engine().create(); past.list = [{ fen: past.engine.fen(), last: null }]; }
  while (past.list.length <= hist.length) {
    const m = past.engine.move(hist[past.list.length - 1]);
    if (!m) break;
    past.list.push({ fen: past.engine.fen(), last: { from: m.from, to: m.to, san: m.san } });
  }
  return past.list;
}

/** Ekranda gösterilecek konum: canlı oyun ya da geçmişten seçilen hamle. */
function shown() {
  const pos = B.review !== null ? positions()[B.review] : null;
  if (pos) return { engine: Engine().create(pos.fen), last: pos.last };
  return { engine: B.engine, last: B.pending || B.view.game.lastMove };
}

function kingSquare(engine, color) {
  for (const row of engine.board()) for (const p of row) if (p && p.type === 'k' && p.color === color) return p.square;
  return null;
}
/** Sonuçlanan oyunda kaybedenin rengi: şahı tahtada devrilir. */
function fallenColor() {
  const v = B.view; const winner = v.status === 'finished' && !v.result?.aborted ? v.result?.winner : null;
  return winner && B.review === null ? v.players.find((p) => p.uid !== winner)?.seat || null : null;
}

/**
 * Tahtayı çizer. move verilirse taş eski karesinden kayarak gelir, alınan taş sönerek kalkar.
 * @param {{from:string,to:string,at?:{x:number,y:number}}|null} move  at: sürükleyip bırakılan nokta
 */
function render(move = null) {
  if (!B.board || !B.engine || !B.view?.game) return;
  const o = orientation();
  if (B.layoutFor !== o) layout(o);
  const { engine, last } = shown();
  const inCheck = engine.inCheck();
  const checkSq = inCheck ? kingSquare(engine, engine.turn()) : null;
  const fallen = fallenColor();
  const mine = canMove() ? myColor() : null;
  const hops = move ? hopsOf(move, engine) : [];
  const calm = prefersReducedMotion();
  for (const [name, s] of B.squares) {
    const p = engine.get(name);
    const code = p ? p.color + p.type : '';
    if (s.code !== code) {
      const old = s.pc;
      if (old && move && !calm && !hops.some((x) => x.from === name)) { old.classList.add('is-taken'); setTimeout(() => old.remove(), 300); } else old?.remove();
      s.pc = p ? pieceEl(p.color, p.type) : null;
      if (s.pc) s.el.append(s.pc);
      s.code = code;
    }
    s.pc?.classList.toggle('is-fallen', !!fallen && code === `${fallen}k`);
    const target = B.targets.find((m) => m.to === name);
    const cl = s.el.classList;
    cl.toggle('is-last', !!last && (last.from === name || last.to === name));
    cl.toggle('is-check', checkSq === name);
    cl.toggle('is-sel', B.selected === name);
    cl.toggle('is-target', !!target && !target.captured);
    cl.toggle('is-capture', !!target?.captured);
    cl.toggle('is-mine', !!mine && p?.color === mine);
    const label = `${name}${p ? `, ${p.color === 'w' ? 'beyaz' : 'siyah'} ${PIECE_NAMES[p.type]}` : ', boş'}${B.selected === name ? ', seçili' : target ? ', oynanabilir' : ''}`;
    if (s.label !== label) { s.label = label; s.el.setAttribute('aria-label', label); }
    s.el.tabIndex = name === B.focus ? 0 : -1;
  }
  if (!calm) hops.forEach((x) => slide(x.from, x.to, x.at));
  if (move) ripple(move.to);
}

/** Bir hamlenin taş hareketleri: rokta kale de kayar. */
function hopsOf(move, engine) {
  const out = [{ from: move.from, to: move.to, at: move.at }];
  const p = engine.get(move.to);
  const df = FILES.indexOf(move.to[0]) - FILES.indexOf(move.from[0]);
  if (p?.type === 'k' && Math.abs(df) === 2) {
    const r = move.to[1];
    out.push(df > 0 ? { from: `h${r}`, to: `f${r}` } : { from: `a${r}`, to: `d${r}` });
  }
  return out;
}

function slide(from, to, at = null) {
  const b = B.squares.get(to); const a = B.squares.get(from);
  if (!b?.pc || (!a && !at)) return;
  const rb = b.el.getBoundingClientRect();
  const ra = at ? null : a.el.getBoundingClientRect();
  const dx = at ? at.x - (rb.left + rb.width / 2) : ra.left - rb.left;
  const dy = at ? at.y - (rb.top + rb.height / 2) : ra.top - rb.top;
  if (!dx && !dy) return;
  b.el.classList.add('is-moving');
  const anim = b.pc.animate(
    [{ transform: `translate(${dx}px, ${dy}px) scale(${at ? 1.08 : 1})` }, { transform: 'translate(0, 0) scale(1)' }],
    { duration: at ? 110 : Math.min(260, 150 + Math.hypot(dx, dy) * 0.25), easing: 'cubic-bezier(.2,.8,.2,1)' });
  const end = () => b.el.classList.remove('is-moving');
  anim.addEventListener('finish', end);
  anim.addEventListener('cancel', end);
}

/** Taşın konduğu karede kısa bir ışık halkası. */
function ripple(name) {
  const s = B.squares.get(name);
  if (!s || prefersReducedMotion()) return;
  s.el.querySelector('.ch-ripple')?.remove();
  const r = h('span', { class: 'ch-ripple', 'aria-hidden': 'true' });
  s.el.append(r);
  setTimeout(() => r.remove(), 620);
}

/* ------------------------------ Seçim ve hamle ------------------------------ */
function select(square) {
  const p = B.engine.get(square);
  if (!p || p.color !== myColor() || !canMove()) { clearSelection(); return; }
  B.selected = square;
  B.targets = B.engine.moves({ square, verbose: true });
  render();
}

function clearSelection() {
  B.selected = null; B.targets = [];
  render();
}

async function tryMove(from, to, at = null) {
  const candidates = B.targets.filter((m) => m.from === from && m.to === to);
  if (!candidates.length || !canMove()) return;
  let promotion;
  if (candidates.some((m) => m.promotion)) {
    promotion = await choosePromotion(to);
    if (!promotion || !canMove()) { render(); return; }
  }
  const local = B.engine.move({ from, to, promotion });
  if (!local) { render(); return; }
  const viewId = B.view.id;
  B.pending = { from, to };
  B.selected = null; B.targets = [];
  B.focus = to;
  playSound(local);
  render({ from, to, at });
  const res = await B.ctx.act('move', { from, to, promotion }, { quiet: true });
  if (!B.board || B.view?.id !== viewId) return;
  B.pending = null;
  if (!res.ok) {
    toast({ title: res.message || 'Hamle yapılamadı.', tone: 'error' });
    B.engine = Engine().create(B.view.game.fen);
  }
  render();
}

function choosePromotion(to) {
  return new Promise((resolve) => {
    const color = myColor();
    const close = (val) => { if (!B.promo) return; B.promo = null; overlay.remove(); document.removeEventListener('keydown', onEsc); resolve(val); };
    const onEsc = (e) => { if (e.key === 'Escape') close(null); };
    const opts = ['q', 'r', 'b', 'n'].map((t) => h('button', { type: 'button', class: 'ch-promo-opt', 'aria-label': PIECE_NAMES[t], on: { click: () => close(t) } }, pieceEl(color, t)));
    const box = h('div', { class: 'ch-promo', role: 'dialog', 'aria-label': 'Terfi seç' }, ...opts);
    const overlay = h('div', { class: 'ch-promo-layer', on: { pointerdown: (e) => { if (e.target === overlay) close(null); } } }, box);
    const r = B.squares.get(to).el.getBoundingClientRect(); const fr = B.frame.getBoundingClientRect(); const br = B.board.getBoundingClientRect();
    const top = r.top - fr.top;
    const lower = r.top - br.top > br.height / 2;
    box.style.setProperty('--x', `${r.left - fr.left}px`);
    box.style.setProperty('--y', `${lower ? top - r.height * 3 : top}px`);
    box.style.setProperty('--s', `${r.width}px`);
    box.classList.toggle('is-up', lower);
    B.frame.append(overlay);
    B.promo = { close };
    document.addEventListener('keydown', onEsc);
    opts[0].focus();
  });
}

function playSound(mv) {
  const s = B.ctx.sound;
  if (/#$/.test(mv?.san || '')) s.play('capture'); // sonuç kartı kazanma ya da kaybetme sesini ayrıca çalar
  else if (/\+$/.test(mv?.san || '')) s.play('notify');
  else if (mv?.captured) s.play('capture');
  else s.play('move');
}

/* ------------------------------ İşaretçi (sürükle / tıkla) ------------------------------ */
const squareFromPoint = (x, y) => document.elementFromPoint(x, y)?.closest?.('.ch-sq')?.dataset.sq || null;

function onPointerDown(e) {
  if ((e.button !== 0 && e.pointerType === 'mouse') || B.drag) return;
  const name = e.target.closest('.ch-sq')?.dataset.sq;
  if (!name) return;
  if (B.review !== null) { exitReview(); return; }
  B.focus = name;
  if (B.selected && B.targets.some((m) => m.to === name)) { e.preventDefault(); tryMove(B.selected, name); return; }
  const p = B.engine.get(name);
  if (!p || p.color !== myColor() || !canMove()) { if (B.selected) clearSelection(); return; }
  e.preventDefault();
  const wasSelected = B.selected === name;
  select(name);
  const s = B.squares.get(name);
  if (!s?.pc) return;
  B.drag = { from: name, startX: e.clientX, startY: e.clientY, ghost: null, pc: s.pc, over: null, moved: false, wasSelected, id: e.pointerId };
  B.board.setPointerCapture(e.pointerId);
  B.board.addEventListener('pointermove', onPointerMove);
  B.board.addEventListener('pointerup', onPointerUp);
  B.board.addEventListener('pointercancel', onPointerCancel);
}

function onPointerMove(e) {
  const d = B.drag; if (!d || e.pointerId !== d.id) return;
  if (!d.moved) {
    if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 5) return;
    d.moved = true;
    const size = B.squares.get(d.from).el.getBoundingClientRect().width;
    d.ghost = d.pc.cloneNode(true);
    d.ghost.classList.add('ch-ghost');
    d.ghost.style.setProperty('--gs', `${size * (e.pointerType === 'touch' ? 1.45 : 1.12)}px`);
    document.body.append(d.ghost);
    d.pc.classList.add('is-lifted');
  }
  d.ghost.style.setProperty('transform', `translate3d(${e.clientX}px, ${e.clientY}px, 0) translate(-50%, ${e.pointerType === 'touch' ? '-78%' : '-55%'})`);
  const at = squareFromPoint(e.clientX, e.clientY);
  const over = at && B.targets.some((m) => m.to === at) ? at : null;
  if (over !== d.over) {
    B.squares.get(d.over)?.el.classList.remove('is-hover');
    B.squares.get(over)?.el.classList.add('is-hover');
    d.over = over;
  }
}

function endDrag() {
  const d = B.drag; if (!d) return null;
  B.drag = null;
  d.ghost?.remove();
  d.pc.classList.remove('is-lifted');
  B.squares.get(d.over)?.el.classList.remove('is-hover');
  B.board?.removeEventListener('pointermove', onPointerMove);
  B.board?.removeEventListener('pointerup', onPointerUp);
  B.board?.removeEventListener('pointercancel', onPointerCancel);
  return d;
}

function onPointerUp(e) {
  if (B.drag && e.pointerId !== B.drag.id) return;
  const d = endDrag(); if (!d) return;
  if (!d.moved) { if (d.wasSelected) clearSelection(); return; }
  const at = { x: e.clientX, y: e.clientY };
  const to = squareFromPoint(at.x, at.y);
  if (to && to !== d.from && B.targets.some((m) => m.to === to)) tryMove(d.from, to, at);
  else if (!prefersReducedMotion()) slide(d.from, d.from, at); // geçersiz kare: taş yerine döner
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
    const old = B.squares.get(B.focus);
    if (old) old.el.tabIndex = -1;
    B.focus = squareAt(f, r);
    const next = B.squares.get(B.focus);
    next.el.tabIndex = 0;
    next.el.focus();
    return;
  }
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    if (B.review !== null) { exitReview(); return; }
    const name = B.focus;
    if (B.selected && B.targets.some((m) => m.to === name)) tryMove(B.selected, name);
    else if (B.selected === name) clearSelection();
    else select(name);
  } else if (e.key === 'Escape' && B.selected) clearSelection();
}

/* ------------------------------ Geçmişe bakma ------------------------------ */
function goTo(ply) {
  const total = B.view.game.history.length;
  const n = Math.max(0, Math.min(total, ply));
  const from = B.review === null ? total : B.review;
  B.review = n === total ? null : n;
  B.selected = null; B.targets = [];
  const step = n === from + 1 ? positions()[n]?.last : null; // ileri tek adımda hamle oynatılır
  render(step ? { from: step.from, to: step.to } : null);
  if (step) playSound({ san: step.san, captured: /x/.test(step.san) });
  B.ctx.repaintHud();
}
const step = (dir) => goTo((B.review === null ? B.view.game.history.length : B.review) + dir);
function exitReview() { B.review = null; render(); B.ctx.repaintHud(); }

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

function paintClock(el) {
  const v = B.view; const g = v?.game;
  const playing = !!g && v.status === 'playing';
  const c = el.dataset.color;
  const ms = clockRemaining(c);
  const text = fmtClock(ms);
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle('is-active', playing && g.turn === c);
  el.classList.toggle('is-low', playing && ms < 20000);
  // son 10 saniyede kendi sıranda her saniye uyarı sesi
  if (playing && c === myColor() && g.running === c && ms > 0 && ms < 10000) {
    const sec = Math.ceil(ms / 1000);
    if (B.beep !== sec) { B.beep = sec; B.ctx.sound.play('count'); }
  }
}
function tickClocks() {
  for (const el of document.querySelectorAll('.ch-clock')) paintClock(el);
  if (B.view?.game?.firstMoveUntil) B.ctx.repaintStatus();
}

/* ------------------------------ Masa arayüzü sözleşmesi ------------------------------ */
const ui = {
  mount(stage, ctx) {
    B.ctx = ctx;
    B.manualFlip = false;
    B.review = null;
    buildBoard(stage);
    clearInterval(B.clockTimer);
    B.clockTimer = setInterval(tickClocks, 100);
  },
  unmount() {
    clearInterval(B.clockTimer);
    B.promo?.close(null);
    endDrag();
    B.board = null; B.frame = null; B.engine = null; B.view = null; B.pending = null; B.selected = null; B.targets = []; B.lastKey = ''; B.review = null;
    B.squares.clear(); B.layoutFor = '';
  },
  update(view, ctx, prev) {
    B.ctx = ctx;
    const g = view.game;
    if (!g) return;
    const prevPlies = prev?.game?.plies ?? -1;
    const newGame = B.view?.id !== view.id;
    B.view = view;
    if (newGame) { B.manualFlip = false; B.pending = null; B.selected = null; B.targets = []; B.review = null; B.lastKey = ''; B.promo?.close(null); }
    const offered = view.status === 'playing' && g.drawOffer && g.drawOffer !== view.you && prev?.game?.drawOffer !== g.drawOffer;
    if (offered) {
      ctx.sound.play('notify');
      toast({ title: 'Rakibin beraberlik teklif ediyor', tone: 'gold', timeout: 9000, actions: [{ label: 'Kabul et', primary: true, onClick: () => ctx.act('draw', { action: 'accept' }) }, { label: 'Reddet', onClick: () => ctx.act('draw', { action: 'decline' }) }] });
    }
    if (B.pending && view.status === 'playing' && g.plies <= Math.max(0, prevPlies)) return; // kendi hamlemizin onayı bekleniyor
    B.engine = Engine().create(g.fen);
    const key = `${view.id}:${g.plies}`;
    let move = null;
    if (B.lastKey && key !== B.lastKey && g.lastMove) {
      B.review = null; // yeni hamle gelince canlı konuma dönülür
      const ours = g.turn !== myColor();
      if (!ours && g.plies === prevPlies + 1) { move = { from: g.lastMove.from, to: g.lastMove.to }; playSound({ san: g.lastMove.san, captured: /x/.test(g.lastMove.san) }); }
    }
    if (!B.lastKey) B.focus = myColor() === 'b' ? 'e7' : 'e2';
    B.lastKey = key;
    if (view.status !== 'playing') B.promo?.close(null);
    if (B.selected && (view.status !== 'playing' || g.turn !== myColor())) { B.selected = null; B.targets = []; }
    else if (B.selected) B.targets = B.engine.moves({ square: B.selected, verbose: true });
    if (B.drag && (view.status !== 'playing' || g.turn !== myColor())) endDrag();
    B.frame.classList.toggle('is-my-turn', view.status === 'playing' && g.turn === myColor());
    render(move);
  },
  /** Mat ya da son hamle görülsün diye sonuç kartı kısa süre bekler. */
  resultDelay: (view) => (view.game?.plies ? 900 : 0),
  isTurn(p, view) { return view.status === 'playing' && view.game && p.seat === view.game.turn; },
  canAbort(view) { return !!view.game && view.game.plies < 2; },
  seatExtra(p, view) {
    const g = view.game; if (!g || !p.seat) return null;
    const caps = (g.captured?.[p.seat] || []).slice().sort((a, b) => VALUE[b] - VALUE[a]);
    const diff = (g.material || 0) * (p.seat === 'w' ? 1 : -1);
    const enemy = p.seat === 'w' ? 'b' : 'w';
    const clock = h('div', { class: 'clock ch-clock', data: { color: p.seat } });
    paintClock(clock);
    return [
      h('div', { class: 'ch-caps', role: 'img', 'aria-label': caps.length ? `Alınan taşlar: ${caps.map((t) => PIECE_NAMES[t]).join(', ')}` : 'Alınan taş yok' }, caps.map((t) => pieceEl(enemy, t, 'ch-cap')), diff > 0 ? h('span', { class: 'ch-adv' }, `+${diff}`) : null),
      clock
    ];
  },
  /** Durum yazısı: geçmiş, ilk hamle süresi, şah ya da sıra. */
  status(view, ctx) {
    const g = view.game; if (!g) return ['', ''];
    if (B.review !== null) return [`Geçmiş: ${B.review}. konum`, 'past'];
    if (view.status === 'finished') return [reasonText(view), ''];
    const mine = g.turn === myColor(view);
    if (g.firstMoveUntil) {
      const left = Math.max(0, Math.ceil((g.firstMoveUntil - ctx.serverNow()) / 1000));
      return mine ? [`İlk hamleni yap: ${left} sn`, left <= 10 ? 'check' : 'mine'] : [`Rakibin ilk hamlesi: ${left} sn`, ''];
    }
    if (mine) return g.check ? ['Şah! Sıra sende', 'check'] : ['Sıra sende', 'mine'];
    if (g.check) return ['Rakibe şah çektin', ''];
    return [view.bot ? 'Bot düşünüyor' : 'Rakibin düşünüyor', 'think'];
  },
  /** Tek satırlık hamle şeridi: hamleye dokununca o konuma gidilir. */
  strip(view, ctx) {
    const g = view.game; if (!g) return [];
    const total = g.history.length;
    if (!total) return [ctx.statusEl];
    const cur = B.review === null ? total : B.review;
    const mv = (ply) => (ply <= total ? h('button', { type: 'button', class: `ch-mv ${ply === cur ? 'is-cur' : ''}`.trim(), 'aria-label': `${ply}. konuma git: ${trSan(g.history[ply - 1])}`, on: { click: () => goTo(ply) } }, trSan(g.history[ply - 1])) : null);
    const rows = [];
    for (let i = 1; i <= total; i += 2) rows.push(h('li', {}, h('span', { class: 'ch-mn' }, `${(i + 1) / 2}.`), mv(i), mv(i + 1)));
    const list = h('ol', { class: 'ch-moves', 'aria-label': 'Hamleler' }, rows);
    // seçili hamle görünür kalır: tek satırda yana, bilgisayardaki listede aşağı kaydırılır
    requestAnimationFrame(() => {
      const on = list.querySelector('.is-cur');
      list.scrollLeft = on ? on.offsetLeft - (list.clientWidth - on.offsetWidth) * (cur === total ? 1 : 0.5) : 0;
      list.scrollTop = on ? on.offsetTop - (list.clientHeight - on.offsetHeight) * (cur === total ? 1 : 0.5) + (cur === total ? 10 : 0) : 0;
    });
    const nav = (label, ic, dir, off) => h('button', { class: 'ch-step', type: 'button', 'aria-label': label, title: label, disabled: off, on: { click: () => step(dir) } }, icon(ic));
    return [ctx.statusEl, list, h('div', { class: 'ch-nav' },
      nav('Önceki hamle', 'chevron-left', -1, cur <= 0), nav('Sonraki hamle', 'chevron-right', 1, cur >= total),
      B.review !== null ? h('button', { class: 'btn btn-xs btn-gold', type: 'button', on: { click: exitReview } }, view.status === 'playing' ? 'Canlı' : 'Son') : null)];
  },
  /** Tahtanın altındaki araçlar; bekleyen beraberlik teklifi varken onun yanıtı görünür. */
  dock(view, ctx) {
    const g = view.game; if (!g) return [];
    const live = view.status === 'playing';
    const draw = (action, label, cls) => h('button', { class: `btn btn-sm ${cls}`, type: 'button', on: { click: () => ctx.act('draw', { action }) } }, label);
    if (live && g.drawOffer) {
      const mine = g.drawOffer === view.you;
      return h('div', { class: `ch-offer ${mine ? '' : 'is-in'}`.trim() }, h('span', {}, mine ? 'Beraberlik teklifin rakipte' : 'Rakibin beraberlik teklif ediyor'),
        h('div', {}, mine ? draw('cancel', 'Geri al', 'btn-line') : [draw('accept', 'Kabul et', 'btn-gold'), draw('decline', 'Reddet', 'btn-line')]));
    }
    const tool = (ic, label, onClick, { cls = '', disabled = false, title } = {}) => h('button', { class: `ch-tool ${cls}`.trim(), type: 'button', disabled, title, 'aria-label': title, on: { click: onClick } }, icon(ic), h('span', {}, label));
    return [
      tool('arrow-down-up', 'Çevir', () => { B.manualFlip = !B.manualFlip; render(); }, { title: 'Tahtayı çevir' }),
      tool('palette', 'Görünüm', openLook),
      live ? tool('handshake', 'Beraberlik', () => ctx.act('draw', { action: 'offer' }), { disabled: g.plies < 2 || g.drawOffersLeft <= 0, title: g.drawOffersLeft <= 0 ? 'Teklif hakkın bitti' : undefined })
        : tool('copy', 'PGN', () => copyPgn(view), { disabled: !g.history.length, title: 'Hamleleri PGN olarak kopyala' }),
      live ? tool('flag', ui.canAbort(view) ? 'İptal et' : 'Pes et', ctx.resign, { cls: 'is-danger' }) : tool('door-open', 'Lobi', ctx.leave, { title: 'Lobiye dön' })
    ];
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
  const fail = () => toast({ title: 'Kopyalanamadı', body: 'Tarayıcın panoya yazmaya izin vermedi.', tone: 'error' });
  if (!navigator.clipboard) { fail(); return; }
  navigator.clipboard.writeText(pgn).then(() => toast({ title: 'PGN kopyalandı', tone: 'ok', timeout: 2200 })).catch(fail);
}

const client = createTableClient({
  game: 'chess',
  title: 'Satranç',
  rules,
  tagline: 'Saatli satranç: bota karşı, açık odada ya da arkadaşınla.',
  settingsText: (c) => `${c.clockMin} dk + ${c.incrementSec} sn`,
  ui
});

client.start().catch((error) => console.error('[Satranç] başlatılamadı', error));
