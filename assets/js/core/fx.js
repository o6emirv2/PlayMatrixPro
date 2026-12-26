/* Kutlama efektleri: konfeti ve ışık patlaması. Tek tuvalde çizilir, bitince kaldırılır.
   Azaltılmış hareket ayarında hiç çalışmaz; cihazı yormaması için parça sayısı sınırlıdır. */
import { h, prefersReducedMotion } from './dom.js?v=6';

const COLORS = ['#D6FF4D', '#BCED05', '#9D7BFF', '#3BE3FF', '#FF6FA8', '#FFC94D', '#57F0B0', '#FFFFFF'];
const MAX_PARTS = 260;
let canvas = null; let ctx = null; let raf = 0; let last = 0; let dpr = 1;
let parts = [];

function fit() {
  if (!canvas) return;
  dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
}
function open() {
  if (canvas) return;
  canvas = h('canvas', { class: 'fx-canvas', 'aria-hidden': 'true' });
  ctx = canvas.getContext('2d');
  document.body.append(canvas);
  fit();
  window.addEventListener('resize', fit, { passive: true });
}
function close() {
  window.removeEventListener('resize', fit);
  canvas?.remove();
  canvas = null; ctx = null; parts = [];
}

function frame(now) {
  const dt = Math.min(0.04, (now - last) / 1000 || 0.016);
  last = now;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  parts = parts.filter((p) => p.life > 0 && p.y < window.innerHeight + 30);
  for (const p of parts) {
    p.life -= dt;
    p.vx *= 1 - 1.4 * dt;
    p.vy = p.vy * (1 - 1.1 * dt) + p.g * dt;
    p.x += (p.vx + Math.sin(p.life * 6 + p.seed) * p.sway) * dt;
    p.y += p.vy * dt;
    p.rot += p.spin * dt;
    ctx.globalAlpha = Math.min(1, p.life * 1.8);
    ctx.fillStyle = p.color;
    if (p.kind === 'dot') { ctx.beginPath(); ctx.arc(p.x, p.y, p.size / 2, 0, Math.PI * 2); ctx.fill(); continue; }
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    ctx.scale(1, Math.cos(p.life * 9 + p.seed)); // kâğıdın havada dönüşü
    ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size / 1.5);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  if (parts.length) raf = requestAnimationFrame(frame); else { raf = 0; close(); }
}

/**
 * Konfeti patlatır.
 * @param {{x?:number,y?:number,count?:number,power?:number,colors?:string[],el?:Element}} o  x/y: ekranın oranı (0–1); el verilirse merkezinden çıkar
 */
export function confetti({ x = 0.5, y = 0.38, count = 90, power = 1, colors = COLORS, el = null } = {}) {
  if (prefersReducedMotion() || document.hidden) return;
  open();
  const r = el?.getBoundingClientRect?.();
  const cx = r && r.width ? r.left + r.width / 2 : window.innerWidth * x;
  const cy = r && r.width ? r.top + r.height / 2 : window.innerHeight * y;
  const n = Math.min(count, MAX_PARTS - parts.length);
  for (let i = 0; i < n; i += 1) {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.5;
    const speed = (260 + Math.random() * 520) * power;
    parts.push({
      kind: Math.random() > 0.78 ? 'dot' : 'paper',
      x: cx, y: cy, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, g: 620,
      size: 6 + Math.random() * 7, rot: Math.random() * Math.PI, spin: (Math.random() - 0.5) * 12,
      sway: 18 + Math.random() * 26, seed: Math.random() * 10, life: 1.5 + Math.random() * 1.1,
      color: colors[(Math.random() * colors.length) | 0]
    });
  }
  if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
}

/** Büyük kazançta iki yandan ve ortadan art arda patlama. */
export function celebrate(power = 1) {
  confetti({ x: 0.5, y: 0.4, count: 80, power });
  setTimeout(() => confetti({ x: 0.16, y: 0.55, count: 50, power }), 180);
  setTimeout(() => confetti({ x: 0.84, y: 0.55, count: 50, power }), 320);
}
