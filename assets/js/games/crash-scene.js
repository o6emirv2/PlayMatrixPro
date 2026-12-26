/*
 * Crash sahnesi: yıldızlar, çarpan eğrisi, roket, kıvılcımlar ve patlama. Hem oyun sayfası hem ana sayfadaki
 * canlı panel kullanır. Tuval ölçüleri CSS pikseliyle hesaplanır; gölge bulanıklığı yerine katmanlı çizgi
 * kullanılır ki telefonlarda kare hızı düşmesin. Azaltılmış hareket ayarında yıldız, kıvılcım ve patlama durur.
 */
import { prefersReducedMotion } from '../core/dom.js?v=6';

export const GROWTH = 0.00006;
const TAU = Math.PI * 2;
export const multFor = (ms, speed = 1, max = Infinity) => Math.min(max, Math.exp(GROWTH * (speed || 1) * Math.max(0, ms)));
export const timeFor = (m, speed = 1) => Math.log(Math.max(1, m || 1)) / (GROWTH * (speed || 1));

/** Çarpan büyüdükçe ısınan renk: limon → sarı → turuncu → pembe → mor → buz mavisi. */
const HEAT = [[1, [188, 237, 5]], [1.6, [214, 255, 77]], [2.4, [255, 211, 77]], [4, [255, 140, 82]], [7, [255, 92, 150]], [14, [196, 110, 255]], [40, [122, 170, 255]], [100, [150, 235, 255]]];
export function heat(m) {
  for (let i = 1; i < HEAT.length; i += 1) {
    const [to, b] = HEAT[i];
    if (m > to) continue;
    const [from, a] = HEAT[i - 1];
    const k = (Math.log(Math.max(1, m)) - Math.log(from)) / (Math.log(to) - Math.log(from));
    return a.map((v, j) => Math.round(v + (b[j] - v) * k));
  }
  return HEAT[HEAT.length - 1][1];
}
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const RED = [255, 84, 108];
const GOLD = [255, 210, 92];
const TICKS = [1.2, 1.5, 2, 3, 5, 10, 20, 50, 100];

function drawRocket(ctx, x, y, angle, s, thrust, now) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle + Math.PI / 2);
  ctx.scale(s, s);
  if (thrust > 0) {
    const f = thrust * (1 + 0.18 * Math.sin(now / 34) + 0.1 * Math.sin(now / 13));
    const halo = ctx.createRadialGradient(0, 24, 0, 0, 24, 36 * f);
    halo.addColorStop(0, 'rgba(255,196,92,.6)'); halo.addColorStop(1, 'rgba(255,110,60,0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(0, 24, 36 * f, 0, TAU); ctx.fill();
    const g = ctx.createLinearGradient(0, 12, 0, 16 + 36 * f);
    g.addColorStop(0, '#FFFCE8'); g.addColorStop(0.28, '#FFD65C'); g.addColorStop(0.62, '#FF7A3D'); g.addColorStop(1, 'rgba(255,54,96,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(-6, 13);
    ctx.bezierCurveTo(-12, 20 + 8 * f, -4, 20 + 20 * f, 0, 16 + 36 * f);
    ctx.bezierCurveTo(4, 20 + 20 * f, 12, 20 + 8 * f, 6, 13);
    ctx.closePath(); ctx.fill();
  }
  ctx.fillStyle = '#7B4DFF';
  for (const d of [-1, 1]) {
    ctx.beginPath(); ctx.moveTo(d * 7, 1); ctx.quadraticCurveTo(d * 18, 8, d * 15.5, 21); ctx.quadraticCurveTo(d * 11, 15, d * 5, 14);
    ctx.closePath(); ctx.fill();
  }
  const body = ctx.createLinearGradient(-10, 0, 10, 0);
  body.addColorStop(0, '#FFFFFF'); body.addColorStop(0.5, '#E8EDF9'); body.addColorStop(1, '#8E9CBE');
  ctx.beginPath(); ctx.moveTo(0, -28);
  ctx.bezierCurveTo(9.5, -18, 11.5, -2, 7, 14); ctx.lineTo(-7, 14); ctx.bezierCurveTo(-11.5, -2, -9.5, -18, 0, -28);
  ctx.closePath();
  ctx.fillStyle = body; ctx.fill();
  ctx.save(); ctx.clip(); ctx.fillStyle = '#BCED05'; ctx.fillRect(-12, -30, 24, 15); ctx.fillStyle = 'rgba(20,30,60,.16)'; ctx.fillRect(2.5, -30, 12, 46); ctx.restore();
  ctx.beginPath(); ctx.arc(0, -4, 4.8, 0, TAU); ctx.fillStyle = '#19BDEB'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#2A3350'; ctx.stroke();
  ctx.beginPath(); ctx.arc(-1.5, -5.6, 1.4, 0, TAU); ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fill();
  ctx.fillStyle = '#5B2FD6';
  ctx.beginPath(); ctx.moveTo(-2, 7); ctx.lineTo(2, 7); ctx.lineTo(1.7, 20); ctx.lineTo(-1.7, 20); ctx.closePath(); ctx.fill();
  ctx.restore();
}

/** compact: ana sayfadaki küçük panel (eksen yazıları gizlenir, daha az yıldız ve parça). */
export function createScene(canvas, { compact = false } = {}) {
  const ctx = canvas.getContext('2d');
  const stars = Array.from({ length: compact ? 30 : 70 }, () => ({ x: Math.random(), y: Math.random(), z: 0.25 + Math.random() * 0.75, p: Math.random() * 6 }));
  const pad = compact ? { l: 16, r: 34, t: 26, b: 16 } : { l: 46, r: 46, t: 40, b: 32 };
  const reduced = prefersReducedMotion();
  let W = 1; let H = 1; let dpr = 1; let last = 0;
  let sparks = []; let blast = null; let marks = [];
  let tip = { x: 0, y: 0, a: -Math.PI / 2 };

  /** Tuvali ekrandaki ölçüsüne getirir; görünmüyorsa (ölçü 0) false döner. */
  function resize() {
    const { clientWidth, clientHeight } = canvas; // yerleşim ölçüsü: kart eğilse de değişmez
    if (clientWidth < 1 || clientHeight < 1) return false;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = clientWidth; H = clientHeight;
    const w = Math.round(W * dpr); const hh = Math.round(H * dpr);
    if (canvas.width !== w || canvas.height !== hh) { canvas.width = w; canvas.height = hh; }
    return true;
  }

  function drawStars(dt, speed, now) {
    const tail = Math.min(28, Math.max(0, speed - 1) * 7);
    for (const s of stars) {
      if (!reduced) {
        s.x -= dt * speed * s.z * 0.05; s.y += dt * speed * s.z * 0.032;
        if (s.x < -0.04) { s.x = 1.03; s.y = Math.random(); }
        if (s.y > 1.04) { s.y = -0.03; s.x = Math.random(); }
      }
      const x = s.x * W; const y = s.y * H; const len = tail * s.z;
      ctx.globalAlpha = (0.18 + 0.55 * s.z) * (0.78 + 0.22 * Math.sin(now / 700 + s.p));
      if (len > 2) { ctx.strokeStyle = '#DDE7FF'; ctx.lineWidth = s.z * 1.4; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + len, y - len * 0.64); ctx.stroke(); }
      else { ctx.fillStyle = '#FFFFFF'; const d = 0.8 + s.z * 1.3; ctx.fillRect(x, y, d, d); }
    }
    ctx.globalAlpha = 1;
  }

  function drawSparks(dt) {
    if (!sparks.length) return;
    sparks = sparks.filter((p) => (p.life -= dt) > 0);
    for (const p of sparks) {
      p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      const k = Math.min(1, p.life / p.max);
      ctx.globalAlpha = k;
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(0.3, p.size * k), 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawBlast(now) {
    if (!blast) return;
    const k = Math.max(0, (now - blast.t0) / 750); // çizim zamanı patlamadan birkaç ms önce damgalanmış olabilir
    if (k >= 1) { blast = null; return; }
    const e = 1 - (1 - k) ** 3;
    const reach = Math.min(W, H) * (compact ? 0.3 : 0.34);
    if (k < 0.45) {
      const f = 1 - k / 0.45;
      const g = ctx.createRadialGradient(blast.x, blast.y, 0, blast.x, blast.y, reach * 0.8);
      g.addColorStop(0, `rgba(255,250,225,${0.95 * f})`); g.addColorStop(0.35, `rgba(255,170,70,${0.7 * f})`); g.addColorStop(1, 'rgba(255,60,90,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(blast.x, blast.y, reach * 0.8, 0, TAU); ctx.fill();
    }
    for (const [mul, w, a] of [[1, 5, 0.85], [0.62, 3, 0.6]]) {
      ctx.strokeStyle = `rgba(255,150,120,${a * (1 - k)})`; ctx.lineWidth = 1 + w * (1 - k);
      ctx.beginPath(); ctx.arc(blast.x, blast.y, 6 + reach * e * mul, 0, TAU); ctx.stroke();
    }
  }

  function drawGrid(px, py, xRange, yMax) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,.07)';
    ctx.font = '600 11px Figtree, system-ui, sans-serif';
    ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
    for (const m of TICKS.filter((c) => c < yMax).slice(-4)) {
      const y = Math.round(py(m)) + 0.5;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r / 2, y); ctx.stroke();
      if (!compact) { ctx.fillStyle = 'rgba(214,222,240,.55)'; ctx.fillText(`${String(m).replace('.', ',')}x`, pad.l - 8, y); }
    }
    if (compact) return;
    const step = xRange > 60000 ? 20000 : xRange > 30000 ? 10000 : 5000;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = 'rgba(214,222,240,.45)';
    for (let t = step; t < xRange; t += step) ctx.fillText(`${Math.round(t / 1000)} sn`, px(t), H - pad.b + 10);
  }

  function pill(text, x, y, bg, ink) {
    ctx.font = '800 12px Figtree, system-ui, sans-serif';
    const w = ctx.measureText(text).width + 16; const hh = 22;
    const left = Math.max(4, Math.min(W - w - 4, x - w / 2)); const top = Math.max(4, y - hh);
    ctx.beginPath();
    ctx.moveTo(left + 11, top); ctx.arcTo(left + w, top, left + w, top + hh, 11); ctx.arcTo(left + w, top + hh, left, top + hh, 11);
    ctx.arcTo(left, top + hh, left, top, 11); ctx.arcTo(left, top, left + w, top, 11);
    ctx.closePath();
    ctx.fillStyle = bg; ctx.fill();
    ctx.fillStyle = ink; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, left + w / 2, top + hh / 2 + 0.5);
  }

  /** v: { phase, elapsed, speed, max, crashPoint, capped (tur en yüksek çarpanda bitti), ready (0–1, geri sayım ilerlemesi) } */
  function draw(v, now = performance.now()) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const running = v.phase === 'running'; const crashed = v.phase === 'crashed';
    const elapsed = running ? Math.max(0, v.elapsed) : crashed ? timeFor(v.crashPoint, v.speed) : 0;
    const m = running ? multFor(elapsed, v.speed, v.max) : crashed ? v.crashPoint : 1;
    drawStars(dt, running ? 1.2 + Math.log(m) * 2.4 : v.phase === 'betting' ? 0.35 : 0.12, now);
    const xRange = Math.max(compact ? 7000 : 9000, elapsed * 1.08);
    const yMax = Math.max(1.8, 1 + (m - 1) * 1.22);
    const px = (t) => pad.l + (t / xRange) * (W - pad.l - pad.r);
    const py = (x) => H - pad.b - ((x - 1) / (yMax - 1)) * (H - pad.b - pad.t);
    drawGrid(px, py, xRange, yMax);
    const scale = compact ? Math.max(0.56, Math.min(1.4, W / 520, H / 240)) : Math.max(0.62, Math.min(1.12, W / 620));
    if (!running && !crashed) {
      // rampada bekleyen roket: kalkışa yaklaştıkça motor ısınır
      if (v.phase === 'betting' || v.phase === 'idle') {
        const warm = v.phase === 'betting' ? Math.max(0, (v.ready || 0) - 0.55) * 1.4 : 0;
        const bob = reduced ? 0 : Math.sin(now / 420) * 1.6 + (warm > 0.3 ? Math.sin(now / 24) * 0.8 : 0);
        tip = { x: pad.l + 26 * scale, y: H - pad.b - 26 * scale + bob, a: -Math.PI / 2 };
        ctx.strokeStyle = 'rgba(188,237,5,.5)'; ctx.lineWidth = 3; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(pad.l, H - pad.b + 1); ctx.lineTo(pad.l + 54 * scale, H - pad.b + 1); ctx.stroke();
        drawRocket(ctx, tip.x, tip.y, tip.a, scale, warm, now);
      }
      drawSparks(dt); drawBlast(now);
      return;
    }
    const steps = compact ? 40 : 72;
    const end = v.capped ? GOLD : RED;
    const color = crashed ? end : heat(m);
    const trace = () => { ctx.beginPath(); ctx.moveTo(px(0), py(1)); for (let i = 1; i <= steps; i += 1) { const t = (elapsed * i) / steps; ctx.lineTo(px(t), py(Math.min(m, multFor(t, v.speed, v.max)))); } };
    trace();
    ctx.lineTo(px(elapsed), H - pad.b); ctx.lineTo(px(0), H - pad.b); ctx.closePath();
    const area = ctx.createLinearGradient(0, py(m), 0, H - pad.b);
    area.addColorStop(0, rgba(color, crashed ? 0.24 : 0.36)); area.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = area; ctx.fill();
    let stroke = rgba(end, 1);
    if (!crashed) {
      stroke = ctx.createLinearGradient(px(0), 0, Math.max(px(0) + 1, px(elapsed)), 0);
      for (let i = 0; i <= 4; i += 1) stroke.addColorStop(i / 4, rgba(heat(multFor((elapsed * i) / 4, v.speed, v.max)), 1));
    }
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = stroke;
    const base = compact ? 3 : 4;
    for (const [w, a] of [[base * 4.6, 0.09], [base * 2.5, 0.18], [base, 1]]) { ctx.globalAlpha = a; ctx.lineWidth = w; trace(); ctx.stroke(); }
    ctx.globalAlpha = 1;
    const x = px(elapsed); const y = py(m);
    // çıkış işaretleri: eğride nerede çıkıldığı
    for (const k of marks) {
      if (k.m > m) continue;
      const mx = px(timeFor(k.m, v.speed)); const my = py(k.m);
      ctx.beginPath(); ctx.arc(mx, my, k.mine ? 6 : 3.5, 0, TAU);
      ctx.fillStyle = k.mine ? '#FFFFFF' : 'rgba(255,255,255,.7)'; ctx.fill();
      if (k.mine && !compact) { ctx.lineWidth = 3; ctx.strokeStyle = '#1FB477'; ctx.stroke(); pill(k.label, mx, my - 12, '#3DDC97', '#04190F'); }
    }
    if (running) {
      const t0 = Math.max(0, elapsed - 160);
      const heading = elapsed > 20 ? Math.atan2(y - py(multFor(t0, v.speed, v.max)), Math.max(0.01, x - px(t0))) : -Math.PI / 2;
      const k = Math.min(1, elapsed / 700);
      const a = -Math.PI / 2 + (heading + Math.PI / 2) * k * k * (3 - 2 * k);
      tip = { x: x + Math.cos(a) * 14 * scale, y: y + Math.sin(a) * 14 * scale, a };
      if (!reduced && sparks.length < (compact ? 50 : 130)) {
        const back = a + Math.PI;
        for (let i = 0; i < (compact ? 1 : 2); i += 1) {
          const s = back + (Math.random() - 0.5) * 0.8; const sp = 50 + Math.random() * 130;
          const life = 0.3 + Math.random() * 0.5;
          sparks.push({ x: tip.x + Math.cos(back) * 24 * scale, y: tip.y + Math.sin(back) * 24 * scale, vx: Math.cos(s) * sp, vy: Math.sin(s) * sp, g: 40, life, max: life, size: 1 + Math.random() * 2.4, color: ['#FFE28A', '#FF9C4A', '#FF5F6D', '#FFFFFF'][(Math.random() * 4) | 0] });
        }
      }
      drawSparks(dt);
      drawRocket(ctx, tip.x, tip.y, a, scale, 0.85 + Math.min(0.45, Math.log(m) * 0.2), now);
    } else {
      if (blast && !blast.placed) { blast.x = x; blast.y = y; blast.placed = true; for (const p of sparks) if (p.boom) { p.x = x; p.y = y; } }
      drawSparks(dt);
      ctx.beginPath(); ctx.arc(x, y, 5, 0, TAU); ctx.fillStyle = v.capped ? '#FFF6D6' : '#FFD9DF'; ctx.fill();
      if (v.capped) drawRocket(ctx, x + 14 * scale, y - 12 * scale, -Math.PI / 4, scale, 0.6, now);
    }
    drawBlast(now);
  }

  return {
    resize,
    draw,
    /** Patlama: bir sonraki çizimde eğrinin ucuna yerleşir. */
    explode() {
      if (reduced) return;
      blast = { t0: performance.now(), x: tip.x, y: tip.y, placed: false };
      const n = compact ? 26 : 58;
      sparks = [];
      for (let i = 0; i < n; i += 1) {
        const a = Math.random() * TAU; const sp = 60 + Math.random() * (compact ? 170 : 330); const life = 0.5 + Math.random() * 0.9;
        sparks.push({ boom: true, x: tip.x, y: tip.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 40, g: 260, life, max: life, size: 1.6 + Math.random() * 4, color: ['#FF546C', '#FF8A3D', '#FFD65C', '#FFFFFF', '#C46EFF'][(Math.random() * 5) | 0] });
      }
    },
    mark(m, label, mine = false) { if (mine || marks.length < 40) marks.push({ m, label, mine }); },
    reset() { marks = []; sparks = []; blast = null; },
    get busy() { return !!blast || sparks.length > 0; }
  };
}
