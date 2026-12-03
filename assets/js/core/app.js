/*
 * Ortak önyükleme (ana sayfa + oyun sayfaları):
 * yapılandırma → tema → bakım/duyuru → kimlik → profil → soket → anlık olaylar → çerez onayı.
 */
import { h, icon, qs } from './dom.js';
import { loadPublicConfig, getConfig, setConfig } from './config.js';
import { api, setTokenProvider, onAuthError } from './api.js';
import * as auth from './auth.js';
import { state, emit, on, setProfile, setBalance, setUnread, setState } from './store.js';
import { connectSocket, reauthSocket, onSocket } from './socket.js';
import { toast, toastError, applyTheme, showWaking } from './ui.js';

let pendingProfile = null;
let booted = false;

export function setPendingProfile(data) { pendingProfile = data; }

export async function refreshProfile() {
  try {
    const r = await api.get('/api/me');
    if (r.needsProfile) throw Object.assign(new Error('PROFILE_REQUIRED'), { code: 'PROFILE_REQUIRED' });
    setProfile(r.profile);
    state.wheel = r.wheel;
    setUnread(r.unread || {});
    setState({ auth: { status: 'ready' } }, 'auth');
    applyTheme(state.config?.theme?.default, state.config?.theme?.allowUserChoice ? r.profile.settings?.theme : '');
    return r.profile;
  } catch (error) {
    if (error.code === 'PROFILE_REQUIRED') {
      if (pendingProfile) {
        const data = pendingProfile; pendingProfile = null;
        try {
          const created = await api.post('/api/me/bootstrap', data);
          setProfile(created.profile);
          setState({ auth: { status: 'ready' } }, 'auth');
          emit('registered', created.profile);
          return refreshProfile();
        } catch (e) { toastError(e, 'Profil oluşturulamadı'); }
      }
      setProfile(null);
      setState({ auth: { status: 'needsProfile' } }, 'auth');
      return null;
    }
    if (error.code === 'ACCOUNT_BANNED') {
      setProfile(null);
      setState({ auth: { status: 'banned', message: error.message } }, 'auth');
      return null;
    }
    if (error.code === 'AUTH_INVALID') { await auth.logout().catch(() => null); return null; }
    toastError(error, 'Hesap bilgileri alınamadı');
    return null;
  }
}

async function claimEmailBonusIfNeeded() {
  const p = state.profile;
  if (!p || p.rewards?.emailVerify?.claimed) return;
  const a = auth.currentAuth();
  if (!a.emailVerified) return;
  try {
    const r = await api.post('/api/me/claim-email-bonus');
    if (r.profile) setProfile(r.profile);
    if (r.claimed) toast({ title: 'E-posta doğrulandı', body: `${r.amount.toLocaleString('tr-TR')} MC doğrulama ödülün hesabına eklendi.`, tone: 'gold', timeout: 7000 });
  } catch (_) { /* sonra tekrar denenir */ }
}

/** E-posta doğrulama bağlantısından dönüldüyse doğrulamayı tazele ve ödülü al. */
export async function checkVerification() {
  const ok = await auth.refreshVerification().catch(() => false);
  if (ok) await claimEmailBonusIfNeeded();
  return ok;
}

function renderAnnouncement() {
  const el = qs('#announce');
  if (!el) return;
  const a = state.config?.home?.announcement;
  if (!a || !a.enabled || !a.text) { el.hidden = true; return; }
  el.hidden = false;
  el.dataset.tone = a.tone || 'info';
  el.replaceChildren(icon(a.tone === 'danger' ? 'triangle-alert' : 'megaphone', 'i-sm'), a.link ? h('a', { href: a.link, rel: 'noopener', target: a.link.startsWith('http') ? '_blank' : undefined }, a.text) : h('span', {}, a.text));
}

function renderMaintenance(page) {
  if (page === 'admin') return; // yönetici bakım sırasında da panele erişebilmeli
  const m = state.config?.maintenance;
  const existing = qs('.maintenance');
  const gameDown = page !== 'home' && m?.games?.[page];
  const down = m?.site || gameDown;
  if (!down) { existing?.remove(); return; }
  if (existing) return;
  const card = h('div', { class: 'maintenance', role: 'alert' },
    h('div', { class: 'maintenance-card' },
      h('img', { src: '/assets/img/crest-192.webp', alt: '' }),
      h('h1', { class: 'display', style: { 'font-size': '38px' } }, gameDown && !m.site ? 'Bu masa kısa süreliğine kapalı' : 'Kısa bir bakımdayız'),
      h('p', { class: 'muted' }, m.message),
      gameDown && !m.site ? h('a', { class: 'btn btn-gold', href: '/' }, 'Ana sayfaya dön') : h('button', { class: 'btn btn-line', type: 'button', on: { click: () => location.reload() } }, 'Yeniden dene')));
  document.body.append(card);
}

function renderConsent(cfg) {
  let choice = '';
  try { choice = localStorage.getItem('pm_consent') || ''; } catch (_) { /* yoksay */ }
  if (choice === 'yes') { auth.initAnalytics(cfg); return; }
  if (choice === 'no') return;
  const bar = h('div', { class: 'consent', role: 'region', 'aria-label': 'Çerez tercihi' },
    h('p', {}, 'Siteyi geliştirmek için isteğe bağlı analiz çerezleri kullanıyoruz. Oturum için gerekli olanlar her zaman açıktır. ', h('a', { href: '/legal/gizlilik.html' }, 'Ayrıntılar')),
    h('div', { class: 'consent-actions' },
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => { try { localStorage.setItem('pm_consent', 'no'); } catch (_) { /* yoksay */ } bar.remove(); } } }, 'Reddet'),
      h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: () => { try { localStorage.setItem('pm_consent', 'yes'); } catch (_) { /* yoksay */ } bar.remove(); auth.initAnalytics(cfg); } } }, 'Kabul et')));
  document.body.append(bar);
}

function wireRealtime() {
  onSocket('wallet', (d) => { if (typeof d?.balance === 'number') setBalance(d.balance); emit('wallet', d); });
  onSocket('level:up', (d) => {
    toast({ title: `Seviye ${d.level}!`, body: 'Tebrikler, yeni seviyeye ulaştın. Yeni çerçeveler açılmış olabilir.', tone: 'gold', timeout: 7000 });
    refreshProfile();
  });
  onSocket('notify', (item) => {
    emit('notify', item);
    if (item.type === 'invite' && item.data?.roomCode) {
      toast({
        title: item.title, body: item.body, tone: 'gold', timeout: 30000,
        actions: [
          { label: 'Reddet', onClick: () => api.post(`/api/social/invite/${item.data.inviteId}/respond`, { accept: false }).catch(() => null) },
          { label: 'Katıl', primary: true, onClick: () => { api.post(`/api/social/invite/${item.data.inviteId}/respond`, { accept: true }).catch(() => null); location.href = item.link; } }
        ]
      });
    } else {
      toast({ title: item.title, body: item.body, tone: item.type === 'reward' || item.type === 'level' ? 'gold' : 'info' });
    }
    if (!item.ephemeral) setUnread({ notifications: (state.unread.notifications || 0) + 1 });
  });
  onSocket('config', (cfg) => {
    setConfig(cfg);
    state.config = cfg;
    emit('config', cfg);
    renderAnnouncement();
    renderMaintenance(state.page);
  });
  onSocket('session:ended', () => {
    toast({ title: 'Oturum sonlandırıldı', body: 'Hesabın yönetici tarafından kısıtlandı veya oturumun kapatıldı.', tone: 'error', timeout: 9000 });
    auth.logout().catch(() => null);
  });
  onSocket('dm:new', (d) => emit('dm:new', d));
  onSocket('friends:changed', () => emit('friends:changed'));
  onSocket('presence', (d) => emit('presence', d));
}

/**
 * page: 'home' | 'crash' | 'chess' | 'pisti'
 */
export async function boot({ page = 'home' } = {}) {
  if (booted) return state;
  booted = true;
  state.page = page;
  applyTheme('cuha');
  setTokenProvider(() => auth.getToken());
  onAuthError((err) => { if (err.code === 'ACCOUNT_BANNED') setState({ auth: { status: 'banned', message: err.message } }, 'auth'); });

  let cfg;
  try {
    cfg = await loadPublicConfig({ onSlow: () => showWaking(true) });
  } catch (error) {
    showWaking(false);
    toast({ title: 'Sunucuya ulaşılamadı', body: 'Sayfayı birkaç saniye sonra yenile.', tone: 'error', timeout: 0, actions: [{ label: 'Yenile', primary: true, onClick: () => location.reload() }] });
    throw error;
  }
  showWaking(false);
  state.config = cfg.config;
  state.firebase = cfg.firebase;
  state.live = cfg.live;
  applyTheme(cfg.config.theme.default);
  renderAnnouncement();
  renderMaintenance(page);
  emit('config', cfg.config);

  await auth.initAuth(cfg);
  wireRealtime();
  connectSocket({ page }).catch(() => null);

  let lastUid = null;
  auth.onAuth(async (a) => {
    if (!a.signedIn) {
      lastUid = null;
      setProfile(null);
      setState({ auth: { status: 'guest' } }, 'auth');
      reauthSocket();
      return;
    }
    const changed = a.uid !== lastUid;
    lastUid = a.uid;
    if (changed) {
      await refreshProfile();
      reauthSocket();
    }
    claimEmailBonusIfNeeded();
  });

  if (page !== 'admin') renderConsent(cfg);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => null);
  return state;
}

export { state, on, emit, getConfig };
