/* Oyun sayfaları ortak kabuğu: üst çubuk, bakiye/seviye, bağlantı durumu, ses, kurallar. */
import { h, icon, qs, fmtNum } from '../core/dom.js?v=6';
import { boot, openSocialCenter } from '../core/app.js?v=6';
import { state, on } from '../core/store.js?v=6';
import { onStatus } from '../core/socket.js?v=6';
import { openModal, openMenu, toast } from '../core/ui.js?v=6';
import { sound } from '../core/sound.js?v=6';
import { openAuth, openUsernameSetup } from '../home/authui.js?v=6';
import { updateWallet } from '../core/appshell.js?v=6';
import { celebrate } from '../core/fx.js?v=6';

const TITLES = { crash: 'Crash', chess: 'Satranç', pisti: 'Pişti' };
const ICONS = { crash: 'rocket', chess: 'chess-knight', pisti: 'suit-spade' };
const RING = 2 * Math.PI * 16;
const CONN = { online: 'Bağlı', connecting: 'Bağlanıyor', idle: 'Bağlanıyor', banned: 'Erişim yok' };

let connState = 'idle';
let barKey = '';

const ringOffset = (pct) => (RING * (1 - Math.min(100, Math.max(0, pct || 0)) / 100)).toFixed(2);

function levelRing(p) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 38 38');
  svg.innerHTML = `<circle class="track" cx="19" cy="19" r="16"></circle><circle class="fill" cx="19" cy="19" r="16" stroke-dasharray="${RING.toFixed(2)}" stroke-dashoffset="${ringOffset(p.progress?.progressPct)}"></circle>`;
  return h('span', { class: 'gbar-level', id: 'gLevel' }, svg, h('span', {}, String(p.level)));
}

/** Seviye halkası: bahis sonuçlandıkça yeniden çizilmeden dolar. */
function paintLevel() {
  const el = qs('#gLevel'); const p = state.profile;
  if (!el || !p) return;
  const pct = p.progress?.progressPct || 0;
  el.setAttribute('title', `Seviye ${p.level}: %${String(pct).replace('.', ',')}`);
  el.querySelector('.fill').setAttribute('stroke-dashoffset', ringOffset(pct));
  el.lastElementChild.textContent = String(p.level);
}

function paintConn() {
  const el = qs('#connState');
  if (!el) return;
  el.dataset.state = connState === 'idle' ? 'connecting' : connState;
  el.textContent = CONN[connState] || 'Bağlantı yok';
}

function rightSide(page, rules) {
  const s = state.auth.status;
  const p = state.profile;
  const soundBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Ses', 'aria-pressed': String(sound.enabled), 'data-tip': 'Ses' }, icon(sound.enabled ? 'volume-2' : 'volume-x'));
  const toggleSound = () => {
    sound.set(!sound.enabled);
    soundBtn.setAttribute('aria-pressed', String(sound.enabled));
    soundBtn.replaceChildren(icon(sound.enabled ? 'volume-2' : 'volume-x'));
    if (sound.enabled) sound.play('click');
  };
  soundBtn.addEventListener('click', toggleSound);
  const right = h('div', { class: 'gbar-right' });
  if (p) {
    right.append(
      h('span', { class: 'gbar-wallet', id: 'gWallet', 'data-tip': 'Bakiye' }, icon('chip'), h('b', { id: 'gBalance', data: { value: String(p.balance) } }, fmtNum(p.balance)), h('small', {}, 'MC')),
      levelRing(p));
  } else if (s === 'needsProfile') {
    right.append(h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: () => openUsernameSetup() } }, 'Kullanıcı adını seç'));
  } else if (s === 'banned') {
    right.append(h('a', { class: 'btn btn-line btn-sm', href: '/' }, 'Hesabın askıda'));
  } else if (s === 'loading') {
    right.append(h('span', { class: 'skel gbar-skel' }));
  } else {
    right.append(h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: () => openAuth('login') } }, 'Giriş yap'));
  }
  const dot = () => h('span', { class: 'dot gbar-dot', hidden: true });
  if (p) right.append(h('button', { class: 'icon-btn gbar-wide', type: 'button', 'aria-label': 'Sosyal Merkez', 'data-tip': 'Sosyal Merkez', on: { click: () => openSocialCenter() } }, icon('messages-square'), dot()));
  right.append(
    h('span', { class: 'gbar-wide' }, soundBtn),
    h('button', { class: 'icon-btn gbar-wide', type: 'button', 'aria-label': 'Oyun kuralları', 'data-tip': 'Kurallar', on: { click: () => showRules(page, rules) } }, icon('circle-help')));
  // Telefonda aynı eylemler tek menüde toplanır
  const more = h('button', { class: 'icon-btn gbar-more', type: 'button', 'aria-label': 'Oyun menüsü', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, icon('ellipsis-vertical'), dot());
  more.addEventListener('click', () => openMenu(more, [
    state.profile ? { icon: 'messages-square', label: 'Sosyal Merkez', badge: state.unread.dm ? String(state.unread.dm) : '', onClick: () => openSocialCenter() } : null,
    { icon: 'circle-help', label: 'Oyun kuralları', onClick: () => showRules(page, rules) },
    { icon: sound.enabled ? 'volume-x' : 'volume-2', label: sound.enabled ? 'Sesi kapat' : 'Sesi aç', onClick: toggleSound },
    'sep',
    { icon: 'house', label: 'Ana sayfa', onClick: () => { location.href = '/'; } }
  ]));
  right.append(more);
  return right;
}

/** Okunmamış mesaj noktası (masaüstünde Sosyal Merkez düğmesinde, telefonda menü düğmesinde). */
function paintDots() {
  const n = state.profile ? state.unread.dm || 0 : 0;
  for (const el of document.querySelectorAll('.gbar-dot')) { el.hidden = !n; el.textContent = n > 9 ? '9+' : String(n); }
}

/** Çubuk yalnızca oturum durumu değişince yeniden kurulur; bakiye ve seviye yerinde güncellenir. */
export function renderBar(page, rules) {
  const bar = qs('#gbar');
  const key = `${state.auth.status}|${state.profile?.uid || ''}`;
  if (!bar.firstElementChild) {
    bar.append(
      h('a', { class: 'gbar-back', href: '/#oyunlar', 'aria-label': 'Oyunlara dön', 'data-tip': 'Oyunlar' }, icon('chevron-left'), h('span', {}, 'Oyunlar')),
      h('div', { class: 'gbar-title' }, h('span', { class: `gbar-ico gbar-ico-${page}`, 'aria-hidden': 'true' }, icon(ICONS[page] || 'gamepad-2')), h('div', { class: 'gbar-heading' }, h('strong', {}, TITLES[page] || 'PlayMatrix'), h('span', { class: 'conn', id: 'connState' }))));
    paintConn();
  }
  if (key !== barKey) {
    barKey = key;
    qs('.gbar-right', bar)?.remove();
    bar.append(rightSide(page, rules));
  }
  paintLevel();
  paintDots();
}

export function showRules(page, rules) {
  const list = typeof rules === 'function' ? rules() : rules;
  openModal({ title: `${TITLES[page]} kuralları`, wide: true, content: h('ul', { class: 'rules' }, ...list.map((r) => h('li', {}, ...(Array.isArray(r) ? [h('strong', {}, r[0]), ' ', r[1]] : [r])))) });
}

export async function initGame({ page, rules, onReady }) {
  const rerender = () => renderBar(page, rules);
  on('auth', () => { rerender(); onReady?.(state); });
  on('profile', rerender);
  on('unread', paintDots);
  on('progress', paintLevel);
  on('balance', (b) => { const el = qs('#gBalance'); if (el) updateWallet(el, qs('#gWallet'), b); });
  on('levelup', () => celebrate());
  on('registered', (p) => { toast({ title: `Hoş geldin, ${p.username}!`, body: `${fmtNum(p.balance)} MC kayıt ödülün hesabında.`, tone: 'gold' }); celebrate(); });
  rerender();
  onStatus((s) => { connState = s; paintConn(); });
  await boot({ page });
  rerender();
  return state;
}
