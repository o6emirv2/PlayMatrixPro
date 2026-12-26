/* Ana sayfa (video düzeni): üst çubuk, bölüm hapları, kaydırmalı afiş, arama, kategori ve oyun kartları,
   Göz At sayfası, alt sekme çubuğu, ekranlar (Oyunlar, Ödüller, Sıralama, Canlı Akış) ve yönlendirme. */
import { h, icon, qs, qsa, fmtNum, countdown, withLoading, params, setParam, prefersReducedMotion } from '../core/dom.js?v=7';
import { api } from '../core/api.js?v=7';
import { boot, refreshProfile, checkVerification, openSocialCenter } from '../core/app.js?v=7';
import * as auth from '../core/auth.js?v=7';
import { state, on, setBalance } from '../core/store.js?v=7';
import { toast, toastError, avatar, openMenu, openDrawer, closeDrawer, openModal, errorState } from '../core/ui.js?v=7';
import { initLiveCrash } from './livecrash.js?v=7';
import { initTilt, initReveal } from './art.js?v=7';
import { openAuth, openUsernameSetup, openBanned } from './authui.js?v=7';
import { openProfile } from './profile.js?v=7';
import { openWheel, renderMiniWheel } from './wheel.js?v=7';
import { openNotifications, openSupport, openPlayerCard, openWeekly } from './panels.js?v=7';
import { install, updateWallet, animateNumber } from '../core/appshell.js?v=7';
import { initFeed, setOnline, dative } from './feed.js?v=7';
import { gameTarget, showGateTip, hideGateTip } from '../core/gate.js?v=7';

function openSocial(tab, extra) {
  if (requireLogin('login', () => openSocial(tab, extra))) openSocialCenter(tab, extra);
}

/* Misafirin istediği işlem giriş yapınca kaldığı yerden sürer (ör. "Çarkı Çevir" → giriş → çark açılır). */
let pending = null;
function runPending() {
  if (!pending || state.auth.status !== 'ready') return;
  const { fn, at } = pending;
  pending = null;
  if (Date.now() - at < 10 * 60000) setTimeout(fn, 350); // giriş sayfası kapansın, sonra aç
}

/** Giriş gerekiyorsa uygun sayfayı açar; then verilirse giriş tamamlanınca çalıştırılır. target: girilmek istenen oyun. */
function requireLogin(mode = 'login', then = null, target = null) {
  const s = state.auth.status;
  if (s === 'ready') return true;
  if (s === 'banned') { openBanned(); return false; }
  pending = then ? { fn: then, at: Date.now() } : null;
  if (s === 'needsProfile') { if (!qs('.auth-sheet')) openUsernameSetup(); return false; }
  if (s === 'loading' && auth.currentAuth().signedIn) return false; // oturum açık, profil yolda: gelince sürer
  openAuth(mode, { target, onClose: (signedIn) => { hideGateTip(); if (!signedIn) pending = null; } });
  return false;
}

/* ---------------- Oyuna giriş: yalnızca oturum açıkken ---------------- */
let entering = null; // oturum durumu henüz belli değilken dokunulan oyun
/** Oyunu açar. Misafirse oyuna girilmez: giriş ekranı açılır, ipucu balonu nedenini söyler, girişten sonra oyun kendiliğinden başlar. */
function enterGame(raw, mode = 'login') {
  const target = gameTarget(raw);
  if (!target) return;
  if (isDown(target.game)) { toast({ title: 'Bu oyun şu an bakımda', body: 'Bakım bitince tekrar açılacak.' }); return; }
  const s = state.auth.status;
  if (s === 'loading') { entering = { raw, mode }; return; }
  if (!requireLogin(mode, () => { location.href = target.href; }, target)) {
    if (s === 'banned') return;
    const bonus = fmtNum(state.config?.rewards?.signup ?? 1000);
    showGateTip(s === 'needsProfile'
      ? { game: target.game, title: `${target.name} için son adım`, body: 'Kullanıcı adını seç, oyun hemen açılsın.' }
      : { game: target.game, title: `${target.name} oynamak için giriş yap`, body: `Girişten sonra oyun kendiliğinden açılır. Hesabın yoksa ücretsiz aç, ${bonus} MC kazan.` });
    return;
  }
  location.href = target.href;
}
/** Oturum netleşince bekleyen oyun isteğini sürdürür. */
function resumeEntering() {
  if (!entering || state.auth.status === 'loading') return;
  const { raw, mode } = entering; entering = null;
  enterGame(raw, mode);
}
/** Sayfadaki her oyun bağlantısı buradan geçer; oturum açıksa tarayıcı bağlantıyı olduğu gibi açar. */
function wireGameLinks() {
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="/games/"]');
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const target = gameTarget(a.href);
    if (!target || (state.auth.status === 'ready' && !isDown(target.game))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (a.closest('.drawer')) { closeDrawer(); setTimeout(() => enterGame(a.href), 60); } else enterGame(a.href);
  }, true);
}

const isReady = () => state.auth.status === 'ready' && !!state.profile;

function greeting() {
  const hr = Number(new Intl.DateTimeFormat('tr-TR', { hour: 'numeric', hour12: false, timeZone: 'Europe/Istanbul' }).format(new Date()));
  if (hr >= 5 && hr < 11) return 'Günaydın';
  if (hr >= 11 && hr < 17) return 'İyi günler';
  if (hr >= 17 && hr < 22) return 'İyi akşamlar';
  return 'İyi geceler';
}

/* ---------------- Üst çubuk ---------------- */
function renderTop() {
  const box = qs('#topActions');
  const s = state.auth.status;
  if (s === 'loading') return;
  qs('#topbar').classList.toggle('has-user', isReady());
  renderTabCta();
  if (!isReady()) {
    top.uid = '';
    box.replaceChildren(...(s === 'needsProfile'
      ? [h('button', { class: 'hbtn hbtn-lime', type: 'button', on: { click: () => openUsernameSetup() } }, icon('user-add'), h('span', {}, 'Profili Tamamla'))]
      : s === 'banned'
        ? [h('button', { class: 'hbtn hbtn-light', type: 'button', on: { click: () => openBanned() } }, icon('lock'), h('span', {}, 'Hesap askıda'))]
        : [
          h('button', { class: 'hbtn hbtn-light', type: 'button', on: { click: () => openAuth('login') } }, icon('user-lock'), h('span', {}, 'Giriş')),
          h('button', { class: 'hbtn hbtn-lime', type: 'button', on: { click: () => openAuth('register') } }, icon('user-add'), h('span', {}, 'Kayıt Ol'))
        ]));
    renderDots();
    return;
  }
  if (top.uid !== state.profile.uid || !box.contains(top.me)) buildTop(box);
  paintTop();
  renderDots();
}

/** Hesap menüsü: açıldığı andaki güncel bilgilerle kurulur. */
function accountMenu() {
  const p = state.profile;
  return [
    { node: h('div', { class: 'menu-profile' },
      h('div', { class: 'menu-profile-top' }, avatar({ avatar: p.avatar, frame: p.frame, size: 48 }), h('div', {}, h('div', { class: 'menu-profile-name' }, p.username), h('div', { class: 'menu-profile-sub' }, `Seviye ${p.level} (${p.tier})`))),
      h('div', { class: 'meter', style: { '--pct': `${p.progress.progressPct}%` } }, h('span')),
      h('div', { class: 'menu-profile-sub' }, p.progress.isMax ? 'En yüksek seviye' : `Sonraki seviyeye ${fmtNum(p.progress.remainingForNext)} MC`)) },
    'sep',
    { icon: 'user', label: 'Profilim', onClick: () => openProfile() },
    { icon: 'dices', label: 'Günlük çark', badge: state.wheel?.available ? 'Hazır' : '', onClick: () => doWheel() },
    { icon: 'ticket', label: 'Promosyon kodu', onClick: () => goPromo() },
    { icon: 'users', label: 'Sosyal Merkez', badge: state.unread.dm ? String(state.unread.dm) : '', onClick: () => openSocial() },
    { icon: 'headset', label: 'Destek', badge: state.unread.support ? 'Yanıt' : '', onClick: () => openSupport() },
    { icon: 'palette', label: 'Görünüm ve ayarlar', onClick: () => openProfile('settings') },
    install.available ? { icon: 'smartphone', label: 'Uygulamayı yükle', onClick: () => install.prompt() } : null,
    'sep',
    { icon: 'log-out', label: 'Çıkış yap', danger: true, onClick: () => doLogout() }
  ];
}

/** Oturum açık üst çubuğun parçaları: her olayda yeniden kurulmaz ki bakiye sayacı ve açık menü yarıda kesilmesin. */
const top = { uid: '' };
function buildTop(box) {
  const p = state.profile;
  top.uid = p.uid; top.face = ''; top.unread = 0;
  top.amt = h('span', { class: 'wallet-amt', id: 'walletAmt', data: { value: String(p.balance) } }, fmtNum(p.balance));
  top.wallet = h('button', { class: 'wallet', type: 'button', 'data-tip': 'Bakiye geçmişi', on: { click: () => openProfile('history') } }, icon('chip'), top.amt, h('span', { class: 'wallet-cur' }, 'MC'));
  top.dot = h('span', { class: 'dot', hidden: true });
  top.bell = h('button', { class: 'icon-btn hdr-bell', type: 'button', 'data-tip': 'Bildirimler', on: { click: () => openNotifications() } }, icon('bell'), top.dot);
  top.avatar = h('span', { class: 'me-av' });
  top.name = h('span', { class: 'me-name' }); top.level = h('span', { class: 'me-level' });
  top.me = h('button', { class: 'me-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Hesap menüsü', on: { click: () => openMenu(top.me, accountMenu()) } }, top.avatar, h('span', { class: 'me-meta' }, top.name, top.level));
  box.replaceChildren(top.wallet, top.bell, top.me);
}
function paintTop() {
  const p = state.profile;
  const face = `${p.avatar}|${p.frame}`;
  if (top.face !== face) { top.face = face; top.avatar.replaceChildren(avatar({ avatar: p.avatar, frame: p.frame, size: 38 })); }
  top.avatar.style.setProperty('--pct', String(p.progress.progressPct));
  top.name.textContent = p.username;
  top.level.textContent = `Seviye ${p.level}`;
  top.wallet.setAttribute('aria-label', `Bakiye: ${fmtNum(p.balance)} MC`);
  const n = state.unread.notifications || 0;
  top.bell.setAttribute('aria-label', `Bildirimler${n ? ` (${n} okunmamış)` : ''}`);
  top.dot.hidden = !n;
  top.dot.textContent = n > 9 ? '9+' : String(n);
  if (n > top.unread) { top.bell.classList.remove('is-ring'); void top.bell.offsetWidth; top.bell.classList.add('is-ring'); }
  top.unread = n;
}

async function doLogout() {
  try {
    await auth.logout();
    toast({ title: 'Çıkış yapıldı', tone: 'ok' });
  } catch (error) { toastError(error, 'Çıkış yapılamadı'); }
}

/** Ortadaki yükseltilmiş limon düğme: misafire "Giriş Yap!", oyuncuya "Oyna!". */
function renderTabCta() {
  const b = qs('#tabCta');
  if (!b) return;
  const s = state.auth.status;
  const [ic, label, action] = s === 'ready' ? ['play-f', 'Oyna!', 'play'] : s === 'needsProfile' ? ['user-add', 'Profil', 'setup'] : s === 'banned' ? ['lock', 'Askıda', 'login'] : ['user-lock', 'Giriş Yap!', 'login'];
  b.dataset.action = action;
  b.replaceChildren(icon(ic), h('span', {}, label));
}

/** Alt sekme, haplar ve kartlardaki küçük bildirim noktaları. */
function renderDots() {
  const ready = isReady();
  const show = {
    social: ready && (state.unread.dm || 0) > 0,
    notifications: ready && (state.unread.notifications || 0) > 0,
    support: ready && !!state.unread.support,
    rewards: ready && !!state.config?.wheel?.enabled && !!state.wheel?.available
  };
  for (const dot of qsa('[data-dot]')) dot.hidden = !show[dot.dataset.dot];
}

function bumpWallet() {
  if (state.profile && top.uid === state.profile.uid) updateWallet(top.amt, top.wallet, state.profile.balance);
}

/* ---------------- Kaydırmalı afiş ---------------- */
let myWeekly = null;
function renderPromo() {
  const cfg = state.config;
  const r = cfg?.rewards || {};
  const s = state.auth.status;
  const slide = qs('#slideMain');
  const kicker = qs('#slideMainKicker');
  const big = qs('#slideMainBig');
  const text = qs('#slideMainText');
  const cta = qs('#slideMainCta');
  slide.querySelector('.slide-meter')?.remove();
  if (isReady()) {
    const p = state.profile;
    slide.classList.add('is-personal');
    kicker.textContent = greeting();
    big.textContent = p.username;
    text.textContent = p.progress.isMax ? `Seviye ${p.level} · zirvedesin` : `Seviye ${dative(p.level + 1)} ${fmtNum(p.progress.remainingForNext)} MC kaldı`;
    text.after(h('span', { class: 'meter slide-meter', style: { '--pct': `${p.progress.progressPct}%` } }, h('span')));
    cta.textContent = 'Profilim';
    cta.dataset.action = 'profile';
  } else {
    slide.classList.remove('is-personal');
    kicker.textContent = 'Hoş geldin ödülü';
    big.textContent = `${fmtNum(r.signup ?? 1000)} MC`;
    text.textContent = s === 'needsProfile' ? 'Profilini tamamla, ödülünü al' : 'Ücretsiz hesap aç, hemen oyna';
    cta.textContent = s === 'needsProfile' ? 'Profili Tamamla' : 'Kayıt Ol';
    cta.dataset.action = s === 'needsProfile' ? 'setup' : 'register';
  }
  // Günlük çark
  const segs = cfg?.wheel?.segments || [];
  const max = segs.length ? Math.max(...segs.map((x) => x.amount)) : 0;
  const off = !!cfg && !cfg.wheel?.enabled;
  qs('#slideWheelBig').textContent = max ? `${fmtNum(max)} MC` : 'Her gün';
  qs('#slideWheelText').textContent = wheelLine(off);
  const wCta = qs('#slideWheelCta');
  wCta.disabled = off;
  wCta.textContent = off ? 'Şu an kapalı' : isReady() && state.wheel && !state.wheel.available ? 'Yarın tekrar' : 'Çarkı Çevir';
  // Canlı Crash: yöneticinin belirlediği en yüksek çarpan
  const maxMult = cfg?.games?.crash?.maxMultiplier;
  if (maxMult) for (const el of qsa('[data-maxmult]')) el.textContent = `${String(maxMult).replace('.', ',')}x`;
  // Haftalık yarış
  const prizes = r.weekly?.prizes || [2500, 1500, 500];
  const weeklyOff = r.weekly?.enabled === false;
  qs('#slideWeeklyBig').textContent = weeklyOff ? 'Ara verildi' : `${fmtNum(prizes.reduce((a, b) => a + (Number(b) || 0), 0))} MC`;
  const weeklyText = qs('.slide-weekly .slide-text');
  if (weeklyText) weeklyText.textContent = weeklyOff ? 'Yarış yeniden açılınca burada görünür' : myWeekly ? `Bu hafta ${myWeekly.rank}. sıradasın, ödül ilk üçe` : 'İlk üçe ödül, her bahis sayılır';
}

/** Yönetim panelinden değiştirilen karşılama metni ve iletişim bağlantıları. */
function renderSiteInfo() {
  const home = state.config?.home;
  if (!home) return;
  const title = qs('#heroTitle');
  const text = qs('#heroText');
  if (title && home.heroTitle) title.textContent = home.heroTitle;
  if (text) { text.textContent = home.heroText || ''; text.hidden = !home.heroText; }
  const c = home.contact || {};
  const href = { telegram: c.telegram, instagram: c.instagram, tiktok: c.tiktok, email: c.email ? `mailto:${c.email}` : '' };
  for (const a of qsa('[data-contact]')) {
    const url = href[a.dataset.contact];
    const box = a.closest('li') || a;
    box.hidden = !url; // panelde boş bırakılan kanal sitede gösterilmez
    if (!url) continue;
    a.href = url;
    if (a.dataset.contact === 'email') { a.title = c.email; if (a.classList.contains('soc')) a.setAttribute('aria-label', `E-posta: ${c.email}`); }
  }
}

function wheelLine(off) {
  if (off) return 'Çark geçici olarak kapalı';
  const w = state.wheel;
  if (isReady() && w && !w.available) return w.nextResetAt ? `Yeni hakkın ${countdown(w.nextResetAt - Date.now())} sonra` : 'Yarın yeni hak';
  if (isReady() && w?.available) return 'Bugünkü hakkın hazır, hemen çevir';
  return 'kazanma şansı, her gün ücretsiz';
}

function initPromo() {
  const track = qs('#promoTrack');
  const slides = qsa('.slide', track);
  const dotsBox = qs('#promoDots');
  if (!track || !slides.length) return;
  const step = () => (slides[1] ? slides[1].offsetLeft - slides[0].offsetLeft : track.clientWidth) || 1;
  const perView = () => Math.max(1, Math.round(track.clientWidth / step()));
  const pages = () => Math.max(1, slides.length - perView() + 1);
  let idx = 0; let timer = 0; let holdUntil = 0;
  const paintDots = () => {
    const n = pages();
    if (dotsBox.childElementCount !== n) dotsBox.replaceChildren(...Array.from({ length: n }, () => h('span', { class: 'promo-dot' })));
    [...dotsBox.children].forEach((d, i) => d.classList.toggle('is-active', i === Math.min(idx, n - 1)));
  };
  let raf = 0;
  track.addEventListener('scroll', () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { idx = Math.round(track.scrollLeft / step()); paintDots(); });
  }, { passive: true });
  const go = (i) => { track.scrollTo({ left: i * step(), behavior: prefersReducedMotion() ? 'auto' : 'smooth' }); };
  const hold = (ms = 7000) => { holdUntil = Date.now() + ms; };
  for (const ev of ['pointerdown', 'touchstart', 'focusin', 'wheel']) track.addEventListener(ev, () => hold(), { passive: true });
  track.addEventListener('pointerenter', () => hold(60000));
  track.addEventListener('pointerleave', () => hold(2500));
  const tick = () => {
    if (prefersReducedMotion() || document.hidden || Date.now() < holdUntil || document.body.dataset.view !== 'home') return;
    if (document.documentElement.classList.contains('is-locked')) return;
    go(idx + 1 >= pages() ? 0 : idx + 1);
  };
  timer = setInterval(tick, 5200);
  window.addEventListener('resize', () => { paintDots(); }, { passive: true });
  paintDots();
  return () => clearInterval(timer);
}

/* ---------------- Arama ---------------- */
const SEARCH_ITEMS = [
  { t: 'Crash', c: 'crash', s: 'Canlı çarpan oyunu', k: 'crash roket carpan canli tur', ic: 'rocket', go: '/games/crash/' },
  { t: 'Satranç', c: 'chess', s: 'Bota ya da oyuncuya karşı', k: 'satranc chess bot masa', ic: 'chess-knight', go: '/games/chess/' },
  { t: 'Pişti', c: 'pisti', s: 'Klasik 52 kart', k: 'pisti kart iskambil masa', ic: 'suit-spade', go: '/games/pisti/' },
  { t: 'Tüm Oyunlar', c: 'social', s: 'Masalar ve bahis aralıkları', k: 'oyunlar oyun masalar', ic: 'gamepad-f', go: '#oyunlar' },
  { t: 'Günlük Çark', c: 'wheel', s: 'Her gün ücretsiz çevir', k: 'cark gunluk odul bonus ucretsiz', ic: 'dices', act: 'wheel' },
  { t: 'Haftalık Yarış', c: 'weekly', s: 'İlk üçe ödül', k: 'haftalik yaris odul', ic: 'trophy', act: 'weekly' },
  { t: 'Promosyon Kodu', c: 'promo', s: 'Kodunu kullan', k: 'promosyon kod kupon bonus', ic: 'ticket', act: 'promo' },
  { t: 'Ödüller', c: 'promo', s: 'Çark, yarış ve kodlar', k: 'oduller odul bonus', ic: 'gift-f', go: '#oduller' },
  { t: 'Sıralama', c: 'weekly', s: 'En iyi oyuncular', k: 'siralama lider tablo seviye bakiye', ic: 'medal', go: '#siralama' },
  { t: 'Canlı Akış', c: 'support', s: 'Masalarda şimdi', k: 'canli akis kazanc son', ic: 'activity', go: '#canli' },
  { t: 'Sosyal Merkez', c: 'social', s: 'Arkadaşlar ve mesajlar', k: 'sosyal arkadas mesaj sohbet dm', ic: 'users', act: 'social' },
  { t: 'Bildirimler', c: 'crash', s: 'Son gelişmeler', k: 'bildirim zil', ic: 'bell', act: 'notifications' },
  { t: 'Profil ve Ayarlar', c: 'wheel', s: 'Avatar, tema, güvenlik', k: 'profil ayar tema avatar cerceve sifre hesap', ic: 'user', act: 'profile' },
  { t: 'Canlı Destek', c: 'support', s: 'Talep oluştur, yanıt al', k: 'destek yardim iletisim sorun canli', ic: 'headset', act: 'support' },
  { t: 'Uygulamayı Yükle', c: 'pisti', s: 'Ana ekrana ekle', k: 'uygulama yukle indir ana ekran', ic: 'smartphone', feat: 'app' },
  { t: 'Kullanım Koşulları', c: 'chess', s: 'Kurallar ve şartlar', k: 'kullanim kosullari sartlar kurallar yasal', ic: 'list', go: '/legal/kullanim-kosullari.html' },
  { t: 'Gizlilik ve KVKK', c: 'chess', s: 'Kişisel verilerin', k: 'gizlilik kvkk kisisel veri cerez', ic: 'shield', go: '/legal/gizlilik.html' },
  { t: 'Sorumlu Oyun', c: 'pisti', s: 'Mola ve sınırlar', k: 'sorumlu oyun limit mola', ic: 'shield-check', go: '/legal/sorumlu-oyun.html' }
];
const norm = (v) => String(v || '').toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').normalize('NFD').replace(/[̀-ͯ]/g, '');
for (const it of SEARCH_ITEMS) it.hay = norm(`${it.t} ${it.s} ${it.k}`);

function runItem(it) {
  if (it.act) return runAction(it.act);
  if (it.feat) return runFeat(it.feat);
  if (it.go.startsWith('#')) { location.hash = it.go.slice(1); return null; }
  if (gameTarget(it.go)) { enterGame(it.go); return null; }
  location.href = it.go;
  return null;
}

function wireSearch() {
  const input = qs('#searchInput');
  const box = qs('#searchResults');
  const clearBtn = qs('#searchClear');
  let results = []; let active = 0;
  const close = () => { box.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const paint = () => {
    const q = norm(input.value).trim();
    clearBtn.hidden = !input.value;
    if (!q) { close(); return; }
    const words = q.split(/\s+/);
    results = SEARCH_ITEMS
      .filter((it) => words.every((w) => it.hay.includes(w)))
      .map((it) => ({ it, score: (norm(it.t).startsWith(words[0]) ? 0 : 1) + (norm(it.t).includes(words[0]) ? 0 : 1) }))
      .sort((a, b) => a.score - b.score)
      .slice(0, 8)
      .map((x) => x.it);
    active = 0;
    box.replaceChildren(...(results.length
      ? results.map((it, i) => h('button', { class: `sres ${i === active ? 'is-active' : ''}`, type: 'button', role: 'option', 'aria-selected': String(i === active), on: { click: () => pick(it), mouseenter: () => setActive(i) } },
        h('span', { class: 'sres-ico', data: { tone: it.c } }, icon(it.ic)),
        h('span', { class: 'sres-text' }, h('strong', {}, it.t), h('span', {}, it.s))))
      : [h('div', { class: 'sres-empty' }, `"${input.value.trim()}" için sonuç yok. Oyun ya da bölüm adı yaz.`)]));
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const setActive = (i) => {
    active = i;
    qsa('.sres', box).forEach((el, j) => { el.classList.toggle('is-active', j === i); el.setAttribute('aria-selected', String(j === i)); });
  };
  const pick = (it) => { input.value = ''; clearBtn.hidden = true; close(); input.blur(); runItem(it); };
  input.addEventListener('input', paint);
  input.addEventListener('focus', () => { if (input.value) paint(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && results.length) { e.preventDefault(); setActive((active + 1) % results.length); }
    else if (e.key === 'ArrowUp' && results.length) { e.preventDefault(); setActive((active - 1 + results.length) % results.length); }
    else if (e.key === 'Enter') { e.preventDefault(); if (results[active]) pick(results[active]); }
    else if (e.key === 'Escape') { input.value = ''; clearBtn.hidden = true; close(); }
  });
  clearBtn.addEventListener('click', () => { input.value = ''; clearBtn.hidden = true; close(); input.focus(); });
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#search')) close(); });
}

/* ---------------- Filtreler ve oyun kartları ---------------- */
function wireFilters() {
  const btns = qsa('#filters .filter');
  for (const b of btns) {
    b.addEventListener('click', () => {
      for (const x of btns) x.setAttribute('aria-selected', String(x === b));
      const f = b.dataset.filter;
      for (const li of qsa('#gcards > li')) li.hidden = !(f === 'all' || li.dataset.kind === f);
      layoutCards();
      if (prefersReducedMotion()) return;
      qsa('#gcards > li:not([hidden])').forEach((li, i) => li.animate([{ opacity: 0, transform: 'translateY(14px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: i * 60, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'backwards' }));
    });
  }
}

/** İlk görünen kart büyük durur; kart sayısı değişince yerleşim boşluk bırakmaz. */
function layoutCards() {
  const list = qs('#gcards');
  const shown = qsa(':scope > li:not([hidden])', list);
  list.dataset.count = String(shown.length);
  qsa(':scope > li', list).forEach((li) => li.classList.toggle('is-lead', li === shown[0]));
}

const isDown = (g) => { const gc = state.config?.games?.[g]; return !!gc && (!gc.enabled || !!state.config?.maintenance?.games?.[g]); };

function renderGameCards() {
  const cfg = state.config;
  if (!cfg) return;
  const order = cfg.home?.gameOrder || ['crash', 'chess', 'pisti'];
  const list = qs('#gcards');
  for (const g of order) { const li = qs(`[data-game-card="${g}"]`, list); if (li) list.append(li); }
  layoutCards();
  for (const li of qsa('[data-game-card]', list)) {
    const g = li.dataset.gameCard;
    const extra = qs('[data-badge-extra]', li);
    const text = (cfg.home?.gameBadges?.[g] || '').toLocaleUpperCase('tr-TR');
    const down = isDown(g);
    // Yönetici rozeti karttaki sabit rozetle aynıysa (ör. "CANLI") ikinci kez gösterme
    const own = qsa('.bdg:not([data-badge-extra])', li);
    const fixed = own.map((b) => b.textContent.trim().toLocaleUpperCase('tr-TR'));
    for (const b of own) b.hidden = down; // bakımdaki oyunda "CANLI" yazmasın
    const show = down || (!!text && !fixed.includes(text));
    extra.hidden = !show;
    extra.textContent = down ? 'BAKIMDA' : text;
    extra.className = `bdg ${down ? 'bdg-gray' : 'bdg-blue'}`;
  }
}

function renderLiveFacts(live) {
  if (live && Number.isFinite(live.online)) {
    setOnline(live.online);
    const chip = qs('#homeOnline'); // "Oyunlar" başlığındaki çevrimiçi rozeti (kimse yoksa gizli)
    if (chip) { chip.hidden = live.online <= 0; animateNumber(qs('b', chip), live.online); }
  }
  if (!live?.games) return;
  renderQuick();
  for (const g of ['crash', 'chess', 'pisti']) {
    const el = qs(`#gcards [data-game-card="${g}"] [data-count]`);
    const d = live.games[g];
    if (!el) continue;
    const n = Number(d?.players) || 0;
    el.hidden = n <= 0; // boş masada "0" yerine sayaç gizlenir
    qs('b', el).textContent = fmtNum(n);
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

/** Bakımdaki oyunların hap, kart ve kısayollarını soluklaştırır. */
function renderQuick() {
  if (!state.config) return;
  for (const el of qsa('[data-quick]')) el.classList.toggle('is-down', isDown(el.dataset.quick));
}

/* ---------------- Oyunlar ekranı ---------------- */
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
    const down = isDown(g);
    badge.hidden = !(text || down);
    badge.textContent = down ? 'Bakımda' : text;
    badge.className = `chip ${down ? 'chip-red' : 'chip-gold'}`;
    const cta = qs('[data-cta]', card);
    cta.textContent = down ? 'Şu an kapalı' : state.auth.status === 'ready' ? (g === 'crash' ? 'Tura katıl' : 'Lobiye gir') : 'Giriş yap ve oyna';
    cta.classList.toggle('btn-gold', !down);
    cta.classList.toggle('btn-line', down);
    cta.setAttribute('aria-disabled', down ? 'true' : 'false');
  }
  renderGameCards();
}

/* ---------------- Ödüller ---------------- */
let weeklyResetsAt = 0;
function renderRewards() {
  const cfg = state.config;
  const ready = isReady();
  renderMiniWheel();
  const wBtn = qs('#wheelBtn');
  const wText = qs('#wheelText');
  const segs = cfg?.wheel?.segments || [];
  const range = segs.length ? `${fmtNum(Math.min(...segs.map((s) => s.amount)))} ile ${fmtNum(Math.max(...segs.map((s) => s.amount)))} MC arası.` : '';
  qs('#rewardWeekly').classList.toggle('is-off', cfg?.rewards?.weekly?.enabled === false);
  if (cfg && !cfg.wheel?.enabled) { wBtn.disabled = true; wBtn.textContent = 'Şu an kapalı'; wText.textContent = 'Günlük çark geçici olarak kapalı.'; }
  else if (!ready) { wBtn.disabled = false; wBtn.textContent = 'Giriş yap ve çevir'; wText.textContent = `Her gün 00:00'da yenilenir. ${range}`; }
  else if (state.wheel?.available) { wBtn.disabled = false; wBtn.textContent = 'Çarkı çevir'; wText.textContent = `Bugünkü hakkın hazır. ${range}`; }
  else { wBtn.disabled = true; wBtn.textContent = 'Yarın tekrar'; wText.textContent = state.wheel?.spunToday ? `Bugün ${fmtNum(state.wheel.lastPrize)} MC kazandın. Yeni hak ${countdown((state.wheel.nextResetAt || 0) - Date.now())} sonra.` : 'Yarın tekrar gel.'; }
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
  const prizes = r.weekly?.prizes || [2500, 1500, 500];
  for (const step of qsa('.podium-step')) { const rank = Number(step.dataset.rank); qs('.podium-prize', step).textContent = fmtNum(prizes[rank - 1]); }
  renderPromo();
}

let weeklyBusy = false;
async function loadWeekly() {
  if (weeklyBusy) return;
  weeklyBusy = true;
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
      const block = qs(`.art-step[data-step="${rank}"]`);
      block?.querySelector('.av')?.remove();
      if (row) block?.prepend(avatar({ avatar: row.avatar, frame: row.frame, size: 34 }));
    }
    const me = state.profile && top.find((x) => x.uid === state.profile.uid);
    myWeekly = me || null;
    renderPromo();
    qs('#weeklyMe').textContent = state.config?.rewards?.weekly?.enabled === false ? 'Haftalık yarışa kısa bir ara verildi.' : me ? `Bu hafta ${me.rank}. sıradasın (${fmtNum(me.value)} MC).` : state.profile ? 'Bu hafta henüz sıralamada değilsin. Her bahis sayılır.' : 'Sıralamaya girmek için oyna.';
  } catch (_) { /* sessiz: bir sonraki yenilemede tekrar denenir */ } finally { weeklyBusy = false; }
}

function tickCountdowns() {
  const c = qs('#weeklyCountdown');
  if (c && weeklyResetsAt) {
    if (Date.now() >= weeklyResetsAt) { weeklyResetsAt = 0; c.textContent = 'Ödüller dağıtılıyor'; setTimeout(loadWeekly, 5000); } else c.textContent = `Bitişe ${countdown(weeklyResetsAt - Date.now())}`;
  }
  const w = state.wheel;
  if (w && !w.available && w.nextResetAt) {
    if (Date.now() >= w.nextResetAt) { w.available = true; renderRewards(); renderTop(); renderDots(); }
    else if (isReady()) qs('#slideWheelText').textContent = wheelLine(false);
  }
}

async function doWheel() {
  if (state.config && !state.config.wheel?.enabled) { toast({ title: 'Günlük çark şu an kapalı', body: 'Yeniden açıldığında burada görünür.' }); return; }
  if (!requireLogin('login', doWheel)) return;
  openWheel(() => { renderRewards(); renderTop(); }, { onVerify: () => openProfile('overview'), onUsed: () => refreshProfile({ fresh: true }) });
}

function goPromo() {
  location.hash = 'oduller';
  setTimeout(() => qs('#promoInput')?.focus({ preventScroll: false }), 350);
}

function wirePromo() {
  const form = qs('#promoForm');
  const input = qs('#promoInput');
  const hint = qs('#promoHint');
  const btn = qs('#promoBtn');
  input.addEventListener('input', () => { input.value = input.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''); hint.className = 'field-hint'; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!requireLogin('login', () => { location.hash = 'oduller'; form.requestSubmit(); })) return;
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
let boardSeq = 0;
const BOARD_LEAD = {
  level: 'Seviye, oyunlarda harcanan toplam MC ile yükselir.',
  weekly: 'Bu hafta en çok MC harcayan oyuncular. İlk üçe haftalık ödül verilir.',
  balance: 'En yüksek MC bakiyesine sahip oyuncular.'
};
async function loadBoard(tab = boardTab) {
  const changed = tab !== boardTab;
  const seq = ++boardSeq; // hızlı sekme değişiminde eski yanıt yeni listeyi ezmesin
  boardTab = tab;
  qsa('#boardTabs .tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  qs('#boardLead').textContent = BOARD_LEAD[tab];
  const list = qs('#boardList');
  if (changed) list.classList.add('is-loading');
  try {
    const r = await api.get(`/api/public/leaderboard?tab=${tab}`, { auth: false });
    if (seq !== boardSeq) return;
    list.classList.remove('is-loading');
    const podium = r.items.length >= 3;
    paintBoardTop(podium ? r.items.slice(0, 3) : [], tab);
    qs('#board').hidden = r.items.length === 3; // ilk üçten başka oyuncu yoksa boş kutu kalmasın
    if (!r.items.length) { list.replaceChildren(h('li', { class: 'empty' }, icon('trophy'), h('span', {}, 'Henüz sıralama oluşmadı. İlk sen ol!'))); return; }
    list.replaceChildren(...r.items.slice(podium ? 3 : 0).map((row) => {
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
  } catch (error) {
    if (seq !== boardSeq) return;
    list.classList.remove('is-loading');
    paintBoardTop([], tab);
    qs('#board').hidden = false;
    list.replaceChildren(h('li', {}, errorState(error, () => loadBoard(tab))));
  }
}

const playerCard = (uid) => openPlayerCard(uid);

/** Sıralamanın ilk üçü kürsüde: ikinci solda, birinci ortada, üçüncü sağda. */
let topKey = '';
function paintBoardTop(rows, tab) {
  const box = qs('#boardTop');
  box.hidden = !rows.length;
  const key = JSON.stringify([tab, state.profile?.uid, rows.map((r) => [r.uid, r.value, r.avatar, r.frame, r.username])]);
  if (key === topKey) return; // aynı ilk üç: açılış hareketi tekrarlanmaz
  topKey = key;
  box.replaceChildren(...rows.map((row) => h('li', { class: `btop is-${row.rank} ${state.profile?.uid === row.uid ? 'is-me' : ''}`.trim() },
    h('button', { class: 'btop-hit', type: 'button', 'aria-label': `${row.rank}. ${row.username}, oyuncu kartı`, on: { click: () => playerCard(row.uid) } },
      h('span', { class: 'btop-av' }, row.rank === 1 ? icon('crown', 'btop-crown') : null, avatar({ avatar: row.avatar, frame: row.frame, size: row.rank === 1 ? 84 : 64 })),
      h('strong', { class: 'btop-name' }, row.username),
      h('span', { class: 'btop-value' }, tab === 'level' ? `Seviye ${row.value}` : `${fmtNum(row.value)} MC`),
      h('span', { class: 'btop-step', 'aria-hidden': 'true' }, row.rank)))));
}

/* ---------------- Göz At sayfası ---------------- */
function openBrowse() {
  const go = (fn) => () => { closeDrawer(); setTimeout(fn, 60); };
  const nav = (hash) => go(() => { location.hash = hash; });
  const tile = (tone, ic, label, fn, dot = false) => h('button', { class: 'cat', type: 'button', data: { tone }, on: { click: fn } }, h('span', { class: `cat-ico i3-${ic}` }), h('span', { class: 'cat-name' }, label), dot ? h('b', { class: 'cat-dot' }) : null);
  const link = (tone, ic, label, href) => h('a', { class: 'cat', href, data: { tone }, on: { click: () => closeDrawer() } }, h('span', { class: `cat-ico i3-${ic}` }), h('span', { class: 'cat-name' }, label));
  const row = (ic, label, fn, extra = null, cls = '') => h('button', { class: `browse-row ${cls}`.trim(), type: 'button', on: { click: fn } }, icon(ic), h('span', {}, label), extra);
  const ready = isReady();
  const p = state.profile;
  const unreadN = state.unread.notifications || 0;
  const head = ready
    ? h('button', { class: 'browse-me', type: 'button', on: { click: go(() => openProfile()) } },
      avatar({ avatar: p.avatar, frame: p.frame, size: 48 }),
      h('div', {}, h('strong', {}, p.username), h('span', {}, `Seviye ${p.level} · ${p.tier}`), h('div', { class: 'meter', style: { '--pct': `${p.progress.progressPct}%` } }, h('span'))),
      h('span', { class: 'mc' }, fmtNum(p.balance)))
    : state.auth.status === 'needsProfile'
      ? h('button', { class: 'btn btn-gold btn-block', type: 'button', on: { click: go(() => openUsernameSetup()) } }, icon('user-add'), 'Profilini Tamamla')
      : h('div', { class: 'browse-auth' },
        h('button', { class: 'btn btn-light', type: 'button', on: { click: go(() => openAuth('login')) } }, icon('user-lock'), 'Giriş Yap'),
        h('button', { class: 'btn btn-gold', type: 'button', on: { click: go(() => openAuth('register')) } }, icon('user-add'), 'Kayıt Ol'));
  const content = h('div', { class: 'browse' },
    head,
    h('div', { class: 'browse-cats' },
      tile('board', 'house', 'Ana Sayfa', nav('')),
      tile('wheel', 'pad', 'Oyunlar', nav('oyunlar')),
      link('crash', 'rocket', 'Crash', '/games/crash/'),
      link('chess', 'knight', 'Satranç', '/games/chess/'),
      link('pisti', 'cards', 'Pişti', '/games/pisti/'),
      tile('promo', 'gift', 'Ödüller', nav('oduller'), ready && !!state.wheel?.available && !!state.config?.wheel?.enabled),
      tile('weekly', 'podium', 'Sıralama', nav('siralama')),
      tile('crash', 'live', 'Canlı Akış', nav('canli')),
      tile('social', 'chat', 'Sosyal Merkez', go(() => openSocial()), ready && (state.unread.dm || 0) > 0)),
    h('div', { class: 'browse-list' },
      row('dices', 'Günlük Çark', go(() => doWheel()), ready && state.wheel?.available ? h('span', { class: 'chip chip-gold' }, 'Hazır') : null),
      row('trophy', 'Haftalık Yarış', go(() => openWeekly())),
      row('ticket', 'Promosyon Kodu', go(() => goPromo())),
      ready ? row('bell', 'Bildirimler', go(() => runAction('notifications')), unreadN ? h('span', { class: 'chip chip-red' }, String(unreadN)) : null) : null,
      ready ? row('palette', 'Profil ve Ayarlar', go(() => runAction('profile'))) : null,
      row('headset', 'Canlı Destek', go(() => runAction('support')), state.unread.support ? h('span', { class: 'chip chip-gold' }, 'Yanıt') : null),
      install.standalone ? null : row('smartphone', 'Uygulamayı Yükle', go(() => runFeat('app'))),
      ready ? row('log-out', 'Çıkış Yap', go(() => doLogout()), null, 'is-danger') : null),
    h('nav', { class: 'browse-legal', 'aria-label': 'Yasal' },
      h('a', { href: '/legal/kullanim-kosullari.html' }, 'Kullanım koşulları'),
      h('a', { href: '/legal/gizlilik.html' }, 'Gizlilik ve KVKK'),
      h('a', { href: '/legal/sorumlu-oyun.html' }, 'Sorumlu oyun')));
  openDrawer({ title: 'Göz At', content, className: 'browse-sheet' });
}

/* ---------------- Güvence kutucukları ---------------- */
const FEATS = {
  fair: { title: 'Adil oyun', items: [
    ['shield-check', 'Tüm sonuçlar sunucuda hesaplanır; tarayıcıdan müdahale edilemez.'],
    ['server', 'Crash çarpanları ve kart dağıtımı güvenli rastgele sayı üreteciyle belirlenir.'],
    ['trophy', 'Sıralama ve haftalık yarış herkese açıktır.']] },
  instant: { title: 'Anında MC', items: [
    ['bolt-f', 'Kazancın tur ya da maç biter bitmez bakiyene eklenir.'],
    ['gift-f', 'Kayıt, e-posta onayı, günlük çark ve promosyon kodlarıyla ücretsiz MC kazanırsın.'],
    ['trending-up', 'Her bahis seviyeni ve haftalık sıranı yükseltir.']] },
  free: { title: 'Gerçek para yok', items: [
    ['banknote', 'MC yalnızca oyun içi sanal puandır; satın alınamaz, nakde çevrilemez ve devredilemez.'],
    ['shield', 'Ödeme ya da kart bilgisi hiçbir zaman istenmez.'],
    ['heart', 'Eğlenmek için oyna; uzun oturumlarda mola vermeyi unutma.']] }
};
function runFeat(kind) {
  if (kind === 'app') {
    if (install.standalone) { toast({ title: 'PlayMatrix zaten uygulama olarak açık', tone: 'ok' }); return; }
    if (install.available) { install.prompt(); return; }
    openModal({
      title: 'Uygulamayı yükle',
      content: h('ul', { class: 'info-list' },
        h('li', {}, icon('smartphone'), h('span', {}, 'Tarayıcının menüsünü aç ve "Ana ekrana ekle" ya da "Uygulamayı yükle" seçeneğine dokun.')),
        h('li', {}, icon('zap'), h('span', {}, 'PlayMatrix tam ekran açılır; tek dokunuşla masaya dönersin.'))),
      actions: [{ label: 'Anladım', variant: 'btn-gold', value: true }]
    });
    return;
  }
  const f = FEATS[kind];
  if (!f) return;
  openModal({ title: f.title, content: h('ul', { class: 'info-list' }, f.items.map(([ic, t]) => h('li', {}, icon(ic), h('span', {}, t)))), actions: [{ label: 'Anladım', variant: 'btn-gold', value: true }] });
}

/* ---------------- Alt bilgi ---------------- */
function wireFooter() {
  const mq = matchMedia('(min-width: 1024px)');
  const accs = qsa('#footAcc details');
  const sync = () => { for (const d of accs) d.open = mq.matches; };
  sync();
  mq.addEventListener('change', sync);
  for (const d of accs) d.querySelector('summary').addEventListener('click', (e) => { if (mq.matches) e.preventDefault(); });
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
  if (panel === 'login' || panel === 'register') {
    // Misafirin açtığı oyun ya da davet bağlantısı (next): girişten sonra aynı masaya dönülür
    const next = gameTarget(q.get('next')); setParam('next', null);
    if (next) enterGame(next.href, panel);
    else if (!isReady() && !qs('.auth-sheet')) openAuth(panel);
    return;
  }
  if (panel === 'weekly') { openWeekly(); return; }
  if (panel === 'promo') { goPromo(); return; }
  const open = () => {
    if (panel === 'profile') openProfile(tab || 'overview');
    else if (panel === 'social') openSocial(tab || 'friends');
    else if (panel === 'support') openSupport(ticket || '');
    else if (panel === 'notifications') openNotifications();
    else if (panel === 'wheel') doWheel();
  };
  if (requireLogin('login', open)) open();
}

/* ---------------- Ekranlar ---------------- */
const VIEW_BY_HASH = { '': 'home', anasayfa: 'home', oyunlar: 'games', oduller: 'rewards', siralama: 'board', canli: 'live' };
const VIEW_TITLE = {
  home: 'PlayMatrix — Crash, Satranç ve Pişti',
  games: 'Tüm Oyunlar — PlayMatrix',
  rewards: 'Ödüller — PlayMatrix',
  board: 'Sıralama — PlayMatrix',
  live: 'Canlı Akış — PlayMatrix'
};
let currentView = 'home';
function viewFromHash() {
  let key = location.hash.replace(/^#\/?/, '');
  try { key = decodeURIComponent(key); } catch (_) { return null; } // bozuk % dizisi: ana ekran
  key = key.toLowerCase();
  return Object.prototype.hasOwnProperty.call(VIEW_BY_HASH, key) ? VIEW_BY_HASH[key] : null;
}
function setView(name, { focus = false } = {}) {
  if (!name || !VIEW_TITLE[name]) return;
  const changed = name !== currentView;
  currentView = name;
  document.body.dataset.view = name;
  document.title = VIEW_TITLE[name];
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
  const pill = qs(`.pill[data-nav="${name}"]`);
  const strip = qs('.pills-in');
  if (pill && strip) strip.scrollTo({ left: Math.max(0, pill.offsetLeft - (strip.clientWidth - pill.offsetWidth) / 2), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  if (changed) {
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (focus) qs('#icerik')?.focus({ preventScroll: true });
    if (name === 'board') loadBoard();
    if (name === 'rewards') { renderRewards(); loadWeekly(); }
  }
}

/** data-action düğmelerinin ortak eylemleri. */
function runAction(a) {
  if ((a === 'register' || a === 'login') && state.auth.status === 'banned') openBanned();
  else if (a === 'register') openAuth('register');
  else if (a === 'login') openAuth('login');
  else if (a === 'setup') openUsernameSetup();
  else if (a === 'play') location.hash = 'oyunlar';
  else if (a === 'browse') openBrowse();
  else if (a === 'wheel') doWheel();
  else if (a === 'weekly') openWeekly();
  else if (a === 'promo') goPromo();
  else if (a === 'support') { if (requireLogin('login', openSupport)) openSupport(); }
  else if (a === 'social') openSocial();
  else if (a === 'profile') { if (requireLogin('login', openProfile)) openProfile(); }
  else if (a === 'notifications') { if (requireLogin('login', openNotifications)) openNotifications(); }
  else return false;
  return true;
}

function wireActions() {
  document.addEventListener('click', (e) => {
    const feat = e.target.closest('[data-feat]');
    if (feat) { e.preventDefault(); runFeat(feat.dataset.feat); return; }
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    if (runAction(el.dataset.action)) e.preventDefault();
  });
  qs('#rewardWeekly').addEventListener('click', (e) => { if (!e.target.closest('button')) openWeekly(); });
  qs('#rewardWeekly').classList.add('is-clickable');
  qsa('#boardTabs .tab').forEach((b) => b.addEventListener('click', () => loadBoard(b.dataset.tab)));
  window.addEventListener('hashchange', () => setView(viewFromHash() || 'home', { focus: true }));
  window.addEventListener('pm:route', handleRoute);
  window.addEventListener('popstate', handleRoute);
}

async function main() {
  setView(viewFromHash() || 'home');
  wireGameLinks();
  wireActions();
  wireSearch();
  wireFilters();
  wireFooter();
  wirePromo();
  initPromo();
  layoutCards();
  initLiveCrash();
  initTilt();
  initReveal();
  initFeed({ openPlayer: playerCard });
  on('auth', () => {
    const s = state.auth.status;
    if (s !== 'ready') myWeekly = null;
    renderTop(); renderTables(); renderRewards();
    if (s === 'needsProfile') openUsernameSetup();
    if (s === 'banned') openBanned();
    if (s === 'ready') { loadBoard(); loadWeekly(); }
    if (s !== 'loading') { handleRoute(); resumeEntering(); }
    if (s === 'ready') runPending();
  });
  on('profile', () => { renderTop(); renderRewards(); });
  on('progress', () => { renderTop(); renderPromo(); });
  on('balance', bumpWallet);
  on('unread', () => { renderTop(); renderDots(); });
  on('wheel', () => { renderRewards(); renderTop(); renderDots(); });
  on('config', () => { renderTables(); renderRewards(); renderQuick(); renderDots(); renderSiteInfo(); });
  on('registered', (p) => toast({ title: `Hoş geldin, ${p.username}!`, body: `${fmtNum(p.balance)} MC kayıt ödülün hesabında. E-postana gelen bağlantıyla hesabını doğrula, ${fmtNum(state.config?.rewards?.emailVerify || 2500)} MC daha kazan.`, tone: 'gold', timeout: 9000 }));
  await boot({ page: 'home' });
  renderTop(); renderTables(); renderRewards(); renderQuick(); renderSiteInfo();
  renderLiveFacts(state.live);
  loadBoard();
  loadWeekly();
  handleRoute();
  setInterval(tickCountdowns, 1000);
  setInterval(pollLive, 15000);
  setInterval(() => { if (document.visibilityState === 'visible') { loadWeekly(); if (boardTab === 'weekly' && currentView === 'board') loadBoard('weekly'); } }, 60000);
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') { hiddenAt = Date.now(); return; }
    // Kısa sekme geçişlerinde soket zaten güncel tutar; uzun aradan dönünce profil yenilenir
    if (state.auth.status === 'ready' && Date.now() - hiddenAt > 20000) refreshProfile();
  });
}

main().catch((error) => console.error('[PlayMatrix] ana sayfa başlatılamadı', error));
