/*
 * Crash sahnesi: yıldızlar, ışıyan çarpan eğrisi, 3B roket, alev, duman, kıvılcım ve patlama. Hem oyun sayfası hem ana
 * sayfadaki canlı panel kullanır. Tuval ölçüleri CSS pikseliyle hesaplanır; gölge bulanıklığı yerine katmanlı çizgi
 * kullanılır ki telefonlarda kare hızı düşmesin. Azaltılmış hareket ayarında yıldız, kıvılcım ve patlama durur.
 */
import { prefersReducedMotion } from '../core/dom.js?v=10';

const GROWTH = 0.00006; // sunucudaki büyüme katsayısıyla aynı
const TAU = Math.PI * 2;
const UP = -Math.PI / 2;
export const multFor = (ms, speed, max) => Math.min(max, Math.exp(GROWTH * speed * Math.max(0, ms)));
export const timeFor = (m, speed) => Math.log(Math.max(1, m)) / (GROWTH * speed);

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
const TICKS = [1.2, 1.5, 2, 3, 5, 10, 20, 50, 100, 200, 500, 1000];

/* Roket görseli (dik durur, 360×480). ax: gövde ekseni, mid: dönme merkezi, jet: alevin çıktığı yer — yüksekliğin oranı. */
const SHIP = { src: '/assets/img/games/rocket.webp', ratio: 360 / 480, ax: 0.536, mid: 0.5, jet: 0.905 };
/** Patlamada savrulan parçalar: görselden kesilen dikdörtgenler (x, y, en, boy). */
const PARTS = [[0.3, 0, 0.44, 0.28], [0.24, 0.24, 0.6, 0.26], [0.24, 0.48, 0.6, 0.26], [0.1, 0.66, 0.36, 0.34], [0.6, 0.66, 0.3, 0.34]];
let ship = null;
function loadShip() {
  if (!ship) { ship = new Image(); ship.decoding = 'async'; ship.src = SHIP.src; }
  return ship;
}

/** compact: ana sayfadaki küçük panel (eksen yazıları gizlenir, daha az yıldız ve parça).
 * Tuvalde data-pad varsa roket kalkışı orada (genişliğin oranı) büyük bekler; kalkışta sahne geri çekilir, rampa sola kayar. */
export function createScene(canvas, { compact = false } = {}) {
  const ctx = canvas.getContext('2d');
  const stars = Array.from({ length: compact ? 30 : 74 }, () => ({ x: Math.random(), y: Math.random(), z: 0.25 + Math.random() * 0.75, p: Math.random() * 6 }));
  const reduced = prefersReducedMotion();
  const img = loadShip();
  const small = document.createElement('canvas'); // ekrandaki boya küçültülmüş roket: her karede büyük görsel ölçeklenmez
  let W = 1; let H = 1; let dpr = 1; let last = 0;
  let R = 80; let pad = { l: 40, r: 60, t: 60, b: 30 };
  let wait = { x: 40, k: 1 }; // kalkış öncesi rampanın yeri ve roketin büyütmesi
  let smallOk = false;
  let sparks = []; let puffs = []; let parts = []; let rings = [];
  let blast = null; let marks = []; let exitAt = 0;
  let tip = { x: 0, y: 0, a: UP };

  function prepareShip() {
    smallOk = false;
    if (!img.complete || !img.naturalWidth) return;
    small.height = Math.max(2, Math.round(R * wait.k * dpr)); small.width = Math.max(2, Math.round(R * wait.k * dpr * SHIP.ratio));
    const c = small.getContext('2d');
    c.imageSmoothingQuality = 'high';
    c.drawImage(img, 0, 0, small.width, small.height);
    smallOk = true;
  }
  if (!img.complete) img.addEventListener('load', prepareShip, { once: true });

  /** Tuvali ekrandaki ölçüsüne getirir; görünmüyorsa (ölçü 0) false döner. */
  function resize() {
    const { clientWidth, clientHeight } = canvas; // yerleşim ölçüsü: kart eğilse de değişmez
    if (clientWidth < 1 || clientHeight < 1) return false;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = clientWidth; H = clientHeight;
    const w = Math.round(W * dpr); const hh = Math.round(H * dpr);
    if (canvas.width !== w || canvas.height !== hh) { canvas.width = w; canvas.height = hh; }
    R = compact ? Math.max(46, Math.min(104, W * 0.24, H * 0.42)) : Math.max(66, Math.min(164, W * 0.2, H * 0.26));
    // Burun, eğrinin ucundan 0,9 roket boyu ileridedir: yatık uçarken de sağ kenarda kesilmez
    pad = compact ? { l: R * 0.36, r: R * 0.87 + 4, t: R * 0.78 + 4, b: 12 } : { l: Math.max(38, R * 0.42), r: R * 0.87 + 8, t: R * 0.8 + 10, b: 28 };
    const at = Number(canvas.dataset.pad) || 0;
    wait = at ? { x: W * at, k: Math.max(1, Math.min(2, (H * 0.66) / R)) } : { x: pad.l, k: 1 };
    prepareShip();
    return true;
  }

  function drawStars(dt, speed, now) {
    const tail = Math.min(46, Math.max(0, speed - 1) * 9);
    for (const s of stars) {
      if (!reduced) {
        s.x -= dt * speed * s.z * 0.05; s.y += dt * speed * s.z * 0.034;
        if (s.x < -0.06) { s.x = 1.03; s.y = Math.random(); }
        if (s.y > 1.06) { s.y = -0.03; s.x = Math.random(); }
      }
      const x = s.x * W; const y = s.y * H; const len = tail * s.z;
      ctx.globalAlpha = (0.16 + 0.55 * s.z) * (0.78 + 0.22 * Math.sin(now / 700 + s.p));
      if (len > 2) { ctx.strokeStyle = '#DDE7FF'; ctx.lineWidth = s.z * 1.4; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + len, y - len * 0.68); ctx.stroke(); }
      else { ctx.fillStyle = '#FFFFFF'; const d = 0.8 + s.z * 1.3; ctx.fillRect(x, y, d, d); }
    }
    ctx.globalAlpha = 1;
  }

  /** Duman ve kıvılcım. Duman roketin arkasında, kıvılcım üstünde çizilir. */
  function drawPuffs(dt) {
    if (!puffs.length) return;
    puffs = puffs.filter((p) => (p.life -= dt) > 0);
    for (const p of puffs) {
      p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 1 - dt * 1.6; p.vy *= 1 - dt * 1.6;
      const k = p.life / p.max; const r = p.r * (1.7 - k * 0.9);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, `rgba(${p.c},${0.34 * k})`); g.addColorStop(1, `rgba(${p.c},0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill();
    }
  }
  function drawSparks(dt) {
    if (!sparks.length) return;
    sparks = sparks.filter((p) => (p.life -= dt) > 0);
    ctx.globalCompositeOperation = 'lighter';
    for (const p of sparks) {
      p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      const k = Math.min(1, p.life / p.max);
      ctx.globalAlpha = k;
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(0.3, p.size * k), 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Eşik halkaları (2x, 5x, 10x…): roketin çevresinde büyüyüp sönen ışık. */
  function drawRings(now) {
    rings = rings.filter((r) => now - r.t0 < 900);
    for (const r of rings) {
      const k = Math.max(0, (now - r.t0) / 900); const e = 1 - (1 - k) ** 3;
      ctx.strokeStyle = rgba(r.c, 0.75 * (1 - k)); ctx.lineWidth = 1 + 5 * (1 - k);
      ctx.beginPath(); ctx.arc(tip.x, tip.y, R * (0.4 + 1.5 * e), 0, TAU); ctx.stroke();
    }
  }

  function tongue(y0, len, w, colors) {
    const g = ctx.createLinearGradient(0, y0, 0, y0 + len);
    colors.forEach(([k, c]) => g.addColorStop(k, c));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(-w * 0.42, y0);
    ctx.bezierCurveTo(-w * 0.78, y0 + len * 0.32, -w * 0.3, y0 + len * 0.72, 0, y0 + len);
    ctx.bezierCurveTo(w * 0.3, y0 + len * 0.72, w * 0.78, y0 + len * 0.32, w * 0.42, y0);
    ctx.closePath(); ctx.fill();
  }

  /** (x, y): roketin merkezi; a: burnunun baktığı yön; thrust: 0–1,4 motor gücü. */
  function drawShip(x, y, a, thrust, now, scale = 1) {
    const s = R * scale;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a - UP);
    if (thrust > 0) {
      const flick = reduced ? 1 : 1 + 0.12 * Math.sin(now / 31) + 0.08 * Math.sin(now / 12.7);
      const y0 = (SHIP.jet - SHIP.mid) * s - s * 0.03; const len = s * 0.62 * thrust * flick; const w = s * 0.2;
      ctx.globalCompositeOperation = 'lighter';
      const halo = ctx.createRadialGradient(0, y0 + len * 0.3, 0, 0, y0 + len * 0.3, s * 0.42 * thrust + s * 0.12);
      halo.addColorStop(0, 'rgba(255,150,50,.5)'); halo.addColorStop(1, 'rgba(255,60,60,0)');
      ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(0, y0 + len * 0.3, s * 0.42 * thrust + s * 0.12, 0, TAU); ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
      tongue(y0, len, w, [[0, '#FFB52E'], [0.35, '#FF7A1F'], [0.72, 'rgba(255,52,70,.75)'], [1, 'rgba(255,30,90,0)']]);
      tongue(y0, len * 0.66, w * 0.68, [[0, '#FFF6D2'], [0.4, '#FFD23C'], [1, 'rgba(255,150,30,0)']]);
      tongue(y0, len * 0.36, w * 0.4, [[0, '#FFFFFF'], [1, 'rgba(255,250,220,0)']]);
    }
    const w = s * SHIP.ratio;
    if (smallOk) ctx.drawImage(small, -SHIP.ax * w, -SHIP.mid * s, w, s);
    else { // görsel inene kadar yalın gövde
      ctx.fillStyle = '#F2F4FF'; ctx.beginPath(); ctx.moveTo(0, -s * 0.48); ctx.bezierCurveTo(s * 0.2, -s * 0.2, s * 0.18, s * 0.2, s * 0.1, s * 0.38); ctx.lineTo(-s * 0.1, s * 0.38); ctx.bezierCurveTo(-s * 0.18, s * 0.2, -s * 0.2, -s * 0.2, 0, -s * 0.48); ctx.fill();
    }
    ctx.restore();
  }

  function drawBlast(dt, now) {
    if (!blast && !parts.length) return;
    if (parts.length) {
      parts = parts.filter((p) => (p.life -= dt) > 0);
      const sw = small.width; const sh = small.height; const w = R * SHIP.ratio;
      for (const p of parts) {
        p.vy += 210 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.a += p.va * dt;
        ctx.save(); ctx.globalAlpha = Math.min(1, p.life * 1.6); ctx.translate(p.x, p.y); ctx.rotate(p.a);
        const [cx, cy, cw, ch] = p.cut;
        if (smallOk) ctx.drawImage(small, cx * sw, cy * sh, cw * sw, ch * sh, -cw * w / 2, -ch * R / 2, cw * w, ch * R);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }
    if (!blast) return;
    const k = Math.max(0, (now - blast.t0) / 820); // çizim zamanı patlamadan birkaç ms önce damgalanmış olabilir
    if (k >= 1) { blast = null; return; }
    const e = 1 - (1 - k) ** 3;
    const reach = Math.min(W, H) * (compact ? 0.42 : 0.46);
    ctx.globalCompositeOperation = 'lighter';
    if (k < 0.5) {
      const f = 1 - k / 0.5; const r = reach * (0.55 + 0.5 * e);
      const g = ctx.createRadialGradient(blast.x, blast.y, 0, blast.x, blast.y, r);
      g.addColorStop(0, `rgba(255,252,232,${0.98 * f})`); g.addColorStop(0.28, `rgba(255,190,80,${0.8 * f})`); g.addColorStop(0.62, `rgba(255,80,70,${0.36 * f})`); g.addColorStop(1, 'rgba(255,40,90,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(blast.x, blast.y, r, 0, TAU); ctx.fill();
    }
    for (const [mul, w, a] of [[1.15, 7, 0.85], [0.7, 4, 0.6], [0.4, 2.5, 0.5]]) {
      ctx.strokeStyle = `rgba(255,160,120,${a * (1 - k)})`; ctx.lineWidth = 1 + w * (1 - k);
      ctx.beginPath(); ctx.arc(blast.x, blast.y, 6 + reach * e * mul, 0, TAU); ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawGrid(px, py, xRange, yMax) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(190,200,255,.1)';
    ctx.font = '650 11px Figtree, system-ui, sans-serif';
    ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
    ctx.setLineDash([2, 6]);
    for (const m of TICKS.filter((c) => c < yMax).slice(-4)) {
      const y = Math.round(py(m)) + 0.5;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - 6, y); ctx.stroke();
      if (!compact) { ctx.fillStyle = 'rgba(214,222,240,.6)'; ctx.fillText(`${String(m).replace('.', ',')}x`, pad.l - 9, y); }
    }
    ctx.setLineDash([]);
    if (compact) return;
    const step = xRange > 60000 ? 20000 : xRange > 30000 ? 10000 : 5000;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = 'rgba(214,222,240,.45)';
    for (let t = step; t < xRange; t += step) ctx.fillText(`${Math.round(t / 1000)} sn`, px(t), H - pad.b + 9);
  }

  function pill(text, x, y, bg, ink) {
    ctx.font = '800 12px Figtree, system-ui, sans-serif';
    const w = ctx.measureText(text).width + 18; const hh = 24;
    const left = Math.max(4, Math.min(W - w - 4, x - w / 2)); const top = Math.max(4, y - hh);
    ctx.beginPath();
    ctx.moveTo(left + 12, top); ctx.arcTo(left + w, top, left + w, top + hh, 12); ctx.arcTo(left + w, top + hh, left, top + hh, 12);
    ctx.arcTo(left, top + hh, left, top, 12); ctx.arcTo(left, top, left + w, top, 12);
    ctx.closePath();
    ctx.fillStyle = bg; ctx.fill();
    ctx.fillStyle = ink; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, left + w / 2, top + hh / 2 + 0.5);
  }

  /** Kalkıştan önce rampada bekleyen roket: kalkışa yaklaştıkça motor ısınır, duman yayılır. */
  function drawPad(v, dt, now) {
    const y0 = H - pad.b; const x0 = wait.x; const S = R * wait.k;
    const warm = v.phase === 'betting' ? Math.max(0, v.ready - 0.5) * 1.15 : 0;
    const shake = !reduced && warm > 0.2 ? Math.sin(now / 22) * 0.9 * warm : 0;
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createRadialGradient(x0, y0, 0, x0, y0, S * 0.8);
    g.addColorStop(0, `rgba(188,237,5,${0.26 + warm * 0.3})`); g.addColorStop(1, 'rgba(188,237,5,0)');
    ctx.save(); ctx.translate(0, y0); ctx.scale(1, 0.26); ctx.translate(0, -y0); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x0, y0, S * 0.8, 0, TAU); ctx.fill(); ctx.restore();
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineCap = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(214,255,77,.75)';
    ctx.beginPath(); ctx.moveTo(x0 - S * 0.3, y0 + 2); ctx.lineTo(x0 + S * 0.3, y0 + 2); ctx.stroke();
    if (!reduced && warm > 0.12 && puffs.length < 26 && Math.random() < 0.5) {
      const d = Math.random() < 0.5 ? -1 : 1; const life = 0.7 + Math.random() * 0.6;
      puffs.push({ x: x0 + d * S * 0.12, y: y0 - 2, vx: d * (40 + Math.random() * 90), vy: -8 - Math.random() * 16, r: S * (0.16 + Math.random() * 0.16), c: '214,204,255', life, max: life });
    }
    drawPuffs(dt);
    tip = { x: x0 + shake, y: y0 - (SHIP.jet - SHIP.mid) * S - S * 0.05, a: UP };
    drawShip(tip.x, tip.y, UP, warm, now, wait.k);
  }

  /** v: { phase, elapsed, speed, max, crashPoint, capped (tur en yüksek çarpanda bitti), ready (0–1, geri sayım ilerlemesi) } */
  function draw(v, now = performance.now()) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const running = v.phase === 'running'; const crashed = v.phase === 'crashed';
    const elapsed = running ? Math.max(0, v.elapsed) : crashed ? timeFor(v.crashPoint, v.speed) : 0;
    const m = running ? multFor(elapsed, v.speed, v.max) : crashed ? v.crashPoint : 1;
    drawStars(dt, running ? 1.3 + Math.log(m) * 2.6 : v.phase === 'betting' ? 0.35 : 0.12, now);
    const xRange = Math.max(compact ? 7000 : 9000, elapsed * 1.02);
    const yMax = Math.max(compact ? 1.8 : 2.4, 1 + (m - 1) * 1.04); // roket önce sağa ilerler, sonra yükselir: ortadaki çarpanı kapatmaz
    const pull = Math.min(1, elapsed / 1100); const near = 1 - pull * pull * (3 - 2 * pull); // 1: rampada, 0: sahne geri çekildi
    const left = pad.l + (wait.x - pad.l) * near; const grow = 1 + (wait.k - 1) * near;
    const px = (t) => left + (t / xRange) * (W - left - pad.r);
    const py = (x) => H - pad.b - ((x - 1) / (yMax - 1)) * (H - pad.b - pad.t);
    if (!running && !crashed) {
      if (v.phase === 'betting' || v.phase === 'idle') drawPad(v, dt, now);
      drawSparks(dt); drawBlast(dt, now);
      return;
    }
    drawGrid(px, py, xRange, yMax);
    const steps = compact ? 40 : 72;
    const end = v.capped ? GOLD : RED;
    const color = crashed ? end : heat(m);
    const trace = () => { ctx.beginPath(); ctx.moveTo(px(0), py(1)); for (let i = 1; i <= steps; i += 1) { const t = (elapsed * i) / steps; ctx.lineTo(px(t), py(Math.min(m, multFor(t, v.speed, v.max)))); } };
    const x = px(elapsed); const y = py(m);
    trace();
    ctx.lineTo(x, H - pad.b); ctx.lineTo(px(0), H - pad.b); ctx.closePath();
    const area = ctx.createLinearGradient(0, y, 0, H - pad.b);
    area.addColorStop(0, rgba(color, crashed ? 0.26 : 0.46)); area.addColorStop(0.55, rgba(color, crashed ? 0.1 : 0.17)); area.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = area; ctx.fill();
    let stroke = rgba(end, 1);
    if (!crashed) {
      stroke = ctx.createLinearGradient(px(0), 0, Math.max(px(0) + 1, x), 0);
      for (let i = 0; i <= 4; i += 1) stroke.addColorStop(i / 4, rgba(heat(multFor((elapsed * i) / 4, v.speed, v.max)), 1));
    }
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = stroke;
    const base = compact ? 3.4 : 5;
    for (const [w, a] of [[base * 5, 0.08], [base * 2.6, 0.18], [base, 1]]) { ctx.globalAlpha = a; ctx.lineWidth = w; trace(); ctx.stroke(); }
    ctx.globalAlpha = crashed ? 0.35 : 0.85; ctx.lineWidth = base * 0.32; ctx.strokeStyle = '#FFFFFF'; trace(); ctx.stroke();
    if (running && !reduced) { // eğri boyunca rokete akan ışık
      ctx.globalAlpha = 0.8; ctx.lineWidth = base * 0.9; ctx.setLineDash([26, 210]); ctx.lineDashOffset = -now / 3.2; trace(); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
    // çıkış işaretleri: eğride nerede çıkıldığı
    for (const k of marks) {
      if (k.m > m) continue;
      const mx = px(timeFor(k.m, v.speed)); const my = py(k.m);
      ctx.beginPath(); ctx.arc(mx, my, k.mine ? 6.5 : 3.5, 0, TAU);
      ctx.fillStyle = k.mine ? '#FFFFFF' : 'rgba(255,255,255,.78)'; ctx.fill();
      if (k.mine && !compact) { ctx.lineWidth = 3.5; ctx.strokeStyle = '#1FB477'; ctx.stroke(); pill(k.label, mx, my - 13, '#3DDC97', '#04190F'); }
    }
    const reach = (SHIP.jet - SHIP.mid) * R * grow; // alev ağzı eğrinin ucuna oturur
    if (running) {
      const t0 = Math.max(0, elapsed - 160);
      const heading = elapsed > 20 ? Math.atan2(y - py(multFor(t0, v.speed, v.max)), Math.max(0.01, x - px(t0))) : UP;
      const k = Math.min(1, elapsed / 900);
      const a = UP + (heading - UP) * k * k * (3 - 2 * k);
      const sway = reduced ? 0 : Math.sin(now / 520) * 0.03;
      tip = { x: x + Math.cos(a) * reach, y: y + Math.sin(a) * reach, a: a + sway };
      const back = a + Math.PI; const jx = tip.x + Math.cos(back) * reach; const jy = tip.y + Math.sin(back) * reach;
      if (!reduced) {
        if (sparks.length < (compact ? 40 : 110)) for (let i = 0; i < (compact ? 1 : 2); i += 1) {
          const s = back + (Math.random() - 0.5) * 0.7; const sp = 60 + Math.random() * 150; const life = 0.25 + Math.random() * 0.45;
          sparks.push({ x: jx, y: jy, vx: Math.cos(s) * sp, vy: Math.sin(s) * sp, g: 40, life, max: life, size: 0.8 + Math.random() * 2, color: ['#FFE28A', '#FF9C4A', '#FF5F6D', '#FFFFFF'][(Math.random() * 4) | 0] });
        }
        if (elapsed < 1100 && puffs.length < 30) { // kalkış dumanı rampada kalır
          const d = Math.random() < 0.5 ? -1 : 1; const life = 0.8 + Math.random() * 0.8;
          puffs.push({ x: px(0), y: H - pad.b, vx: d * (50 + Math.random() * 130), vy: -10 - Math.random() * 26, r: R * (0.2 + Math.random() * 0.24), c: '222,212,255', life, max: life });
        }
      }
      drawPuffs(dt);
      drawRings(now);
      drawSparks(dt);
      drawShip(tip.x, tip.y, tip.a, 0.92 + Math.min(0.5, Math.log(m) * 0.2), now, grow);
    } else {
      if (blast && !blast.placed) {
        blast.placed = true;
        const dx = tip.x - blast.x; const dy = tip.y - blast.y; blast.x = tip.x; blast.y = tip.y;
        for (const p of [...sparks, ...puffs, ...parts]) { p.x += dx; p.y += dy; }
      }
      drawPuffs(dt); drawSparks(dt);
      ctx.beginPath(); ctx.arc(x, y, 5, 0, TAU); ctx.fillStyle = v.capped ? '#FFF6D6' : '#FFD9DF'; ctx.fill();
      if (exitAt) { // tavan çarpan: roket hızlanıp kadrajdan çıkar
        const k = Math.max(0, (now - exitAt) / 1000);
        if (k > 1.4) exitAt = 0;
        else { const d = R * (0.4 * k + 9 * k * k * k); drawShip(tip.x + Math.cos(tip.a) * d, tip.y + Math.sin(tip.a) * d, tip.a, 1.4, now, 1 - Math.min(0.4, k * 0.3)); }
      }
    }
    drawBlast(dt, now);
  }

  return {
    resize,
    draw,
    /** Patlama: roketin son konumunda parçalanır. */
    explode() {
      if (reduced) return;
      blast = { t0: performance.now(), x: tip.x, y: tip.y, placed: false };
      sparks = [];
      for (let i = 0; i < (compact ? 28 : 64); i += 1) {
        const a = Math.random() * TAU; const sp = 60 + Math.random() * (compact ? 170 : 340); const life = 0.5 + Math.random() * 0.9;
        sparks.push({ x: tip.x, y: tip.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 40, g: 260, life, max: life, size: 1.6 + Math.random() * 4, color: ['#FF546C', '#FF8A3D', '#FFD65C', '#FFFFFF', '#C46EFF'][(Math.random() * 5) | 0] });
      }
      for (let i = 0; i < 9; i += 1) { const a = Math.random() * TAU; const life = 0.8 + Math.random() * 0.8; puffs.push({ x: tip.x, y: tip.y, vx: Math.cos(a) * 90, vy: Math.sin(a) * 90, r: R * (0.3 + Math.random() * 0.4), c: i % 2 ? '255,120,90' : '150,120,210', life, max: life }); }
      const turn = tip.a - UP;
      parts = PARTS.map((cut) => {
        const lx = (cut[0] + cut[2] / 2 - SHIP.ax) * R * SHIP.ratio; const ly = (cut[1] + cut[3] / 2 - SHIP.mid) * R;
        const dx = lx * Math.cos(turn) - ly * Math.sin(turn); const dy = lx * Math.sin(turn) + ly * Math.cos(turn); const d = Math.hypot(dx, dy) || 1;
        const sp = R * (1.5 + Math.random() * 1.6);
        return { cut, x: tip.x + dx, y: tip.y + dy, vx: (dx / d) * sp + (Math.random() - 0.5) * 60, vy: (dy / d) * sp - 60, a: turn, va: (Math.random() - 0.5) * 9, life: 1.1 + Math.random() * 0.4 };
      });
    },
    /** Tur en yüksek çarpanda bitti: roket patlamaz, uzaklaşır. */
    flyAway() { if (!reduced) exitAt = performance.now(); },
    /** Eşik çarpanı geçildi (2x, 5x, 10x…): roketin çevresinde ışık halkası. */
    pulse(m) { if (!reduced) rings.push({ t0: performance.now(), c: heat(m) }); },
    mark(m, label, mine = false) { if (mine || marks.length < 40) marks.push({ m, label, mine }); },
    reset() { marks = []; sparks = []; puffs = []; parts = []; rings = []; blast = null; exitAt = 0; },
    get busy() { return !!blast || !!exitAt || sparks.length > 0 || parts.length > 0 || puffs.length > 0; }
  };
}
