/* ONE BlackJack istemcisi: canlı krupiyeli tek masa. Masayı sunucu yönetir; burada her adım krupiyenin hareketi,
   masadaki kartlar ve oyuncunun kendi eliyle gösterilir. Kart ekrana, krupiyenin elinden masaya değdiği an çıkar.
   Bölünen iki el sırayla oynanır: birinci el bitmeden ikincisi ne kart alır ne de karar sorar. */
import { h, icon, qs, qsa, replace, fmtNum, fmtShort, clock, setText, prefersReducedMotion } from '../core/dom.js?v=10';
import { state, on, setInGame } from '../core/store.js?v=10';
import { onSocket, onStatus, request } from '../core/socket.js?v=10';
import { serverNow } from '../core/config.js?v=10';
import { toast, avatar, openModal, openMenu } from '../core/ui.js?v=10';
import { sound } from '../core/sound.js?v=10';
import { celebrate, confetti } from '../core/fx.js?v=10';
import { introDone, afterIntro } from './intro.js?v=10';
import { initGame, commonMenu, paintDots } from './shell.js?v=10';
import { cardEl, backEl, cardName } from './cards.js?v=10';
import { dealer } from './dealer.js?v=10';
import { SIDE_BETS, hitName, miniCards, paysView, helpView } from './blackjack-help.js?v=10';

const PROTOCOL = 2; // sunucudaki masa bilgisinin biçimi (server/games/blackjack/index.js)
const SPOTS = [
  { k: 'bust', name: SIDE_BETS.bust.name, face: ['BUST', 'BONUS'] },
  { k: 't3', name: SIDE_BETS.t3.name, face: ['21+3'] },
  { k: 'main', name: 'Ana bahis', face: ['BAHİS'] },
  { k: 'pp', name: SIDE_BETS.pp.name, face: ['PERFECT', 'PAIRS'] },
  { k: 'c7', name: SIDE_BETS.c7.name, face: ['CRAZY', '7'] }
];
const KEYS = SPOTS.map((s) => s.k);
const MOVES = [
  { k: 'double', label: 'İkiye katla', done: 'İkiye katladın' },
  { k: 'hit', label: 'Kart al', done: 'Kart istedin' },
  { k: 'stand', label: 'Kal', done: 'Kaldın' },
  { k: 'split', label: 'Böl', done: 'Böldün' }
];
const MOVE_ICON = { hit: 'plus', stand: 'minus', split: 'split' };
const moveIcon = (k) => (MOVE_ICON[k] ? icon(MOVE_ICON[k]) : h('i', {}, '2x'));
const DONE = { stand: 'Kaldın', 21: '21', double: 'İkiye katladın' };
const OUTCOME = { win: 'Kazandı', lose: 'Kaybetti', push: 'Berabere', bust: 'Battı', bj: 'BlackJack', six: 'Altı kart' };
const CHIPS = [20, 50, 100, 500, 1000, 5000, 25000];
const AUTO_ROUNDS = [10, 25, 50, 100];
const PREFS = 'pm_blackjack';

const blank = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
const total = (b) => KEYS.reduce((s, k) => s + (b?.[k] || 0), 0);
const G = { online: false, t: null, me: null, players: [], pays: null };
/** Masaya inmiş kartlar: krupiye (d) ve ortak sıra (m). Eller, ortak sıradaki kartlardan oluşur. */
const V = { d: [], m: [] };
const session = { items: [], net: 0, run: 0 }; // run: art arda kazanılan (+) ya da kaybedilen (−) el
let bets = blank(); let saved = blank(); let undo = []; let chip = 100; let last = null;
let auto = 0; // oto bahsin kalan eli
let sendTimer = 0; let sendSeq = 0; let busy = false; let panelTab = 'players'; let beep = 0;
let hint = {}; let known = false; let thanked = false; let chatAt = 0; let sevens = '';
let steps = Promise.resolve(); let epoch = 0; let behind = 0;
let panel;

try { const p = JSON.parse(localStorage.getItem(PREFS) || '{}'); if (CHIPS.includes(p.chip)) chip = p.chip; if (p.last?.main) last = { ...blank(), ...p.last }; known = 'chip' in p; } catch (_) { /* yoksay */ }
const savePrefs = () => { try { localStorage.setItem(PREFS, JSON.stringify({ chip, last })); } catch (_) { /* yoksay */ } };

const phase = () => (G.online ? G.t?.phase || 'idle' : 'offline');
const limits = () => G.t?.limits || { minBet: 20, maxBet: 100000, sides: true, sideMin: 20, sideMax: {} };
const minOf = (k) => (k === 'main' ? limits().minBet : limits().sideMin);
const maxOf = (k) => (k === 'main' ? limits().maxBet : limits().sides ? limits().sideMax[k] || 0 : 0);
const loggedIn = () => state.auth.status === 'ready' && !!state.profile;
/** Kapanışta hesaptan alınana kadar masadaki pullar bakiyeden düşülmüş gösterilir. */
const pending = () => (phase() === 'bet' || (phase() === 'close' && !G.me?.locked) ? total(bets) : 0);
const balance = () => Math.max(0, (state.profile?.balance || 0) - pending());
const leftMs = () => Math.max(0, (G.t?.endsAt || 0) - serverNow());
const playing = () => !!G.me?.locked && !G.me.over;
/** Karar sorulan elin sırası; soru yoksa -1. */
const askedHand = () => (phase() === 'decide' && playing() ? G.me.hands.findIndex((x) => x.options.length) : -1);
/** Oynanan elin sırası: bölünen ellerde birincisi bitene kadar 0; son kartı masaya inmeyen el bitmiş sayılmaz. Bütün eller bittiyse -1. */
const turnHand = () => (playing() ? G.me.hands.findIndex((x) => !x.done || x.at.at(-1) >= V.m.length) : -1);
const chance = (p) => Math.random() < p;
const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtNum(Math.abs(n))}`;

/** El değeri: soft, as hâlâ 11 sayılıyorken. */
function count(cards) {
  let sum = 0; let aces = 0;
  for (const c of cards) { if (!c) continue; const r = c[0]; sum += r === 'A' ? 11 : 'TJQK'.includes(r) ? 10 : Number(r); if (r === 'A') aces += 1; }
  while (sum > 21 && aces) { sum -= 10; aces -= 1; }
  return { sum, soft: aces > 0 };
}
const isNatural = (cards) => cards.length === 2 && !cards.includes(null) && count(cards).sum === 21;

const rules = () => helpView(limits(), G.pays);

/* ------------------------------ Krupiyenin sözü ------------------------------ */
const caption = (text) => replace(qs('#bjSay'), h('b', {}, 'Krupiye:'), ` ${text}`);
/** Elin söylenecek toplamı: "on altı", yumuşak elde "yedi ya da on yedi". */
function totalLine(cards, { house = false, cut = false } = {}) {
  const { sum, soft } = count(cards);
  if (sum > 21) return house ? 'bust' : 'pbust';
  if (isNatural(cards) && !cut) return house ? 'dbj' : 'bj'; // bölünen elin 21'i BlackJack değildir
  if (house && sum >= 17) return `d${sum}`;
  return `${soft && sum < 21 ? 's' : 'n'}${sum}`;
}
const callTotal = (cards, opts = {}) => dealer.say(totalLine(cards, opts), { level: 2, max: opts.house ? 1.3 : 1.7 });
/** Karşılama: günün saatine, daha önce gelinip gelinmediğine ve masanın hâline göre. */
function greet() {
  if (phase() !== 'bet' || leftMs() < 4000) { dealer.act('say', 'helloMid'); return; }
  const hour = new Date().getHours();
  dealer.act('selam', known && chance(0.35) ? 'helloBack' : chance(0.4) ? `hello${hour < 5 || hour >= 22 ? 'Night' : hour < 11 ? 'Morning' : hour < 17 ? 'Day' : 'Evening'}` : 'hello');
}

/* ------------------------------ Kartlar ve eller ------------------------------ */
/** Kutudaki kartları listeyle eşitler: yalnızca yeni gelen ya da çevrilen kart canlanır. */
function syncCards(box, cards) {
  cards.forEach((code, i) => {
    const old = box.children[i];
    if (old && old.dataset.code === (code || 'x')) return;
    const el = code ? cardEl(code, { plain: true }) : backEl();
    el.dataset.code = code || 'x';
    el.style.setProperty('--i', String(Math.min(i, 5)));
    el.classList.add(old ? 'is-turn' : 'is-in');
    if (old) old.replaceWith(el); else box.append(el);
  });
  while (box.children.length > cards.length) box.lastElementChild.remove();
}

function paintHouse() {
  const box = qs('#bjHouse');
  box.hidden = !V.d.length;
  syncCards(qs('#bjHouseCards'), V.d);
  if (!V.d.length) return;
  const { sum, soft } = count(V.d);
  setText(qs('#bjHouseTotal'), isNatural(V.d) ? 'BJ' : soft && sum < 17 ? `${sum - 10}/${sum}` : String(sum));
  qs('#bjHouseTotal').classList.toggle('is-bust', sum > 21);
}

/** Ekrandaki eller: kendi elin ya da ellerin; bahsin yoksa masanın eli. Kart, masaya değmeden elde görünmez. */
function hands() {
  const list = G.me?.locked ? G.me.hands : [];
  const all = list.length ? list : [{ at: [...Array(G.t?.main || 0).keys()], bet: 0, options: [] }];
  return all.map((x) => ({ ...x, cards: x.at.filter((i) => i < V.m.length).map((i) => V.m[i]) })).filter((x) => x.cards.length);
}

function paintHands() {
  const box = qs('#bjHands'); const list = hands(); const at = turnHand(); const two = list.length > 1;
  while (box.children.length > list.length) box.lastElementChild.remove();
  list.forEach((x, i) => {
    if (!box.children[i]) box.append(h('div', { class: 'bj-hand' }, h('b', { class: 'bj-total' }), h('div', { class: 'bj-cards' }), h('span', { class: 'bj-tag', hidden: true })));
    const el = box.children[i];
    const [badge, cards, tag] = el.children;
    syncCards(cards, x.cards);
    const { sum, soft } = count(x.cards);
    const landed = x.cards.length === x.at.length;
    setText(badge, !two && isNatural(x.cards) ? 'BJ' : soft && sum < 21 && !(x.done && landed) ? `${sum - 10}/${sum}` : String(sum));
    const result = landed && (x.outcome || (['bust', 'six'].includes(x.done) ? x.done : ''));
    const text = result ? `${OUTCOME[result]}${x.payout && two ? ` +${fmtNum(x.payout)}` : ''}`
      : x.move ? MOVES.find((m) => m.k === x.move).done
        : !two ? (x.doubled ? `2x · ${fmtNum(x.bet)}` : '')
          : `${i + 1}. el${x.done && landed ? ` · ${DONE[x.done]}` : i > at ? ' · sırada' : ''}`;
    setText(tag, text); tag.hidden = !text;
    el.className = `bj-hand ${two && at === i ? 'is-active' : ''} ${result ? `is-${result}` : ''} ${sum > 21 ? 'is-over' : ''}`.replace(/\s+/g, ' ').trim();
    el.setAttribute('aria-label', `${two ? `${i + 1}. el` : G.me?.locked ? 'Elin' : 'Masanın eli'}: ${x.cards.map(cardName).join(', ')}. Toplam ${sum}${text && two ? `, ${text}` : ''}`);
  });
}

const layAll = (opts) => dealer.layCards(V, opts);
const paintCards = () => { paintHouse(); paintHands(); };

/* ------------------------------ Bahis alanları ------------------------------ */
const chipTone = (v) => `is-c${v >= 25000 ? 7 : v >= 5000 ? 6 : v >= 1000 ? 5 : v >= 500 ? 3 : v >= 100 ? 2 : v >= 50 ? 4 : 1}`;

function buildSpots() {
  qs('#bjSpots').append(...SPOTS.map(({ k, name, face }) => h('button', { class: 'bj-spot', type: 'button', data: { k }, 'aria-label': name, on: { click: () => addBet(k) } },
    h('span', { class: 'bj-spot-face' }, face.map((t) => h('b', {}, t))), h('span', { class: 'bj-stack', hidden: true }), h('span', { class: 'bj-win', hidden: true }))));
}

function paintSpots() {
  const open = phase() === 'bet' && loggedIn(); const me = G.me;
  const shown = me?.locked ? me.bets : bets;
  for (const el of qsa('.bj-spot')) {
    const { k } = el.dataset; const v = shown[k] || 0;
    const [, stack, win] = el.children;
    const side = me?.side?.[k];
    const main = k === 'main' && me?.locked;
    const amount = main && me.hands.length ? me.hands.reduce((s, x) => s + x.bet, 0) : v;
    const paid = main ? (me.over ? me.hands.reduce((s, x) => s + x.payout, 0) : 0) : side?.payout || 0;
    const back = side?.hit === 'back' || (main && me.over && me.hands.every((x) => x.outcome === 'push')); // bahis geri verildi
    const settled = main ? me.over : !!side;
    stack.hidden = !v;
    const label = fmtShort(amount);
    if (v) { stack.className = `bj-stack cchip ${chipTone(amount)} ${label.length > 4 ? 'is-long' : ''}`.trim(); if (stack.dataset.v !== String(amount)) { stack.dataset.v = String(amount); stack.replaceChildren(h('span', {}, label)); if (open) bump(stack); } } else stack.dataset.v = '';
    win.hidden = !paid; setText(win, back ? 'İade' : paid ? `+${paid >= 100000 ? fmtShort(paid) : fmtNum(paid)}` : '');
    win.classList.toggle('is-back', back);
    el.hidden = k !== 'main' && !limits().sides;
    el.classList.toggle('is-open', open && (k === 'main' || bets.main > 0));
    el.classList.toggle('is-set', v > 0);
    el.classList.toggle('is-won', settled && v > 0 && paid > 0 && !back);
    el.classList.toggle('is-lost', !!settled && v > 0 && !paid);
    el.disabled = !open;
    el.setAttribute('aria-label', `${SPOTS.find((s) => s.k === k).name}${v ? `: ${fmtNum(amount)} MC` : ''}${back ? ', iade edildi' : paid ? `, ${fmtNum(paid)} MC ödendi` : ''}`);
  }
}
const bump = (el) => { if (!prefersReducedMotion()) el.animate([{ transform: 'translateY(-26px) scale(.7)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(.3, 1.4, .5, 1)' }); };

/** Yeni bahisler ekrana hemen, sunucuya kısa bir bekleyişle gider: art arda konan pullar tek istek olur. */
function setBets(next, keep = true) {
  if (keep) undo = [...undo, bets].slice(-40);
  bets = next;
  paintBets();
  clearTimeout(sendTimer);
  sendTimer = setTimeout(sendBets, 160);
}
async function sendBets() {
  const mine = ++sendSeq; const round = G.t.roundId; const body = { ...bets };
  const res = await request('bj:bets', body);
  if (mine !== sendSeq || round !== G.t.roundId) return;
  if (res.ok) { thank(body); saved = body; return; }
  bets = { ...saved }; undo = [];
  if (res.error === 'INSUFFICIENT_BALANCE') auto = 0;
  toast({ title: 'Bahis alınamadı', body: res.message, tone: 'error' });
  paintBets();
}

/** Krupiye, eldeki ilk bahse ve ilk yan bahse ara sıra teşekkür eder; büyük bahsi hep karşılar. */
function thank(body) {
  const side = total(body) > body.main && total(saved) === saved.main; const big = body.main >= 10000 && saved.main < 10000;
  if (!body.main || leftMs() < 3500 || !(big || side || !saved.main)) return;
  if (big || chance(thanked ? 0.25 : 0.55)) { thanked = true; dealer.act('say', big ? 'bigBet' : side ? 'sideOk' : 'betOk', { level: 0 }); }
}

/** Bahis uyarısı: yenisi eskisinin yerini alır, masanın üstünde birikmez. */
function warn(title, body = '', tone = 'info') {
  const key = title + body;
  if (hint.key !== key) hint.api?.close();
  hint = { key, api: toast({ title, body, tone, timeout: 2800 }) };
}

function addBet(k) {
  if (phase() !== 'bet' || !loggedIn()) return;
  if (k !== 'main' && !bets.main) { warn('Önce ana bahsini koy', 'Yan bahisler ana bahisle birlikte oynanır.'); return; }
  const [min, max] = [minOf(k), maxOf(k)]; const name = SPOTS.find((s) => s.k === k).name;
  if (bets[k] >= max) { warn(`${name}: üst sınır`, `Bu alana en çok ${fmtNum(max)} MC konabilir.`); return; }
  const next = Math.min(max, bets[k] + Math.min(chip, balance()));
  if (next < min) { if (balance() + bets[k] < min) warn('Bakiyen bu bahse yetmiyor', '', 'error'); else warn(`${name}: en az ${fmtNum(min)} MC`, 'Daha büyük bir pul seç.'); return; }
  if (next === bets[k]) { warn('Bakiyen bu bahse yetmiyor', '', 'error'); return; }
  if (next < bets[k] + chip && next === max) warn(`${name}: üst sınır`, `Bahsin ${fmtNum(max)} MC oldu.`);
  sound.play('bet');
  setBets({ ...bets, [k]: next });
}
function undoBet() { const prev = undo.pop(); if (!prev) return; sound.play('click'); setBets(prev, false); }
function clearBets() { if (!total(bets)) return; sound.play('click'); setBets(blank()); }
/** Bahisleri sınırlara uydurur; toplam bakiyeyi aşıyorsa null. */
function fitted(from, times = 1) {
  const next = blank();
  for (const k of KEYS) { const v = Math.min(maxOf(k), (from[k] || 0) * times); next[k] = v >= minOf(k) ? v : 0; }
  return next.main && total(next) <= (state.profile?.balance || 0) ? next : null;
}
function doubleBets() {
  const next = fitted(bets, 2);
  if (!next) { warn('Bakiyen bahsi ikiye katlamaya yetmiyor', '', 'error'); return; }
  sound.play('bet'); setBets(next);
}
function repeatBets(quiet = false) {
  if (phase() !== 'bet' || !last || !loggedIn()) return;
  const next = fitted(last);
  if (next) { if (!quiet) sound.play('bet'); setBets(next); return; }
  auto = 0;
  toast({ title: 'Son bahsin tekrarlanamadı', body: last.main < limits().minBet ? `Ana bahis en az ${fmtNum(limits().minBet)} MC.` : 'Bakiyen bu bahse yetmiyor.', tone: 'error' });
  paintBar();
}
/** Oto bahis: sayfa arka plandayken bahis konmaz. */
const autoBet = () => { if (auto && !document.hidden && phase() === 'bet' && !total(bets) && leftMs() > 1500) repeatBets(true); };
function setAuto(n) {
  auto = n; sound.play('click');
  autoBet();
  toast(n ? { title: n === Infinity ? 'Oto bahis açık' : `Oto bahis: ${n} el`, body: 'Kapatmak için aynı düğmeye dokun.' } : { title: 'Oto bahis kapandı' });
  paintBar();
}
/** Oto bahsin kaç el süreceği seçilir; masadaki bahis ilk el sayılır. Açıkken aynı düğme kapatır. */
function toggleAuto() {
  if (auto) { setAuto(0); return; }
  const per = total(bets) || total(last);
  openMenu(bar.auto, [
    { node: h('div', { class: 'bj-auto' }, h('strong', {}, 'Oto bahis kaç el sürsün?'), h('small', {}, `Her elde ${fmtNum(per)} MC konur, kararları sen verirsin.`)) },
    ...AUTO_ROUNDS.map((n) => ({ icon: 'refresh-cw', label: `${n} el`, onClick: () => setAuto(n) })),
    { icon: 'play', label: 'Ben durdurana kadar', onClick: () => setAuto(Infinity) }
  ]);
}

/* ------------------------------ Alt bölüm: pullar, kararlar, düğmeler ------------------------------ */
function chipsView() {
  const { sideMin, minBet, maxBet, sides } = limits();
  const list = CHIPS.filter((v) => v >= (sides ? sideMin : minBet) && v <= maxBet);
  if (!list.includes(chip)) chip = list.findLast((v) => v < chip) || list[0];
  return h('div', { class: 'bj-chips', role: 'group', 'aria-label': 'Pul seç' }, list.map((v) => h('button', { class: `cchip ${chipTone(v)}`, type: 'button', 'aria-pressed': String(v === chip), 'aria-label': `${fmtNum(v)} MC pul`, on: { click: () => { chip = v; sound.play('click'); savePrefs(); paintTray(true); } } }, h('span', {}, fmtShort(v)))));
}

function movesView(i) {
  const x = G.me.hands[i];
  return h('div', { class: 'bj-moves', role: 'group', 'aria-label': G.me.hands.length > 1 ? `${i + 1}. el için kararın` : 'Kararın' }, MOVES.map((m) => {
    const can = x.options.includes(m.k); const cost = m.k === 'double' || m.k === 'split';
    return h('button', { class: `bj-move is-${m.k}`, type: 'button', disabled: !can || busy || (cost && balance() < x.bet), on: { click: () => decide(i, m.k) } }, moveIcon(m.k), h('b', {}, m.label), cost && can ? h('small', {}, `+${fmtShort(x.bet)}`) : null);
  }));
}

function insureView() {
  const cost = Math.floor(G.me.bets.main / 2);
  const answer = async (yes) => {
    busy = true; paintTray(true); dealer.hush();
    const res = await request('bj:insure', { yes });
    busy = false;
    if (res.ok) { sound.play('bet'); applyMe(res.me); if (G.t.waiting) dealer.act('say', yes ? 'insOk' : 'insNo', { level: 0 }); } else { toast({ title: 'Sigorta alınamadı', body: res.message, tone: 'error' }); paintTray(true); }
  };
  return h('div', { class: 'bj-moves is-insure' },
    h('button', { class: 'bj-move is-hit', type: 'button', disabled: busy || balance() < cost, on: { click: () => answer(true) } }, icon('shield-check'), h('b', {}, 'Sigorta al'), h('small', {}, `${fmtNum(cost)} MC`)),
    h('button', { class: 'bj-move is-stand', type: 'button', disabled: busy, on: { click: () => answer(false) } }, icon('x'), h('b', {}, 'İstemiyorum')));
}

/** Bahis dışındaki anlarda son ellerin krupiye toplamları görünür. */
function historyView() {
  const list = G.t?.history || [];
  if (!list.length) return null;
  return h('div', { class: 'bj-past', role: 'group', 'aria-label': 'Son ellerde krupiye' }, h('small', {}, 'Son eller'), list.slice(0, 12).map((r) => h('span', { class: `bj-past-i ${r.natural ? 'is-bj' : r.dealer > 21 ? 'is-bust' : ''}`.trim(), title: `Krupiye ${r.natural ? 'BlackJack' : r.dealer}` }, r.natural ? 'BJ' : String(r.dealer))));
}

/** El bitince kazananlar geçer; tek başına oynarken sonucu zaten kendi elinde görürsün. */
const winners = () => (['result', 'collect'].includes(phase()) ? G.players.filter((p) => p.state === 'win') : []);
function winnersView(list) {
  const row = () => list.slice(0, 20).map((p) => h('span', { class: p.uid === state.profile?.uid ? 'is-mine' : '' }, p.username, h('b', {}, `+${fmtNum(p.payout)}`)));
  const strip = h('div', { class: 'bj-wins-row' }, h('div', {}, row()));
  requestAnimationFrame(() => { // satıra sığmıyorsa kayarak geçer
    if (strip.scrollWidth <= strip.clientWidth) return;
    strip.classList.add('is-long'); strip.firstElementChild.append(...row());
  });
  return h('div', { class: 'bj-wins', role: 'group', 'aria-label': 'Bu elin kazananları' },
    h('small', {}, icon('crown'), `${fmtNum(G.t.tally?.win || list.length)} kazanan`, h('b', {}, `${fmtNum(list.reduce((s, p) => s + p.payout, 0))} MC`)), strip);
}

let trayKey = '';
function paintTray(force = false) {
  const at = askedHand(); const p = phase(); const wins = winners();
  const mode = p === 'bet' && loggedIn() ? 'chips' : at >= 0 ? `move${at}` : p === 'insure' && G.me?.askInsurance ? 'insure' : wins.some((x) => x.uid !== state.profile?.uid) ? 'wins' : 'past';
  const detail = mode === 'past' ? G.t?.history[0]?.at : mode === 'wins' ? wins.length : mode === 'chips' ? JSON.stringify(limits()) : balance();
  const key = `${mode}|${G.t?.roundId}|${G.t?.step}|${detail}`;
  if (!force && key === trayKey) return;
  trayKey = key;
  replace(qs('#bjTray'), mode === 'chips' ? chipsView() : mode === 'insure' ? insureView() : at >= 0 ? movesView(at) : mode === 'wins' ? winnersView(wins) : historyView());
  qs('#bjTray').dataset.mode = mode.replace(/\d/, '');
}

const bar = {};
function buildBar() {
  const btn = (key, ic, label, fn) => { bar[key] = h('button', { class: `bj-btn is-${key}`, type: 'button', on: { click: fn } }, typeof ic === 'string' ? icon(ic) : ic, h('span', {}, label)); return bar[key]; };
  const menu = btn('menu', 'menu', 'Menü', () => openMenu(menu, [
    { icon: 'users', label: 'Masadakiler', onClick: () => openPanel('players') },
    { icon: 'banknote', label: 'Ödemeler ve limitler', onClick: () => openPanel('pays') },
    ...commonMenu('blackjack', rules),
    'sep',
    { icon: 'house', label: 'Ana sayfa', onClick: () => { location.href = '/'; } }
  ]));
  menu.append(h('span', { class: 'dot gbar-dot', hidden: true }));
  menu.setAttribute('aria-haspopup', 'menu'); menu.setAttribute('aria-expanded', 'false');
  qs('#bjBar').append(
    btn('auto', 'refresh-cw', 'Oto', toggleAuto), btn('repeat', 'rotate-ccw', 'Son bahis', () => repeatBets()),
    btn('undo', 'undo-2', 'Geri al', undoBet), btn('clear', 'x', 'Temizle', clearBets), btn('double', h('i', {}, '2x'), 'Katla', doubleBets), menu);
}
function paintBar() {
  const open = phase() === 'bet' && loggedIn(); const any = total(bets) > 0;
  qs('#bjBar').classList.toggle('is-open', open);
  bar.auto.setAttribute('aria-pressed', String(auto > 0)); bar.auto.disabled = !auto && !last && !bets.main;
  setText(bar.auto.lastElementChild, !auto ? 'Oto' : auto === Infinity ? 'Açık' : `${auto} el`);
  bar.auto.setAttribute('aria-label', !auto ? 'Oto bahis' : `Oto bahis açık${auto === Infinity ? '' : `, ${auto} el kaldı`}`);
  bar.repeat.disabled = !open || !last || any;
  bar.undo.disabled = !open || !undo.length;
  bar.clear.disabled = !open || !any; bar.double.disabled = !open || !any;
}

function paintFoot() {
  setText(qs('#bjBalance'), state.profile ? `${fmtNum(balance())} MC` : '…');
  setText(qs('#bjStaked'), `${fmtNum(G.me?.locked ? G.me.staked : total(bets))} MC`);
}
function paintBets() { paintSpots(); paintBar(); paintFoot(); paintTray(); paintState(); }

/* ------------------------------ Durum satırı ve süre ------------------------------ */
/** Bahis süresindeki sohbet: masanın kalabalığına ve bahsine göre. */
function chatLine() {
  if (!total(bets)) return !G.t.playersCount ? 'alone' : chance(0.5) ? 'watch' : 'chat';
  return G.t.playersCount >= 5 && chance(0.4) ? 'chatFull' : 'chat';
}
function stateText() {
  const p = phase(); const me = G.me; const mine = !!me?.locked;
  if (p === 'offline') return 'Bağlantı bekleniyor';
  if (p === 'idle') return 'Masa hazırlanıyor';
  if (p === 'paused') return 'Masa kısa bir süre için kapalı';
  if (p === 'bet') return total(bets) ? 'Bahsin masada' : 'Bahislerinizi yapın';
  if (p === 'close') return 'Bahisler kapandı';
  if (!mine) return 'Sonraki oyunu bekleyin';
  if (p === 'deal') return 'Kartlar dağıtılıyor';
  if (p === 'insure') return me.askInsurance ? 'Sigorta ister misin?' : 'Diğer oyuncular bekleniyor';
  if (p === 'peek') return 'Krupiye kartına bakıyor';
  if (p === 'decide' || p === 'draw') {
    const at = turnHand(); const two = me.hands.length > 1;
    if (at < 0) return 'Diğer oyuncular oynuyor';
    if (askedHand() < 0) return p === 'draw' ? (two ? `${at + 1}. ele kart geliyor` : 'Kart geliyor') : 'Diğer oyuncular bekleniyor';
    return two ? `${at + 1}. el için kararını ver` : 'Kararını ver';
  }
  if (p === 'dealer') return 'Sıra krupiyede';
  if (p === 'result') return verdict(me).title;
  return 'Sonraki el hazırlanıyor';
}
function paintState() {
  setText(qs('#bjStateText'), stateText());
  const el = qs('#bj'); el.dataset.phase = phase();
  el.classList.toggle('is-mine', !!G.me?.locked);
  qs('#bjState').classList.toggle('is-call', phase() === 'bet' || askedHand() >= 0 || (phase() === 'insure' && !!G.me?.askInsurance));
  qs('#bjRing').hidden = !(phase() === 'bet' || (G.me?.locked && ['decide', 'insure'].includes(phase())));
  tick();
}

/** Süre halkası saniyede on kez, bütün ekranı yeniden çizmeden yenilenir. */
function tick() {
  if (qs('#bjRing').hidden) return;
  const left = leftMs(); const sec = Math.ceil(left / 1000);
  const ring = qs('#bjRing');
  ring.style.setProperty('--p', (left / Math.max(1, G.t.durMs)).toFixed(3));
  setText(ring.firstElementChild, String(sec));
  ring.dataset.low = String(sec <= 3 ? 2 : sec <= 6 ? 1 : 0);
  const p = phase();
  if (sec === beep) return;
  beep = sec;
  if (document.hidden) return;
  const asked = askedHand() >= 0;
  if (p === 'bet' && sec === 5) dealer.act('say', 'last');
  else if (p === 'bet' && chatAt && sec === chatAt) dealer.act('say', chatLine(), { level: 0 });
  else if (asked && sec === 4) dealer.act('say', 'hurry');
  if (sec >= 1 && sec <= 3 && (asked || G.me?.askInsurance)) sound.play('count');
}

/** Masadaki kararların dağılımı, el bitince kazanan ve kaybeden sayısı. Tek oyuncuyken kendi elinden farkı yoktur, görünmez. */
function paintPoll() {
  const box = qs('#bjPoll'); const p = phase();
  const { poll, tally } = G.t || {};
  const rows = poll && ['draw', 'dealer'].includes(p) ? MOVES.map((m) => [m.k, m.label, poll[m.k], moveIcon(m.k)])
    : tally && ['result', 'collect'].includes(p) ? [['win', 'Kazanan', tally.win, icon('crown')], ['push', 'Berabere', tally.push, icon('handshake')], ['loss', 'Kaybeden', tally.loss, icon('x')]] : [];
  const sum = rows.reduce((s, r) => s + r[2], 0);
  box.hidden = sum < 2;
  if (box.hidden) return;
  const list = rows.filter((r) => r[2]).sort((a, b) => b[2] - a[2]);
  replace(box, list.map(([k, label, n, ic]) => h('span', { class: `is-${k}`, title: label }, h('b', {}, poll && !tally ? `%${Math.round((n / sum) * 100)}` : fmtNum(n)), ic)));
}

function paintTop() {
  const { minBet, maxBet } = limits(); const t = G.t;
  setText(qs('#bjLimits'), `${fmtNum(minBet)} – ${fmtNum(maxBet)} MC`);
  setText(qs('#bjId'), `${t?.no ? `El ${fmtNum(t.no)} · ` : ''}${clock(serverNow())}`);
  qs('#bjLive').classList.toggle('is-off', !G.online || ['idle', 'paused'].includes(phase()));
  setText(qs('#bjCount'), fmtNum(t?.playersCount || 0));
  const wait = qs('#bjWait'); const n = ['decide', 'insure'].includes(phase()) ? t.waiting : 0;
  wait.hidden = !n; setText(wait.lastElementChild, String(n));
  qs('#bjCrowd').setAttribute('aria-label', `Masada ${t?.playersCount || 0} oyuncu${n ? `, ${n} kişi karar veriyor` : ''}. Masa panelini aç`);
}

function paintAll() { paintTop(); paintPoll(); paintCards(); paintBets(); paintPanel(); }

/* ------------------------------ Masa paneli: oyuncular, ellerin, ödemeler ------------------------------ */
const STATE_ICON = { bet: 'coins', think: 'hourglass', play: 'cards-f', win: 'trending-up', push: 'handshake', loss: 'minus' };
const STATE_TEXT = { bet: 'Bahis yaptı', think: 'Karar veriyor', play: 'Oyunda', win: 'Kazandı', push: 'Berabere', loss: 'Kaybetti' };
const rows = new Map();
function playersView(body) {
  const me = state.profile?.uid;
  if (!G.players.length) { rows.clear(); body.replaceChildren(h('div', { class: 'empty' }, icon('users'), h('strong', {}, 'Masada henüz bahis yok'), h('span', {}, phase() === 'bet' ? 'İlk bahsi sen yap.' : 'Bahis yapan oyuncular burada görünür.'))); return; }
  let list = body.querySelector('.bj-rows');
  if (!list) { rows.clear(); list = h('div', { class: 'bj-rows' }); body.replaceChildren(list); }
  const order = [...G.players].sort((a, b) => (b.uid === me) - (a.uid === me));
  const seen = new Set(order.map((p) => p.uid));
  for (const [uid, r] of rows) if (!seen.has(uid)) { r.remove(); rows.delete(uid); }
  order.forEach((p, i) => {
    let r = rows.get(p.uid);
    if (!r) { r = h('div', { class: `bj-row ${p.uid === me ? 'is-mine' : ''}`.trim() }, avatar({ avatar: p.avatar, frame: p.frame, size: 32 }), h('span', { class: 'bj-row-who' }, h('strong', {}, p.username), h('small', {})), h('span', { class: 'bj-row-sum' }, h('b', {}), h('small', {}, 'MC'))); rows.set(p.uid, r); }
    if (r.dataset.state !== p.state) { r.dataset.state = p.state; replace(r.children[1].lastElementChild, icon(STATE_ICON[p.state]), STATE_TEXT[p.state]); }
    setText(r.children[2].firstElementChild, p.state === 'win' || p.state === 'push' ? `+${fmtNum(p.payout)}` : fmtNum(p.amount));
    if (list.children[i] !== r) list.insertBefore(r, list.children[i] || null);
  });
}
function mineView() {
  if (!session.items.length) return h('div', { class: 'empty' }, icon('cards-f'), h('strong', {}, 'Bu oturumda el oynamadın'), h('span', {}, 'Oynadığın eller ve sonuçları burada listelenir.'));
  return [
    h('div', { class: `bj-net ${session.net > 0 ? 'is-win' : session.net < 0 ? 'is-loss' : ''}`.trim() }, h('span', {}, 'Bu oturumdaki sonucun'), h('b', {}, `${signed(session.net)} MC`)),
    ...session.items.map((x) => h('div', { class: `bj-log ${x.net > 0 ? 'is-win' : x.net < 0 ? 'is-loss' : ''}`.trim() },
      h('span', { class: 'bj-log-hands' }, x.hands.map((cards) => miniCards(cards)), h('small', {}, `Krupiye ${x.dealer}`)), h('b', {}, `${signed(x.net)} MC`)))
  ];
}
function buildPanel() {
  const tab = (k, label) => h('button', { class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(k === panelTab), data: { tab: k }, on: { click: () => { panelTab = k; paintPanel(true); } } }, label);
  panel = h('div', { class: 'bj-panel' }, h('div', { class: 'tabs', role: 'tablist' }, tab('players', 'Masadakiler'), tab('mine', 'Ellerim'), tab('pays', 'Ödemeler')), h('div', { class: 'bj-panel-body' }));
  qs('#bjSide').append(panel);
}
function paintPanel(changed = false) {
  if (!panel.offsetParent && !changed) return;
  const body = panel.lastElementChild;
  qsa('.tab', panel).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === panelTab)));
  if (panelTab === 'players') { playersView(body); return; }
  if (!changed && body.dataset.tab === panelTab) return;
  rows.clear();
  body.dataset.tab = panelTab;
  replace(body, panelTab === 'mine' ? mineView() : paysView(limits(), G.pays));
}
/** Geniş ekranda panel hep yanda durur; dar ekranda alttan açılır. */
function openPanel(tab) {
  panelTab = tab;
  if (qs('#bjSide').offsetParent) { paintPanel(true); return; }
  openModal({ title: 'Masa', className: 'bj-sheet', content: panel, onClose: () => setTimeout(() => qs('#bjSide').append(panel), 240) });
  paintPanel(true);
}

/* ------------------------------ Sonuç ------------------------------ */
function banner(title, text, cls) {
  const el = h('div', { class: `bj-pop is-${cls}` }, h('strong', {}, title), text ? h('b', {}, text) : null);
  qs('#bjBanner').replaceChildren(el);
  setTimeout(() => { if (el.isConnected) { el.classList.add('is-out'); setTimeout(() => el.remove(), 400); } }, 3400);
}

/**
 * Elin sonucu: krupiyenin sözü ana eli, ekrandaki tutar bütün ödemeleri (yan bahis ve sigorta dahil) anlatır.
 * Ana eller başa baş kapandıysa yan bahislerle birlikte kazançta olmak da kazanmak sayılır.
 */
function verdict(me) {
  const bet = me.hands.reduce((s, x) => s + x.bet, 0); const main = me.hands.reduce((s, x) => s + x.payout, 0);
  const best = me.hands.find((x) => x.outcome === 'bj' || x.outcome === 'six')?.outcome;
  if (main > bet || (main === bet && me.payout > me.staked)) return { clip: 'tebrik', line: best || (main > bet ? winLine(me) : 'side'), tone: 'win', title: best === 'bj' ? 'BlackJack!' : best ? 'Altı kart!' : 'Kazandın!' };
  if (main === bet) { const push = me.hands.every((x) => x.outcome === 'push'); return { clip: 'say', line: push ? (isNatural(V.d) ? 'bjPush' : 'push') : 'one', tone: 'push', title: push ? 'Berabere' : 'Başa baş' }; }
  const side = Object.values(me.side).some((x) => x.payout && x.hit !== 'back'); const insured = me.insurance?.payout;
  const one = me.hands.some((x) => x.payout > x.bet); // bölünen ellerden biri kazandı, öteki kaybetti
  const [line, title] = insured ? ['insWin', 'Sigorta ödendi'] : one ? ['one', 'Bir elin kazandı'] : side ? ['side', 'Yan bahis kazandı'] : main ? ['lose', 'Bir elin berabere'] : [loseLine(me), 'Bu el krupiyenin'];
  return { clip: 'kaybet', line, title, tone: me.payout > me.staked ? 'win' : me.payout ? 'push' : 'loss' };
}
function winLine(me) {
  if (me.payout >= me.staked * 6) return 'big';
  if (me.hands.length > 1 && me.hands.every((x) => x.payout > x.bet)) return 'winBoth';
  if (me.hands.some((x) => x.doubled && x.outcome === 'win') && chance(0.6)) return 'winDouble';
  return session.run >= 1 && chance(0.6) ? 'winAgain' : 'win';
}
function loseLine(me) {
  const house = count(V.d).sum;
  if (session.run <= -4 && session.run % 4 === 0) return 'rest';
  if (me.hands.length > 1) return 'loseBoth';
  if (me.hands[0].doubled && chance(0.6)) return 'loseDouble';
  return house <= 21 && me.hands.some((x) => house - count(x.at.map((i) => V.m[i])).sum === 1) && chance(0.6) ? 'near' : 'lose';
}

function showResult() {
  const me = G.me; const house = count(V.d);
  if (!me?.locked) { // izleyen için masanın kendi eli
    const cards = hands()[0]?.cards || []; const mine = count(cards).sum;
    const won = cards.length === 6 && mine <= 21; const [bj, dealerBj] = [isNatural(cards), isNatural(V.d)];
    const res = mine > 21 ? 'lose' : won ? 'tableWin' : bj !== dealerBj ? (bj ? 'tableWin' : 'lose') : house.sum > 21 || mine > house.sum ? 'tableWin' : mine === house.sum ? 'push' : 'lose';
    dealer.act(res === 'tableWin' ? 'tebrik' : res === 'push' ? 'say' : 'kaybet', res === 'push' ? 'tablePush' : res, { level: 2, max: 1.4 });
    return;
  }
  const net = me.payout - me.staked;
  const v = verdict(me);
  session.items.unshift({ hands: hands().map((x) => x.cards), dealer: isNatural(V.d) ? 'BlackJack' : house.sum > 21 ? `${house.sum}, battı` : String(house.sum), net });
  session.items.length = Math.min(session.items.length, 40);
  session.net += net;
  session.run = net > 0 ? Math.max(1, session.run + 1) : net < 0 ? Math.min(-1, session.run - 1) : session.run;
  dealer.act(v.clip, v.line, { level: 2 });
  if (me.side.bust?.payout && me.side.bust.hit !== 'back') dealer.follow('say', 'bustWin', { level: 2 });
  sound.play(net > 0 ? 'win' : v.tone === 'loss' ? 'lose' : me.payout > me.staked / 2 ? 'cashout' : 'notify');
  if (me.payout) banner(v.title, net === 0 && v.tone === 'push' ? 'Bahsin geri verildi' : `+${fmtNum(me.payout)} MC`, v.tone);
  if (net > 0) { if (me.payout >= me.staked * 2.4) celebrate(); else confetti({ el: qs('#bjHands'), count: 60, power: 0.8 }); }
}

/** Dağıtımda kazanan yan bahisler hemen gösterilir. Dönüş: krupiyenin sözü. */
function showSideWins() {
  const won = Object.entries(G.me?.side || {}).filter(([k, x]) => x.payout && k !== 'bust').sort((a, b) => b[1].payout - a[1].payout);
  if (!won.length) return '';
  const [k, { hit }] = won[0];
  banner(won.length > 1 ? 'Yan bahisler kazandı' : `${SIDE_BETS[k].name}: ${hitName(k, hit)}`, `+${fmtNum(won.reduce((s, [, x]) => s + x.payout, 0))} MC`, 'win');
  sound.play('cashout');
  return { perfect: 'ppPerfect', color: 'ppColor', mixed: 'ppMixed', one: 'c7' }[hit] || (k === 't3' ? 't3' : 'c7Two');
}

/* ------------------------------ Yayının ekrana oturması ------------------------------ */
/** Görüntü, masadaki kartlar oyuncunun elinin üstünde kalacak kadar büyür; dar ekranda yanlardan taşar. */
function fitView() {
  const view = qs('#bjView'); const plate = qs('#bjPlate');
  const w = view.clientWidth; const strip = qs('.bj-top').offsetHeight;
  const top = w >= 700 ? strip : Math.max(0, strip - 44);
  const ph = Math.min(w * 1.264, (view.clientHeight - top) / 0.95);
  const pw = ph * (2400 / 1264);
  plate.style.setProperty('--pt', `${top}px`);
  view.style.setProperty('--ph', `${Math.round(ph)}px`);
  plate.style.setProperty('--pw', `${Math.round(pw)}px`);
  plate.classList.toggle('is-framed', pw < w);
}

/* ------------------------------ Masanın adımları ------------------------------ */
/** Adımlar sırayla oynar; cihaz geride kaldıysa bekleyen kartlar hareketsiz yerine konur. */
function queue(fn) {
  const mine = epoch;
  behind += 1;
  steps = steps.then(() => (mine === epoch ? fn(behind > 1) : null)).catch((error) => console.error('[BlackJack]', error)).then(() => { behind -= 1; });
}

/** Masayı hareketsiz, sunucudaki hâliyle kurar: ilk açılış, bağlantı dönüşü, arka plandan dönüş. */
function jump(t) {
  epoch += 1;
  const clear = t.phase === 'bet' || t.phase === 'collect';
  V.d = clear ? [] : [...t.dealer];
  V.m = clear ? [] : [...t.cards];
  layAll({ jump: true });
  paintAll();
}

/** Kart dağıtılırken söylenecek söz: ikinci ele geçiş, ikiye katlama ya da dağıtımın başlangıcı. */
function dealLine(i) {
  if (!i) return chance(0.5) ? 'deal' : '';
  const at = turnHand(); const x = at < 0 ? null : G.me.hands[at];
  if (x && at === 1 && x.at.length === 2 && x.at[1] === i) return 'second';
  return G.me?.locked && G.me.hands.some((y) => y.doubled && y.at.at(-1) === i) ? 'double' : '';
}

/** Krupiye bir kart dağıtır; kart masaya değince ekrandaki ele de eklenir. İlk kartlardan sonra elin toplamı söylenir. */
async function dealCard(t, late) {
  const { house, i } = t.beat; const clip = house ? 'kartK' : 'kartO';
  const seen = !late && await dealer.act(clip, house ? (i > 1 && chance(0.35) ? 'draw' : '') : dealLine(i), { level: i && !house ? 1 : 0, max: 1.3 });
  if (seen) await dealer.reach(clip);
  if (house) V.d = t.dealer.slice(0, i + 1); else V.m = t.cards.slice(0, i + 1);
  layAll({ shoe: !seen });
  sound.play('card');
  paintCards();
  if (i < 2) return;
  if (house) { callTotal(V.d, { house }); return; }
  const list = hands(); const mine = list.find((x) => x.at.at(-1) === i);
  if (mine) callTotal(mine.cards, { cut: list.length > 1 });
}

/** Karar sorusu: oynanan ele göre. Oyuncuya soru yoksa boş döner, izleyene masanın sorusu sorulur. */
function question(t) {
  if (!G.me?.locked) return t.step ? 'more' : 'ask';
  const at = askedHand();
  if (at < 0) return '';
  const x = G.me.hands[at];
  if (x.at.length === 5) return 'five';
  if (G.me.hands.length > 1) return x.at.length > 2 ? 'more' : at ? 'secondAsk' : 'first';
  return t.step ? 'more' : x.options.includes('split') && chance(0.6) ? 'pair' : 'ask';
}

const STEPS = {
  open() {
    Object.assign(V, { d: [], m: [] });
    layAll({ jump: true }); paintCards();
    dealer.act('ac', 'open'); dealer.prepare('kapa');
    setTimeout(autoBet, 500);
  },
  close() { dealer.act('kapa', 'close'); dealer.prepare('kartO'); dealer.prepare('kartK'); },
  card: dealCard,
  dealt(t) {
    dealer.act('say', totalLine(V.m), { level: 2, max: 1.7 });
    const side = showSideWins();
    if (side) dealer.follow('tebrik', side, { level: 2 }); else dealer.follow('say', `u${count(t.dealer).sum}`);
    dealer.prepare('sor');
  },
  insure() { dealer.follow('sor', 'ins'); },
  async peek() { if (await dealer.act('bak', 'peek', { max: 1.5 })) dealer.peekCard(); },
  decide(t) {
    if (!t.step && t.dealer[0][0] === 'A') dealer.follow('say', G.me?.insurance ? 'insLost' : 'nobj');
    const line = question(t);
    if (line) dealer.follow('sor', line); else if (chance(0.4)) dealer.follow('say', 'wait', { level: 0 });
    dealer.prepare('kartO'); dealer.prepare('cevir');
  },
  split() {
    paintHands();
    if (!(G.me?.hands.length > 1 && G.me.hands[0].at.length === 1)) return;
    sound.play('card');
    dealer.act('say', V.m[0][0] === 'A' ? 'aces' : 'split', { max: 1.4 });
  },
  /** Kart indikten sonra ödemesi yükselen Crazy 7. */
  drawn() {
    const hit = G.me?.side?.c7?.hit || '';
    if (hit === sevens || !hit.startsWith('three')) return;
    sevens = hit;
    banner(`Crazy 7: ${hitName('c7', hit)}`, `+${fmtNum(G.me.side.c7.payout)} MC`, 'win'); celebrate(); sound.play('win');
    dealer.act('tebrik', 'c7Three', { level: 2 });
  },
  async reveal(t) {
    if (await dealer.act('cevir', chance(0.6) ? 'reveal' : '', { max: 1.2 })) await dealer.reach('cevir');
    V.d = [...t.dealer]; layAll(); sound.play('card'); paintCards();
    callTotal(V.d, { house: true });
    dealer.prepare('kartK');
  },
  result() { showResult(); dealer.prepare('topla'); },
  async collect() {
    await dealer.act('topla', chance(0.45) ? 'next' : '', { level: 0 });
    dealer.sweepCards(); dealer.prepare('ac');
    Object.assign(V, { d: [], m: [] });
    qs('#bjHands').classList.add('is-out'); qs('#bjHouse').classList.add('is-out');
    setTimeout(() => { if (!V.m.length) paintCards(); qs('#bjHands').classList.remove('is-out'); qs('#bjHouse').classList.remove('is-out'); }, 700);
  }
};

function onTable(t) {
  const before = G.t; G.t = t;
  if (t.phase === 'bet' && before?.roundId !== t.roundId) { bets = blank(); saved = blank(); undo = []; thanked = false; sevens = ''; chatAt = chance(0.45) ? 8 : 0; G.players = []; G.me = null; }
  if (t.phase === 'close' && before?.phase === 'bet' && total(saved)) {
    last = { ...saved }; savePrefs();
    if (auto) { auto -= 1; if (!auto) toast({ title: 'Oto bahis bitti', body: 'Seçtiğin son eldesin.' }); }
  }
  if (t.phase === 'paused' || t.phase === 'idle') { bets = blank(); saved = blank(); G.me = null; G.players = []; }
  setInGame(playing());
  paintTop(); paintPoll(); paintHands(); paintBets();
  if (!t.beat || document.hidden) { jump(t); return; }
  const run = STEPS[t.beat.type];
  if (run) queue(() => run(t));
}

function applyMe(me) {
  if (me.roundId !== G.t.roundId || me.seq < (G.me?.seq || 0)) return; // geç kalmış yanıt
  G.me = me;
  if (!me.locked && phase() !== 'bet' && total(bets)) { bets = blank(); saved = blank(); }
  setInGame(me.locked && !me.over);
  paintHands(); paintTop(); paintBets();
}

async function decide(i, move) {
  if (busy) return;
  busy = true; paintTray(true); sound.play('click'); dealer.hush();
  const res = await request('bj:act', { roundId: G.t.roundId, step: G.t.step, hand: i, move });
  busy = false;
  if (res.ok) { applyMe(res.me); if (G.t.waiting && move !== 'split') dealer.act('say', move, { level: 0 }); }
  else toast({ title: 'Kararın alınamadı', body: res.message, tone: 'error' });
  paintTray(true); paintState();
}

/* ------------------------------ Sunucu ------------------------------ */
let subRetry = 0;
/** Sunucu yenilendi, sayfa eski kaldı: taze dosyalar gelene kadar en çok dakikada bir yenilenir. */
function renew() {
  const at = Number(sessionStorage.getItem('pm_renew')) || 0;
  if (Date.now() - at < 60000) return;
  sessionStorage.setItem('pm_renew', String(Date.now()));
  location.reload();
}
async function subscribe() {
  clearTimeout(subRetry);
  const res = await request('bj:subscribe', { v: PROTOCOL });
  if (!res.table?.cards) { subRetry = setTimeout(subscribe, 4000); if (res.error === 'OUTDATED') renew(); return; } // hata ya da henüz yenilenmemiş sunucu
  // Yarım bırakılan elin numarasına varıldıysa el sonuçlanmıştır; varılmadıysa sunucu yeniden başlamış, bahis iade edilmiştir
  const left = G.me?.locked && !G.me.over && G.me.roundId !== res.table.roundId ? G.t.no : 0;
  const missed = left && res.table.history[0]?.no >= left;
  G.online = true; G.pays = res.pays; G.t = res.table; G.me = res.me; G.players = res.players.players;
  bets = { ...blank(), ...res.me?.bets }; saved = { ...bets }; undo = [];
  setInGame(playing());
  jump(res.table); paintPanel(true);
  if (missed) toast({ title: 'Elin sen yokken bitti', body: 'Karar vermediysen kalmış sayıldın. Kazancın varsa bakiyene eklendi.', tone: 'info' });
  introDone('state');
}

function wireSocket() {
  onStatus((s) => {
    if (s === 'online') { subscribe(); return; }
    if (!G.online) return;
    G.online = false; paintTop(); paintBets();
  });
  onSocket('bj:table', (t) => { if (G.online) onTable(t); });
  onSocket('bj:me', (me) => { if (G.online) applyMe(me); });
  onSocket('bj:players', (d) => {
    if (!G.t || d.roundId !== G.t.roundId) return;
    G.players = d.players; Object.assign(G.t, { playersCount: d.playersCount, staked: d.staked });
    paintTop(); paintTray(); paintPanel();
  });
  onSocket('bj:waiting', (d) => { if (G.t?.roundId === d.roundId) { G.t.waiting = d.waiting; paintTop(); } });
  onSocket('bj:notice', (d) => toast({ title: d.text, tone: d.tone }));
}

async function main() {
  buildSpots(); buildBar(); buildPanel();
  new ResizeObserver(fitView).observe(qs('#bjView'));
  qs('#bjCrowd').addEventListener('click', () => openPanel('players'));
  paintTop(); paintBets(); paintDots();
  setInterval(tick, 100);
  setInterval(paintTop, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && G.t) { jump(G.t); autoBet(); } });
  const art = dealer.load(caption);
  wireSocket();
  on('balance', () => { paintFoot(); paintTray(); });
  on('unread', paintDots);
  // Ses ilk dokunuşta açılır; tarayıcı daha önce izin vermez
  const unmute = qs('#bjUnmute');
  const heard = () => { unmute.hidden = true; window.removeEventListener('pointerup', heard, true); };
  if (sound.enabled && !navigator.userActivation?.hasBeenActive) { unmute.hidden = false; window.addEventListener('pointerup', heard, true); }
  afterIntro(greet);
  await initGame({ page: 'blackjack', rules, art, onReady: () => { paintAll(); if (G.online) subscribe(); } });
}

main().catch((error) => console.error('[BlackJack] başlatılamadı', error));
