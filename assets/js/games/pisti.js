/* Pişti istemcisi: çuha masa, kart animasyonları, pişti kutlaması, hamle süresi ve puan tablosu. */
import { h, icon, fmtNum, prefersReducedMotion, replace } from '../core/dom.js?v=5';
import { createTableClient } from './tables.js?v=5';

const SUIT = {
  S: { icon: 'suit-spade', name: 'Maça', red: false },
  H: { icon: 'suit-heart', name: 'Kupa', red: true },
  D: { icon: 'suit-diamond', name: 'Karo', red: true },
  C: { icon: 'suit-club', name: 'Sinek', red: false }
};
const LABEL = { T: '10' };
const NAME = { A: 'As', K: 'Papaz', Q: 'Kız', J: 'Vale', T: '10' };
const label = (r) => LABEL[r] || r;
const cardName = (c) => `${SUIT[c[1]].name} ${NAME[c[0]] || c[0]}`;
const points = (c) => (c === '2C' ? 2 : c === 'TD' ? 3 : c[0] === 'A' || c[0] === 'J' ? 1 : 0);

const RULES = [
  ['Amaç:', 'Yerdeki kartları toplayıp rakibinden fazla puan yapmak. Oyun tek desteyle 6 el sürer.'],
  ['Dağıtım:', 'Yere 4 kart açılır (3 kapalı, 1 açık), her oyuncuya 4 kart verilir. Eller bitince desteden yeniden 4\'er kart dağıtılır.'],
  ['Kart alma:', 'Yerdeki en üst kartla aynı değerde kart atarsan yerdeki tüm kartları alırsın. Vale her zaman yeri alır.'],
  ['Pişti:', 'Yerde tek kart varken aynı değerdeki kartla alırsan Pişti olur: 10 puan. Vale üstüne vale ile pişti 20 puandır.'],
  ['Puanlar:', 'Her as 1, her vale 1, sinek 2\'li 2, karo 10\'lu 3 puandır. En çok kartı toplayan 3 puan alır. Son kalan kartlar son alan oyuncuya gider.'],
  ['Bahis:', 'Bahis en az 500, en çok 5.000 MC\'dir. Oyuncuya karşı kazanan iki bahsin toplamını alır; bota karşı kazanırsan bahsin kademe çarpanıyla ödenir. Puanlar eşitse bahisler iade edilir.'],
  ['Süre:', 'Her hamle için süren sınırlıdır. Süre dolarsa senin yerine kart atılır; üst üste 3 kez süre dolarsa oyunu kaybedersin.'],
  ['Bağlantı:', 'Bağlantın koparsa 60 saniye içinde dönmelisin; dönmezsen oyunu hükmen kaybedersin.'],
  ['Adil oyun:', 'Botlar senin elini ya da destenin sırasını göremez; yalnızca oynanmış kartları hatırlayabilir. Aynı rakiple aynı gün oynanan ilk 5 maç seviyene sayılır.']
];

const P = { ctx: null, view: null, stage: null, els: {}, pending: null, lastSeq: 0, handRects: new Map(), timer: 0, viewId: '' };

/* ------------------------------ Kart elemanları ------------------------------ */
function cardEl(card, { tag = 'div', cls = '', attrs = {} } = {}) {
  const r = card[0]; const s = SUIT[card[1]];
  const court = r === 'J' || r === 'Q' || r === 'K';
  const pts = points(card);
  return h(tag, {
    class: `pc ${s.red ? 'is-red' : 'is-black'} ${court ? 'is-court' : ''} ${r === 'J' ? 'is-jack' : ''} ${cls}`.replace(/\s+/g, ' ').trim(),
    'aria-label': cardName(card) + (pts ? `, ${pts} puan` : ''),
    data: { card },
    ...attrs
  },
  h('span', { class: 'pc-idx' }, h('b', {}, label(r)), icon(s.icon)),
  h('span', { class: 'pc-mid' }, court ? h('b', { class: 'pc-court' }, label(r)) : null, icon(s.icon)),
  h('span', { class: 'pc-idx pc-idx-b', 'aria-hidden': 'true' }, h('b', {}, label(r)), icon(s.icon)),
  pts ? h('span', { class: 'pc-pt', title: `${pts} puan`, 'aria-hidden': 'true' }) : null);
}

const backEl = (cls = '') => h('div', { class: `pc pc-back ${cls}`.trim(), 'aria-hidden': 'true' });

/* ------------------------------ Sahne ------------------------------ */
function mount(stage, ctx) {
  P.ctx = ctx; P.stage = stage; P.lastSeq = 0; P.pending = null; P.viewId = '';
  const oppHand = h('div', { class: 'ps-opp-hand', 'aria-label': 'Rakibin eli' });
  const deck = h('div', { class: 'ps-deck', 'aria-label': 'Deste' });
  const pile = h('div', { class: 'ps-pile', 'aria-label': 'Yerdeki kartlar', 'aria-live': 'polite' });
  const info = h('div', { class: 'ps-info' });
  const hand = h('div', { class: 'ps-hand', role: 'group', 'aria-label': 'Elindeki kartlar' });
  const fx = h('div', { class: 'ps-fx', 'aria-hidden': 'true' });
  const felt = h('div', { class: 'ps-felt' },
    oppHand,
    h('div', { class: 'ps-center' }, deck, pile, info),
    hand, fx);
  stage.append(felt);
  P.els = { felt, oppHand, deck, pile, info, hand, fx };
  clearInterval(P.timer);
  P.timer = setInterval(tickTimers, 100);
  document.addEventListener('keydown', onKey);
}

function unmount() {
  clearInterval(P.timer);
  document.removeEventListener('keydown', onKey);
  P.els = {}; P.view = null; P.pending = null;
}

function myUid() { return P.view?.you; }
function oppUid() { return P.view?.players.find((p) => p.uid !== myUid())?.uid; }
const myTurn = () => !!(P.view && P.view.status === 'playing' && P.view.game?.turn === myUid());

function renderAll(prev) {
  const v = P.view; const g = v.game; if (!g || !P.els.felt) return;
  const opp = oppUid();
  // rakibin eli
  const oppCount = g.handCounts[opp] || 0;
  replace(P.els.oppHand, ...Array.from({ length: oppCount }, () => backEl('is-small')));
  P.els.oppHand.classList.toggle('is-turn', v.status === 'playing' && g.turn === opp);
  // deste
  replace(P.els.deck, 
    ...(g.deckCount ? [backEl('ps-deck-card is-under'), backEl('ps-deck-card')] : [h('div', { class: 'ps-deck-empty' })]),
    h('span', { class: 'ps-deck-count' }, g.deckCount ? `${g.deckCount} kart` : 'Deste bitti'));
  // yer
  const pileKids = [];
  const hiddenShow = Math.min(g.pile.hidden, 3);
  for (let i = 0; i < hiddenShow; i += 1) pileKids.push(backEl(`ps-pile-card is-hidden h${i}`));
  g.pile.top.forEach((c, i) => pileKids.push(cardEl(c, { cls: `ps-pile-card t${g.pile.top.length - 1 - i}` })));
  if (!g.pile.count) pileKids.push(h('div', { class: 'ps-pile-empty' }, h('span', {}, 'Yer boş')));
  replace(P.els.pile, ...pileKids);
  P.els.pile.dataset.count = String(g.pile.count);
  replace(P.els.info, 
    g.pile.count ? h('span', { class: 'ps-pile-count' }, `Yerde ${g.pile.count} kart`) : null,
    h('span', { class: 'ps-round' }, `El ${g.round}/${g.rounds}`));
  // el
  const canPlay = myTurn() && !P.pending;
  replace(P.els.hand, ...g.hand.map((c, i) => cardEl(c, {
    tag: 'button',
    cls: `ps-hand-card ${canPlay ? 'is-playable' : ''}`,
    attrs: { type: 'button', disabled: !canPlay, title: canPlay ? `${i + 1} tuşu ile de oynayabilirsin` : undefined, on: { click: (e) => playCard(c, e.currentTarget) } }
  })));
  P.els.hand.classList.toggle('is-turn', canPlay);
  P.els.felt.classList.toggle('is-my-turn', canPlay);
  void prev;
}

/* ------------------------------ Animasyonlar ------------------------------ */
function rectOf(el) { return el ? el.getBoundingClientRect() : null; }

function flyCard(card, fromRect, toEl, { faceDown = false, duration = 260 } = {}) {
  if (prefersReducedMotion() || !fromRect || !toEl) return Promise.resolve();
  const to = toEl.getBoundingClientRect();
  const fxRect = P.els.fx.getBoundingClientRect();
  const el = faceDown ? backEl('ps-fly') : cardEl(card, { cls: 'ps-fly' });
  el.style.setProperty('--w', `${to.width}px`);
  el.style.setProperty('--h', `${to.height}px`);
  el.style.setProperty('--x', `${to.left - fxRect.left}px`);
  el.style.setProperty('--y', `${to.top - fxRect.top}px`);
  P.els.fx.append(el);
  const dx = fromRect.left + fromRect.width / 2 - (to.left + to.width / 2);
  const dy = fromRect.top + fromRect.height / 2 - (to.top + to.height / 2);
  const sc = fromRect.width / to.width;
  const anim = el.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${sc}) rotate(-6deg)` },
    { transform: 'translate(0, 0) scale(1) rotate(0deg)' }
  ], { duration, easing: 'cubic-bezier(.2,.8,.2,1)' });
  return anim.finished.catch(() => null).then(() => el.remove());
}

function sweep(cards, toUid) {
  if (prefersReducedMotion() || !cards.length) return;
  const target = document.querySelector(`.tb-seat[data-uid="${CSS.escape(toUid)}"]`) || (toUid === myUid() ? P.els.hand : P.els.oppHand);
  const pileRect = P.els.pile.getBoundingClientRect();
  const fxRect = P.els.fx.getBoundingClientRect();
  const tr = target.getBoundingClientRect();
  cards.forEach((c, i) => {
    const el = c ? cardEl(c, { cls: 'ps-fly' }) : backEl('ps-fly');
    const w = Math.min(pileRect.width, 96); const hh = w * 1.42;
    el.style.setProperty('--w', `${w}px`);
    el.style.setProperty('--h', `${hh}px`);
    el.style.setProperty('--x', `${pileRect.left - fxRect.left + (pileRect.width - w) / 2 + i * 6}px`);
    el.style.setProperty('--y', `${pileRect.top - fxRect.top + (pileRect.height - hh) / 2}px`);
    P.els.fx.append(el);
    const dx = tr.left + tr.width / 2 - (pileRect.left + pileRect.width / 2);
    const dy = tr.top + tr.height / 2 - (pileRect.top + pileRect.height / 2);
    el.animate([
      { transform: 'translate(0,0) scale(1)', opacity: 1 },
      { transform: `translate(${dx * 0.15}px, ${dy * 0.15}px) scale(1.02)`, opacity: 1, offset: 0.25 },
      { transform: `translate(${dx}px, ${dy}px) scale(.4)`, opacity: 0 }
    ], { duration: 520, delay: 160 + i * 40, easing: 'cubic-bezier(.5,0,.2,1)', fill: 'both' }).finished.catch(() => null).then(() => el.remove());
  });
}

function celebrate(lp) {
  const who = lp.uid === myUid() ? 'Sen' : 'Rakip';
  const el = h('div', { class: `ps-pisti ${lp.pisti === 20 ? 'is-double' : ''}`, role: 'status' },
    h('b', {}, 'Pişti'), h('span', {}, `${who} +${lp.pisti}`));
  P.els.fx.append(el);
  setTimeout(() => el.classList.add('is-leaving'), 1500);
  setTimeout(() => el.remove(), 1900);
  P.ctx.sound.play(lp.uid === myUid() ? 'win' : 'notify');
}

function showReveal(cards) {
  if (!cards || !cards.length) return;
  const el = h('div', { class: 'ps-reveal', role: 'status' },
    h('span', {}, 'Kapalı kartlar'),
    h('div', { class: 'ps-reveal-cards' }, cards.map((c) => cardEl(c, { cls: 'is-mini' }))));
  P.els.fx.append(el);
  setTimeout(() => el.classList.add('is-leaving'), 2400);
  setTimeout(() => el.remove(), 2800);
}

function animatePlay(lp, prevView) {
  const fromMe = lp.uid === myUid();
  const pileTarget = P.els.pile.querySelector('.ps-pile-card.t0') || P.els.pile;
  let fromRect = null;
  if (fromMe) fromRect = P.handRects.get(lp.card) || rectOf(P.els.hand);
  else {
    const backs = P.els.oppHand.querySelectorAll('.pc');
    fromRect = rectOf(backs[Math.floor(backs.length / 2)] || P.els.oppHand);
  }
  if (lp.capture) {
    // kart yere uçar, sonra yığın alan oyuncuya süpürülür
    const ghostTarget = P.els.pile;
    flyCard(lp.card, fromRect, ghostTarget, { duration: 240 }).then(() => {
      const prevTop = prevView?.game?.pile?.top || [];
      const visible = prevTop.slice(-2).concat(lp.card);
      const hidden = Array.from({ length: Math.min(lp.takenCount - visible.length, 4) }, () => null);
      sweep(hidden.concat(visible), lp.uid);
      if (lp.pisti) celebrate(lp);
      if (lp.revealed?.length) showReveal(lp.revealed);
    });
    P.ctx.sound.play('capture');
  } else {
    flyCard(lp.card, fromRect, pileTarget, { duration: 260 });
    P.ctx.sound.play('move');
  }
  if (lp.dealt && !prefersReducedMotion()) {
    setTimeout(() => {
      const deckRect = rectOf(P.els.deck.querySelector('.ps-deck-card') || P.els.deck);
      [...P.els.hand.querySelectorAll('.pc')].forEach((el, i) => setTimeout(() => {
        const r = el.getBoundingClientRect();
        el.animate([{ transform: `translate(${deckRect.left - r.left}px, ${deckRect.top - r.top}px) scale(.7)`, opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }, i * 70));
      [...P.els.oppHand.querySelectorAll('.pc')].forEach((el, i) => setTimeout(() => {
        const r = el.getBoundingClientRect();
        el.animate([{ transform: `translate(${deckRect.left - r.left}px, ${deckRect.top - r.top}px)`, opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }, 40 + i * 70));
      P.ctx.sound.play('notify');
    }, 380);
  }
  if (lp.leftover && lp.leftover.count) setTimeout(() => sweep(Array.from({ length: Math.min(lp.leftover.count, 5) }, () => null), lp.leftover.uid), 500);
}

/* ------------------------------ Oyun ------------------------------ */
async function playCard(card, btn) {
  if (!myTurn() || P.pending) return;
  P.pending = card;
  for (const el of P.els.hand.querySelectorAll('.ps-hand-card')) {
    P.handRects.set(el.dataset.card, el.getBoundingClientRect());
    el.disabled = true;
    el.classList.remove('is-playable');
  }
  btn?.classList.add('is-sending');
  const res = await P.ctx.act('play', { card }, { quiet: true });
  P.pending = null;
  if (!res.ok) {
    P.ctx.toast({ title: res.message || 'Kart atılamadı.', tone: 'error' });
    renderAll();
  }
}

function onKey(e) {
  if (!P.view || e.target.closest?.('input, textarea, [contenteditable]')) return;
  const n = Number(e.key);
  if (n >= 1 && n <= 4 && myTurn()) {
    const card = P.view.game.hand[n - 1];
    const btn = P.els.hand.querySelector(`[data-card="${card}"]`);
    if (card) { e.preventDefault(); playCard(card, btn); }
  }
}

function tickTimers() {
  const v = P.view; const g = v?.game;
  for (const el of document.querySelectorAll('.ps-timer')) {
    const active = !!g && v.status === 'playing' && g.turn === el.dataset.uid;
    el.classList.toggle('is-active', active);
    if (!active) { el.style.setProperty('--p', '0'); el.querySelector('span').textContent = ''; continue; }
    const left = Math.max(0, g.turnDeadline - P.ctx.serverNow());
    const pct = Math.min(1, left / g.turnMs);
    el.style.setProperty('--p', pct.toFixed(3));
    el.classList.toggle('is-low', left < 6000);
    el.querySelector('span').textContent = `${Math.ceil(left / 1000)} sn`;
  }
}

/* ------------------------------ Masa arayüzü sözleşmesi ------------------------------ */
const ui = {
  mount,
  unmount,
  update(view, ctx, prev) {
    P.ctx = ctx;
    const prevView = P.view && P.view.id === view.id ? P.view : null;
    // el kartlarının konumlarını animasyon için sakla
    if (P.els.hand) for (const el of P.els.hand.querySelectorAll('.ps-hand-card')) P.handRects.set(el.dataset.card, el.getBoundingClientRect());
    P.view = view;
    if (P.viewId !== view.id) { P.viewId = view.id; P.lastSeq = view.game?.lastPlay?.seq || 0; }
    renderAll(prev);
    const lp = view.game?.lastPlay;
    if (lp && lp.seq > P.lastSeq) {
      P.lastSeq = lp.seq;
      animatePlay(lp, prevView);
      if (lp.auto && lp.uid === myUid()) ctx.sound.play('lose');
    }
  },
  isTurn(p, view) { return view.status === 'playing' && view.game?.turn === p.uid; },
  canAbort() { return false; },
  seatExtra(p, view) {
    const g = view.game; if (!g) return null;
    const sc = g.scores[p.uid] || { cards: 0, points: 0, pisti: 0 };
    return [
      h('div', { class: 'ps-seat-stats' },
        h('span', { title: 'Toplanan kart' }, icon('layers', 'i-xs'), fmtNum(sc.cards)),
        h('span', { title: 'Pişti sayısı', class: sc.pisti ? 'is-gold' : '' }, icon('sparkles', 'i-xs'), String(sc.pisti)),
        h('b', { title: 'Puan (kart çoğunluğu hariç)' }, `${sc.points} puan`)),
      h('div', { class: 'ps-timer', data: { uid: p.uid } }, h('i'), h('span', { class: 'num' }))
    ];
  },
  sidePanel(view) {
    const g = view.game; if (!g) return [];
    const me = myUid(); const opp = oppUid();
    const oppP = view.players.find((p) => p.uid === opp);
    let status;
    if (view.status === 'finished') status = view.result?.reasonLabel || 'Oyun bitti';
    else if (g.turn === me) status = g.timeouts ? `Sıra sende (süre uyarısı ${g.timeouts}/${g.maxTimeouts - 1})` : 'Sıra sende, bir kart seç';
    else status = view.bot ? `${view.bot.label} Bot düşünüyor` : 'Rakibin düşünüyor';
    const row = (lbl, a, b) => h('tr', {}, h('th', { scope: 'row' }, lbl), h('td', {}, a), h('td', {}, b));
    const sMe = g.scores[me] || {}; const sOpp = g.scores[opp] || {};
    const logItems = g.log.slice().reverse().map((x) => {
      const who = x.uid === me ? 'Sen' : (oppP?.username || 'Rakip');
      const text = x.pisti ? `${who} pişti yaptı (+${x.pisti})` : x.capture ? `${who} yeri aldı (${x.count} kart)` : `${who} kart attı`;
      return h('li', { class: x.pisti ? 'is-pisti' : x.capture ? 'is-capture' : '' }, cardEl(x.card, { cls: 'is-mini' }), h('span', {}, text));
    });
    return [
      h('div', { class: `tb-status ${g.turn === me && view.status === 'playing' ? 'is-mine' : ''}` }, status),
      h('table', { class: 'ps-score' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { scope: 'col' }, 'Sen'), h('th', { scope: 'col' }, oppP?.isBot ? 'Bot' : 'Rakip'))),
        h('tbody', {},
          row('Kart', fmtNum(sMe.cards || 0), fmtNum(sOpp.cards || 0)),
          row('Pişti', String(sMe.pisti || 0), String(sOpp.pisti || 0)),
          row('Puan', String(sMe.points || 0), String(sOpp.points || 0)))),
      h('p', { class: 'faint small' }, `El ${g.round}/${g.rounds}, destede ${g.deckCount} kart. Kart çoğunluğu (3 puan) oyun sonunda eklenir.`),
      logItems.length ? h('div', { class: 'ps-log-wrap' }, h('span', { class: 'mini-label' }, 'Son hamleler'), h('ol', { class: 'ps-log' }, logItems)) : null
    ].filter(Boolean);
  },
  actions() { return []; },
  resultExtra(view) {
    const f = view.game?.final; if (!f) return null;
    const me = myUid(); const opp = oppUid();
    const a = f[me]; const b = f[opp]; if (!a || !b) return null;
    const row = (lbl, x, y) => h('tr', {}, h('th', { scope: 'row' }, lbl), h('td', {}, String(x)), h('td', {}, String(y)));
    return h('table', { class: 'ps-score ps-final' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { scope: 'col' }, 'Sen'), h('th', { scope: 'col' }, view.bot ? 'Bot' : 'Rakip'))),
      h('tbody', {},
        row('Kart', `${a.cards}`, `${b.cards}`),
        row('As', a.aces, b.aces),
        row('Vale', a.jacks, b.jacks),
        row('Sinek 2', a.twoClubs, b.twoClubs),
        row('Karo 10', a.tenDiamonds, b.tenDiamonds),
        row('Çoğunluk', a.majority, b.majority),
        row('Pişti', a.pisti, b.pisti)),
      h('tfoot', {}, row('Toplam', a.total, b.total)));
  }
};

const client = createTableClient({
  game: 'pisti',
  title: 'Pişti',
  rules: RULES,
  tagline: 'Klasik iki kişilik pişti: 6 el, tek deste, pişti 10, vale piştisi 20 puan.',
  settingsText: (c) => `Hamle süresi ${c.turnSec} sn`,
  ui
});

client.start().catch((error) => console.error('[Pişti] başlatılamadı', error));
