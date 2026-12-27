/* Oyuna giriş denetimi: oyunlar yalnızca oturum açıkken açılır. Ana sayfa ve oyun sayfaları aynı kuralı kullanır. */
import { h, icon, qs } from './dom.js?v=10';

export const GAMES = {
  blackjack: { name: 'ONE BlackJack', art: '/assets/img/games/blackjack-t.webp' },
  crash: { name: 'Crash', art: '/assets/img/games/crash-t.webp' },
  chess: { name: 'Satranç', art: '/assets/img/games/chess-t.webp' },
  pisti: { name: 'Pişti', art: '/assets/img/games/pisti-t.webp' }
};
const QUERY = { join: /^[A-Za-z0-9]{4,10}$/, create: /^private$/, bet: /^\d{1,9}$/, invite: /^[\w-]{1,128}$/ };

/**
 * Adres bilinen bir oyuna aitse {game, name, href} verir, değilse null.
 * Yalnızca tanınan davet sorguları taşınır; başka bir siteye ya da sayfaya yönlendirme yapılamaz.
 */
export function gameTarget(raw) {
  if (!raw) return null;
  let url;
  try { url = new URL(raw, location.origin); } catch (_) { return null; }
  if (url.origin !== location.origin) return null;
  const m = /^\/games\/(blackjack|crash|chess|pisti)\/(?:index\.html)?$/.exec(url.pathname);
  if (!m) return null;
  const q = new URLSearchParams();
  for (const [k, re] of Object.entries(QUERY)) { const v = url.searchParams.get(k); if (v && re.test(v)) q.set(k, v); }
  const qsText = q.toString();
  return { game: m[1], name: GAMES[m[1]].name, href: `/games/${m[1]}/${qsText ? `?${qsText}` : ''}` };
}

/** Misafirin açtığı oyun adresi: giriş ekranına, girişten sonra da aynı oyuna döner. */
export const loginUrl = (raw = location.pathname + location.search) => {
  const t = gameTarget(raw);
  return t ? `/?panel=login&next=${encodeURIComponent(t.href)}` : '/?panel=login';
};

/* ---------------- Giriş sayfasına bağlı ipucu balonu ---------------- */
let tip = null;
export function hideGateTip() {
  if (!tip) return;
  const t = tip; tip = null;
  clearTimeout(t.timer); t.ro?.disconnect(); window.removeEventListener('resize', t.place);
  t.el.classList.add('is-leaving');
  setTimeout(() => t.el.remove(), 260);
}

/** Balon, açılan giriş sayfasını gösterir: telefonda sayfanın üstünde, geniş ekranda solunda durur. */
export function showGateTip({ game, title, body }) {
  hideGateTip();
  const el = h('div', { class: 'gate-tip', role: 'alert', data: { tone: game } },
    h('span', { class: 'gate-tip-ico', 'aria-hidden': 'true' }, icon('lock')),
    h('div', { class: 'gate-tip-text' }, h('strong', {}, title), h('span', {}, body)),
    h('i', { class: 'gate-tip-arrow', 'aria-hidden': 'true' }));
  el.addEventListener('click', hideGateTip);
  document.body.append(el);
  const place = () => {
    const sheet = qs('.auth-sheet');
    const phone = matchMedia('(max-width: 760px)').matches;
    const over = sheet?.offsetParent ? sheet : null;
    el.classList.toggle('is-side', !phone);
    if (!over) { el.classList.add('is-free'); return; }
    el.classList.remove('is-free');
    // offsetTop/offsetLeft açılış animasyonundan etkilenmez: balon son konuma göre yerleşir
    if (phone) {
      const room = over.offsetTop - 10;
      const fits = room >= el.offsetHeight + 12;
      el.classList.toggle('is-free', !fits);
      el.style.setProperty('--gt-y', `${Math.max(8, over.offsetTop - el.offsetHeight - 14)}px`);
    } else {
      el.style.setProperty('--gt-x', `${Math.max(12, over.offsetLeft - el.offsetWidth - 18)}px`);
      el.style.setProperty('--gt-y', `${over.offsetTop + 84}px`);
    }
  };
  const t = { el, place, timer: setTimeout(hideGateTip, 9000), ro: null };
  tip = t;
  place();
  requestAnimationFrame(place);
  const sheet = qs('.auth-sheet');
  if (sheet) { t.ro = new ResizeObserver(place); t.ro.observe(sheet); }
  window.addEventListener('resize', place);
}
