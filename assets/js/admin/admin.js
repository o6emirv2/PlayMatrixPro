/* PlayMatrix Yönetim Paneli: 3 adımlı giriş, kabuk (menü, üst çubuk), bölüm yönlendirme ve canlı olaylar. */
import { h, icon, qs, qsa, replace, withLoading } from '../core/dom.js?v=10';
import { boot, signOut } from '../core/app.js?v=10';
import { currentAuth, onAuth } from '../core/auth.js?v=10';
import { api, setAdminSessionProvider, onAuthError } from '../core/api.js?v=10';
import { serverNow } from '../core/config.js?v=10';
import { onSocket, request, onStatus } from '../core/socket.js?v=10';
import { toast, confirmDialog, errorState } from '../core/ui.js?v=10';
import { openAuth } from '../home/authui.js?v=10';
import { A, loadConfig, discardDrafts, page, card, duration } from './kit.js?v=10';
import { initPalette, openPalette, MOD } from './palette.js?v=10';
import { renderDashboard } from './dashboard.js?v=10';
import { renderUsers, renderUser } from './users.js?v=10';
import { renderBlackjack } from './blackjack.js?v=10';
import { renderCrash, renderTableGame, renderBots } from './games.js?v=10';
import { renderRewards, renderPromos, renderLevels, renderLedger } from './economy.js?v=10';
import { renderChat, renderSupport, renderBroadcasts } from './community.js?v=10';
import { renderHome, renderMaintenance, renderAudit } from './settings.js?v=10';

const SESSION_KEY = 'pm_admin_session';
const root = qs('#adminRoot');
let session = null;
let sessionExpires = 0;
let sessionTimer = 0;
let badgeTimer = 0;
let shellWired = false;

try { ({ token: session, expiresAt: sessionExpires } = JSON.parse(sessionStorage.getItem(SESSION_KEY)) || { token: null, expiresAt: 0 }); } catch (_) { session = null; }
setAdminSessionProvider(() => session);

/** Menü: [grup, bölümler]. tone: bölümün rengi (core.css data-tone). */
const NAV = [
  ['Genel', [{ id: 'dashboard', icon: 'layout-dashboard', label: 'Genel bakış', tone: 'board' }]],
  ['Oyuncular', [
    { id: 'users', icon: 'users', label: 'Kullanıcılar', tone: 'social' },
    { id: 'support', icon: 'headset', label: 'Destek talepleri', tone: 'support' },
    { id: 'chat', icon: 'messages-square', label: 'Sohbet ve şikâyetler', tone: 'promo' }]],
  ['Oyunlar', [
    { id: 'blackjack', icon: 'blackjack', label: 'BlackJack masası', tone: 'blackjack' },
    { id: 'crash', icon: 'rocket', label: 'Crash kontrolü', tone: 'crash' },
    { id: 'chess', icon: 'chess-knight', label: 'Satranç', tone: 'chess' },
    { id: 'pisti', icon: 'suit-spade', label: 'Pişti', tone: 'pisti' },
    { id: 'bots', icon: 'bot', label: 'Bot zorlukları', tone: 'wheel' }]],
  ['Ekonomi', [
    { id: 'rewards', icon: 'gift', label: 'Ödüller ve çark', tone: 'weekly' },
    { id: 'promos', icon: 'ticket', label: 'Promosyon kodları', tone: 'promo' },
    { id: 'levels', icon: 'trophy', label: 'Seviye sistemi', tone: 'level' },
    { id: 'ledger', icon: 'wallet', label: 'Hesap hareketleri', tone: 'pisti' }]],
  ['İçerik', [
    { id: 'home', icon: 'house', label: 'Ana sayfa', tone: 'social' },
    { id: 'broadcasts', icon: 'megaphone', label: 'Duyurular', tone: 'crash' }]],
  ['Sistem', [
    { id: 'maintenance', icon: 'wrench', label: 'Bakım modu', tone: 'weekly' },
    { id: 'audit', icon: 'shield-check', label: 'Denetim ve sistem', tone: 'support' }]]
];
const SECTIONS = Object.fromEntries(NAV.flatMap(([group, items]) => items.map((it) => [it.id, { ...it, group }])));
/** Mobil alt sekme çubuğundaki hızlı bölümler (kalanlar "Menü" çekmecesinde). */
const TABS = [['dashboard', 'Genel'], ['users', 'Oyuncular'], ['crash', 'Crash'], ['support', 'Destek']];

/* ------------------------------ Oturum ------------------------------ */
function saveSession(token, expiresAt) {
  session = token; sessionExpires = expiresAt;
  try { if (token) sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token, expiresAt })); else sessionStorage.removeItem(SESSION_KEY); } catch (_) { /* yoksay */ }
}
/** Oturumu bırakıp giriş kapısına döner. */
function endSession(message = '') {
  if (!session) return;
  saveSession(null, 0);
  renderGate(message);
}
onAuthError((err) => { if (err.code === 'AUTH_INVALID' || err.status === 401) endSession('Oturumun sona erdi. Güvenlik için yeniden doğrula.'); });
onSocket('admin:ended', () => endSession('Yönetici oturumun sona erdi. Devam etmek için yeniden doğrula.'));

/* ------------------------------ Giriş kapısı ------------------------------ */
const sky = () => h('div', { class: 'ad-sky', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
function gate(title, text, ...children) {
  replace(root, sky(), h('div', { class: 'ad-gate' },
    h('div', { class: 'ad-gate-card' },
      h('div', { class: 'ad-gate-brand' }, h('span', { class: 'ad-gate-crest' }, h('img', { src: '/assets/img/crest-96.webp', alt: '' })), h('div', {}, h('b', {}, 'PlayMatrix'), h('span', {}, 'Yönetim paneli'))),
      h('h1', { class: 'ad-gate-title' }, title),
      text ? h('p', { class: 'muted' }, text) : null,
      ...children,
      h('p', { class: 'ad-gate-foot' }, icon('shield-check'), 'Tüm girişler ve işlemler denetim kaydına yazılır.'))));
}

let gateSeq = 0;
async function renderGate(message = '') {
  const mine = ++gateSeq;
  leaveSection();
  clearInterval(sessionTimer);
  clearInterval(badgeTimer);
  document.body.classList.remove('is-shell', 'nav-open');
  document.title = 'Yönetim — PlayMatrix';
  const note = message ? h('p', { class: 'ad-gate-msg' }, message) : null;
  const a = currentAuth();
  if (!a.signedIn) {
    gate('Yönetici girişi', 'Önce yönetici olarak tanımlı PlayMatrix hesabınla giriş yap. Ardından panel şifresi ve güvenlik PIN\'i istenir.', note,
      h('button', { class: 'btn btn-gold btn-block', type: 'button', on: { click: () => openAuth('login') } }, icon('log-in'), 'Hesabınla giriş yap'),
      h('a', { class: 'btn btn-ghost btn-block', href: '/' }, 'Siteye dön'));
    return;
  }
  let status;
  try { status = await api.get('/api/admin/auth/status'); } catch (error) {
    if (mine === gateSeq) gate('Sunucuya ulaşılamadı', 'Bağlantını kontrol edip yeniden dene. Sunucu uykudaysa ilk istek bir dakika sürebilir.', errorState(error, () => renderGate(message)));
    return;
  }
  if (mine !== gateSeq) return;
  if (!status.isAdmin) {
    gate('Yetkin yok', `${a.email} yönetici olarak tanımlı değil. Yönetici hesabıyla giriş yapmalısın.`,
      h('button', { class: 'btn btn-line btn-block', type: 'button', on: { click: (e) => withLoading(e.currentTarget, signOut) } }, icon('log-out'), 'Çıkış yap ve başka hesapla gir'));
    return;
  }
  if (session && status.session) { enterShell(); return; }
  if (!status.configured) {
    gate('Kurulum eksik', 'Sunucuda ADMIN_PASSWORD_HASH ve ADMIN_PIN_HASH ortam değişkenleri tanımlı değil. README\'deki adımlarla tanımladıktan sonra sunucuyu yeniden başlat.');
    return;
  }
  saveSession(null, 0);
  let ticket = null;
  try { ticket = (await api.post('/api/admin/auth/start')).ticket; } catch (error) {
    if (mine === gateSeq) gate('Giriş başlatılamadı', '', errorState(error, () => renderGate()));
    return;
  }
  if (mine !== gateSeq) return;
  identify(a, ticket, message);
}

/** Şifre ve PIN adımları. */
function identify(a, firstTicket, message) {
  let ticket = firstTicket;
  const err = h('p', { class: 'ad-gate-msg', role: 'alert', hidden: !message }, message);
  const fail = (text) => { err.textContent = text; err.hidden = false; err.classList.remove('is-shake'); void err.offsetWidth; err.classList.add('is-shake'); };
  const steps = h('ol', { class: 'ad-steps' }, h('li', { class: 'is-done' }, 'Hesap'), h('li', { class: 'is-current' }, 'Şifre'), h('li', {}, 'PIN'));
  const pass = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Panel şifresi', required: true });
  const eye = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Şifreyi göster', on: { click: () => { const on = pass.type === 'password'; pass.type = on ? 'text' : 'password'; replace(eye, icon(on ? 'eye-off' : 'eye')); eye.setAttribute('aria-label', on ? 'Şifreyi gizle' : 'Şifreyi göster'); pass.focus(); } } }, icon('eye'));
  const form = h('form', { class: 'ad-gate-form', on: { submit: async (e) => {
    e.preventDefault();
    err.hidden = true;
    try {
      const r = await withLoading(form.querySelector('button[type=submit]'), () => api.post('/api/admin/auth/password', { ticket, password: pass.value }));
      ticket = r.ticket;
      pinStep();
    } catch (error) { fail(error.message); pass.select(); }
  } } },
  h('label', { class: 'ad-field' }, h('span', { class: 'ad-label' }, 'Panel şifresi'), h('span', { class: 'input-group' }, pass, eye)),
  h('button', { class: 'btn btn-gold btn-block', type: 'submit' }, 'Devam et', icon('arrow-right')));
  gate('Kimliğini doğrula', `${a.email} hesabıyla giriş yapıldı.`, steps, err, form);
  pass.focus();

  function pinStep() {
    steps.children[1].className = 'is-done';
    steps.children[2].className = 'is-current';
    const boxes = Array.from({ length: 6 }, (_, i) => h('input', { class: 'input ad-pin', type: 'password', inputmode: 'numeric', maxlength: '1', autocomplete: 'one-time-code', 'aria-label': `PIN ${i + 1}. hane` }));
    const wrap = h('div', { class: 'ad-pins' }, boxes);
    const submit = async () => {
      const pin = boxes.map((b) => b.value).join('');
      if (pin.length < 6 || boxes[0].disabled) return;
      err.hidden = true;
      wrap.classList.add('is-busy');
      boxes.forEach((b) => { b.disabled = true; });
      try {
        const r = await api.post('/api/admin/auth/pin', { ticket, pin });
        saveSession(r.sessionToken, r.expiresAt);
        wrap.classList.add('is-ok');
        enterShell();
      } catch (error) {
        fail(error.message);
        wrap.classList.remove('is-busy');
        boxes.forEach((b) => { b.disabled = false; b.value = ''; });
        boxes[0].focus();
        if (/geçersiz|süresi doldu|Baştan/.test(error.message)) setTimeout(() => { if (!session) renderGate(error.message); }, 1200);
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
    form.replaceWith(h('div', { class: 'ad-gate-form' }, h('span', { class: 'ad-label' }, 'Güvenlik PIN\'i'), wrap));
    boxes[0].focus();
  }
}

/* ------------------------------ Kabuk ------------------------------ */
const badge = (id) => h('i', { class: 'ad-badge', data: { badge: id }, hidden: true });
function enterShell() {
  document.body.classList.add('is-shell');
  const who = currentAuth().email;
  const timer = h('span', { class: 'ad-session num', title: 'Oturumun bitmesine kalan süre' });
  const nav = h('nav', { class: 'ad-nav', 'aria-label': 'Yönetim menüsü' }, h('span', { class: 'ad-nav-ind', 'aria-hidden': 'true' }),
    NAV.map(([group, items]) => h('div', { class: 'ad-nav-group' },
      h('span', { class: 'ad-nav-label' }, group),
      items.map((it) => h('a', { class: 'ad-nav-link', href: `#/${it.id}`, data: { route: it.id, tone: it.tone } }, h('span', { class: 'ad-nav-ico', 'aria-hidden': 'true' }, icon(it.icon)), h('span', { class: 'ad-nav-text' }, it.label), badge(it.id))))));
  const side = h('aside', { class: 'ad-side' },
    h('a', { class: 'ad-brand', href: '#/dashboard' }, h('img', { src: '/assets/img/crest-96.webp', alt: '' }), h('div', {}, h('b', {}, 'PlayMatrix'), h('span', {}, 'Yönetim paneli'))),
    h('button', { class: 'ad-find', type: 'button', 'aria-label': `Ara veya git (${MOD} K)`, on: { click: () => { document.body.classList.remove('nav-open'); openPalette(); } } },
      icon('search'), h('span', {}, 'Ara veya git'), h('span', { class: 'ad-pal-keys', 'aria-hidden': 'true' }, h('kbd', { class: 'ad-kbd' }, MOD), h('kbd', { class: 'ad-kbd' }, 'K'))),
    nav,
    h('div', { class: 'ad-side-foot' },
      h('div', { class: 'ad-me' }, h('span', { class: 'ad-me-ava', 'aria-hidden': 'true' }, who.charAt(0).toLocaleUpperCase('tr-TR')), h('div', {}, h('b', { title: who }, who), timer)),
      h('div', { class: 'ad-side-actions' },
        h('a', { class: 'icon-btn', href: '/', target: '_blank', rel: 'noopener', title: 'Siteyi aç', 'aria-label': 'Siteyi yeni sekmede aç' }, icon('external-link')),
        h('button', { class: 'icon-btn', type: 'button', title: 'Çıkış', 'aria-label': 'Panelden çık', on: { click: logout } }, icon('log-out')))));
  const topbar = h('header', { class: 'ad-topbar' },
    h('button', { class: 'icon-btn ad-menu-btn', type: 'button', 'aria-label': 'Menüyü aç', on: { click: () => document.body.classList.toggle('nav-open') } }, icon('menu')),
    h('div', { class: 'ad-crumbs' }, h('span', { class: 'ad-crumbs-root' }, 'Yönetim'), icon('chevron-right'), h('span', { class: 'ad-topbar-title' }, 'Genel bakış')),
    h('span', { class: 'ad-live', role: 'status' }, h('span', {}, 'Bağlanıyor')),
    h('button', { class: 'icon-btn ad-refresh-btn', type: 'button', title: 'Yenile', 'aria-label': 'Bu bölümü yenile', on: { click: () => refresh() } }, icon('refresh-cw')),
    h('button', { class: 'icon-btn ad-find-btn', type: 'button', 'aria-label': 'Ara veya git', on: { click: () => openPalette() } }, icon('search')));
  const tabbar = h('nav', { class: 'ad-tabbar', 'aria-label': 'Hızlı menü' },
    TABS.map(([id, label]) => h('a', { class: 'ad-tab', href: `#/${id}`, data: { route: id, tone: SECTIONS[id].tone } }, h('span', { class: 'ad-tab-ico' }, icon(SECTIONS[id].icon)), h('span', {}, label), badge(id))),
    h('button', { class: 'ad-tab', type: 'button', 'aria-label': 'Tüm menüyü aç', on: { click: (e) => { e.stopPropagation(); document.body.classList.toggle('nav-open'); } } }, h('span', { class: 'ad-tab-ico' }, icon('menu')), h('span', {}, 'Menü')));
  replace(root, sky(), h('div', { class: 'ad-shell' }, side, h('div', { class: 'ad-content' }, topbar, h('main', { class: 'ad-main', id: 'adMain', tabindex: '-1' })), tabbar));
  paintLive();
  initPalette({ nav: NAV, actions: [
    { icon: 'refresh-cw', label: 'Bu bölümü yenile', keywords: 'yenile güncelle', run: () => refresh() },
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
    window.addEventListener('resize', () => paintNav());
  }
  const tick = () => {
    const left = Math.max(0, Math.floor((sessionExpires - serverNow()) / 1000));
    timer.textContent = `Oturum ${duration(left)}`;
    timer.classList.toggle('is-low', left < 600);
    if (!left) endSession('Oturum süresi doldu.');
  };
  clearInterval(sessionTimer);
  sessionTimer = setInterval(tick, 15000);
  tick();
  joinAdminRoom();
  current = { hash: '', id: 'dashboard', refresh: null };
  route();
  refreshBadges();
  clearInterval(badgeTimer);
  badgeTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshBadges(); }, 60000);
}

/* ---------------- Canlı bağlantı ---------------- */
function joinAdminRoom() { return request('admin:join', { session }); }
let socketStatus = 'idle';
const LIVE_TEXT = { online: 'Canlı', offline: 'Bağlantı yok', banned: 'Bağlantı yok' };
function paintLive() {
  const el = qs('.ad-live');
  if (!el) return;
  el.classList.toggle('is-on', socketStatus === 'online');
  el.classList.toggle('is-off', socketStatus === 'offline');
  el.firstChild.textContent = LIVE_TEXT[socketStatus] || 'Bağlanıyor';
  el.title = socketStatus === 'online' ? 'Canlı veri bağlantısı açık' : 'Canlı veri bağlantısı kapalı; bölümler yenilenince güncellenir';
}
let configStale = false;
onStatus((s) => { socketStatus = s; paintLive(); if (s === 'online' && session) { configStale = true; joinAdminRoom(); } });
onSocket('config', () => { configStale = true; }); // ayar başka bir cihazdan da değişmiş olabilir
onSocket('admin:event', (e) => {
  if (!session) return;
  const go = (id, label) => [{ label, primary: true, onClick: () => { location.hash = `#/${id}`; } }];
  if (e.type === 'report') toast({ title: 'Yeni şikâyet', body: 'Bir oyuncu şikâyet gönderdi.', tone: 'info', icon: 'flag', timeout: 8000, actions: go('chat', 'İncele') });
  if (e.type === 'ticket') toast({ title: e.reply ? 'Destek talebine yanıt geldi' : 'Yeni destek talebi', body: e.subject, tone: 'info', icon: 'headset', timeout: 8000, actions: go(`support/${e.id}`, 'Aç') });
  refreshBadges();
  for (const fn of [...A.listeners]) fn(e);
});

async function refreshBadges() { try { setPending((await api.get('/api/admin/pending')).pending); } catch (_) { /* bir sonraki turda yeniden denenir */ } }
function setPending(p) { setBadge('support', p.tickets); setBadge('chat', p.reports); }
function setBadge(id, n) { for (const el of qsa(`[data-badge="${id}"]`)) { el.hidden = !n; el.textContent = n > 99 ? '99+' : String(n || ''); } }

async function logout() {
  const ok = await confirmDialog({ title: 'Panelden çık', body: 'Yönetici oturumun kapatılacak. Tekrar girişte şifre ve PIN istenir.', confirmText: 'Çıkış yap' });
  if (!ok) return;
  discardDrafts();
  await api.post('/api/admin/auth/logout').catch(() => null);
  saveSession(null, 0);
  renderGate();
}

/* ------------------------------ Yönlendirme ------------------------------ */
const ROUTES = {
  dashboard: renderDashboard,
  users: (ctx) => (ctx.arg ? renderUser(ctx) : renderUsers(ctx)),
  blackjack: renderBlackjack,
  crash: renderCrash,
  chess: (ctx) => renderTableGame(ctx, 'chess'),
  pisti: (ctx) => renderTableGame(ctx, 'pisti'),
  bots: renderBots,
  home: renderHome,
  rewards: renderRewards,
  promos: renderPromos,
  levels: renderLevels,
  ledger: renderLedger,
  chat: renderChat,
  support: renderSupport,
  broadcasts: renderBroadcasts,
  maintenance: renderMaintenance,
  audit: renderAudit
};

let seq = 0;            // her geçişte artar; geç gelen eski bölüm yanıtı yenisinin üstüne yazılmaz
let current = { hash: '', id: 'dashboard', refresh: null }; // açık bölüm
const cleanup = [];
let asking = false;

function leaveSection() {
  seq += 1;
  for (const fn of cleanup.splice(0)) { try { fn(); } catch (error) { console.error('[bölüm kapanışı]', error); } }
  A.listeners.clear();
}

function paintNav() {
  const { id } = current;
  for (const el of qsa('.ad-nav-link, .ad-tab[data-route]')) { const on = el.dataset.route === id; el.classList.toggle('is-active', on); if (on) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current'); }
  const nav = qs('.ad-nav');
  if (!nav) return;
  const link = qs(`[data-route="${id}"]`, nav);
  const ind = qs('.ad-nav-ind', nav);
  ind.dataset.tone = link.dataset.tone;
  ind.style.setProperty('--y', `${link.offsetTop}px`);
  ind.style.setProperty('--h', `${link.offsetHeight}px`);
  ind.classList.add('is-on');
  if (link.offsetTop < nav.scrollTop || link.offsetTop + link.offsetHeight > nav.scrollTop + nav.clientHeight) link.scrollIntoView({ block: 'nearest' });
}

const skeleton = () => h('div', { class: 'ad-page ad-skel', 'aria-busy': 'true' }, h('span', { class: 'sr-only' }, 'Yükleniyor'),
  h('span', { class: 'skel is-title' }),
  h('div', { class: 'ad-grid ad-grid-4' }, Array.from({ length: 4 }, () => h('span', { class: 'skel is-tile' }))),
  h('div', { class: 'ad-grid ad-grid-2' }, h('span', { class: 'skel is-card' }), h('span', { class: 'skel is-card' })));

async function freshConfig() {
  configStale = false;
  try { await loadConfig(); } catch (error) { configStale = true; throw error; }
}

const hashNow = () => location.hash.replace(/^#\/?/, '') || 'dashboard';

/** quiet: aynı bölümü giriş animasyonu ve kaydırma olmadan yeniler. */
async function route({ quiet = false } = {}) {
  if (!session || asking || !document.body.classList.contains('is-shell')) return;
  if (A.dirty.size && current.hash && current.hash !== hashNow()) {
    asking = true;
    const ok = await confirmDialog({ title: 'Kaydedilmemiş değişiklikler', body: 'Bu sayfadan ayrılırsan kaydetmediğin değişiklikler kaybolur.', confirmText: 'Kaydetmeden çık', cancelText: 'Sayfada kal', danger: true });
    asking = false;
    if (!ok) { history.replaceState(null, '', `#/${current.hash}`); return; }
    discardDrafts();
  }
  const hash = hashNow();
  const [name, rawArg] = hash.split('/');
  const id = ROUTES[name] ? name : 'dashboard';
  leaveSection();
  const mine = seq;
  current = { hash, id, refresh: null };
  A.section = SECTIONS[id];
  paintNav();
  qs('.ad-topbar-title').textContent = A.section.label;
  qs('.ad-crumbs-root').textContent = A.section.group;
  document.title = `${A.section.label} — PlayMatrix Yönetim`;
  const main = qs('#adMain');
  if (!quiet) replace(main, skeleton());
  const alive = () => mine === seq;
  let arg = '';
  try { arg = rawArg ? decodeURIComponent(rawArg) : ''; } catch (_) { arg = rawArg; }
  /** Bölüm bağlamı: bölümden çıkılınca zamanlayıcılar, dinleyiciler ve abonelikler kendiliğinden kalkar. */
  const ctx = {
    arg, main, alive, setPending, refreshPending: refreshBadges,
    refresh: () => (alive() ? route({ quiet: true }) : null),
    onRefresh: (fn) => { if (alive()) current.refresh = fn; },
    onLeave: (fn) => { if (alive()) cleanup.push(fn); else fn(); },
    onEvent: (fn) => { if (alive()) A.listeners.add(fn); },
    every: (fn, ms) => {
      if (!alive()) return;
      const t = setInterval(() => { if (alive() && document.visibilityState === 'visible') fn(); }, ms);
      cleanup.push(() => clearInterval(t));
    }
  };
  try {
    if (!A.config || (configStale && !A.dirty.size)) await freshConfig();
    const view = await ROUTES[id](ctx);
    if (!alive()) return;
    if (quiet) view.classList.add('is-quiet');
    replace(main, view);
    if (!quiet) { main.focus({ preventScroll: true }); window.scrollTo({ top: 0 }); }
  } catch (error) {
    if (!alive()) return;
    replace(main, page(A.section.label, '', card('', errorState(error, () => route()))));
  }
}

/** Üst çubuktaki yenile düğmesi: bölümün kendi yenilemesi varsa onu, yoksa sessiz yeniden çizimi çalıştırır. */
async function refresh() {
  const btn = qs('.ad-refresh-btn');
  btn.classList.add('is-spinning');
  const started = Date.now();
  try { await (current.refresh ? current.refresh() : route({ quiet: true })); } finally {
    setTimeout(() => btn.classList.remove('is-spinning'), Math.max(0, 600 - (Date.now() - started)));
  }
}
window.addEventListener('hashchange', () => route());
window.addEventListener('beforeunload', (e) => { if (session && A.dirty.size) { e.preventDefault(); e.returnValue = ''; } });

/* ------------------------------ Başlat ------------------------------ */
(async () => {
  try { await boot({ page: 'admin' }); } catch (error) { gate('Panel açılamadı', '', errorState(error, () => location.reload())); return; }
  let lastUid = currentAuth().uid;
  onAuth((a) => {
    if (a.uid === lastUid) return;
    lastUid = a.uid;
    saveSession(null, 0);
    renderGate();
  });
  renderGate();
})();
