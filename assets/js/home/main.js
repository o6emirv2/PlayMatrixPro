/* Ana sayfa: üst çubuk, bölüm hapları, kaydırmalı afiş, arama, kategori ve oyun kartları, Göz At sayfası,
   alt sekme çubuğu, ekranlar (Oyunlar, Ödüller, Sıralama, Canlı Akış) ve yönlendirme. */
import { h, icon, qs, qsa, fmtNum, countdown, withLoading, params, setParam, prefersReducedMotion } from '../core/dom.js?v=10';
import { api } from '../core/api.js?v=10';
import { serverNow } from '../core/config.js?v=10';
import { boot, refreshProfile, checkVerification, openSocialCenter, signOut } from '../core/app.js?v=10';
import { currentAuth } from '../core/auth.js?v=10';
import { state, on, emit, setBalance } from '../core/store.js?v=10';
import { toast, avatar, openMenu, openDrawer, closeDrawer, openModal, errorState } from '../core/ui.js?v=10';
import { initLiveCrash } from './livecrash.js?v=10';
import { initTilt, initReveal } from './art.js?v=10';
import { openAuth, openUsernameSetup, openBanned } from './authui.js?v=10';
import { openProfile } from './profile.js?v=10';
import { openWheel, renderMiniWheel } from './wheel.js?v=10';
import { openNotifications, openSupport, openPlayerCard, openWeekly } from './panels.js?v=10';
import { install, updateWallet, animateNumber } from '../core/appshell.js?v=10';
import { initFeed, setOnline, dative } from './feed.js?v=10';
import { gameTarget, showGateTip, hideGateTip } from '../core/gate.js?v=10';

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
  if (s === 'loading' && currentAuth().signedIn) return false; // oturum açık, profil yolda: gelince sürer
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
    showGateTip(s === 'needsProfile'
      ? { game: target.game, title: `${target.name} için son adım`, body: 'Kullanıcı adını seç, oyun hemen açılsın.' }
      : { game: target.game, title: `${target.name} oynamak için giriş yap`, body: `Girişten sonra oyun kendiliğinden açılır. Hesabın yoksa ücretsiz aç, ${fmtNum(state.config.rewards.signup)} MC kazan.` });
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

/** Bugünkü çark hakkı duruyor mu, kullanıldı mı? Hak bilgisi alınamadıysa ikisi de değildir. */
const wheelReady = () => isReady() && state.config.wheel.enabled && !!state.wheel?.available;
const wheelUsed = () => isReady() && !!state.wheel && !state.wheel.available;

/* ---------------- Üst çubuk ---------------- */
function renderTop() {
  renderDots();
  const s = state.auth.status;
  if (s === 'loading') return;
  renderTabCta();
  const box = qs('#topActions');
  qs('#topbar').classList.toggle('has-user', isReady());
  if (isReady()) {
    if (top.uid !== state.profile.uid) buildTop(box);
    paintTop();
    return;
  }
  top.uid = '';
  const button = (tone, ic, label, fn) => h('button', { class: `hbtn hbtn-${tone}`, type: 'button', on: { click: fn } }, icon(ic), h('span', {}, label));
  box.replaceChildren(...(s === 'needsProfile' ? [button('lime', 'user-add', 'Profili Tamamla', () => openUsernameSetup())]
    : s === 'banned' ? [button('light', 'lock', 'Hesap askıda', () => openBanned())]
      : [button('light', 'user-lock', 'Giriş', () => openAuth('login')), button('lime', 'user-add', 'Kayıt Ol', () => openAuth('register'))]));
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
    { icon: 'dices', label: 'Günlük çark', badge: wheelReady() ? 'Hazır' : '', onClick: () => doWheel() },
    { icon: 'ticket', label: 'Promosyon kodu', onClick: () => goPromo() },
    { icon: 'users', label: 'Sosyal Merkez', badge: state.unread.dm ? String(state.unread.dm) : '', onClick: () => openSocial() },
    { icon: 'headset', label: 'Destek', badge: state.unread.support ? 'Yanıt' : '', onClick: () => openSupport() },
    { icon: 'palette', label: 'Görünüm ve ayarlar', onClick: () => openProfile('settings') },
    install.available ? { icon: 'smartphone', label: 'Uygulamayı yükle', onClick: () => install.prompt() } : null,
    'sep',
    { icon: 'log-out', label: 'Çıkış yap', danger: true, onClick: () => signOut() }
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
  const n = state.unread.notifications;
  top.bell.setAttribute('aria-label', `Bildirimler${n ? ` (${n} okunmamış)` : ''}`);
  top.dot.hidden = !n;
  top.dot.textContent = n > 9 ? '9+' : String(n);
  if (n > top.unread) { top.bell.classList.remove('is-ring'); void top.bell.offsetWidth; top.bell.classList.add('is-ring'); }
  top.unread = n;
}

/** Ortadaki yükseltilmiş limon düğme: misafire "Giriş Yap!", oyuncuya "Oyna!". */
function renderTabCta() {
  const b = qs('#tabCta');
  const [ic, label, action] = { ready: ['play-f', 'Oyna!', 'play'], needsProfile: ['user-add', 'Profil', 'setup'], banned: ['lock', 'Askıda', 'login'] }[state.auth.status] || ['user-lock', 'Giriş Yap!', 'login'];
  b.dataset.action = action;
  b.replaceChildren(icon(ic), h('span', {}, label));
}

/** Alt sekme, haplar ve kartlardaki küçük bildirim noktaları. */
function renderDots() {
  const ready = isReady();
  const show = { social: ready && state.unread.dm > 0, support: ready && state.unread.support > 0, rewards: wheelReady() };
  for (const dot of qsa('[data-dot]')) dot.hidden = !show[dot.dataset.dot];
}

function bumpWallet() {
  if (state.profile && top.uid === state.profile.uid) updateWallet(top.amt, top.wallet, state.profile.balance);
}

/* ---------------- Kaydırmalı afiş ---------------- */
function renderPromo() {
  const { rewards, wheel, games } = state.config;
  const slide = qs('#slideMain');
  const kicker = qs('#slideMainKicker');
  const big = qs('#slideMainBig');
  const text = qs('#slideMainText');
  const cta = qs('#slideMainCta');
  slide.querySelector('.slide-meter')?.remove();
  slide.classList.toggle('is-personal', isReady());
  if (isReady()) {
    const p = state.profile;
    kicker.textContent = greeting();
    big.textContent = p.username;
    big.style.setProperty('--fit', p.username.length > 13 ? 0.7 : p.username.length > 10 ? 0.84 : 1); // uzun ad afişte kesilmesin
    text.textContent = p.progress.isMax ? `Seviye ${p.level} · zirvedesin` : `Seviye ${dative(p.level + 1)} ${fmtNum(p.progress.remainingForNext)} MC kaldı`;
    text.after(h('span', { class: 'meter slide-meter', style: { '--pct': `${p.progress.progressPct}%` } }, h('span')));
    cta.textContent = 'Profilim';
    cta.dataset.action = 'profile';
  } else {
    const unfinished = state.auth.status === 'needsProfile';
    kicker.textContent = 'Hoş geldin ödülü';
    big.textContent = `${fmtNum(rewards.signup)} MC`;
    text.textContent = unfinished ? 'Profilini tamamla, ödülünü al' : 'Ücretsiz hesap aç, hemen oyna';
    cta.textContent = unfinished ? 'Profili Tamamla' : 'Kayıt Ol';
    cta.dataset.action = unfinished ? 'setup' : 'register';
  }
  qs('#slideWheelBig').textContent = `${fmtNum(Math.max(...wheel.segments.map((s) => s.amount)))} MC`;
  qs('#slideWheelText').textContent = wheelLine();
  const spin = qs('#slideWheelCta');
  spin.disabled = !wheel.enabled;
  spin.textContent = !wheel.enabled ? 'Şu an kapalı' : wheelUsed() ? 'Yarın tekrar' : 'Çarkı Çevir';
  for (const el of qsa('[data-maxmult]')) el.textContent = `${String(games.crash.maxMultiplier).replace('.', ',')}x`;
  const { enabled, prizes } = rewards.weekly;
  const me = myWeekly();
  qs('#slideWeeklyBig').textContent = enabled ? `${fmtNum(prizes.reduce((a, b) => a + b, 0))} MC` : 'Ara verildi';
  qs('#slideWeeklyText').textContent = !enabled ? 'Yarış yeniden açılınca burada görünür' : me ? `Bu hafta ${me.rank}. sıradasın, ödül ilk üçe` : 'İlk üçe ödül, her bahis sayılır';
}

/** Yönetim panelinden değiştirilen karşılama metni ve iletişim bağlantıları. */
function renderSiteInfo() {
  const { heroTitle, heroText, contact } = state.config.home;
  qs('#heroTitle').textContent = heroTitle;
  qs('#heroText').textContent = heroText;
  for (const a of qsa('[data-contact]')) {
    const kind = a.dataset.contact;
    const value = contact[kind];
    (a.closest('li') || a).hidden = !value; // panelde boş bırakılan kanal sitede gösterilmez
    if (!value) continue;
    a.href = kind === 'email' ? `mailto:${value}` : value;
    if (kind !== 'email') continue;
    a.title = value;
    if (a.classList.contains('soc')) a.setAttribute('aria-label', `E-posta: ${value}`);
  }
}

function initPromo() {
  const track = qs('#promoTrack');
  const slides = qsa('.slide', track);
  const dotsBox = qs('#promoDots');
  const step = () => slides[1].offsetLeft - slides[0].offsetLeft || 1; // başka ekran açıkken afişin genişliği sıfırdır
  const pages = () => slides.length - Math.max(1, Math.round(track.clientWidth / step())) + 1;
  let idx = 0; let raf = 0; let holdUntil = 0;
  const paintDots = () => {
    const n = pages();
    if (dotsBox.childElementCount !== n) dotsBox.replaceChildren(...Array.from({ length: n }, () => h('span', { class: 'promo-dot' })));
    [...dotsBox.children].forEach((d, i) => d.classList.toggle('is-active', i === Math.min(idx, n - 1)));
  };
  track.addEventListener('scroll', () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { idx = Math.round(track.scrollLeft / step()); paintDots(); });
  }, { passive: true });
  const hold = (ms) => { holdUntil = Date.now() + ms; };
  for (const ev of ['pointerdown', 'touchstart', 'focusin', 'wheel']) track.addEventListener(ev, () => hold(7000), { passive: true });
  track.addEventListener('pointerenter', () => hold(60000));
  track.addEventListener('pointerleave', () => hold(2500));
  window.addEventListener('resize', paintDots, { passive: true });
  paintDots();
  if (prefersReducedMotion()) return;
  setInterval(() => {
    if (document.hidden || Date.now() < holdUntil || currentView !== 'home' || document.documentElement.classList.contains('is-locked')) return;
    track.scrollTo({ left: (idx + 1 >= pages() ? 0 : idx + 1) * step(), behavior: 'smooth' });
  }, 5200);
}

/* ---------------- Arama ---------------- */
const SEARCH_ITEMS = [
  { t: 'ONE BlackJack', c: 'blackjack', s: 'Canlı krupiyeli masa', k: 'blackjack black jack 21 yirmibir krupiye canli casino kart masa one', ic: 'blackjack', go: '/games/blackjack/' },
  { t: 'Crash', c: 'crash', s: 'Canlı çarpan oyunu', k: 'crash roket carpan canli tur', ic: 'rocket', go: '/games/crash/' },
  { t: 'Satranç', c: 'chess', s: 'Bota ya da oyuncuya karşı', k: 'satranc chess bot masa', ic: 'chess-knight', go: '/games/chess/' },
  { t: 'Pişti', c: 'pisti', s: '2 ya da 4 kişi', k: 'pisti kart iskambil masa esli takim puan hedefi dort kisilik 104', ic: 'suit-spade', go: '/games/pisti/' },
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
/** Arama karşılaştırması: küçük harf, ı → i, aksansız. */
const norm = (v) => v.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
for (const it of SEARCH_ITEMS) it.hay = norm(`${it.t} ${it.s} ${it.k}`);

function runItem(it) {
  if (it.act) ACTIONS[it.act]();
  else if (it.feat) runFeat(it.feat);
  else if (it.go.startsWith('#')) location.hash = it.go;
  else if (gameTarget(it.go)) enterGame(it.go);
  else location.href = it.go;
}

function wireSearch() {
  const input = qs('#searchInput');
  const box = qs('#searchResults');
  const clearBtn = qs('#searchClear');
  let results = []; let active = 0;
  const close = () => { results = []; box.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const reset = () => { input.value = ''; clearBtn.hidden = true; close(); };
  const setActive = (i) => {
    active = i;
    input.setAttribute('aria-activedescendant', `sres-${i}`);
    qsa('.sres', box).forEach((el, j) => { el.classList.toggle('is-active', j === i); el.setAttribute('aria-selected', String(j === i)); });
  };
  const pick = (it) => { reset(); input.blur(); runItem(it); };
  const paint = () => {
    const q = norm(input.value).trim();
    clearBtn.hidden = !input.value;
    if (!q) { close(); return; }
    const words = q.split(/\s+/);
    const score = (it) => { const t = norm(it.t); return t.startsWith(words[0]) ? 0 : t.includes(words[0]) ? 1 : 2; };
    results = SEARCH_ITEMS.filter((it) => words.every((w) => it.hay.includes(w))).sort((a, b) => score(a) - score(b)).slice(0, 8);
    box.replaceChildren(...(results.length
      ? results.map((it, i) => h('button', { class: 'sres', id: `sres-${i}`, type: 'button', role: 'option', tabindex: '-1', on: { click: () => pick(it), mouseenter: () => setActive(i) } },
        h('span', { class: 'sres-ico', data: { tone: it.c } }, icon(it.ic)),
        h('span', { class: 'sres-text' }, h('strong', {}, it.t), h('span', {}, it.s))))
      : [h('div', { class: 'sres-empty', role: 'option', 'aria-disabled': 'true' }, `"${input.value.trim()}" için sonuç yok. Oyun ya da bölüm adı yaz.`)]));
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (results.length) setActive(0); else input.removeAttribute('aria-activedescendant');
  };
  input.addEventListener('input', paint);
  input.addEventListener('focus', paint);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { reset(); return; }
    if (e.key === 'Enter') { e.preventDefault(); if (results.length) pick(results[active]); return; }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step || !results.length) return;
    e.preventDefault();
    setActive((active + step + results.length) % results.length);
  });
  clearBtn.addEventListener('click', () => { reset(); input.focus(); });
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

const isDown = (g) => !!state.config && (!state.config.games[g].enabled || state.config.maintenance.games[g]);

/** Kartları yöneticinin belirlediği sıraya dizer. Sıra doğruysa dokunmaz: yeniden eklenen kartın hareketi baştan başlar. */
function inOrder(list, attr) {
  const cards = state.config.home.gameOrder.map((g) => qs(`[${attr}="${g}"]`, list));
  if (cards.some((card, i) => list.children[i] !== card)) list.append(...cards);
  return cards;
}

function renderGameCards() {
  for (const li of inOrder(qs('#gcards'), 'data-game-card')) {
    const g = li.dataset.gameCard;
    const down = isDown(g);
    const text = state.config.home.gameBadges[g].toLocaleUpperCase('tr-TR');
    const own = qsa('.bdg:not([data-badge-extra])', li);
    for (const b of own) b.hidden = down; // bakımdaki oyunda "CANLI" yazmasın
    const extra = qs('[data-badge-extra]', li);
    // Yönetici rozeti karttaki sabit rozetle aynıysa (ör. "CANLI") ikinci kez gösterilmez
    extra.hidden = !down && (!text || own.some((b) => b.textContent === text));
    extra.textContent = down ? 'BAKIMDA' : text;
    extra.className = `bdg ${down ? 'bdg-gray' : 'bdg-blue'}`;
  }
  layoutCards();
}

function renderLiveFacts({ online, games }) {
  setOnline(online);
  const chip = qs('#homeOnline'); // "Oyunlar" başlığındaki çevrimiçi rozeti
  chip.hidden = !online;
  animateNumber(qs('b', chip), online);
  for (const [g, d] of Object.entries(games)) {
    const count = qs(`#gcards [data-game-card="${g}"] [data-count]`);
    count.hidden = !d.players; // boş masada "0" yerine sayaç gizlenir
    qs('b', count).textContent = fmtNum(d.players);
    const cell = qs(`.table[data-game="${g}"] [data-live]`); // Crash satırını canlı tur doldurur
    if (!cell) continue;
    cell.textContent = g === 'blackjack' ? (d.players ? `${fmtNum(d.players)} oyuncu` : 'Yerler boş') : `${fmtNum(d.openRooms)} açık, ${fmtNum(d.playing)} oyunda`;
    cell.classList.add('is-live');
  }
}

async function pollLive() {
  if (document.hidden) return;
  try { state.live = await api.get('/api/public/live', { auth: false, retries: 0 }); renderLiveFacts(state.live); } catch (_) { /* bir sonraki turda yeniden denenir */ }
}

/** Bakımdaki oyunların hap, kart ve kısayollarını soluklaştırır. */
function renderQuick() {
  for (const el of qsa('[data-quick]')) el.classList.toggle('is-down', isDown(el.dataset.quick));
}

/* ---------------- Oyunlar ekranı ---------------- */
const TABLE_CTA = { blackjack: 'Masaya otur', crash: 'Tura katıl', chess: 'Lobiye gir', pisti: 'Lobiye gir' };
function renderTables() {
  const { games, home } = state.config;
  for (const card of inOrder(qs('#tables'), 'data-game')) {
    const g = card.dataset.game;
    const down = isDown(g);
    qs('[data-range]', card).textContent = `${fmtNum(games[g].minBet)} – ${fmtNum(games[g].maxBet)} MC`;
    const badge = qs('[data-badge]', card);
    badge.hidden = !(home.gameBadges[g] || down);
    badge.textContent = down ? 'Bakımda' : home.gameBadges[g];
    badge.className = `chip ${down ? 'chip-red' : 'chip-gold'}`;
    const cta = qs('[data-cta]', card);
    cta.textContent = down ? 'Şu an kapalı' : !isReady() ? 'Giriş yap ve oyna' : TABLE_CTA[g];
    cta.classList.toggle('btn-gold', !down);
    cta.classList.toggle('btn-line', down);
    cta.setAttribute('aria-disabled', String(down));
  }
}

/* ---------------- Ödüller ---------------- */
function renderRewards() {
  const { wheel, rewards } = state.config;
  renderMiniWheel();
  const btn = qs('#wheelBtn');
  btn.disabled = !wheel.enabled || wheelUsed();
  btn.textContent = !wheel.enabled ? 'Şu an kapalı' : wheelUsed() ? 'Yarın tekrar' : isReady() ? 'Çarkı çevir' : 'Giriş yap ve çevir';
  qs('#wheelText').textContent = wheelText();
  const mine = state.profile?.rewards;
  for (const key of ['signup', 'emailVerify']) {
    const row = qs(`#bonusList [data-bonus="${key}"]`);
    qs('.mc', row).textContent = fmtNum(rewards[key]);
    qs('.bonus-check', row).dataset.state = mine?.[key].claimed ? 'done' : mine && key === 'emailVerify' ? 'pending' : 'todo';
  }
  qs('#verifyBtn').hidden = !mine || mine.emailVerify.claimed;
  renderPromo();
}

/** Çarkın afişteki kısa durumu. */
function wheelLine() {
  if (!state.config.wheel.enabled) return 'Çark geçici olarak kapalı';
  if (wheelUsed()) return `Yeni hakkın ${countdown(state.wheel.nextResetAt - serverNow())} sonra`;
  return wheelReady() ? 'Bugünkü hakkın hazır, hemen çevir' : 'kazanma şansı, her gün ücretsiz';
}
/** Çarkın Ödüller ekranındaki durumu. */
function wheelText() {
  const { enabled, segments } = state.config.wheel;
  if (!enabled) return 'Günlük çark geçici olarak kapalı.';
  if (wheelUsed()) return `Bugün ${fmtNum(state.wheel.lastPrize)} MC kazandın. Yeni hak ${countdown(state.wheel.nextResetAt - serverNow())} sonra.`;
  const amounts = segments.map((s) => s.amount);
  return `${wheelReady() ? 'Bugünkü hakkın hazır' : "Her gün 00:00'da yenilenir"}. ${fmtNum(Math.min(...amounts))} ile ${fmtNum(Math.max(...amounts))} MC arası.`;
}

/* Haftalık yarış: sıralama dakikada bir yenilenir; giriş ve çıkışta eldeki veri yeniden boyanır. */
let weekly = null;
let weeklyBusy = false;
const myWeekly = () => (isReady() && weekly?.items.find((r) => r.uid === state.profile.uid)) || null;
async function loadWeekly() {
  if (weeklyBusy) return;
  weeklyBusy = true;
  try {
    weekly = await api.get('/api/public/leaderboard?tab=weekly', { auth: false });
    paintWeekly();
    renderPromo();
  } catch (_) { /* bir sonraki yenilemede tekrar denenir */ } finally { weeklyBusy = false; }
}
function paintWeekly() {
  const { enabled, prizes } = state.config.rewards.weekly;
  qs('#rewardWeekly').classList.toggle('is-off', !enabled);
  for (const step of qsa('.podium-step')) {
    const rank = Number(step.dataset.rank);
    const row = weekly?.items[rank - 1];
    const block = qs(`.art-step[data-step="${rank}"]`); // aynı oyuncular afişteki kürsüde de durur
    for (const box of [step, block]) box.querySelector('.av')?.remove();
    if (row) {
      qs('.podium-name', step).before(avatar({ avatar: row.avatar, frame: row.frame, size: rank === 1 ? 52 : 44 }));
      block.prepend(avatar({ avatar: row.avatar, frame: row.frame, size: 34 }));
    }
    qs('.podium-name', step).textContent = row ? row.username : weekly ? 'Boş' : '—';
    qs('.podium-prize', step).textContent = fmtNum(prizes[rank - 1]);
  }
  const me = myWeekly();
  qs('#weeklyMe').textContent = !enabled ? 'Haftalık yarışa kısa bir ara verildi.'
    : me ? `Bu hafta ${me.rank}. sıradasın (${fmtNum(me.value)} MC).`
      : isReady() ? "Bu hafta henüz ilk 20'de değilsin. Her bahis sayılır." : 'Sıralamaya girmek için oyna.';
}

function tickCountdowns() {
  if (weekly?.resetsAt) {
    const left = weekly.resetsAt - serverNow();
    qs('#weeklyCountdown').textContent = left > 0 ? `Bitişe ${countdown(left)}` : 'Ödüller dağıtılıyor';
    if (left <= 0) { weekly.resetsAt = 0; setTimeout(loadWeekly, 5000); }
  }
  if (!wheelUsed()) return;
  if (serverNow() >= state.wheel.nextResetAt) { state.wheel.available = true; emit('wheel'); return; }
  qs('#slideWheelText').textContent = wheelLine();
  qs('#wheelText').textContent = wheelText();
}

function doWheel() {
  if (state.config && !state.config.wheel.enabled) { toast({ title: 'Günlük çark şu an kapalı', body: 'Yeniden açıldığında burada görünür.' }); return; }
  if (requireLogin('login', doWheel)) openWheel({ onVerify: () => openProfile('overview'), onUsed: () => refreshProfile({ fresh: true }) });
}

function goPromo() {
  location.hash = 'oduller';
  setTimeout(() => qs('#promoInput').focus(), 350); // ekran geçişi bitsin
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
let board = null; // ekrandaki sıralama; giriş ve çıkışta yalnızca yeniden boyanır
const BOARD_LEAD = {
  level: 'Seviye, oyunlarda harcanan toplam MC ile yükselir.',
  weekly: 'Bu hafta en çok MC harcayan oyuncular. İlk üçe haftalık ödül verilir.',
  balance: 'En yüksek MC bakiyesine sahip oyuncular.'
};
async function loadBoard(tab = boardTab) {
  const seq = ++boardSeq;
  const list = qs('#boardList');
  if (tab !== boardTab) list.classList.add('is-loading');
  boardTab = tab;
  for (const b of qsa('#boardTabs .tab')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  qs('#boardLead').textContent = BOARD_LEAD[tab];
  let next;
  try { next = { tab, items: (await api.get(`/api/public/leaderboard?tab=${tab}`, { auth: false })).items }; }
  catch (error) { next = { tab, items: [], error }; }
  if (seq !== boardSeq) return; // hızlı sekme değişiminde eski yanıt yeni listeyi ezmesin
  list.classList.remove('is-loading');
  board = next;
  paintBoard();
}

function paintBoard() {
  if (!board) return;
  const { tab, items, error } = board;
  const list = qs('#boardList');
  const podium = items.length >= 3;
  paintBoardTop(podium ? items.slice(0, 3) : [], tab);
  qs('#board').hidden = items.length === 3; // ilk üçten başka oyuncu yoksa boş kutu kalmasın
  if (error) { list.replaceChildren(h('li', {}, errorState(error, () => loadBoard(tab)))); return; }
  if (!items.length) { list.replaceChildren(h('li', { class: 'empty' }, icon('trophy'), h('span', {}, 'Henüz sıralama oluşmadı. İlk sen ol!'))); return; }
  list.replaceChildren(...items.slice(podium ? 3 : 0).map((row) => h('li', { class: `board-row ${row.uid === state.profile?.uid ? 'is-me' : ''}`.trim() },
    h('span', { class: `rank ${row.rank <= 3 ? `rank-${row.rank}` : ''}`.trim() }, row.rank),
    avatar({ avatar: row.avatar, frame: row.frame, size: 44 }),
    h('button', { class: 'board-name', type: 'button', on: { click: () => openPlayerCard(row.uid) } }, h('strong', {}, row.username), h('span', {}, tab === 'level' ? row.tier : `Seviye ${row.level}`)),
    h('span', { class: 'board-value' }, tab === 'level' ? h('span', { class: 'badge-level' }, row.value) : [fmtNum(row.value), h('small', {}, 'MC')]))));
}

/** Sıralamanın ilk üçü kürsüde: ikinci solda, birinci ortada, üçüncü sağda. */
let topKey = '';
function paintBoardTop(rows, tab) {
  const box = qs('#boardTop');
  box.hidden = !rows.length;
  const key = JSON.stringify([tab, state.profile?.uid, rows.map((r) => [r.uid, r.value, r.avatar, r.frame, r.username])]);
  if (key === topKey) return; // aynı ilk üç: açılış hareketi tekrarlanmaz
  topKey = key;
  box.replaceChildren(...rows.map((row) => h('li', { class: `btop is-${row.rank} ${state.profile?.uid === row.uid ? 'is-me' : ''}`.trim() },
    h('button', { class: 'btop-hit', type: 'button', 'aria-label': `${row.rank}. ${row.username}, oyuncu kartı`, on: { click: () => openPlayerCard(row.uid) } },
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
  const link = (tone, ic, label, href, sub = null) => h('a', { class: 'cat', href, data: { tone }, on: { click: () => closeDrawer() } }, h('span', { class: `cat-ico i3-${ic}` }), h('span', { class: 'cat-name' }, label), sub);
  const row = (ic, label, fn, extra = null, cls = '') => h('button', { class: `browse-row ${cls}`.trim(), type: 'button', on: { click: fn } }, icon(ic), h('span', {}, label), extra);
  const ready = isReady();
  const p = state.profile;
  const unreadN = state.unread.notifications;
  const head = ready
    ? h('button', { class: 'browse-me', type: 'button', on: { click: go(() => openProfile()) } },
      avatar({ avatar: p.avatar, frame: p.frame, size: 48 }),
      h('div', {}, h('strong', {}, p.username),
        h('div', { class: 'browse-me-sub' }, h('span', {}, `Seviye ${p.level} · ${p.tier}`), h('span', { class: 'mc' }, fmtNum(p.balance))),
        h('div', { class: 'meter', style: { '--pct': `${p.progress.progressPct}%` } }, h('span'))))
    : state.auth.status === 'needsProfile'
      ? h('button', { class: 'btn btn-gold btn-block', type: 'button', on: { click: go(() => openUsernameSetup()) } }, icon('user-add'), 'Profilini Tamamla')
      : h('div', { class: 'browse-auth' },
        h('button', { class: 'btn btn-light', type: 'button', on: { click: go(() => openAuth('login')) } }, icon('user-lock'), 'Giriş Yap'),
        h('button', { class: 'btn btn-gold', type: 'button', on: { click: go(() => openAuth('register')) } }, icon('user-add'), 'Kayıt Ol'));
  const content = h('div', { class: 'browse' },
    head,
    h('div', { class: 'browse-cats' },
      h('div', { class: 'cat-lead' }, link('blackjack', 'blackjack', 'BlackJack', '/games/blackjack/', h('span', { class: 'cat-sub' }, 'Canlı krupiye'))),
      tile('board', 'house', 'Ana Sayfa', nav('')),
      tile('wheel', 'pad', 'Oyunlar', nav('oyunlar')),
      link('crash', 'rocket', 'Crash', '/games/crash/'),
      link('chess', 'knight', 'Satranç', '/games/chess/'),
      link('pisti', 'cards', 'Pişti', '/games/pisti/'),
      tile('promo', 'gift', 'Ödüller', nav('oduller'), wheelReady()),
      tile('weekly', 'podium', 'Sıralama', nav('siralama')),
      tile('crash', 'live', 'Canlı Akış', nav('canli')),
      tile('social', 'chat', 'Sosyal Merkez', go(() => openSocial()), ready && state.unread.dm > 0)),
    h('div', { class: 'browse-list' },
      row('dices', 'Günlük Çark', go(() => doWheel()), wheelReady() ? h('span', { class: 'chip chip-gold' }, 'Hazır') : null),
      row('trophy', 'Haftalık Yarış', go(() => openWeekly())),
      row('ticket', 'Promosyon Kodu', go(() => goPromo())),
      ready ? row('bell', 'Bildirimler', go(() => openNotifications()), unreadN ? h('span', { class: 'chip chip-red' }, String(unreadN)) : null) : null,
      ready ? row('palette', 'Profil ve Ayarlar', go(() => openProfile())) : null,
      row('headset', 'Canlı Destek', go(ACTIONS.support), state.unread.support ? h('span', { class: 'chip chip-gold' }, 'Yanıt') : null),
      install.standalone ? null : row('smartphone', 'Uygulamayı Yükle', go(() => runFeat('app'))),
      ready ? row('log-out', 'Çıkış Yap', go(() => signOut()), null, 'is-danger') : null),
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
const VIEW_BY_HASH = new Map([['anasayfa', 'home'], ['oyunlar', 'games'], ['oduller', 'rewards'], ['siralama', 'board'], ['canli', 'live']]);
const VIEW_TITLE = {
  home: 'PlayMatrix — BlackJack, Crash, Satranç ve Pişti',
  games: 'Tüm Oyunlar — PlayMatrix',
  rewards: 'Ödüller — PlayMatrix',
  board: 'Sıralama — PlayMatrix',
  live: 'Canlı Akış — PlayMatrix'
};
let currentView = 'home';
function viewFromHash() {
  let key = '';
  try { key = decodeURIComponent(location.hash.replace(/^#\/?/, '')).toLowerCase(); } catch (_) { /* bozuk % dizisi: ana ekran */ }
  return VIEW_BY_HASH.get(key) || 'home';
}
/** Ekranı açar; başka bir ekrana geçildiyse true döner. */
function setView(name) {
  const changed = name !== currentView;
  currentView = name;
  document.body.dataset.view = name;
  document.title = VIEW_TITLE[name];
  for (const v of qsa('.view')) {
    v.classList.toggle('is-active', v.dataset.view === name);
    v.setAttribute('aria-hidden', String(v.dataset.view !== name));
  }
  for (const link of qsa('[data-nav]')) {
    link.classList.toggle('is-active', link.dataset.nav === name);
    if (link.dataset.nav === name) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  const pill = qs(`.pill[data-nav="${name}"]`);
  const strip = qs('.pills-in');
  strip.scrollTo({ left: Math.max(0, pill.offsetLeft - (strip.clientWidth - pill.offsetWidth) / 2), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  if (changed) window.scrollTo({ top: 0, behavior: 'instant' });
  return changed;
}

/* ---------------- Sayfadaki düğmeler ---------------- */
const signIn = (mode) => () => { if (state.auth.status === 'banned') openBanned(); else openAuth(mode); };
const withLogin = (fn) => () => { if (requireLogin('login', fn)) fn(); };
/** data-action değerleri ve aramadaki eylemler. */
const ACTIONS = {
  login: signIn('login'),
  register: signIn('register'),
  setup: () => openUsernameSetup(),
  play: () => { location.hash = 'oyunlar'; },
  browse: openBrowse,
  wheel: doWheel,
  weekly: () => openWeekly(),
  promo: goPromo,
  social: () => openSocial(),
  support: withLogin(() => openSupport()),
  profile: withLogin(() => openProfile()),
  notifications: withLogin(() => openNotifications()),
  verify: () => openProfile()
};

function wireActions() {
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-feat], [data-action]');
    if (!el || el.disabled) return;
    if (el.dataset.feat) runFeat(el.dataset.feat); else ACTIONS[el.dataset.action]();
  });
  qs('#rewardWeekly').addEventListener('click', () => openWeekly());
  for (const b of qsa('#boardTabs .tab')) b.addEventListener('click', () => loadBoard(b.dataset.tab));
  window.addEventListener('hashchange', () => {
    if (!setView(viewFromHash())) return;
    qs('#icerik').focus({ preventScroll: true }); // ekran okuyucu yeni ekranı okusun
    if (!state.config) return;
    if (currentView === 'board') loadBoard();
    if (currentView === 'rewards') loadWeekly();
  });
  window.addEventListener('pm:route', handleRoute);
  window.addEventListener('popstate', handleRoute);
}

async function main() {
  setView(viewFromHash());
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
  initFeed(openPlayerCard);
  on('auth', () => {
    const s = state.auth.status;
    renderTop(); renderTables(); renderRewards(); paintWeekly(); paintBoard();
    if (s === 'loading') return;
    if (s === 'needsProfile') openUsernameSetup();
    if (s === 'banned') openBanned();
    handleRoute(); resumeEntering(); runPending();
  });
  on('profile', () => { renderTop(); renderRewards(); });
  on('progress', () => { renderTop(); renderPromo(); });
  on('balance', bumpWallet);
  on('unread', renderTop);
  on('wheel', () => { renderTop(); renderRewards(); });
  on('config', () => { renderDots(); renderTables(); renderGameCards(); renderQuick(); renderRewards(); paintWeekly(); renderSiteInfo(); });
  on('registered', (p) => toast({ title: `Hoş geldin, ${p.username}!`, body: `${fmtNum(p.balance)} MC kayıt ödülün hesabında. E-postana gelen bağlantıyla hesabını doğrula, ${fmtNum(state.config.rewards.emailVerify)} MC daha kazan.`, tone: 'gold', timeout: 9000 }));
  try { await boot({ page: 'home' }); }
  catch (error) {
    toast({ title: error.message, body: 'Sayfayı birkaç saniye sonra yenile.', tone: 'error', timeout: 0, actions: [{ label: 'Yenile', primary: true, onClick: () => location.reload() }] });
    return;
  }
  renderLiveFacts(state.live);
  loadBoard();
  loadWeekly();
  setInterval(tickCountdowns, 1000);
  setInterval(pollLive, 15000);
  setInterval(() => { if (document.hidden) return; loadWeekly(); if (currentView === 'board') loadBoard(); }, 60000);
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    // Kısa sekme geçişlerinde soket zaten güncel tutar; uzun aradan dönünce profil yenilenir
    if (state.auth.status === 'ready' && Date.now() - hiddenAt > 20000) refreshProfile();
  });
}

main().catch((error) => console.error('[PlayMatrix] ana sayfa başlatılamadı', error));
