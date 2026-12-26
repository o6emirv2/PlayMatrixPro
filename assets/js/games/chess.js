/* Satranç istemcisi: tahta, sürükle-bırak ve tıkla-oyna, terfi seçimi, saatler, hamle listesi ve geçmişe bakma,
   tahta rengi, beraberlik ve PGN. Tahta her güncellemede yeniden kurulmaz; yalnızca değişen kareler çizilir. */
import '../../../shared/chess-engine.js?v=6';
import { h, icon, prefersReducedMotion } from '../core/dom.js?v=6';
import { toast, openMenu } from '../core/ui.js?v=6';
import { createTableClient, ruleText, reasonText } from './tables.js?v=6';
import { injectPieceSprite, pieceEl, PIECE_NAMES } from './chess-pieces.js?v=6';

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

const rules = (c) => {
  const t = ruleText(c);
  return [
    ['Masa kurma:', 'Bota karşı hemen oynayabilir, lobideki açık masalara oturabilir ya da kodla özel masa açıp arkadaşını davet edebilirsin.'],
    ['Bahis:', `${t.bet} Oturduğunda bahsin emanete alınır; oyun bitince kazanana ödenir.`],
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
  lastKey: '', focus: 'e2', clockTimer: 0, banner: null, beep: 0, review: null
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
  const frame = h('div', { class: 'ch-frame', data: { board: boardTheme() } }, board);
  B.banner = h('div', { class: 'ch-banner', hidden: true, 'aria-live': 'polite' });
  stage.append(h('div', { class: 'ch-wrap' }, frame, B.banner));
  B.board = board; B.frame = frame; B.layoutFor = ''; B.squares.clear();
  board.addEventListener('pointerdown', onPointerDown);
  board.addEventListener('keydown', onKey);
  board.addEventListener('contextmenu', (e) => e.preventDefault());
}

function boardTheme() {
  try { const id = localStorage.getItem('pm_board'); if (BOARDS.some((b) => b.id === id)) return id; } catch (_) { /* yoksay */ }
  return BOARDS[0].id;
}
function setBoardTheme(id) {
  try { localStorage.setItem('pm_board', id); } catch (_) { /* yoksay */ }
  if (B.frame) B.frame.dataset.board = id;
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
  paintBanner();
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

function paintBanner() {
  const v = B.view; const g = v?.game; const el = B.banner;
  if (!el) return;
  if (B.review !== null) { el.hidden = false; el.classList.remove('is-urgent'); el.textContent = `Geçmiş: ${B.review}. konum`; return; }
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
  B.ctx.repaintSide();
}
const step = (dir) => goTo((B.review === null ? B.view.game.history.length : B.review) + dir);
function exitReview() { B.review = null; render(); B.ctx.repaintSide(); }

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
  if (B.view?.game?.firstMoveUntil) paintBanner();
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
    B.board = null; B.frame = null; B.banner = null; B.engine = null; B.view = null; B.pending = null; B.selected = null; B.targets = []; B.lastKey = ''; B.review = null;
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
  sidePanel(view, ctx) {
    const g = view.game; if (!g) return [];
    const me = myColor(view);
    let status;
    if (view.status === 'finished') status = reasonText(view);
    else if (g.turn === me) status = g.check ? 'Şah! Sıra sende' : 'Sıra sende';
    else if (view.bot && g.botThinking) status = `${view.bot.label} Bot düşünüyor`;
    else status = g.check ? 'Rakibe şah çektin' : 'Rakibin düşünüyor';
    const total = g.history.length;
    const cur = B.review === null ? total : B.review;
    const mv = (ply) => (ply <= total
      ? h('button', { type: 'button', class: `ch-mv ${ply === cur ? 'is-cur' : ''}`.trim(), 'aria-label': `${ply}. konuma git: ${trSan(g.history[ply - 1])}`, on: { click: () => goTo(ply) } }, trSan(g.history[ply - 1]))
      : h('span', { class: 'ch-mv' }));
    const rows = [];
    for (let i = 1; i <= total; i += 2) rows.push(h('li', {}, h('span', { class: 'ch-mn' }, `${(i + 1) / 2}.`), mv(i), mv(i + 1)));
    const list = h('ol', { class: 'ch-moves', 'aria-label': 'Hamleler' }, rows);
    requestAnimationFrame(() => {
      const on = list.querySelector('.ch-mv.is-cur')?.closest('li');
      if (!on) { list.scrollTop = 0; list.scrollLeft = 0; return; }
      list.scrollTop = on.offsetTop - list.clientHeight + on.offsetHeight + 8;
      list.scrollLeft = on.offsetLeft - list.clientWidth + on.offsetWidth + 8;
    });
    const nav = (label, ic, dir, off) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, disabled: off, on: { click: () => step(dir) } }, icon(ic, 'i-sm'));
    const out = [
      h('div', { class: `tb-status ${g.turn === me && view.status === 'playing' ? 'is-mine' : ''} ${g.check && view.status === 'playing' ? 'is-check' : ''}`.trim(), role: 'status' }, status),
      h('div', { class: 'ch-moves-head' },
        h('div', {}, h('span', { class: 'mini-label' }, 'Hamleler'), h('span', { class: 'faint small' }, `${Math.round(g.initialMs / 60000)} dk + ${Math.round(g.incrementMs / 1000)} sn`)),
        total ? h('div', { class: 'ch-nav' },
          B.review !== null ? h('button', { class: 'btn btn-xs btn-gold', type: 'button', on: { click: exitReview } }, view.status === 'playing' ? 'Canlı oyuna dön' : 'Son konum') : null,
          nav('Önceki hamle', 'chevron-left', -1, cur <= 0), nav('Sonraki hamle', 'chevron-right', 1, cur >= total)) : null),
      total ? list : h('p', { class: 'faint small ch-moves-empty' }, me === 'w' ? 'Beyazla başlıyorsun. İlk hamle senin.' : me === 'b' ? 'Siyahla oynuyorsun. Beyazın ilk hamlesini bekle.' : 'Oyun başladı.')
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
    const out = [
      h('button', { class: 'icon-btn', type: 'button', title: 'Tahtayı çevir', 'aria-label': 'Tahtayı çevir', on: { click: () => { B.manualFlip = !B.manualFlip; render(); } } }, icon('arrow-down-up')),
      h('button', { class: 'icon-btn', type: 'button', title: 'Tahta rengi', 'aria-label': 'Tahta rengi', 'aria-haspopup': 'menu', on: { click: (e) => openMenu(e.currentTarget, BOARDS.map((b) => ({ label: b.name, icon: B.frame?.dataset.board === b.id ? 'circle-check' : 'palette', onClick: () => setBoardTheme(b.id) }))) } }, icon('palette'))
    ];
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
  const fail = () => toast({ title: 'Kopyalanamadı', body: 'Tarayıcın panoya yazmaya izin vermedi.', tone: 'error' });
  if (!navigator.clipboard) { fail(); return; }
  navigator.clipboard.writeText(pgn).then(() => toast({ title: 'PGN kopyalandı', tone: 'ok', timeout: 2200 })).catch(fail);
}

const client = createTableClient({
  game: 'chess',
  title: 'Satranç',
  rules,
  tagline: 'Bota karşı, açık masada ya da arkadaşınla; bahisli ya da antrenman.',
  art: () => { injectPieceSprite(); return [['b', 'r'], ['w', 'n'], ['b', 'q'], ['w', 'k'], ['w', 'p']].map(([c, t]) => pieceEl(c, t, `tb-art-pc is-${c}${t}`)); },
  settingsText: (c) => `${c.clockMin} dk + ${c.incrementSec} sn`,
  ui
});

client.start().catch((error) => console.error('[Satranç] başlatılamadı', error));
