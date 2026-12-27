/* Pişti masası: puan havuzu çubuğu, deri kenarlı çuha masa, desteden dağıtılan kartlar, alınan kart yığınları, pişti kutlaması ve hamle süresi.
   İki kişide rakip karşımda; dört kişide eşim karşımda, rakipler sağımda ve solumda oturur.
   Kart tıklanır tıklanmaz masaya uçar; sunucunun yanıtı geldiğinde animasyon kaldığı yerden sürer. */
import { h, icon, prefersReducedMotion, replace } from '../core/dom.js?v=10';
import { serverNow } from '../core/config.js?v=10';
import { toast } from '../core/ui.js?v=10';
import { sound } from '../core/sound.js?v=10';
import { confetti, celebrate } from '../core/fx.js?v=10';
import { cardEl, backEl, cardName } from './cards.js?v=10';
import { createTableClient, ruleText, reasonText, seatsOf, teamsOf } from './tables.js?v=10';

const rules = (c) => {
  const t = ruleText(c);
  return [
    ['Amaç:', 'Yerdeki kartları toplayıp puan hedefine rakipten önce ulaşmak.'],
    ['Puan hedefi:', `Her masada zorunludur. Masayı kuran ${c.target.min} ile ${c.target.max} arasında bir sayı yazar; katılan bu hedefi görüp onaylar. Kartlar bitince oyun bitmez: puanlar havuzda birikir, kartlar yeniden karılır. Hedefe ilk ulaşan ya da geçen o anda kazanır.`],
    c.fourPlayerEnabled && ['Takımlar:', 'Dört kişi, Takım 1 ve Takım 2 olarak ikişer kişi oynar. Odada boş yere dokunarak takımını seçer, karşı takımdaki bir oyuncudan yer değiştirmesini isteyebilirsin. Takım arkadaşın karşında oturur; aldığınız kartlar ve puanlarınız ortaktır. Kimse arkadaşının elini göremez.'],
    ['Dağıtım:', `Yere 4 kart konur, yalnızca en üstteki açıktır. Her oyuncuya 4 kart verilir; eller bitince desteden yeniden 4'er kart dağıtılır. Bir deste 2 kişiyle 6${c.fourPlayerEnabled ? ', 4 kişiyle 3' : ''} el sürer.`],
    c.doubleDeckEnabled && ['104 kart:', `Çift desteyle oynanır: yere 8 kart konur, her puan kartından ikişer tane daha vardır. Kartlar 2 kişiyle 12${c.fourPlayerEnabled ? ', 4 kişiyle 6' : ''} elde biter.`],
    ['Kart alma:', 'Yerdeki en üst kartla aynı değerde kart atarsan yerdeki tüm kartları alırsın. Vale her zaman yeri alır.'],
    ['Pişti:', 'Yerde tek kart varken aynı değerdeki kartla alırsan Pişti olur: 10 puan. Vale üstüne vale ile pişti 20 puandır.'],
    ['Puanlar:', 'Her as 1, her vale 1, sinek 2\'li 2, karo 10\'lu 3 puandır. Kartlar bittiğinde yerde kalanlar son alan oyuncuya gider, en çok kartı toplayan 3 puan alır.'],
    ['Bahis:', `${t.bet} ${t.prize}${c.fourPlayerEnabled ? ' Dört kişide ödül, kazanan takımın iki oyuncusuna ayrı ayrı ödenir.' : ''} Hedefe tek taraf ulaştığından oyun berabere bitmez.`],
    ['Süre:', `Her hamle için ${c.turnSec} saniyen var. Süre dolarsa senin yerine kart atılır; üst üste 3 kez süre dolarsa oyunu kaybedersin.`],
    ['Bağlantı:', `Bağlantın koparsa 60 saniye içinde dönmelisin; dönmezsen oyunu hükmen kaybedersin.${c.fourPlayerEnabled ? ' Dört kişide ayrılan oyuncunun yerini bot alır, takım arkadaşı oyuna devam eder.' : ''}`],
    ['Bot gücü:', t.bot],
    ['Adil oyun:', 'Botlar kimsenin elini ya da destenin sırasını göremez; yalnızca oynanmış kartları hatırlayabilir. Aynı oyuncularla aynı gün oynanan ilk 5 maç seviyene sayılır.']
  ].filter(Boolean);
};

/** Animasyon süreleri (ms): kart uçuşu, yerin alınmadan önce görünmesi, süpürme, yeni deste duyurusu. */
const T = { fly: 260, hold: 220, pistiHold: 820, sweep: 420, deal: 70, dealFly: 340, flip: 240, newDeck: 1700 };
const EASE = 'cubic-bezier(.2,.8,.2,1)';

/** pending: sunucu yanıtı beklenen kartın elemanı. Çift destede elde aynı karttan iki tane olabilir, bu yüzden eleman izlenir. */
const P = { ctx: null, view: null, els: {}, pending: null, flight: null, anim: false, run: 0, lastSeq: 0, timer: 0, keys: {}, beep: 0 };

/* ------------------------------ Sahne ------------------------------ */
const myUid = () => P.view.you;
const isFour = () => P.view.size > 2;
const isOurs = (uid) => teamsOf(P.view)[0].some((p) => p.uid === uid);
const myTurn = () => P.view.game.turn === myUid(); // oyun bitince sıra kimsede değildir
const calm = () => prefersReducedMotion() || document.hidden;

/** Oyuncunun kısa adı: ben "Sen", takım arkadaşım "Takım arkadaşın", iki kişilik masada karşımdaki "Rakip". */
function shortName(uid) {
  if (uid === myUid()) return 'Sen';
  if (!isFour()) return 'Rakip';
  return isOurs(uid) ? 'Takım arkadaşın' : P.view.players.find((p) => p.uid === uid).username;
}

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

function mount(stage, ctx, view) {
  Object.assign(P, { ctx, view: null, pending: null, flight: null, anim: false, run: P.run + 1, lastSeq: 0, keys: {}, beep: 0 });
  const four = view.size > 2;
  // Dağıtım sırasıyla: sağımdaki, karşımdaki, solumdaki
  const hands = Object.fromEntries((four ? ['right', 'top', 'left'] : ['top']).map((side) => [side, h('div', { class: `ps-opp-hand is-${side}`, role: 'img' })]));
  const deck = h('div', { class: 'ps-deck' });
  const pile = h('div', { class: 'ps-pile', role: 'group', 'aria-label': 'Yerdeki kartlar' });
  const wonOpp = h('div', { class: 'ps-won is-opp', role: 'img' });
  const wonMe = h('div', { class: 'ps-won is-me', role: 'img' });
  const hand = h('div', { class: 'ps-hand', role: 'group', 'aria-label': 'Elindeki kartlar' });
  const middle = [deck, h('div', { class: 'ps-spot' }, feltPrint(), pile), h('div', { class: 'ps-wins' }, wonOpp, wonMe)];
  const wing = (name) => h('div', { class: `ps-side is-${name}` }, ctx.seats[name], hands[name]);
  const felt = h('div', { class: 'ps-felt' },
    h('span', { class: 'ps-cloth', 'aria-hidden': 'true' }),
    h('span', { class: 'ps-rail', 'aria-hidden': 'true' }),
    hands.top,
    four ? [wing('left'), ...middle, wing('right')] : h('div', { class: 'ps-center' }, middle),
    ctx.statusEl,
    hand);
  const fx = h('div', { class: 'ps-fx', 'aria-hidden': 'true' });
  const say = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const side = (cls) => { const bar = h('i'); const num = h('b', { class: 'num' }, '0'); return { bar, num, el: h('div', { class: `ps-pool-side ${cls}` }, h('span', {}, cls === 'is-me' ? (four ? 'Biz' : 'Sen') : 'Rakip'), num, h('span', { class: 'ps-pool-bar' }, bar)) }; };
  const pool = { me: side('is-me'), opp: side('is-opp') };
  pool.el = h('div', { class: 'ps-pool', role: 'img' }, pool.me.el, h('div', { class: 'ps-pool-goal' }, icon('target', 'i-xs'), h('b', { class: 'num' }, String(view.target))), pool.opp.el);
  stage.before(pool.el);
  stage.append(felt, fx, say);
  P.els = { felt, hands, deck, pile, wonOpp, wonMe, hand, fx, say, pool };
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

/** Elim: kart elemanları korunur; kalan kartlar ortaya doğru kayarak yer değiştirir. played: az önce oynanan kartın elemanı. */
function paintHand(played = null) {
  const g = P.view.game; const box = P.els.hand;
  const canPlay = myTurn() && !P.pending;
  const top = g.pile.top[g.pile.top.length - 1];
  const old = [...box.children].map((el) => ({ el, x: el.offsetLeft }));
  const left = old.map((x) => x.el).filter((el) => el !== played);
  const fresh = [];
  const next = g.hand.map((c, i) => {
    const at = left.findIndex((el) => el.dataset.card === c);
    let [el] = at < 0 ? [] : left.splice(at, 1);
    if (!el) { el = cardEl(c, { tag: 'button', cls: 'ps-hand-card', attrs: { type: 'button', on: { click: (e) => playCard(e.currentTarget) } } }); fresh.push(el); }
    el.disabled = !canPlay;
    el.classList.toggle('is-playable', canPlay);
    el.classList.toggle('is-match', canPlay && !!top && (c[0] === top[0] || c[0] === 'J'));
    el.classList.toggle('is-gone', P.pending === el);
    el.title = canPlay ? `${i + 1} tuşu ile de oynayabilirsin` : '';
    el.style.setProperty('--k', String(i - (g.hand.length - 1) / 2)); // yelpazedeki yeri: ortası 0
    return el;
  });
  if (next.length !== box.children.length || next.some((el, i) => box.children[i] !== el)) {
    box.replaceChildren(...next);
    if (!calm()) for (const { el, x } of old) {
      const dx = el.isConnected ? x - el.offsetLeft : 0;
      if (dx) el.animate([{ translate: `${dx}px 0` }, { translate: '0 0' }], { duration: 240, easing: EASE });
    }
  }
  box.classList.toggle('is-turn', canPlay);
  P.els.felt.classList.toggle('is-my-turn', canPlay);
  return fresh;
}

/** Diğer oyuncuların kapalı elleri. dealt: yeni el dağıtıldı. Oyuncu başına yeni kart elemanlarını döndürür. */
function paintOthers(dealt) {
  const g = P.view.game; const seats = seatsOf(P.view);
  return Object.entries(P.els.hands).map(([side, box]) => {
    const { uid, username } = seats[side];
    const n = g.handCounts[uid];
    const fresh = [];
    while (box.children.length > (dealt ? 0 : n)) box.lastElementChild.remove(); // elin son kartını atanın da dört kartı yenidir
    while (box.children.length < n) { const el = backEl(); box.append(el); fresh.push(el); }
    [...box.children].forEach((el, i) => el.style.setProperty('--k', String(i - (n - 1) / 2)));
    box.setAttribute('aria-label', `${username}: elinde ${n} kart var`);
    box.classList.toggle('is-turn', g.turn === uid);
    return fresh;
  });
}

function paintDeck() {
  const g = P.view.game; const n = g.deckCount; const key = `${n}|${g.round}|${g.deckNo}`;
  if (P.keys.deck === key) return;
  P.keys.deck = key;
  const layers = n ? Math.min(6, Math.ceil(n / 7)) : 0;
  replace(P.els.deck,
    layers ? h('div', { class: 'ps-deck-stack', 'aria-hidden': 'true' }, Array.from({ length: layers }, (_, i) => { const el = backEl('ps-deck-card'); el.style.setProperty('--l', String(i)); return el; })) : h('div', { class: 'ps-deck-empty' }),
    h('span', { class: 'ps-deck-count' }, n ? `${n} kart` : 'Deste bitti'),
    h('span', { class: 'ps-round' }, `El ${g.round}/${g.rounds}`));
}

/** Puan havuzu ve bu destede alınan kartların yığını. Sayılar, kartlar yığına vardığında artar. */
function paintWon() {
  const { view, els } = P;
  const [[us], [them]] = teamsOf(view);
  const names = [isFour() ? 'Biz' : 'Sen', 'Rakip'];
  const totals = [us, them].map(({ uid }, i) => {
    const { deckCards, total } = view.game.scores[uid];
    const { bar, num, el } = i ? els.pool.opp : els.pool.me;
    if (num.textContent !== String(total)) {
      if (total > Number(num.textContent) && !calm()) num.animate([{ scale: '1.5' }, { scale: '1' }], { duration: 460, easing: EASE });
      num.textContent = String(total);
      bar.style.setProperty('width', `${Math.min(100, (total / view.target) * 100)}%`);
      el.classList.toggle('is-near', total >= view.target * 0.8);
    }
    const box = i ? els.wonOpp : els.wonMe; const old = box.dataset.cards;
    if (old === String(deckCards)) return total;
    box.dataset.cards = deckCards;
    const layers = Math.min(5, Math.ceil(deckCards / 6));
    replace(box,
      h('div', { class: 'ps-won-stack' }, Array.from({ length: layers }, (_, k) => { const card = backEl('ps-won-card'); card.style.setProperty('--l', String(k)); return card; })),
      ...(isFour() ? [h('b', { class: 'ps-won-team' }, names[i])] : []),
      h('span', { class: 'ps-won-count' }, `${deckCards} kart`));
    box.setAttribute('aria-label', `${names[i]}: bu destede ${deckCards} kart aldı`);
    if (deckCards > Number(old) && !calm()) box.animate([{ scale: '1.22' }, { scale: '1' }], { duration: 420, easing: EASE });
    return total;
  });
  els.pool.el.setAttribute('aria-label', `Puan havuzu: ${names[0]} ${totals[0]}, ${names[1]} ${totals[1]}. Hedef ${view.target} puan.`);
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

/** Masayı son duruma getirir. pile, deck: false ise yer ve deste olduğu gibi kalır (alma animasyonu ya da deste sonu sürerken). Yeni dağıtılan kart elemanlarını dağıtım sırasıyla döndürür. */
function paint({ pile = true, played = null, dealt = false, deck = true } = {}) {
  const fresh = [paintHand(played), ...paintOthers(dealt)];
  if (deck) paintDeck();
  if (pile) paintPile();
  return fresh[0].flatMap((_, i) => fresh.map((cards) => cards[i]));
}

/* ------------------------------ Animasyonlar ------------------------------ */
/** Süren animasyonu bitirir ve masayı bilinen son duruma getirir. */
function settle(keep = null) {
  P.run += 1;
  P.anim = false;
  for (const el of P.els.fx.querySelectorAll('.ps-fly')) if (el !== keep) el.remove();
  for (const el of P.els.felt.querySelectorAll('.is-wait, .is-covered')) el.classList.remove('is-wait', 'is-covered');
  return paint();
}

/** Yerdeki kart yuvasının ekrandaki yeri (yığın kutusu kartın 1,5 katı genişliğindedir). */
function slotRect() {
  const r = P.els.pile.getBoundingClientRect();
  const width = r.width / 1.5; const height = width * 1.42;
  return { left: r.left + (r.width - width) / 2, top: r.top + (r.height - height) / 2, width, height };
}

/** Kartın ekrandaki eni; yanlardaki oyuncuların kartları yan yatar. */
const cardWidth = (rect) => Math.min(rect.width, rect.height);

/** Kartı verilen yerden yığına uçurur; eleman yerinde bekler, kaldırmak çağırana aittir. turn: kartın çıkış açısı. */
function fly(card, from, { turnOver = false, turn = 0 } = {}) {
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
    { transform: `translate(${dx}px, ${dy}px) scale(${(cardWidth(from) / to.width).toFixed(3)}) rotate(${turn}deg) rotateY(${turnOver ? 85 : 0}deg)`, offset: 0 },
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

/** Yerdeki kartlar toplanıp alan takımın yığınına gider. */
function sweep(uid) {
  const ours = isOurs(uid);
  const box = ours ? P.els.wonMe : P.els.wonOpp;
  const to = (box.querySelector('.ps-won-stack') || box).getBoundingClientRect();
  P.els.pile.classList.add('is-sweeping');
  P.els.pile.querySelector('.ps-pile-count')?.remove();
  [...P.els.pile.querySelectorAll('.ps-pile-card')].reverse().forEach((el, i) => {
    const r = el.getBoundingClientRect();
    const dx = to.left + to.width / 2 - (r.left + r.width / 2);
    const dy = to.top + to.height / 2 - (r.top + r.height / 2);
    const turn = ours ? 90 : -90;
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
    el.animate([{ transform: `translate(${dx}px, ${dy}px) rotate(-30deg) scale(${(deck.width / cardWidth(r)).toFixed(3)})`, offset: 0 }], { duration: T.dealFly, easing: EASE });
    if (mine) {
      el.animate([{ scale: '1 1' }, { scale: '.02 1.04', offset: 0.5 }, { scale: '1 1' }], { duration: T.flip, delay: T.dealFly - 60, easing: 'ease-in-out' });
      setTimeout(() => el.classList.remove('is-covered'), T.dealFly - 60 + T.flip / 2);
    }
    sound.play('card');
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
  const ours = isOurs(lp.uid);
  popup(`ps-pisti ${lp.pisti === 20 ? 'is-double' : ''} ${ours ? 'is-mine' : ''}`.trim(), 1700,
    h('b', {}, lp.pisti === 20 ? 'Vale piştisi!' : 'Pişti!'), h('span', {}, `${shortName(lp.uid)} +${lp.pisti} puan`));
  sound.play(ours ? 'win' : 'notify');
  if (!ours) return;
  if (lp.pisti === 20) celebrate(); else confetti({ el: P.els.pile, count: 90 });
}

/** Alma sırasında gösterilen ek bilgiler: pişti rozeti, kazanılan puan, açılan kapalı kartlar. */
function captureFx(lp) {
  if (lp.pisti) pistiFx(lp);
  else if (lp.gain) popup(`ps-gain ${isOurs(lp.uid) ? 'is-mine' : ''}`.trim(), 900, `+${lp.gain} puan`);
  if (lp.revealed.length) popup('ps-reveal', 2300, h('span', {}, 'Kapalı kartlar açıldı'), h('div', { class: 'ps-reveal-cards' }, lp.revealed.map((c) => cardEl(c, { cls: 'is-mini' }))));
}

/** Deste bitti, hedefe ulaşan yok: havuzların durumu gösterilir, ardından yeni deste dağıtılır. */
function newDeckFx(lp, ms = T.newDeck) {
  const g = P.view.game;
  const [us, them] = teamsOf(P.view).map(([p]) => g.scores[p.uid].total);
  const majority = lp.majority && `Kart çoğunluğu: ${isOurs(lp.majority.uid) ? (isFour() ? 'Biz' : 'Sen') : 'Rakip'} +${lp.majority.points}`;
  popup('ps-newdeck', ms, h('b', {}, `${g.deckNo}. deste`), h('span', { class: 'num' }, `${us} – ${them}`), majority ? h('small', {}, majority) : null, h('small', {}, `Hedef ${P.view.target} puan`));
  sound.play('notify');
}

function animatePlay(lp, { flight, from, played, turn }) {
  const run = P.run;
  const later = (ms, fn) => setTimeout(() => { if (run === P.run) fn(); }, ms);
  const taker = lp.capture ? lp.uid : lp.leftover ? lp.leftover.uid : null;
  P.anim = true;
  const dealt = paint({ pile: !taker, played, dealt: lp.dealt, deck: !lp.newDeck });
  if (lp.dealt) for (const el of dealt) el.classList.add('is-wait');
  const ghost = flight || fly(lp.card, from, { turnOver: true, turn });
  const finish = () => {
    if (!lp.dealt) { P.anim = false; paint(); return; }
    if (lp.newDeck) newDeckFx(lp);
    later(lp.newDeck ? T.newDeck : 0, () => {
      if (lp.newDeck) { paintDeck(); paintPile(); }
      later(deal(dealt, run), () => { P.anim = false; paint(); });
    });
  };
  if (!taker) {
    const top = P.els.pile.querySelector('.t0');
    top.classList.add('is-wait');
    later(ghost.left(), () => { ghost.el.remove(); top.classList.remove('is-wait'); if (!flight) sound.play('card'); finish(); });
    return;
  }
  later(ghost.left(), () => {
    ghost.el.remove();
    landOnPile(lp.card);
    if (lp.capture) { P.els.pile.classList.add('is-hit'); sound.play('capture'); captureFx(lp); }
    later(lp.pisti ? T.pistiHold : T.hold, () => {
      sweep(taker);
      later(T.sweep + P.els.pile.children.length * 24, () => {
        if (lp.newDeck) { P.keys.pile = ''; P.els.pile.classList.remove('is-sweeping', 'is-hit'); P.els.pile.replaceChildren(h('div', { class: 'ps-pile-empty' }, h('span', {}, 'Yer boş'))); paintWon(); } else paintPile();
        finish();
      });
    });
  });
}

/* ------------------------------ Oyun ------------------------------ */
async function playCard(el) {
  if (!myTurn() || P.pending) return;
  settle();
  const { card } = el.dataset;
  const from = el.getBoundingClientRect();
  const viewId = P.view.id;
  P.pending = el;
  paintHand();
  if (!calm()) P.flight = fly(card, from);
  sound.play('card');
  const res = await P.ctx.act('play', { card }, { quiet: true });
  if (!P.els.felt || P.view?.id !== viewId || P.pending !== el) return;
  P.pending = null;
  if (!res.ok) {
    toast({ title: res.message, tone: 'error' });
    P.flight?.el.remove();
    P.flight = null;
  }
  paintHand();
}

function onKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey || document.documentElement.classList.contains('is-locked') || e.target.closest?.('input, textarea, [contenteditable]')) return;
  const el = /^[1-4]$/.test(e.key) && P.els.hand.children[Number(e.key) - 1];
  if (el) { e.preventDefault(); playCard(el); }
}

function paintTimer(el) {
  const g = P.view.game;
  const active = g.turn === el.dataset.uid;
  el.classList.toggle('is-active', active);
  if (!active) return;
  const left = Math.max(0, g.turnDeadline - serverNow());
  el.style.setProperty('--p', Math.min(1, left / g.turnMs).toFixed(3));
  el.classList.toggle('is-low', left < 6000);
  const sec = Math.ceil(left / 1000);
  if (el.lastElementChild.textContent !== String(sec)) el.lastElementChild.textContent = String(sec);
  if (el.dataset.uid === myUid() && sec > 0 && sec <= 5 && P.beep !== sec) { P.beep = sec; sound.play('count'); }
}
function tickTimers() { for (const el of document.querySelectorAll('.ps-timer')) paintTimer(el); }

/** Ekran okuyucuya son hamleyi söyler. */
function announce(lp) {
  P.els.say.textContent = `${shortName(lp.uid)}: ${cardName(lp.card)}${lp.pisti ? `, pişti, ${lp.pisti} puan` : lp.capture ? `, yeri aldı, ${lp.takenCount} kart` : ''}`;
}

/** Puan havuzları: [bizim, rakibin]. Takım arkadaşlarının değerleri aynıdır. */
const pools = (view) => teamsOf(view).map(([p]) => view.game.scores[p.uid]);
/** Skor tablolarının sütun başlıkları. */
const heads = (view) => (view.size > 2 ? ['Biz', 'Rakip'] : ['Sen', view.bot ? 'Bot' : 'Rakip']);
const scoreHead = (view) => h('thead', {}, h('tr', {}, h('th', {}, ''), heads(view).map((name) => h('th', { scope: 'col' }, name))));
const scoreRow = (name, a, b) => h('tr', {}, h('th', { scope: 'row' }, name), h('td', {}, String(a)), h('td', {}, String(b)));

/* ------------------------------ Masa arayüzü sözleşmesi ------------------------------ */
const ui = {
  mount,
  unmount,
  update(view, ctx) {
    const prevView = P.view?.id === view.id ? P.view : null;
    const lp = view.game.lastPlay;
    if (!prevView) {
      // yeni oyun ya da sayfa yeniden açıldı
      P.pending = null; P.flight = null; P.lastSeq = lp?.seq || 0; P.view = view;
      for (const box of [P.els.hand, ...Object.values(P.els.hands)]) box.replaceChildren();
      P.keys = {};
      const cards = settle();
      if (!lp && view.status === 'playing' && !calm() && serverNow() - view.startedAt < 5000) {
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
    const [side] = Object.entries(seatsOf(view)).find(([, p]) => p.uid === lp.uid);
    const box = mine ? P.els.hand : P.els.hands[side];
    // Süre dolunca sunucu benim yerime başka bir kart atmış olabilir
    const played = !mine ? null : P.pending?.dataset.card === lp.card ? P.pending : [...box.children].find((el) => el.dataset.card === lp.card);
    if (mine) { P.pending = null; P.beep = 0; }
    settle(flight?.el);
    // kaynağı masa yenilenmeden önce ölç
    const from = (played || box.children[Math.floor(box.children.length / 2)] || box).getBoundingClientRect();
    P.flight = null;
    P.view = view;
    announce(lp);
    if (calm()) {
      flight?.el.remove();
      paint({ played });
      if (lp.capture) captureFx(lp);
      if (lp.newDeck) newDeckFx(lp); else sound.play(lp.capture ? 'capture' : 'card');
    } else animatePlay(lp, { flight, from, played, turn: { left: -90, right: 90 }[side] || 0 });
  },
  /** Son alınan kartlar toplanana kadar sonuç kartı bekler. */
  resultDelay: (view) => (view.result.reason === 'target' ? 1500 : 500),
  isTurn: (p, view) => view.game.turn === p.uid,
  canAbort: () => false,
  /** Durum yazısı ve vurgusu. */
  status(view) {
    const g = view.game;
    if (view.status === 'finished') return [reasonText(view), ''];
    const four = view.size > 2; // yazı, yanındaki yığına değmesin diye kısa kalır; oynayanın adı parlayan koltuğunda
    if (g.turn === view.you) return [`Sıra sende${g.timeouts ? ` (uyarı ${g.timeouts}/${g.maxTimeouts - 1})` : four ? '' : ', kartını seç'}`, 'mine'];
    if (four) return [seatsOf(view).top.uid === g.turn ? 'Sıra arkadaşında' : 'Sıra rakipte', 'think'];
    return [view.bot ? 'Bot düşünüyor' : 'Rakibin düşünüyor', 'think'];
  },
  seatExtra(p, view) {
    const sc = view.game.scores[p.uid];
    const timer = h('div', { class: 'ps-timer', data: { uid: p.uid } }, h('i'), h('span', { class: 'num' }));
    paintTimer(timer);
    if (view.size > 2) return timer;
    return [
      h('div', { class: 'ps-seat-stats' },
        sc.pistiCount ? h('span', { class: 'is-gold', title: 'Pişti sayısı' }, icon('sparkles', 'i-xs'), String(sc.pistiCount)) : null,
        h('b', { title: 'Puan havuzu' }, String(sc.total), h('small', {}, ' puan'))),
      timer
    ];
  },
  detailsTitle: 'Skor ve hamleler',
  details(view) {
    const g = view.game;
    const [a, b] = pools(view);
    const row = (name, key) => scoreRow(name, a[key], b[key]);
    const logItems = g.log.slice().reverse().map((x) => {
      const who = x.uid === view.you ? 'Sen' : view.players.find((p) => p.uid === x.uid).username;
      const text = x.pisti ? `${who} pişti yaptı (+${x.pisti})` : x.capture ? `${who} yeri aldı (${x.count} kart)` : `${who} kart attı`;
      return h('li', { class: x.pisti ? 'is-pisti' : x.capture ? 'is-capture' : '' }, cardEl(x.card, { cls: 'is-mini' }), h('span', {}, text));
    });
    return [
      h('table', { class: 'ps-score' }, scoreHead(view),
        h('tbody', {}, row('Bu destede alınan kart', 'deckCards'), row('Pişti', 'pistiCount')),
        h('tfoot', {}, row('Puan havuzu', 'total'))),
      h('p', { class: 'faint small' }, `Hedef ${view.target} puan. ${g.deckNo}. deste, el ${g.round}/${g.rounds}, destede ${g.deckCount} kart. Deste bitince en çok kartı alana 3 puan yazılır.`),
      logItems.length ? h('div', { class: 'ps-log-wrap' }, h('h3', {}, 'Son hamleler'), h('ol', { class: 'ps-log' }, logItems)) : null
    ];
  },
  resultScore: (view) => pools(view).map((s) => s.total).join(' – '),
  /** Havuzun dökümü; pes, süre ya da iptalle biten oyunda gösterilmez. */
  resultExtra(view) {
    if (view.result.reason !== 'target') return null;
    const [a, b] = pools(view);
    const row = (name, key) => scoreRow(name, a[key], b[key]);
    return h('table', { class: 'ps-score ps-final' }, scoreHead(view),
      h('tbody', {}, row('As', 'aces'), row('Vale', 'jacks'), row('Sinek 2', 'twoClubs'), row('Karo 10', 'tenDiamonds'), row('Kart çoğunluğu', 'majority'), row('Pişti', 'pisti')),
      h('tfoot', {}, row('Toplam', 'total')));
  }
};

/** Bir destede iki tarafın yazdığı ortalama puana göre hedefe kaç destede ulaşılacağı (52 kartta yaklaşık 14 puanda bir deste). */
const deckGuess = ({ target, decks }) => Math.max(2, Math.round(target / (14.3 * decks)));

/** Masa seçenekleri: 2 ya da 4 kişi, 52 ya da 104 kart, puan hedefi. İkinci seçenekler yönetimden kapatılabilir. */
const shape = {
  groups: (c) => [
    { key: 'size', label: 'Oyuncu sayısı', items: [[2, '2 kişi'], c.fourPlayerEnabled && [4, '4 kişi']].filter(Boolean) },
    { key: 'decks', label: 'Kart sayısı', items: [[1, '52 kart'], c.doubleDeckEnabled && [2, '104 kart']].filter(Boolean) }
  ],
  note: ({ size, decks }) => `${size > 2 ? 'Takım 1 ve Takım 2: takımlar odada seçilir, puanlar ortaktır. ' : ''}Bir deste ${(12 * decks) / size} el sürer.`,
  goal: (c) => ({
    ...c.target,
    initial: 101,
    chips: [50, 101, 151, 251, 500].filter((v) => v >= c.target.min && v <= c.target.max),
    note: (s) => `Kartlar bitse de oyun bitmez: ${s.target} puana ilk ulaşan ya da geçen kazanır. Bu hedefte kartlar yaklaşık ${deckGuess(s)} kez dağıtılır.`
  }),
  table: ({ size, decks }) => `${size} kişi, ${52 * decks} kart`,
  text: (t) => `${shape.table(t)}, hedef ${t.target}`
};

const client = createTableClient({
  game: 'pisti',
  title: 'Pişti',
  rules,
  shape,
  tagline: 'Hedefi sen belirle: 50\u00a0ile\u00a0500 arasında. Puana ilk ulaşan kazanır.',
  noDraw: true,
  settingsText: (c) => `Hamle ${c.turnSec} sn`,
  ui
});

client.start().catch((error) => console.error('[Pişti] başlatılamadı', error));
