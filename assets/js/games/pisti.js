/* Pişti masası: deri kenarlı çuha masa, desteden dağıtılan kartlar, alınan kart yığınları, pişti kutlaması ve hamle süresi.
   Kart tıklanır tıklanmaz masaya uçar; sunucunun yanıtı geldiğinde animasyon kaldığı yerden sürer. */
import { h, icon, fmtNum, prefersReducedMotion, replace } from '../core/dom.js?v=7';
import { confetti, celebrate } from '../core/fx.js?v=7';
import { cardEl, backEl, cardName } from './cards.js?v=7';
import { createTableClient, ruleText, reasonText } from './tables.js?v=7';

const rules = (c) => {
  const t = ruleText(c);
  return [
    ['Amaç:', 'Yerdeki kartları toplayıp rakibinden fazla puan yapmak. Oyun tek desteyle 6 el sürer.'],
    ['Dağıtım:', 'Yere 4 kart açılır (3 kapalı, 1 açık), her oyuncuya 4 kart verilir. Eller bitince desteden yeniden 4\'er kart dağıtılır.'],
    ['Kart alma:', 'Yerdeki en üst kartla aynı değerde kart atarsan yerdeki tüm kartları alırsın. Vale her zaman yeri alır.'],
    ['Pişti:', 'Yerde tek kart varken aynı değerdeki kartla alırsan Pişti olur: 10 puan. Vale üstüne vale ile pişti 20 puandır.'],
    ['Puanlar:', 'Her as 1, her vale 1, sinek 2\'li 2, karo 10\'lu 3 puandır. En çok kartı toplayan 3 puan alır. Son kalan kartlar son alan oyuncuya gider.'],
    ['Bahis:', `${t.bet} ${t.prize} Puanlar eşitse bahisler iade edilir.`],
    ['Süre:', `Her hamle için ${c.turnSec || 20} saniyen var. Süre dolarsa senin yerine kart atılır; üst üste 3 kez süre dolarsa oyunu kaybedersin.`],
    ['Bağlantı:', 'Bağlantın koparsa 60 saniye içinde dönmelisin; dönmezsen oyunu hükmen kaybedersin.'],
    ['Bot gücü:', t.bot],
    ['Adil oyun:', 'Botlar senin elini ya da destenin sırasını göremez; yalnızca oynanmış kartları hatırlayabilir. Aynı rakiple aynı gün oynanan ilk 5 maç seviyene sayılır.']
  ];
};

/** Animasyon süreleri (ms): kart uçuşu, yerin alınmadan önce görünmesi, süpürme. */
const T = { fly: 260, hold: 220, pistiHold: 820, sweep: 420, deal: 70, dealFly: 340, flip: 240 };
const EASE = 'cubic-bezier(.2,.8,.2,1)';

const P = { ctx: null, view: null, els: {}, pending: null, flight: null, anim: false, run: 0, lastSeq: 0, timer: 0, keys: {}, beep: 0 };

/* ------------------------------ Sahne ------------------------------ */
const myUid = () => P.view?.you;
const oppUid = () => P.view?.players.find((p) => p.uid !== myUid())?.uid;
const myTurn = () => !!(P.view && P.view.status === 'playing' && P.view.game?.turn === myUid());
const calm = () => prefersReducedMotion() || document.hidden;

/** Çuhaya basılı ödeme yazısı: yığının çevresinde altın bir halka. */
function feltPrint() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 400 400');
  svg.setAttribute('class', 'ps-print');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<defs><path id="psArcT" d="M46 200A154 154 0 0 1 354 200"/><path id="psArcB" d="M29 200A171 171 0 0 0 371 200"/></defs>'
    + '<circle cx="200" cy="200" r="189"/><circle cx="200" cy="200" r="137"/><path d="M37 188l12 12-12 12-12-12zM363 188l12 12-12 12-12-12z"/>'
    + '<text><textPath href="#psArcT" startOffset="50%">PİŞTİ 10 PUAN</textPath></text><text><textPath href="#psArcB" startOffset="50%">VALE PİŞTİSİ 20 PUAN</textPath></text>';
  return svg;
}

function mount(stage, ctx) {
  Object.assign(P, { ctx, view: null, pending: null, flight: null, anim: false, run: P.run + 1, lastSeq: 0, keys: {}, beep: 0 });
  const oppHand = h('div', { class: 'ps-opp-hand', role: 'img', 'aria-label': 'Rakibin eli' });
  const deck = h('div', { class: 'ps-deck' });
  const pile = h('div', { class: 'ps-pile', role: 'group', 'aria-label': 'Yerdeki kartlar' });
  const wonOpp = h('div', { class: 'ps-won is-opp', role: 'img' });
  const wonMe = h('div', { class: 'ps-won is-me', role: 'img' });
  const hand = h('div', { class: 'ps-hand', role: 'group', 'aria-label': 'Elindeki kartlar' });
  const felt = h('div', { class: 'ps-felt' },
    h('span', { class: 'ps-cloth', 'aria-hidden': 'true' }),
    h('span', { class: 'ps-rail', 'aria-hidden': 'true' }),
    oppHand,
    h('div', { class: 'ps-center' }, deck, h('div', { class: 'ps-spot' }, feltPrint(), pile), h('div', { class: 'ps-wins' }, wonOpp, wonMe)),
    ctx.statusEl,
    hand);
  const fx = h('div', { class: 'ps-fx', 'aria-hidden': 'true' });
  const say = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  stage.append(felt, fx, say);
  P.els = { felt, oppHand, deck, pile, wonOpp, wonMe, hand, fx, say };
  clearInterval(P.timer);
  P.timer = setInterval(tickTimers, 100);
  document.addEventListener('keydown', onKey);
}

function unmount() {
  P.run += 1;
  clearInterval(P.timer);
  document.removeEventListener('keydown', onKey);
  Object.assign(P, { els: {}, view: null, pending: null, flight: null, anim: false });
}

/** Elim: kart elemanları korunur; kalan kartlar ortaya doğru kayarak yer değiştirir. */
function paintHand() {
  const g = P.view.game; const box = P.els.hand;
  const canPlay = myTurn() && !P.pending;
  const top = g.pile.top[g.pile.top.length - 1];
  const old = new Map([...box.children].map((el) => [el.dataset.card, { el, x: el.offsetLeft }]));
  const fresh = [];
  const next = g.hand.map((c, i) => {
    let el = old.get(c)?.el;
    if (!el) { el = cardEl(c, { tag: 'button', cls: 'ps-hand-card', attrs: { type: 'button', on: { click: () => playCard(c) } } }); fresh.push(el); }
    el.disabled = !canPlay;
    el.classList.toggle('is-playable', canPlay);
    el.classList.toggle('is-match', canPlay && !!top && (c[0] === top[0] || c[0] === 'J'));
    el.classList.toggle('is-gone', P.pending === c);
    el.title = canPlay ? `${i + 1} tuşu ile de oynayabilirsin` : '';
    el.style.setProperty('--k', String(i - (g.hand.length - 1) / 2)); // yelpazedeki yeri: ortası 0
    return el;
  });
  if (next.length !== box.children.length || next.some((el, i) => box.children[i] !== el)) {
    box.replaceChildren(...next);
    if (!calm()) for (const [c, o] of old) {
      const dx = o.el.isConnected && g.hand.includes(c) ? o.x - o.el.offsetLeft : 0;
      if (dx) o.el.animate([{ translate: `${dx}px 0` }, { translate: '0 0' }], { duration: 240, easing: EASE });
    }
  }
  box.classList.toggle('is-turn', canPlay);
  P.els.felt.classList.toggle('is-my-turn', canPlay);
  return fresh;
}

function paintOpp() {
  const g = P.view.game; const box = P.els.oppHand;
  const n = g.handCounts[oppUid()] || 0;
  const fresh = [];
  while (box.children.length > n) box.lastElementChild.remove();
  while (box.children.length < n) { const el = backEl(); box.append(el); fresh.push(el); }
  [...box.children].forEach((el, i) => el.style.setProperty('--k', String(i - (n - 1) / 2)));
  box.setAttribute('aria-label', `Rakibin elinde ${n} kart var`);
  box.classList.toggle('is-turn', P.view.status === 'playing' && g.turn === oppUid());
  return fresh;
}

function paintDeck() {
  const g = P.view.game; const n = g.deckCount; const key = `${n}|${g.round}`;
  if (P.keys.deck === key) return;
  P.keys.deck = key;
  const layers = n ? Math.min(6, Math.ceil(n / 7)) : 0;
  replace(P.els.deck,
    layers ? h('div', { class: 'ps-deck-stack', 'aria-hidden': 'true' }, Array.from({ length: layers }, (_, i) => { const el = backEl('ps-deck-card'); el.style.setProperty('--l', String(i)); return el; })) : h('div', { class: 'ps-deck-empty' }),
    h('span', { class: 'ps-deck-count' }, n ? `${n} kart` : 'Deste bitti'),
    h('span', { class: 'ps-round' }, `El ${g.round}/${g.rounds}`));
}

/** Alınan kartların yığını. Sayı, kartlar yığına vardığında artar. */
function paintWon() {
  const g = P.view.game;
  for (const [box, uid] of [[P.els.wonOpp, oppUid()], [P.els.wonMe, myUid()]]) {
    const { cards = 0, pisti = 0 } = g.scores[uid] || {};
    const key = `${cards}|${pisti}`;
    if (box.dataset.key === key) continue;
    const grew = box.dataset.key !== undefined && cards > Number(box.dataset.key.split('|')[0]);
    box.dataset.key = key;
    const layers = Math.min(5, Math.ceil(cards / 6));
    replace(box,
      h('div', { class: 'ps-won-stack' }, Array.from({ length: layers }, (_, i) => { const el = backEl('ps-won-card'); el.style.setProperty('--l', String(i)); return el; })),
      h('span', { class: 'ps-won-count' }, `${cards} kart`));
    box.setAttribute('aria-label', `${uid === myUid() ? 'Aldığın' : 'Rakibin aldığı'} kartlar: ${cards}`);
    if (grew && !calm()) box.animate([{ scale: '1.22' }, { scale: '1' }], { duration: 420, easing: EASE });
  }
}

function paintPile() {
  const { hidden, count, top } = P.view.game.pile;
  const key = `${hidden}|${count}|${top.join()}`;
  P.els.pile.classList.remove('is-sweeping', 'is-hit');
  paintWon();
  if (P.keys.pile === key) return;
  P.keys.pile = key;
  const kids = [];
  for (let i = 0; i < Math.min(hidden, 3); i += 1) kids.push(backEl(`ps-pile-card is-hidden h${i}`));
  top.forEach((c, i) => kids.push(cardEl(c, { cls: `ps-pile-card t${top.length - 1 - i}` })));
  kids.push(count ? h('span', { class: 'ps-pile-count' }, `${count} kart`) : h('div', { class: 'ps-pile-empty' }, h('span', {}, 'Yer boş')));
  replace(P.els.pile, ...kids);
}

/** Masayı son duruma getirir. pile: false ise yer olduğu gibi kalır (alma animasyonu sürerken). Yeni dağıtılan kart elemanlarını döndürür. */
function paint({ pile = true } = {}) {
  if (!P.view?.game || !P.els.felt) return [];
  const mine = paintHand(); const theirs = paintOpp();
  paintDeck();
  if (pile) paintPile();
  const out = [];
  for (let i = 0; i < Math.max(mine.length, theirs.length); i += 1) { if (mine[i]) out.push(mine[i]); if (theirs[i]) out.push(theirs[i]); }
  return out;
}

/* ------------------------------ Animasyonlar ------------------------------ */
/** Süren animasyonu bitirir ve masayı bilinen son duruma getirir. */
function settle(keep = null) {
  P.run += 1;
  P.anim = false;
  if (!P.els.felt) return;
  for (const el of P.els.fx.querySelectorAll('.ps-fly')) if (el !== keep) el.remove();
  for (const el of P.els.felt.querySelectorAll('.is-wait, .is-covered')) el.classList.remove('is-wait', 'is-covered');
  paint();
}

/** Yerdeki kart yuvasının ekrandaki yeri (yığın kutusu kartın 1,5 katı genişliğindedir). */
function slotRect() {
  const r = P.els.pile.getBoundingClientRect();
  const width = r.width / 1.5; const height = width * 1.42;
  return { left: r.left + (r.width - width) / 2, top: r.top + (r.height - height) / 2, width, height };
}

/** Kartı verilen yerden yığına uçurur; eleman yerinde bekler, kaldırmak çağırana aittir. */
function fly(card, from, { turnOver = false } = {}) {
  const to = slotRect();
  const fx = P.els.fx.getBoundingClientRect();
  const el = cardEl(card, { cls: 'ps-fly' });
  el.style.setProperty('--w', `${to.width}px`);
  el.style.setProperty('--h', `${to.height}px`);
  el.style.setProperty('--x', `${to.left - fx.left}px`);
  el.style.setProperty('--y', `${to.top - fx.top}px`);
  P.els.fx.append(el);
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  el.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${(from.width / to.width).toFixed(3)}) rotate(0deg) rotateY(${turnOver ? 85 : 0}deg)`, offset: 0 },
    { transform: `translate(${dx * 0.42}px, ${dy * 0.42 - 14}px) scale(1.07) rotate(-6deg) rotateY(0deg)`, offset: 0.55 }
  ], { duration: T.fly, easing: 'cubic-bezier(.3,.6,.2,1)' });
  const end = performance.now() + T.fly;
  return { card, el, left: () => Math.max(0, end - performance.now()) };
}

function landOnPile(card) {
  const pile = P.els.pile;
  pile.querySelector('.ps-pile-empty')?.remove();
  pile.querySelector('.ps-pile-count')?.remove();
  pile.querySelector('.ps-pile-card.t2')?.remove();
  for (const [a, b] of [['t1', 't2'], ['t0', 't1']]) pile.querySelector(`.ps-pile-card.${a}`)?.classList.replace(a, b);
  pile.append(cardEl(card, { cls: 'ps-pile-card t0' }));
  P.keys.pile = 'anim';
}

/** Yerdeki kartlar toplanıp alan oyuncunun yığınına gider. */
function sweep(uid) {
  const box = uid === myUid() ? P.els.wonMe : P.els.wonOpp;
  const to = (box.querySelector('.ps-won-stack') || box).getBoundingClientRect();
  P.els.pile.classList.add('is-sweeping');
  P.els.pile.querySelector('.ps-pile-count')?.remove();
  [...P.els.pile.querySelectorAll('.ps-pile-card')].reverse().forEach((el, i) => {
    const r = el.getBoundingClientRect();
    const dx = to.left + to.width / 2 - (r.left + r.width / 2);
    const dy = to.top + to.height / 2 - (r.top + r.height / 2);
    const turn = uid === myUid() ? 90 : -90;
    el.animate([
      { transform: `translate(0, -10px) rotate(${turn / 9}deg) scale(1.03)`, offset: 0.22 },
      { transform: `translate(${dx}px, ${dy}px) rotate(${turn}deg) scale(.42)`, opacity: 1, offset: 0.94 },
      { transform: `translate(${dx}px, ${dy}px) rotate(${turn}deg) scale(.4)`, opacity: 0, offset: 1 }
    ], { duration: T.sweep, delay: i * 26, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'forwards' });
  });
  const stats = document.querySelector(`.tb-seat[data-uid="${CSS.escape(uid)}"] .ps-seat-stats`);
  if (stats) setTimeout(() => stats.classList.add('is-bump'), T.sweep - 60);
}

/** Dağıtılan kartlar desteden sırayla ellere gelir; benim kartlarım kapalı gelir ve yerinde açılır. */
function deal(cards, run) {
  const deck = (P.els.deck.querySelector('.ps-deck-card:last-child') || P.els.deck).getBoundingClientRect();
  cards.forEach((el, i) => setTimeout(() => {
    if (run !== P.run) return;
    const mine = el.classList.contains('ps-hand-card');
    el.classList.toggle('is-covered', mine);
    el.classList.remove('is-wait');
    const r = el.getBoundingClientRect();
    const dx = deck.left + deck.width / 2 - (r.left + r.width / 2); const dy = deck.top + deck.height / 2 - (r.top + r.height / 2);
    el.animate([{ transform: `translate(${dx}px, ${dy}px) rotate(-30deg) scale(${(deck.width / r.width).toFixed(3)})`, offset: 0 }], { duration: T.dealFly, easing: EASE });
    if (mine) {
      el.animate([{ scale: '1 1' }, { scale: '.02 1.04', offset: 0.5 }, { scale: '1 1' }], { duration: T.flip, delay: T.dealFly - 60, easing: 'ease-in-out' });
      setTimeout(() => el.classList.remove('is-covered'), T.dealFly - 60 + T.flip / 2);
    }
    P.ctx.sound.play('card');
  }, i * T.deal));
  return cards.length * T.deal + T.dealFly + T.flip;
}

function popup(cls, ms, ...kids) {
  const el = h('div', { class: cls }, ...kids);
  P.els.fx.append(el);
  setTimeout(() => el.classList.add('is-leaving'), ms);
  setTimeout(() => el.remove(), ms + 380);
}

function pistiFx(lp) {
  const mine = lp.uid === myUid();
  popup(`ps-pisti ${lp.pisti === 20 ? 'is-double' : ''} ${mine ? 'is-mine' : ''}`.trim(), 1700,
    h('b', {}, lp.pisti === 20 ? 'Vale piştisi!' : 'Pişti!'), h('span', {}, `${mine ? 'Sen' : 'Rakip'} +${lp.pisti} puan`));
  P.ctx.sound.play(mine ? 'win' : 'notify');
  if (!mine) return;
  if (lp.pisti === 20) celebrate(); else confetti({ el: P.els.pile, count: 90 });
}

/** Alma sırasında gösterilen ek bilgiler: pişti rozeti, kazanılan puan, açılan kapalı kartlar. */
function captureFx(lp, prevView) {
  if (lp.pisti) pistiFx(lp);
  else {
    const gain = (P.view.game.scores[lp.uid]?.points || 0) - (prevView?.game?.scores?.[lp.uid]?.points || 0);
    if (gain > 0) popup(`ps-gain ${lp.uid === myUid() ? 'is-mine' : ''}`.trim(), 900, `+${gain} puan`);
  }
  if (lp.revealed?.length) popup('ps-reveal', 2300, h('span', {}, 'Kapalı kartlar açıldı'), h('div', { class: 'ps-reveal-cards' }, lp.revealed.map((c) => cardEl(c, { cls: 'is-mini' }))));
}

function animatePlay(lp, prevView, flight, from) {
  const run = P.run;
  const later = (ms, fn) => setTimeout(() => { if (run === P.run) fn(); }, ms);
  const taker = lp.capture ? lp.uid : lp.leftover?.count ? lp.leftover.uid : null;
  P.anim = true;
  const dealt = paint({ pile: !taker });
  if (lp.dealt) for (const el of dealt) el.classList.add('is-wait');
  const ghost = flight || fly(lp.card, from, { turnOver: true });
  const finish = () => {
    if (!lp.dealt) { P.anim = false; paint(); return; }
    later(deal(dealt, run), () => { P.anim = false; paint(); });
  };
  if (!taker) {
    const top = P.els.pile.querySelector('.t0');
    top?.classList.add('is-wait');
    later(ghost.left(), () => { ghost.el.remove(); top?.classList.remove('is-wait'); if (!flight) P.ctx.sound.play('card'); finish(); });
    return;
  }
  later(ghost.left(), () => {
    ghost.el.remove();
    landOnPile(lp.card);
    if (lp.capture) { P.els.pile.classList.add('is-hit'); P.ctx.sound.play('capture'); captureFx(lp, prevView); }
    later(lp.pisti ? T.pistiHold : T.hold, () => {
      sweep(taker);
      later(T.sweep + P.els.pile.children.length * 24, () => { paintPile(); finish(); });
    });
  });
}

/* ------------------------------ Oyun ------------------------------ */
async function playCard(card) {
  if (!myTurn() || P.pending) return;
  settle();
  const el = [...P.els.hand.children].find((x) => x.dataset.card === card);
  if (!el) return;
  const from = el.getBoundingClientRect();
  const viewId = P.view.id;
  P.pending = card;
  paintHand();
  if (!calm()) P.flight = fly(card, from);
  P.ctx.sound.play('card');
  const res = await P.ctx.act('play', { card }, { quiet: true });
  if (!P.els.felt || P.view?.id !== viewId || P.pending !== card) return;
  P.pending = null;
  if (!res.ok) {
    P.ctx.toast({ title: res.message || 'Kart atılamadı.', tone: 'error' });
    P.flight?.el.remove();
    P.flight = null;
  }
  paintHand();
}

function onKey(e) {
  if (!P.view?.game || e.ctrlKey || e.metaKey || e.altKey || document.documentElement.classList.contains('is-locked') || e.target.closest?.('input, textarea, [contenteditable]')) return;
  const card = /^[1-4]$/.test(e.key) && myTurn() ? P.view.game.hand[Number(e.key) - 1] : null;
  if (card) { e.preventDefault(); playCard(card); }
}

function paintTimer(el) {
  const v = P.view; const g = v?.game;
  const active = !!g && v.status === 'playing' && g.turn === el.dataset.uid;
  el.classList.toggle('is-active', active);
  if (!active) return;
  const left = Math.max(0, g.turnDeadline - P.ctx.serverNow());
  el.style.setProperty('--p', Math.min(1, left / g.turnMs).toFixed(3));
  el.classList.toggle('is-low', left < 6000);
  const text = String(Math.ceil(left / 1000));
  if (el.lastElementChild.textContent !== text) el.lastElementChild.textContent = text;
  const sec = Math.ceil(left / 1000);
  if (el.dataset.uid === myUid() && sec > 0 && sec <= 5 && P.beep !== sec) { P.beep = sec; P.ctx.sound.play('count'); }
}
function tickTimers() { for (const el of document.querySelectorAll('.ps-timer')) paintTimer(el); }

/** Ekran okuyucuya son hamleyi söyler. */
function announce(lp) {
  const who = lp.uid === myUid() ? 'Sen' : 'Rakip';
  P.els.say.textContent = `${who}: ${cardName(lp.card)}${lp.pisti ? `, pişti, ${lp.pisti} puan` : lp.capture ? `, yeri aldı, ${lp.takenCount} kart` : ''}`;
}

/* ------------------------------ Masa arayüzü sözleşmesi ------------------------------ */
const ui = {
  mount,
  unmount,
  update(view, ctx) {
    P.ctx = ctx;
    const g = view.game; if (!g) return;
    const prevView = P.view?.id === view.id ? P.view : null;
    const lp = g.lastPlay;
    if (!prevView) {
      // yeni oyun ya da sayfa yeniden açıldı
      P.pending = null; P.flight = null; P.lastSeq = lp?.seq || 0; P.view = view;
      const wasOpen = !!P.els.hand.children.length;
      if (wasOpen) { P.els.hand.replaceChildren(); P.els.oppHand.replaceChildren(); P.keys = {}; }
      settle();
      if (!lp && view.status === 'playing' && !calm() && ctx.serverNow() - view.startedAt < 5000) {
        const cards = [...P.els.hand.children].flatMap((el, i) => [el, P.els.oppHand.children[i]].filter(Boolean));
        for (const el of cards) el.classList.add('is-wait');
        P.anim = true;
        const run = P.run;
        // Kartlar karşılaşma sahnesi açılırken dağıtılır
        setTimeout(() => {
          if (run !== P.run) return;
          setTimeout(() => { if (run === P.run) P.anim = false; }, deal(cards, run));
        }, ctx.splashLeft());
      }
      return;
    }
    if (!lp || lp.seq <= P.lastSeq) {
      P.view = view;
      if (P.anim) paintHand(); else paint(); // süren animasyon bozulmasın; bitince masa zaten yenilenir
      return;
    }
    P.lastSeq = lp.seq;
    const mine = lp.uid === view.you;
    const flight = mine && P.flight?.card === lp.card ? P.flight : null;
    if (mine) { P.pending = null; P.beep = 0; }
    settle(flight?.el);
    // kaynağı masa yenilenmeden önce ölç
    const source = mine ? [...P.els.hand.children].find((x) => x.dataset.card === lp.card) : P.els.oppHand.children[Math.floor(P.els.oppHand.children.length / 2)];
    const from = (source || (mine ? P.els.hand : P.els.oppHand)).getBoundingClientRect();
    P.flight = null;
    P.view = view;
    announce(lp);
    if (calm()) {
      flight?.el.remove();
      paint();
      if (lp.capture) captureFx(lp, prevView);
      P.ctx.sound.play(lp.capture ? 'capture' : 'card');
    } else animatePlay(lp, prevView, flight, from);
  },
  /** Son alınan kartlar toplanana kadar sonuç kartı bekler. */
  resultDelay: (view) => (view.game?.final ? 1500 : 500),
  isTurn(p, view) { return view.status === 'playing' && view.game?.turn === p.uid; },
  canAbort() { return false; },
  /** Durum yazısı ve vurgusu. */
  status(view) {
    const g = view.game; if (!g) return ['', ''];
    if (view.status === 'finished') return [reasonText(view), ''];
    if (g.turn === view.you) return g.timeouts ? [`Sıra sende (süre uyarısı ${g.timeouts}/${g.maxTimeouts - 1})`, 'mine'] : ['Sıra sende, kartını seç', 'mine'];
    return [view.bot ? 'Bot düşünüyor' : 'Rakibin düşünüyor', 'think'];
  },
  seatExtra(p, view) {
    const g = view.game; if (!g) return null;
    const sc = g.scores[p.uid] || { cards: 0, points: 0, pisti: 0 };
    const timer = h('div', { class: 'ps-timer', data: { uid: p.uid } }, h('i'), h('span', { class: 'num' }));
    paintTimer(timer);
    return [
      h('div', { class: 'ps-seat-stats' },
        sc.pisti ? h('span', { class: 'is-gold', title: 'Pişti sayısı' }, icon('sparkles', 'i-xs'), String(sc.pisti)) : null,
        h('b', { title: 'Puan (kart çoğunluğu hariç)' }, String(sc.points), h('small', {}, ' puan'))),
      timer
    ];
  },
  detailsTitle: 'Skor ve hamleler',
  details(view) {
    const g = view.game; if (!g) return [];
    const me = view.you; const oppP = view.players.find((p) => p.uid !== me); const opp = oppP?.uid;
    const sMe = g.scores[me] || {}; const sOpp = g.scores[opp] || {};
    const total = (sMe.points || 0) + (sOpp.points || 0);
    const row = (lbl, a, b) => h('tr', {}, h('th', { scope: 'row' }, lbl), h('td', {}, a), h('td', {}, b));
    const logItems = g.log.slice().reverse().map((x) => {
      const who = x.uid === me ? 'Sen' : (oppP?.username || 'Rakip');
      const text = x.pisti ? `${who} pişti yaptı (+${x.pisti})` : x.capture ? `${who} yeri aldı (${x.count} kart)` : `${who} kart attı`;
      return h('li', { class: x.pisti ? 'is-pisti' : x.capture ? 'is-capture' : '' }, cardEl(x.card, { cls: 'is-mini' }), h('span', {}, text));
    });
    return [
      total ? h('div', { class: 'ps-lead', role: 'img', 'aria-label': `Puan: sen ${sMe.points || 0}, rakip ${sOpp.points || 0}` }, h('i', { style: { width: `${((sMe.points || 0) / total) * 100}%` } })) : null,
      h('table', { class: 'ps-score' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { scope: 'col' }, 'Sen'), h('th', { scope: 'col' }, oppP?.isBot ? 'Bot' : 'Rakip'))),
        h('tbody', {},
          row('Kart', fmtNum(sMe.cards || 0), fmtNum(sOpp.cards || 0)),
          row('Pişti', String(sMe.pisti || 0), String(sOpp.pisti || 0)),
          row('Puan', String(sMe.points || 0), String(sOpp.points || 0)))),
      h('p', { class: 'faint small' }, `El ${g.round}/${g.rounds}, destede ${g.deckCount} kart. Kart çoğunluğu (3 puan) oyun sonunda eklenir.`),
      logItems.length ? h('div', { class: 'ps-log-wrap' }, h('h3', {}, 'Son hamleler'), h('ol', { class: 'ps-log' }, logItems)) : null
    ].filter(Boolean);
  },
  resultScore(view) {
    const f = view.game?.final; const me = view.you; const opp = view.players.find((p) => p.uid !== me)?.uid;
    return f?.[me] && f?.[opp] ? `${f[me].total} – ${f[opp].total}` : null;
  },
  resultExtra(view) {
    const f = view.game?.final; if (!f) return null;
    const me = view.you; const opp = view.players.find((p) => p.uid !== me)?.uid;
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
  rules,
  tagline: 'İki kişilik klasik pişti: tek deste, 6\u00a0el. Pişti 10, vale piştisi 20 puan.',
  settingsText: (c) => `Hamle ${c.turnSec} sn`,
  ui
});

client.start().catch((error) => console.error('[Pişti] başlatılamadı', error));
