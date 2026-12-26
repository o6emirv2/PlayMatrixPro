/* Canlı akış: büyük Crash çıkışları, masa galibiyetleri, seviye atlamaları ve haftalık ödüller.
   Sunucu olayları soketle anında gönderir; bağlantı yoksa REST ile son durumu çeker. */
import { h, qs, fmtNum, fmtMult, timeAgo, prefersReducedMotion } from '../core/dom.js?v=6';
import { api } from '../core/api.js?v=6';
import { onSocket, request, onStatus } from '../core/socket.js?v=6';
import { avatar } from '../core/ui.js?v=6';

const MAX = 12;
const GAME_AT = { crash: "Crash'te", chess: 'Satrançta', pisti: 'Piştide' };
const ORDINAL = ['birinci', 'ikinci', 'üçüncü'];
let items = [];
let thresholds = { crashMult: 5, crashPayout: 2500, tablePayout: 1000 };
let listEl = null;
let onOpenPlayer = null;
let subscribed = false;

/** Sayıya Türkçe yönelme eki (10'a, 25'e, 100'e). */
export function dative(n) {
  const v = Math.abs(Math.trunc(Number(n) || 0));
  const ones = ['', "'e", "'ye", "'e", "'e", "'e", "'ya", "'ye", "'e", "'a"];
  const tens = ['', "'a", "'ye", "'a", "'a", "'ye", "'a", "'e", "'e", "'a"];
  if (v === 0) return `${v}'a`;
  if (v % 10) return `${v}${ones[v % 10]}`;
  if (v % 100) return `${v}${tens[(v % 100) / 10]}`;
  return `${v}'e`; // yüz, bin, milyon → e
}

export function describe(it) {
  if (it.type === 'crash') return { text: [GAME_AT.crash, ' ', h('b', { class: 'feed-mult' }, fmtMult(it.mult)), ' yakaladı'], amount: it.amount, tone: it.mult >= 10 ? 'is-hot' : '' };
  if (it.type === 'table') {
    const vs = it.detail && it.detail !== 'oyuncu' ? it.detail : 'gerçek rakip';
    return { text: [`${GAME_AT[it.game] || 'Masada'} kazandı`, h('span', { class: 'feed-vs' }, vs)], amount: it.amount };
  }
  if (it.type === 'level') return { text: [`Seviye ${dative(it.detail)} yükseldi`], badge: it.detail, tone: 'is-level' };
  if (it.type === 'weekly') return { text: [`Haftalık yarışı ${ORDINAL[Number(it.detail) - 1] || `${it.detail}.`} bitirdi`], amount: it.amount, tone: 'is-gold' };
  return { text: ['Bir başarı kazandı'] };
}

function row(it, fresh = false) {
  const d = describe(it);
  const li = h('li', { class: `feed-item ${d.tone || ''} ${fresh ? 'is-new' : ''}`, data: { id: it.id, tone: it.game || it.type } },
    h('button', { class: 'feed-hit', type: 'button', 'aria-label': `${it.username} oyuncu kartı`, on: { click: () => onOpenPlayer?.(it.uid) } },
      avatar({ avatar: it.avatar, frame: it.frame, size: 38 }),
      h('span', { class: 'feed-body' },
        h('span', { class: 'feed-line' }, h('strong', { class: 'feed-name' }, it.username), h('span', { class: 'feed-lv' }, `Sv. ${it.level}`)),
        h('span', { class: 'feed-what' }, ...d.text)),
      h('span', { class: 'feed-side' },
        d.amount ? h('span', { class: 'feed-amt num' }, h('i', { class: 'feed-plus' }, '+'), fmtNum(d.amount), h('small', {}, 'MC')) : d.badge ? h('span', { class: 'badge-level' }, d.badge) : null,
        h('time', { class: 'feed-time', datetime: new Date(it.at).toISOString(), data: { at: String(it.at) } }, timeAgo(it.at)))));
  if (fresh) li.addEventListener('animationend', (e) => { if (e.animationName === 'feed-glow') li.classList.remove('is-new'); });
  return li;
}

function emptyState() {
  return h('li', { class: 'feed-empty' },
    h('span', { class: 'feed-empty-mark', 'aria-hidden': 'true' }, h('span', { class: 'live-dot' })),
    h('strong', {}, 'Akış seni bekliyor'),
    h('span', {}, `${fmtNum(thresholds.crashMult)}x üstü Crash çıkışları, ${fmtNum(thresholds.tablePayout)} MC üstü masa galibiyetleri ve seviye atlamaları burada anında görünür.`));
}

/** Ana sayfadaki kayan kazanç şeridi. En az üç gerçek olay varsa görünür; yeni olaylar tur başa dönünce eklenir. */
let tickerDirty = false;
function tick(it, clone) {
  const d = describe(it);
  return h('button', { class: 'win-tick', type: 'button', data: { tone: it.game || it.type }, tabindex: clone ? '-1' : null, 'aria-hidden': clone ? 'true' : null, on: { click: () => onOpenPlayer?.(it.uid) } },
    avatar({ avatar: it.avatar, frame: it.frame, size: 26 }), h('strong', {}, it.username), h('span', {}, ...d.text), d.amount ? h('b', { class: 'num' }, `+${fmtNum(d.amount)} MC`) : null);
}
function paintTicker() {
  const box = qs('#ticker'); const track = qs('#tickerTrack');
  if (!box || !track) return;
  tickerDirty = false;
  box.hidden = items.length < 3;
  if (box.hidden) { track.replaceChildren(); return; }
  track.replaceChildren(h('div', { class: 'ticker-group' }, items.map((it) => tick(it, false))), h('div', { class: 'ticker-group' }, items.map((it) => tick(it, true))));
  track.style.setProperty('--dur', `${Math.max(18, items.length * 5)}s`);
}

function render() {
  paintTicker();
  if (!listEl) return;
  if (!items.length) { listEl.replaceChildren(emptyState()); return; }
  listEl.replaceChildren(...items.map((it) => row(it)));
}

function add(item) {
  if (!item?.id || items.some((x) => x.id === item.id)) return;
  items = [item, ...items].slice(0, MAX);
  tickerDirty = true;
  if (items.length <= 3 || prefersReducedMotion()) paintTicker();
  if (!listEl) return;
  if (listEl.querySelector('.feed-empty, .is-skeleton')) { render(); return; }
  listEl.prepend(row(item, true));
  while (listEl.children.length > MAX) listEl.lastElementChild.remove();
}

function take(data) {
  if (data?.thresholds) thresholds = { ...thresholds, ...data.thresholds };
  if (Array.isArray(data?.items)) { items = data.items.slice(0, MAX); render(); }
}

async function subscribe() {
  const r = await request('feed:subscribe', {});
  if (r.ok) { subscribed = true; take(r); }
}

async function fetchOnce() {
  try { take(await api.get('/api/public/feed', { auth: false, retries: 0 })); } catch (_) { if (!items.length) render(); }
}

function tickTimes() {
  if (!listEl || document.visibilityState !== 'visible') return;
  for (const t of listEl.querySelectorAll('.feed-time')) t.textContent = timeAgo(Number(t.dataset.at));
}

/** Çevrimiçi sayısı; kimse yoksa yalnızca "Canlı" yazar (boş bir "0" göstermek yerine). */
export function setOnline(n) {
  const el = qs('#feedOnline');
  const label = qs('#feedOnlineLabel');
  const v = Number(n);
  if (!el || !label || !Number.isFinite(v)) return;
  el.hidden = v <= 0;
  el.textContent = fmtNum(v);
  label.textContent = v > 0 ? 'çevrimiçi' : 'Canlı';
}

export function initFeed({ openPlayer } = {}) {
  listEl = qs('#feedList');
  if (!listEl) return;
  onOpenPlayer = openPlayer;
  qs('#tickerTrack')?.addEventListener('animationiteration', (e) => { if (e.target.id === 'tickerTrack' && tickerDirty) paintTicker(); });
  onSocket('feed:item', add);
  onStatus((s) => { if (s === 'online') subscribe(); else if (s === 'offline') subscribed = false; });
  // Soket gecikirse REST ile ilk görüntü
  setTimeout(() => { if (!subscribed) fetchOnce(); }, 2500);
  setInterval(tickTimes, 30000);
}
