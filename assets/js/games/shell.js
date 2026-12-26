/* Oyun sayfaları ortak kabuğu: üst çubuk, bakiye/seviye, bağlantı durumu, ses, kurallar. */
import { h, icon, qs, fmtNum } from '../core/dom.js?v=7';
import { boot, openSocialCenter } from '../core/app.js?v=7';
import { state, on } from '../core/store.js?v=7';
import { onStatus } from '../core/socket.js?v=7';
import { openModal, openMenu, toast } from '../core/ui.js?v=7';
import { sound } from '../core/sound.js?v=7';
import { updateWallet } from '../core/appshell.js?v=7';
import { celebrate } from '../core/fx.js?v=7';
import { loginUrl } from '../core/gate.js?v=7';
import { startIntro } from './intro.js?v=7';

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

function toggleSound() {
  sound.set(!sound.enabled);
  const btn = qs('#gSound');
  if (btn) { btn.setAttribute('aria-pressed', String(sound.enabled)); btn.replaceChildren(icon(sound.enabled ? 'volume-2' : 'volume-x')); }
  if (sound.enabled) sound.play('click');
}

/** Her oyunda bulunan menü eylemleri: üst çubuğun menüsü ve oyun ekranındaki menü aynı listeyi kullanır. */
export function commonMenu(page, rules) {
  return [
    state.profile ? { icon: 'messages-square', label: 'Sosyal Merkez', badge: state.unread.dm ? String(state.unread.dm) : '', onClick: () => openSocialCenter() } : null,
    { icon: 'circle-help', label: 'Oyun kuralları', onClick: () => showRules(page, rules) },
    { icon: sound.enabled ? 'volume-x' : 'volume-2', label: sound.enabled ? 'Sesi kapat' : 'Sesi aç', onClick: toggleSound }
  ];
}

function rightSide(page, rules) {
  const p = state.profile;
  const soundBtn = h('button', { class: 'icon-btn', id: 'gSound', type: 'button', 'aria-label': 'Ses', 'aria-pressed': String(sound.enabled), 'data-tip': 'Ses', on: { click: toggleSound } }, icon(sound.enabled ? 'volume-2' : 'volume-x'));
  const right = h('div', { class: 'gbar-right' });
  if (p) {
    right.append(
      h('span', { class: 'gbar-wallet', id: 'gWallet', 'data-tip': 'Bakiye' }, icon('chip'), h('b', { id: 'gBalance', data: { value: String(p.balance) } }, fmtNum(p.balance)), h('small', {}, 'MC')),
      levelRing(p));
  } else {
    right.append(h('span', { class: 'skel gbar-skel' })); // profil yolda; oturum yoksa sayfa zaten giriş ekranına döner
  }
  const dot = () => h('span', { class: 'dot gbar-dot', hidden: true });
  if (p) right.append(h('button', { class: 'icon-btn gbar-wide', type: 'button', 'aria-label': 'Sosyal Merkez', 'data-tip': 'Sosyal Merkez', on: { click: () => openSocialCenter() } }, icon('messages-square'), dot()));
  right.append(
    h('span', { class: 'gbar-wide' }, soundBtn),
    h('button', { class: 'icon-btn gbar-wide', type: 'button', 'aria-label': 'Oyun kuralları', 'data-tip': 'Kurallar', on: { click: () => showRules(page, rules) } }, icon('circle-help')));
  // Telefonda aynı eylemler tek menüde toplanır
  const more = h('button', { class: 'icon-btn gbar-more', type: 'button', 'aria-label': 'Oyun menüsü', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, icon('ellipsis-vertical'), dot());
  more.addEventListener('click', () => openMenu(more, [
    ...commonMenu(page, rules),
    'sep',
    { icon: 'house', label: 'Ana sayfa', onClick: () => { location.href = '/'; } }
  ]));
  right.append(more);
  return right;
}

/** Okunmamış mesaj noktası: üst çubukta Sosyal Merkez ya da menü düğmesinde, tam ekran oyunda oyun menüsünde. */
export function paintDots() {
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

/**
 * Oyunlar yalnızca oturum açıkken oynanır. Misafir ya da profili eksik oyuncu ana sayfadaki giriş ekranına gider,
 * girişten sonra aynı oyuna (davet kodu dahil) kendiliğinden döner.
 */
let leaving = false;
function requirePlayer() {
  const s = state.auth.status;
  if (s === 'ready' || s === 'loading') return true;
  if (!leaving && !qs('.maintenance')) {
    leaving = true;
    location.replace(s === 'banned' ? '/' : loginUrl());
  }
  return false;
}

export async function initGame({ page, rules, onReady }) {
  const intro = startIntro(page);
  const rerender = () => renderBar(page, rules);
  on('auth', () => { if (!requirePlayer()) return; rerender(); onReady?.(state); });
  on('config', () => setTimeout(requirePlayer)); // bakım kalkınca bekleyen misafir giriş ekranına geçer
  on('profile', rerender);
  on('unread', paintDots);
  on('progress', paintLevel);
  on('balance', (b) => { const el = qs('#gBalance'); if (el) updateWallet(el, qs('#gWallet'), b); });
  on('levelup', () => celebrate());
  on('registered', (p) => { toast({ title: `Hoş geldin, ${p.username}!`, body: `${fmtNum(p.balance)} MC kayıt ödülün hesabında.`, tone: 'gold' }); celebrate(); });
  rerender();
  onStatus((s) => { connState = s; paintConn(); });
  try {
    await boot({ page, onSlow: () => intro?.setNote('Sunucu uyanıyor, birazdan hazır.') });
  } catch (error) {
    intro?.fail('Sunucuya ulaşılamadı', 'İnternet bağlantını kontrol edip tekrar dene.');
    throw error;
  }
  requirePlayer();
  rerender();
  return state;
}
