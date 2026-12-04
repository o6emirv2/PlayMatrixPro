/* Ana sayfadaki canlı Crash paneli: sunucudan tur olaylarını dinler, çarpanı yerel saatle hesaplar. */
import { h, fmtMult, prefersReducedMotion } from '../core/dom.js?v=4';
import { onSocket, request, onStatus } from '../core/socket.js?v=4';
import { serverNow } from '../core/config.js?v=4';

const GROWTH = 0.00006;
let st = { phase: 'idle', history: [], speed: 1, maxMultiplier: 100, playersCount: 0 };
let canvas; let ctx; let multEl; let subEl; let statusEl; let historyEl; let playersEl;
let raf = 0;
let dpr = 1;

const multAt = (ms) => Math.min(st.maxMultiplier || 100, Math.exp(GROWTH * (st.speed || 1) * Math.max(0, ms)));

function resize() {
  if (!canvas) return;
  dpr = Math.min(2, window.devicePixelRatio || 1);
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));
}

function draw() {
  const W = canvas.width; const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  // ızgara
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1 * dpr;
  for (let i = 1; i < 4; i += 1) { const y = (H / 4) * i; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  for (let i = 1; i < 6; i += 1) { const x = (W / 6) * i; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  if (st.phase !== 'running' && st.phase !== 'crashed') return;
  const elapsed = st.phase === 'running' ? serverNow() - st.startedAt : Math.log(st.crashPoint || 1) / (GROWTH * (st.speed || 1));
  const current = st.phase === 'running' ? multAt(elapsed) : (st.crashPoint || 1);
  const xRange = Math.max(9000, elapsed * 1.08);
  const yRange = Math.max(2.2, current * 1.12);
  const pad = 14 * dpr;
  const px = (t) => pad + (t / xRange) * (W - pad * 2);
  const py = (m) => H - pad - ((m - 1) / (yRange - 1)) * (H - pad * 2);
  const steps = 80;
  ctx.beginPath();
  ctx.moveTo(px(0), py(1));
  for (let i = 1; i <= steps; i += 1) { const t = (elapsed * i) / steps; ctx.lineTo(px(t), py(multAt(t))); }
  const crashed = st.phase === 'crashed';
  const color = crashed ? '255,93,115' : '188,237,5';
  const area = ctx.createLinearGradient(0, 0, 0, H);
  area.addColorStop(0, `rgba(${color},0.28)`);
  area.addColorStop(1, `rgba(${color},0)`);
  ctx.save();
  ctx.lineTo(px(elapsed), H - pad); ctx.lineTo(px(0), H - pad); ctx.closePath();
  ctx.fillStyle = area; ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.moveTo(px(0), py(1));
  for (let i = 1; i <= steps; i += 1) { const t = (elapsed * i) / steps; ctx.lineTo(px(t), py(multAt(t))); }
  ctx.strokeStyle = `rgb(${color})`;
  ctx.lineWidth = 3 * dpr;
  ctx.lineCap = 'round';
  ctx.shadowColor = `rgba(${color},0.7)`;
  ctx.shadowBlur = 12 * dpr;
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.beginPath(); ctx.arc(px(elapsed), py(current), 5 * dpr, 0, Math.PI * 2); ctx.fillStyle = crashed ? '#FF8A98' : '#D6FF4D'; ctx.fill();
}

function updateReadout() {
  if (st.phase === 'running') {
    const m = multAt(serverNow() - st.startedAt);
    multEl.textContent = fmtMult(m);
    multEl.className = 'live-mult display num';
    subEl.textContent = 'Tur devam ediyor';
  } else if (st.phase === 'crashed') {
    multEl.textContent = fmtMult(st.crashPoint);
    multEl.className = 'live-mult display num is-crashed';
    subEl.textContent = st.capped ? 'Maksimum çarpana ulaşıldı' : 'Patladı';
  } else if (st.phase === 'betting') {
    const left = Math.max(0, st.countdownEndsAt - serverNow());
    multEl.textContent = `${(left / 1000).toFixed(1).replace('.', ',')} sn`;
    multEl.className = 'live-mult display num is-waiting';
    subEl.textContent = 'Bahisler açık, yeni tur başlıyor';
  } else if (st.phase === 'paused') {
    multEl.textContent = 'Ara';
    multEl.className = 'live-mult display num is-waiting';
    subEl.textContent = 'Crash kısa süreliğine durduruldu';
  }
}

function loop() {
  updateReadout();
  draw();
  if (st.phase === 'running' || st.phase === 'betting') raf = requestAnimationFrame(loop);
  else raf = 0;
}
function kick() { if (!raf) raf = requestAnimationFrame(loop); }

function renderHistory() {
  historyEl.replaceChildren(...(st.history || []).slice(0, 14).map((r) => h('span', { class: `mult-chip ${r.point >= 10 ? 'is-high' : r.point >= 2 ? 'is-mid' : ''}` }, fmtMult(r.point))));
}
function renderPlayers() { playersEl.textContent = st.playersCount ? `Bu turda ${st.playersCount} oyuncu` : 'Bu turda henüz bahis yok'; }

function apply(next) {
  st = { ...st, ...next };
  statusEl.textContent = st.phase === 'running' ? 'Canlı tur' : st.phase === 'betting' ? 'Bahis süresi' : st.phase === 'crashed' ? 'Tur bitti' : st.phase === 'paused' ? 'Durduruldu' : 'Bekleniyor';
  renderHistory();
  renderPlayers();
  updateReadout();
  draw();
  kick();
}

export function initLiveCrash() {
  canvas = document.getElementById('liveCanvas');
  if (!canvas) return;
  ctx = canvas.getContext('2d');
  multEl = document.getElementById('liveMult');
  subEl = document.getElementById('liveSub');
  statusEl = document.getElementById('liveStatus');
  historyEl = document.getElementById('liveHistory');
  playersEl = document.getElementById('livePlayers');
  resize();
  window.addEventListener('resize', () => { resize(); draw(); });
  if (prefersReducedMotion()) { /* yine de çalışır; animasyon yalnızca sayı güncellemesidir */ }

  const subscribe = async () => {
    const r = await request('crash:subscribe', { lite: true });
    if (r && r.ok && r.state) apply(r.state);
    else statusEl.textContent = 'Crash şu an ulaşılamıyor';
  };
  onStatus((s) => { if (s === 'online') subscribe(); else if (s === 'offline') statusEl.textContent = 'Bağlantı bekleniyor…'; });
  onSocket('crash:round', (d) => apply({ phase: 'betting', roundId: d.roundId, countdownEndsAt: d.countdownEndsAt, crashPoint: null, capped: false, playersCount: 0 }));
  onSocket('crash:start', (d) => apply({ phase: 'running', roundId: d.roundId, startedAt: d.startedAt, speed: d.speed || st.speed }));
  onSocket('crash:crash', (d) => { st.history = [{ point: d.point, roundId: d.roundId }, ...(st.history || [])].slice(0, 30); apply({ phase: 'crashed', crashPoint: d.point, capped: !!d.capped }); });
  onSocket('crash:players', (d) => { st.playersCount = d.playersCount ?? (d.players || []).length; renderPlayers(); });
  onSocket('crash:paused', () => apply({ phase: 'paused' }));
}

export function liveCrashState() { return st; }
