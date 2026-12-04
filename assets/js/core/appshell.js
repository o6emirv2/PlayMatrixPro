/* Uygulama kabuğu: üst ilerleme çubuğu, bağlantı durumu, ana ekrana yükleme, tam ekran (PWA) ayarları ve sayı animasyonları. */
import { h, icon, qs, fmtNum, prefersReducedMotion } from './dom.js?v=4';
import { openModal, toast } from './ui.js?v=4';
import { onStatus } from './socket.js?v=4';
import { setActivityHook } from './api.js?v=4';
import { emit } from './store.js?v=4';

/* ------------------------------ Kurulum (PWA) ------------------------------ */
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; emit('installable', true); });
window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  emit('installable', false);
  try { localStorage.setItem('pm_installed', '1'); } catch (_) { /* yoksay */ }
  toast({ title: 'PlayMatrix ana ekranına eklendi', body: 'Artık uygulama gibi tam ekran açılıyor.', tone: 'ok' });
});

export const install = {
  get standalone() { return matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: minimal-ui)').matches || navigator.standalone === true; },
  get ios() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); },
  get available() { return !this.standalone && (!!deferredPrompt || this.ios); },
  async prompt() {
    if (deferredPrompt) {
      const ev = deferredPrompt;
      deferredPrompt = null;
      ev.prompt();
      const choice = await ev.userChoice.catch(() => ({ outcome: 'dismissed' }));
      emit('installable', false);
      return choice.outcome;
    }
    if (this.ios) { showIosGuide(); return 'guide'; }
    return 'unavailable';
  }
};

function showIosGuide() {
  const step = (n, ic, text) => h('li', { class: 'install-step' }, h('span', { class: 'install-num' }, String(n)), icon(ic), h('span', {}, text));
  openModal({
    title: 'Ana ekrana ekle',
    content: h('div', { class: 'install-guide' },
      h('p', { class: 'muted' }, 'iPhone ve iPad\'de PlayMatrix\'i Safari\'den uygulama gibi ekleyebilirsin:'),
      h('ol', { class: 'install-steps' },
        step(1, 'share', 'Safari\'nin alt çubuğundaki Paylaş düğmesine dokun.'),
        step(2, 'square-plus', 'Listeyi kaydırıp "Ana Ekrana Ekle"yi seç.'),
        step(3, 'check', 'Sağ üstteki "Ekle"ye dokun. Simge ana ekranında belirir.'))),
    actions: [{ label: 'Anladım', variant: 'btn-gold', value: true }]
  });
}

/** Ana sayfada, mobilde ve ikinci ziyaretten itibaren gösterilen, kapatılabilir yükleme önerisi. */
function maybeInstallHint(page) {
  if (page !== 'home' || install.standalone) return;
  let visits = 0; let dismissedAt = 0;
  try {
    visits = Number(localStorage.getItem('pm_visits') || 0) + 1;
    localStorage.setItem('pm_visits', String(visits));
    dismissedAt = Number(localStorage.getItem('pm_install_dismissed') || 0);
  } catch (_) { return; }
  if (visits < 2 || Date.now() - dismissedAt < 14 * 86400000 || !matchMedia('(max-width: 760px)').matches) return;
  const show = () => {
    if (!install.available || qs('.install-hint')) return;
    const close = () => { card.classList.add('is-leaving'); setTimeout(() => card.remove(), 250); try { localStorage.setItem('pm_install_dismissed', String(Date.now())); } catch (_) { /* yoksay */ } };
    const card = h('aside', { class: 'install-hint', role: 'dialog', 'aria-label': 'Uygulamayı yükle' },
      h('img', { src: '/assets/img/icon-192.png', alt: '', width: '44', height: '44' }),
      h('div', { class: 'install-hint-text' }, h('strong', {}, 'PlayMatrix\'i ana ekrana ekle'), h('span', {}, 'Tam ekran açılır, tek dokunuşla oyuna dönersin.')),
      h('div', { class: 'install-hint-actions' },
        h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: async () => { close(); await install.prompt(); } } }, 'Yükle'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Şimdi değil', on: { click: close } }, icon('x'))));
    document.body.append(card);
  };
  setTimeout(show, 2500);
  window.addEventListener('beforeinstallprompt', () => setTimeout(show, 1200), { once: true });
}

/* ------------------------------ Üst ilerleme çubuğu ------------------------------ */
function progressBar() {
  const bar = h('div', { class: 'app-progress', 'aria-hidden': 'true' }, h('i'));
  document.body.append(bar);
  let inflight = 0; let timer = 0;
  const finish = () => {
    if (!bar.classList.contains('is-on')) return;
    bar.classList.add('is-done');
    setTimeout(() => bar.classList.remove('is-on', 'is-done', 'is-nav'), 320);
  };
  setActivityHook((delta) => {
    inflight = Math.max(0, inflight + delta);
    if (inflight > 0 && !timer && !bar.classList.contains('is-on')) {
      timer = setTimeout(() => { timer = 0; if (inflight > 0) bar.classList.add('is-on'); }, 280);
    }
    if (inflight === 0) { clearTimeout(timer); timer = 0; finish(); }
  });
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.target === '_blank' || a.hasAttribute('download')) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname === location.pathname && url.search === location.search) return;
    bar.classList.add('is-on', 'is-nav');
  });
  window.addEventListener('pageshow', () => bar.classList.remove('is-on', 'is-nav', 'is-done'));
}

/* ------------------------------ Bağlantı durumu ------------------------------ */
function connectionPill() {
  const pill = h('div', { class: 'conn-pill', role: 'status', 'aria-live': 'polite', hidden: true }, h('span', { class: 'conn-dot' }), h('span', { class: 'conn-text' }));
  document.body.append(pill);
  let shownBecause = '';
  let showTimer = 0;
  const text = pill.querySelector('.conn-text');
  const show = (reason, label, delay) => {
    clearTimeout(showTimer);
    showTimer = setTimeout(() => {
      shownBecause = reason;
      text.textContent = label;
      pill.className = `conn-pill is-${reason}`;
      pill.hidden = false;
    }, delay);
  };
  const recovered = () => {
    clearTimeout(showTimer);
    if (!shownBecause) return;
    shownBecause = '';
    text.textContent = 'Yeniden bağlandı';
    pill.className = 'conn-pill is-ok';
    setTimeout(() => { if (!shownBecause) pill.hidden = true; }, 1600);
  };
  window.addEventListener('offline', () => show('offline', 'İnternet bağlantısı yok', 0));
  window.addEventListener('online', recovered);
  onStatus((s) => {
    if (s === 'online') recovered();
    else if (s === 'offline' && navigator.onLine) show('socket', 'Sunucuyla bağlantı koptu, yeniden bağlanılıyor', 2500);
  });
}

/* ------------------------------ Sayı animasyonları ------------------------------ */
/** Bir sayıyı mevcut değerden yenisine akıcı biçimde sayar. Önceki değeri döndürür. */
export function animateNumber(el, to, { duration = 700, format = fmtNum } = {}) {
  if (!el) return 0;
  const from = Number(el.dataset.value ?? (String(el.textContent).replace(/[^\d-]/g, '') || 0)) || 0;
  el.dataset.value = String(to);
  cancelAnimationFrame(Number(el.dataset.raf || 0));
  if (prefersReducedMotion() || from === to || document.hidden) { el.textContent = format(to); return from; }
  const start = performance.now();
  const stepFn = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - (1 - t) ** 3;
    el.textContent = format(Math.round(from + (to - from) * eased));
    if (t < 1) el.dataset.raf = String(requestAnimationFrame(stepFn));
  };
  el.dataset.raf = String(requestAnimationFrame(stepFn));
  return from;
}

/** Bakiye değişiminde cüzdanın yanında beliren +/− rozeti. */
export function floatDelta(host, delta) {
  if (!host || !delta || prefersReducedMotion()) return;
  const b = h('span', { class: `delta-float ${delta > 0 ? 'is-up' : 'is-down'}`, 'aria-hidden': 'true' }, `${delta > 0 ? '+' : '−'}${fmtNum(Math.abs(delta))}`);
  host.append(b);
  setTimeout(() => b.remove(), 1500);
}

/** Cüzdan elemanını yeni bakiyeye taşır: sayaç + fark rozeti + hafif vurgu. */
export function updateWallet(amountEl, hostEl, balance) {
  if (!amountEl) return;
  const from = animateNumber(amountEl, balance);
  const delta = balance - from;
  if (delta && hostEl) {
    floatDelta(hostEl, delta);
    hostEl.classList.remove('is-up', 'is-down');
    void hostEl.offsetWidth;
    hostEl.classList.add(delta > 0 ? 'is-up' : 'is-down');
  }
}

/* ------------------------------ Başlat ------------------------------ */
let started = false;
export function initAppShell({ page }) {
  if (started) return;
  started = true;
  document.documentElement.classList.toggle('is-standalone', install.standalone);
  progressBar();
  connectionPill();
  maybeInstallHint(page);
}
