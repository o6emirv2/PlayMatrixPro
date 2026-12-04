/* Oyun sayfaları ortak kabuğu: üst çubuk, bakiye/seviye, ses, kurallar, giriş kapısı. */
import { h, icon, qs, fmtNum } from '../core/dom.js?v=4';
import { boot } from '../core/app.js?v=4';
import { state, on } from '../core/store.js?v=4';
import { onStatus } from '../core/socket.js?v=4';
import { openModal, toast } from '../core/ui.js?v=4';
import { sound } from '../core/sound.js?v=4';
import { openAuth, openUsernameSetup } from '../home/authui.js?v=4';
import { updateWallet } from '../core/appshell.js?v=4';

const TITLES = { crash: 'Crash', chess: 'Satranç', pisti: 'Pişti' };
const ICONS = { crash: 'rocket', chess: 'chess-knight', pisti: 'suit-spade' };

function levelRing(p) {
  const r = 16; const c = 2 * Math.PI * r;
  const pct = p?.progress?.progressPct || 0;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 38 38');
  svg.innerHTML = `<circle class="track" cx="19" cy="19" r="${r}"></circle><circle class="fill" cx="19" cy="19" r="${r}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - pct / 100)).toFixed(2)}"></circle>`;
  return h('span', { class: 'gbar-level', title: p ? `Seviye ${p.level}: %${String(pct).replace('.', ',')}` : 'Seviye' }, svg, h('span', {}, p ? String(p.level) : '–'));
}

export function renderBar(page, rules) {
  const bar = qs('#gbar');
  const p = state.profile;
  const soundBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Sesi aç/kapat', 'data-tip': 'Ses' }, icon(sound.enabled ? 'volume-2' : 'volume-x'));
  soundBtn.addEventListener('click', () => { sound.set(!sound.enabled); soundBtn.replaceChildren(icon(sound.enabled ? 'volume-2' : 'volume-x')); });
  const conn = h('span', { class: 'conn', id: 'connState' }, 'Bağlanıyor');
  const right = h('div', { class: 'gbar-right' });
  if (p) {
    right.append(
      h('span', { class: 'gbar-wallet', id: 'gWallet', 'data-tip': 'Bakiye' }, icon('chip'), h('b', { id: 'gBalance', data: { value: String(p.balance) } }, fmtNum(p.balance)), h('small', {}, 'MC')),
      levelRing(p));
  } else {
    right.append(h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: () => openAuth('login') } }, 'Giriş yap'));
  }
  right.append(soundBtn, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Oyun kuralları', 'data-tip': 'Kurallar', on: { click: () => showRules(page, rules) } }, icon('circle-help')));
  bar.replaceChildren(
    h('a', { class: 'gbar-back', href: '/#oyunlar', 'aria-label': 'Oyunlara dön', 'data-tip': 'Oyunlar' }, icon('chevron-left'), h('span', {}, 'Oyunlar')),
    h('div', { class: 'gbar-title' }, h('span', { class: `gbar-ico gbar-ico-${page}`, 'aria-hidden': 'true' }, icon(ICONS[page] || 'gamepad-2')), h('div', { class: 'gbar-heading' }, h('strong', {}, TITLES[page] || 'PlayMatrix'), conn)),
    right);
  onStatus((s) => { const el = qs('#connState'); if (!el) return; el.dataset.state = s; el.textContent = s === 'online' ? 'Bağlı' : s === 'connecting' ? 'Bağlanıyor' : s === 'banned' ? 'Erişim yok' : 'Bağlantı yok'; });
}

export function showRules(page, rules) {
  openModal({ title: `${TITLES[page]} kuralları`, wide: true, content: h('ul', { class: 'rules' }, ...rules.map((r) => h('li', {}, ...(Array.isArray(r) ? [h('strong', {}, r[0]), ' ', r[1]] : [r])))) });
}

/** Sahneye giriş kapısı ekler/kaldırır. */
export function renderGate(stage, { title, body } = {}) {
  stage.querySelector('.gate')?.remove();
  const s = state.auth.status;
  if (s === 'ready') return false;
  if (s === 'loading') return true;
  const isProfile = s === 'needsProfile';
  const banned = s === 'banned';
  const gate = h('div', { class: 'gate' }, h('div', { class: 'gate-card' },
    h('img', { src: '/assets/img/crest-96.webp', alt: '', width: 64, height: 64 }),
    h('h2', {}, banned ? 'Hesabın askıda' : isProfile ? 'Profilini tamamla' : (title || 'Masaya oturmak için giriş yap')),
    h('p', { class: 'muted' }, banned ? (state.auth.message || 'Destek ile iletişime geç.') : isProfile ? 'Kullanıcı adını seçtiğinde kayıt ödülün hesabına geçer.' : (body || 'Hesabın yoksa ücretsiz kayıt ol; kayıt ve e-posta onayıyla toplam 3.500 MC kazanırsın.')),
    banned ? h('a', { class: 'btn btn-line', href: '/' }, 'Ana sayfa') : h('div', { class: 'gate-actions' },
      isProfile ? h('button', { class: 'btn btn-gold', type: 'button', on: { click: openUsernameSetup } }, 'Kullanıcı adını seç')
        : [h('button', { class: 'btn btn-gold', type: 'button', on: { click: () => openAuth('register') } }, 'Kayıt ol'), h('button', { class: 'btn btn-line', type: 'button', on: { click: () => openAuth('login') } }, 'Giriş yap')])));
  stage.append(gate);
  return true;
}

export async function initGame({ page, rules, onReady }) {
  const rerender = () => renderBar(page, rules);
  on('auth', () => { rerender(); onReady?.(state); });
  on('profile', rerender);
  on('balance', (b) => {
    const el = qs('#gBalance');
    if (!el) return rerender();
    updateWallet(el, qs('#gWallet'), b);
  });
  on('registered', (p) => toast({ title: `Hoş geldin, ${p.username}!`, body: `${fmtNum(p.balance)} MC kayıt ödülün hesabında.`, tone: 'gold' }));
  renderBar(page, rules);
  await boot({ page });
  rerender();
  return state;
}
