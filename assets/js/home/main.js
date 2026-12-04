/* Ana sayfa: üst çubuk, kahraman, masalar, ödüller, sıralama ve yönlendirme parametreleri. */
import { h, icon, qs, qsa, fmtNum, fmtMult, fmtPct, countdown, withLoading, params, setParam } from '../core/dom.js';
import { api } from '../core/api.js';
import { boot, refreshProfile, checkVerification } from '../core/app.js';
import { state, on, setBalance, setUnread } from '../core/store.js';
import { toast, toastError, avatar, openMenu } from '../core/ui.js';
import { initLiveCrash, liveCrashState } from './livecrash.js';
import { openAuth, openUsernameSetup } from './authui.js';
import { openProfile } from './profile.js';
import { openWheel, renderMiniWheel } from './wheel.js';
import { openNotifications, openSupport, openPlayerCard, openWeekly } from './panels.js';
import { install, updateWallet } from '../core/appshell.js';
import { initFeed, setOnline } from './feed.js';

let socialModule = null;
async function openSocial(tab, extra) {
  if (!requireLogin('register')) return;
  socialModule = socialModule || await import('../social/social.js');
  socialModule.openSocial(tab, extra);
}

function requireLogin(mode = 'login') {
  const s = state.auth.status;
  if (s === 'ready') return true;
  if (s === 'needsProfile') { openUsernameSetup(); return false; }
  if (s === 'banned') { toast({ title: 'Hesap askıda', body: state.auth.message, tone: 'error' }); return false; }
  openAuth(mode);
  return false;
}

/* ---------------- Üst çubuk ---------------- */
function renderTop() {
  const box = qs('#topActions');
  const s = state.auth.status;
  if (s === 'loading') return;
  qs('#topbar').classList.toggle('has-user', s === 'ready' && !!state.profile);
  if (s !== 'ready' || !state.profile) {
    box.replaceChildren(
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => (s === 'needsProfile' ? openUsernameSetup() : openAuth('login')) } }, s === 'needsProfile' ? 'Profili tamamla' : 'Giriş yap'),
      s === 'needsProfile' ? null : h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: () => openAuth('register') } }, 'Kayıt ol'));
    renderDots();
    return;
  }
  const p = state.profile;
  const unreadN = state.unread.notifications || 0;
  const unreadS = (state.unread.dm || 0);
  const amt = h('span', { class: 'wallet-amt', id: 'walletAmt', data: { value: String(p.balance) } }, fmtNum(p.balance));
  const meBtn = h('button', { class: 'me-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Hesap menüsü' },
    avatar({ avatar: p.avatar, frame: p.frame, size: 42 }),
    h('span', { class: 'me-meta' }, h('span', { class: 'me-name' }, p.username), h('span', { class: 'me-level' }, `Seviye ${p.level}`)));
  meBtn.addEventListener('click', () => openMenu(meBtn, [
    { node: h('div', { class: 'menu-profile' },
      h('div', { class: 'menu-profile-top' }, avatar({ avatar: p.avatar, frame: p.frame, size: 48 }), h('div', {}, h('div', { class: 'menu-profile-name' }, p.username), h('div', { class: 'menu-profile-sub' }, `Seviye ${p.level} (${p.tier})`))),
      h('div', { class: 'meter', style: { '--pct': `${p.progress.progressPct}%` } }, h('span')),
      h('div', { class: 'menu-profile-sub' }, p.progress.isMax ? 'En yüksek seviye' : `Sonraki seviyeye ${fmtNum(p.progress.remainingForNext)} MC`)) },
    'sep',
    { icon: 'user', label: 'Profilim', onClick: () => openProfile() },
    { icon: 'dices', label: 'Günlük çark', badge: state.wheel?.available ? 'Hazır' : '', onClick: () => doWheel() },
    { icon: 'ticket', label: 'Promosyon kodu', onClick: () => { location.hash = 'oduller'; setTimeout(() => qs('#promoInput')?.focus(), 400); } },
    { icon: 'users', label: 'Sosyal Merkez', badge: unreadS ? String(unreadS) : '', onClick: () => openSocial() },
    { icon: 'headset', label: 'Destek', badge: state.unread.support ? 'Yanıt' : '', onClick: () => openSupport() },
    { icon: 'palette', label: 'Görünüm ve ayarlar', onClick: () => openProfile('settings') },
    install.available ? { icon: 'smartphone', label: 'Uygulamayı yükle', onClick: () => install.prompt() } : null,
    'sep',
    { icon: 'log-out', label: 'Çıkış yap', danger: true, onClick: async () => { const a = await import('../core/auth.js'); await a.logout(); toast({ title: 'Çıkış yapıldı', tone: 'ok' }); } }
  ]));
  box.replaceChildren(
    h('button', { class: 'wallet', type: 'button', 'data-tip': 'Bakiye geçmişi', on: { click: () => openProfile('history') } }, icon('chip'), amt, h('span', { class: 'wallet-cur' }, 'MC')),
    h('button', { class: 'icon-btn', type: 'button', 'data-tip': 'Bildirimler', 'aria-label': `Bildirimler${unreadN ? ` (${unreadN} okunmamış)` : ''}`, on: { click: () => openNotifications() } }, icon('bell'), unreadN ? h('span', { class: 'dot' }, unreadN > 9 ? '9+' : String(unreadN)) : null),
    meBtn);
  renderDots();
}

/** Alt sekme ve yan menüdeki küçük bildirim noktaları. */
function renderDots() {
  const ready = state.auth.status === 'ready' && !!state.profile;
  const show = {
    social: ready && (state.unread.dm || 0) > 0,
    notifications: ready && (state.unread.notifications || 0) > 0,
    rewards: ready && !!state.config?.wheel?.enabled && !!state.wheel?.available
  };
  for (const dot of qsa('[data-dot]')) dot.hidden = !show[dot.dataset.dot];
}

function bumpWallet() {
  const el = qs('#walletAmt');
  if (!el || !state.profile) return;
  updateWallet(el, el.closest('.wallet'), state.profile.balance);
}

/* ---------------- Kahraman ---------------- */
const HERO_DEFAULT = { title: qs('#heroTitle').textContent, text: qs('#heroText').textContent };
let myWeekly = null;

function greeting() {
  const hr = Number(new Intl.DateTimeFormat('tr-TR', { hour: 'numeric', hour12: false, timeZone: 'Europe/Istanbul' }).format(new Date()));
  if (hr >= 5 && hr < 11) return 'Günaydın';
  if (hr >= 11 && hr < 17) return 'İyi günler';
  if (hr >= 17 && hr < 22) return 'İyi akşamlar';
  return 'İyi geceler';
}

function wheelCell() {
  const w = state.wheel;
  const off = !state.config?.wheel?.enabled;
  const ready = !off && !!w?.available;
  const value = off ? 'Kapalı' : ready ? 'Hazır' : w?.nextResetAt ? countdown(w.nextResetAt - Date.now()) : '—';
  const note = off ? 'Geçici olarak kapalı' : ready ? 'Bugünkü hakkın seni bekliyor' : w?.spunToday ? `Bugün ${fmtNum(w.lastPrize)} MC kazandın` : 'Yeni hak';
  return h('button', { class: `today-cell today-wheel ${ready ? 'is-ready' : ''}`, type: 'button', disabled: off || undefined, on: { click: doWheel } },
    h('span', { class: 'today-label' }, 'Günlük çark'),
    h('strong', { class: 'today-value num', id: 'todayWheel' }, value),
    h('span', { class: 'today-note' }, note));
}

function renderHero() {
  const cfg = state.config;
  const hero = qs('.hero');
  const ctas = qs('#heroCtas');
  const meta = qs('#heroMeta');
  const s = state.auth.status;
  if (s === 'ready' && state.profile) {
    const p = state.profile;
    hero.classList.add('is-personal');
    qs('#heroTitle').replaceChildren(h('span', { class: 'hero-hello' }, `${greeting()},`), h('span', { class: 'hero-name' }, `${p.username}.`));
    qs('#heroText').textContent = state.wheel?.available && cfg?.wheel?.enabled
      ? 'Günlük çark hakkın hazır. Çevir, sonra masaya otur.'
      : myWeekly ? `Haftalık yarışta ${myWeekly.rank}. sıradasın. İlk üçe ödül var, masalar açık.` : 'Masalar açık. Her bahis seviyeni ve haftalık sıranı yükseltir.';
    ctas.replaceChildren(
      h('a', { class: 'btn btn-gold btn-lg', href: '#oyunlar' }, icon('gamepad-2'), 'Masaya otur'),
      h('button', { class: 'btn btn-line btn-lg', type: 'button', on: { click: () => openSocial() } }, icon('users'), 'Sosyal Merkez'));
    meta.replaceChildren(h('div', { class: 'today' },
      h('button', { class: 'today-cell today-level', type: 'button', on: { click: () => openProfile('overview') } },
        h('span', { class: 'today-label' }, 'Seviye'),
        h('strong', { class: 'today-value' }, String(p.level), h('small', {}, p.tier)),
        h('span', { class: 'meter', style: { '--pct': `${p.progress.progressPct}%` } }, h('span')),
        h('span', { class: 'today-note' }, p.progress.isMax ? 'En yüksek seviyedesin' : `${fmtNum(p.progress.remainingForNext)} MC sonra Seviye ${p.level + 1}`)),
      wheelCell(),
      h('button', { class: 'today-cell today-weekly', type: 'button', on: { click: () => openWeekly() } },
        h('span', { class: 'today-label' }, 'Haftalık yarış'),
        h('strong', { class: 'today-value num' }, myWeekly ? `${myWeekly.rank}.` : '—'),
        h('span', { class: 'today-note' }, myWeekly ? `${fmtNum(myWeekly.value)} MC harcadın` : 'İlk üçe ödül var'))));
  } else {
    hero.classList.remove('is-personal');
    qs('#heroTitle').textContent = cfg?.home?.heroTitle || HERO_DEFAULT.title;
    qs('#heroText').textContent = cfg?.home?.heroText || HERO_DEFAULT.text;
    ctas.replaceChildren(
      h('button', { class: 'btn btn-gold btn-lg', type: 'button', on: { click: () => (s === 'needsProfile' ? openUsernameSetup() : openAuth('register')) } }, s === 'needsProfile' ? 'Profilini tamamla' : 'Ücretsiz hesap aç'),
      s === 'needsProfile' ? null : h('button', { class: 'btn btn-line btn-lg', type: 'button', on: { click: () => openAuth('login') } }, 'Giriş yap'));
    const r = cfg?.rewards || { signup: 1000, emailVerify: 2500 };
    meta.replaceChildren(
      h('div', { class: 'bonus-pill' }, h('span', { class: 'bonus-amt mc' }, fmtNum(r.signup)), h('span', {}, 'kayıt ödülü')),
      h('div', { class: 'bonus-pill' }, h('span', { class: 'bonus-amt mc' }, fmtNum(r.emailVerify)), h('span', {}, 'e-posta onayı')));
  }
}

/* ---------------- Masalar ---------------- */
function renderTables() {
  const cfg = state.config;
  if (!cfg) return;
  const grid = qs('#tables');
  const order = cfg.home?.gameOrder || ['crash', 'chess', 'pisti'];
  for (const g of order) { const card = qs(`.table[data-game="${g}"]`, grid); if (card) grid.append(card); }
  for (const card of qsa('.table', grid)) {
    const g = card.dataset.game;
    const gc = cfg.games?.[g];
    if (!gc) continue;
    qs('[data-range]', card).textContent = `${fmtNum(gc.minBet)} – ${fmtNum(gc.maxBet)} MC`;
    const badge = qs('[data-badge]', card);
    const text = cfg.home?.gameBadges?.[g] || '';
    const down = !gc.enabled || cfg.maintenance?.games?.[g];
    badge.hidden = !(text || down);
    badge.textContent = down ? 'Bakımda' : text;
    badge.className = `chip ${down ? 'chip-red' : 'chip-gold'}`;
    const cta = qs('[data-cta]', card);
    cta.textContent = down ? 'Şu an kapalı' : state.auth.status === 'ready' ? 'Masaya otur' : 'Giriş yap ve otur';
    cta.classList.toggle('btn-gold', !down);
    cta.classList.toggle('btn-line', down);
    cta.setAttribute('aria-disabled', down ? 'true' : 'false');
  }
}

function renderLiveFacts(live) {
  if (live && Number.isFinite(live.online)) setOnline(live.online);
  if (!live?.games) return;
  renderQuick();
  const cr = live.games.crash;
  const crashCell = qs('.table[data-game="crash"] [data-live]');
  if (crashCell && cr) {
    const ls = liveCrashState();
    crashCell.textContent = ls.phase === 'running' ? 'Tur sürüyor' : cr.lastPoint ? `Son tur ${fmtMult(cr.lastPoint)}` : '—';
    crashCell.classList.add('is-live');
  }
  for (const g of ['chess', 'pisti']) {
    const cell = qs(`.table[data-game="${g}"] [data-live]`);
    const d = live.games[g];
    if (cell && d) { cell.textContent = `${fmtNum(d.openRooms || 0)} açık, ${fmtNum(d.playing || 0)} oyunda`; cell.classList.add('is-live'); }
  }
}

async function pollLive() {
  try { const r = await api.get('/api/public/live', { auth: false, retries: 0 }); state.live = r; renderLiveFacts(r); } catch (_) { /* sessiz */ }
}

/* ---------------- Ödüller ---------------- */
let weeklyResetsAt = 0;
function renderRewards() {
  const cfg = state.config;
  const ready = state.auth.status === 'ready' && state.profile;
  // çark
  renderMiniWheel();
  const wBtn = qs('#wheelBtn');
  const wText = qs('#wheelText');
  const segs = cfg?.wheel?.segments || [];
  const range = segs.length ? `${fmtNum(Math.min(...segs.map((s) => s.amount)))} ile ${fmtNum(Math.max(...segs.map((s) => s.amount)))} MC arası.` : '';
  if (!cfg?.wheel?.enabled) { wBtn.disabled = true; wBtn.textContent = 'Şu an kapalı'; wText.textContent = 'Günlük çark geçici olarak kapalı.'; }
  else if (!ready) { wBtn.disabled = false; wBtn.textContent = 'Giriş yap ve çevir'; wText.textContent = `Her gün 00:00'da yenilenir. ${range}`; }
  else if (state.wheel?.available) { wBtn.disabled = false; wBtn.textContent = 'Çarkı çevir'; wText.textContent = `Bugünkü hakkın hazır. ${range}`; }
  else { wBtn.disabled = true; wBtn.textContent = 'Yarın tekrar'; wText.textContent = state.wheel?.spunToday ? `Bugün ${fmtNum(state.wheel.lastPrize)} MC kazandın. Yeni hak ${countdown((state.wheel.nextResetAt || 0) - Date.now())} sonra.` : 'Yarın tekrar gel.'; }
  // bonus listesi
  const r = cfg?.rewards || {};
  const list = qs('#bonusList');
  qs('[data-amt="signup"]', list).textContent = fmtNum(r.signup ?? 1000);
  qs('[data-amt="email"]', list).textContent = fmtNum(r.emailVerify ?? 2500);
  const checks = qsa('.bonus-check', list);
  const rows = qsa('li', list);
  const p = state.profile;
  checks[0].dataset.state = p?.rewards?.signup?.claimed ? 'done' : 'todo';
  checks[1].dataset.state = p?.rewards?.emailVerify?.claimed ? 'done' : p ? 'pending' : 'todo';
  rows[1].querySelector('.bonus-action')?.remove();
  if (p && !p.rewards?.emailVerify?.claimed) rows[1].append(h('button', { class: 'btn btn-line btn-xs bonus-action', type: 'button', on: { click: () => openProfile('overview') } }, 'Doğrula'));
  else rows[1].append(h('span', { class: 'bonus-action' }));
  rows[0].querySelector('.bonus-action') || rows[0].append(h('span', { class: 'bonus-action' }));
  // haftalık ödül tutarları
  const prizes = r.weekly?.prizes || [2500, 1500, 500];
  for (const step of qsa('.podium-step')) { const rank = Number(step.dataset.rank); qs('.podium-prize', step).textContent = fmtNum(prizes[rank - 1]); }
}

async function loadWeekly() {
  try {
    const data = await api.get('/api/public/leaderboard?tab=weekly', { auth: false });
    weeklyResetsAt = data.resetsAt;
    const top = data.items || [];
    for (const step of qsa('.podium-step')) {
      const rank = Number(step.dataset.rank);
      const row = top[rank - 1];
      const name = qs('.podium-name', step);
      step.querySelector('.av')?.remove();
      if (row) { step.insertBefore(avatar({ avatar: row.avatar, frame: row.frame, size: rank === 1 ? 52 : 44 }), name); name.textContent = row.username; }
      else name.textContent = 'Boş';
    }
    const me = state.profile && top.find((x) => x.uid === state.profile.uid);
    const changed = (me?.rank || 0) !== (myWeekly?.rank || 0) || (me?.value || 0) !== (myWeekly?.value || 0);
    myWeekly = me || null;
    if (changed && state.auth.status === 'ready') renderHero();
    qs('#weeklyMe').textContent = me ? `Bu hafta ${me.rank}. sıradasın (${fmtNum(me.value)} MC).` : state.profile ? 'Bu hafta henüz sıralamada değilsin. Her bahis sayılır.' : 'Sıralamaya girmek için oyna.';
  } catch (_) { /* sessiz */ }
}

function tickCountdowns() {
  const tw = qs('#todayWheel');
  if (tw && state.wheel && !state.wheel.available && state.wheel.nextResetAt) tw.textContent = countdown(state.wheel.nextResetAt - Date.now());
  const c = qs('#weeklyCountdown');
  if (c && weeklyResetsAt) c.textContent = `Bitişe ${countdown(weeklyResetsAt - Date.now())}`;
  if (state.wheel && !state.wheel.available && state.wheel.nextResetAt && Date.now() >= state.wheel.nextResetAt) { state.wheel.available = true; renderRewards(); renderTop(); }
}

async function doWheel() {
  if (!requireLogin('register')) return;
  openWheel(() => { renderRewards(); renderHero(); renderTop(); });
}

function wirePromo() {
  const form = qs('#promoForm');
  const input = qs('#promoInput');
  const hint = qs('#promoHint');
  const btn = qs('#promoBtn');
  input.addEventListener('input', () => { input.value = input.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''); hint.className = 'field-hint'; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!requireLogin('register')) return;
    const code = input.value.trim();
    if (code.length < 4) { hint.textContent = 'Kodu eksiksiz yaz.'; hint.className = 'field-hint is-error'; return; }
    withLoading(btn, async () => {
      try {
        const r = await api.post('/api/rewards/promo', { code });
        setBalance(r.balance);
        hint.textContent = `${fmtNum(r.amount)} MC hesabına eklendi.`; hint.className = 'field-hint is-ok';
        input.value = '';
        toast({ title: `${r.code} kodu kullanıldı`, body: `+${fmtNum(r.amount)} MC`, tone: 'gold' });
      } catch (error) { hint.textContent = error.message; hint.className = 'field-hint is-error'; }
    });
  });
}

/* ---------------- Sıralama ---------------- */
let boardTab = 'level';
const BOARD_LEAD = {
  level: 'Seviye, oyunlarda harcanan toplam MC ile yükselir.',
  weekly: 'Bu hafta en çok MC harcayan oyuncular. İlk üçe haftalık ödül verilir.',
  balance: 'En yüksek MC bakiyesine sahip oyuncular.'
};
async function loadBoard(tab = boardTab) {
  boardTab = tab;
  qsa('#boardTabs .tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  qs('#boardLead').textContent = BOARD_LEAD[tab];
  const list = qs('#boardList');
  try {
    const r = await api.get(`/api/public/leaderboard?tab=${tab}`, { auth: false });
    if (!r.items.length) { list.replaceChildren(h('li', { class: 'empty' }, icon('trophy'), h('span', {}, 'Henüz sıralama oluşmadı. İlk sen ol!'))); return; }
    list.replaceChildren(...r.items.map((row) => {
      const isMe = state.profile && row.uid === state.profile.uid;
      const value = tab === 'level'
        ? h('span', { class: 'board-value' }, h('span', { class: 'badge-level' }, row.value))
        : h('span', { class: 'board-value' }, fmtNum(row.value), h('small', {}, 'MC'));
      return h('li', { class: `board-row ${isMe ? 'is-me' : ''}` },
        h('span', { class: `rank ${row.rank <= 3 ? `rank-${row.rank}` : ''}` }, row.rank),
        avatar({ avatar: row.avatar, frame: row.frame, size: 44 }),
        h('button', { class: 'board-name', type: 'button', on: { click: () => playerCard(row.uid) } }, h('strong', {}, row.username), h('span', {}, tab === 'level' ? (row.tier || '') : `Seviye ${row.level}`)),
        value);
    }));
  } catch (error) { list.replaceChildren(h('li', { class: 'empty' }, icon('circle-alert'), h('span', {}, error.message))); }
}

function playerCard(uid) {
  openPlayerCard(uid, {
    onAddFriend: async (p) => { try { const r = await api.post('/api/social/friends/request', { uid: p.uid }); toast({ title: r.outcome === 'accepted' ? 'Artık arkadaşsınız' : r.outcome === 'sent' ? 'İstek gönderildi' : r.outcome === 'already' ? 'Zaten arkadaşsınız' : 'İstek zaten gönderildi', tone: 'ok' }); } catch (error) { toastError(error); } },
    onMessage: (p) => openSocial('dm', { uid: p.uid })
  });
}

/* ---------------- Yönlendirme ---------------- */
function handleRoute() {
  if (state.auth.status === 'loading') return; // kimlik netleşince 'auth' olayıyla tekrar çağrılır
  const q = params();
  const panel = q.get('panel');
  if (q.get('verified') === '1') { setParam('verified', null); checkVerification().then((ok) => ok && toast({ title: 'E-posta adresin doğrulandı', tone: 'ok' })); }
  if (!panel) return;
  setParam('panel', null);
  const tab = q.get('tab'); setParam('tab', null);
  const ticket = q.get('ticket'); setParam('ticket', null);
  if (panel === 'login') return openAuth('login');
  if (panel === 'register') return openAuth('register');
  if (!requireLogin()) return;
  if (panel === 'profile') openProfile(tab || 'overview');
  else if (panel === 'social') openSocial(tab || 'friends');
  else if (panel === 'support') openSupport(ticket || '');
  else if (panel === 'notifications') openNotifications();
  else if (panel === 'wheel') doWheel();
}

/* ---------------- Ekranlar (alt sekmeler) ---------------- */
const VIEW_BY_HASH = { '': 'home', anasayfa: 'home', canli: 'home', oyunlar: 'games', oduller: 'rewards', siralama: 'board' };
const VIEW_META = {
  home: { title: 'PlayMatrix', sub: 'Crash · Satranç · Pişti' },
  games: { title: 'Oyunlar', sub: 'Masanı seç' },
  rewards: { title: 'Ödüller', sub: 'Çark, haftalık yarış, kodlar' },
  board: { title: 'Sıralama', sub: 'En iyi oyuncular' }
};
let currentView = 'home';
function viewFromHash() {
  const key = decodeURIComponent(location.hash.replace(/^#\/?/, '')).toLowerCase();
  return Object.prototype.hasOwnProperty.call(VIEW_BY_HASH, key) ? VIEW_BY_HASH[key] : null;
}
function setView(name, { focus = false } = {}) {
  if (!name || !VIEW_META[name]) return;
  const changed = name !== currentView;
  currentView = name;
  document.body.dataset.view = name;
  for (const v of qsa('.view')) {
    const on = v.dataset.view === name;
    v.classList.toggle('is-active', on);
    v.setAttribute('aria-hidden', on ? 'false' : 'true');
  }
  for (const link of qsa('[data-nav]')) {
    const on = link.dataset.nav === name;
    link.classList.toggle('is-active', on);
    if (on) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  const meta = VIEW_META[name];
  qs('#appbarTitle').textContent = meta.title;
  qs('#appbarSub').textContent = meta.sub;
  if (changed) {
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (focus) qs('#icerik')?.focus({ preventScroll: true });
    if (name === 'board') loadBoard();
    if (name === 'rewards') { renderRewards(); loadWeekly(); }
  }
}

function renderQuick() {
  const cfg = state.config;
  if (!cfg) return;
  for (const tile of qsa('[data-quick]')) {
    const g = tile.dataset.quick;
    const gc = cfg.games?.[g];
    const down = gc && (!gc.enabled || cfg.maintenance?.games?.[g]);
    tile.classList.toggle('is-down', !!down);
    const meta = qs('[data-quick-meta]', tile);
    if (down) { meta.textContent = 'Bakımda'; continue; }
    const live = state.live?.games?.[g];
    if (g === 'crash') meta.textContent = live?.lastPoint ? `Son tur ${fmtMult(live.lastPoint)}` : 'Canlı tur';
    else if (live) meta.textContent = `${fmtNum(live.openRooms || 0)} açık masa`;
  }
}

function wireActions() {
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const a = el.dataset.action;
    if (a === 'register') openAuth('register');
    else if (a === 'login') openAuth('login');
    else if (a === 'wheel') doWheel();
    else if (a === 'support') { if (requireLogin()) openSupport(); }
    else if (a === 'social') openSocial();
    else if (a === 'profile') { if (requireLogin()) openProfile(); }
    else if (a === 'notifications') { if (requireLogin()) openNotifications(); }
    else return;
    e.preventDefault();
  });
  for (const card of qsa('.table')) {
    qs('[data-cta]', card).addEventListener('click', (e) => {
      if (e.currentTarget.getAttribute('aria-disabled') === 'true') { e.preventDefault(); toast({ title: 'Bu masa şu an kapalı', body: 'Bakım bitince tekrar açılacak.' }); return; }
      if (state.auth.status !== 'ready') { e.preventDefault(); requireLogin('login'); }
    });
  }
  for (const tile of qsa('[data-quick]')) {
    tile.addEventListener('click', (e) => {
      if (tile.classList.contains('is-down')) { e.preventDefault(); toast({ title: 'Bu oyun şu an bakımda', body: 'Bakım bitince tekrar açılacak.' }); }
    });
  }
  qs('#rewardWeekly').addEventListener('click', (e) => { if (!e.target.closest('button')) openWeekly(); });
  qs('#rewardWeekly').classList.add('is-clickable');
  qsa('#boardTabs .tab').forEach((b) => b.addEventListener('click', () => loadBoard(b.dataset.tab)));
  window.addEventListener('hashchange', () => setView(viewFromHash(), { focus: true }));
  window.addEventListener('pm:route', handleRoute);
  window.addEventListener('popstate', handleRoute);
}

async function main() {
  setView(viewFromHash() || 'home');
  wireActions();
  wirePromo();
  initLiveCrash();
  initFeed({ openPlayer: playerCard });
  on('auth', () => { if (state.auth.status !== 'ready') myWeekly = null; renderTop(); renderHero(); renderTables(); renderRewards(); if (state.auth.status === 'ready') { loadBoard(); loadWeekly(); handleRoute(); } if (state.auth.status === 'needsProfile') openUsernameSetup(); });
  on('profile', () => { renderTop(); renderHero(); renderRewards(); });
  on('balance', bumpWallet);
  on('unread', () => { renderTop(); renderDots(); });
  on('wheel', () => { renderRewards(); renderTop(); renderHero(); renderDots(); });
  on('config', () => { renderHero(); renderTables(); renderRewards(); renderQuick(); renderDots(); });
  on('registered', (p) => toast({ title: `Hoş geldin, ${p.username}!`, body: `${fmtNum(p.balance)} MC kayıt ödülün hesabında. E-postana gelen bağlantıyla hesabını doğrula, ${fmtNum(state.config?.rewards?.emailVerify || 2500)} MC daha kazan.`, tone: 'gold', timeout: 9000 }));
  on('dm:new', (d) => { if (d.item.to === state.profile?.uid && !document.querySelector('.social')) setUnread({ dm: (state.unread.dm || 0) + 1 }); });
  await boot({ page: 'home' });
  renderTop(); renderHero(); renderTables(); renderRewards(); renderQuick();
  renderLiveFacts(state.live);
  loadBoard();
  loadWeekly();
  handleRoute();
  setInterval(tickCountdowns, 1000);
  setInterval(pollLive, 15000);
  setInterval(() => { if (document.visibilityState === 'visible') { loadWeekly(); if (boardTab === 'weekly') loadBoard('weekly'); } }, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.auth.status === 'ready') refreshProfile(); });
}

main().catch((error) => console.error('[PlayMatrix] ana sayfa başlatılamadı', error));
