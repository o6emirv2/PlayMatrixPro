/* Sosyal Merkez: genel sohbet, özel mesajlar, arkadaşlar, istekler, oyuncu arama, engellenenler, oyun daveti. */
import { h, icon, fmtNum, timeAgo, clock, debounce, withLoading } from '../core/dom.js?v=5';
import { api } from '../core/api.js?v=5';
import { state, on, setUnread } from '../core/store.js?v=5';
import { onSocket, request, send } from '../core/socket.js?v=5';
import { toast, toastError, avatar, confirmDialog, openModal } from '../core/ui.js?v=5';
import { sound } from '../core/sound.js?v=5';
import { openPlayerCard } from '../home/panels.js?v=5';

let root = null;
let ui = null;
const S = { tab: 'global', friends: null, threads: [], peer: null, global: [], dm: [], search: [], blocked: [], typingTimer: null, cleanup: [] };

function ensureStyles() {
  if (document.querySelector('link[data-social-css]')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: `${new URL('../../css/social.css', import.meta.url).pathname}?v=5`, 'data-social-css': '' }));
}

const isBlocked = (uid) => (state.profile?.blocked || []).includes(uid);
const dayLabel = (ts) => {
  const d = new Date(ts); const now = new Date();
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, now)) return 'Bugün';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (same(d, y)) return 'Dün';
  return d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' });
};

/* ---------------- İskelet ---------------- */
function build() {
  const rail = h('nav', { class: 'soc-rail', 'aria-label': 'Sosyal bölümler' });
  const list = h('section', { class: 'soc-list' });
  const main = h('section', { class: 'soc-main' });
  const shell = h('div', { class: 'social', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Sosyal Merkez' }, rail, list, main);
  const overlay = h('div', { class: 'overlay social-overlay' }, shell);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
  document.documentElement.style.overflow = 'hidden';
  return { overlay, shell, rail, list, main };
}

function onKey(e) { if (e.key === 'Escape' && root) close(); }

function close() {
  if (!root) return;
  S.cleanup.forEach((fn) => fn());
  S.cleanup = [];
  send('chat:global:leave');
  document.removeEventListener('keydown', onKey);
  root.overlay.classList.add('is-leaving');
  const el = root.overlay;
  setTimeout(() => el.remove(), 180);
  document.documentElement.style.overflow = '';
  root = null;
}

const TABS = [
  ['global', 'messages-square', 'Genel sohbet'],
  ['dm', 'message-circle', 'Mesajlar'],
  ['friends', 'users', 'Arkadaşlar'],
  ['requests', 'user-plus', 'İstekler'],
  ['search', 'search', 'Oyuncu bul'],
  ['blocked', 'ban', 'Engellenenler']
];

function renderRail() {
  const counts = {
    dm: S.threads.reduce((sum, t) => sum + (t.unread || 0), 0),
    requests: S.friends?.counts?.incoming || 0,
    friends: S.friends?.counts?.online || 0
  };
  root.rail.replaceChildren(
    h('div', { class: 'soc-brand' }, h('h2', {}, 'Sosyal Merkez'), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Kapat', on: { click: close } }, icon('x'))),
    ...TABS.map(([id, ic, label]) => h('button', { class: 'soc-tab', type: 'button', 'aria-selected': String(S.tab === id), title: label, on: { click: () => switchTab(id) } },
      icon(ic), h('span', {}, label),
      counts[id] ? h('span', { class: `count ${id === 'friends' ? 'is-soft' : ''}` }, id === 'friends' ? `${counts[id]}` : counts[id] > 9 ? '9+' : String(counts[id])) : null)),
    h('div', { class: 'soc-rail-foot' }, `Genel sohbet ${state.config?.chat?.retentionDays || 7} gün, özel mesajlar ${state.config?.chat?.dmRetentionDays || 30} gün saklanır.`));
  const dm = counts.dm;
  setUnread({ dm });
}

function showMain(on = true) { root.shell.classList.toggle('show-main', on); }

function mainHead({ title, sub = '', av = null, actions = [] }) {
  return h('div', { class: 'soc-main-head' },
    h('button', { class: 'icon-btn soc-back', type: 'button', 'aria-label': 'Geri', on: { click: () => showMain(false) } }, icon('chevron-left')),
    av, h('div', { class: 'soc-main-title' }, h('strong', {}, title), sub ? h('span', {}, sub) : null), ...actions);
}

/* ---------------- Veri ---------------- */
async function loadFriends() {
  try { S.friends = await api.get('/api/social/friends'); } catch (e) { S.friends = S.friends || { friends: [], incoming: [], outgoing: [], counts: {} }; }
}
async function loadThreads() {
  try { const r = await api.get('/api/social/dm'); S.threads = r.items; } catch (_) { /* yoksay */ }
}

/* ---------------- Genel sohbet ---------------- */
function renderGlobalList() {
  const online = (S.friends?.friends || []).filter((f) => f.online);
  root.list.replaceChildren(
    h('div', { class: 'soc-list-head' }, h('div', { class: 'soc-list-title' }, 'Çevrimiçi arkadaşlar', h('span', { class: 'chip' }, String(online.length)))),
    h('div', { class: 'soc-list-body' },
      online.length ? online.map((f) => friendRow(f, () => openDM(f.uid))) : h('div', { class: 'empty' }, icon('users'), h('span', {}, 'Şu an çevrimiçi arkadaşın yok.')),
      h('div', { class: 'soc-section-label' }, 'Sohbet kuralları'),
      h('div', { class: 'faint', style: { padding: '0 10px 12px', 'font-size': '13px', 'line-height': '1.5' } }, 'Saygılı ol, kişisel bilgi paylaşma, reklam ve bağlantı gönderme. Uygunsuz mesajları bayrak simgesiyle bildir.')));
}

function msgEl(m, prev) {
  const mine = m.uid === state.profile?.uid;
  const cont = prev && prev.uid === m.uid && m.at - prev.at < 3 * 60000;
  const tools = h('div', { class: 'msg-tools' });
  if (mine && Date.now() - m.at < 10 * 60000) tools.append(h('button', { type: 'button', title: 'Sil', 'aria-label': 'Mesajı sil', on: { click: async () => { try { await api.del(`/api/social/global/${m.id}`); } catch (e) { toastError(e); } } } }, icon('trash-2')));
  if (!mine) tools.append(h('button', { type: 'button', title: 'Bildir', 'aria-label': 'Mesajı bildir', on: { click: () => reportFlow({ targetUid: m.uid, username: m.username, scope: 'global', messageId: m.id, text: m.text }) } }, icon('flag')));
  return h('div', { class: `msg ${mine ? 'is-mine' : ''} ${cont ? 'is-cont' : ''}`, data: { id: m.id } },
    h('button', { class: 'msg-av', type: 'button', 'aria-label': `${m.username} profili`, on: { click: () => openPlayer(m.uid) } }, avatar({ avatar: m.avatar, frame: m.frame, size: 36 })),
    h('div', {},
      h('div', { class: 'msg-head' }, h('button', { class: 'msg-name', type: 'button', on: { click: () => openPlayer(m.uid) } }, m.username), h('span', { class: 'badge-level' }, m.level || 1), h('span', { class: 'msg-time' }, clock(m.at))),
      h('div', { class: 'msg-text' }, m.text)),
    tools);
}

function renderGlobalStream(stream) {
  const items = S.global.filter((m) => !isBlocked(m.uid));
  const nodes = [];
  let prev = null; let lastDay = '';
  for (const m of items) {
    const d = dayLabel(m.at);
    if (d !== lastDay) { nodes.push(h('div', { class: 'soc-day' }, d)); lastDay = d; prev = null; }
    nodes.push(msgEl(m, prev)); prev = m;
  }
  stream.replaceChildren(...(nodes.length ? nodes : [h('div', { class: 'soc-empty' }, icon('messages-square'), h('strong', {}, 'Sohbet sessiz'), h('span', {}, 'İlk mesajı sen yaz.'))]));
  stream.scrollTop = stream.scrollHeight;
}

function composer({ placeholder, maxLength, onSend, note = null, onTyping = null }) {
  if (note) return h('div', { class: 'composer-note' }, note);
  const ta = h('textarea', { class: 'textarea', rows: 1, maxlength: maxLength, placeholder, 'aria-label': placeholder });
  const btn = h('button', { class: 'btn btn-gold btn-icon', type: 'button', 'aria-label': 'Gönder' }, icon('send'));
  const counter = h('span', {}, `0/${maxLength}`);
  const meta = h('span', {}, 'Enter ile gönder, Shift+Enter yeni satır');
  const autosize = () => { ta.style.setProperty('height', '46px'); ta.style.setProperty('height', `${Math.min(140, ta.scrollHeight + 2)}px`); counter.textContent = `${ta.value.length}/${maxLength}`; };
  const submit = async () => {
    const text = ta.value.trim();
    if (!text) return;
    btn.disabled = true;
    const ok = await onSend(text).finally(() => { btn.disabled = false; });
    if (ok) { ta.value = ''; autosize(); ta.focus(); }
  };
  ta.addEventListener('input', () => { autosize(); onTyping?.(); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
  btn.addEventListener('click', submit);
  setTimeout(() => ta.focus({ preventScroll: true }), 60);
  return h('div', { class: 'composer' }, h('div', { class: 'composer-row' }, ta, btn), h('div', { class: 'composer-meta' }, meta, counter));
}

async function renderGlobal() {
  renderGlobalList();
  const cfg = state.config?.chat || {};
  const stream = h('div', { class: 'soc-stream', role: 'log', 'aria-live': 'polite' });
  let note = null;
  if (!cfg.enabled) note = 'Genel sohbet şu an kapalı.';
  else if (state.profile?.muted) note = `Sohbet yetkin ${new Date(state.profile.muted.until).toLocaleString('tr-TR')} tarihine kadar kısıtlı.`;
  else if (cfg.requireVerified && !state.profile?.emailVerified) note = 'Genel sohbete yazmak için e-posta adresini doğrula.';
  root.main.replaceChildren(
    mainHead({ title: 'Genel sohbet', sub: `Yavaş mod: ${cfg.slowModeSec || 0} sn`, av: h('span', { class: 'game-ico' }, icon('messages-square')) }),
    stream,
    composer({ placeholder: 'Herkese yaz…', maxLength: cfg.maxLength || 280, note, onSend: async (text) => {
      const r = await request('chat:global:send', { text });
      if (!r.ok) { toast({ title: 'Mesaj gönderilemedi', body: r.message, tone: 'error' }); return false; }
      return true;
    } }));
  send('chat:global:join');
  try { const r = await api.get('/api/social/global'); S.global = r.items; } catch (_) { /* yoksay */ }
  if (S.tab === 'global') renderGlobalStream(stream);
  showMain(true);
}

/* ---------------- Özel mesajlar ---------------- */
function renderThreads() {
  const rows = S.threads.map((t) => h('button', { class: 'soc-item', type: 'button', 'aria-current': String(S.peer?.uid === t.peer.uid), on: { click: () => openDM(t.peer.uid) } },
    avatar({ avatar: t.peer.avatar, frame: t.peer.frame, size: 42, online: t.peer.online }),
    h('span', {}, h('div', { class: 'soc-item-name' }, t.peer.username), h('div', { class: 'soc-item-sub' }, t.last ? `${t.last.from === state.profile?.uid ? 'Sen: ' : ''}${t.last.text}` : 'Mesaj yok')),
    h('span', { class: 'soc-item-side' }, t.updatedAt ? timeAgo(t.updatedAt) : '', t.unread ? h('span', { class: 'soc-unread' }, t.unread > 9 ? '9+' : String(t.unread)) : null)));
  root.list.replaceChildren(
    h('div', { class: 'soc-list-head' }, h('div', { class: 'soc-list-title' }, 'Mesajlar', h('button', { class: 'btn btn-ghost btn-xs', type: 'button', on: { click: () => switchTab('friends') } }, icon('plus', 'i-sm'), 'Yeni'))),
    h('div', { class: 'soc-list-body' }, rows.length ? rows : h('div', { class: 'empty' }, icon('message-circle'), h('span', {}, state.config?.chat?.dmFriendsOnly ? 'Arkadaşlarına özel mesaj gönderebilirsin.' : 'Henüz mesajın yok.'))));
}

async function openDM(uid) {
  if (S.tab !== 'dm') { S.tab = 'dm'; renderRail(); renderThreads(); }
  let peer = S.threads.find((t) => t.peer.uid === uid)?.peer || (S.friends?.friends || []).find((f) => f.uid === uid);
  if (!peer) { try { const r = await api.get(`/api/public/player/${uid}`, { auth: false }); peer = r.player; } catch (e) { toastError(e); return; } }
  S.peer = peer;
  renderThreads();
  const stream = h('div', { class: 'soc-stream dm', role: 'log', 'aria-live': 'polite' }, h('div', { class: 'spinner', style: { margin: 'auto' } }));
  const typing = h('div', { class: 'typing', 'aria-live': 'polite' });
  let lastTypingSent = 0;
  root.main.replaceChildren(
    mainHead({ title: peer.username, sub: peer.online ? (peer.activityLabel || 'Çevrimiçi') : 'Çevrimdışı', av: avatar({ avatar: peer.avatar, frame: peer.frame, size: 40, online: peer.online }), actions: [
      h('button', { class: 'icon-btn', type: 'button', title: 'Oyuna davet et', 'aria-label': 'Oyuna davet et', on: { click: () => inviteFlow(peer) } }, icon('swords')),
      h('button', { class: 'icon-btn', type: 'button', title: 'Profil', 'aria-label': 'Profil', on: { click: () => openPlayer(peer.uid) } }, icon('user'))
    ] }),
    stream, typing,
    composer({ placeholder: `${peer.username} kullanıcısına yaz…`, maxLength: 500, onSend: async (text) => {
      const r = await request('dm:send', { to: peer.uid, text });
      if (!r.ok) { toast({ title: 'Mesaj gönderilemedi', body: r.message, tone: 'error' }); return false; }
      return true;
    }, onTyping: () => { if (Date.now() - lastTypingSent > 2500) { lastTypingSent = Date.now(); send('dm:typing', { to: peer.uid, typing: true }); } } }));
  showMain(true);
  try {
    const r = await api.get(`/api/social/dm/${uid}`);
    S.dm = r.items;
    renderDM(stream);
    const t = S.threads.find((x) => x.peer.uid === uid);
    if (t) { t.unread = 0; renderRail(); renderThreads(); }
  } catch (error) { stream.replaceChildren(h('div', { class: 'soc-empty' }, icon('circle-alert'), h('span', {}, error.message))); }
  ui.typing = typing;
  ui.dmStream = stream;
}

function renderDM(stream) {
  const me = state.profile?.uid;
  const nodes = [];
  let lastDay = '';
  for (const m of S.dm) {
    const d = dayLabel(m.at);
    if (d !== lastDay) { nodes.push(h('div', { class: 'soc-day' }, d)); lastDay = d; }
    nodes.push(h('div', { class: `dm-row ${m.from === me ? 'is-mine' : ''}` }, h('div', { class: 'dm-bubble' }, m.text, h('span', { class: 'dm-time' }, clock(m.at)))));
  }
  stream.replaceChildren(...(nodes.length ? nodes : [h('div', { class: 'soc-empty' }, icon('message-circle'), h('strong', {}, 'Merhaba de'), h('span', {}, 'Bu sohbette henüz mesaj yok.'))]));
  stream.scrollTop = stream.scrollHeight;
}

/* ---------------- Arkadaşlar ---------------- */
function friendRow(f, onClick, extra = null) {
  return h('div', { class: 'soc-item', role: 'button', tabindex: '0', 'aria-current': String(S.peer?.uid === f.uid), on: { click: (e) => { if (!e.target.closest('.soc-item-actions')) onClick(); }, keydown: (e) => { if (e.key === 'Enter') onClick(); } } },
    avatar({ avatar: f.avatar, frame: f.frame, size: 42, online: f.online }),
    h('span', {}, h('div', { class: 'soc-item-name' }, f.username), h('div', { class: `soc-item-sub ${f.online ? 'is-online' : ''}` }, f.online ? (f.activityLabel || 'Çevrimiçi') : `Seviye ${f.level}`)),
    extra || h('span'));
}

function renderFriendsList() {
  const fr = S.friends?.friends || [];
  root.list.replaceChildren(
    h('div', { class: 'soc-list-head' }, h('div', { class: 'soc-list-title' }, `Arkadaşlar (${fr.length})`, h('button', { class: 'btn btn-ghost btn-xs', type: 'button', on: { click: () => switchTab('search') } }, icon('user-plus', 'i-sm'), 'Ekle'))),
    h('div', { class: 'soc-list-body' }, fr.length ? fr.map((f) => friendRow(f, () => showFriend(f))) : h('div', { class: 'empty' }, icon('users'), h('strong', {}, 'Henüz arkadaşın yok'), h('span', {}, 'Oyuncu bul sekmesinden kullanıcı adıyla arayıp ekle.'))));
}

function showFriend(f) {
  S.peer = f;
  renderFriendsList();
  root.main.replaceChildren(
    mainHead({ title: f.username, sub: f.online ? (f.activityLabel || 'Çevrimiçi') : 'Çevrimdışı' }),
    h('div', { class: 'friend-panel' },
      avatar({ avatar: f.avatar, frame: f.frame, size: 112, online: f.online }),
      h('div', {}, h('div', { class: 'profile-name' }, f.username), h('div', { class: 'profile-sub' }, `Seviye ${f.level}${f.since ? `, ${timeAgo(f.since)} arkadaş oldunuz` : ''}`)),
      h('div', { class: 'friend-actions' },
        h('button', { class: 'btn btn-gold', type: 'button', on: { click: () => openDM(f.uid) } }, icon('message-circle'), 'Mesaj gönder'),
        h('button', { class: 'btn btn-line', type: 'button', on: { click: () => inviteFlow(f) } }, icon('swords'), 'Oyuna davet et'),
        h('button', { class: 'btn btn-line', type: 'button', on: { click: () => openPlayer(f.uid) } }, icon('user'), 'Profil')),
      h('div', { class: 'friend-actions' },
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => removeFriend(f) } }, icon('user-x'), 'Arkadaşlıktan çıkar'),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => blockUser(f) } }, icon('ban'), 'Engelle'))));
  showMain(true);
}

async function removeFriend(f) {
  if (!(await confirmDialog({ title: `${f.username} arkadaşlıktan çıkarılsın mı?`, body: 'Tekrar eklemek için yeni istek göndermen gerekir.', confirmText: 'Çıkar', danger: true }))) return;
  try { await api.post('/api/social/friends/remove', { uid: f.uid }); await loadFriends(); switchTab('friends'); toast({ title: 'Arkadaşlıktan çıkarıldı', tone: 'ok' }); } catch (e) { toastError(e); }
}

async function blockUser(f) {
  if (!(await confirmDialog({ title: `${f.username} engellensin mi?`, body: 'Sana mesaj ve istek gönderemez, genel sohbet mesajlarını görmezsin. Arkadaşlığınız da kaldırılır.', confirmText: 'Engelle', danger: true }))) return;
  try {
    await api.post('/api/social/block', { uid: f.uid });
    if (state.profile) state.profile.blocked = [...(state.profile.blocked || []), f.uid];
    await loadFriends(); switchTab('friends');
    toast({ title: `${f.username} engellendi`, tone: 'ok' });
  } catch (e) { toastError(e); }
}

/* ---------------- İstekler ---------------- */
function renderRequests() {
  const inc = S.friends?.incoming || [];
  const out = S.friends?.outgoing || [];
  const respond = async (f, accept, btn) => withLoading(btn, async () => {
    try { await api.post('/api/social/friends/respond', { uid: f.uid, accept }); await loadFriends(); renderRail(); renderRequests(); toast({ title: accept ? `${f.username} ile artık arkadaşsınız` : 'İstek reddedildi', tone: 'ok' }); } catch (e) { toastError(e); }
  });
  const cancel = async (f, btn) => withLoading(btn, async () => { try { await api.post('/api/social/friends/remove', { uid: f.uid }); await loadFriends(); renderRequests(); } catch (e) { toastError(e); } });
  root.list.replaceChildren(
    h('div', { class: 'soc-list-head' }, h('div', { class: 'soc-list-title' }, 'Arkadaşlık istekleri')),
    h('div', { class: 'soc-list-body' },
      h('div', { class: 'soc-section-label' }, `Gelen (${inc.length})`),
      inc.length ? inc.map((f) => friendRow(f, () => openPlayer(f.uid), h('div', { class: 'soc-item-actions' },
        h('button', { class: 'btn btn-gold btn-xs', type: 'button', on: { click: (e) => respond(f, true, e.currentTarget) } }, 'Kabul'),
        h('button', { class: 'btn btn-ghost btn-xs', type: 'button', on: { click: (e) => respond(f, false, e.currentTarget) } }, 'Reddet')))) : h('div', { class: 'faint', style: { padding: '4px 10px 10px', 'font-size': '13px' } }, 'Bekleyen istek yok.'),
      h('div', { class: 'soc-section-label' }, `Gönderilen (${out.length})`),
      out.length ? out.map((f) => friendRow(f, () => openPlayer(f.uid), h('div', { class: 'soc-item-actions' }, h('button', { class: 'btn btn-ghost btn-xs', type: 'button', on: { click: (e) => cancel(f, e.currentTarget) } }, 'Geri çek')))) : h('div', { class: 'faint', style: { padding: '4px 10px 10px', 'font-size': '13px' } }, 'Gönderilmiş istek yok.')));
  root.main.replaceChildren(mainHead({ title: 'İstekler' }), h('div', { class: 'soc-empty' }, icon('user-plus'), h('strong', {}, 'Masayı büyüt'), h('span', {}, 'Arkadaşlarınla özel mesajlaşabilir ve onları özel masalara davet edebilirsin.')));
}

/* ---------------- Oyuncu arama ---------------- */
function renderSearch() {
  const input = h('input', { class: 'input', type: 'search', placeholder: 'Kullanıcı adı ara…', maxlength: 16, 'aria-label': 'Kullanıcı adı ara' });
  const body = h('div', { class: 'soc-list-body' }, h('div', { class: 'empty' }, icon('search'), h('span', {}, 'En az 2 harf yaz.')));
  const run = debounce(async () => {
    const q = input.value.trim();
    if (q.length < 2) { body.replaceChildren(h('div', { class: 'empty' }, icon('search'), h('span', {}, 'En az 2 harf yaz.'))); return; }
    try {
      const r = await api.get(`/api/social/search?q=${encodeURIComponent(q)}`);
      if (!r.items.length) { body.replaceChildren(h('div', { class: 'empty' }, icon('user-x'), h('span', {}, 'Bu adla oyuncu bulunamadı.'))); return; }
      body.replaceChildren(...r.items.map((u) => {
        const btn = u.relation === 'none'
          ? h('button', { class: 'btn btn-gold btn-xs', type: 'button', on: { click: (e) => addFriend(u, e.currentTarget) } }, 'Ekle')
          : u.relation === 'incoming'
            ? h('button', { class: 'btn btn-gold btn-xs', type: 'button', on: { click: (e) => addFriend(u, e.currentTarget) } }, 'Kabul')
            : h('span', { class: 'chip' }, u.relation === 'friend' ? 'Arkadaş' : 'İstek gitti');
        return friendRow(u, () => openPlayer(u.uid), h('div', { class: 'soc-item-actions' }, btn));
      }));
    } catch (e) { body.replaceChildren(h('div', { class: 'empty' }, icon('circle-alert'), h('span', {}, e.message))); }
  }, 300);
  input.addEventListener('input', run);
  root.list.replaceChildren(h('div', { class: 'soc-list-head' }, h('div', { class: 'soc-list-title' }, 'Oyuncu bul'), input), body);
  root.main.replaceChildren(mainHead({ title: 'Oyuncu bul' }), h('div', { class: 'soc-empty' }, icon('search'), h('strong', {}, 'Rakibini bul'), h('span', {}, 'Kullanıcı adıyla ara, arkadaş olarak ekle, özel masaya çağır.')));
  setTimeout(() => input.focus(), 50);
}

async function addFriend(u, btn) {
  await withLoading(btn, async () => {
    try {
      const r = await api.post('/api/social/friends/request', { uid: u.uid });
      toast({ title: r.outcome === 'accepted' ? `${u.username} ile artık arkadaşsınız` : 'Arkadaşlık isteği gönderildi', tone: 'ok' });
      btn.replaceWith(h('span', { class: 'chip' }, r.outcome === 'accepted' ? 'Arkadaş' : 'İstek gitti'));
      await loadFriends(); renderRail();
    } catch (e) { toastError(e); }
  });
}

/* ---------------- Engellenenler ---------------- */
async function renderBlocked() {
  root.list.replaceChildren(h('div', { class: 'soc-list-head' }, h('div', { class: 'soc-list-title' }, 'Engellenenler')), h('div', { class: 'soc-list-body' }, h('div', { class: 'spinner', style: { margin: '20px auto' } })));
  root.main.replaceChildren(mainHead({ title: 'Engellenenler' }), h('div', { class: 'soc-empty' }, icon('ban'), h('strong', {}, 'Rahatsız edilme'), h('span', {}, 'Engellediğin oyuncular sana mesaj veya istek gönderemez.')));
  try {
    const r = await api.get('/api/social/blocked');
    const body = root.list.querySelector('.soc-list-body');
    body.replaceChildren(...(r.items.length ? r.items.map((u) => friendRow(u, () => openPlayer(u.uid), h('div', { class: 'soc-item-actions' }, h('button', { class: 'btn btn-line btn-xs', type: 'button', on: { click: async (e) => { await withLoading(e.currentTarget, async () => { await api.post('/api/social/unblock', { uid: u.uid }); if (state.profile) state.profile.blocked = (state.profile.blocked || []).filter((x) => x !== u.uid); renderBlocked(); }); } } }, 'Kaldır')))) : [h('div', { class: 'empty' }, icon('ban'), h('span', {}, 'Engellediğin kimse yok.'))]));
  } catch (e) { toastError(e); }
}

/* ---------------- Ortak akışlar ---------------- */
function openPlayer(uid) {
  openPlayerCard(uid, {
    onAddFriend: async (p) => { try { const r = await api.post('/api/social/friends/request', { uid: p.uid }); toast({ title: r.outcome === 'accepted' ? 'Artık arkadaşsınız' : r.outcome === 'already' ? 'Zaten arkadaşsınız' : 'İstek gönderildi', tone: 'ok' }); await loadFriends(); renderRail(); } catch (e) { toastError(e); } },
    onMessage: (p) => openDM(p.uid)
  });
}

function reportFlow({ targetUid, username, scope, messageId, text }) {
  const reasons = ['Hakaret veya küfür', 'Spam / reklam', 'Dolandırıcılık girişimi', 'Kişisel bilgi paylaşımı', 'Diğer'];
  let reason = reasons[0];
  const group = h('div', { class: 'form' }, ...reasons.map((r, i) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'reportReason', value: r, checked: i === 0 || undefined, on: { change: () => { reason = r; } } }), h('span', {}, r))));
  openModal({
    title: `${username} bildirilsin mi?`,
    content: h('div', { class: 'form' }, text ? h('div', { class: 'bubble bubble-admin', style: { 'max-width': '100%' } }, text) : null, group),
    actions: [
      { label: 'Vazgeç', variant: 'btn-ghost' },
      { label: 'Bildir', variant: 'btn-danger', onClick: async (closeModal) => { try { await api.post('/api/social/report', { targetUid, scope, messageId, text, reason }); closeModal(); toast({ title: 'Bildirimin alındı', body: 'Moderasyon ekibi inceleyecek.', tone: 'ok' }); } catch (e) { toastError(e); } } }
    ]
  });
}

function inviteFlow(peer) {
  const cfg = state.config?.games || {};
  let game = cfg.chess?.enabled !== false ? 'chess' : 'pisti';
  const betInput = h('input', { class: 'input', type: 'number', inputmode: 'numeric', id: 'invBet' });
  const hint = h('div', { class: 'field-hint' });
  const games = h('div', { class: 'invite-games' });
  const paint = () => {
    const g = cfg[game] || { minBet: 500, maxBet: 5000 };
    betInput.min = g.minBet; betInput.max = g.maxBet; if (!betInput.value) betInput.value = g.minBet;
    hint.textContent = `Bahis ${fmtNum(g.minBet)} – ${fmtNum(g.maxBet)} MC arası olmalı.`;
    games.replaceChildren(
      h('button', { class: 'invite-game', type: 'button', 'aria-pressed': String(game === 'chess'), on: { click: () => { game = 'chess'; betInput.value = ''; paint(); } } }, icon('chess-knight'), 'Satranç'),
      h('button', { class: 'invite-game', type: 'button', 'aria-pressed': String(game === 'pisti'), on: { click: () => { game = 'pisti'; betInput.value = ''; paint(); } } }, icon('layers'), 'Pişti'));
  };
  paint();
  openModal({
    title: `${peer.username} kullanıcısını davet et`,
    content: h('div', { class: 'form' }, games, h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'invBet' }, 'Bahis (MC)'), betInput, hint), h('p', { class: 'faint', style: { 'font-size': '13px' } }, 'Özel masa açılır ve arkadaşına davet gider. Arkadaşın katılınca oyun başlar; katılmazsa bahsin iade edilir.')),
    actions: [
      { label: 'Vazgeç', variant: 'btn-ghost' },
      { label: 'Masayı aç ve davet et', variant: 'btn-gold', onClick: (closeModal) => {
        const g = cfg[game] || { minBet: 500, maxBet: 5000 };
        const bet = Math.trunc(Number(betInput.value));
        if (!Number.isFinite(bet) || bet < g.minBet || bet > g.maxBet) { hint.className = 'field-hint is-error'; return; }
        closeModal();
        location.href = `/games/${game}/?create=private&bet=${bet}&invite=${encodeURIComponent(peer.uid)}`;
      } }
    ]
  });
}

/* ---------------- Sekme geçişi ---------------- */
async function switchTab(tab) {
  if (!root) return;
  if (S.tab === 'global' && tab !== 'global') send('chat:global:leave');
  S.tab = tab;
  S.peer = null;
  renderRail();
  showMain(false);
  if (tab === 'global') return renderGlobal();
  if (tab === 'dm') {
    renderThreads();
    root.main.replaceChildren(mainHead({ title: 'Mesajlar' }), h('div', { class: 'soc-empty' }, icon('message-circle'), h('strong', {}, 'Bir sohbet seç'), h('span', {}, 'Soldaki listeden bir arkadaşını seç.')));
    await loadThreads(); if (S.tab === 'dm') { renderRail(); renderThreads(); }
    return;
  }
  if (tab === 'friends') { renderFriendsList(); root.main.replaceChildren(mainHead({ title: 'Arkadaşlar' }), h('div', { class: 'soc-empty' }, icon('users'), h('strong', {}, 'Arkadaş seç'), h('span', {}, 'Mesaj gönder, oyuna davet et veya profiline bak.'))); return; }
  if (tab === 'requests') return renderRequests();
  if (tab === 'search') return renderSearch();
  if (tab === 'blocked') return renderBlocked();
}

function wire() {
  S.cleanup.push(onSocket('chat:global:new', (m) => {
    if (!root || S.tab !== 'global') return;
    S.global.push(m); if (S.global.length > 150) S.global = S.global.slice(-150);
    const stream = root.main.querySelector('.soc-stream');
    if (stream && !isBlocked(m.uid)) {
      const nearBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 120;
      const prev = S.global.filter((x) => !isBlocked(x.uid)).slice(-2)[0];
      stream.querySelector('.soc-empty')?.remove();
      stream.append(msgEl(m, prev && prev.id !== m.id ? prev : null));
      if (nearBottom || m.uid === state.profile?.uid) stream.scrollTop = stream.scrollHeight;
    }
  }));
  S.cleanup.push(onSocket('chat:global:deleted', ({ id }) => { S.global = S.global.filter((m) => m.id !== id); root?.main.querySelector(`.msg[data-id="${CSS.escape(id)}"]`)?.remove(); }));
  S.cleanup.push(onSocket('chat:global:cleared', () => { S.global = []; const st = root?.main.querySelector('.soc-stream'); if (st && S.tab === 'global') renderGlobalStream(st); }));
  S.cleanup.push(on('dm:new', ({ item, from }) => {
    if (!root) return;
    const me = state.profile?.uid;
    const peerUid = item.from === me ? item.to : item.from;
    const t = S.threads.find((x) => x.peer.uid === peerUid);
    const viewing = S.tab === 'dm' && S.peer?.uid === peerUid;
    if (t) { t.last = { text: item.text, from: item.from, at: item.at }; t.updatedAt = item.at; if (!viewing && item.from !== me) t.unread = (t.unread || 0) + 1; S.threads.sort((a, b) => b.updatedAt - a.updatedAt); }
    else if (from) S.threads.unshift({ peer: { ...from, online: true }, last: { text: item.text, from: item.from, at: item.at }, unread: viewing || item.from === me ? 0 : 1, updatedAt: item.at });
    if (viewing) {
      S.dm.push(item);
      if (ui.dmStream) renderDM(ui.dmStream);
      if (item.from !== me) { api.post(`/api/social/dm/${peerUid}/read`).catch(() => null); if (ui.typing) ui.typing.textContent = ''; }
    } else if (item.from !== me) sound.play('notify');
    renderRail();
    if (S.tab === 'dm') renderThreads();
  }));
  S.cleanup.push(onSocket('dm:typing', ({ from, typing }) => {
    if (!root || S.tab !== 'dm' || S.peer?.uid !== from || !ui.typing) return;
    ui.typing.textContent = typing ? `${S.peer.username} yazıyor…` : '';
    clearTimeout(S.typingTimer);
    S.typingTimer = setTimeout(() => { if (ui.typing) ui.typing.textContent = ''; }, 3500);
  }));
  S.cleanup.push(on('presence', ({ uid, online, activity }) => {
    const f = (S.friends?.friends || []).find((x) => x.uid === uid);
    if (f) { f.online = online; f.activity = activity; f.activityLabel = online ? ({ home: 'Lobide', crash: 'Crash oynuyor', chess: 'Satranç oynuyor', pisti: 'Pişti oynuyor' }[activity] || 'Çevrimiçi') : ''; }
    if (S.friends) S.friends.counts.online = (S.friends.friends || []).filter((x) => x.online).length;
    if (!root) return;
    renderRail();
    if (S.tab === 'friends') renderFriendsList();
    if (S.tab === 'global') renderGlobalList();
  }));
  S.cleanup.push(on('friends:changed', async () => { await loadFriends(); if (!root) return; renderRail(); if (S.tab === 'requests') renderRequests(); if (S.tab === 'friends') renderFriendsList(); }));
}

export async function openSocial(tab = 'global', extra = {}) {
  ensureStyles();
  if (root) { switchTab(tab); return; }
  root = build();
  ui = {};
  wire();
  S.tab = tab;
  renderRail();
  root.list.replaceChildren(h('div', { class: 'soc-list-body' }, h('div', { class: 'spinner', style: { margin: '30px auto' } })));
  await Promise.all([loadFriends(), loadThreads()]);
  if (!root) return;
  renderRail();
  if (tab === 'dm' && extra.uid) openDM(extra.uid);
  else switchTab(tab);
}
