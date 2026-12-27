/*
 * Oyun giriş introsu. Çubuk ve sahne gerçek yükleme işlerine bağlıdır; hiçbir adım süreyle "geçilmez":
 * dosyalar + yazı tipi → yönetim ayarları → hesap → soket bağlantısı → oyunun sunucudaki güncel durumu → görseller.
 * Son adım bitince sahne kapanış hareketini oynatır ve oyun ekranı açılır.
 */
import { h, qs, icon, prefersReducedMotion } from '../core/dom.js?v=10';
import { state, on } from '../core/store.js?v=10';
import { onStatus } from '../core/socket.js?v=10';

const WEIGHT = { files: 14, config: 22, auth: 20, socket: 14, state: 18, art: 12 };
const ORDER = Object.keys(WEIGHT);
const LABEL = {
  files: 'Oyun dosyaları yükleniyor',
  config: 'Oyun ayarları alınıyor',
  auth: 'Hesabın doğrulanıyor',
  socket: 'Oyun sunucusuna bağlanılıyor',
  state: { blackjack: 'Masadaki el alınıyor', crash: 'Canlı tur alınıyor', chess: 'Odalar hazırlanıyor', pisti: 'Deste karıştırılıyor' },
  art: 'Görseller hazırlanıyor'
};
const READY = { blackjack: 'Yayındasın', crash: 'Kalkış!', chess: 'Tahta hazır', pisti: 'Kartlar dağıtılıyor' };
const IMG = '/assets/img/';
const boardImg = () => { let id = ''; try { id = localStorage.getItem('pm_board') || ''; } catch (_) { /* yoksay */ } return `${IMG}tables/board-${/^(zumrut|ametist|ceviz)$/.test(id) ? id : 'gece'}.webp`; };
/** Oyunun ilk ekranında ve masasında görünen görseller: hepsi çözülmeden intro kapanmaz. */
const ART = {
  blackjack: () => [`${IMG}cards/courts.webp`, `${IMG}cards/back.webp`],
  crash: () => [`${IMG}games/rocket.webp`],
  chess: () => [`${IMG}games/chess-w.webp`, `${IMG}games/pot.webp`, `${IMG}games/pieces.webp`, boardImg()],
  pisti: () => [`${IMG}games/pisti-w.webp`, `${IMG}games/pot.webp`, `${IMG}cards/courts.webp`, `${IMG}cards/back.webp`, `${IMG}tables/felt.webp`, `${IMG}tables/${window.matchMedia('(min-width: 760px), (orientation: landscape) and (max-height: 520px)').matches ? 'rail-wide' : 'rail'}.webp`]
};
/** Sonradan gerekebilecekler (bekleme odası, kupa): intro kapandıktan sonra boş vakitte indirilir. */
const LATER = ['tables/felt.webp', 'tables/rail.webp', 'games/cup.webp'];
const MIN_MS = 1500; // sahne tanınmadan kaybolmasın
const SLOW_MS = 9000;
const STUCK_MS = 24000;

let ctl = null;

/** Oyun modülü sunucudan ilk durumu alınca çağırır. */
export const introDone = (step) => ctl?.done(step);
/** Intro kapanınca (ya da hiç yoksa hemen) çalışır: oyun içi hareketler perde arkasında oynamasın. */
export function afterIntro(fn) { if (ctl) ctl.waiters.push(fn); else fn(); }

function loadArt(page) {
  return Promise.all(ART[page]().map((src) => {
    const img = new Image();
    img.src = src;
    return img.decode().catch(() => null); // görsel gelmezse oyun yine açılır
  }));
}

export function startIntro(page, art = null) {
  const el = qs('#intro');
  const t0 = performance.now();
  const stepEl = qs('#introStep', el); const pctEl = qs('#introPct', el); const noteEl = qs('#introNote', el); const actEl = qs('#introActions', el);
  qs('.intro-fallback', el)?.remove(); // betik çalıştı: "sayfayı yenile" yedeği gereksiz
  const finished = new Set();
  let shown = 0; let raf = 0; let closing = false; let last = t0; let failed = false;
  const waiters = [];
  const reduced = prefersReducedMotion();
  el.classList.toggle('is-calm', reduced);
  const label = (k) => (typeof LABEL[k] === 'string' ? LABEL[k] : LABEL[k][page]);
  const current = () => ORDER.find((k) => !finished.has(k));
  const total = () => ORDER.reduce((a, k) => a + (finished.has(k) ? WEIGHT[k] : 0), 0);

  const setStep = (text) => { if (stepEl.textContent !== text) stepEl.textContent = text; };
  const paint = (v) => {
    el.style.setProperty('--p', (v / 100).toFixed(4));
    const n = Math.floor(v);
    pctEl.textContent = `%${n}`;
    el.setAttribute('aria-valuenow', String(n));
  };
  const setNote = (text) => { noteEl.textContent = text; noteEl.hidden = !text; };
  const showActions = () => {
    if (!actEl.hidden) return;
    actEl.replaceChildren(
      h('button', { class: 'btn btn-gold', type: 'button', on: { click: () => location.reload() } }, icon('refresh-cw'), 'Tekrar dene'),
      h('a', { class: 'btn btn-line', href: '/#oyunlar' }, 'Ana sayfa'));
    actEl.hidden = false;
  };

  function close() {
    if (closing) return;
    closing = true;
    cancelAnimationFrame(raf);
    clearInterval(watch);
    paint(100);
    setStep(READY[page]);
    setNote('');
    el.classList.add('is-out');
    document.body.classList.remove('has-intro');
    // Sahne kapanırken oyun altta canlanmaya başlar
    setTimeout(() => {
      const list = waiters.splice(0);
      ctl = null;
      for (const fn of list) { try { fn(); } catch (error) { console.error('[intro]', error); } }
      if (page === 'chess' || page === 'pisti') (window.requestIdleCallback || ((fn) => setTimeout(fn, 1200)))(() => LATER.forEach((src) => { new Image().src = IMG + src; }));
    }, reduced ? 0 : 420);
    setTimeout(() => el.remove(), reduced ? 260 : 980);
  }

  function frame(now) {
    const dt = Math.min(64, now - last); last = now;
    const base = total();
    const next = current();
    // Hedef: biten adımların toplamı + süren adımın en çok %70'i (yavaşça yaklaşır, adım bitmeden geçilmez)
    const room = next && !failed ? WEIGHT[next] * 0.7 : 0;
    const goal = next ? base + room : 100;
    const speed = next && shown >= base ? 0.0011 : 0.0085;
    shown += (goal - shown) * (1 - Math.exp(-dt * speed));
    if (!next && shown > 99.4) shown = 100;
    paint(Math.min(100, shown));
    if (shown >= 100 && now - t0 >= (reduced ? 500 : MIN_MS)) { close(); return; }
    raf = requestAnimationFrame(frame);
  }

  function done(step) {
    if (finished.has(step)) return;
    finished.add(step);
    const next = current();
    if (next && !failed) setStep(label(next)); // sonradan inen bir görsel hata bildirimini silmesin
  }

  function fail(title, text) {
    failed = true;
    el.classList.add('is-failed');
    setStep(title);
    setNote(text);
    showActions();
  }

  const watch = setInterval(() => {
    if (document.hidden) return;
    const age = performance.now() - t0;
    const next = current();
    if (!next || failed) return;
    if (age > STUCK_MS) { setNote('Beklediğimizden uzun sürüyor. Denemeye devam ediyoruz; istersen sayfayı yenile.'); showActions(); }
    else if (age > SLOW_MS && noteEl.hidden) setNote(navigator.onLine === false ? 'İnternet bağlantın yok. Bağlanınca devam edecek.' : 'Sunucu uyanıyor, birazdan hazır.');
  }, 1000);

  ctl = { done, fail, setNote, waiters };
  document.body.classList.add('has-intro');
  setStep(label('files'));
  raf = requestAnimationFrame((n) => { last = n; frame(n); });

  // Adımların gerçek kaynakları
  document.fonts.ready.then(() => done('files'));
  Promise.all([loadArt(page), art]).then(() => done('art'));
  on('config', () => done('config'));
  on('auth', () => { if (state.auth.status === 'ready') done('auth'); });
  onStatus((s) => { if (s === 'online') done('socket'); });
  if (document.hidden) document.addEventListener('visibilitychange', () => { last = performance.now(); }, { once: true });
  return ctl;
}
