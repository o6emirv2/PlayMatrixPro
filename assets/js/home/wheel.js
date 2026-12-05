/* Günlük çark: küçük önizleme + çevirme penceresi (sonuç sunucuda belirlenir, animasyon sonuca gider). */
import { h, fmtNum, withLoading, countdown, prefersReducedMotion } from '../core/dom.js?v=5';
import { api } from '../core/api.js?v=5';
import { state, setBalance, emit } from '../core/store.js?v=5';
import { openModal, toast, toastError } from '../core/ui.js?v=5';
import { sound } from '../core/sound.js?v=5';

const COLORS = [['#22305A', '#141C36'], ['#D6FF4D', '#9CC600'], ['#1C4536', '#10281F'], ['#5D3596', '#391F63']];
const INK = ['#EEF2FF', '#15180A', '#E3FFF2', '#F1E9FF'];

export function drawWheel(canvas, segments, rotation = 0) {
  const ctx = canvas.getContext('2d');
  const size = canvas.width;
  const r = size / 2;
  const n = segments.length || 8;
  const arc = (Math.PI * 2) / n;
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.translate(r, r);
  ctx.rotate(rotation);
  for (let i = 0; i < n; i += 1) {
    const start = -Math.PI / 2 + i * arc - arc / 2;
    const [c1, c2] = COLORS[i % COLORS.length];
    const g = ctx.createRadialGradient(0, 0, r * 0.15, 0, 0, r);
    g.addColorStop(0, c2); g.addColorStop(1, c1);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, r - 2, start, start + arc); ctx.closePath();
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = Math.max(1, size / 220); ctx.stroke();
    ctx.save();
    ctx.rotate(start + arc / 2);
    ctx.fillStyle = INK[i % INK.length];
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.font = `800 ${Math.round(size * 0.058)}px Figtree, system-ui, sans-serif`;
    ctx.fillText(fmtNum(segments[i]?.amount || 0), r * 0.86, 0);
    ctx.restore();
  }
  ctx.restore();
  // dış halka çivileri
  ctx.save(); ctx.translate(r, r);
  for (let i = 0; i < n * 2; i += 1) {
    const a = (i / (n * 2)) * Math.PI * 2;
    ctx.beginPath(); ctx.arc(Math.cos(a) * (r - size * 0.025), Math.sin(a) * (r - size * 0.025), size * 0.009, 0, Math.PI * 2);
    ctx.fillStyle = '#D6FF4D'; ctx.fill();
  }
  ctx.restore();
}

export function renderMiniWheel() {
  const canvas = document.getElementById('wheelMini');
  if (!canvas) return;
  const segs = state.config?.wheel?.segments || [];
  drawWheel(canvas, segs, -0.2);
}

export function openWheel(onDone) {
  const segs = state.wheel?.segments || state.config?.wheel?.segments || [];
  const canvas = h('canvas', { width: 720, height: 720, 'aria-hidden': 'true' });
  const result = h('div', { class: 'wheel-result', 'aria-live': 'polite' });
  const spinBtn = h('button', { class: 'btn btn-gold btn-lg', type: 'button' }, 'Çevir');
  const w = state.wheel;
  if (w && !w.available) {
    spinBtn.disabled = true;
    result.replaceChildren(h('span', { class: 'muted' }, w.spunToday ? `Bugünkü hakkını kullandın (${fmtNum(w.lastPrize)} MC). Yeni hak ${countdown(w.nextResetAt - Date.now())} sonra.` : 'Çark şu an kapalı.'));
  } else if (state.config?.wheel?.requireVerified && !state.profile?.emailVerified) {
    spinBtn.disabled = true;
    result.replaceChildren(h('span', { class: 'muted' }, 'Çarkı çevirmek için önce e-posta adresini doğrula.'));
  } else {
    result.replaceChildren(h('span', { class: 'muted' }, `${fmtNum(Math.min(...segs.map((s) => s.amount)))} ile ${fmtNum(Math.max(...segs.map((s) => s.amount)))} MC arası bir ödül seni bekliyor.`));
  }
  let rotation = 0;
  drawWheel(canvas, segs, rotation);
  const content = h('div', {},
    h('div', { class: 'wheel-stage' }, h('span', { class: 'wheel-pin' }), canvas, h('span', { class: 'wheel-hub' }, h('img', { src: '/assets/img/crest-96.webp', alt: '' }))),
    result,
    h('div', { style: { display: 'flex', 'justify-content': 'center', 'margin-top': '14px' } }, spinBtn));
  const modal = openModal({ title: 'Günlük çark', content });
  let spun = false;
  spinBtn.addEventListener('click', () => withLoading(spinBtn, async () => {
    let r;
    try { r = await api.post('/api/rewards/wheel/spin'); }
    catch (error) { toastError(error, 'Çark çevrilemedi'); return; }
    spun = true;
    const n = segs.length;
    const arc = (Math.PI * 2) / n;
    // seçilen dilimin merkezi üstteki işaretçinin altına gelsin
    const target = (Math.PI * 2 * 6) - r.index * arc + (Math.random() - 0.5) * arc * 0.6;
    const startRot = rotation;
    const duration = prefersReducedMotion() ? 300 : 5200;
    const t0 = performance.now();
    let lastTick = -1;
    await new Promise((resolve) => {
      const frame = (now) => {
        const t = Math.min(1, (now - t0) / duration);
        const eased = 1 - Math.pow(1 - t, 4);
        rotation = startRot + (target - startRot) * eased;
        drawWheel(canvas, segs, rotation);
        const tick = Math.floor((rotation + arc / 2) / arc);
        if (tick !== lastTick) { lastTick = tick; sound.play('tick'); }
        if (t < 1) requestAnimationFrame(frame); else resolve();
      };
      requestAnimationFrame(frame);
    });
    sound.play('win');
    result.replaceChildren(h('strong', {}, `+${fmtNum(r.amount)} MC`), h('span', { class: 'muted' }, 'Ödül hesabına eklendi. Yarın tekrar gel.'));
    setBalance(r.balance);
    state.wheel = { ...(state.wheel || {}), available: false, spunToday: true, lastPrize: r.amount, nextResetAt: r.nextResetAt };
    emit('wheel', state.wheel);
    toast({ title: `Çarktan ${fmtNum(r.amount)} MC kazandın`, tone: 'gold' });
    onDone?.(r);
  }).then(() => { if (spun) { spinBtn.disabled = true; spinBtn.textContent = 'Yarın tekrar'; } }));
  return modal;
}
