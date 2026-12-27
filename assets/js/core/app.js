/*
 * Ortak önyükleme (ana sayfa + oyun sayfaları):
 * yapılandırma → tema → bakım/duyuru → kimlik → profil → soket → anlık olaylar → çerez onayı.
 */
import { h, icon, qs, sleep } from './dom.js?v=10';
import { loadPublicConfig, resolveApiBase } from './config.js?v=10';
import { api, setTokenProvider, onAuthError } from './api.js?v=10';
import * as auth from './auth.js?v=10';
import { state, emit, on, setProfile, setBalance, setUnread, setProgress, balanceVersion } from './store.js?v=10';
import { connectSocket, reauthSocket, onSocket, onStatus } from './socket.js?v=10';
import { toast, toastError, applyTheme, showWaking, hideWaking } from './ui.js?v=10';
import { initAppShell } from './appshell.js?v=10';
import { guardTouch } from './touch.js?v=10';
import { sound } from './sound.js?v=10';

let pendingProfile = null;
let inflight = null;
let retryTimer = 0;
let retryCount = 0;
let retryToast = null;
let guestLink = false; // canlı bağlantı kimliksiz kuruldu

export function setPendingProfile(data) { pendingProfile = data; }

/** Oturum durumunu günceller; 'auth' olayı yalnızca durum gerçekten değişince yayılır. */
function setAuth(next) {
  const same = state.auth.status === next.status && state.auth.message === next.message;
  state.auth = next;
  if (!same) emit('auth');
}

/** Yöneticinin belirlediği tema kurallarıyla temayı uygular (oyuncu seçimi kapalıysa varsayılan). */
function paintTheme() {
  const t = state.config?.theme;
  applyTheme(t?.default, state.profile?.settings?.theme || '', t?.allowUserChoice !== false);
}

/** Profili sunucudan yeniler. Aynı anda gelen çağrılar tek istekte birleşir; fresh: süren isteği bekleyip yeniden sorar. */
export async function refreshProfile({ fresh = false } = {}) {
  if (inflight && !fresh) return inflight;
  if (inflight) await inflight.catch(() => null);
  if (!inflight) inflight = loadProfile().finally(() => { inflight = null; });
  return inflight;
}

function clearRetry() {
  clearTimeout(retryTimer);
  retryCount = 0;
  retryToast?.close();
  retryToast = null;
}

/** Geçici sunucu ya da ağ hatası: kullanıcı iskelet ekranda kalmasın, artan aralıklarla yeniden denensin. */
function retryLoad(error) {
  if (!auth.currentAuth().signedIn) return;
  clearTimeout(retryTimer);
  retryCount += 1;
  if (!retryToast && !state.profile) {
    retryToast = toast({ title: 'Hesap bilgilerin alınamadı', body: `${error.message} Otomatik olarak yeniden deneniyor.`, tone: 'error', timeout: 0, actions: [{ label: 'Şimdi dene', primary: true, onClick: () => { retryToast = null; refreshProfile(); } }] });
  }
  retryTimer = setTimeout(() => refreshProfile(), Math.min(30000, 2000 * 2 ** Math.min(4, retryCount - 1)));
}

async function loadProfile() {
  const version = balanceVersion();
  try {
    const r = await api.get('/api/me');
    if (r.needsProfile) throw Object.assign(new Error('PROFILE_REQUIRED'), { code: 'PROFILE_REQUIRED' });
    // İstek sürerken soketten daha yeni bir bakiye geldiyse o korunur
    if (balanceVersion() !== version && state.profile?.uid === r.profile.uid) r.profile.balance = state.profile.balance;
    clearRetry();
    if (guestLink) relink(); // hesap açık ama bağlantı misafir: belirteç o an alınamamıştı
    state.wheel = r.wheel;
    setProfile(r.profile);
    setUnread(r.unread || {});
    setAuth({ status: 'ready' });
    paintTheme();
    return r.profile;
  } catch (error) {
    if (error.code === 'PROFILE_REQUIRED') {
      clearRetry();
      if (pendingProfile) {
        const data = pendingProfile; pendingProfile = null;
        try {
          const created = await createProfile(data);
          if (created) return created;
        } catch (e) { toastError(e, 'Profil oluşturulamadı'); }
      }
      setProfile(null);
      setAuth({ status: 'needsProfile' });
      return null;
    }
    if (error.code === 'ACCOUNT_BANNED') {
      clearRetry();
      setProfile(null);
      setAuth({ status: 'banned', message: error.message });
      return null;
    }
    if (error.code === 'AUTH_INVALID') {
      clearRetry();
      if (state.profile) toast({ title: 'Oturumun kapandı', body: error.message, tone: 'error', timeout: 9000 });
      await auth.logout().catch(() => null);
      return null;
    }
    retryLoad(error);
    return null;
  }
}

function relink() { guestLink = false; reauthSocket(); }

/** Firebase hesabı açılmış kullanıcının oyun profilini oluşturur; kayıt ödülü ve bekleyen promosyon kodu burada tetiklenir. */
export async function createProfile(data) {
  const created = await api.post('/api/me/bootstrap', data);
  setProfile(created.profile);
  setAuth({ status: 'ready' });
  if (created.created) emit('registered', created.profile);
  // Çark hakkı ve okunmamış sayıları profil yanıtında yok; arka planda tamamlanır
  setTimeout(() => refreshProfile({ fresh: true }), 0);
  return created.profile;
}

/** Oturumu kapatır ve sonucu oyuncuya bildirir; kapanmadıysa false döner. */
export async function signOut() {
  try { await auth.logout(); } catch (error) { toastError(error, 'Çıkış yapılamadı'); return false; }
  toast({ title: 'Çıkış yapıldı', tone: 'ok' });
  return true;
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
  const m = state.config.maintenance;
  const gameDown = page !== 'home' && (m.games[page] || !state.config.games[page].enabled);
  const existing = qs('.maintenance');
  if (!m.site && !gameDown) { existing?.remove(); return; }
  // Süren maç ya da açık bahis varken perde inmez: oyun bitince ('ingame' olayı) yeniden değerlendirilir
  if (state.inGame) { toast({ title: 'Bakım başladı', body: 'Oynadığın oyun bitene kadar devam edebilirsin.', tone: 'info', timeout: 8000 }); return; }
  const key = `${m.site}|${m.message}`;
  if (existing?.dataset.key === key) return;
  const card = h('div', { class: 'maintenance', role: 'alert', data: { key } },
    h('div', { class: 'maintenance-card' },
      h('img', { src: '/assets/img/crest-192.webp', alt: '' }),
      h('h1', { class: 'display' }, m.site ? 'Kısa bir bakımdayız' : 'Bu masa kısa süreliğine kapalı'),
      h('p', { class: 'muted' }, m.message),
      m.site ? h('button', { class: 'btn btn-line', type: 'button', on: { click: () => location.reload() } }, 'Yeniden dene') : h('a', { class: 'btn btn-gold', href: '/' }, 'Ana sayfaya dön')));
  if (existing) existing.replaceWith(card); else document.body.append(card);
}

/**
 * Sunucu ayakta ama veritabanı henüz hazır değil (ör. Firestore oluşturulmamış). Oyunculara sakin bir bakım
 * ekranı, yöneticiye ise ne yapılması gerektiğini anlatan teknik ayrıntı gösterilir. Hazır olunca sayfa
 * kendiliğinden yenilenir.
 */
function renderSetup(setup, page) {
  const isAdmin = page === 'admin';
  const status = h('p', { class: 'faint small', 'aria-live': 'polite' }, 'Durum her 15 saniyede bir kontrol ediliyor.');
  const steps = isAdmin ? h('ol', { class: 'setup-steps' },
    h('li', {}, 'Firebase Console\'u aç: ', h('b', {}, setup.projectId || 'proje')),
    h('li', {}, 'Build menüsünden Firestore Database bölümüne gir.'),
    h('li', {}, 'Create database düğmesine bas; Standard/Native modu ve eur3 (Avrupa) konumunu seç.'),
    h('li', {}, 'Güvenlik kuralı olarak üretim modunu seç; sunucu Admin SDK ile çalıştığı için ek kural gerekmez.'),
    h('li', {}, 'Bu sayfa veritabanı açıldıktan en geç 30 saniye sonra kendiliğinden yenilenir.')) : null;
  const card = h('div', { class: 'maintenance is-setup', role: 'alert' },
    h('div', { class: 'maintenance-card' },
      h('img', { src: '/assets/img/crest-192.webp', alt: '' }),
      h('h1', { class: 'display' }, isAdmin ? 'Kurulum tamamlanmadı' : 'Kısa bir bakımdayız'),
      h('p', { class: 'muted' }, isAdmin ? (setup.help || 'Veritabanına ulaşılamıyor.') : 'PlayMatrix birkaç dakika içinde yeniden açılacak. Hazır olduğunda bu sayfa kendiliğinden yenilenir.'),
      isAdmin ? h('p', { class: 'setup-meta' }, `Durum kodu: ${setup.status}`, h('br'), `Proje: ${setup.projectId || '-'}, veritabanı: ${setup.databaseId || '(default)'}`) : null,
      steps,
      h('span', { class: 'spinner', 'aria-hidden': 'true' }),
      status));
  document.body.append(card);
  const tick = async () => {
    try {
      const r = await fetch(`${await resolveApiBase()}/api/public/config`, { cache: 'no-store' }).then((x) => x.json());
      if (r?.setup?.ready) { status.textContent = 'Hazır, sayfa yenileniyor…'; setTimeout(() => location.reload(), 600); return; }
      status.textContent = `Son kontrol ${new Date().toLocaleTimeString('tr-TR')}. Bekleniyor…`;
    } catch (_) { status.textContent = 'Sunucuya ulaşılamadı, tekrar denenecek.'; }
    setTimeout(tick, 15000);
  };
  setTimeout(tick, 15000);
}

/** Analiz tercihi: seçim yapılmışsa her sayfada uygulanır, soru çubuğu yalnızca ana sayfada çıkar (oyun düğmelerini kapatmasın). */
function renderConsent(cfg, page) {
  let choice = '';
  try { choice = localStorage.getItem('pm_consent') || ''; } catch (_) { /* yoksay */ }
  if (choice === 'yes') { auth.initAnalytics(cfg); return; }
  if (choice === 'no' || page !== 'home') return;
  const bar = h('div', { class: 'consent', role: 'region', 'aria-label': 'Çerez tercihi' },
    h('p', {}, 'Siteyi geliştirmek için isteğe bağlı analiz çerezleri kullanıyoruz. Oturum için gerekli olanlar her zaman açıktır. ', h('a', { href: '/legal/gizlilik.html' }, 'Ayrıntılar')),
    h('div', { class: 'consent-actions' },
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => { try { localStorage.setItem('pm_consent', 'no'); } catch (_) { /* yoksay */ } bar.remove(); } } }, 'Reddet'),
      h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: () => { try { localStorage.setItem('pm_consent', 'yes'); } catch (_) { /* yoksay */ } bar.remove(); auth.initAnalytics(cfg); } } }, 'Kabul et')));
  document.body.append(bar);
}

/** Sosyal Merkez ilk açılışta yüklenir; her sayfadan (oyunlar dahil) açılabilir. */
export async function openSocialCenter(tab = 'global', extra = {}) {
  try {
    const m = await import('../social/social.js?v=10');
    await m.openSocial(tab, extra);
  } catch (error) {
    console.error('[Sosyal Merkez] açılamadı', error);
    toast({ title: 'Sosyal Merkez açılamadı', body: 'İnternet bağlantını kontrol edip tekrar dene.', tone: 'error' });
  }
}

/** Sunucunun kapattığı oturumların kullanıcıya açıklaması. */
const SESSION_END = {
  SIGNED_OUT: { title: 'Oturum kapatıldı', body: 'Hesabından tüm cihazlarda çıkış yapıldı.', tone: 'info' },
  REVOKED: { title: 'Oturumun sonlandırıldı', body: 'Güvenlik için yeniden giriş yapman gerekiyor.', tone: 'error' },
  ACCOUNT_DELETED: { title: 'Hesabın silindi', body: 'Bu hesap artık kullanılamıyor.', tone: 'error' },
  KICKED: { title: 'Bağlantın yenileniyor', body: 'Bağlantın sıfırlandı, birkaç saniye içinde yeniden bağlanacaksın.', tone: 'info' }
};

function onSessionEnded({ reason } = {}) {
  if (reason === 'SIGNED_OUT' && state.signingOut) return; // çıkışı başlatan cihaz kendi mesajını gösterir
  if (reason === 'ACCOUNT_BANNED') { refreshProfile({ fresh: true }); return; } // sebep sunucudan alınır, ekranda gösterilir
  const info = SESSION_END[reason] || SESSION_END.REVOKED;
  toast({ ...info, timeout: 9000 });
  if (reason !== 'KICKED') auth.logout().catch(() => null);
}

function wireRealtime(page) {
  // Bağlantı kopukken iptal edilen ya da askıya alınan hesap: güncel durum profil isteğiyle öğrenilir
  onSocket('hello', ({ uid }) => { guestLink = !uid; if (guestLink && state.profile) refreshProfile(); });
  // Kopukken gönderilen bakiye, seviye ve bildirimler kaybolur; bağlantı dönünce hesap yeniden okunur
  let dropped = false;
  onStatus((status) => {
    if (status === 'offline') dropped = dropped || !!state.profile;
    else if (status === 'online' && dropped) { dropped = false; refreshProfile({ fresh: true }); }
    else if (status === 'banned' && state.profile) refreshProfile();
  });
  onSocket('wallet', (d) => {
    if (typeof d?.balance === 'number') setBalance(d.balance);
    if (d?.progress) setProgress(d.progress, d.totalWagered);
  });
  onSocket('level:up', (d) => {
    emit('levelup', d);
    toast({ title: `Seviye ${d.level}!`, body: 'Tebrikler, yeni seviyeye ulaştın. Yeni çerçeveler açılmış olabilir.', tone: 'gold', timeout: 7000 });
    refreshProfile({ fresh: true });
  });
  onSocket('profile:changed', (d) => { if (!(d?.at && state.profile?.updatedAt >= d.at)) refreshProfile({ fresh: true }); });
  onSocket('notify', (item) => {
    emit('notify', item);
    if (item.type === 'invite' && item.data?.roomCode) {
      const respond = (accept) => api.post(`/api/social/invite/${item.data.inviteId}/respond`, { accept }).catch(() => null);
      toast({
        title: item.title, body: item.body, tone: 'gold', timeout: 30000,
        actions: [
          { label: 'Reddet', onClick: () => respond(false) },
          // Yanıt sayfa değişmeden gönderilsin; sunucu yavaşsa en çok 1,5 sn beklenir
          { label: 'Katıl', primary: true, onClick: async () => { await Promise.race([respond(true), sleep(1500)]); location.href = item.link; } }
        ]
      });
    } else if (item.type !== 'level') { // seviye atlama zaten kendi bildirimiyle gösteriliyor
      toast({ title: item.title, body: item.body, tone: item.type === 'reward' ? 'gold' : 'info' });
    }
    if (!item.ephemeral && state.profile) setUnread({ notifications: (state.unread.notifications || 0) + 1, ...(item.type === 'support' ? { support: (state.unread.support || 0) + 1 } : {}) });
  });
  onSocket('config', (cfg) => {
    state.config = cfg;
    emit('config', cfg);
    paintTheme();
    renderAnnouncement();
    renderMaintenance(page);
  });
  on('ingame', () => renderMaintenance(page));
  onSocket('session:ended', onSessionEnded);
  onSocket('dm:new', (d) => {
    emit('dm:new', d);
    if (!state.profile || state.socialOpen || d.item.from === state.profile.uid) return;
    setUnread({ dm: (state.unread.dm || 0) + 1 });
    sound.play('notify');
    toast({ title: d.from?.username || 'Yeni mesaj', body: d.item.text, icon: 'message-circle', timeout: 5000, actions: [{ label: 'Yanıtla', primary: true, onClick: () => openSocialCenter('dm', { uid: d.item.from }) }] });
  });
  // Mesajlar başka cihazda okundu: rozet sunucudaki sayıya eşitlenir (Sosyal Merkez açıkken kendi listesinden hesaplar)
  onSocket('dm:seen', () => {
    if (!state.profile || state.socialOpen || !state.unread.dm) return;
    api.get('/api/social/summary').then((r) => setUnread({ dm: r.counts?.dmUnread || 0 })).catch(() => null);
  });
  onSocket('friends:changed', () => emit('friends:changed'));
  onSocket('presence', (d) => emit('presence', d));
}

/**
 * page: 'home' | 'crash' | 'chess' | 'pisti' | 'admin'
 * onSlow: sunucu geç yanıt verince çağrılır; verilmezse genel "uyanıyor" bildirimi gösterilir (oyunlarda bilgi introdadır).
 * Sunucuya hiç ulaşılamazsa hata fırlatır; mesajı çağıran sayfa kendi düzeninde gösterir.
 */
export async function boot({ page, onSlow = showWaking }) {
  guardTouch();
  initAppShell(page);
  applyTheme();
  setTokenProvider(() => auth.getToken());
  onAuthError((err) => {
    const path = err.path || '';
    if (path.startsWith('/api/admin') || path.startsWith('/api/me')) return; // panel oturumu ve profil isteği kendi akışında ele alınır
    // Askıya alma ya da iptal edilmiş oturum: durum tek yerden (profil isteğinden) belirlenir
    if (state.profile && auth.currentAuth().signedIn) refreshProfile();
  });

  let cfg;
  try {
    cfg = await loadPublicConfig(onSlow);
  } catch (error) { auth.failAuth(error); throw error; } finally { hideWaking(); }
  if (!cfg.setup.ready) {
    state.config = cfg.config;
    applyTheme(cfg.config.theme.default);
    renderSetup(cfg.setup, page);
    return new Promise(() => {}); // kurulum bitene kadar uygulama başlamaz; hazır olunca sayfa yenilenir
  }
  state.config = cfg.config;
  state.live = cfg.live;
  paintTheme();
  renderAnnouncement();
  renderMaintenance(page);
  emit('config', cfg.config);

  wireRealtime(page);
  // Soket, kimlik netleşince tek sefer bağlanır; hesap değişirse yeni kimlikle yeniden bağlanır
  let linked = false;
  const linkSocket = () => {
    if (linked) { relink(); return; }
    linked = true;
    connectSocket(page);
  };
  try {
    await auth.initAuth(cfg);
  } catch (error) {
    console.error('[PlayMatrix] kimlik doğrulama başlatılamadı', error);
    setAuth({ status: 'guest' });
    linkSocket();
    toast({ title: 'Giriş servisi yüklenemedi', body: 'İnternet bağlantını kontrol edip sayfayı yenile.', tone: 'error', timeout: 0, actions: [{ label: 'Yenile', primary: true, onClick: () => location.reload() }] });
  }

  let lastUid = null;
  auth.onAuth(async (a) => {
    if (!a.signedIn) {
      const hadUser = lastUid !== null;
      lastUid = null;
      clearRetry();
      setProfile(null);
      setUnread({ notifications: 0, dm: 0, support: 0 });
      state.wheel = null;
      setAuth({ status: 'guest' });
      if (hadUser || !linked) linkSocket();
      return;
    }
    const changed = a.uid !== lastUid;
    if (changed) {
      if (lastUid !== null) { setProfile(null); setAuth({ status: 'loading' }); }
      lastUid = a.uid;
      linkSocket();
      await refreshProfile({ fresh: true });
    }
    claimEmailBonusIfNeeded();
  });

  if (page !== 'admin') renderConsent(cfg, page);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => null);
}
