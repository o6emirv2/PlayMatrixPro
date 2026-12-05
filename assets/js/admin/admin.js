/* PlayMatrix Yönetim Paneli: 3 adımlı giriş, kenar menü, bölüm yönlendirme ve genel bakış. */
import { h, icon, qs, fmtNum, replace } from '../core/dom.js?v=5';
import { boot } from '../core/app.js?v=5';
import * as auth from '../core/auth.js?v=5';
import { api, setAdminSessionProvider, onAuthError } from '../core/api.js?v=5';
import { connectSocket, onSocket, request, onStatus } from '../core/socket.js?v=5';
import { toast, toastError, avatar, confirmDialog } from '../core/ui.js?v=5';
import { openAuth } from '../home/authui.js?v=5';
import { A, loadConfig, page, card, grid, stat, dbStat, table, chip, mc, pct, when, duration } from './kit.js?v=5';
import { trendChart, chartCard, bucketize, clock } from './charts.js?v=5';
import { describe as describeFeedItem } from '../home/feed.js?v=5';
import { initPalette, openPalette, MOD } from './palette.js?v=5';
import { renderUsers, renderUser } from './users.js?v=5';
import { renderCrash, renderTableGame, renderBots } from './games.js?v=5';
import { renderHome, renderRewards, renderPromos, renderLevels, renderChat, renderSupport, renderBroadcasts, renderMaintenance, renderAudit } from './settings.js?v=5';

const SESSION_KEY = 'pm_admin_session';
const root = qs('#adminRoot');
let session = null;
let sessionExpires = 0;
let currentRoute = '';
let refreshTimer = 0;
let sessionTimer = 0;
let shellWired = false;

try { const raw = sessionStorage.getItem(SESSION_KEY); if (raw) ({ token: session, expiresAt: sessionExpires } = JSON.parse(raw)); } catch (_) { session = null; }
setAdminSessionProvider(() => session);

const NAV = [
  ['Genel', [['dashboard', 'layout-dashboard', 'Genel bakış']]],
  ['Oyuncular', [['users', 'users', 'Kullanıcılar'], ['support', 'life-buoy', 'Destek talepleri'], ['chat', 'message-square', 'Sohbet ve şikâyetler']]],
  ['Oyunlar', [['crash', 'trending-up', 'Crash kontrolü'], ['chess', 'chess-knight', 'Satranç'], ['pisti', 'suit-spade', 'Pişti'], ['bots', 'bot', 'Bot zorlukları']]],
  ['Ekonomi', [['rewards', 'gift', 'Ödüller ve çark'], ['promos', 'ticket', 'Promosyon kodları'], ['levels', 'trophy', 'Seviye sistemi']]],
  ['İçerik', [['home', 'house', 'Ana sayfa'], ['broadcasts', 'megaphone', 'Duyurular']]],
  ['Sistem', [['maintenance', 'wrench', 'Bakım modu'], ['audit', 'shield-check', 'Denetim ve sistem']]]
];
/** Mobil alt sekme çubuğundaki hızlı bölümler (kalanlar "Menü" çekmecesinde). */
const TABS = [['dashboard', 'layout-dashboard', 'Genel'], ['users', 'users', 'Oyuncular'], ['crash', 'trending-up', 'Crash'], ['support', 'life-buoy', 'Destek']];
const NAV_LABEL = Object.fromEntries(NAV.flatMap(([, items]) => items.map(([id, , label]) => [id, label])));

/* ------------------------------ Oturum ------------------------------ */
function saveSession(token, expiresAt) {
  session = token; sessionExpires = expiresAt;
  try { if (token) sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token, expiresAt })); else sessionStorage.removeItem(SESSION_KEY); } catch (_) { /* yoksay */ }
}

onAuthError((err) => {
  if (!session) return;
  if (err.code === 'AUTH_INVALID' || err.status === 401) { saveSession(null, 0); renderGate('Oturumun sona erdi. Güvenlik için yeniden doğrula.'); }
});

/* ------------------------------ Giriş kapısı ------------------------------ */
function gateFrame(...children) {
  return h('div', { class: 'ad-gate' },
    h('div', { class: 'ad-gate-card' },
      h('div', { class: 'ad-gate-brand' }, h('img', { src: '/assets/img/crest-96.webp', alt: '' }), h('div', {}, h('b', {}, 'PlayMatrix'), h('span', {}, 'Yönetim paneli'))),
      ...children,
      h('p', { class: 'ad-gate-foot' }, icon('shield-check'), 'Tüm girişler ve işlemler denetim kaydına yazılır.')));
}

async function renderGate(message = '') {
  clearInterval(refreshTimer);
  clearInterval(sessionTimer);
  document.body.classList.remove('is-shell');
  const a = auth.currentAuth();
  if (!a.signedIn) {
    replace(root, gateFrame(
      h('h1', { class: 'ad-gate-title' }, 'Yönetici girişi'),
      h('p', { class: 'muted' }, 'Önce yönetici olarak tanımlı PlayMatrix hesabınla giriş yap. Ardından panel şifresi ve güvenlik PIN\'i istenir.'),
      message ? h('p', { class: 'ad-gate-msg' }, message) : null,
      h('button', { class: 'btn btn-gold btn-block', type: 'button', on: { click: () => openAuth('login') } }, icon('log-in'), 'Hesabınla giriş yap'),
      h('a', { class: 'btn btn-ghost btn-block', href: '/' }, 'Siteye dön')));
    return;
  }
  let status;
  try { status = await api.get('/api/admin/auth/status'); } catch (error) { replace(root, gateFrame(h('p', { class: 'ad-gate-msg' }, error.message || 'Sunucuya ulaşılamadı.'))); return; }
  if (!status.isAdmin) {
    replace(root, gateFrame(
      h('h1', { class: 'ad-gate-title' }, 'Yetkin yok'),
      h('p', { class: 'muted' }, `${a.email || 'Bu hesap'} yönetici olarak tanımlı değil. Yönetici hesabıyla giriş yapmalısın.`),
      h('button', { class: 'btn btn-line btn-block', type: 'button', on: { click: async () => { await auth.logout(); renderGate(); } } }, icon('log-out'), 'Çıkış yap ve başka hesapla gir')));
    return;
  }
  if (session && status.session) { enterShell(); return; }
  if (!status.configured) {
    replace(root, gateFrame(h('h1', { class: 'ad-gate-title' }, 'Kurulum eksik'), h('p', { class: 'muted' }, 'Sunucuda ADMIN_PASSWORD_HASH ve ADMIN_PIN_HASH ortam değişkenleri tanımlı değil. README\'deki adımlarla tanımladıktan sonra sunucuyu yeniden başlat.')));
    return;
  }
  saveSession(null, 0);
  let ticket = null;
  try { const s = await api.post('/api/admin/auth/start'); ticket = s.ticket; } catch (error) { replace(root, gateFrame(h('h1', { class: 'ad-gate-title' }, 'Giriş başlatılamadı'), h('p', { class: 'ad-gate-msg' }, error.message))); return; }
  const err = h('p', { class: 'ad-gate-msg', role: 'alert', hidden: !message }, message);
  const steps = h('ol', { class: 'ad-steps' }, h('li', { class: 'is-done' }, 'Hesap'), h('li', { class: 'is-current' }, 'Şifre'), h('li', {}, 'PIN'));
  const pass = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Panel şifresi', required: true, autofocus: true });
  const form = h('form', { class: 'ad-gate-form', on: { submit: async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; err.hidden = true;
    try {
      const r = await api.post('/api/admin/auth/password', { ticket, password: pass.value });
      ticket = r.ticket;
      pinStep();
    } catch (error2) { err.textContent = error2.message; err.hidden = false; pass.select(); } finally { btn.disabled = false; }
  } } },
  h('label', { class: 'ad-field' }, h('span', { class: 'ad-label' }, 'Panel şifresi'), pass),
  h('button', { class: 'btn btn-gold btn-block', type: 'submit' }, 'Devam et'));
  replace(root, gateFrame(h('h1', { class: 'ad-gate-title' }, 'Kimliğini doğrula'), h('p', { class: 'muted' }, `${a.email || ''} hesabıyla giriş yapıldı.`), steps, err, form));
  pass.focus();

  function pinStep() {
    steps.children[1].className = 'is-done';
    steps.children[2].className = 'is-current';
    const boxes = Array.from({ length: 6 }, (_, i) => h('input', { class: 'input ad-pin', type: 'password', inputmode: 'numeric', maxlength: '1', autocomplete: 'one-time-code', 'aria-label': `PIN ${i + 1}. hane` }));
    const submit = async () => {
      const pin = boxes.map((b) => b.value).join('');
      if (pin.length < 6) return;
      err.hidden = true;
      boxes.forEach((b) => { b.disabled = true; });
      try {
        const r = await api.post('/api/admin/auth/pin', { ticket, pin });
        saveSession(r.sessionToken, r.expiresAt);
        enterShell();
      } catch (error3) {
        err.textContent = error3.message; err.hidden = false;
        boxes.forEach((b) => { b.disabled = false; b.value = ''; });
        boxes[0].focus();
        if (/geçersiz|süresi doldu|Baştan/.test(error3.message)) setTimeout(() => renderGate(error3.message), 1200);
      }
    };
    boxes.forEach((b, i) => {
      b.addEventListener('input', () => { b.value = b.value.replace(/\D/g, '').slice(-1); if (b.value && boxes[i + 1]) boxes[i + 1].focus(); submit(); });
      b.addEventListener('keydown', (e) => { if (e.key === 'Backspace' && !b.value && boxes[i - 1]) boxes[i - 1].focus(); });
      b.addEventListener('paste', (e) => {
        const digits = (e.clipboardData?.getData('text') || '').replace(/\D/g, '').slice(0, 6);
        if (!digits) return;
        e.preventDefault();
        digits.split('').forEach((d, k) => { if (boxes[k]) boxes[k].value = d; });
        boxes[Math.min(5, digits.length)]?.focus();
        submit();
      });
    });
    form.replaceWith(h('div', { class: 'ad-gate-form' }, h('span', { class: 'ad-label' }, 'Güvenlik PIN\'i'), h('div', { class: 'ad-pins' }, boxes)));
    boxes[0].focus();
  }
}

/* ------------------------------ Kabuk ------------------------------ */
async function enterShell() {
  document.body.classList.add('is-shell');
  const nav = h('nav', { class: 'ad-nav', 'aria-label': 'Yönetim menüsü' }, NAV.map(([group, items]) => h('div', { class: 'ad-nav-group' },
    h('span', { class: 'ad-nav-label' }, group),
    items.map(([id, ic, label]) => h('a', { class: 'ad-nav-link', href: `#/${id}`, data: { route: id } }, icon(ic), h('span', {}, label), h('i', { class: 'ad-badge', data: { badge: id }, hidden: true }))))));
  const a = auth.currentAuth();
  const who = a.email || 'Yönetici';
  const timer = h('span', { class: 'ad-session num', title: 'Oturum süresi' });
  const side = h('aside', { class: 'ad-side' },
    h('a', { class: 'ad-brand', href: '#/dashboard' }, h('img', { src: '/assets/img/crest-96.webp', alt: '' }), h('div', {}, h('b', {}, 'PlayMatrix'), h('span', {}, 'Yönetim'))),
    h('button', { class: 'ad-find', type: 'button', 'aria-label': `Ara veya git (${MOD} K)`, on: { click: () => { document.body.classList.remove('nav-open'); openPalette(); } } },
      icon('search'), h('span', {}, 'Ara veya git'), h('span', { class: 'ad-pal-keys', 'aria-hidden': 'true' }, h('kbd', { class: 'ad-kbd' }, MOD), h('kbd', { class: 'ad-kbd' }, 'K'))),
    nav,
    h('div', { class: 'ad-side-foot' },
      h('div', { class: 'ad-me' }, h('span', { class: 'ad-me-ava', 'aria-hidden': 'true' }, who.charAt(0).toLocaleUpperCase('tr-TR')), h('div', {}, h('b', { title: who }, who), timer)),
      h('div', { class: 'ad-side-actions' },
        h('a', { class: 'icon-btn', href: '/', target: '_blank', rel: 'noopener', title: 'Siteyi aç', 'aria-label': 'Siteyi yeni sekmede aç' }, icon('external-link')),
        h('button', { class: 'icon-btn', type: 'button', title: 'Çıkış', 'aria-label': 'Panelden çık', on: { click: logout } }, icon('log-out')))));
  const menuBtn = h('button', { class: 'icon-btn ad-menu-btn', type: 'button', 'aria-label': 'Menüyü aç', on: { click: () => document.body.classList.toggle('nav-open') } }, icon('menu'));
  const main = h('main', { class: 'ad-main', id: 'adMain', tabindex: '-1' });
  const findBtn = h('button', { class: 'icon-btn ad-find-btn', type: 'button', 'aria-label': 'Ara veya git', on: { click: () => openPalette() } }, icon('search'));
  const tabbar = h('nav', { class: 'ad-tabbar', 'aria-label': 'Hızlı menü' },
    TABS.map(([id, ic, label]) => h('a', { class: 'ad-tab', href: `#/${id}`, data: { route: id } }, icon(ic), h('span', {}, label), h('i', { class: 'ad-badge', data: { badge: id }, hidden: true }))),
    h('button', { class: 'ad-tab', type: 'button', 'aria-label': 'Tüm menüyü aç', on: { click: (e) => { e.stopPropagation(); document.body.classList.toggle('nav-open'); } } }, icon('menu'), h('span', {}, 'Menü')));
  const live = h('span', { class: 'ad-live', role: 'status' }, h('span', {}, 'Bağlanıyor'));
  const refreshBtn = h('button', { class: 'icon-btn ad-refresh-btn', type: 'button', title: 'Yenile', 'aria-label': 'Bu bölümü yenile', on: { click: () => route() } }, icon('refresh-cw'));
  const topbar = h('div', { class: 'ad-topbar' }, menuBtn,
    h('div', { class: 'ad-crumbs' }, h('span', { class: 'ad-crumbs-root' }, 'Yönetim'), icon('chevron-right'), h('span', { class: 'ad-topbar-title' }, 'Genel bakış')),
    live, refreshBtn, findBtn);
  replace(root, h('div', { class: 'ad-shell' }, side, h('div', { class: 'ad-content' }, topbar, main), tabbar));
  paintLive();
  initPalette({ nav: NAV, actions: [
    { icon: 'refresh-cw', label: 'Bu bölümü yenile', keywords: 'yenile güncelle', run: () => route() },
    { icon: 'external-link', label: 'Siteyi yeni sekmede aç', keywords: 'site ana sayfa', run: () => window.open('/', '_blank', 'noopener') },
    { icon: 'log-out', label: 'Panelden çık', keywords: 'çıkış oturum', run: () => logout() }
  ] });
  nav.addEventListener('click', () => document.body.classList.remove('nav-open'));
  if (!shellWired) {
    shellWired = true;
    document.addEventListener('click', (e) => {
      if (document.body.classList.contains('nav-open') && !e.target.closest('.ad-side') && !e.target.closest('.ad-menu-btn')) document.body.classList.remove('nav-open');
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.body.classList.remove('nav-open'); });
  }
  clearInterval(sessionTimer);
  sessionTimer = setInterval(() => {
    const left = Math.max(0, Math.floor((sessionExpires - Date.now()) / 1000));
    timer.textContent = sessionExpires ? `Oturum ${duration(left)}` : '';
    if (sessionExpires && left <= 0) { saveSession(null, 0); renderGate('Oturum süresi doldu.'); }
  }, 15000);
  timer.textContent = `Oturum ${duration(Math.max(0, Math.floor((sessionExpires - Date.now()) / 1000)))}`;
  try { await loadConfig(); } catch (error) { toastError(error, 'Ayarlar yüklenemedi'); }
  joinAdminRoom();
  route();
  refreshBadges();
}

async function joinAdminRoom() {
  const r = await request('admin:join', { session });
  if (!r.ok) return;
}
/* Üst çubuktaki canlı bağlantı göstergesi */
let socketStatus = 'idle';
const LIVE_TEXT = { online: 'Canlı', connecting: 'Bağlanıyor', offline: 'Bağlantı yok', idle: 'Bağlanıyor' };
function paintLive() {
  const el = qs('.ad-live');
  if (!el) return;
  el.classList.toggle('is-on', socketStatus === 'online');
  el.classList.toggle('is-off', socketStatus === 'offline');
  el.firstChild.textContent = LIVE_TEXT[socketStatus] || LIVE_TEXT.idle;
  el.title = socketStatus === 'online' ? 'Canlı veri bağlantısı açık' : 'Canlı veri bağlantısı kapalı; bölümler yenilenince güncellenir';
}
onStatus((s) => { socketStatus = s; paintLive(); if (s === 'online' && session) joinAdminRoom(); });
onSocket('admin:event', (e) => {
  if (e.type === 'report') toast({ title: 'Yeni şikâyet', body: 'Sohbet ve şikâyetler bölümünde inceleyebilirsin.', tone: 'info' });
  if (e.type === 'ticket') toast({ title: 'Yeni destek talebi', body: e.subject || '', tone: 'info' });
  refreshBadges();
});

async function refreshBadges() {
  try {
    const d = await api.get('/api/admin/dashboard');
    setBadge('support', d.pending.tickets);
    setBadge('chat', d.pending.reports);
    return d;
  } catch (_) { return null; }
}
function setBadge(id, n) {
  for (const el of document.querySelectorAll(`[data-badge="${id}"]`)) { el.hidden = !n; el.textContent = n > 99 ? '99+' : String(n || ''); }
}

async function logout() {
  const ok = await confirmDialog({ title: 'Panelden çık', body: 'Yönetici oturumun kapatılacak. Tekrar girişte şifre ve PIN istenir.', confirmText: 'Çıkış yap' });
  if (!ok) return;
  await api.post('/api/admin/auth/logout').catch(() => null);
  saveSession(null, 0);
  renderGate();
}

/* ------------------------------ Yönlendirme ------------------------------ */
const ROUTES = {
  dashboard: renderDashboard,
  users: renderUsers,
  user: renderUser,
  crash: renderCrash,
  chess: (m, a, o) => renderTableGame(m, 'chess', o),
  pisti: (m, a, o) => renderTableGame(m, 'pisti', o),
  bots: renderBots,
  home: renderHome,
  rewards: renderRewards,
  promos: renderPromos,
  levels: renderLevels,
  chat: renderChat,
  support: renderSupport,
  broadcasts: renderBroadcasts,
  maintenance: renderMaintenance,
  audit: renderAudit
};

async function route() {
  if (!session || !document.body.classList.contains('is-shell')) return;
  const hash = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [name, arg] = hash.split('/');
  const key = name === 'users' && arg ? 'user' : name;
  const fn = ROUTES[key] || renderDashboard;
  if (A.dirty.size && currentRoute && currentRoute !== hash) {
    const ok = await confirmDialog({ title: 'Kaydedilmemiş değişiklikler', body: 'Bu sayfadan ayrılırsan kaydetmediğin değişiklikler kaybolur.', confirmText: 'Kaydetmeden çık', danger: true });
    if (!ok) { history.replaceState(null, '', `#/${currentRoute}`); return; }
    A.draft = JSON.parse(JSON.stringify(A.config)); A.dirty.clear();
  }
  currentRoute = hash;
  clearInterval(refreshTimer);
  for (const el of document.querySelectorAll('.ad-nav-link, .ad-tab[data-route]')) el.classList.toggle('is-active', el.dataset.route === name);
  const topTitle = qs('.ad-topbar-title');
  if (topTitle) topTitle.textContent = NAV_LABEL[name] || 'Yönetim';
  const main = qs('#adMain');
  replace(main, h('div', { class: 'ad-loading' }, h('span', { class: 'spinner' })));
  try {
    const view = await fn(main, arg ? decodeURIComponent(arg) : '', { setRefresh: (f, ms) => { clearInterval(refreshTimer); refreshTimer = setInterval(f, ms); } });
    if (view) replace(main, view);
    main.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  } catch (error) {
    replace(main, page('Bir sorun oluştu', '', card('', h('p', { class: 'ad-gate-msg' }, error.message || 'Bölüm yüklenemedi.'))));
  }
}
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => { if (A.dirty.size) { e.preventDefault(); e.returnValue = ''; } });

/* ------------------------------ Genel bakış ------------------------------ */
const WINDOWS = [{ id: '60', label: 'Son 1 saat', minutes: 60, bucket: 2 }, { id: '360', label: 'Son 6 saat', minutes: 360, bucket: 10 }];
let dashWindow = (() => { try { return localStorage.getItem('pm_admin_window') || '60'; } catch (_) { return '60'; } })();
const fmtMs = (v) => `${String(Math.round(v * 10) / 10).replace('.', ',')} ms`;

function windowLabel(w) { return w.minutes === 60 ? 'son 1 saatte' : 'son 6 saatte'; }

function metricCharts(m) {
  const w = WINDOWS.find((x) => x.id === dashWindow) || WINDOWS[0];
  const items = (m?.items || []).slice(-(w.minutes + 1));
  const last = items[items.length - 1] || {};
  const first = items.find((it) => Number.isFinite(it.crashProfit)) || last;
  const wagered = items.reduce((a, it) => a + (it.wagered || 0), 0);
  const paid = items.reduce((a, it) => a + (it.paid || 0), 0);
  const played = items.reduce((a, it) => a + (it.games || 0), 0);
  const peak = items.reduce((a, it) => Math.max(a, it.online || 0), 0);
  const profitDelta = Number.isFinite(last.crashProfit) && Number.isFinite(first.crashProfit) ? last.crashProfit - first.crashProfit : null;
  const deltaOf = (v) => (v === null ? null : { tone: v > 0 ? 'good' : v < 0 ? 'bad' : 'flat', text: `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmtNum(Math.abs(v))} MC ${windowLabel(w)}` });
  return {
    trends: grid(3,
      chartCard({ title: 'Çevrimiçi oyuncular', value: fmtNum(last.online || 0), note: `${fmtNum(last.sockets || 0)} bağlantı, ${windowLabel(w)} en çok ${fmtNum(peak)}`,
        chart: trendChart({ points: bucketize(items, 1, (it) => it.online), name: 'Çevrimiçi oyuncular', format: (v) => `${fmtNum(v)} oyuncu` }) }),
      chartCard({ title: 'Bahis hacmi', value: mc(wagered), note: played ? `${fmtNum(played)} el, geri ödeme ${pct(wagered ? (paid / wagered) * 100 : 0)}` : `${windowLabel(w)} bahis yok`,
        chart: trendChart({ kind: 'bar', points: bucketize(items, w.bucket, (it) => it.wagered, 'sum'), name: `Bahis hacmi, ${w.bucket} dakikalık`, format: (v) => mc(v) }) }),
      chartCard({ title: 'Crash kasa neti', value: Number.isFinite(last.crashProfit) ? mc(last.crashProfit) : '—', delta: deltaOf(profitDelta), note: 'Tüm zamanların toplamı',
        chart: trendChart({ zero: true, points: bucketize(items, 1, (it) => (Number.isFinite(it.crashProfit) ? it.crashProfit : null), 'last'), name: 'Crash kasa neti', format: (v) => mc(v) }) })),
    server: grid(2,
      chartCard({ title: 'Bellek', value: `${fmtNum(last.rssMb || 0)} MB`, note: `Yığın ${fmtNum(last.heapMb || 0)} MB`,
        chart: trendChart({ height: 96, points: bucketize(items, 1, (it) => it.rssMb), name: 'Bellek kullanımı', format: (v) => `${fmtNum(v)} MB` }) }),
      chartCard({ title: 'Olay döngüsü gecikmesi', value: fmtMs(last.lagMs || 0), note: `Yüzde 99 dilimi ${fmtMs(last.lagP99Ms || 0)}. 50 ms üstü yavaşlama demektir.`,
        chart: trendChart({ height: 96, points: bucketize(items, 1, (it) => it.lagMs), name: 'Olay döngüsü gecikmesi', format: fmtMs }) }))
  };
}

function feedList(items) {
  if (!items?.length) return h('div', { class: 'ad-empty' }, 'Henüz canlı akışa düşen bir an yok. Büyük Crash çıkışları, masa galibiyetleri ve seviye atlamaları burada görünür.');
  return h('ol', { class: 'ad-feed' }, items.map((it) => {
    const d = describeFeedItem(it);
    return h('li', {}, h('a', { class: 'ad-feed-row', href: `#/users/${encodeURIComponent(it.uid)}` },
      avatar({ avatar: it.avatar, frame: it.frame, size: 30 }),
      h('span', { class: 'ad-feed-text' }, h('b', {}, it.username), h('span', {}, ...d.text)),
      d.amount ? h('span', { class: 'num ad-feed-amt' }, `+${fmtNum(d.amount)}`) : d.badge ? chip(`Sv. ${d.badge}`) : h('span'),
      h('time', { class: 'ad-feed-time' }, clock(it.at))));
  }));
}

function windowSwitch(onChange) {
  return h('div', { class: 'ad-seg', role: 'radiogroup', 'aria-label': 'Zaman aralığı', title: 'Grafikler dakikada bir örneklenir ve sunucu yeniden başlayınca sıfırlanır.' }, WINDOWS.map((w) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(w.id === dashWindow), class: w.id === dashWindow ? 'is-on' : '',
    on: { click: () => { if (w.id === dashWindow) return; dashWindow = w.id; try { localStorage.setItem('pm_admin_window', w.id); } catch (_) { /* yoksay */ } onChange(); } }
  }, w.label)));
}

async function renderDashboard(main, _arg, { setRefresh }) {
  let data = await api.get('/api/admin/dashboard');
  const build = (x) => {
    const c = x.crash;
    const u = x.users || {};
    const chess = x.live?.chess || {}; const pisti = x.live?.pisti || {};
    const botRows = [];
    for (const g of ['chess', 'pisti']) for (const [tier, r] of Object.entries(x.bots.games[g] || {})) if (r.games || r.practice) botRows.push({ game: g === 'chess' ? 'Satranç' : 'Pişti', tier, ...r });
    const charts = metricCharts(x.metrics);
    return page('Genel bakış', { text: `Son güncelleme ${new Date(x.server.serverTime).toLocaleTimeString('tr-TR')} · 15 saniyede bir kendiliğinden yenilenir`, actions: windowSwitch(() => replace(main, build(data))) },
      x.maintenance?.site ? h('div', { class: 'ad-alert is-warn' }, icon('wrench'), 'Site bakım modunda. Oyuncular siteye erişemiyor.', h('a', { href: '#/maintenance' }, 'Bakım ayarları')) : null,
      grid(5,
        stat('Çevrimiçi', fmtNum(x.online), { sub: `${fmtNum(x.sockets)} bağlantı`, tone: 'live', icon: 'activity' }),
        stat('Toplam kullanıcı', u.total == null ? '—' : fmtNum(u.total), { sub: u.newDay == null ? '' : `Son 24 saatte +${fmtNum(u.newDay)}`, icon: 'users' }),
        stat('Bu hafta yeni', u.newWeek == null ? '—' : fmtNum(u.newWeek), { sub: u.banned ? `${fmtNum(u.banned)} yasaklı hesap` : 'Yasaklı hesap yok', icon: 'user-plus' }),
        stat('Açık destek', fmtNum(x.pending.tickets), { sub: `${fmtNum(x.pending.ticketsActive)} aktif talep`, tone: x.pending.tickets ? 'warn' : '', icon: 'life-buoy' }),
        stat('Bekleyen şikâyet', fmtNum(x.pending.reports), { sub: x.pending.reports ? 'İnceleme bekliyor' : 'Bekleyen şikâyet yok', tone: x.pending.reports ? 'warn' : '', icon: 'flag' })),
      charts.trends,
      grid(2,
        card('Crash', h('div', { class: 'ad-stack' },
          grid(4,
            stat('Durum', c.paused ? 'Durduruldu' : ({ betting: 'Bahis alınıyor', running: 'Tur sürüyor', crashed: 'Patladı', idle: 'Beklemede', paused: 'Durduruldu' })[c.phase] || c.phase),
            stat('Tur', fmtNum(c.stats.rounds)),
            stat('RTP', pct(c.stats.rtpPct)),
            stat('Kasa net', mc(c.stats.houseProfit), { tone: c.stats.houseProfit < 0 ? 'bad' : 'good' })),
          h('div', { class: 'ad-mults' }, c.history.map((m) => h('span', { class: `ad-mult ${m.point >= 10 ? 'is-high' : m.point >= 2 ? 'is-mid' : 'is-low'}` }, `${String(m.point).replace('.', ',')}x`))),
          c.queue?.length ? h('p', { class: 'ad-hint' }, `Kuyrukta ${c.queue.length} manuel tur var: ${c.queue.slice(0, 8).map((p) => `${p}x`).join(', ')}`) : null),
        { actions: h('a', { class: 'btn btn-line btn-sm', href: '#/crash' }, 'Kontrol merkezi') }),
        card('Masalar', h('div', { class: 'ad-stack' },
          grid(2,
            stat('Satranç', `${fmtNum(chess.playing || 0)} oyun`, { sub: `${fmtNum(chess.openRooms || 0)} açık masa, ${fmtNum(chess.botGames || 0)} bot oyunu` }),
            stat('Pişti', `${fmtNum(pisti.playing || 0)} oyun`, { sub: `${fmtNum(pisti.openRooms || 0)} açık masa, ${fmtNum(pisti.botGames || 0)} bot oyunu` })),
          h('div', { class: 'ad-activity' }, x.activities.length ? x.activities.map((a2) => chip(`${a2.label}: ${a2.count}`)) : h('span', { class: 'ad-hint' }, 'Şu an çevrimiçi oyuncu yok.'))))),
      grid(2,
        card('Canlı akış', feedList(x.feed), { sub: 'Oyuncuların ana sayfada gördüğü son büyük anlar' }),
        card('Haftalık aktiflik yarışı', x.weekly.top.length ? h('ol', { class: 'ad-podium' }, x.weekly.top.map((r) => h('li', {},
          h('span', { class: 'ad-rank' }, String(r.rank)), avatar({ avatar: r.avatar, frame: r.frame, size: 30 }), h('b', {}, r.username), h('span', { class: 'num' }, mc(r.wagered))))) : h('div', { class: 'ad-empty' }, 'Bu hafta henüz bahis yapılmadı.'),
        { sub: `Sıfırlanma: ${when(x.weekly.resetsAt)}`, actions: h('a', { class: 'btn btn-line btn-sm', href: '#/rewards' }, 'Ödül ayarları') })),
      card('Bot oyunları', table([
        { label: 'Oyun', key: 'game' },
        { label: 'Kademe', render: (r) => ({ easy: 'Kolay', medium: 'Orta', hard: 'Zor', expert: 'Usta' })[r.tier] },
        { label: 'Oyun', num: true, render: (r) => fmtNum(r.games) },
        { label: 'Oyuncu kazancı', num: true, render: (r) => pct(r.winRate) },
        { label: 'RTP', num: true, render: (r) => pct(r.rtp) },
        { label: 'Kasa net', num: true, render: (r) => mc(r.houseNet) }
      ], botRows, { empty: 'Henüz bahisli bot oyunu oynanmadı.' }), { actions: h('a', { class: 'btn btn-line btn-sm', href: '#/bots' }, 'Zorluk ayarları') }),
      card('Sunucu', h('div', { class: 'ad-stack' },
        charts.server,
        grid(5,
          stat('Çalışma süresi', duration(x.server.uptimeSec)),
          stat('Node', x.server.node),
          dbStat(x.server),
          stat('Ortam', x.server.production ? 'Canlı' : 'Geliştirme'),
          stat('Yönetici şifreleri', x.server.adminConfigured ? 'Tanımlı' : 'Eksik', { tone: x.server.adminConfigured ? 'good' : 'bad' }))),
        { actions: h('a', { class: 'btn btn-line btn-sm', href: '#/audit' }, 'Denetim ve sistem') }));
  };
  setRefresh(async () => {
    if (location.hash.replace(/^#\/?/, '') && !location.hash.startsWith('#/dashboard')) return;
    if (document.visibilityState !== 'visible' || main.querySelector('.ch:hover, .ch:focus, .ad-seg :focus')) return; // okunan grafiği yerinden oynatma
    try { data = await api.get('/api/admin/dashboard'); replace(main, build(data)); setBadge('support', data.pending.tickets); setBadge('chat', data.pending.reports); } catch (_) { /* yoksay */ }
  }, 15000);
  return build(data);
}

/* ------------------------------ Başlat ------------------------------ */
(async () => {
  try { await boot({ page: 'admin' }); } catch (_) { return; }
  connectSocket({ page: 'admin' }).catch(() => null);
  await auth.whenReady();
  let lastUid = auth.currentAuth().uid || null;
  auth.onAuth((a) => {
    if ((a.uid || null) !== lastUid) { lastUid = a.uid || null; saveSession(null, 0); renderGate(); }
  });
  renderGate();
})();
