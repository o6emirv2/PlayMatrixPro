/* PlayMatrix Yönetim Paneli: 3 adımlı giriş, kenar menü, bölüm yönlendirme ve genel bakış. */
import { h, icon, qs, fmtNum, replace } from '../core/dom.js';
import { boot } from '../core/app.js';
import * as auth from '../core/auth.js';
import { api, setAdminSessionProvider, onAuthError } from '../core/api.js';
import { connectSocket, onSocket, request, onStatus } from '../core/socket.js';
import { toast, toastError, avatar, confirmDialog } from '../core/ui.js';
import { openAuth } from '../home/authui.js';
import { A, loadConfig, page, card, grid, stat, table, chip, mc, pct, when, duration } from './kit.js';
import { renderUsers, renderUser } from './users.js';
import { renderCrash, renderTableGame, renderBots } from './games.js';
import { renderHome, renderRewards, renderPromos, renderLevels, renderChat, renderSupport, renderBroadcasts, renderMaintenance, renderAudit } from './settings.js';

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
      h('p', { class: 'ad-gate-foot' }, 'Tüm girişler ve işlemler denetim kaydına yazılır.')));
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
  const timer = h('span', { class: 'ad-session num', title: 'Oturum süresi' });
  const side = h('aside', { class: 'ad-side' },
    h('a', { class: 'ad-brand', href: '#/dashboard' }, h('img', { src: '/assets/img/crest-96.webp', alt: '' }), h('div', {}, h('b', {}, 'PlayMatrix'), h('span', {}, 'Yönetim'))),
    nav,
    h('div', { class: 'ad-side-foot' },
      h('div', { class: 'ad-me' }, icon('shield-check'), h('div', {}, h('b', {}, a.email || 'Yönetici'), timer)),
      h('div', { class: 'ad-side-actions' },
        h('a', { class: 'btn btn-ghost btn-sm', href: '/', target: '_blank', rel: 'noopener' }, icon('external-link'), 'Site'),
        h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: logout } }, icon('log-out'), 'Çıkış'))));
  const menuBtn = h('button', { class: 'icon-btn ad-menu-btn', type: 'button', 'aria-label': 'Menüyü aç', on: { click: () => document.body.classList.toggle('nav-open') } }, icon('menu'));
  const main = h('main', { class: 'ad-main', id: 'adMain', tabindex: '-1' });
  replace(root, h('div', { class: 'ad-shell' }, side, h('div', { class: 'ad-content' }, h('div', { class: 'ad-topbar' }, menuBtn, h('span', { class: 'ad-topbar-title' }, 'Yönetim')), main)));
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
onStatus((s) => { if (s === 'online' && session) joinAdminRoom(); });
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
  const el = document.querySelector(`[data-badge="${id}"]`);
  if (!el) return;
  el.hidden = !n; el.textContent = n > 99 ? '99+' : String(n || '');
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
  for (const el of document.querySelectorAll('.ad-nav-link')) el.classList.toggle('is-active', el.dataset.route === name);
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
async function renderDashboard(main, _arg, { setRefresh }) {
  const d = await api.get('/api/admin/dashboard');
  const build = (x) => {
    const c = x.crash;
    const u = x.users || {};
    const chess = x.live?.chess || {}; const pisti = x.live?.pisti || {};
    const botRows = [];
    for (const g of ['chess', 'pisti']) for (const [tier, r] of Object.entries(x.bots.games[g] || {})) if (r.games || r.practice) botRows.push({ game: g === 'chess' ? 'Satranç' : 'Pişti', tier, ...r });
    return page('Genel bakış', `Son güncelleme ${new Date(x.server.serverTime).toLocaleTimeString('tr-TR')}, her 15 saniyede yenilenir.`,
      x.maintenance?.site ? h('div', { class: 'ad-alert is-warn' }, icon('wrench'), 'Site bakım modunda. Oyuncular siteye erişemiyor.', h('a', { href: '#/maintenance' }, 'Bakım ayarları')) : null,
      grid(5,
        stat('Çevrimiçi', fmtNum(x.online), { sub: `${fmtNum(x.sockets)} bağlantı`, tone: 'live' }),
        stat('Toplam kullanıcı', u.total == null ? '—' : fmtNum(u.total), { sub: u.newDay == null ? '' : `Son 24 saatte +${fmtNum(u.newDay)}` }),
        stat('Bu hafta yeni', u.newWeek == null ? '—' : fmtNum(u.newWeek), { sub: u.banned ? `${fmtNum(u.banned)} yasaklı hesap` : 'Yasaklı hesap yok' }),
        stat('Açık destek', fmtNum(x.pending.tickets), { sub: `${fmtNum(x.pending.ticketsActive)} aktif talep`, tone: x.pending.tickets ? 'warn' : '' }),
        stat('Bekleyen şikâyet', fmtNum(x.pending.reports), { tone: x.pending.reports ? 'warn' : '' })),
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
        card('Bot oyunları', table([
          { label: 'Oyun', key: 'game' },
          { label: 'Kademe', render: (r) => ({ easy: 'Kolay', medium: 'Orta', hard: 'Zor', expert: 'Usta' })[r.tier] },
          { label: 'Oyun', num: true, render: (r) => fmtNum(r.games) },
          { label: 'Oyuncu kazancı', num: true, render: (r) => pct(r.winRate) },
          { label: 'RTP', num: true, render: (r) => pct(r.rtp) },
          { label: 'Kasa net', num: true, render: (r) => mc(r.houseNet) }
        ], botRows, { empty: 'Henüz bahisli bot oyunu oynanmadı.' }), { actions: h('a', { class: 'btn btn-line btn-sm', href: '#/bots' }, 'Zorluk ayarları') }),
        card('Haftalık aktiflik yarışı', x.weekly.top.length ? h('ol', { class: 'ad-podium' }, x.weekly.top.map((r) => h('li', {},
          h('span', { class: 'ad-rank' }, String(r.rank)), avatar({ avatar: r.avatar, frame: r.frame, size: 30 }), h('b', {}, r.username), h('span', { class: 'num' }, mc(r.wagered))))) : h('div', { class: 'ad-empty' }, 'Bu hafta henüz bahis yapılmadı.'),
        { sub: `Sıfırlanma: ${when(x.weekly.resetsAt)}`, actions: h('a', { class: 'btn btn-line btn-sm', href: '#/rewards' }, 'Ödül ayarları') })),
      card('Sunucu', grid(6,
        stat('Çalışma süresi', duration(x.server.uptimeSec)),
        stat('Bellek', `${x.server.rssMb} MB`, { sub: `Yığın ${x.server.heapMb} MB` }),
        stat('Node', x.server.node),
        stat('Veritabanı', x.server.database === 'firestore' ? 'Firestore' : x.server.database === 'memory' ? 'Bellek (geliştirme)' : x.server.database, { tone: x.server.database === 'firestore' ? 'good' : 'warn' }),
        stat('Ortam', x.server.production ? 'Canlı' : 'Geliştirme'),
        stat('Yönetici şifreleri', x.server.adminConfigured ? 'Tanımlı' : 'Eksik', { tone: x.server.adminConfigured ? 'good' : 'bad' }))));
  };
  setRefresh(async () => {
    if (location.hash.replace(/^#\/?/, '') && !location.hash.startsWith('#/dashboard')) return;
    try { const next = await api.get('/api/admin/dashboard'); replace(main, build(next)); setBadge('support', next.pending.tickets); setBadge('chat', next.pending.reports); } catch (_) { /* yoksay */ }
  }, 15000);
  return build(d);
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
