/* Crash istemcisi: tur olaylarını dinler, çarpanı sunucu saatiyle hesaplar, iki bahis paneli yönetir. */
import { h, icon, qs, qsa, fmtNum, fmtMult, floor2, floorSafe } from '../core/dom.js?v=6';
import { state, on, setInGame } from '../core/store.js?v=6';
import { onSocket, request, onStatus } from '../core/socket.js?v=6';
import { serverNow } from '../core/config.js?v=6';
import { toast, avatar } from '../core/ui.js?v=6';
import { sound } from '../core/sound.js?v=6';
import { confetti, celebrate } from '../core/fx.js?v=6';
import { openAuth, openUsernameSetup, openBanned } from '../home/authui.js?v=6';
import { initGame } from './shell.js?v=6';
import { createScene, multFor, timeFor, heat } from './crash-scene.js?v=6';

const G = {
  online: false, phase: 'idle', roundId: '', countdownEndsAt: 0, countdownMs: 5000, startedAt: 0, speed: 1, maxMultiplier: 100, crashPoint: 0, capped: false,
  history: [], players: [], playersCount: 0, totals: { bets: 0, amount: 0, paid: 0 },
  limits: { minBet: 10, maxBet: 5000, maxWinPerBet: 0 }, myBets: { 1: null, 2: null }
};
const panels = [];
const session = { items: [], net: 0 }; // bu ziyarette oynanan bahisler
let scene; let raf = 0; let sideTab = 'round'; let lastBeep = 0;

const fmtX = (n) => `${String(n).replace('.', ',')}x`;
const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtNum(Math.abs(n))}`;
const loggedIn = () => state.auth.status === 'ready' && !!state.profile;
const elapsedMs = () => Math.max(0, serverNow() - G.startedAt);
const liveMult = () => (G.phase === 'running' ? floor2(multFor(elapsedMs(), G.speed, G.maxMultiplier)) : G.phase === 'crashed' ? G.crashPoint : 1);
/** Bahis başı kazanç sınırına ulaşan çarpan (sunucu bu çarpanda bahsi kendiliğinden kapatır). */
const capFor = (amount) => (G.limits.maxWinPerBet > 0 ? Math.max(1.01, floor2(G.limits.maxWinPerBet / Math.max(1, amount))) : Infinity);
/** Bu bahisle alınabilecek en yüksek çarpana göre o anki tutar. */
const payoutAt = (bet, m) => floorSafe(bet.amount * Math.min(m, capFor(bet.amount)));

const rules = () => [
  ['Bahis:', `Geri sayım sürerken bahsini yap. Bahis en az ${fmtNum(G.limits.minBet)}, en çok ${fmtNum(G.limits.maxBet)} MC'dir. İki ayrı panelle aynı tura iki bahis koyabilirsin.`],
  ['Çıkış:', 'Tur başlayınca çarpan 1,00x\'ten yükselir. Patlamadan önce "Çıkış al" dersen bahsin o anki çarpanla çarpılarak hesabına geçer. Klavyede Boşluk tuşu birinci paneli yönetir.'],
  ['Otomatik çıkış:', 'Belirlediğin çarpana ulaşıldığında sunucu senin yerine çıkış alır; bağlantın kopsa bile çalışır.'],
  ['En yüksek çarpan:', `Tur en fazla ${fmtX(G.maxMultiplier)}'e çıkar. Bu çarpana ulaşılırsa açık bahisler ${fmtX(G.maxMultiplier)}'ten otomatik kapanır.`],
  ...(G.limits.maxWinPerBet > 0 ? [['Kazanç sınırı:', `Tek bahisten en çok ${fmtNum(G.limits.maxWinPerBet)} MC alınır. Bahsin bu tutara ulaşınca kendiliğinden kapanır ve ödenir.`]] : []),
  ['Adil sonuç:', 'Patlama noktası tur başlamadan sunucuda belirlenir ve tur boyunca değişmez.'],
  ['Güvence:', 'Sunucu yeniden başlarsa yarım kalan bahisler otomatik iade edilir.'],
  ['Seviye:', 'Bu oyunda harcadığın her MC seviyene ve haftalık aktifliğine sayılır.']
];

/** Metni yalnızca değiştiyse yazar: saniyede 60 kez çalışan alanlarda gereksiz yerleşim hesabı olmaz. */
function setText(el, text) { if (el && el.__t !== text) { el.__t = text; el.textContent = text; } }

/* ------------------------------ Okuma alanı ------------------------------ */
function stagePhase() { return G.online ? G.phase : 'offline'; }

/** Aşama değişince bir kez: sahnenin görünümü, sabit yazılar ve ekran okuyucu duyurusu. */
let tint = '';
function paintPhase() {
  const phase = stagePhase();
  const stage = qs('#crStage');
  stage.dataset.phase = phase;
  stage.classList.toggle('is-capped', phase === 'crashed' && G.capped);
  if (phase !== 'running') { tint = ''; stage.style.removeProperty('--heat'); } // renk stil dosyasındaki duruma döner
  qs('#crCountbar').hidden = phase !== 'betting';
  const texts = {
    offline: ['Bağlantı bekleniyor', ''],
    idle: ['Bağlanılıyor', ''],
    betting: ['Bahisler açık', 'saniye sonra tur başlıyor'],
    running: ['Tur devam ediyor', ''],
    crashed: G.capped ? ['En yüksek çarpan', `Açık bahisler ${fmtX(G.maxMultiplier)}'ten kapatıldı`] : ['Patladı', 'Yeni tur birazdan'],
    paused: ['Crash durduruldu', 'Kısa süre sonra yeniden başlayacak.']
  }[phase];
  setText(qs('#crPhase'), texts[0]);
  setText(qs('#crSub'), texts[1]);
  if (phase === 'offline' || phase === 'idle') setText(qs('#crMult'), '…');
  if (phase === 'paused') setText(qs('#crMult'), 'Ara');
  if (phase === 'crashed') setText(qs('#crMult'), fmtMult(G.crashPoint));
  setText(qs('#crLive'), phase === 'crashed' ? `${texts[0]}: ${fmtMult(G.crashPoint)}` : phase === 'betting' || phase === 'running' || phase === 'paused' ? texts[0] : '');
}

function paintReadout() {
  if (!G.online) return;
  if (G.phase === 'running') {
    const m = liveMult();
    setText(qs('#crMult'), fmtMult(m));
    setText(qs('#crSub'), G.playersCount ? `${G.playersCount} oyuncu masada` : '');
    // Büyük ışık katmanları her karede yeniden boyanmasın diye renk basamaklı değişir (saniyede yaklaşık bir)
    const next = heat(Math.exp(Math.round(Math.log(m) * 20) / 20)).join(' ');
    if (next !== tint) { tint = next; qs('#crStage').style.setProperty('--heat', next); }
  } else if (G.phase === 'betting') {
    const left = Math.max(0, G.countdownEndsAt - serverNow());
    setText(qs('#crMult'), (left / 1000).toFixed(1).replace('.', ','));
    qs('#crCountbar').firstElementChild.style.setProperty('--p', Math.min(1, left / Math.max(1, G.countdownMs)).toFixed(3));
    // bahsi olan oyuncuya son üç saniyede kısa ses
    const sec = Math.ceil(left / 1000);
    if (sec !== lastBeep) { lastBeep = sec; if (sec >= 1 && sec <= 3 && (G.myBets[1] || G.myBets[2])) sound.play('count'); }
  }
}

function drawScene(now) {
  const left = G.countdownEndsAt - serverNow();
  scene.draw({ phase: G.online ? G.phase : 'paused', elapsed: G.phase === 'running' ? elapsedMs() : 0, speed: G.speed, max: G.maxMultiplier, crashPoint: G.crashPoint, capped: G.capped, ready: 1 - Math.max(0, left) / Math.max(1, G.countdownMs) }, now);
}

function loop(now) {
  raf = 0;
  paintReadout();
  drawScene(now);
  if (G.phase === 'running') for (const p of panels) paintLive(p);
  if (G.online && (G.phase === 'running' || G.phase === 'betting' || scene.busy)) raf = requestAnimationFrame(loop);
}
function kick() { if (!raf) raf = requestAnimationFrame(loop); }

/* ------------------------------ Geçmiş ve oyuncular ------------------------------ */
function chipClass(p, capped) { return capped ? 'is-max' : p >= 10 ? 'is-high' : p >= 2 ? 'is-mid' : 'is-low'; }
const histChip = (r, extra = '') => h('span', { class: `cr-chip ${chipClass(r.point, r.capped)} ${extra}`.trim(), title: `Tur ${String(r.roundId || '').slice(-6).toUpperCase()}` }, fmtMult(r.point));
function paintHistory() {
  qs('#crHistory').replaceChildren(h('span', { class: 'mini-label cr-history-label' }, 'Son turlar'), ...G.history.slice(0, 30).map((r) => histChip(r)));
}
function pushHistory(r) {
  G.history = [r, ...G.history].slice(0, 50);
  const box = qs('#crHistory');
  box.querySelector('.is-new')?.classList.remove('is-new');
  box.querySelector('.mini-label')?.after(histChip(r, 'is-new'));
  const chips = box.querySelectorAll('.cr-chip');
  if (chips.length > 30) chips[chips.length - 1].remove();
  box.scrollTo({ left: 0, behavior: 'smooth' });
}

/** Oyuncu satırları anahtarla güncellenir: her olayda liste baştan kurulmaz, kaydırma ve görseller yerinde kalır. */
const rows = new Map();
function playerRow(p) {
  const res = h('span', { class: 'cr-row-res' });
  const el = h('div', { class: `cr-row ${p.uid === state.profile?.uid ? 'is-mine' : ''}`.trim() },
    avatar({ avatar: p.avatar, frame: p.frame, size: 34 }),
    h('span', { class: 'cr-row-name' }, h('strong', {}, p.username + (p.slot === 2 ? ' (2)' : '')), h('span', {}, `${fmtNum(p.amount)} MC`)), res);
  return { el, res, sig: '' };
}
function paintPlayers(body) {
  const me = state.profile?.uid;
  const list = [...G.players].sort((a, b) => (b.uid === me) - (a.uid === me)); // kendi bahsin hep en üstte
  const keys = new Set();
  let prev = null;
  for (const p of list) {
    const key = `${p.uid}:${p.slot}:${p.amount}`;
    keys.add(key);
    let r = rows.get(key);
    if (!r) { r = playerRow(p); rows.set(key, r); }
    const lost = G.phase === 'crashed' && p.status !== 'cashed';
    const sig = p.status === 'cashed' ? `w${p.payout}` : lost ? 'l' : 'a';
    if (r.sig !== sig) {
      const fresh = r.sig !== '';
      r.sig = sig;
      r.el.classList.toggle('is-cashed', p.status === 'cashed');
      r.el.classList.toggle('is-lost', lost);
      r.el.classList.toggle('is-flash', fresh && p.status === 'cashed');
      if (p.status === 'cashed') r.res.replaceChildren(`+${fmtNum(p.payout)}`, h('small', {}, fmtMult(p.cashedAt)));
      else r.res.replaceChildren(lost ? `−${fmtNum(p.amount)}` : h('i', { class: 'cr-wait', 'aria-label': 'Oyunda' }));
    }
    const at = prev ? prev.nextSibling : body.firstChild;
    if (at !== r.el) body.insertBefore(r.el, at);
    prev = r.el;
  }
  for (const [key, r] of rows) if (!keys.has(key)) { r.el.remove(); rows.delete(key); }
}

function historyView() {
  const list = G.history.slice(0, 50);
  if (!list.length) return [h('div', { class: 'empty' }, icon('history'), h('span', {}, 'Henüz tur oynanmadı.'))];
  const n = list.length;
  const share = (fn) => Math.round((list.filter(fn).length / n) * 100);
  const best = Math.max(...list.map((r) => r.point));
  const stat = (label, value) => h('div', { class: 'cr-stat' }, h('b', {}, value), h('span', {}, label));
  return [
    h('div', { class: 'cr-stats', 'aria-label': `Son ${n} turun özeti` }, stat('2x altı', `%${share((r) => r.point < 2)}`), stat('2x ve üstü', `%${share((r) => r.point >= 2)}`), stat('En yüksek', fmtMult(best))),
    ...list.slice(0, 30).map((r) => h('div', { class: 'cr-hist-row' }, h('span', { class: 'faint' }, `Tur ${String(r.roundId || '').slice(-6).toUpperCase()}`), histChip(r)))
  ];
}

function mineView() {
  if (!session.items.length) return [h('div', { class: 'empty' }, icon('ticket'), h('strong', {}, 'Bu oturumda bahsin yok'), h('span', {}, 'Oynadığın bahisler ve sonuçları burada listelenir.'))];
  return [
    h('div', { class: `cr-net ${session.net > 0 ? 'is-win' : session.net < 0 ? 'is-loss' : ''}`.trim() }, h('span', {}, 'Bu oturumdaki sonucun'), h('b', {}, `${signed(session.net)} MC`)),
    ...session.items.map((b) => h('div', { class: 'cr-hist-row' },
      h('span', { class: 'cr-mine-info' }, h('strong', {}, `${fmtNum(b.amount)} MC`), h('span', { class: 'faint' }, b.won ? `${fmtMult(b.mult)} ile çıkıldı` : `${fmtMult(b.mult)} olunca patladı`)),
      h('span', { class: `cr-row-res ${b.won ? 'is-win' : 'is-loss'}` }, signed(b.net))))
  ];
}

function paintSide() {
  const body = qs('#crSide');
  setText(qs('#crTotals'), G.totals.bets ? `${G.playersCount} oyuncu, ${fmtNum(G.totals.amount)} MC` : 'Bahis yok');
  if (sideTab !== 'round') { rows.clear(); body.replaceChildren(...(sideTab === 'mine' ? mineView() : historyView())); return; }
  if (!G.players.length) {
    rows.clear();
    body.replaceChildren(h('div', { class: 'empty' }, icon('users'), h('span', {}, G.phase === 'betting' ? 'İlk bahsi sen yap.' : 'Bu turda bahis yok.')));
    return;
  }
  if (body.querySelector('.empty, .cr-stats, .cr-net')) { rows.clear(); body.replaceChildren(); }
  paintPlayers(body);
}

function popLabel(text, mine) {
  const box = qs('#crFloat');
  const el = h('span', { class: `cr-pop ${mine ? '' : 'is-other'}`.trim(), style: { top: `${18 + Math.random() * 40}%` } }, text);
  box.append(el);
  if (box.children.length > 5) box.firstElementChild.remove();
  setTimeout(() => el.remove(), 2700);
}

/* ------------------------------ Bahis panelleri ------------------------------ */
function loadPrefs(slot) {
  try { return JSON.parse(localStorage.getItem(`pm_crash_${slot}`) || '{}') || {}; } catch { return {}; }
}
function savePrefs(p) {
  try { localStorage.setItem(`pm_crash_${p.slot}`, JSON.stringify({ amount: p.amount, autoOn: p.autoOn, autoValue: p.autoValue, repeat: p.repeat })); } catch (_) { /* yoksay */ }
}
const clampAmount = (v) => Math.min(G.limits.maxBet, Math.max(G.limits.minBet, Math.trunc(Number(v) || G.limits.minBet)));
const clampAuto = (v) => Math.min(G.maxMultiplier, Math.max(1.01, Math.round((Number(String(v).replace(',', '.')) || 2) * 100) / 100));

function buildPanel(slot) {
  const prefs = loadPrefs(slot);
  const p = { slot, amount: clampAmount(prefs.amount || (slot === 1 ? 100 : 50)), autoOn: prefs.autoOn ?? slot === 2, autoValue: clampAuto(prefs.autoValue || 2), repeat: !!prefs.repeat, queued: false, busy: false, cashing: 0 };
  p.amountInput = h('input', { type: 'number', inputmode: 'numeric', min: G.limits.minBet, max: G.limits.maxBet, value: p.amount, 'aria-label': `Bahis ${slot} tutarı` });
  p.setAmount = (v) => { p.amount = clampAmount(v); p.amountInput.value = p.amount; savePrefs(p); paintPanel(p); };
  p.amountInput.addEventListener('change', () => p.setAmount(p.amountInput.value));
  p.amountInput.addEventListener('focus', () => p.amountInput.select());
  const step = (dir) => { const a = p.amount; const s = a + dir < 100 ? 10 : a + dir < 1000 ? 50 : 100; p.setAmount(dir > 0 ? Math.floor(a / s) * s + s : Math.ceil(a / s) * s - s); };
  p.autoSwitch = h('input', { type: 'checkbox', checked: p.autoOn, 'aria-label': `Bahis ${slot} otomatik çıkış` });
  p.autoInput = h('input', { type: 'text', value: p.autoValue.toFixed(2).replace('.', ','), inputmode: 'decimal', autocomplete: 'off', 'aria-label': `Bahis ${slot} otomatik çıkış çarpanı` });
  p.setAuto = (v, turnOn = false) => {
    p.autoValue = clampAuto(v);
    p.autoInput.value = p.autoValue.toFixed(2).replace('.', ',');
    if (turnOn) { p.autoOn = true; p.autoSwitch.checked = true; }
    savePrefs(p); paintPanel(p);
  };
  p.autoSwitch.addEventListener('change', () => { p.autoOn = p.autoSwitch.checked; savePrefs(p); paintPanel(p); });
  p.autoInput.addEventListener('change', () => p.setAuto(p.autoInput.value));
  p.autoInput.addEventListener('focus', () => p.autoInput.select());
  p.repeatInput = h('input', { type: 'checkbox', checked: p.repeat });
  p.setRepeat = (on) => { p.repeat = !!on; p.repeatInput.checked = p.repeat; savePrefs(p); };
  p.repeatInput.addEventListener('change', () => {
    p.setRepeat(p.repeatInput.checked);
    if (p.repeat && !G.myBets[slot] && G.phase === 'betting' && loggedIn() && !p.busy) placeBet(p);
  });
  p.status = h('span', { class: 'chip' }, 'Hazır');
  p.main = h('b'); p.sub = h('small');
  p.action = h('button', { class: 'btn btn-gold bet-action', type: 'button', on: { click: () => act(p) } }, p.main, p.sub);
  p.hint = h('p', { class: 'bet-hint' });
  p.quick = [
    h('button', { type: 'button', on: { click: () => p.setAmount(p.amount / 2) } }, '½'),
    h('button', { type: 'button', on: { click: () => p.setAmount(p.amount * 2) } }, '2x'),
    h('button', { type: 'button', on: { click: () => p.setAmount(G.limits.minBet) } }, 'Min'),
    h('button', { type: 'button', on: { click: () => p.setAmount(Math.min(G.limits.maxBet, state.profile?.balance || G.limits.maxBet)) } }, 'Maks')
  ];
  p.stepBtns = [
    h('button', { type: 'button', 'aria-label': 'Azalt', on: { click: () => step(-1) } }, '−'),
    h('button', { type: 'button', 'aria-label': 'Artır', on: { click: () => step(1) } }, '+')
  ];
  p.autoQuick = [1.5, 2, 3, 5].map((v) => h('button', { type: 'button', data: { v: String(v) }, on: { click: () => p.setAuto(v, true) } }, fmtX(v)));
  p.el = h('div', { class: 'bet', data: { slot: String(slot) } },
    h('div', { class: 'bet-head' }, h('span', { class: 'bet-title' }, `Bahis ${slot}`), p.status),
    h('div', { class: 'bet-grid' },
      h('div', { class: 'bet-col' },
        h('span', { class: 'bet-label' }, 'Tutar (MC)'),
        h('div', { class: 'amount' }, p.stepBtns[0], p.amountInput, p.stepBtns[1]),
        h('div', { class: 'quick' }, p.quick)),
      h('div', { class: 'bet-col' },
        h('label', { class: 'auto-row' }, h('span', { class: 'bet-label' }, 'Otomatik çıkış'), h('span', { class: 'switch' }, p.autoSwitch, h('span'))),
        h('div', { class: 'auto-input' }, p.autoInput, h('span', {}, 'x')),
        h('div', { class: 'quick' }, p.autoQuick))),
    p.action,
    h('div', { class: 'bet-foot' }, h('label', {}, p.repeatInput, 'Her turda tekrarla'), p.hint));
  panels.push(p);
  return p.el;
}

function setAction(p, cls, main, sub, disabled = false) {
  const className = `btn bet-action ${cls}`;
  if (p.action.className !== className) p.action.className = className;
  setText(p.main, main); setText(p.sub, sub);
  p.sub.hidden = !sub;
  p.action.disabled = disabled;
}
function setStatus(p, text, cls = '') { setText(p.status, text); const c = `chip ${cls}`.trim(); if (p.status.className !== c) p.status.className = c; }

/** Tur sürerken her karede yalnızca "Çıkış al" düğmesinin çarpanı ve tutarı yenilenir. */
function paintLive(p) {
  const bet = G.myBets[p.slot];
  if (!bet || bet.status !== 'active' || p.cashing) return;
  const m = liveMult();
  setText(p.main, `Çıkış al ${fmtMult(Math.min(m, capFor(bet.amount)))}`);
  setText(p.sub, `+${fmtNum(payoutAt(bet, m))} MC`);
}

function hintText(p) {
  const bet = G.myBets[p.slot];
  const amount = bet ? bet.amount : p.amount;
  const auto = bet ? bet.autoCashout || 0 : p.autoOn ? p.autoValue : 0;
  const cap = capFor(amount);
  if (cap < G.maxMultiplier && (!auto || cap <= auto)) return `Kazanç sınırı ${fmtNum(G.limits.maxWinPerBet)} MC: bu bahis ${fmtMult(cap)} olunca kapanır.`;
  if (auto) return `${fmtMult(auto)} olursa ${fmtNum(floorSafe(amount * auto))} MC alırsın.`;
  return `${fmtNum(G.limits.minBet)} – ${fmtNum(G.limits.maxBet)} MC`;
}

function paintPanel(p) {
  const bet = G.myBets[p.slot];
  const live = !!bet && bet.status === 'active' && G.phase === 'running';
  p.el.classList.toggle('is-live', live);
  p.el.classList.toggle('is-placed', !!bet && G.phase === 'betting');
  p.el.classList.toggle('is-won', bet?.status === 'cashed');
  p.el.classList.toggle('is-lost', !!bet && G.phase === 'crashed' && bet.status !== 'cashed');
  const lock = p.busy || (!!bet && bet.status !== 'cashed' && G.phase !== 'crashed');
  for (const el of [p.amountInput, p.autoSwitch, ...p.quick, ...p.stepBtns]) el.disabled = lock;
  p.autoInput.disabled = lock || !p.autoOn;
  for (const b of p.autoQuick) { b.disabled = lock || Number(b.dataset.v) > G.maxMultiplier; b.classList.toggle('is-on', p.autoOn && Number(b.dataset.v) === p.autoValue); }
  setText(p.hint, hintText(p));

  const s = state.auth.status;
  if (s === 'loading') { setAction(p, 'btn-gold', 'Hesabın yükleniyor', '', true); setStatus(p, 'Bekle'); return; }
  if (s === 'banned') { setAction(p, 'btn-line', 'Hesabın askıda', 'Ayrıntı için dokun'); setStatus(p, 'Kapalı', 'chip-red'); return; }
  if (s === 'needsProfile') { setAction(p, 'btn-gold', 'Kullanıcı adını seç', 'Son adım, sonra oynayabilirsin'); setStatus(p, 'Son adım', 'chip-gold'); return; }
  if (!loggedIn()) { setAction(p, 'btn-gold', 'Giriş yap ve oyna', 'Ücretsiz MC ile başla'); setStatus(p, 'Misafir'); return; }
  if (!G.online) { setAction(p, 'btn-line', 'Bağlantı bekleniyor', '', true); setStatus(p, 'Çevrimdışı'); return; }
  if (G.phase === 'paused' || G.phase === 'idle') { setAction(p, 'btn-line', G.phase === 'idle' ? 'Bağlanılıyor' : 'Crash durduruldu', '', true); setStatus(p, 'Beklemede'); return; }
  if (live) {
    if (p.cashing) setAction(p, 'is-cashout', `Çıkış alınıyor ${fmtMult(p.cashing)}`, '', true);
    else { setAction(p, 'is-cashout', '', ' '); paintLive(p); }
    setStatus(p, bet.autoCashout ? `Otomatik ${fmtMult(bet.autoCashout)}` : 'Oyunda', 'chip-mint');
    return;
  }
  if (G.phase === 'betting') {
    if (bet) { setAction(p, 'btn-line', 'Bahsi iptal et', `${fmtNum(bet.amount)} MC${bet.autoCashout ? `, otomatik ${fmtMult(bet.autoCashout)}` : ''}`, p.busy); setStatus(p, 'Bahis alındı', 'chip-mint'); }
    else { setAction(p, 'btn-gold', p.busy ? 'Bahis yapılıyor' : 'Bahis yap', `${fmtNum(p.amount)} MC`, p.busy); setStatus(p, 'Hazır'); }
    return;
  }
  // Çıkış alındı: yanlışlıkla ikinci dokunuş sonraki tura bahis açmasın diye düğme kısa süre sonucu gösterir
  if (bet?.status === 'cashed' && performance.now() - bet.cashedTs < 1300) {
    setAction(p, 'btn-line is-result', `+${fmtNum(bet.payout)} MC`, `${fmtMult(bet.cashedAt)} ile çıktın`, true);
    setStatus(p, 'Kazandın', 'chip-gold');
    return;
  }
  // tur sürüyor ya da bitti: sonraki tura sıra
  if (p.queued) setAction(p, 'btn-line is-queued', 'Sıradaki tur için hazır', 'Vazgeçmek için dokun', p.busy);
  else setAction(p, 'btn-gold', 'Sonraki tura bahis yap', `${fmtNum(p.amount)} MC`, p.busy);
  if (bet?.status === 'cashed') setStatus(p, `Kazandın +${fmtNum(bet.payout)}`, 'chip-gold');
  else if (bet && G.phase === 'crashed') setStatus(p, `Kaybettin −${fmtNum(bet.amount)}`, 'chip-red');
  else if (p.queued) setStatus(p, 'Sırada', 'chip-gold');
  else setStatus(p, G.phase === 'crashed' ? 'Tur bitti' : 'Tur sürüyor');
}

function paintPanels() {
  panels.forEach((p) => paintPanel(p));
  setInGame((G.phase === 'betting' || G.phase === 'running') && [1, 2].some((s) => G.myBets[s] && G.myBets[s].status !== 'cashed'));
}

function record(bet, won, mult) {
  const net = won ? bet.payout - bet.amount : -bet.amount;
  session.items.unshift({ amount: bet.amount, won, mult, net });
  if (session.items.length > 60) session.items.length = 60;
  session.net += net;
  if (sideTab === 'mine') paintSide();
}

/** Çıkış sonucu hem istek yanıtından hem yayından gelebilir; ilk gelen işlenir. */
function settleMine(slot, multiplier, payout, mode) {
  const bet = G.myBets[slot];
  if (!bet || bet.status === 'cashed') return;
  const p = panels.find((x) => x.slot === slot);
  Object.assign(bet, { status: 'cashed', cashedAt: multiplier, payout, cashedTs: performance.now() });
  if (p) p.cashing = 0;
  record(bet, true, multiplier);
  scene.mark(multiplier, fmtMult(multiplier), true);
  popLabel(`+${fmtNum(payout)} MC  ${fmtMult(multiplier)}${mode === 'auto' ? ' (otomatik)' : ''}`, true);
  if (multiplier >= 10 || multiplier >= G.maxMultiplier) { sound.play('win'); celebrate(); }
  else { sound.play('cashout'); if (multiplier >= 2) confetti({ el: p?.action, count: 46, power: 0.8 }); }
  paintPanels();
  setTimeout(() => { if (p) paintPanel(p); }, 1350);
}

async function placeBet(p) {
  const round = G.roundId;
  p.busy = true; paintPanel(p);
  const res = await request('crash:bet', { slot: p.slot, amount: p.amount, autoCashout: p.autoOn ? p.autoValue : 0 });
  p.busy = false;
  if (res.ok) {
    if (G.roundId === round) { G.myBets[p.slot] = { ...res.bet }; sound.play('bet'); }
  } else {
    toast({ title: 'Bahis yapılamadı', body: res.message, tone: 'error' });
    if (res.error === 'INSUFFICIENT_BALANCE') p.setRepeat(false);
  }
  paintPanels();
}

async function cancelBet(p) {
  const round = G.roundId;
  p.busy = true; paintPanel(p);
  const res = await request('crash:cancel', { slot: p.slot });
  p.busy = false;
  if (res.ok) { if (G.roundId === round) G.myBets[p.slot] = null; p.setRepeat(false); }
  else toast({ title: 'İptal edilemedi', body: res.message, tone: 'error' });
  paintPanels();
}

async function cashOut(p, bet) {
  p.cashing = liveMult(); paintPanel(p);
  const res = await request('crash:cashout', { slot: p.slot }, 6000);
  p.cashing = 0;
  if (res.ok) settleMine(p.slot, res.multiplier, res.payout, 'manual');
  else if (bet.status === 'active' || bet.status === 'lost') toast({ title: 'Çıkış alınamadı', body: res.message, tone: 'error' });
  paintPanels();
}

async function act(p) {
  const s = state.auth.status;
  if (s === 'loading') return;
  if (s === 'needsProfile') { openUsernameSetup(); return; }
  if (s === 'banned') { openBanned(); return; }
  if (!loggedIn()) { openAuth('login'); return; }
  if (p.busy || p.cashing || !G.online || p.action.disabled) return;
  const bet = G.myBets[p.slot];
  if (G.phase === 'betting') { if (bet) await cancelBet(p); else await placeBet(p); return; }
  if (G.phase === 'running' && bet?.status === 'active') { await cashOut(p, bet); return; }
  if (G.phase !== 'running' && G.phase !== 'crashed') return;
  p.queued = !p.queued;
  sound.play('click');
  paintPanel(p);
}

/* ------------------------------ Sunucu olayları ------------------------------ */
function applyLimits(limits, maxMultiplier) {
  if (limits) G.limits = { ...G.limits, ...limits };
  if (maxMultiplier) G.maxMultiplier = maxMultiplier;
  for (const p of panels) {
    p.amountInput.min = G.limits.minBet; p.amountInput.max = G.limits.maxBet;
    if (document.activeElement !== p.amountInput) { p.amount = clampAmount(p.amount); p.amountInput.value = p.amount; }
    if (p.autoValue > G.maxMultiplier) { p.autoValue = clampAuto(p.autoValue); p.autoInput.value = p.autoValue.toFixed(2).replace('.', ','); }
  }
}

function applyState(s) {
  Object.assign(G, {
    phase: s.phase, roundId: s.roundId, countdownEndsAt: s.countdownEndsAt, countdownMs: s.countdownMs || 5000, startedAt: s.startedAt, speed: s.speed || 1,
    crashPoint: s.crashPoint || 0, capped: !!s.capped, history: s.history || [], players: s.players || [], playersCount: s.playersCount || 0, totals: s.totals || G.totals
  });
  applyLimits(s.limits, s.maxMultiplier || 100);
  G.myBets = { 1: null, 2: null };
  for (const b of s.myBets || []) G.myBets[b.slot] = { ...b, cashedTs: 0 };
  scene.reset();
  for (const b of s.myBets || []) if (b.status === 'cashed') scene.mark(b.cashedAt, fmtMult(b.cashedAt), true);
  tint = '';
  paintPhase(); paintHistory(); paintSide(); paintPanels(); kick();
}

let subRetry = 0;
async function subscribe() {
  clearTimeout(subRetry);
  const res = await request('crash:subscribe');
  if (res.ok) { G.online = true; applyState(res.state); } else subRetry = setTimeout(subscribe, 4000);
}

function wireSocket() {
  onStatus((s) => {
    if (s === 'online') { subscribe(); return; }
    if (!G.online) return;
    // Kopuk bağlantıda çarpan tahmin edilmez; bahisler sunucuda sürer, bağlanınca gerçek durum gelir
    G.online = false;
    paintPhase(); paintPanels(); kick();
  });
  onSocket('crash:round', (d) => {
    Object.assign(G, { phase: 'betting', roundId: d.roundId, countdownEndsAt: d.countdownEndsAt, countdownMs: d.countdownMs || Math.max(1000, d.countdownEndsAt - serverNow()), crashPoint: 0, capped: false, players: [], playersCount: 0, totals: { bets: 0, amount: 0, paid: 0 }, myBets: { 1: null, 2: null } });
    applyLimits(d.limits, d.maxMultiplier);
    for (const p of panels) p.cashing = 0;
    scene.reset(); lastBeep = 0; tint = '';
    paintPhase(); paintSide(); paintPanels(); kick();
    if (loggedIn()) for (const p of panels) if ((p.queued || p.repeat) && !p.busy) { p.queued = false; placeBet(p); }
  });
  onSocket('crash:start', (d) => {
    Object.assign(G, { phase: 'running', roundId: d.roundId, startedAt: d.startedAt, speed: d.speed || 1 });
    paintPhase(); paintPanels(); paintSide(); kick();
  });
  onSocket('crash:tick', (d) => {
    // sunucu ile sapma büyükse düzelt
    if (G.phase !== 'running' || d.roundId !== G.roundId) return;
    if (Math.abs(multFor(elapsedMs(), G.speed, G.maxMultiplier) - d.m) / d.m > 0.05) G.startedAt = serverNow() - timeFor(d.m, G.speed);
  });
  onSocket('crash:crash', (d) => {
    Object.assign(G, { phase: 'crashed', crashPoint: d.point, capped: !!d.capped });
    if (!d.capped) { scene.explode(); sound.play('crash'); }
    let lost = false;
    for (const p of panels) {
      const b = G.myBets[p.slot];
      if (b && b.status === 'active' && !d.capped) { b.status = 'lost'; lost = true; record(b, false, d.point); }
    }
    if (lost) sound.play('lose');
    pushHistory({ roundId: d.roundId, point: d.point, capped: d.capped });
    paintPhase(); paintSide(); paintPanels(); kick();
  });
  onSocket('crash:players', (d) => {
    if (d.roundId && d.roundId !== G.roundId) return;
    G.players = d.players; G.playersCount = d.playersCount; G.totals = d.totals;
    if (sideTab === 'round') paintSide(); else setText(qs('#crTotals'), G.totals.bets ? `${G.playersCount} oyuncu, ${fmtNum(G.totals.amount)} MC` : 'Bahis yok');
  });
  onSocket('crash:cashout', (d) => {
    if (d.roundId && d.roundId !== G.roundId) return;
    if (d.uid === state.profile?.uid) { settleMine(d.slot, d.multiplier, d.payout, d.mode); return; }
    scene.mark(d.multiplier, '', false);
    if (d.payout >= 1000) popLabel(`${d.username} ${fmtMult(d.multiplier)}`, false);
  });
  onSocket('crash:paused', () => {
    Object.assign(G, { phase: 'paused', players: [], playersCount: 0, totals: { bets: 0, amount: 0, paid: 0 }, myBets: { 1: null, 2: null } });
    scene.reset();
    paintPhase(); paintPanels(); paintSide(); kick();
  });
}

/* ------------------------------ Başlat ------------------------------ */
async function main() {
  const canvas = qs('#crCanvas');
  scene = createScene(canvas);
  scene.resize();
  const refit = () => { if (scene.resize()) kick(); };
  if (typeof ResizeObserver === 'function') new ResizeObserver(refit).observe(canvas);
  window.addEventListener('resize', refit, { passive: true });
  qs('#crBets').append(buildPanel(1), buildPanel(2));
  const tabs = qsa('.cr-side-head .tab');
  tabs.forEach((b) => b.addEventListener('click', () => {
    sideTab = b.dataset.side;
    tabs.forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    qs('#crSide').scrollTop = 0;
    paintSide();
  }));
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(tag) || document.querySelector('.overlay')) return;
    e.preventDefault();
    act(panels[0]);
  });
  paintPhase(); paintPanels();
  wireSocket();
  kick();
  let who = null;
  on('balance', () => paintPanels());
  // Misafirler turu izleyebilir; hesap değişince kendi bahislerimiz sunucudan yeniden alınır
  await initGame({ page: 'crash', rules, onReady: () => {
    const uid = state.profile?.uid || '';
    if (!uid) for (const p of panels) { p.queued = false; p.cashing = 0; }
    paintPanels();
    if (who !== uid && G.online) subscribe();
    who = uid;
  } });
}

main().catch((error) => console.error('[Crash] başlatılamadı', error));
