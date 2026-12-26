/* Canlı Crash: afişte, oyun kartında, Oyunlar ekranında ve Canlı Akış panelinde sunucudaki gerçek tur oynar.
   Tur olayları soketten gelir, çarpan yerel saatle hesaplanır; yalnızca ekranda görünen sahneler çizilir. */
import { h, qsa, fmtNum, fmtMult } from '../core/dom.js?v=7';
import { onSocket, request, onStatus, send } from '../core/socket.js?v=7';
import { serverNow } from '../core/config.js?v=7';
import { createScene, multFor, heat } from '../games/crash-scene.js?v=7';

let st = { phase: 'idle', history: [], speed: 1, maxMultiplier: 100, countdownMs: 5000, playersCount: 0 };
const views = [];
let raf = 0;
let online = false;
let wired = false;
let retry = 0;

const elapsed = () => (st.phase === 'running' ? Math.max(0, serverNow() - st.startedAt) : 0);
const setText = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };

/** Tur bilgisinin yazıya dökülmüş hâli; tüm sahneler aynısını gösterir. */
function readout() {
  const p = st.playersCount;
  if (st.phase === 'running') return { phase: 'running', mult: fmtMult(multFor(elapsed(), st.speed, st.maxMultiplier)), sub: p ? `${fmtNum(p)} oyuncu uçuyor` : 'Roket yükseliyor' };
  if (st.phase === 'crashed') return { phase: st.capped ? 'capped' : 'crashed', mult: fmtMult(st.crashPoint), sub: st.capped ? 'En yüksek çarpana ulaştı' : 'Patladı' };
  if (st.phase === 'betting') return { phase: 'betting', mult: `${(Math.max(0, st.countdownEndsAt - serverNow()) / 1000).toFixed(1).replace('.', ',')} sn`, sub: 'Bahisler açık, kalkışa hazır' };
  if (st.phase === 'paused') return { phase: 'paused', mult: 'Ara', sub: 'Crash kısa süreliğine durduruldu' };
  return { phase: 'idle', mult: '…', sub: 'Tur bekleniyor' };
}
const STATUS = { running: 'Tur sürüyor', capped: 'Tur bitti', crashed: 'Tur bitti', betting: 'Bahisler açık', paused: 'Durduruldu', idle: 'Bekleniyor' };

function paintText(v, r) {
  if (v.root.dataset.phase !== r.phase) v.root.dataset.phase = r.phase;
  setText(v.mult, r.mult);
  setText(v.sub, r.sub);
  if (st.phase !== 'running') return;
  // Renk basamaklı değişir ki ışık katmanları her karede yeniden boyanmasın
  const m = multFor(elapsed(), st.speed, st.maxMultiplier);
  const next = heat(Math.exp(Math.round(Math.log(m) * 16) / 16)).join(' ');
  if (next !== v.tint) { v.tint = next; v.root.style.setProperty('--heat', next); }
}

function drawView(v, now) {
  if (!v.scene) return;
  const left = st.countdownEndsAt - serverNow();
  v.scene.draw({ phase: st.phase, elapsed: elapsed(), speed: st.speed, max: st.maxMultiplier, crashPoint: st.crashPoint || 1, capped: st.capped, ready: 1 - Math.max(0, left || 0) / Math.max(1, st.countdownMs) }, now);
}

/** Görünen sahne yoksa döngü durur (pil ve işlemci); görününce kaldığı turdan sürer. */
function loop(now) {
  raf = 0;
  const shown = views.filter((v) => v.visible);
  if (!shown.length) return;
  const r = readout();
  let busy = false;
  for (const v of shown) { paintText(v, r); drawView(v, now); busy = busy || !!v.scene?.busy; }
  if (st.phase === 'running' || st.phase === 'betting' || busy) raf = requestAnimationFrame(loop);
}
function kick() { if (!raf) raf = requestAnimationFrame(loop); }

const chip = (r) => h('span', { class: `mult-chip ${r.capped || r.point >= 10 ? 'is-high' : r.point >= 2 ? 'is-mid' : 'is-low'}` }, fmtMult(r.point));
function paintStatic() {
  const r = readout();
  for (const v of views) {
    paintText(v, r);
    if (v.history) v.history.replaceChildren(...st.history.slice(0, Number(v.history.dataset.max) || 6).map(chip));
    setText(v.status, online ? STATUS[r.phase] : 'Bağlantı bekleniyor…');
    setText(v.players, st.playersCount ? `Bu turda ${fmtNum(st.playersCount)} oyuncu` : 'Bu turda henüz bahis yok');
  }
  // Oyunlar ekranındaki "Şu an" hücresi de aynı turu anlatır
  for (const cell of qsa('[data-crash-now]')) {
    setText(cell, !online ? 'Bağlanıyor…' : r.phase === 'crashed' || r.phase === 'capped' ? `Son tur ${r.mult}` : STATUS[r.phase]);
    cell.classList.toggle('is-live', online && r.phase !== 'paused');
  }
  kick();
}

function apply(next) { st = { ...st, ...next }; paintStatic(); }

function mount(root, compact) {
  const canvas = root.querySelector('canvas'); // yoksa (3B görselli kart) yalnızca yazılar canlıdır
  const part = (name) => root.querySelector(`[data-lc="${name}"]`);
  const v = { root, scene: canvas ? createScene(canvas, { compact }) : null, visible: false, tint: '', mult: part('mult'), sub: part('sub'), history: part('history'), status: part('status'), players: part('players') };
  views.push(v);
  const fit = () => { if (!v.scene) kick(); else if (v.scene.resize()) { drawView(v, performance.now()); kick(); } };
  const size = new ResizeObserver(fit);
  if (canvas) size.observe(canvas);
  const seen = new IntersectionObserver((entries) => { v.visible = entries[entries.length - 1].isIntersecting; if (v.visible) fit(); }, { rootMargin: '40px' });
  seen.observe(root);
  return () => {
    size.disconnect(); seen.disconnect();
    const at = views.indexOf(v);
    if (at < 0) return;
    views.splice(at, 1);
    if (!views.length) { clearTimeout(retry); send('crash:unsubscribe'); }
  };
}

async function subscribe() {
  clearTimeout(retry);
  if (!views.length) return;
  const r = await request('crash:subscribe', {});
  if (r?.ok && r.state) { for (const v of views) v.scene?.reset(); apply(r.state); } else if (views.length) retry = setTimeout(subscribe, 8000);
}

/** Sayfadaki sabit sahneler (ana sayfa). */
export function initLiveCrash() { for (const root of qsa('[data-live-crash]')) mountLiveCrash(root); }

/** Tek sahne bağlar; dönen fonksiyon sahneyi kaldırır, son sahne de kalkınca tur aboneliği bırakılır. */
export function mountLiveCrash(root, { compact = true } = {}) {
  const off = mount(root, compact);
  if (wired) { if (views.length === 1 && online) subscribe(); } else wire();
  paintStatic();
  return off;
}

function wire() {
  wired = true;
  onStatus((s) => {
    online = s === 'online';
    if (online) subscribe(); else if (s === 'offline') apply({ phase: 'idle' });
  });
  onSocket('crash:round', (d) => { for (const v of views) v.scene?.reset(); apply({ phase: 'betting', roundId: d.roundId, countdownEndsAt: d.countdownEndsAt, countdownMs: d.countdownMs || Math.max(1000, d.countdownEndsAt - serverNow()), crashPoint: null, capped: false, playersCount: 0, maxMultiplier: d.maxMultiplier || st.maxMultiplier }); });
  onSocket('crash:start', (d) => apply({ phase: 'running', roundId: d.roundId, startedAt: d.startedAt, speed: d.speed || st.speed }));
  onSocket('crash:crash', (d) => {
    for (const v of views) if (v.visible) { if (d.capped) v.scene?.flyAway(); else v.scene?.explode(); }
    apply({ phase: 'crashed', crashPoint: d.point, capped: !!d.capped, history: [{ point: d.point, capped: !!d.capped, roundId: d.roundId }, ...st.history].slice(0, 30) });
  });
  onSocket('crash:players', (d) => { st.playersCount = d.playersCount ?? (d.players || []).length; paintStatic(); });
  onSocket('crash:paused', () => apply({ phase: 'paused' }));
}
