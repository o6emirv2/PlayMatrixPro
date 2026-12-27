/* Arayüz bileşenleri: toast, pencere, çekmece, onay, menü, avatar, tema. */
import { h, icon, qs, append } from './dom.js?v=10';
import '../../../shared/catalog.js?v=10';

const Catalog = window.PMCatalog;

/* ---------------- Toast ---------------- */
let toastRoot = null;
const TOAST_ICONS = { ok: 'circle-check', error: 'circle-alert', gold: 'sparkles', info: 'info' };
const shown = new Map(); // aynı içerikteki bildirim ekrandayken ikincisi açılmaz, mevcut olan tazelenir
export function toast({ title, body = '', tone = 'info', timeout = 4500, actions = [], icon: iconName = '' } = {}) {
  const key = `${title}|${body}`;
  const twin = shown.get(key);
  if (twin && !actions.length) { twin.bump(); return twin.api; }
  if (!toastRoot || !toastRoot.isConnected) { toastRoot = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastRoot); }
  let timer = 0; let left = timeout; let startedAt = 0; let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    clearTimeout(timer);
    shown.delete(key);
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 260);
  };
  const run = () => { if (!timeout || closed) return; startedAt = Date.now(); timer = setTimeout(close, left); el.classList.remove('is-paused'); };
  const pause = () => { if (!timeout || closed || !startedAt) return; clearTimeout(timer); left = Math.max(800, left - (Date.now() - startedAt)); startedAt = 0; el.classList.add('is-paused'); };
  const el = h('div', { class: `toast ${timeout ? '' : 'is-sticky'}`.trim(), data: { tone }, style: { '--t': `${timeout || 0}ms` } },
    h('span', { class: 'toast-icon' }, icon(iconName || TOAST_ICONS[tone] || 'info')),
    h('div', {},
      h('div', { class: 'toast-title' }, title),
      body ? h('div', { class: 'toast-body' }, body) : null,
      actions.length ? h('div', { class: 'toast-actions' }, actions.map((a) => h('button', { class: `btn btn-xs ${a.primary ? 'btn-gold' : 'btn-line'}`, type: 'button', on: { click: () => { close(); a.onClick?.(); } } }, a.label))) : null
    ),
    h('button', { class: 'toast-close', type: 'button', 'aria-label': 'Kapat', on: { click: close } }, icon('x', 'i-sm')));
  el.addEventListener('mouseenter', pause);
  el.addEventListener('mouseleave', run);
  // Kaydırarak kapatma (dokunmatik)
  let sx = 0; let sy = 0; let pid = null;
  el.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' || e.target.closest('button')) return; pid = e.pointerId; sx = e.clientX; sy = e.clientY; pause(); });
  el.addEventListener('pointermove', (e) => {
    if (pid !== e.pointerId) return;
    const dx = e.clientX - sx; const dy = Math.min(0, e.clientY - sy);
    el.style.setProperty('transform', `translate(${dx}px, ${dy}px)`);
    el.style.setProperty('opacity', String(Math.max(0.2, 1 - Math.abs(dx) / 260 + dy / 120)));
  });
  const end = (e) => {
    if (pid !== e.pointerId) return; pid = null;
    const dx = e.clientX - sx; const dy = e.clientY - sy;
    if (Math.abs(dx) > 70 || dy < -36) { close(); return; }
    el.style.removeProperty('transform'); el.style.removeProperty('opacity');
    run();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  toastRoot.append(el);
  const all = toastRoot.querySelectorAll('.toast:not(.is-leaving)');
  if (all.length > 4) all[0].querySelector('.toast-close')?.click();
  run();
  const api = { close };
  const bump = () => {
    if (timeout) { clearTimeout(timer); left = timeout; run(); }
    el.classList.remove('is-bump');
    void el.offsetWidth;
    el.classList.add('is-bump');
  };
  if (!actions.length) shown.set(key, { api, bump });
  return api;
}
export const toastError = (error, title = 'İşlem tamamlanamadı') => toast({ title, body: error?.message || String(error || ''), tone: 'error', timeout: 6000 });

/* ---------------- Katman yığını ----------------
 * Üst üste açılan pencere, çekmece, menü ve Sosyal Merkez aynı yığına girer. Escape ve Tab yalnızca en üstteki
 * katmanda çalışır; böylece Escape tek basışta tek pencere kapatır.
 */
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
const layers = [];
const focusablesIn = (el) => [...el.querySelectorAll(FOCUSABLE)].filter((x) => x.getClientRects().length > 0);

document.addEventListener('keydown', (e) => {
  const top = layers[layers.length - 1];
  if (!top || e.defaultPrevented || e.isComposing) return;
  if (e.key === 'Escape') { e.preventDefault(); top.onEscape?.(); return; }
  if (e.key !== 'Tab' || !top.trap) return;
  const list = focusablesIn(top.container);
  if (!list.length) { e.preventDefault(); return; }
  const first = list[0]; const last = list[list.length - 1];
  const at = document.activeElement;
  const inside = top.container.contains(at);
  if (e.shiftKey && (!inside || at === first)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (!inside || at === last)) { e.preventDefault(); first.focus(); }
});

/* Sekme gruplarında (role="tablist") ok tuşları: seçim ve odak birlikte ilerler. Sekmeler tıklamada yeniden çizilebilir. */
document.addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  const list = step && e.target.closest?.('[role="tab"]')?.closest('[role="tablist"]');
  if (!list) return;
  e.preventDefault();
  const tabs = () => [...list.querySelectorAll('[role="tab"]:not([hidden], :disabled)')];
  const all = tabs();
  const next = (all.indexOf(e.target.closest('[role="tab"]')) + step + all.length) % all.length;
  all[next].click();
  tabs()[next]?.focus();
});

/** Yeni katman ekler; dönen fonksiyon katmanı kaldırır ve odağı önceki yerine verir. */
export function pushLayer(container, onEscape, { trap = true, focus = true } = {}) {
  const previous = document.activeElement;
  const layer = { container, onEscape, trap };
  layers.push(layer);
  if (focus) {
    const touch = matchMedia('(hover: none)').matches;
    requestAnimationFrame(() => {
      if (layers[layers.length - 1] !== layer || container.contains(document.activeElement)) return;
      // Dokunmatik cihazda klavyeyi kendiliğinden açmamak için yalnızca açıkça işaretlenen alana odaklan
      const target = container.querySelector('[autofocus]') || (touch ? container : focusablesIn(container)[0]) || container;
      if (target === container) container.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    });
  }
  return () => {
    const i = layers.indexOf(layer);
    if (i < 0) return;
    const wasTop = i === layers.length - 1;
    layers.splice(i, 1);
    if (wasTop && previous?.isConnected && previous.focus) previous.focus({ preventScroll: true });
  };
}

let openLayers = 0;
/** Arka plan kaydırmasını kilitler; iç içe pencerelerde sayaçla çalışır. */
export function lockScroll(on) { openLayers = Math.max(0, openLayers + (on ? 1 : -1)); document.documentElement.classList.toggle('is-locked', openLayers > 0); document.documentElement.style.overflow = openLayers > 0 ? 'hidden' : ''; }

/* ---------------- Alt sayfa sürükleme (mobil) ---------------- */
const isSheet = () => matchMedia('(max-width: 760px)').matches;
function enableSheetDrag(panel, zones, close) {
  let pid = null; let startY = 0; let startT = 0; let dy = 0;
  const reset = () => {
    panel.classList.remove('is-dragging');
    panel.style.setProperty('transition', 'transform .28s cubic-bezier(.2,.8,.2,1)');
    panel.style.removeProperty('transform');
    setTimeout(() => panel.style.removeProperty('transition'), 300);
  };
  const down = (e) => {
    if (!isSheet() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.target.closest('button, a, input, select, textarea, [role="tab"], [contenteditable]')) return;
    pid = e.pointerId; startY = e.clientY; startT = performance.now(); dy = 0;
    e.currentTarget.setPointerCapture?.(pid);
    panel.classList.add('is-dragging');
  };
  const move = (e) => {
    if (pid !== e.pointerId) return;
    dy = Math.max(0, e.clientY - startY);
    panel.style.setProperty('transform', `translateY(${dy}px)`);
  };
  const up = (e) => {
    if (pid !== e.pointerId) return;
    pid = null;
    const velocity = dy / Math.max(1, performance.now() - startT);
    if (dy > 120 || (dy > 30 && velocity > 0.55)) { panel.classList.remove('is-dragging'); close(); }
    else reset();
  };
  for (const z of zones) {
    if (!z) continue;
    z.addEventListener('pointerdown', down);
    z.addEventListener('pointermove', move);
    z.addEventListener('pointerup', up);
    z.addEventListener('pointercancel', up);
  }
}

/* ---------------- Pencere ---------------- */
export function openModal({ title, content, actions = [], wide = false, onClose, className = '' }) {
  let closed = false;
  const overlay = h('div', { class: 'overlay' });
  const titleId = `dlg-${Math.random().toString(36).slice(2, 8)}`;
  const dialog = h('div', { class: `dialog ${wide ? 'dialog-wide' : ''} ${className}`.trim(), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId });
  const close = (result) => {
    if (closed) return; closed = true;
    release(); lockScroll(false);
    overlay.classList.add('is-leaving');
    setTimeout(() => overlay.remove(), 220);
    onClose?.(result);
  };
  const handle = h('span', { class: 'sheet-handle', 'aria-hidden': 'true' });
  const head = h('div', { class: 'dialog-head' },
    h('h2', { class: 'dialog-title', id: titleId }, title),
    h('button', { class: 'circle-btn', type: 'button', 'aria-label': 'Kapat', on: { click: () => close() } }, icon('x')));
  append(dialog, [handle, head, content,
    actions.length ? h('div', { class: 'dialog-actions' }, actions.map((a) => h('button', { class: `btn ${a.variant || 'btn-line'}`, type: 'button', on: { click: (e) => (a.onClick ? a.onClick(close, e.currentTarget) : close(a.value)) } }, a.label))) : null]);
  overlay.append(dialog);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  document.body.append(overlay);
  lockScroll(true);
  enableSheetDrag(dialog, [handle, head], close);
  const release = pushLayer(dialog, () => close());
  return { close };
}

/** body: metin ya da hazır içerik (eleman). extra: aradaki üçüncü düğmenin yazısı; seçilirse 'extra' döner. */
export function confirmDialog({ title = 'Emin misin?', body = '', confirmText = 'Onayla', cancelText = 'Vazgeç', extra = '', danger = false } = {}) {
  return new Promise((resolve) => {
    openModal({
      title,
      content: body instanceof Node ? body : h('p', { class: 'muted' }, body),
      actions: [
        extra ? { label: extra, variant: 'btn-line', value: 'extra' } : { label: cancelText, variant: 'btn-ghost', value: false },
        { label: confirmText, variant: danger ? 'btn-danger' : 'btn-gold', value: true }
      ],
      onClose: (v) => resolve(v || false)
    });
  });
}

/* ---------------- Çekmece (masaüstünde yan panel, mobilde alt sayfa) ---------------- */
let activeDrawer = null;
/** setBack(fn): başlığın solundaki geri düğmesini açar, null verilirse gizler. */
export function openDrawer({ title, content, onClose, headExtra = null, className = '' }) {
  if (activeDrawer) activeDrawer.close();
  let closed = false;
  let backFn = null;
  const overlay = h('div', { class: 'overlay drawer-overlay' });
  const titleId = `drw-${Math.random().toString(36).slice(2, 8)}`;
  const body = h('div', { class: 'drawer-body' });
  const titleEl = h('h2', { class: 'drawer-title', id: titleId }, title);
  const backBtn = h('button', { class: 'circle-btn drawer-back', type: 'button', 'aria-label': 'Geri', hidden: true, on: { click: () => backFn?.() } }, icon('chevron-left'));
  const head = h('div', { class: 'drawer-head' }, h('span', { class: 'sheet-handle', 'aria-hidden': 'true' }), backBtn, titleEl, headExtra, h('button', { class: 'circle-btn', type: 'button', 'aria-label': 'Kapat', on: { click: () => close() } }, icon('x')));
  const setBack = (fn) => { backFn = fn; backBtn.hidden = !fn; head.classList.toggle('has-back', !!fn); };
  const drawer = h('aside', { class: `drawer ${className}`.trim(), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, head, body);
  body.append(content);
  const close = () => {
    if (closed) return; closed = true;
    release(); lockScroll(false);
    drawer.classList.add('is-leaving'); overlay.classList.add('is-leaving');
    setTimeout(() => overlay.remove(), 240);
    if (activeDrawer === api) activeDrawer = null;
    onClose?.();
  };
  overlay.append(drawer);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  document.body.append(overlay);
  lockScroll(true);
  enableSheetDrag(drawer, [head], close);
  const release = pushLayer(drawer, close);
  const api = { close, body, setBack, setTitle: (t) => { titleEl.textContent = t; } };
  activeDrawer = api;
  return api;
}
export function closeDrawer() { if (activeDrawer) activeDrawer.close(); }

/* ---------------- Açılır menü ---------------- */
let activeMenu = null;
export function openMenu(anchor, items) {
  if (activeMenu) { activeMenu.close(); return; }
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const item of items) {
    if (!item) continue;
    if (item === 'sep') { menu.append(h('div', { class: 'menu-sep' })); continue; }
    if (item.node) { menu.append(item.node); continue; }
    menu.append(h('button', { class: `menu-item ${item.danger ? 'is-danger' : ''}`, role: 'menuitem', type: 'button', on: { click: () => { close(); item.onClick?.(); } } }, item.icon ? icon(item.icon) : null, h('span', {}, item.label), item.badge ? h('span', { class: 'chip chip-gold menu-badge' }, item.badge) : null));
  }
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const width = Math.max(240, menu.offsetWidth);
  const left = Math.min(window.innerWidth - width - 12, Math.max(12, r.right - width));
  // Altta yer yoksa menü düğmenin üstüne açılır
  const height = menu.offsetHeight;
  const up = r.bottom + 8 + height > window.innerHeight - 8 && r.top - 8 - height > 8;
  menu.style.setProperty('top', `${(up ? r.top - 8 - height : r.bottom + 8) + window.scrollY}px`);
  menu.style.setProperty('left', `${left}px`);
  const onDoc = (e) => { if (!menu.contains(e.target) && !anchor.contains(e.target)) close(); };
  setTimeout(() => { if (!closed) document.addEventListener('pointerdown', onDoc); }, 0);
  menu.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const list = [...menu.querySelectorAll('.menu-item')];
    const at = list.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
    list[next]?.focus();
  });
  let closed = false;
  function close() {
    if (closed) return; closed = true;
    release();
    menu.classList.add('is-leaving');
    setTimeout(() => menu.remove(), 140);
    document.removeEventListener('pointerdown', onDoc);
    activeMenu = null;
    anchor.setAttribute('aria-expanded', 'false');
  }
  anchor.setAttribute('aria-expanded', 'true');
  const release = pushLayer(menu, () => close(), { trap: false, focus: false });
  menu.querySelector('.menu-item')?.focus({ preventScroll: true });
  activeMenu = { close };
}

/** Yüklenemeyen içerik için ortak hata görünümü; onRetry verilirse "Tekrar dene" düğmesi çıkar. */
export function errorState(error, onRetry = null, iconName = 'circle-alert') {
  return h('div', { class: 'empty is-error', role: 'alert' }, icon(iconName), h('span', {}, error?.message || 'Bir şeyler ters gitti.'),
    onRetry ? h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: () => onRetry() } }, icon('refresh-cw'), 'Tekrar dene') : null);
}

/* ---------------- Avatar ---------------- */
export function avatar({ avatar: id, frame = 0, size = 44, online = null, ring = false }) {
  const a = Catalog.avatarById(id);
  const f = frame ? Catalog.frameById(frame) : null;
  const el = h('span', { class: `av ${f ? 'has-frame' : ''} ${ring && !f ? 'has-ring' : ''}`.trim(), style: { '--size': `${size}px` } });
  const face = h('span', { class: 'av-face', style: { '--a1': a.from, '--a2': a.to }, 'aria-hidden': 'true' }, a.emoji);
  if (f) { el.style.setProperty('--fit', `${f.size}%`); el.style.setProperty('--fitn', String(f.size / 100)); el.style.setProperty('--dy', `${f.dy}%`); }
  el.append(face);
  if (f) el.append(h('img', { class: 'av-frame', src: frameUrl(f.id), alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' }));
  if (online !== null) el.append(h('span', { class: `presence ${online ? 'is-on' : ''}`, 'aria-hidden': 'true' }));
  return el;
}
const frameUrl = (id) => new URL(`../../img/frames/frame-${id}.webp`, import.meta.url).pathname;

/* ---------------- Tema ---------------- */
export const THEMES = [
  { id: 'cuha', name: 'Kömür', swatch: ['#1D2024', '#BCED05'] },
  { id: 'gece', name: 'Gece mavisi', swatch: ['#151A24', '#BCED05'] },
  { id: 'bordo', name: 'Bordo', swatch: ['#21151A', '#BCED05'] },
  { id: 'obsidyen', name: 'Obsidyen', swatch: ['#111214', '#BCED05'] }
];
/** allowChoice: yönetici "oyuncular tema seçebilsin" ayarını kapattıysa kişisel seçim yok sayılır. */
export function applyTheme(serverDefault, userChoice, allowChoice = true) {
  if (document.body.classList.contains('admin-page')) { document.documentElement.dataset.theme = 'konsol'; return; }
  let local = '';
  try { local = localStorage.getItem('pm_theme') || ''; } catch (_) { /* yoksay */ }
  const pick = (allowChoice ? [userChoice, local, serverDefault, 'cuha'] : [serverDefault, 'cuha']).find((t) => THEMES.some((x) => x.id === t));
  document.documentElement.dataset.theme = pick;
  const meta = qs('meta[name="theme-color"]');
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg-1').trim();
  if (meta && bg) meta.setAttribute('content', bg);
}
export function rememberTheme(id) { try { localStorage.setItem('pm_theme', id); } catch (_) { /* yoksay */ } }

/* ---------------- Uyanma göstergesi ---------------- */
let wakeEl = null;
export function showWaking() {
  wakeEl = h('div', { class: 'toasts' }, h('div', { class: 'toast is-sticky' }, h('span', { class: 'spinner' }), h('div', {}, h('div', { class: 'toast-title' }, 'Bağlanılıyor'), h('div', { class: 'toast-body' }, 'Sunucu uyanıyor, birkaç saniye sürebilir…'))));
  document.body.append(wakeEl);
}
export function hideWaking() { wakeEl?.remove(); wakeEl = null; }
