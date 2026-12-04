/* Arayüz bileşenleri: toast, pencere, çekmece, onay, menü, avatar, tema. */
import { h, icon, qs } from './dom.js?v=4';
import '../../../shared/catalog.js?v=4';

const Catalog = () => window.PMCatalog;

/* ---------------- Toast ---------------- */
let toastRoot = null;
const TOAST_ICONS = { ok: 'circle-check', error: 'circle-alert', gold: 'sparkles', info: 'info' };
export function toast({ title, body = '', tone = 'info', timeout = 4500, actions = [] } = {}) {
  if (!toastRoot || !toastRoot.isConnected) { toastRoot = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastRoot); }
  let timer = 0; let left = timeout; let startedAt = 0; let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    clearTimeout(timer);
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 260);
  };
  const run = () => { if (!timeout || closed) return; startedAt = Date.now(); timer = setTimeout(close, left); el.classList.remove('is-paused'); };
  const pause = () => { if (!timeout || closed || !startedAt) return; clearTimeout(timer); left = Math.max(800, left - (Date.now() - startedAt)); startedAt = 0; el.classList.add('is-paused'); };
  const el = h('div', { class: `toast ${timeout ? '' : 'is-sticky'}`.trim(), data: { tone }, style: { '--t': `${timeout || 0}ms` } },
    h('span', { class: 'toast-icon' }, icon(TOAST_ICONS[tone] || 'info')),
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
  return { close };
}
export const toastError = (error, title = 'İşlem tamamlanamadı') => toast({ title, body: error?.message || String(error || ''), tone: 'error', timeout: 6000 });

/* ---------------- Odak tuzağı ---------------- */
function trapFocus(container, onEscape) {
  const previous = document.activeElement;
  const focusables = () => [...container.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onEscape(); return; }
    if (e.key !== 'Tab') return;
    const list = focusables();
    if (!list.length) return;
    const first = list[0]; const last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey);
  const touch = matchMedia('(hover: none)').matches;
  requestAnimationFrame(() => {
    // Dokunmatik cihazda klavyeyi kendiliğinden açmamak için yalnızca açıkça işaretlenen alana odaklan
    const target = container.querySelector('[autofocus]') || (touch ? container : focusables()[0]);
    if (target === container) container.setAttribute('tabindex', '-1');
    target?.focus({ preventScroll: true });
  });
  return () => { document.removeEventListener('keydown', onKey); if (previous && previous.focus) previous.focus({ preventScroll: true }); };
}

let openLayers = 0;
function lockScroll(on) { openLayers = Math.max(0, openLayers + (on ? 1 : -1)); document.documentElement.classList.toggle('is-locked', openLayers > 0); document.documentElement.style.overflow = openLayers > 0 ? 'hidden' : ''; }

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
    panel.style.setProperty('--drag', `${dy}px`);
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
export function openModal({ title, content, actions = [], wide = false, onClose, dismissible = true, className = '' } = {}) {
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
  const handle = dismissible ? h('span', { class: 'sheet-handle', 'aria-hidden': 'true' }) : null;
  const head = h('div', { class: 'dialog-head' },
    h('h2', { class: 'dialog-title', id: titleId }, title || ''),
    dismissible ? h('button', { class: 'circle-btn', type: 'button', 'aria-label': 'Kapat', on: { click: () => close() } }, icon('x')) : null);
  dialog.append(handle || '', head, content instanceof Node ? content : h('div', {}, content || ''));
  if (actions.length) dialog.append(h('div', { class: 'dialog-actions' }, actions.map((a) => h('button', { class: `btn ${a.variant || 'btn-line'}`, type: 'button', on: { click: () => (a.onClick ? a.onClick(close) : close(a.value)) } }, a.label))));
  overlay.append(dialog);
  overlay.addEventListener('mousedown', (e) => { if (dismissible && e.target === overlay) close(); });
  document.body.append(overlay);
  lockScroll(true);
  if (dismissible) enableSheetDrag(dialog, [handle, head], () => close());
  const release = trapFocus(dialog, () => dismissible && close());
  return { close, dialog, overlay };
}

export function confirmDialog({ title = 'Emin misin?', body = '', confirmText = 'Onayla', cancelText = 'Vazgeç', danger = false } = {}) {
  return new Promise((resolve) => {
    openModal({
      title,
      content: h('p', { class: 'muted' }, body),
      actions: [
        { label: cancelText, variant: 'btn-ghost', value: false },
        { label: confirmText, variant: danger ? 'btn-danger' : 'btn-gold', value: true }
      ],
      onClose: (v) => resolve(v === true)
    });
  });
}

/* ---------------- Çekmece (masaüstünde yan panel, mobilde alt sayfa) ---------------- */
let activeDrawer = null;
/**
 * onBack verilirse başlığın solunda limon halkalı geri düğmesi çıkar ve başlık ortalanır (video düzeni).
 * setBack(fn) ile adım değişince geri düğmesi açılıp kapatılabilir; fn null ise gizlenir.
 */
export function openDrawer({ title, content, onClose, headExtra = null, className = '', onBack = null } = {}) {
  if (activeDrawer) activeDrawer.close();
  let closed = false;
  let backFn = null;
  const overlay = h('div', { class: 'overlay drawer-overlay' });
  const titleId = `drw-${Math.random().toString(36).slice(2, 8)}`;
  const body = h('div', { class: 'drawer-body' });
  const titleEl = h('h2', { class: 'drawer-title', id: titleId }, title || '');
  const backBtn = h('button', { class: 'circle-btn drawer-back', type: 'button', 'aria-label': 'Geri', hidden: true, on: { click: () => backFn?.() } }, icon('chevron-left'));
  const head = h('div', { class: 'drawer-head' }, h('span', { class: 'sheet-handle', 'aria-hidden': 'true' }), backBtn, titleEl, headExtra, h('button', { class: 'circle-btn', type: 'button', 'aria-label': 'Kapat', on: { click: () => close() } }, icon('x')));
  const setBack = (fn) => { backFn = typeof fn === 'function' ? fn : null; backBtn.hidden = !backFn; head.classList.toggle('has-back', !!backFn); };
  setBack(onBack);
  const drawer = h('aside', { class: `drawer ${className}`.trim(), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, head, body);
  if (content) body.append(content);
  const close = () => {
    if (closed) return; closed = true;
    release(); lockScroll(false);
    drawer.classList.add('is-leaving'); overlay.classList.add('is-leaving');
    setTimeout(() => overlay.remove(), 240);
    if (activeDrawer && activeDrawer.drawer === drawer) activeDrawer = null;
    onClose?.();
  };
  overlay.append(drawer);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  document.body.append(overlay);
  lockScroll(true);
  enableSheetDrag(drawer, [head], close);
  const release = trapFocus(drawer, close);
  activeDrawer = { close, body, drawer, setBack, setTitle: (t) => { titleEl.textContent = t; } };
  return activeDrawer;
}
export function closeDrawer() { if (activeDrawer) activeDrawer.close(); }

/* ---------------- Açılır menü ---------------- */
let activeMenu = null;
export function openMenu(anchor, items) {
  if (activeMenu) { activeMenu.close(); return null; }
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
  menu.style.setProperty('top', `${r.bottom + 8 + window.scrollY}px`);
  menu.style.setProperty('left', `${left}px`);
  const onDoc = (e) => { if (!menu.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  setTimeout(() => { document.addEventListener('mousedown', onDoc); document.addEventListener('keydown', onKey); }, 0);
  function close() { menu.remove(); document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); activeMenu = null; anchor.setAttribute('aria-expanded', 'false'); }
  anchor.setAttribute('aria-expanded', 'true');
  menu.querySelector('button')?.focus({ preventScroll: true });
  activeMenu = { close };
  return activeMenu;
}

/* ---------------- Avatar ---------------- */
export function avatar({ avatar: id, frame = 0, size = 44, online = null, ring = false, title = '' } = {}) {
  const C = Catalog();
  const a = C ? C.avatarById(id) : { emoji: '🙂', from: '#BCED05', to: '#5E7A00' };
  const f = frame && C ? C.frameById(frame) : null;
  const el = h('span', { class: `av ${f ? 'has-frame' : ''} ${ring && !f ? 'has-ring' : ''}`.trim(), style: { '--size': `${size}px` }, title: title || undefined, role: title ? 'img' : undefined, 'aria-label': title || undefined });
  const face = h('span', { class: 'av-face', style: { '--a1': a.from, '--a2': a.to }, 'aria-hidden': 'true' }, a.emoji);
  if (f) { el.style.setProperty('--fit', `${f.size}%`); el.style.setProperty('--fitn', String(f.size / 100)); el.style.setProperty('--dy', `${f.dy}%`); }
  el.append(face);
  if (f) el.append(h('img', { class: 'av-frame', src: frameUrl(f.id), alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' }));
  if (online !== null) el.append(h('span', { class: `presence ${online ? 'is-on' : ''}`, 'aria-hidden': 'true' }));
  return el;
}
export const frameUrl = (id) => new URL(`../../img/frames/frame-${id}.webp`, import.meta.url).pathname;

/* ---------------- Tema ---------------- */
export const THEMES = [
  { id: 'cuha', name: 'Kömür', swatch: ['#1D2024', '#BCED05'] },
  { id: 'gece', name: 'Gece mavisi', swatch: ['#151A24', '#BCED05'] },
  { id: 'bordo', name: 'Bordo', swatch: ['#21151A', '#BCED05'] },
  { id: 'obsidyen', name: 'Obsidyen', swatch: ['#111214', '#BCED05'] }
];
export function applyTheme(serverDefault, userChoice) {
  if (document.body?.classList.contains('admin-page')) { document.documentElement.dataset.theme = 'obsidyen'; return 'obsidyen'; }
  let local = '';
  try { local = localStorage.getItem('pm_theme') || ''; } catch (_) { /* yoksay */ }
  const pick = [userChoice, local, serverDefault, 'cuha'].find((t) => THEMES.some((x) => x.id === t));
  document.documentElement.dataset.theme = pick;
  const meta = qs('meta[name="theme-color"]');
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg-1').trim();
  if (meta && bg) meta.setAttribute('content', bg);
  return pick;
}
export function rememberTheme(id) { try { localStorage.setItem('pm_theme', id); } catch (_) { /* yoksay */ } }

/* ---------------- Bağlantı / uyanma göstergesi ---------------- */
let wakeEl = null;
export function showWaking(on, text = 'Sunucu uyanıyor, birkaç saniye sürebilir…') {
  if (on && !wakeEl) {
    wakeEl = h('div', { class: 'toasts' }, h('div', { class: 'toast is-sticky' }, h('span', { class: 'spinner' }), h('div', {}, h('div', { class: 'toast-title' }, 'Bağlanılıyor'), h('div', { class: 'toast-body' }, text)), h('span')));
    document.body.append(wakeEl);
  } else if (!on && wakeEl) { wakeEl.remove(); wakeEl = null; }
}
