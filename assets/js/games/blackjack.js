/* ONE BlackJack istemcisi: canlı krupiyeli tek masa. Masayı sunucu yönetir; burada her adım krupiyenin hareketi,
   masadaki kartlar ve oyuncunun kendi eliyle gösterilir. Kart ekrana, krupiyenin elinden masaya değdiği an çıkar. */
import { h, icon, qs, qsa, replace, fmtNum, fmtShort, clock, setText, prefersReducedMotion } from '../core/dom.js?v=9';
import { state, on, setInGame } from '../core/store.js?v=9';
import { onSocket, onStatus, request } from '../core/socket.js?v=9';
import { serverNow } from '../core/config.js?v=9';
import { toast, avatar, openModal, openMenu } from '../core/ui.js?v=9';
import { sound } from '../core/sound.js?v=9';
import { celebrate, confetti } from '../core/fx.js?v=9';
import { introDone, afterIntro } from './intro.js?v=9';
import { initGame, commonMenu, paintDots } from './shell.js?v=9';
import { cardEl, backEl, cardName } from './cards.js?v=9';
import { dealer } from './dealer.js?v=9';

const SPOTS = [
  { k: 'bust', name: 'Bust Bonus', face: ['BUST', 'BONUS'] },
  { k: 't3', name: '21+3', face: ['21+3'] },
  { k: 'main', name: 'Ana bahis', face: ['BAHİS'] },
  { k: 'pp', name: 'Perfect Pairs', face: ['PERFECT', 'PAIRS'] },
  { k: 'c7', name: 'Crazy 7', face: ['CRAZY', '7'] }
];
const KEYS = SPOTS.map((s) => s.k);
const PAYS = {
  pp: ['Perfect Pairs', 'Senin ilk iki kartın', { perfect: 'Aynı kart, aynı tür', color: 'Aynı renkten çift', mixed: 'Karışık çift' }],
  t3: ['21+3', 'İlk iki kartın ve krupiyenin açık kartı', { suitedTrips: 'Aynı türden üçlü', straightFlush: 'Aynı türden sıralı', trips: 'Üçlü', straight: 'Sıralı', flush: 'Aynı tür' }],
  c7: ['Crazy 7', 'Aynı üç karttaki yediler', { threeSuited: 'Aynı türden üç yedili', three: 'Üç yedili', twoSuited: 'Aynı türden iki yedili', two: 'İki yedili', one: 'Bir yedili' }],
  bust: ['Bust Bonus', 'Krupiyenin battığı kart sayısı', { 8: '8 ve üstü kart', 7: '7 kart', 6: '6 kart', 5: '5 kart', 4: '4 kart', 3: '3 kart' }]
};
const MOVES = [
  { k: 'double', label: 'İkiye katla', icon: 'coins' },
  { k: 'hit', label: 'Kart', icon: 'plus' },
  { k: 'stand', label: 'Kal', icon: 'hand' },
  { k: 'split', label: 'Böl', icon: 'split' }
];
const MOVE_TAG = { hit: 'Kart istedin', stand: 'Kaldın', double: 'İkiye katladın', split: 'Böldün' };
const OUTCOME = { win: 'Kazandı', lose: 'Kaybetti', push: 'Berabere', bust: 'Battı', bj: 'BlackJack', six: 'Altı kart' };
const CHIPS = [10, 50, 100, 500, 1000, 5000];
const PREFS = 'pm_blackjack';

const blank = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
const total = (b) => KEYS.reduce((s, k) => s + (b?.[k] || 0), 0);
const G = { online: false, t: null, me: null, players: [], pays: null };
/** Masaya inmiş kartlar: krupiye (d), ortak el (m) ve bölünen eller (a, b). */
const V = { d: [], m: [], a: null, b: null };
const session = { items: [], net: 0 };
let bets = blank(); let saved = blank(); let undo = []; let chip = 100; let last = null; let auto = false;
let sendTimer = 0; let sendSeq = 0; let busy = false; let panelTab = 'players'; let calledLast = false; let beep = 0;
let steps = Promise.resolve(); let epoch = 0; let behind = 0;
let panel;

try { const p = JSON.parse(localStorage.getItem(PREFS) || '{}'); if (CHIPS.includes(p.chip)) chip = p.chip; if (p.last?.main) last = { ...blank(), ...p.last }; } catch (_) { /* yoksay */ }
const savePrefs = () => { try { localStorage.setItem(PREFS, JSON.stringify({ chip, last })); } catch (_) { /* yoksay */ } };

const phase = () => (G.online ? G.t?.phase || 'idle' : 'offline');
const limits = () => G.t?.limits || { minBet: 10, maxBet: 5000, sides: true, sideMax: 1000 };
const maxOf = (k) => (k === 'main' ? limits().maxBet : limits().sides ? limits().sideMax : 0);
const loggedIn = () => state.auth.status === 'ready' && !!state.profile;
/** Kapanışta hesaptan alınana kadar masadaki pullar bakiyeden düşülmüş gösterilir. */
const pending = () => (phase() === 'bet' || (phase() === 'close' && !G.me?.locked) ? total(bets) : 0);
const balance = () => Math.max(0, (state.profile?.balance || 0) - pending());
const leftMs = () => Math.max(0, (G.t?.endsAt || 0) - serverNow());
const activeHand = () => (phase() === 'decide' && G.me?.locked ? G.me.hands.findIndex((x) => x.options.length) : -1);
const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtNum(Math.abs(n))}`;

/** El değeri: soft, as hâlâ 11 sayılıyorken. */
function count(cards) {
  let sum = 0; let aces = 0;
  for (const c of cards) { if (!c) continue; const r = c[0]; sum += r === 'A' ? 11 : 'TJQK'.includes(r) ? 10 : Number(r); if (r === 'A') aces += 1; }
  while (sum > 21 && aces) { sum -= 10; aces -= 1; }
  return { sum, soft: aces > 0 };
}
const isNatural = (cards) => cards.length === 2 && !cards.includes(null) && count(cards).sum === 21;

const rules = () => [
  ['Tek masa:', 'Masada oyuncu sınırı yoktur. Herkes aynı iki kartla başlar, kararını kendi verir. Çekilen kart, o adımda kart isteyen herkese gelir.'],
  ['Amaç:', 'Eli 21\'e krupiyeden daha çok yaklaştırmak. 21\'i geçen batar. As 1 ya da 11, resimli kartlar 10 sayılır.'],
  ['Bahis:', `Süre dolmadan pul seçip alana dokun. Ana bahis ${fmtNum(limits().minBet)}–${fmtNum(limits().maxBet)} MC, yan bahisler en çok ${fmtNum(limits().sideMax)} MC.`],
  ['Karar:', 'Kart al, kal, ilk iki kartta ikiye katla ya da aynı değerdeki iki kartı böl. Bölme bir kez yapılır, aslara birer kart gelir. Süre dolarsa kalmış sayılırsın.'],
  ['Altı kart:', 'Batmadan altı karta ulaşan el, krupiyenin elinden bağımsız kazanır.'],
  ['Krupiye:', '16\'ya kadar kart çeker, bütün 17\'lerde kalır. Her elde 8 deste sunucuda yeniden karılır. Krupiye, bilgisayarla canlandırılmış dijital bir karakterdir.'],
  ['Ödemeler:', 'BlackJack 3\'e 2, kazanan el 1\'e 1 öder. Beraberlikte bahis geri verilir.'],
  ['Sigorta:', 'Krupiyenin açık kartı as ise ana bahsin yarısıyla sigorta alabilirsin. Krupiye BlackJack yaparsa 2\'ye 1 öder.'],
  ['Yan bahisler:', 'Ana bahisle birlikte konur, ödemeleri "Masa" panelindeki Ödemeler sekmesindedir.'],
  ['Bağlantı:', 'Bağlantın kopsa da bahsin oyunda kalır; karar vermediğin elde kalmış sayılırsın. Sunucu yeniden başlarsa yarım kalan elin bahsi iade edilir.']
];

/* ------------------------------ Krupiyenin sözü ------------------------------ */
function caption(key) { const text = dealer.text(key); if (text) replace(qs('#bjSay'), h('b', {}, 'Krupiye:'), ` ${text}`); }
/** Sahne ve söz birlikte. */
function act(clip, line = '') { if (line) caption(line); return dealer.act(clip, line); }
function speak(line) { caption(line); dealer.say(line); }
/** Kart gelince elin toplamı söylenir. */
function callTotal(cards, house = false) {
  const { sum } = count(cards);
  if (sum > 21) speak(house ? 'bust' : 'pbust');
  else if (isNatural(cards)) speak(house ? 'dbj' : 'bj');
  else speak(`n${sum}`);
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
  const { sum } = count(V.d);
  setText(qs('#bjHouseTotal'), isNatural(V.d) ? 'BJ' : String(sum));
  qs('#bjHouseTotal').classList.toggle('is-bust', sum > 21);
}

/** Ekrandaki eller: kendi elin ya da ellerin; bahsin yoksa masanın ortak eli. */
function hands() {
  if (G.me?.locked && G.me.hands.length) return G.me.hands.map((x) => ({ ...x, cards: (V[x.lane] || []).slice(0, x.count) }));
  return V.m.length ? [{ lane: 'm', cards: V.m, count: V.m.length, bet: 0, options: [] }] : [];
}

function paintHands() {
  const box = qs('#bjHands'); const list = hands(); const at = activeHand();
  while (box.children.length > list.length) box.lastElementChild.remove();
  list.forEach((x, i) => {
    let el = box.children[i];
    if (!el || el.dataset.lane !== x.lane) {
      const next = h('div', { class: 'bj-hand', data: { lane: x.lane } }, h('b', { class: 'bj-total' }), h('div', { class: 'bj-cards' }), h('span', { class: 'bj-tag', hidden: true }));
      if (el) el.replaceWith(next); else box.append(next);
      el = next;
    }
    const [badge, cards, tag] = el.children;
    syncCards(cards, x.cards);
    const { sum, soft } = count(x.cards);
    const landed = x.cards.length === x.count;
    badge.hidden = !x.cards.length;
    setText(badge, isNatural(x.cards) && x.lane === 'm' ? 'BJ' : soft && sum < 21 && !x.done ? `${sum - 10}/${sum}` : String(sum));
    const result = landed && (x.outcome || (x.done === 'bust' ? 'bust' : ''));
    const text = result ? `${OUTCOME[result]}${x.payout && list.length > 1 ? ` +${fmtNum(x.payout)}` : ''}` : x.move ? MOVE_TAG[x.move] : x.doubled ? `2x · ${fmtNum(x.bet)}` : list.length > 1 ? fmtNum(x.bet) : '';
    setText(tag, text); tag.hidden = !text || !x.cards.length;
    el.className = `bj-hand ${at === i ? 'is-active' : ''} ${result ? `is-${result}` : ''} ${sum > 21 ? 'is-over' : ''}`.replace(/\s+/g, ' ').trim();
    el.setAttribute('aria-label', `${list.length > 1 ? `${i + 1}. el` : G.me?.locked ? 'Elin' : 'Masanın eli'}: ${x.cards.map((c) => (c ? cardName(c) : 'kapalı kart')).join(', ')}. Toplam ${sum}`);
  });
}

const layAll = (opts) => dealer.layCards(V, opts);
const paintCards = () => { paintHouse(); paintHands(); };

/* ------------------------------ Bahis alanları ------------------------------ */
const chipTone = (v) => `is-c${v >= 5000 ? 6 : v >= 1000 ? 5 : v >= 500 ? 3 : v >= 100 ? 2 : v >= 50 ? 4 : 1}`;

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
    const settled = main ? me.over : !!side;
    stack.hidden = !v;
    if (v) { stack.className = `bj-stack cchip ${chipTone(amount)}`; if (stack.dataset.v !== String(amount)) { stack.dataset.v = String(amount); stack.replaceChildren(h('span', {}, fmtShort(amount))); if (open) bump(stack); } } else stack.dataset.v = '';
    win.hidden = !paid; setText(win, paid ? `+${fmtNum(paid)}` : '');
    el.hidden = k !== 'main' && !limits().sides;
    el.classList.toggle('is-open', open && (k === 'main' || bets.main > 0));
    el.classList.toggle('is-set', v > 0);
    el.classList.toggle('is-won', settled && v > 0 && paid > 0);
    el.classList.toggle('is-lost', !!settled && v > 0 && !paid);
    el.disabled = !open;
    el.setAttribute('aria-label', `${SPOTS.find((s) => s.k === k).name}${v ? `: ${fmtNum(amount)} MC` : ''}${paid ? `, ${fmtNum(paid)} MC ödendi` : ''}`);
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
  if (res.ok) { saved = body; return; }
  bets = { ...saved }; undo = [];
  if (res.error === 'INSUFFICIENT_BALANCE') auto = false;
  toast({ title: 'Bahis alınamadı', body: res.message, tone: 'error' });
  paintBets();
}

function addBet(k) {
  if (phase() !== 'bet' || !loggedIn()) return;
  if (k !== 'main' && !bets.main) { toast({ title: 'Önce ana bahsini koy', body: 'Yan bahisler ana bahisle birlikte oynanır.', tone: 'info' }); return; }
  const next = Math.min(maxOf(k), bets[k] + Math.min(chip, balance()));
  if (next === bets[k] || next < limits().minBet) { toast(bets[k] >= maxOf(k) ? { title: 'Bu alanın üst sınırı doldu', body: `En çok ${fmtNum(maxOf(k))} MC konabilir.` } : { title: 'Bakiyen bu bahse yetmiyor', tone: 'error' }); return; }
  sound.play('bet');
  setBets({ ...bets, [k]: next });
}
function undoBet() { const prev = undo.pop(); if (!prev) return; sound.play('click'); setBets(prev, false); }
function clearBets() { if (!total(bets)) return; sound.play('click'); setBets(blank()); }
/** Bahisleri sınırlara uydurur; toplam bakiyeyi aşıyorsa null. */
function fitted(from, times = 1) {
  const next = blank();
  for (const k of KEYS) { const v = Math.min(maxOf(k), (from[k] || 0) * times); next[k] = v >= limits().minBet ? v : 0; }
  return next.main && total(next) <= (state.profile?.balance || 0) ? next : null;
}
function doubleBets() {
  const next = fitted(bets, 2);
  if (!next) { toast({ title: 'Bakiyen bahsi ikiye katlamaya yetmiyor', tone: 'error' }); return; }
  sound.play('bet'); setBets(next);
}
function repeatBets(quiet = false) {
  if (phase() !== 'bet' || !last || !loggedIn()) return;
  const next = fitted(last);
  if (next) { if (!quiet) sound.play('bet'); setBets(next); return; }
  auto = false;
  toast({ title: 'Son bahsin tekrarlanamadı', body: 'Bakiyen bu bahse yetmiyor.', tone: 'error' });
  paintBar();
}
/** Oto bahis: sayfa arka plandayken bahis konmaz. */
const autoBet = () => { if (auto && !document.hidden && phase() === 'bet' && !total(bets) && leftMs() > 1500) repeatBets(true); };
function toggleAuto() {
  auto = !auto; sound.play('click');
  autoBet();
  toast(auto ? { title: 'Oto bahis açık', body: 'Son bahsin her elde yeniden konur. Kapatmak için aynı düğmeye dokun.' } : { title: 'Oto bahis kapandı' });
  paintBar();
}

/* ------------------------------ Alt bölüm: pullar, kararlar, düğmeler ------------------------------ */
function chipsView() {
  const { minBet, maxBet } = limits();
  const list = CHIPS.filter((v) => v >= minBet && v <= maxBet);
  if (!list.includes(chip)) chip = list.findLast((v) => v < chip) || list[0];
  return h('div', { class: 'bj-chips', role: 'group', 'aria-label': 'Pul seç' }, list.map((v) => h('button', { class: `cchip ${chipTone(v)}`, type: 'button', 'aria-pressed': String(v === chip), 'aria-label': `${fmtNum(v)} MC pul`, on: { click: () => { chip = v; sound.play('click'); savePrefs(); paintTray(true); } } }, h('span', {}, fmtShort(v)))));
}

function movesView(i) {
  const x = G.me.hands[i];
  return h('div', { class: 'bj-moves', role: 'group', 'aria-label': G.me.hands.length > 1 ? `${i + 1}. el için kararın` : 'Kararın' }, MOVES.map((m) => {
    const can = x.options.includes(m.k); const cost = m.k === 'double' || m.k === 'split';
    return h('button', { class: `bj-move is-${m.k}`, type: 'button', disabled: !can || busy || (cost && balance() < x.bet), on: { click: () => decide(i, m.k) } }, icon(m.icon), h('b', {}, m.label), cost && can ? h('small', {}, `+${fmtShort(x.bet)}`) : null);
  }));
}

function insureView() {
  const cost = Math.floor(G.me.bets.main / 2);
  const answer = async (yes) => {
    busy = true; paintTray(true);
    const res = await request('bj:insure', { yes });
    busy = false;
    if (res.ok) { sound.play('bet'); applyMe(res.me); } else { toast({ title: 'Sigorta alınamadı', body: res.message, tone: 'error' }); paintTray(true); }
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

let trayKey = '';
function paintTray(force = false) {
  const at = activeHand(); const p = phase();
  const mode = p === 'bet' && loggedIn() ? 'chips' : at >= 0 ? `move${at}` : p === 'insure' && G.me?.askInsurance ? 'insure' : 'past';
  const key = `${mode}|${G.t?.roundId}|${G.t?.step}|${mode === 'past' ? G.t?.history[0]?.at : `${limits().minBet}-${limits().maxBet}|${mode === 'chips' ? '' : balance()}`}`;
  if (!force && key === trayKey) return;
  trayKey = key;
  replace(qs('#bjTray'), mode === 'chips' ? chipsView() : mode === 'insure' ? insureView() : at >= 0 ? movesView(at) : historyView());
  qs('#bjTray').dataset.mode = mode.replace(/\d/, '');
}

const bar = {};
function buildBar() {
  const btn = (key, ic, label, fn) => { bar[key] = h('button', { class: `bj-btn is-${key}`, type: 'button', on: { click: fn } }, typeof ic === 'string' ? icon(ic) : ic, h('span', {}, label)); return bar[key]; };
  const menu = btn('menu', 'menu', 'Menü', () => openMenu(menu, [
    { icon: 'users', label: 'Masadakiler', onClick: () => openPanel('players') },
    { icon: 'banknote', label: 'Ödemeler', onClick: () => openPanel('pays') },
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
  bar.auto.setAttribute('aria-pressed', String(auto)); bar.auto.disabled = !last;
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
  if (p === 'decide') { const at = activeHand(); return at < 0 ? 'Diğer oyuncular bekleniyor' : me.hands.length > 1 ? `${at + 1}. el için kararını ver` : 'Kararını ver'; }
  if (p === 'draw') return 'Kart geliyor';
  if (p === 'dealer') return 'Sıra krupiyede';
  if (p === 'result') return verdict(me).title;
  return 'Sonraki el hazırlanıyor';
}
function paintState() {
  setText(qs('#bjStateText'), stateText());
  const el = qs('#bj'); el.dataset.phase = phase();
  el.classList.toggle('is-mine', !!G.me?.locked);
  qs('#bjState').classList.toggle('is-call', phase() === 'bet' || activeHand() >= 0 || (phase() === 'insure' && !!G.me?.askInsurance));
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
  if (p === 'bet' && sec <= 5 && sec > 2 && !calledLast && !document.hidden) { calledLast = true; act('say', 'last'); }
  if (sec !== beep) { beep = sec; if (sec >= 1 && sec <= 3 && (activeHand() >= 0 || G.me?.askInsurance)) sound.play('count'); }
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

function paintAll() { paintTop(); paintCards(); paintBets(); paintPanel(); }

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
const miniCards = (cards) => h('span', { class: 'bj-minis' }, cards.map((c) => cardEl(c, { plain: true, cls: 'is-mini' })));
function mineView() {
  if (!session.items.length) return h('div', { class: 'empty' }, icon('cards-f'), h('strong', {}, 'Bu oturumda el oynamadın'), h('span', {}, 'Oynadığın eller ve sonuçları burada listelenir.'));
  return [
    h('div', { class: `bj-net ${session.net > 0 ? 'is-win' : session.net < 0 ? 'is-loss' : ''}`.trim() }, h('span', {}, 'Bu oturumdaki sonucun'), h('b', {}, `${signed(session.net)} MC`)),
    ...session.items.map((x) => h('div', { class: `bj-log ${x.net > 0 ? 'is-win' : x.net < 0 ? 'is-loss' : ''}`.trim() },
      h('span', { class: 'bj-log-hands' }, x.hands.map((cards) => miniCards(cards)), h('small', {}, `Krupiye ${x.dealer}`)), h('b', {}, `${signed(x.net)} MC`)))
  ];
}
function paysView() {
  const ratio = (n) => `${fmtNum(n)}:1`;
  const block = (name, note, list) => h('section', { class: 'bj-pay' }, h('h3', {}, name), h('p', {}, note), h('dl', {}, list.map(([label, v]) => h('div', {}, h('dt', {}, label), h('dd', {}, v)))));
  return [
    block('Ana bahis', 'Eli krupiyeyle karşılaştırılır', [['BlackJack', '3:2'], ['Kazanan el', '1:1'], ['Batmadan altı kart', '1:1'], ['Sigorta', '2:1']]),
    ...(G.pays && limits().sides ? Object.entries(PAYS).map(([k, [name, note, labels]]) => block(name, note, Object.entries(G.pays[k]).sort((a, b) => b[1] - a[1]).map(([hit, n]) => [labels[hit], ratio(n)]))) : [])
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
  if (!changed && body.dataset.tab === panelTab && panelTab === 'pays') return;
  rows.clear();
  body.dataset.tab = panelTab;
  replace(body, panelTab === 'mine' ? mineView() : paysView());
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
  if (main > bet || (main === bet && me.payout > me.staked)) return { clip: 'tebrik', line: best || 'win', tone: 'win', title: best === 'bj' ? 'BlackJack!' : best ? 'Altı kart!' : 'Kazandın!' };
  if (main === bet) return { clip: 'say', line: 'push', tone: 'push', title: me.hands.every((x) => x.outcome === 'push') ? 'Berabere' : 'Başa baş' };
  const side = Object.values(me.side).some((x) => x.payout);
  return { clip: 'kaybet', line: 'lose', tone: me.payout > me.staked ? 'win' : me.payout ? 'push' : 'loss', title: side ? 'Yan bahis kazandı' : me.insurance?.payout ? 'Sigorta ödendi' : main ? 'Bir elin kazandı' : 'Bu el krupiyenin' };
}

function showResult() {
  const me = G.me; const house = count(V.d);
  if (!me?.locked) { // izleyen için masanın kendi eli
    const mine = count(V.m).sum;
    const res = mine > 21 ? 'lose' : isNatural(V.d) !== isNatural(V.m) ? (isNatural(V.m) ? 'win' : 'lose') : house.sum > 21 || mine > house.sum ? 'win' : mine === house.sum ? 'push' : 'lose';
    act(res === 'win' ? 'tebrik' : res === 'push' ? 'say' : 'kaybet', res);
    return;
  }
  const net = me.payout - me.staked;
  session.items.unshift({ hands: me.hands.map((x) => (V[x.lane] || []).slice(0, x.count)), dealer: isNatural(V.d) ? 'BlackJack' : house.sum > 21 ? `${house.sum}, battı` : String(house.sum), net });
  session.items.length = Math.min(session.items.length, 40);
  session.net += net;
  const v = verdict(me);
  act(v.clip, v.line);
  sound.play(net > 0 ? 'win' : v.tone === 'loss' ? 'lose' : me.payout > me.staked / 2 ? 'cashout' : 'notify');
  if (me.payout) banner(v.title, net === 0 && v.tone === 'push' ? 'Bahsin geri verildi' : `+${fmtNum(me.payout)} MC`, v.tone);
  if (net > 0) { if (me.payout >= me.staked * 2.4) celebrate(); else confetti({ el: qs('#bjHands'), count: 60, power: 0.8 }); }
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
  V.d = t.phase === 'bet' || t.phase === 'collect' ? [] : [...t.dealer];
  V.m = t.phase === 'bet' || t.phase === 'collect' ? [] : [...t.lanes.m];
  V.a = t.phase === 'collect' ? null : t.lanes.a; V.b = t.phase === 'collect' ? null : t.lanes.b;
  layAll({ jump: true });
  paintAll();
}

/** Krupiye bir kart dağıtır; kart masaya değince ekrandaki ele de eklenir. İlk kartlardan sonra elin toplamı söylenir. */
async function dealCard(t, late) {
  const { lane, i } = t.beat; const house = lane === 'd'; const clip = house ? 'kartK' : 'kartO';
  const seen = !late && await act(clip);
  if (seen) await dealer.reach(clip);
  V[lane] = (house ? t.dealer : t.lanes[lane]).slice(0, i + 1);
  layAll({ shoe: !seen });
  sound.play('card');
  paintCards();
  const mine = G.me?.locked ? G.me.hands.some((x) => x.lane === lane && x.count === i + 1) : lane === 'm';
  if (house ? i > 1 : i > 1 || lane !== 'm') { if (house || mine) callTotal(V[lane], house); }
}

const STEPS = {
  open() {
    Object.assign(V, { d: [], m: [], a: null, b: null });
    layAll({ jump: true }); paintCards();
    act('ac', 'open'); dealer.prepare('kapa');
    setTimeout(autoBet, 500);
  },
  close() { act('kapa', 'close'); dealer.prepare('kartO'); dealer.prepare('kartK'); },
  card: dealCard,
  dealt() { callTotal(V.m); dealer.prepare('sor'); },
  insure() { act('sor', 'ins'); },
  peek() { act('say'); },
  decide(t) { if (t.step) act('sor'); else act('sor', 'ask'); dealer.prepare('kartO'); dealer.prepare('cevir'); },
  split(t) { V.a = t.lanes.a; V.b = t.lanes.b; layAll(); sound.play('card'); paintCards(); },
  async reveal(t) {
    if (await act('cevir')) await dealer.reach('cevir');
    V.d = [...t.dealer]; layAll(); sound.play('card'); paintCards();
    callTotal(V.d, true);
    dealer.prepare('kartK');
  },
  result() { showResult(); dealer.prepare('topla'); },
  async collect() {
    await act('topla');
    dealer.sweepCards(); dealer.prepare('ac');
    Object.assign(V, { d: [], m: [], a: null, b: null });
    qs('#bjHands').classList.add('is-out'); qs('#bjHouse').classList.add('is-out');
    setTimeout(() => { if (!V.m.length) paintCards(); qs('#bjHands').classList.remove('is-out'); qs('#bjHouse').classList.remove('is-out'); }, 700);
  }
};

function onTable(t) {
  const before = G.t; G.t = t;
  if (t.phase === 'bet' && before?.roundId !== t.roundId) { bets = blank(); saved = blank(); undo = []; calledLast = false; G.players = []; G.me = null; }
  if (t.phase === 'close' && before?.phase === 'bet' && total(saved)) { last = { ...saved }; savePrefs(); }
  if (t.phase === 'paused' || t.phase === 'idle') { bets = blank(); saved = blank(); G.me = null; G.players = []; }
  setInGame(!!G.me?.locked && !G.me.over);
  paintTop(); paintHands(); paintBets();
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
  busy = true; paintTray(true); sound.play('click');
  const res = await request('bj:act', { hand: i, move });
  busy = false;
  if (res.ok) applyMe(res.me);
  else toast({ title: 'Kararın alınamadı', body: res.message, tone: 'error' });
  paintTray(true); paintState();
}

/* ------------------------------ Sunucu ------------------------------ */
let subRetry = 0;
async function subscribe() {
  clearTimeout(subRetry);
  const res = await request('bj:subscribe');
  if (!res.ok) { subRetry = setTimeout(subscribe, 4000); return; }
  // Yarım bırakılan elin numarasına varıldıysa el sonuçlanmıştır; varılmadıysa sunucu yeniden başlamış, bahis iade edilmiştir
  const left = G.me?.locked && !G.me.over && G.me.roundId !== res.table.roundId ? G.t.no : 0;
  const missed = left && res.table.history[0]?.no >= left;
  G.online = true; G.pays = res.pays; G.t = res.table; G.me = res.me; G.players = res.players.players;
  bets = { ...blank(), ...res.me?.bets }; saved = { ...bets }; undo = [];
  setInGame(!!G.me?.locked && !G.me.over);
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
    paintTop(); paintPanel();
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
  const art = dealer.load();
  wireSocket();
  on('balance', () => { paintFoot(); paintTray(); });
  on('unread', paintDots);
  // Ses ilk dokunuşta açılır; tarayıcı daha önce izin vermez
  const unmute = qs('#bjUnmute');
  const heard = () => { unmute.hidden = true; window.removeEventListener('pointerup', heard, true); };
  if (sound.enabled && !navigator.userActivation?.hasBeenActive) { unmute.hidden = false; window.addEventListener('pointerup', heard, true); }
  afterIntro(() => {
    if (phase() === 'bet' && leftMs() > 6000) act('selam', 'hello'); else { caption('hello'); dealer.idle(); }
  });
  await initGame({ page: 'blackjack', rules, art, onReady: () => { paintAll(); if (G.online) subscribe(); } });
}

main().catch((error) => console.error('[BlackJack] başlatılamadı', error));
