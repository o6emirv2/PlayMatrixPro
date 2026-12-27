/* Sosyal Merkez: genel sohbet, özel mesajlar, arkadaşlar, istekler ve davetler, oyuncu arama, engellenenler. */
import { h, icon, fmtNum, fmtMult, timeAgo, clock, debounce, withLoading, replace, append, countdown, prefersReducedMotion } from '../core/dom.js?v=10';
import { serverNow } from '../core/config.js?v=10';
import { api } from '../core/api.js?v=10';
import { state, on, setUnread } from '../core/store.js?v=10';
import { onSocket, onStatus, request, send } from '../core/socket.js?v=10';
import { toast, toastError, avatar, pushLayer, lockScroll, errorState } from '../core/ui.js?v=10';
import { sound } from '../core/sound.js?v=10';
import { openPlayerCard } from '../home/panels.js?v=10';
import { isBlocked, addFriend, respondRequest, removeFriend, blockUser, unblockUser, reportFlow, inviteFlow } from './actions.js?v=10';

const TABS = [
  ['global', 'messages-square', 'Genel sohbet'],
  ['dm', 'message-circle', 'Mesajlar'],
  ['friends', 'users', 'Arkadaşlar'],
  ['requests', 'user-plus', 'İstekler'],
  ['search', 'search', 'Oyuncu bul'],
  ['blocked', 'ban', 'Engellenenler']
];
const DM_MAX = 500;
const EMOJI = ['😀', '😂', '😍', '😎', '🤔', '😅', '😢', '😡', '👍', '👎', '👏', '🙏', '💪', '🔥', '🎉', '❤️', '🚀', '♟️', '🃏', '🏆', '💰', '⭐', '👋', '🤝'];
const GAME_NAMES = { chess: 'Satranç', pisti: 'Pişti' };
const GROUP_MS = 3 * 60000;

let root = null;
/** Hesaba ait veriler: pencere kapanıp açılınca korunur, hesap değişince sıfırlanır. */
const blank = () => ({ global: null, friends: null, friendsError: null, threads: null, threadsError: null, invites: [], coolUntil: 0, searchText: '', friendFilter: '' });
/**
 * seq: her gezinmede artar; geç gelen yanıt eski görünümün üzerine yazmasın.
 * dm: açık sohbet { uid, items, hasMore, peerUnread, note, loading, older }
 */
const S = { uid: '', tab: 'global', seq: 0, peer: null, dm: null, late: null, cleanup: [], ...blank() };

const me = () => state.profile?.uid || '';
const touchOnly = () => matchMedia('(hover: none)').matches;

let styles = null;
/** Stil dosyası ilk açılışta yüklenir; yüklenemezse hata döner ve sonraki açılışta yeniden denenir. */
function ensureStyles() {
  styles ||= new Promise((resolve, reject) => {
    const link = h('link', { rel: 'stylesheet', href: `${new URL('../../css/social.css', import.meta.url).pathname}?v=10` });
    link.addEventListener('load', resolve);
    link.addEventListener('error', () => { link.remove(); styles = null; reject(new Error('social.css yüklenemedi')); });
    document.head.append(link);
  });
  return styles;
}

const dayLabel = (ts) => {
  const d = new Date(ts); const now = new Date();
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, now)) return 'Bugün';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (same(d, y)) return 'Dün';
  return d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' });
};

/* ------------------------------ İskelet ------------------------------ */
function build() {
  const rail = h('nav', { class: 'soc-rail', 'aria-label': 'Sosyal bölümler' });
  const list = h('section', { class: 'soc-list', 'aria-label': 'Liste' });
  const main = h('section', { class: 'soc-main', 'aria-label': 'İçerik' });
  const shell = h('div', { class: 'social', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Sosyal Merkez' }, rail, list, main);
  const overlay = h('div', { class: 'overlay social-overlay' }, shell);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeSocial(); });
  document.body.append(overlay);
  document.documentElement.classList.add('has-social');
  lockScroll(true);
  const release = pushLayer(shell, () => { if (root?.emoji) root.emoji.close(); else closeSocial(); });
  // Mobil klavye açılınca yazma alanı görünür kalsın diye yükseklik görünen alana uyar
  const vv = window.visualViewport;
  const fit = () => { overlay.style.setProperty('--vvh', `${Math.round(vv.height)}px`); overlay.style.setProperty('--vvt', `${Math.round(vv.offsetTop)}px`); };
  if (vv) { fit(); vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }
  const unfit = () => { if (vv) { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); } };
  return { overlay, shell, rail, list, main, release, unfit, emoji: null };
}

function closeSocial() {
  if (!root) return;
  const el = root.overlay;
  S.cleanup.forEach((fn) => fn());
  S.cleanup = [];
  S.seq += 1;
  S.peer = null; S.dm = null;
  send('chat:global:leave');
  root.unfit();
  root.release();
  lockScroll(false);
  root = null;
  state.socialOpen = false;
  document.documentElement.classList.remove('has-social');
  el.classList.add('is-leaving');
  setTimeout(() => el.remove(), 200);
}

/** Sol menü bir kez kurulur; sonra yalnızca seçim ve sayaçlar güncellenir. */
function buildRail() {
  root.tabs = new Map();
  const tabs = TABS.map(([id, ic, label]) => {
    const count = h('span', { class: `count ${id === 'friends' ? 'is-soft' : ''}`.trim(), hidden: true });
    const btn = h('button', { class: 'soc-tab', type: 'button', title: label, 'aria-label': label, data: { tab: id }, on: { click: () => go(id) } }, h('span', { class: 'soc-ico', 'aria-hidden': 'true' }, icon(ic)), h('span', { class: 'soc-tab-name' }, label), count);
    root.tabs.set(id, { btn, count });
    return btn;
  });
  const chat = state.config.chat;
  replace(root.rail,
    h('div', { class: 'soc-brand' }, h('h2', {}, 'Sosyal Merkez'), h('button', { class: 'circle-btn', type: 'button', 'aria-label': 'Kapat', on: { click: closeSocial } }, icon('x'))),
    h('div', { class: 'soc-tabs' }, tabs),
    h('p', { class: 'soc-rail-foot' }, `Genel sohbet ${chat.retentionDays} gün, özel mesajlar ${chat.dmRetentionDays} gün saklanır.`));
}

function paintRail() {
  if (!root) return;
  const dm = S.threads ? S.threads.reduce((sum, t) => sum + t.unread, 0) : state.unread.dm;
  const counts = { dm, friends: S.friends?.counts.online || 0, requests: (S.friends?.counts.incoming || 0) + S.invites.length };
  root.shell.dataset.tab = S.tab;
  for (const [id, t] of root.tabs) {
    t.btn.setAttribute('aria-current', S.tab === id ? 'page' : 'false');
    const n = counts[id] || 0;
    t.count.hidden = !n;
    t.count.textContent = n > 99 ? '99+' : String(n);
    t.btn.setAttribute('aria-label', n ? `${t.btn.title} (${n}${id === 'friends' ? ' çevrimiçi' : ' yeni'})` : t.btn.title);
  }
  if (S.threads && state.unread.dm !== dm) setUnread({ dm });
}

/** Dar ekranda liste ile içerik arasında geçiş; sohbet açıkken üst sekmeler de gizlenir. */
function showMain(open) {
  root.shell.classList.toggle('show-main', open);
  root.shell.classList.toggle('is-thread', open && S.tab !== 'global');
}

function mainHead({ title, sub = '', av = null, actions = [], back = null }) {
  return h('div', { class: 'soc-main-head' },
    back ? h('button', { class: 'icon-btn soc-back', type: 'button', 'aria-label': 'Geri', on: { click: back } }, icon('chevron-left')) : null,
    av,
    h('div', { class: 'soc-main-title' }, h('strong', {}, title), h('span', { class: 'soc-main-sub' }, sub)),
    actions);
}
const toList = () => { S.seq += 1; S.peer = null; S.dm = null; showMain(false); if (S.tab === 'dm') { paintThreads(); welcome('dm'); } if (S.tab === 'friends') { paintFriends(); welcome('friends'); } };

const WELCOME = {
  dm: ['Mesajlar', 'message-circle', 'Bir sohbet seç', 'Soldaki listeden bir arkadaşını seç ya da yeni sohbet başlat.'],
  friends: ['Arkadaşlar', 'users', 'Arkadaş seç', 'Mesaj gönder, oyuna davet et ya da profiline bak.'],
  requests: ['İstekler', 'user-plus', 'Masayı büyüt', 'Arkadaşlarınla özel mesajlaşabilir ve onları özel odalara davet edebilirsin.'],
  search: ['Oyuncu bul', 'search', 'Rakibini bul', 'Kullanıcı adıyla ara, arkadaş olarak ekle, özel odaya çağır.'],
  blocked: ['Engellenenler', 'ban', 'Rahatsız edilme', 'Engellediğin oyuncular sana mesaj ya da istek gönderemez.']
};
function welcome(tab) {
  const [title, ic, head, text] = WELCOME[tab];
  replace(root.main, mainHead({ title }), h('div', { class: 'soc-empty' }, h('span', { class: 'soc-empty-ico', 'aria-hidden': 'true' }, icon(ic)), h('strong', {}, head), h('span', {}, text)));
}

/** Liste gövdesini yeniler; kaydırma konumu korunur. */
function paintList(head, ...body) {
  const old = root.list.querySelector('.soc-list-body');
  const top = old?.dataset.tab === S.tab ? old.scrollTop : 0;
  const box = h('div', { class: 'soc-list-body', data: { tab: S.tab } }, body);
  replace(root.list, h('div', { class: 'soc-list-head' }, head), box);
  if (top) box.scrollTop = top;
}
const skeleton = (n = 6) => Array.from({ length: n }, () => h('div', { class: 'soc-item is-skel', 'aria-hidden': 'true' }, h('span', { class: 'skel soc-skel-av' }), h('span', { class: 'soc-skel-lines' }, h('span', { class: 'skel' }), h('span', { class: 'skel' }))));
const loadingRow = () => h('div', { class: 'soc-loading' }, h('span', { class: 'spinner' }));
const emptyRow = (ic, title, text, action = null) => h('div', { class: 'empty' }, icon(ic), title ? h('strong', {}, title) : null, h('span', {}, text), action);

/* ------------------------------ Veri ------------------------------ */
/** Üst üste istenen veride yalnızca son isteğin yanıtı kullanılır; hesap değiştiyse yanıt atılır. */
function loader(path, apply, fail) {
  let last = 0;
  return async () => {
    const id = ++last; const uid = me();
    const current = () => id === last && uid === me();
    try { const r = await api.get(path); if (current()) apply(r); } catch (error) { if (current()) fail(error); }
  };
}
const loadFriends = loader('/api/social/friends', (r) => { S.friends = r; S.friendsError = null; }, (error) => { S.friendsError = error; });
const loadThreads = loader('/api/social/dm', (r) => { S.threads = r.items; S.threadsError = null; }, (error) => { S.threadsError = error; });
const loadInvites = loader('/api/social/invites', (r) => { S.invites = r.items; tickInvites(); }, () => { /* davetler bildirimle de gelir */ });
const friendList = () => S.friends?.friends || [];
const isFriend = (uid) => friendList().some((f) => f.uid === uid);
const findPeer = (uid) => S.threads?.find((t) => t.peer.uid === uid)?.peer || friendList().find((f) => f.uid === uid) || null;

/* ------------------------------ Mesaj akışı (ortak) ------------------------------ */
const nearBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 140;
function toBottom(el, smooth = false) { el.scrollTo({ top: el.scrollHeight, behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto' }); }

/** Akış + "yeni mesaj" düğmesi. onTop: en üste gelince eski mesajları yükler. */
function buildStream(cls, label, onTop = null) {
  let missed = 0;
  const jumpText = h('span', {}, 'En alta in');
  const jump = h('button', { class: 'soc-jump', type: 'button', hidden: true, on: { click: () => toBottom(el, true) } }, icon('chevron-down'), jumpText);
  const el = h('div', { class: `soc-stream ${cls}`.trim(), role: 'log', 'aria-live': 'polite', 'aria-label': label, tabindex: '0' });
  const sync = () => {
    const low = nearBottom(el);
    if (low) missed = 0;
    jump.hidden = low;
    jumpText.textContent = missed ? `${missed} yeni mesaj` : 'En alta in';
    jump.classList.toggle('has-new', missed > 0);
  };
  let pinned = true;
  el.addEventListener('scroll', () => { pinned = nearBottom(el); sync(); if (onTop && el.scrollTop < 80) onTop(); }, { passive: true });
  // Yazma alanı büyüdüğünde ya da klavye açıldığında son mesaj görünür kalır
  if ('ResizeObserver' in window) new ResizeObserver(() => { if (pinned && el.isConnected) toBottom(el); sync(); }).observe(el);
  return { el, wrap: h('div', { class: 'soc-stream-wrap' }, el, jump), sync, miss: () => { missed += 1; sync(); } };
}

/** Günlere bölünmüş mesaj düğümleri. */
function groupNodes(items, make) {
  const nodes = []; let prev = null; let day = '';
  for (const m of items) {
    const d = dayLabel(m.at);
    if (d !== day) { nodes.push(h('div', { class: 'soc-day', data: { day: d } }, h('span', {}, d))); day = d; prev = null; }
    nodes.push(make(m, prev)); prev = m;
  }
  return nodes;
}

/* ------------------------------ Yazma alanı ------------------------------ */
function toggleEmoji(anchor, insert) {
  if (root.emoji) { root.emoji.close(); return; }
  const box = h('div', { class: 'soc-emoji', role: 'menu', 'aria-label': 'Emoji seç' }, EMOJI.map((e) => h('button', { type: 'button', role: 'menuitem', on: { click: () => insert(e) } }, e)));
  const outside = (e) => { if (!box.contains(e.target) && !anchor.contains(e.target)) close(); };
  const close = () => { if (!root?.emoji) return; root.emoji = null; box.remove(); anchor.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', outside, true); };
  root.emoji = { close };
  anchor.setAttribute('aria-expanded', 'true');
  anchor.closest('.composer').append(box);
  document.addEventListener('pointerdown', outside, true);
}

/**
 * onSend(text) → true ise alan temizlenir. optimistic: alan yanıt beklenmeden hemen temizlenir.
 * cool(): saniye cinsinden bekleme (yavaş mod); düğmede geri sayım gösterilir.
 */
function composer({ placeholder, maxLength, onSend, onTyping = null, optimistic = false, cool = null }) {
  const ta = h('textarea', { class: 'textarea', rows: 1, maxlength: maxLength, placeholder, 'aria-label': placeholder, enterkeyhint: 'send' });
  const btn = h('button', { class: 'btn btn-gold btn-icon soc-send', type: 'button', 'aria-label': 'Gönder', disabled: true }, icon('send'));
  const smile = h('button', { class: 'icon-btn soc-smile', type: 'button', 'aria-label': 'Emoji ekle', 'aria-expanded': 'false' }, icon('smile'));
  const counter = h('span', { class: 'soc-counter', hidden: true });
  const left = () => (cool ? Math.ceil((S.coolUntil - Date.now()) / 1000) : 0);
  let busy = false; let timer = 0;
  const paint = () => {
    const wait = left();
    btn.disabled = busy || wait > 0 || !ta.value.trim();
    btn.classList.toggle('is-cooling', wait > 0);
    if (wait > 0) replace(btn, h('span', { class: 'num' }, String(wait))); else if (!btn.querySelector('svg')) replace(btn, icon('send'));
    clearTimeout(timer);
    if (wait > 0 && btn.isConnected) timer = setTimeout(paint, 250);
    counter.hidden = ta.value.length < maxLength * 0.7;
    counter.textContent = `${ta.value.length}/${maxLength}`;
  };
  const grow = () => { ta.style.setProperty('height', 'auto'); ta.style.setProperty('height', `${Math.min(140, Math.max(46, ta.scrollHeight + 2))}px`); paint(); };
  const submit = async () => {
    const text = ta.value.trim();
    if (!text || busy || left() > 0) return;
    if (optimistic) { ta.value = ''; grow(); onSend(text); ta.focus({ preventScroll: true }); return; }
    busy = true; paint();
    const ok = await onSend(text).catch(() => false);
    busy = false;
    if (ok) { ta.value = ''; if (cool) S.coolUntil = Date.now() + cool() * 1000; }
    grow();
    ta.focus({ preventScroll: true });
  };
  ta.addEventListener('input', () => { grow(); if (ta.value) onTyping?.(); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
  btn.addEventListener('click', submit);
  smile.addEventListener('click', () => toggleEmoji(smile, (emoji) => { const at = ta.selectionStart ?? ta.value.length; if (ta.value.length + emoji.length > maxLength) return; ta.setRangeText(emoji, at, ta.selectionEnd ?? at, 'end'); grow(); if (!touchOnly()) ta.focus({ preventScroll: true }); }));
  if (!touchOnly()) setTimeout(() => { if (ta.isConnected) ta.focus({ preventScroll: true }); }, 60);
  setTimeout(paint, 0);
  return h('div', { class: 'composer' }, h('div', { class: 'composer-row' }, smile, ta, btn), counter);
}
const composerNote = (text) => h('div', { class: 'composer-note', role: 'note' }, icon('lock'), h('span', {}, text));

/* ------------------------------ Genel sohbet ------------------------------ */
function paintOnlineList() {
  const online = friendList().filter((f) => f.online);
  const rows = !S.friends ? (S.friendsError ? errorState(S.friendsError, () => reload(loadFriends)) : skeleton(3))
    : online.length ? online.map((f) => personRow(f, () => openDM(f.uid)))
      : emptyRow('users', '', 'Şu an çevrimiçi arkadaşın yok.', h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: () => go('search') } }, icon('user-plus'), 'Arkadaş ekle'));
  paintList(h('div', { class: 'soc-list-title' }, h('span', {}, 'Çevrimiçi arkadaşlar'), h('span', { class: 'chip chip-mint' }, String(online.length))),
    rows,
    h('div', { class: 'soc-rules' }, h('strong', {}, 'Sohbet kuralları'), h('ul', {}, h('li', {}, 'Saygılı ol, hakaret etme.'), h('li', {}, 'Kişisel bilgi ve şifre paylaşma.'), h('li', {}, 'Reklam ve bağlantı gönderme.'), h('li', {}, 'Uygunsuz mesajları bayrakla bildir.'))));
}

function globalMsg(m, prev) {
  const mine = m.uid === me();
  const cont = !!prev && prev.uid === m.uid && m.at - prev.at < GROUP_MS;
  const tools = h('div', { class: 'msg-tools' });
  if (mine && serverNow() - m.at < 10 * 60000) tools.append(h('button', { type: 'button', title: 'Sil', 'aria-label': 'Mesajı sil', on: { click: async (e) => { const b = e.currentTarget; b.disabled = true; try { await api.del(`/api/social/global/${m.id}`); } catch (error) { b.disabled = false; toastError(error); } } } }, icon('trash-2')));
  if (!mine) tools.append(h('button', { type: 'button', title: 'Bildir', 'aria-label': 'Mesajı bildir', on: { click: () => reportFlow({ targetUid: m.uid, username: m.username, messageId: m.id, text: m.text }) } }, icon('flag')));
  return h('div', { class: `msg ${mine ? 'is-mine' : ''} ${cont ? 'is-cont' : ''}`.replace(/\s+/g, ' ').trim(), data: { id: m.id, uid: m.uid } },
    h('button', { class: 'msg-av', type: 'button', 'aria-label': `${m.username} profili`, on: { click: () => openPlayer(m.uid) } }, avatar({ avatar: m.avatar, frame: m.frame, size: 38 })),
    h('div', { class: 'msg-body' },
      h('div', { class: 'msg-head' }, h('button', { class: 'msg-name', type: 'button', on: { click: () => openPlayer(m.uid) } }, m.username), h('span', { class: 'badge-level' }, String(m.level)), h('time', { class: 'msg-time' }, clock(m.at))),
      h('div', { class: 'msg-text' }, m.text)),
    tools);
}

const visibleGlobal = () => (S.global || []).filter((m) => !isBlocked(m.uid));
function paintGlobal() {
  const st = root?.stream; if (!st || S.tab !== 'global') return;
  const items = visibleGlobal();
  replace(st.el, items.length ? groupNodes(items, globalMsg) : h('div', { class: 'soc-empty' }, h('span', { class: 'soc-empty-ico', 'aria-hidden': 'true' }, icon('messages-square')), h('strong', {}, 'Sohbet sessiz'), h('span', {}, 'İlk mesajı sen yaz.')));
  toBottom(st.el);
  st.sync();
}

function addGlobal(m) {
  S.late?.items.push(m);
  if (!S.global || S.global.some((x) => x.id === m.id)) return;
  S.global.push(m);
  if (S.global.length > 160) S.global = S.global.slice(-150);
  const st = root?.stream;
  if (!st || S.tab !== 'global' || isBlocked(m.uid)) return;
  const items = visibleGlobal();
  const prev = items[items.length - 2] || null;
  const newDay = !prev || dayLabel(prev.at) !== dayLabel(m.at);
  if (!prev) replace(st.el);
  const stick = m.uid === me() || nearBottom(st.el);
  if (newDay) st.el.append(h('div', { class: 'soc-day' }, h('span', {}, dayLabel(m.at))));
  const el = globalMsg(m, newDay ? null : prev);
  el.classList.add('is-new');
  st.el.append(el);
  if (stick) toBottom(st.el, true); else st.miss();
}

function dropGlobal(id) {
  S.late?.gone.add(id);
  if (S.global) S.global = S.global.filter((m) => m.id !== id);
  const el = root?.main.querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
  if (!el) return;
  // Grubun ilk mesajı silinince sonraki mesaj başlığı devralır
  const next = el.nextElementSibling;
  if (!el.classList.contains('is-cont') && next?.classList.contains('is-cont')) next.classList.remove('is-cont');
  el.classList.add('is-gone');
  setTimeout(() => {
    const day = el.previousElementSibling;
    if (day?.classList.contains('soc-day') && !el.nextElementSibling?.classList.contains('msg')) day.remove();
    el.remove();
    if (!visibleGlobal().length) paintGlobal();
  }, prefersReducedMotion() ? 0 : 220);
}

const globalSub = () => {
  const { slowModeSec } = state.config.chat;
  return [state.live.online ? `${fmtNum(state.live.online)} kişi çevrimiçi` : '', slowModeSec ? `Yavaş mod ${slowModeSec} sn` : ''].filter(Boolean).join(' · ') || 'Herkese açık';
};

function globalFoot() {
  const cfg = state.config.chat;
  const { muted, emailVerified } = state.profile;
  if (!cfg.enabled) return composerNote('Genel sohbet şu an kapalı.');
  if (muted?.until > serverNow()) return composerNote(`Sohbet yetkin ${new Date(muted.until).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })} tarihine kadar kısıtlı.`);
  if (cfg.requireVerified && !emailVerified) return composerNote('Genel sohbete yazmak için e-posta adresini doğrula.');
  return composer({
    placeholder: 'Herkese yaz…', maxLength: cfg.maxLength, cool: () => state.config.chat.slowModeSec,
    onSend: async (text) => {
      const r = await request('chat:global:send', { text });
      if (!r.ok) { toast({ title: 'Mesaj gönderilemedi', body: r.message, tone: 'error' }); return false; }
      addGlobal(r.item);
      return true;
    }
  });
}

async function viewGlobal(seq) {
  paintOnlineList();
  const st = root.stream = buildStream('', 'Genel sohbet mesajları');
  replace(st.el, loadingRow());
  replace(root.main,
    mainHead({ title: 'Genel sohbet', sub: globalSub(), av: h('span', { class: 'soc-room-ico', 'aria-hidden': 'true' }, icon('messages-square')), actions: [h('button', { class: 'icon-btn soc-only-narrow', type: 'button', 'aria-label': 'Çevrimiçi arkadaşlar', on: { click: () => root.shell.classList.toggle('show-main') } }, icon('users'))] }),
    st.wrap, globalFoot());
  showMain(true);
  send('chat:global:join');
  await loadGlobal(seq);
}
async function loadGlobal(seq) {
  const late = S.late = { items: [], gone: new Set() }; // istek sürerken canlı gelen ve silinen mesajlar geç dönen yanıtla kaybolmaz
  try {
    const { items } = await api.get('/api/social/global');
    if (!root || seq !== S.seq) return;
    S.global = [...items, ...late.items.filter((m) => !items.some((x) => x.id === m.id))].filter((m) => !late.gone.has(m.id));
    paintGlobal();
  } catch (error) {
    if (!root || seq !== S.seq) return;
    if (!S.global) replace(root.stream.el, errorState(error, () => { replace(root.stream.el, loadingRow()); loadGlobal(S.seq); }));
  } finally { if (S.late === late) S.late = null; }
}

/* ------------------------------ Özel mesajlar ------------------------------ */
const threadLine = (t) => (t.last ? `${t.last.from === me() ? 'Sen: ' : ''}${t.last.text}` : 'Mesaj yok');
function paintThreads() {
  const head = h('div', { class: 'soc-list-title' }, h('span', {}, 'Mesajlar'), h('button', { class: 'btn btn-line btn-xs', type: 'button', on: { click: () => go('friends') } }, icon('plus', 'i-sm'), 'Yeni'));
  if (!S.threads) { paintList(head, S.threadsError ? errorState(S.threadsError, () => reload(loadThreads)) : skeleton()); return; }
  const rows = S.threads.map((t) => h('button', { class: `soc-item ${t.unread ? 'is-unread' : ''}`.trim(), type: 'button', data: { uid: t.peer.uid }, 'aria-current': String(S.peer?.uid === t.peer.uid), on: { click: () => openDM(t.peer.uid) } },
    avatar({ avatar: t.peer.avatar, frame: t.peer.frame, size: 44, online: t.peer.online }),
    h('span', { class: 'soc-item-text' }, h('span', { class: 'soc-item-name' }, t.peer.username), h('span', { class: 'soc-item-sub' }, t.typing ? h('em', { class: 'soc-typing-mini' }, 'yazıyor…') : threadLine(t))),
    h('span', { class: 'soc-item-side' }, t.updatedAt ? h('span', {}, timeAgo(t.updatedAt)) : null, t.unread ? h('span', { class: 'soc-unread' }, t.unread > 9 ? '9+' : String(t.unread)) : null)));
  paintList(head, rows.length ? rows : emptyRow('message-circle', 'Henüz mesajın yok', state.config.chat.dmFriendsOnly ? 'Arkadaşlarına özel mesaj gönderebilirsin.' : 'Bir oyuncunun profilinden mesaj gönderebilirsin.', h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: () => go('friends') } }, icon('users'), 'Arkadaşlarım')));
}

function paintPeerHead() {
  const p = S.peer; const old = root?.main.querySelector('.soc-main-head');
  if (!p || !old || !S.dm) return;
  old.replaceWith(mainHead({
    title: p.username, back: toList,
    sub: p.online ? (p.activityLabel || 'Çevrimiçi') : 'Çevrimdışı',
    av: h('button', { class: 'soc-peer-av', type: 'button', 'aria-label': `${p.username} profili`, on: { click: () => openPlayer(p.uid) } }, avatar({ avatar: p.avatar, frame: p.frame, size: 42, online: !!p.online })),
    actions: [
      isFriend(p.uid) ? h('button', { class: 'icon-btn', type: 'button', title: 'Oyuna davet et', 'aria-label': 'Oyuna davet et', on: { click: () => inviteFlow(p) } }, icon('swords')) : null,
      h('button', { class: 'icon-btn', type: 'button', title: 'Profil', 'aria-label': 'Profil', on: { click: () => openPlayer(p.uid) } }, icon('user'))
    ]
  }));
  root.main.querySelector('.soc-main-sub').classList.toggle('is-online', !!p.online);
}

async function openDM(uid) {
  if (!uid || uid === me()) return;
  S.tab = 'dm';
  const seq = ++S.seq;
  S.peer = findPeer(uid) || { uid, username: 'Oyuncu', loading: true };
  const dm = S.dm = { uid, items: [], hasMore: false, peerUnread: 0, note: '', loading: true, older: false };
  paintRail();
  paintThreads();
  const st = root.stream = buildStream('dm', 'Özel mesajlar', () => loadOlder(dm));
  replace(st.el, loadingRow());
  root.typing = h('div', { class: 'typing', 'aria-live': 'polite' });
  replace(root.main, h('div', { class: 'soc-main-head' }), st.wrap, root.typing, h('div', { class: 'soc-foot' }));
  paintPeerHead();
  showMain(true);
  if (S.peer.loading) {
    try {
      const { player } = await api.get(`/api/public/player/${encodeURIComponent(uid)}`, { auth: false });
      if (seq !== S.seq) return;
      S.peer = player;
      paintPeerHead();
    } catch (error) {
      if (seq !== S.seq) return;
      replace(st.el, errorState(error, () => openDM(uid), 'user-x'));
      return;
    }
  }
  await loadDM(seq);
}

async function loadDM(seq) {
  const dm = S.dm; if (!dm) return;
  const before = new Set(dm.items.map((m) => m.id));
  try {
    const r = await api.get(`/api/social/dm/${encodeURIComponent(dm.uid)}`);
    if (!root || seq !== S.seq || S.dm !== dm) return;
    const open = dm.items.filter((m) => m.state); // gönderilemeyen ya da yoldaki mesajlar korunur
    const late = dm.items.filter((m) => !m.state && !before.has(m.id) && !r.items.some((x) => x.id === m.id)); // istek sürerken canlı gelenler de
    dm.items = [...r.items, ...late, ...open];
    dm.hasMore = r.hasMore;
    dm.peerUnread = r.peerUnread + late.filter((m) => m.from === me()).length;
    dm.loading = false;
    const foot = root.main.querySelector('.soc-foot');
    if (r.note !== dm.note || !foot.firstElementChild) { dm.note = r.note; replace(foot, dmFoot(dm)); }
    paintDM(); // yazma alanı yerleştikten sonra: liste son yüksekliğine göre en alta iner
    const t = S.threads?.find((x) => x.peer.uid === dm.uid);
    if (t?.unread) { t.unread = 0; paintRail(); paintThreads(); }
  } catch (error) {
    if (!root || seq !== S.seq || S.dm !== dm) return;
    if (dm.loading) replace(root.stream.el, errorState(error, () => openDM(dm.uid)));
  }
}

function dmFoot(dm) {
  if (dm.note) return composerNote(dm.note);
  let typedAt = 0;
  return composer({
    placeholder: `${S.peer.username} için mesaj yaz…`, maxLength: DM_MAX, optimistic: true,
    onSend: (text) => { typedAt = 0; sendDM(dm, text); },
    onTyping: () => { if (Date.now() - typedAt > 2500) { typedAt = Date.now(); send('dm:typing', { to: dm.uid, typing: true }); } }
  });
}

function bubble(m, prev) {
  const mine = m.from === me();
  const cont = !!prev && prev.from === m.from && m.at - prev.at < GROUP_MS;
  const row = h('div', { class: `dm-row ${mine ? 'is-mine' : ''} ${cont ? 'is-cont' : ''}`.replace(/\s+/g, ' ').trim(), data: { id: m.id } });
  if (m.state) row.classList.add(`is-${m.state}`);
  append(row, [
    h('div', { class: 'dm-bubble' }, m.text, h('span', { class: 'dm-time' }, clock(m.at), m.state === 'sending' ? icon('clock') : null)),
    m.state === 'failed' ? h('button', { class: 'dm-retry', type: 'button', on: { click: () => { const dm = S.dm; dm.items = dm.items.filter((x) => x !== m); row.remove(); sendDM(dm, m.text, m.cid); } } }, icon('rotate-ccw'), h('span', {}, `${m.error} Tekrar dene`)) : null
  ]);
  return row;
}

function paintDM({ keep = false } = {}) {
  const dm = S.dm; const st = root?.stream; if (!dm || !st) return;
  const fromEnd = st.el.scrollHeight - st.el.scrollTop;
  replace(st.el, dm.items.length ? groupNodes(dm.items, bubble) : h('div', { class: 'soc-empty' }, h('span', { class: 'soc-empty-ico', 'aria-hidden': 'true' }, icon('message-circle')), h('strong', {}, 'Merhaba de'), h('span', {}, 'Bu sohbette henüz mesaj yok.')));
  if (dm.hasMore) st.el.prepend(h('div', { class: 'soc-older' }, dm.older ? h('span', { class: 'spinner' }) : 'Eski mesajlar için yukarı kaydır'));
  paintSeen();
  if (keep) st.el.scrollTop = st.el.scrollHeight - fromEnd; else toBottom(st.el);
  st.sync();
}

/** Son mesaj bizimse ve karşı taraf okuduysa altına "Görüldü" yazılır. */
function paintSeen() {
  const dm = S.dm; const el = root?.stream?.el; if (!dm || !el) return;
  el.querySelector('.dm-seen')?.remove();
  const last = dm.items[dm.items.length - 1];
  if (last && !last.state && last.from === me() && dm.peerUnread === 0) el.append(h('div', { class: 'dm-seen' }, icon('check'), 'Görüldü'));
}

function appendDM(m) {
  const dm = S.dm; const st = root.stream;
  const prev = dm.items[dm.items.length - 2] || null;
  const newDay = !prev || dayLabel(prev.at) !== dayLabel(m.at);
  const mine = m.from === me();
  const stick = mine || nearBottom(st.el);
  if (!prev) replace(st.el);
  if (newDay) st.el.append(h('div', { class: 'soc-day' }, h('span', {}, dayLabel(m.at))));
  const el = bubble(m, newDay ? null : prev);
  el.classList.add('is-new');
  st.el.append(el);
  paintSeen();
  if (stick) toBottom(st.el, true); else st.miss();
}

let tmpId = 0;
const newCid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
/** cid: tekrar denemede aynı kalır; sunucu mesajı ikinci kez yazmaz, ilkini döndürür. */
async function sendDM(dm, text, cid = newCid()) {
  const tmp = { id: `tmp${++tmpId}`, cid, from: me(), to: dm.uid, text, at: serverNow(), state: 'sending' };
  dm.items.push(tmp);
  if (S.dm === dm) appendDM(tmp);
  const r = await request('dm:send', { to: dm.uid, text, cid });
  if (r.ok) { settleDM(dm, r.item, cid); return; }
  if (tmp.state !== 'sending') return;
  tmp.state = 'failed'; tmp.error = r.message;
  if (root && S.dm === dm) { const i = dm.items.indexOf(tmp); root.stream.el.querySelector(`[data-id="${tmp.id}"]`)?.replaceWith(bubble(tmp, dm.items[i - 1])); toBottom(root.stream.el); }
  sound.play('lose');
}

/** Yoldaki balon, sunucudan gelen kesin mesajla yer değiştirir (yanıt ve soket olayı hangi sırayla gelirse gelsin). */
function settleDM(dm, item, cid) {
  const target = cid ? dm.items.find((m) => m.cid === cid && m.state) : null;
  if (dm.items.some((m) => m.id === item.id)) {
    // Geçmiş yeniden yüklenirken kesin mesaj zaten gelmiş: yoldaki balon kaldırılır
    if (target) { dm.items = dm.items.filter((m) => m !== target); if (root && S.dm === dm) root.stream.el.querySelector(`[data-id="${target.id}"]`)?.remove(); }
    return;
  }
  if (!target) { dm.items.push(item); dm.peerUnread += 1; if (root && S.dm === dm) appendDM(item); return; }
  const oldId = target.id;
  delete target.state; delete target.error;
  Object.assign(target, item);
  dm.peerUnread += 1;
  if (!root || S.dm !== dm) return;
  const i = dm.items.indexOf(target);
  root.stream.el.querySelector(`[data-id="${oldId}"]`)?.replaceWith(bubble(target, dm.items[i - 1]));
}

async function loadOlder(dm) {
  if (!root || S.dm !== dm || dm.loading || dm.older || !dm.hasMore) return;
  const first = dm.items.find((m) => !m.state); if (!first) return;
  dm.older = true;
  const seq = S.seq;
  try {
    const r = await api.get(`/api/social/dm/${encodeURIComponent(dm.uid)}?before=${first.at}`);
    if (seq !== S.seq || S.dm !== dm) return;
    const known = new Set(dm.items.map((m) => m.id));
    dm.items = [...r.items.filter((m) => !known.has(m.id)), ...dm.items];
    dm.hasMore = r.hasMore;
  } catch (error) { toastError(error, 'Eski mesajlar yüklenemedi'); } finally { dm.older = false; }
  if (seq === S.seq && S.dm === dm) paintDM({ keep: true });
}

/* ------------------------------ Arkadaşlar ------------------------------ */
function personRow(f, onClick, extra = null) {
  const open = (e) => { if (!e.target.closest('.soc-item-actions')) onClick(); };
  return h('div', { class: 'soc-item', role: 'button', tabindex: '0', data: { uid: f.uid }, 'aria-current': String(S.peer?.uid === f.uid), on: { click: open, keydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); onClick(); } } } },
    avatar({ avatar: f.avatar, frame: f.frame, size: 44, online: f.online ?? null }),
    h('span', { class: 'soc-item-text' }, h('span', { class: 'soc-item-name' }, f.username), h('span', { class: `soc-item-sub ${f.online ? 'is-online' : ''}`.trim() }, f.online ? (f.activityLabel || 'Çevrimiçi') : `Seviye ${f.level}`)),
    extra || h('span', { class: 'badge-level' }, String(f.level)));
}

function paintFriends() {
  const all = friendList();
  const title = h('div', { class: 'soc-list-title' }, h('span', {}, `Arkadaşlar (${all.length})`), h('button', { class: 'btn btn-line btn-xs', type: 'button', on: { click: () => go('search') } }, icon('user-plus', 'i-sm'), 'Ekle'));
  if (!S.friends) { paintList(title, S.friendsError ? errorState(S.friendsError, () => reload(loadFriends)) : skeleton()); return; }
  if (!all.length) { paintList(title, emptyRow('users', 'Henüz arkadaşın yok', 'Kullanıcı adıyla arayıp ekleyebilirsin.', h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: () => go('search') } }, icon('search'), 'Oyuncu bul'))); return; }
  const rows = () => {
    const q = S.friendFilter.toLocaleLowerCase('tr');
    const list = all.filter((f) => !q || f.username.toLocaleLowerCase('tr').includes(q)).sort((a, b) => a.username.localeCompare(b.username, 'tr'));
    if (!list.length) return [emptyRow('user-x', '', 'Bu adla arkadaşın yok.')];
    const group = (label, people) => (people.length ? [h('div', { class: 'soc-section-label' }, `${label} (${people.length})`), people.map((f) => personRow(f, () => showFriend(f)))] : null);
    return [group('Çevrimiçi', list.filter((f) => f.online)), group('Çevrimdışı', list.filter((f) => !f.online))];
  };
  const keep = document.activeElement?.id === 'socFriendFilter';
  const input = all.length > 6 ? h('input', { class: 'input', id: 'socFriendFilter', type: 'search', placeholder: 'Arkadaşlarında ara…', value: S.friendFilter, 'aria-label': 'Arkadaşlarında ara', on: { input: (e) => { S.friendFilter = e.target.value.trim(); replace(root.list.querySelector('.soc-list-body'), rows()); } } }) : null;
  paintList([title, input], rows());
  if (keep && input) { input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length); }
}

async function showFriend(f) {
  S.tab = 'friends';
  const seq = ++S.seq;
  S.peer = f; S.dm = null;
  paintFriends();
  const stats = h('div', { class: 'stat-grid friend-stats' }, [1, 2, 3].map(() => h('div', { class: 'stat skel' })));
  const after = async (job) => { if (await job) { await loadFriends(); if (root) go('friends'); } };
  replace(root.main,
    mainHead({ title: f.username, back: toList, sub: f.online ? (f.activityLabel || 'Çevrimiçi') : 'Çevrimdışı' }),
    h('div', { class: 'friend-panel' },
      h('div', { class: 'friend-hero' }, avatar({ avatar: f.avatar, frame: f.frame, size: 116, online: !!f.online }), h('div', { class: 'profile-name' }, f.username), h('div', { class: 'profile-sub' }, `Seviye ${f.level}${f.since ? ` · ${timeAgo(f.since)} arkadaş oldunuz` : ''}`)),
      stats,
      h('div', { class: 'friend-actions' },
        h('button', { class: 'btn btn-gold', type: 'button', on: { click: () => openDM(f.uid) } }, icon('message-circle'), 'Mesaj gönder'),
        h('button', { class: 'btn btn-line', type: 'button', on: { click: () => inviteFlow(f) } }, icon('swords'), 'Oyuna davet et')),
      h('div', { class: 'friend-actions is-minor' },
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => openPlayer(f.uid) } }, icon('user'), 'Profil'),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => after(removeFriend(f)) } }, icon('user-x'), 'Arkadaşlıktan çıkar'),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => after(blockUser(f)) } }, icon('ban'), 'Engelle'))));
  showMain(true);
  try {
    const { player } = await api.get(`/api/public/player/${encodeURIComponent(f.uid)}`, { auth: false });
    if (!root || seq !== S.seq) return;
    const s = player.stats;
    const cell = (label, value) => h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value));
    replace(stats, cell('Oyun', fmtNum(s.played)), cell('Galibiyet', fmtNum(s.wins)), cell('Crash en iyi', s.crash.best ? fmtMult(s.crash.best) : '—'));
  } catch (_) { if (root && seq === S.seq) stats.remove(); }
}

/* ------------------------------ İstekler ve davetler ------------------------------ */
let inviteTimer = 0;
/** Saniyede bir yalnızca davetlerin süre yazısı değişir; dolan davet listeden ve sayaçtan düşer. */
function tickInvites() {
  clearTimeout(inviteTimer);
  if (!root || !S.invites.length) return;
  const now = serverNow();
  const open = S.invites.filter((i) => i.expiresAt > now);
  if (open.length < S.invites.length) { S.invites = open; repaintInvites(); }
  root.list.querySelectorAll('[data-ends]').forEach((el) => { el.textContent = countdown(Number(el.dataset.ends) - now); });
  inviteTimer = setTimeout(tickInvites, 1000);
}
function repaintInvites() { if (!root) return; paintRail(); if (S.tab === 'requests') paintRequests(); }

function paintRequests() {
  const inc = S.friends?.incoming || [];
  const out = S.friends?.outgoing || [];
  const refresh = async () => { await loadFriends(); repaintInvites(); };
  const answer = (f, accept) => (e) => withLoading(e.currentTarget, async () => { if (await respondRequest(f, accept)) await refresh(); });
  const cancel = (f) => (e) => withLoading(e.currentTarget, async () => { try { await api.post('/api/social/friends/remove', { uid: f.uid }); await refresh(); } catch (error) { toastError(error); } });
  const answerInvite = (inv, accept) => (e) => withLoading(e.currentTarget, async () => {
    try {
      await api.post(`/api/social/invite/${inv.id}/respond`, { accept });
      if (accept) { location.href = `/games/${inv.game}/?join=${inv.roomCode}`; return; }
    } catch (error) {
      toastError(error);
      if (error.status !== 404) return; // davet hâlâ geçerli, yeniden denenebilir
    }
    S.invites = S.invites.filter((x) => x !== inv);
    repaintInvites();
  });
  const none = (text) => h('p', { class: 'soc-none' }, text);
  paintList(h('div', { class: 'soc-list-title' }, h('span', {}, 'İstekler ve davetler')),
    S.invites.length ? [h('div', { class: 'soc-section-label' }, `Oyun davetleri (${S.invites.length})`), S.invites.map((i) => h('div', { class: 'soc-item soc-invite' },
      avatar({ avatar: i.from.avatar, frame: i.from.frame, size: 44 }),
      h('span', { class: 'soc-item-text' }, h('span', { class: 'soc-item-name' }, i.from.username), h('span', { class: 'soc-item-sub' }, `${GAME_NAMES[i.game]}, ${fmtNum(i.bet)} MC · `, h('span', { class: 'num', data: { ends: i.expiresAt } }, countdown(i.expiresAt - serverNow())))),
      h('div', { class: 'soc-item-actions' }, h('button', { class: 'btn btn-gold btn-xs', type: 'button', on: { click: answerInvite(i, true) } }, 'Katıl'), h('button', { class: 'btn btn-line btn-xs', type: 'button', on: { click: answerInvite(i, false) } }, 'Reddet'))))] : null,
    h('div', { class: 'soc-section-label' }, `Gelen istekler (${inc.length})`),
    !S.friends ? (S.friendsError ? errorState(S.friendsError, () => reload(loadFriends)) : skeleton(2)) : inc.length ? inc.map((f) => personRow(f, () => openPlayer(f.uid), h('div', { class: 'soc-item-actions' },
      h('button', { class: 'btn btn-gold btn-xs', type: 'button', on: { click: answer(f, true) } }, 'Kabul'),
      h('button', { class: 'btn btn-line btn-xs', type: 'button', on: { click: answer(f, false) } }, 'Reddet')))) : none('Bekleyen istek yok.'),
    h('div', { class: 'soc-section-label' }, `Gönderilen istekler (${out.length})`),
    out.length ? out.map((f) => personRow(f, () => openPlayer(f.uid), h('div', { class: 'soc-item-actions' }, h('button', { class: 'btn btn-line btn-xs', type: 'button', on: { click: cancel(f) } }, 'Geri çek')))) : S.friends ? none('Gönderilmiş istek yok.') : null);
}

/* ------------------------------ Oyuncu arama ------------------------------ */
function viewSearch() {
  const input = h('input', { class: 'input', type: 'search', placeholder: 'Kullanıcı adı ara…', maxlength: 16, value: S.searchText, 'aria-label': 'Kullanıcı adı ara', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
  const hint = () => emptyRow('search', '', 'En az 2 harf yaz.');
  let run = 0;
  const load = async () => {
    const q = S.searchText = input.value.trim();
    const body = root?.list.querySelector('.soc-list-body');
    if (!body || S.tab !== 'search') return;
    const id = ++run;
    if (q.length < 2) { replace(body, hint()); return; }
    if (!body.querySelector('.soc-item')) replace(body, skeleton(3));
    try {
      const { items } = await api.get(`/api/social/search?q=${encodeURIComponent(q)}`);
      if (id !== run || !root || S.tab !== 'search') return;
      replace(body, items.length ? items.map((u) => personRow(u, () => openPlayer(u.uid), relationAction(u, load))) : emptyRow('user-x', '', 'Bu adla oyuncu bulunamadı.'));
    } catch (error) { if (id === run && root && S.tab === 'search') replace(body, errorState(error, load)); }
  };
  input.addEventListener('input', debounce(load, 260));
  paintList([h('div', { class: 'soc-list-title' }, h('span', {}, 'Oyuncu bul')), input], hint());
  root.rerunSearch = load;
  if (S.searchText) load();
  if (!touchOnly()) setTimeout(() => input.focus({ preventScroll: true }), 50);
}
function relationAction(u, done) {
  if (u.relation === 'friend') return h('div', { class: 'soc-item-actions' }, h('button', { class: 'btn btn-line btn-xs', type: 'button', on: { click: () => openDM(u.uid) } }, 'Mesaj'));
  if (u.relation === 'outgoing') return h('span', { class: 'chip' }, 'İstek gitti');
  return h('div', { class: 'soc-item-actions' }, h('button', { class: 'btn btn-gold btn-xs', type: 'button', on: { click: (e) => withLoading(e.currentTarget, async () => { if (await addFriend(u)) { await loadFriends(); paintRail(); await done(); } }) } }, u.relation === 'incoming' ? 'Kabul' : 'Ekle'));
}

/* ------------------------------ Engellenenler ------------------------------ */
async function viewBlocked(seq) {
  const title = h('div', { class: 'soc-list-title' }, h('span', {}, 'Engellenenler'));
  paintList(title, skeleton(3));
  try {
    const { items } = await api.get('/api/social/blocked');
    if (!root || seq !== S.seq) return;
    paintList(title, items.length ? items.map((u) => personRow(u, () => openPlayer(u.uid), h('div', { class: 'soc-item-actions' }, h('button', { class: 'btn btn-line btn-xs', type: 'button', on: { click: (e) => withLoading(e.currentTarget, () => unblockUser(u)) } }, 'Kaldır')))) : emptyRow('shield-check', '', 'Engellediğin kimse yok.'));
  } catch (error) { if (root && seq === S.seq) paintList(title, errorState(error, () => go('blocked'))); }
}

/* ------------------------------ Gezinme ------------------------------ */
const openPlayer = (uid) => openPlayerCard(uid, { onMessage: (p) => openDM(p.uid) });

/** Listeyi besleyen veriyi yeniden ister ve açık görünümü tazeler. */
async function reload(...loaders) {
  await Promise.all(loaders.map((fn) => fn()));
  repaintList();
  paintPeerHead(); // davet düğmesi arkadaşlığa bağlı
}
function repaintList() {
  if (!root) return;
  paintRail();
  if (S.tab === 'global') paintOnlineList();
  else if (S.tab === 'dm') paintThreads();
  else if (S.tab === 'friends') paintFriends();
  else if (S.tab === 'requests') paintRequests();
}

function go(tab) {
  if (!root) return;
  root.emoji?.close();
  if (S.tab === 'global' && tab !== 'global') send('chat:global:leave');
  S.tab = tab; S.peer = null; S.dm = null; root.stream = null;
  const seq = ++S.seq;
  paintRail();
  if (tab === 'global') { viewGlobal(seq); return; }
  showMain(false);
  welcome(tab);
  if (tab === 'dm') { paintThreads(); reload(loadThreads); }
  else if (tab === 'friends') { S.friendFilter = ''; paintFriends(); }
  else if (tab === 'requests') { paintRequests(); reload(loadInvites, loadFriends); }
  else if (tab === 'search') viewSearch();
  else if (tab === 'blocked') viewBlocked(seq);
}

/* ------------------------------ Anlık olaylar ------------------------------ */
function onDM({ item, from, cid }) {
  const mine = item.from === me();
  const peerUid = mine ? item.to : item.from;
  const viewing = S.dm?.uid === peerUid;
  const last = { text: item.text, from: item.from, at: item.at };
  const t = S.threads?.find((x) => x.peer.uid === peerUid);
  const peer = findPeer(peerUid) || (mine ? (viewing ? S.peer : null) : { ...from, online: true });
  if (t) {
    Object.assign(t, { last, updatedAt: item.at, typing: false });
    if (!viewing && !mine) t.unread += 1;
  } else if (S.threads && peer) S.threads.push({ peer, last, unread: viewing || mine ? 0 : 1, updatedAt: item.at });
  else reload(loadThreads); // liste henüz gelmedi ya da başka cihazdan yeni birine yazıldı
  S.threads?.sort((a, b) => b.updatedAt - a.updatedAt);
  if (viewing) {
    if (mine) settleDM(S.dm, item, cid);
    else if (!S.dm.items.some((m) => m.id === item.id)) {
      S.dm.items.push(item);
      if (!S.dm.loading) appendDM(item);
      root.typing.textContent = '';
      if (document.visibilityState === 'visible') api.post(`/api/social/dm/${encodeURIComponent(peerUid)}/read`).catch(() => null);
    }
  }
  if (!mine && (!viewing || document.visibilityState !== 'visible')) sound.play('notify');
  paintRail();
  if (S.tab === 'dm') paintThreads();
}

const typingTimers = new Map();
function onTyping({ from, typing }) {
  const t = S.threads?.find((x) => x.peer.uid === from);
  const paint = (on1) => {
    if (!root) return;
    if (t && t.typing !== on1) { t.typing = on1; if (S.tab === 'dm') paintThreads(); }
    if (S.dm?.uid === from) replace(root.typing, on1 ? [h('span', { class: 'soc-dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), `${S.peer.username} yazıyor`] : null);
  };
  clearTimeout(typingTimers.get(from));
  paint(typing);
  if (typing) typingTimers.set(from, setTimeout(() => paint(false), 3500));
}

function onPresence({ uid, online, activity, activityLabel }) {
  const patch = { online, activity, activityLabel: online ? activityLabel : '' };
  const f = friendList().find((x) => x.uid === uid); if (f) Object.assign(f, patch);
  const t = S.threads?.find((x) => x.peer.uid === uid); if (t) Object.assign(t.peer, patch);
  if (S.friends) S.friends.counts.online = friendList().filter((x) => x.online).length;
  if (S.peer?.uid === uid) {
    Object.assign(S.peer, patch);
    if (S.dm) paintPeerHead();
    else if (S.tab === 'friends') { const sub = root.main.querySelector('.soc-main-sub'); if (sub) sub.textContent = online ? patch.activityLabel : 'Çevrimdışı'; root.main.querySelector('.friend-hero .presence')?.classList.toggle('is-on', online); }
  }
  repaintList();
}

function wire() {
  const own = (off) => S.cleanup.push(off);
  let wasOnline = null;
  own(onStatus((s) => {
    const online = s === 'online';
    root?.shell.classList.toggle('is-offline', s === 'offline' || s === 'connecting');
    if (online && wasOnline === false && root) {
      // Kopukluk sırasında kaçan mesajlar ve durumlar sunucudan yeniden alınır
      reload(loadFriends, loadThreads, loadInvites);
      if (S.tab === 'global') { send('chat:global:join'); loadGlobal(S.seq); }
      if (S.dm) loadDM(S.seq);
    }
    wasOnline = online;
  }));
  own(onSocket('chat:global:new', addGlobal));
  own(onSocket('chat:global:deleted', ({ id }) => dropGlobal(id)));
  own(onSocket('chat:global:cleared', () => { S.global = []; paintGlobal(); if (S.late) loadGlobal(S.seq); }));
  own(on('dm:new', onDM));
  own(onSocket('dm:typing', onTyping));
  own(onSocket('dm:read', ({ uid }) => { if (S.dm?.uid === uid) { S.dm.peerUnread = 0; paintSeen(); if (root && nearBottom(root.stream.el)) toBottom(root.stream.el, true); } }));
  own(onSocket('dm:seen', ({ uid }) => { const t = S.threads?.find((x) => x.peer.uid === uid); if (t?.unread) { t.unread = 0; paintRail(); if (S.tab === 'dm') paintThreads(); } }));
  own(on('presence', onPresence));
  own(on('friends:changed', async () => { await reload(loadFriends); if (S.tab === 'search') root?.rerunSearch(); if (S.dm) loadDM(S.seq); }));
  own(on('blocked:changed', async () => {
    await Promise.all([loadFriends(), loadThreads()]);
    if (!root) return;
    if (S.tab === 'blocked') { go('blocked'); return; }
    if (S.tab === 'global') paintGlobal();
    if (S.tab === 'search') root.rerunSearch();
    if (S.dm && isBlocked(S.dm.uid)) { go('dm'); return; }
    if (S.dm) loadDM(S.seq);
    repaintList();
  }));
  own(on('notify', (item) => { if (item.type === 'invite') loadInvites().then(repaintInvites); }));
  own(on('config', () => { if (!root || S.tab !== 'global') return; const foot = root.main.querySelector('.composer, .composer-note'); if (foot && !foot.querySelector('textarea')?.value) foot.replaceWith(globalFoot()); const sub = root.main.querySelector('.soc-main-sub'); if (sub) sub.textContent = globalSub(); }));
  own(on('auth', () => { if (state.auth.status !== 'ready') closeSocial(); }));
  const onVisible = () => { if (document.visibilityState === 'visible' && S.dm) api.post(`/api/social/dm/${encodeURIComponent(S.dm.uid)}/read`).catch(() => null); };
  document.addEventListener('visibilitychange', onVisible);
  own(() => document.removeEventListener('visibilitychange', onVisible));
  own(() => clearTimeout(inviteTimer));
}

export async function openSocial(tab = 'global', { uid = '' } = {}) {
  const target = TABS.some(([id]) => id === tab) ? tab : 'global';
  await ensureStyles();
  if (!state.profile) return; // stil yüklenirken çıkış yapıldı
  const opening = !root;
  if (opening) {
    if (S.uid !== me()) Object.assign(S, blank(), { uid: me() });
    state.socialOpen = true;
    root = build();
    buildRail();
    S.tab = target;
    wire();
  }
  if (target === 'dm' && uid) openDM(uid); else go(target);
  if (opening) reload(loadFriends, loadThreads, loadInvites);
}
