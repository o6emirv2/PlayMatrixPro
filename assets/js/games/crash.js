/* Crash istemcisi: tur olaylarını dinler, çarpanı sunucu saatiyle hesaplar, iki bahis paneli yönetir. */
import { h, icon, qs, qsa, fmtNum, fmtMult, prefersReducedMotion } from '../core/dom.js?v=4';
import { state, on } from '../core/store.js?v=4';
import { onSocket, request, onStatus } from '../core/socket.js?v=4';
import { serverNow } from '../core/config.js?v=4';
import { toast, avatar } from '../core/ui.js?v=4';
import { sound } from '../core/sound.js?v=4';
import { openAuth } from '../home/authui.js?v=4';
import { initGame } from './shell.js?v=4';

const GROWTH = 0.00006;
const RULES = [
  ['Bahis:', 'Geri sayım sürerken bahsini yap. İki ayrı panelle aynı tura iki bahis koyabilirsin.'],
  ['Çıkış:', 'Tur başlayınca çarpan 1,00x\'ten yükselir. Patlamadan önce "Çıkış al" dersen bahsin o anki çarpanla çarpılarak hesabına geçer.'],
  ['Otomatik çıkış:', 'Belirlediğin çarpana ulaşıldığında sunucu senin yerine çıkış alır; bağlantın kopsa bile çalışır. Değer patlama noktasından küçük olmalı.'],
  ['Maksimum çarpan:', 'Tur en fazla 100x\'e çıkar. 100x\'e ulaşılırsa açık bahisler 100x\'ten otomatik kapanır.'],
  ['Adil sonuç:', 'Patlama noktası tur başlamadan sunucuda belirlenir ve tur boyunca değişmez.'],
  ['Güvence:', 'Sunucu yeniden başlarsa yarım kalan bahisler otomatik iade edilir.'],
  ['Seviye:', 'Bu oyunda harcadığın her MC seviyene ve haftalık aktifliğine sayılır.']
];

const G = { phase: 'idle', roundId: '', countdownEndsAt: 0, startedAt: 0, speed: 1, maxMultiplier: 100, crashPoint: 0, capped: false, history: [], players: [], playersCount: 0, totals: { bets: 0, amount: 0, paid: 0 }, limits: { minBet: 10, maxBet: 5000, maxWinPerBet: 500000 }, myBets: { 1: null, 2: null }, roundStartBetting: 0 };
const panels = [];
let canvas; let ctx; let dpr = 1; let raf = 0; let particles = [];
let sideTab = 'round';

const multAt = (ms) => Math.min(G.maxMultiplier, Math.exp(GROWTH * (G.speed || 1) * Math.max(0, ms)));
const liveMult = () => (G.phase === 'running' ? Math.floor(multAt(serverNow() - G.startedAt) * 100) / 100 : G.phase === 'crashed' ? G.crashPoint : 1);
const loggedIn = () => state.auth.status === 'ready' && !!state.profile;

/* ------------------------------ Çizim ------------------------------ */
function resize() {
  dpr = Math.min(2, window.devicePixelRatio || 1);
  const r = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.round(r.width * dpr));
  canvas.height = Math.max(1, Math.round(r.height * dpr));
}

function niceSteps(maxM) {
  const candidates = [1.2, 1.5, 2, 3, 5, 10, 20, 50, 100];
  return candidates.filter((c) => c < maxM).slice(-4);
}

function draw() {
  const W = canvas.width; const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const padL = 48 * dpr; const padB = 30 * dpr; const padT = 24 * dpr; const padR = 24 * dpr;
  const running = G.phase === 'running';
  const crashed = G.phase === 'crashed';
  const elapsed = running ? serverNow() - G.startedAt : crashed ? Math.log(Math.max(1, G.crashPoint)) / (GROWTH * (G.speed || 1)) : 0;
  const current = running ? multAt(elapsed) : crashed ? G.crashPoint : 1;
  const xRange = Math.max(10000, elapsed * 1.1);
  const yMax = Math.max(2, current * 1.15);
  const px = (t) => padL + (t / xRange) * (W - padL - padR);
  const py = (m) => H - padB - ((m - 1) / (yMax - 1)) * (H - padB - padT);
  // ızgara + etiketler
  ctx.font = `${11 * dpr}px Figtree, system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  for (const m of niceSteps(yMax)) {
    const y = py(m);
    ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = dpr;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillStyle = 'rgba(200,205,220,0.5)'; ctx.textAlign = 'right';
    ctx.fillText(`${String(m).replace('.', ',')}x`, padL - 8 * dpr, y);
  }
  const secStep = xRange > 60000 ? 20000 : xRange > 30000 ? 10000 : 5000;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let t = secStep; t < xRange; t += secStep) {
    const x = px(t);
    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, H - padB); ctx.stroke();
    ctx.fillStyle = 'rgba(200,205,220,0.42)';
    ctx.fillText(`${Math.round(t / 1000)} sn`, x, H - padB + 8 * dpr);
  }
  if (!running && !crashed) return;
  const color = crashed ? '255,93,115' : current >= G.maxMultiplier ? '255,255,255' : '188,237,5';
  const steps = 120;
  const path = () => { ctx.beginPath(); ctx.moveTo(px(0), py(1)); for (let i = 1; i <= steps; i += 1) { const t = (elapsed * i) / steps; ctx.lineTo(px(t), py(multAt(t))); } };
  path();
  ctx.lineTo(px(elapsed), H - padB); ctx.lineTo(px(0), H - padB); ctx.closePath();
  const g = ctx.createLinearGradient(0, padT, 0, H - padB);
  g.addColorStop(0, `rgba(${color},0.26)`); g.addColorStop(1, `rgba(${color},0)`);
  ctx.fillStyle = g; ctx.fill();
  path();
  ctx.strokeStyle = `rgb(${color})`; ctx.lineWidth = 3.5 * dpr; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.shadowColor = `rgba(${color},0.8)`; ctx.shadowBlur = 16 * dpr; ctx.stroke(); ctx.shadowBlur = 0;
  const tipX = px(elapsed); const tipY = py(current);
  if (!crashed) {
    const glow = ctx.createRadialGradient(tipX, tipY, 0, tipX, tipY, 22 * dpr);
    glow.addColorStop(0, 'rgba(214, 255, 77,0.95)'); glow.addColorStop(1, 'rgba(214, 255, 77,0)');
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(tipX, tipY, 22 * dpr, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#FFF6D8'; ctx.beginPath(); ctx.arc(tipX, tipY, 5 * dpr, 0, Math.PI * 2); ctx.fill();
  }
  // patlama parçacıkları
  if (particles.length) {
    const now = performance.now();
    particles = particles.filter((p) => now - p.t0 < 900);
    for (const p of particles) {
      const k = (now - p.t0) / 900;
      ctx.fillStyle = `rgba(${p.c},${1 - k})`;
      ctx.beginPath(); ctx.arc(tipX + p.vx * k * 60 * dpr, tipY + p.vy * k * 60 * dpr + k * k * 40 * dpr, (3 - 2 * k) * dpr, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function burst() {
  if (prefersReducedMotion()) return;
  const t0 = performance.now();
  particles = Array.from({ length: 26 }, () => { const a = Math.random() * Math.PI * 2; const s = 0.4 + Math.random(); return { vx: Math.cos(a) * s, vy: Math.sin(a) * s, t0, c: Math.random() > 0.4 ? '255,93,115' : '255,224,138' }; });
}

/* ------------------------------ Okuma alanı ------------------------------ */
function paintReadout() {
  const multEl = qs('#crMult'); const phaseEl = qs('#crPhase'); const subEl = qs('#crSub'); const bar = qs('#crCountbar');
  if (G.phase === 'running') {
    const m = liveMult();
    multEl.textContent = fmtMult(m);
    multEl.className = `cr-mult display num ${m >= G.maxMultiplier ? 'is-max' : ''}`;
    phaseEl.textContent = 'Tur devam ediyor';
    subEl.textContent = G.playersCount ? `${G.playersCount} oyuncu masada` : '';
    bar.hidden = true;
  } else if (G.phase === 'betting') {
    const left = Math.max(0, G.countdownEndsAt - serverNow());
    multEl.textContent = `${(left / 1000).toFixed(1).replace('.', ',')}`;
    multEl.className = 'cr-mult display num is-wait';
    phaseEl.textContent = 'Bahisler açık';
    subEl.textContent = 'saniye sonra tur başlıyor';
    bar.hidden = false;
    const total = Math.max(1, G.countdownEndsAt - G.roundStartBetting);
    bar.firstElementChild.style.setProperty('--pct', `${Math.max(0, Math.min(100, (left / total) * 100))}%`);
  } else if (G.phase === 'crashed') {
    multEl.textContent = fmtMult(G.crashPoint);
    multEl.className = `cr-mult display num ${G.capped ? 'is-max' : 'is-crashed'}`;
    phaseEl.textContent = G.capped ? 'Maksimum çarpan' : 'Patladı';
    subEl.textContent = G.capped ? 'Açık bahisler 100x\'ten kapatıldı' : 'Yeni tur birazdan';
    bar.hidden = true;
  } else if (G.phase === 'paused') {
    multEl.textContent = 'Ara'; multEl.className = 'cr-mult display num is-wait';
    phaseEl.textContent = 'Crash durduruldu'; subEl.textContent = 'Kısa süre sonra yeniden başlayacak.'; bar.hidden = true;
  } else {
    phaseEl.textContent = 'Bağlanılıyor'; subEl.textContent = '';
  }
}

function loop() {
  paintReadout();
  draw();
  if (G.phase === 'running') for (const p of panels) if (G.myBets[p.slot]?.status === 'active') paintPanel(p, true);
  raf = (G.phase === 'running' || G.phase === 'betting' || particles.length) ? requestAnimationFrame(loop) : 0;
}
function kick() { if (!raf) raf = requestAnimationFrame(loop); }

/* ------------------------------ Geçmiş ve oyuncular ------------------------------ */
function chipClass(p, capped) { return capped ? 'is-max' : p >= 10 ? 'is-high' : p >= 2 ? 'is-mid' : ''; }
function paintHistory(isNew = false) {
  const box = qs('#crHistory');
  box.replaceChildren(h('span', { class: 'mini-label', style: { 'margin-right': '4px' } }, 'Son turlar'), ...G.history.slice(0, 30).map((r, i) => h('span', { class: `cr-chip ${chipClass(r.point, r.capped)} ${isNew && i === 0 ? 'is-new' : ''}`, title: `Tur ${r.roundId}` }, fmtMult(r.point))));
}

function paintSide() {
  const body = qs('#crSide');
  qs('#crTotals').textContent = G.totals.bets ? `${G.playersCount} oyuncu, ${fmtNum(G.totals.amount)} MC` : 'Bahis yok';
  if (sideTab === 'history') {
    body.replaceChildren(...(G.history.length ? G.history.slice(0, 30).map((r) => h('div', { class: 'cr-hist-row' }, h('span', { class: 'faint' }, r.roundId.slice(-6).toUpperCase()), h('span', { class: `cr-chip ${chipClass(r.point, r.capped)}` }, fmtMult(r.point)))) : [h('div', { class: 'empty' }, icon('history'), h('span', {}, 'Henüz tur oynanmadı.'))]));
    return;
  }
  if (!G.players.length) { body.replaceChildren(h('div', { class: 'empty' }, icon('users'), h('span', {}, G.phase === 'betting' ? 'İlk bahsi sen yap.' : 'Bu turda bahis yok.'))); return; }
  const me = state.profile?.uid;
  body.replaceChildren(...G.players.map((p) => {
    const lost = G.phase === 'crashed' && p.status !== 'cashed';
    const res = p.status === 'cashed'
      ? h('span', { class: 'cr-row-res is-win' }, `+${fmtNum(p.payout)}`, h('small', {}, fmtMult(p.cashedAt)))
      : lost ? h('span', { class: 'cr-row-res is-loss' }, `-${fmtNum(p.amount)}`) : h('span', { class: 'cr-row-res faint' }, '…');
    return h('div', { class: `cr-row ${p.uid === me ? 'is-mine' : ''}` }, avatar({ avatar: p.avatar, frame: p.frame, size: 32 }), h('span', { class: 'cr-row-name' }, h('strong', {}, p.username + (p.slot === 2 ? ' (2)' : '')), h('span', {}, `${fmtNum(p.amount)} MC`)), res);
  }));
}

function popLabel(text, mine) {
  const el = h('span', { class: `cr-pop ${mine ? '' : 'is-other'}`, style: { top: `${18 + Math.random() * 40}%` } }, text);
  qs('#crFloat').append(el);
  setTimeout(() => el.remove(), 2700);
}

/* ------------------------------ Bahis panelleri ------------------------------ */
function loadPrefs(slot) {
  try { return JSON.parse(localStorage.getItem(`pm_crash_${slot}`) || '{}'); } catch { return {}; }
}
function savePrefs(p) {
  try { localStorage.setItem(`pm_crash_${p.slot}`, JSON.stringify({ amount: p.amount, autoOn: p.autoOn, autoValue: p.autoValue, repeat: p.repeat })); } catch (_) { /* yoksay */ }
}
const clampAmount = (v) => Math.min(G.limits.maxBet, Math.max(G.limits.minBet, Math.trunc(Number(v) || G.limits.minBet)));

function buildPanel(slot) {
  const prefs = loadPrefs(slot);
  const p = { slot, amount: clampAmount(prefs.amount || (slot === 1 ? 100 : 50)), autoOn: prefs.autoOn ?? slot === 2, autoValue: prefs.autoValue || 2, repeat: !!prefs.repeat, queued: false, busy: false };
  const amountInput = h('input', { type: 'number', inputmode: 'numeric', min: G.limits.minBet, max: G.limits.maxBet, value: p.amount, 'aria-label': `Bahis ${slot} tutarı` });
  const setAmount = (v) => { p.amount = clampAmount(v); amountInput.value = p.amount; savePrefs(p); paintPanel(p); };
  amountInput.addEventListener('change', () => setAmount(amountInput.value));
  const step = (dir) => { const a = p.amount; const s = a >= 1000 ? 100 : a >= 100 ? 10 : 1; setAmount(a + dir * s); };
  const autoSwitch = h('input', { type: 'checkbox', checked: p.autoOn || undefined, 'aria-label': 'Otomatik çıkış' });
  const autoInput = h('input', { type: 'number', step: '0.01', min: '1.01', max: String(G.maxMultiplier), value: Number(p.autoValue).toFixed(2), inputmode: 'decimal', 'aria-label': 'Otomatik çıkış çarpanı', disabled: !p.autoOn || undefined });
  autoSwitch.addEventListener('change', () => { p.autoOn = autoSwitch.checked; autoInput.disabled = !p.autoOn; savePrefs(p); });
  autoInput.addEventListener('change', () => { const v = Math.min(G.maxMultiplier, Math.max(1.01, Number(String(autoInput.value).replace(',', '.')) || 2)); p.autoValue = Math.round(v * 100) / 100; autoInput.value = p.autoValue.toFixed(2); savePrefs(p); });
  const repeat = h('input', { type: 'checkbox', checked: p.repeat || undefined });
  repeat.addEventListener('change', () => { p.repeat = repeat.checked; savePrefs(p); if (p.repeat && !G.myBets[slot] && G.phase === 'betting') act(p); });
  const status = h('span', { class: 'chip' }, 'Hazır');
  const action = h('button', { class: 'btn btn-gold bet-action', type: 'button' });
  action.addEventListener('click', () => act(p));
  const el = h('div', { class: 'bet' },
    h('div', { class: 'bet-head' }, h('span', { class: 'bet-title' }, `Bahis ${slot}`), status),
    h('div', { class: 'bet-grid' },
      h('div', { class: 'bet-col' },
        h('span', { class: 'mini-label' }, 'Tutar (MC)'),
        h('div', { class: 'amount' }, h('button', { type: 'button', 'aria-label': 'Azalt', on: { click: () => step(-1) } }, '−'), amountInput, h('button', { type: 'button', 'aria-label': 'Artır', on: { click: () => step(1) } }, '+')),
        h('div', { class: 'quick' },
          h('button', { type: 'button', on: { click: () => setAmount(Math.floor(p.amount / 2)) } }, '½'),
          h('button', { type: 'button', on: { click: () => setAmount(p.amount * 2) } }, '2x'),
          h('button', { type: 'button', on: { click: () => setAmount(G.limits.minBet) } }, 'Min'),
          h('button', { type: 'button', on: { click: () => setAmount(Math.min(G.limits.maxBet, state.profile?.balance || G.limits.maxBet)) } }, 'Maks'))),
      h('div', { class: 'bet-col' },
        h('div', { class: 'auto-row' }, h('label', {}, 'Otomatik çıkış'), h('span', { class: 'switch' }, autoSwitch, h('span'))),
        h('div', { class: 'auto-input' }, autoInput, h('span', {}, 'x')),
        h('div', { class: 'quick' }, ...[1.5, 2, 5, 10].map((v) => h('button', { type: 'button', on: { click: () => { p.autoOn = true; autoSwitch.checked = true; autoInput.disabled = false; p.autoValue = v; autoInput.value = v.toFixed(2); savePrefs(p); } } }, `${String(v).replace('.', ',')}x`))))),
    action,
    h('div', { class: 'bet-foot' }, h('label', {}, repeat, 'Her turda tekrarla'), h('span', {}, `Bahis ${fmtNum(G.limits.minBet)} – ${fmtNum(G.limits.maxBet)} MC`)));
  Object.assign(p, { el, action, status, amountInput, autoInput, autoSwitch });
  panels.push(p);
  return el;
}

function paintPanel(p, liveOnly = false) {
  const bet = G.myBets[p.slot];
  const a = p.action;
  if (liveOnly && bet?.status === 'active' && G.phase === 'running') {
    const m = liveMult();
    a.replaceChildren(h('b', {}, `Çıkış al ${fmtMult(m)}`), h('small', {}, `+${fmtNum(Math.floor(bet.amount * m))} MC`));
    return;
  }
  p.el.classList.toggle('is-live', bet?.status === 'active' && G.phase === 'running');
  p.el.classList.toggle('is-placed', !!bet && G.phase === 'betting');
  a.disabled = p.busy;
  a.className = 'btn btn-gold bet-action';
  const lock = !!bet && bet.status !== 'cashed' && G.phase !== 'crashed';
  [p.amountInput, p.autoInput, p.autoSwitch].forEach((el) => { el.disabled = lock || (el === p.autoInput && !p.autoOn); });
  if (!loggedIn()) { a.replaceChildren('Giriş yap ve oyna'); p.status.textContent = 'Misafir'; p.status.className = 'chip'; return; }
  if (G.phase === 'paused' || G.phase === 'idle') { a.disabled = true; a.replaceChildren('Crash durduruldu'); p.status.textContent = 'Beklemede'; p.status.className = 'chip'; return; }
  if (bet && bet.status === 'cashed') {
    a.className = 'btn btn-line bet-action'; a.disabled = true;
    a.replaceChildren(h('span', {}, `Çıkış alındı ${fmtMult(bet.cashedAt)}`), h('small', {}, `+${fmtNum(bet.payout)} MC`));
    p.status.textContent = 'Kazandın'; p.status.className = 'chip chip-gold';
    return;
  }
  if (G.phase === 'betting') {
    if (bet) {
      a.className = 'btn btn-line bet-action';
      a.replaceChildren(h('span', {}, 'Bahsi iptal et'), h('small', {}, `${fmtNum(bet.amount)} MC${bet.autoCashout ? `, otomatik ${fmtMult(bet.autoCashout)}` : ''}`));
      p.status.textContent = 'Bahis alındı'; p.status.className = 'chip chip-mint';
    } else {
      a.replaceChildren(h('span', {}, 'Bahis yap'), h('small', {}, `${fmtNum(p.amount)} MC`));
      p.status.textContent = 'Hazır'; p.status.className = 'chip';
    }
    return;
  }
  if (G.phase === 'running') {
    if (bet && bet.status === 'active') {
      a.className = 'btn bet-action is-cashout';
      const m = liveMult();
      a.replaceChildren(h('b', {}, `Çıkış al ${fmtMult(m)}`), h('small', {}, `+${fmtNum(Math.floor(bet.amount * m))} MC`));
      p.status.textContent = bet.autoCashout ? `Otomatik ${fmtMult(bet.autoCashout)}` : 'Oyunda'; p.status.className = 'chip chip-mint';
      return;
    }
  }
  // tur sürüyor veya bitti, bu panelde bahis yok: sonraki tura sıra
  if (p.queued) {
    a.className = 'btn btn-line bet-action';
    a.replaceChildren(h('span', {}, 'Sıradaki tur için hazır'), h('small', {}, 'Vazgeçmek için dokun'));
    p.status.textContent = 'Sırada'; p.status.className = 'chip chip-gold';
  } else {
    a.replaceChildren(h('span', {}, 'Sonraki tura bahis yap'), h('small', {}, `${fmtNum(p.amount)} MC`));
    p.status.textContent = G.phase === 'crashed' ? (bet ? 'Kaybettin' : 'Tur bitti') : 'Tur sürüyor';
    p.status.className = bet && G.phase === 'crashed' ? 'chip chip-red' : 'chip';
  }
}

function paintPanels() { panels.forEach((p) => paintPanel(p)); }

async function placeBet(p) {
  p.busy = true; paintPanel(p);
  const res = await request('crash:bet', { slot: p.slot, amount: p.amount, autoCashout: p.autoOn ? p.autoValue : 0 });
  p.busy = false;
  if (!res.ok) {
    toast({ title: 'Bahis yapılamadı', body: res.message, tone: 'error' });
    if (res.error === 'INSUFFICIENT_BALANCE') { p.repeat = false; savePrefs(p); }
  } else { G.myBets[p.slot] = { ...res.bet }; sound.play('bet'); }
  paintPanel(p);
}

async function act(p) {
  if (!loggedIn()) { openAuth('login'); return; }
  if (p.busy) return;
  const bet = G.myBets[p.slot];
  if (G.phase === 'betting') {
    if (bet) {
      p.busy = true; paintPanel(p);
      const res = await request('crash:cancel', { slot: p.slot });
      p.busy = false;
      if (res.ok) { G.myBets[p.slot] = null; p.repeat = false; savePrefs(p); const r = p.el.querySelector('.bet-foot input'); if (r) r.checked = false; }
      else toast({ title: 'İptal edilemedi', body: res.message, tone: 'error' });
      paintPanel(p);
      return;
    }
    await placeBet(p);
    return;
  }
  if (G.phase === 'running' && bet && bet.status === 'active') {
    p.busy = true;
    const res = await request('crash:cashout', { slot: p.slot }, 6000);
    p.busy = false;
    if (res.ok) {
      Object.assign(bet, { status: 'cashed', cashedAt: res.multiplier, payout: res.payout });
      sound.play('cashout');
      popLabel(`+${fmtNum(res.payout)} MC  ${fmtMult(res.multiplier)}`, true);
    } else if (bet.status === 'active') toast({ title: 'Çıkış alınamadı', body: res.message, tone: 'error' });
    paintPanel(p);
    return;
  }
  p.queued = !p.queued;
  paintPanel(p);
}

/* ------------------------------ Sunucu olayları ------------------------------ */
function applyState(s) {
  Object.assign(G, {
    phase: s.phase, roundId: s.roundId, countdownEndsAt: s.countdownEndsAt, startedAt: s.startedAt, speed: s.speed || 1, maxMultiplier: s.maxMultiplier || 100,
    crashPoint: s.crashPoint || 0, capped: !!s.capped, history: s.history || [], players: s.players || [], playersCount: s.playersCount || 0, totals: s.totals || G.totals, limits: s.limits || G.limits
  });
  G.roundStartBetting = serverNow();
  G.myBets = { 1: null, 2: null };
  for (const b of s.myBets || []) G.myBets[b.slot] = b;
  panels.forEach((p) => { p.amountInput.min = G.limits.minBet; p.amountInput.max = G.limits.maxBet; p.amount = clampAmount(p.amount); p.amountInput.value = p.amount; p.autoInput.max = String(G.maxMultiplier); });
  paintHistory(); paintSide(); paintPanels(); kick();
}

async function subscribe() {
  const res = await request('crash:subscribe');
  if (res.ok) applyState(res.state);
}

function wireSocket() {
  onStatus((s) => { if (s === 'online') subscribe(); });
  onSocket('crash:round', (d) => {
    G.phase = 'betting'; G.roundId = d.roundId; G.countdownEndsAt = d.countdownEndsAt; G.crashPoint = 0; G.capped = false; G.players = []; G.playersCount = 0; G.totals = { bets: 0, amount: 0, paid: 0 };
    G.roundStartBetting = serverNow();
    if (d.maxMultiplier) G.maxMultiplier = d.maxMultiplier;
    G.myBets = { 1: null, 2: null };
    paintSide(); paintPanels(); kick();
    if (loggedIn()) for (const p of panels) if (p.queued || p.repeat) { p.queued = false; placeBet(p); }
  });
  onSocket('crash:start', (d) => { G.phase = 'running'; G.roundId = d.roundId; G.startedAt = d.startedAt; G.speed = d.speed || 1; paintPanels(); paintSide(); kick(); });
  onSocket('crash:tick', (d) => {
    // sunucu ile sapma büyükse düzelt
    if (G.phase !== 'running' || d.roundId !== G.roundId) return;
    const local = multAt(serverNow() - G.startedAt);
    if (Math.abs(local - d.m) / d.m > 0.05) G.startedAt = serverNow() - Math.log(d.m) / (GROWTH * G.speed);
  });
  onSocket('crash:crash', (d) => {
    G.phase = 'crashed'; G.crashPoint = d.point; G.capped = !!d.capped;
    G.history = [{ roundId: d.roundId, point: d.point, capped: d.capped }, ...G.history].slice(0, 50);
    if (!d.capped) { burst(); sound.play('crash'); }
    for (const p of panels) { const b = G.myBets[p.slot]; if (b && b.status === 'active' && !d.capped) { b.status = 'lost'; sound.play('lose'); } }
    paintHistory(true); paintSide(); paintPanels(); kick();
  });
  onSocket('crash:players', (d) => { if (d.roundId && d.roundId !== G.roundId) return; G.players = d.players; G.playersCount = d.playersCount; G.totals = d.totals; paintSide(); });
  onSocket('crash:cashout', (d) => {
    const mine = d.uid === state.profile?.uid;
    if (mine) {
      const b = G.myBets[d.slot];
      if (b && b.status !== 'cashed') { Object.assign(b, { status: 'cashed', cashedAt: d.multiplier, payout: d.payout }); sound.play('cashout'); popLabel(`+${fmtNum(d.payout)} MC  ${fmtMult(d.multiplier)}${d.mode === 'auto' ? ' (otomatik)' : ''}`, true); }
      paintPanels();
    } else if (d.payout >= 1000) popLabel(`${d.username} ${fmtMult(d.multiplier)}`, false);
  });
  onSocket('crash:paused', () => { G.phase = 'paused'; paintPanels(); paintReadout(); draw(); });
}

/* ------------------------------ Başlat ------------------------------ */
async function main() {
  canvas = qs('#crCanvas');
  ctx = canvas.getContext('2d');
  resize();
  window.addEventListener('resize', () => { resize(); draw(); });
  qs('#crBets').append(buildPanel(1), buildPanel(2));
  qsa('.cr-side-head .tab').forEach((b) => b.addEventListener('click', () => { sideTab = b.dataset.side; qsa('.cr-side-head .tab').forEach((x) => x.setAttribute('aria-selected', String(x === b))); paintSide(); }));
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat) return;
    const tag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(tag) || document.querySelector('.overlay')) return;
    e.preventDefault();
    act(panels[0]);
  });
  wireSocket();
  paintReadout(); draw(); paintPanels();
  // Misafirler turu izleyebilir; bahis için paneller giriş ister.
  await initGame({ page: 'crash', rules: RULES, onReady: () => { paintPanels(); if (state.auth.status === 'ready') subscribe(); } });
  on('wallet', () => paintPanels());
}

main().catch((error) => console.error('[Crash] başlatılamadı', error));
