/* Günlük çark: küçük önizleme + çevirme penceresi (sonuç sunucuda belirlenir, animasyon sonuca gider). */
import { h, icon, fmtNum, withLoading, countdown, prefersReducedMotion } from '../core/dom.js?v=7';
import { api } from '../core/api.js?v=7';
import { serverNow } from '../core/config.js?v=7';
import { state, setBalance, holdBalance, emit } from '../core/store.js?v=7';
import { openModal, toast, toastError } from '../core/ui.js?v=7';
import { sound } from '../core/sound.js?v=7';
import { confetti } from '../core/fx.js?v=7';

/** Dilim renkleri: [iç, dış, yazı]. */
const COLORS = [
  ['#E9FF8F', '#A9D800', '#15180A'],
  ['#A98CFF', '#5B2FD6', '#FFFFFF'],
  ['#7BEEFF', '#17B4DF', '#04202B'],
  ['#FF8DBB', '#CF1C69', '#FFFFFF'],
  ['#FFDD85', '#F79A0A', '#2A1600'],
  ['#7FBCFF', '#1E5BE0', '#FFFFFF'],
  ['#86F7C8', '#18C784', '#03231A'],
  ['#FFA98B', '#D93A2B', '#FFFFFF']
];
const TAU = Math.PI * 2;
const faces = new Map(); // dilimler değişmedikçe çark yüzü bir kez çizilir, sonra yalnızca döndürülür

function colorAt(i, n) {
  if (n % COLORS.length === 1 && i === n - 1) return COLORS[4]; // ilk ve son dilim aynı renkte yan yana gelmesin
  return COLORS[i % COLORS.length];
}

function face(size, segments) {
  const key = `${size}:${segments.map((s) => s.amount).join(',')}`;
  if (faces.has(key)) return faces.get(key);
  const cv = document.createElement('canvas');
  cv.width = size; cv.height = size;
  const c = cv.getContext('2d');
  const r = size / 2;
  const n = segments.length || 8;
  const arc = TAU / n;
  const edge = r * 0.9;
  c.translate(r, r);
  for (let i = 0; i < n; i += 1) {
    const start = -Math.PI / 2 + i * arc - arc / 2;
    const [inner, outer, ink] = colorAt(i, n);
    const g = c.createRadialGradient(0, 0, edge * 0.12, 0, 0, edge);
    g.addColorStop(0, inner); g.addColorStop(0.55, outer); g.addColorStop(1, outer);
    c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, edge, start, start + arc); c.closePath();
    c.fillStyle = g; c.fill();
    c.strokeStyle = 'rgba(255,255,255,.4)'; c.lineWidth = Math.max(1, size / 260); c.stroke();
    c.save();
    c.rotate(start + arc / 2);
    c.fillStyle = ink;
    c.textAlign = 'right'; c.textBaseline = 'middle';
    c.font = `800 ${Math.round(size * (n > 9 ? 0.046 : 0.054))}px Figtree, system-ui, sans-serif`;
    c.fillText(fmtNum(segments[i]?.amount || 0), edge * 0.92, 0);
    c.restore();
  }
  // göbeğe doğru hafif gölge: yüzeye derinlik verir
  const shade = c.createRadialGradient(0, 0, 0, 0, 0, edge);
  shade.addColorStop(0, 'rgba(0,0,0,.42)'); shade.addColorStop(0.34, 'rgba(0,0,0,0)'); shade.addColorStop(0.93, 'rgba(0,0,0,0)'); shade.addColorStop(1, 'rgba(0,0,0,.3)');
  c.fillStyle = shade; c.beginPath(); c.arc(0, 0, edge, 0, TAU); c.fill();
  if (faces.size > 6) faces.clear();
  faces.set(key, cv);
  return cv;
}

/** lights: ışık zincirinin fazı; win: kazanan dilim (-1 yok); pulse: kazanan dilimin parlaklığı (0–1). */
export function drawWheel(canvas, segments, rotation = 0, { lights = 0, win = -1, pulse = 0 } = {}) {
  const ctx = canvas.getContext('2d');
  const size = canvas.width;
  const r = size / 2;
  const n = segments.length || 8;
  const arc = TAU / n;
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.translate(r, r);
  // dış çember
  const ring = ctx.createLinearGradient(0, -r, 0, r);
  ring.addColorStop(0, '#4A525C'); ring.addColorStop(0.5, '#1B1F24'); ring.addColorStop(1, '#343B43');
  ctx.beginPath(); ctx.arc(0, 0, r - 1, 0, TAU); ctx.fillStyle = ring; ctx.fill();
  ctx.save();
  ctx.rotate(rotation);
  ctx.drawImage(face(size, segments), -r, -r);
  if (win >= 0) {
    // kaybeden dilimler söner, kazanan dilim parlar
    const start = -Math.PI / 2 + win * arc - arc / 2;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, r * 0.9, start + arc, start + TAU); ctx.closePath();
    ctx.fillStyle = `rgba(10,12,15,${0.52})`; ctx.fill();
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, r * 0.9, start, start + arc); ctx.closePath();
    ctx.fillStyle = `rgba(255,255,255,${0.3 * pulse})`; ctx.fill();
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = size / 110; ctx.stroke();
  }
  ctx.restore();
  // çemberdeki ışıklar
  const bulbs = 24;
  for (let i = 0; i < bulbs; i += 1) {
    const a = (i / bulbs) * TAU - Math.PI / 2;
    const on = (i + Math.floor(lights)) % 2 === 0;
    const x = Math.cos(a) * r * 0.95; const y = Math.sin(a) * r * 0.95;
    if (on) { const g = ctx.createRadialGradient(x, y, 0, x, y, size * 0.026); g.addColorStop(0, 'rgba(214,255,77,.75)'); g.addColorStop(1, 'rgba(214,255,77,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, size * 0.026, 0, TAU); ctx.fill(); }
    ctx.beginPath(); ctx.arc(x, y, size * 0.0105, 0, TAU);
    ctx.fillStyle = on ? '#F3FFC4' : '#7A8A2A'; ctx.fill();
  }
  ctx.restore();
}

export function renderMiniWheel() {
  const canvas = document.getElementById('wheelMini');
  if (!canvas) return;
  const segs = state.config?.wheel?.segments || [];
  if (segs.length) drawWheel(canvas, segs, -0.2);
}

export function openWheel(onDone, { onVerify = null, onUsed = null } = {}) {
  const segs = state.config?.wheel?.segments || state.wheel?.segments || [];
  if (!segs.length) { toast({ title: 'Çark henüz hazır değil', body: 'Birkaç saniye sonra tekrar dene.' }); return null; }
  const canvas = h('canvas', { width: 720, height: 720, 'aria-hidden': 'true' });
  const pin = h('span', { class: 'wheel-pin' });
  const stage = h('div', { class: 'wheel-stage' }, h('span', { class: 'wheel-rays', 'aria-hidden': 'true' }), canvas, pin, h('span', { class: 'wheel-hub' }, h('img', { src: '/assets/img/crest-96.webp', alt: '' })));
  const result = h('div', { class: 'wheel-result', 'aria-live': 'polite' });
  const spinBtn = h('button', { class: 'btn btn-gold btn-lg wheel-spin', type: 'button' }, icon('zap'), 'Çevir');
  const actions = h('div', { class: 'wheel-actions' }, spinBtn);
  const w = state.wheel;
  if (w && !w.available) {
    spinBtn.disabled = true;
    result.replaceChildren(h('span', { class: 'muted' }, w.spunToday ? `Bugünkü hakkını kullandın (${fmtNum(w.lastPrize)} MC). Yeni hak ${countdown(w.nextResetAt - serverNow())} sonra.` : 'Çark şu an kapalı.'));
  } else if (state.config?.wheel?.requireVerified && !state.profile?.emailVerified) {
    spinBtn.disabled = true;
    result.replaceChildren(h('span', { class: 'muted' }, 'Çarkı çevirmek için önce e-posta adresini doğrula.'));
    if (onVerify) actions.append(h('button', { class: 'btn btn-line btn-lg', type: 'button', on: { click: () => { modal.close(); onVerify(); } } }, icon('mail-check'), 'E-postamı doğrula'));
  } else {
    result.replaceChildren(h('span', { class: 'muted' }, `${fmtNum(Math.min(...segs.map((s) => s.amount)))} ile ${fmtNum(Math.max(...segs.map((s) => s.amount)))} MC arası bir ödül seni bekliyor.`));
  }
  let rotation = 0;
  drawWheel(canvas, segs, rotation);
  let alive = true; let spinning = false; let win = -1; let ambient = 0;
  // Beklerken ışıklar yavaşça yer değiştirir, kazanınca dilim nabız gibi parlar
  const idle = (now) => {
    ambient = 0;
    if (!alive || spinning) return;
    drawWheel(canvas, list, rotation, { lights: now / (win >= 0 ? 160 : 520), win, pulse: win >= 0 ? (Math.sin(now / 170) + 1) / 2 : 0 });
    ambient = requestAnimationFrame(idle);
  };
  let list = segs;
  const modal = openModal({ title: 'Günlük çark', content: h('div', { class: 'wheel-box' }, stage, result, actions), className: 'dialog-wheel', onClose: () => { alive = false; cancelAnimationFrame(ambient); } });
  if (!prefersReducedMotion()) ambient = requestAnimationFrame(idle);

  spinBtn.addEventListener('click', async () => {
    const release = holdBalance(); // ödül, çark durana kadar bakiyede görünmesin
    let r = null;
    await withLoading(spinBtn, async () => {
      try { r = await api.post('/api/rewards/wheel/spin'); }
      catch (error) {
        toastError(error, 'Çark çevrilemedi');
        if (error.code === 'WHEEL_USED') { modal.close(); onUsed?.(); }
      }
    });
    if (!r) { release(); return; }
    spinBtn.disabled = true;
    spinBtn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Dönüyor');
    if (r.segments?.length) list = r.segments;
    spinning = true;
    stage.classList.add('is-spinning');
    const n = list.length;
    const arc = TAU / n;
    // seçilen dilimin merkezi üstteki işaretçinin altına gelsin
    const target = TAU * 7 - r.index * arc + (Math.random() - 0.5) * arc * 0.62;
    const duration = prefersReducedMotion() ? 300 : 5600;
    const t0 = performance.now();
    let lastTick = Math.floor(0.5);
    await new Promise((resolve) => {
      const frame = (now) => {
        const t = Math.min(1, (now - t0) / duration);
        rotation = target * (1 - (1 - t) ** 4);
        drawWheel(canvas, list, rotation, { lights: now / 90 });
        const tick = Math.floor((rotation + arc / 2) / arc);
        if (tick !== lastTick) {
          lastTick = tick;
          sound.play('tick');
          if (!prefersReducedMotion() && pin.animate) pin.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(-16deg)' }, { transform: 'rotate(0deg)' }], { duration: 110, easing: 'ease-out' });
        }
        if (t < 1) requestAnimationFrame(frame); else resolve();
      };
      requestAnimationFrame(frame);
    });
    spinning = false;
    win = r.index;
    stage.classList.remove('is-spinning');
    stage.classList.add('is-win');
    drawWheel(canvas, list, rotation, { win, pulse: 1 });
    if (alive && !prefersReducedMotion()) ambient = requestAnimationFrame(idle);
    release();
    setBalance(r.balance);
    sound.play('win');
    confetti({ el: alive ? stage : null, count: 120 });
    result.replaceChildren(h('strong', {}, `+${fmtNum(r.amount)} MC`), h('span', { class: 'muted' }, 'Ödül hesabına eklendi. Yarın tekrar gel.'));
    spinBtn.replaceChildren(icon('check'), 'Yarın tekrar');
    state.wheel = { ...(state.wheel || {}), available: false, spunToday: true, lastPrize: r.amount, nextResetAt: r.nextResetAt };
    emit('wheel', state.wheel);
    if (!alive) toast({ title: `Çarktan ${fmtNum(r.amount)} MC kazandın`, tone: 'gold' });
    onDone?.(r);
  });
  return modal;
}
