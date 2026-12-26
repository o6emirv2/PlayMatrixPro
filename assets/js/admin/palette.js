/* Yönetim paneli: komut paleti (Ctrl/⌘ + K ya da /) ve klavye kısayolları (G ardından harf, ? yardım). */
import { h, icon, fmtNum } from '../core/dom.js?v=7';
import { api } from '../core/api.js?v=7';
import { avatar, openModal, toast } from '../core/ui.js?v=7';
import { saveVisible } from './kit.js?v=7';

const fold = (s) => String(s || '').toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').normalize('NFD').replace(/[̀-ͯ]/g, '');
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
export const MOD = isMac ? '⌘' : 'Ctrl';

/** G ardından basılan harf → bölüm. */
export const GOTO = [
  ['d', 'dashboard'], ['k', 'users'], ['t', 'support'], ['s', 'chat'], ['c', 'crash'], ['r', 'chess'], ['i', 'pisti'], ['b', 'bots'],
  ['o', 'rewards'], ['p', 'promos'], ['l', 'levels'], ['h', 'ledger'], ['a', 'home'], ['y', 'broadcasts'], ['m', 'maintenance'], ['e', 'audit']
];

let ctx = null;
let layer = null;
let gPending = 0;

function typing(el) {
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}

function kbd(text) { return h('kbd', { class: 'ad-kbd' }, text); }

function score(item, q) {
  if (!q) return 1;
  const hay = fold(`${item.label} ${item.hint || ''} ${item.keywords || ''}`);
  if (hay.startsWith(q)) return 3;
  if (hay.split(/\s+/).some((w) => w.startsWith(q))) return 2;
  return hay.includes(q) ? 1 : 0;
}

export function openPalette() {
  if (layer || !ctx) return;
  const input = h('input', { class: 'ad-pal-input', type: 'search', placeholder: 'Bölüm, işlem ya da oyuncu ara', 'aria-label': 'Komut ara', autocomplete: 'off', spellcheck: 'false', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'adPalList' });
  const list = h('div', { class: 'ad-pal-list', id: 'adPalList', role: 'listbox', 'aria-label': 'Sonuçlar' });
  const panel = h('div', { class: 'ad-pal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Komut paleti' },
    h('div', { class: 'ad-pal-search' }, icon('search'), input, kbd('Esc')),
    list,
    h('div', { class: 'ad-pal-foot' }, h('span', {}, kbd('↑'), kbd('↓'), ' gez'), h('span', {}, kbd('Enter'), ' aç'), h('span', {}, kbd('?'), ' kısayollar')));
  layer = h('div', { class: 'ad-pal-layer' }, panel);
  const back = document.activeElement;
  let rows = [];
  let active = 0;
  let people = [];
  let peopleFor = '';
  let searching = false;
  let timer = 0;
  let seq = 0;

  const close = () => { if (!layer) return; layer.remove(); layer = null; document.documentElement.classList.remove('pal-open'); back?.focus?.({ preventScroll: true }); };
  const run = (item) => { close(); item.run(); };

  function setActive(i) {
    if (!rows.length) return;
    active = (i + rows.length) % rows.length;
    rows.forEach((r, k) => { r.el.classList.toggle('is-active', k === active); r.el.setAttribute('aria-selected', String(k === active)); });
    rows[active].el.scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', rows[active].el.id);
  }

  function render() {
    const q = fold(input.value.trim());
    const groups = [];
    const pick = (arr) => arr.map((it) => ({ it, s: score(it, q) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.it);
    const sections = pick(ctx.sections);
    const actions = pick(ctx.actions);
    if (sections.length) groups.push(['Bölümler', sections]);
    if (actions.length) groups.push(['İşlemler', actions]);
    if (q.length >= 2) {
      const userItems = peopleFor === q ? people : [];
      groups.push(['Oyuncular', userItems, searching && peopleFor !== q ? 'Aranıyor…' : peopleFor === q && !people.length ? 'Eşleşen oyuncu yok.' : '']);
    }
    rows = [];
    let n = 0;
    list.replaceChildren(...groups.map(([title, items, note]) => h('div', { class: 'ad-pal-group', role: 'group', 'aria-label': title },
      h('div', { class: 'ad-pal-title' }, title),
      note ? h('div', { class: 'ad-pal-note' }, note) : null,
      ...items.map((it) => {
        const idx = n; n += 1;
        const el = h('div', { class: 'ad-pal-item', role: 'option', id: `pal-${idx}`, 'aria-selected': 'false', on: { click: () => run(it), mousemove: () => { if (active !== idx) setActive(idx); } } },
          it.avatar ? avatar({ avatar: it.avatar, frame: it.frame, size: 28 }) : h('span', { class: 'ad-pal-ic', data: it.tone ? { tone: it.tone } : {} }, icon(it.icon)),
          h('span', { class: 'ad-pal-label' }, h('b', {}, it.label), it.sub ? h('small', {}, it.sub) : null),
          it.key ? h('span', { class: 'ad-pal-keys' }, kbd('G'), kbd(it.key.toUpperCase())) : it.hint ? h('span', { class: 'ad-pal-hint' }, it.hint) : null);
        rows.push({ el, it });
        return el;
      }))));
    if (!rows.length && !(q.length >= 2)) list.append(h('div', { class: 'ad-pal-note' }, 'Sonuç yok. Oyuncu aramak için en az 2 harf yaz.'));
    setActive(Math.min(active, Math.max(0, rows.length - 1)));
  }

  function searchPeople() {
    clearTimeout(timer);
    const raw = input.value.trim();
    const q = fold(raw);
    if (q.length < 2) { people = []; peopleFor = ''; return; }
    searching = true;
    const mine = ++seq;
    timer = setTimeout(async () => {
      try {
        const r = await api.get(`/api/admin/users?q=${encodeURIComponent(raw)}&limit=6`);
        if (mine !== seq || !layer) return;
        people = (r.users || []).slice(0, 6).map((u) => ({
          label: u.username || u.uid, sub: `${u.email || u.uid}${Number.isFinite(u.balance) ? `, ${fmtNum(u.balance)} MC` : ''}`,
          avatar: u.avatar, frame: u.frame, run: () => { location.hash = `#/users/${encodeURIComponent(u.uid)}`; }
        }));
      } catch (_) { if (mine === seq) people = []; }
      if (mine === seq) { peopleFor = q; searching = false; if (layer) render(); }
    }, 220);
  }

  input.addEventListener('input', () => { active = 0; searchPeople(); render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); if (rows[active]) run(rows[active].it); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') e.preventDefault();
  });
  layer.addEventListener('mousedown', (e) => { if (e.target === layer) close(); });
  document.body.append(layer);
  document.documentElement.classList.add('pal-open');
  render();
  input.focus();
}

export function showShortcuts() {
  if (!ctx) return;
  const label = (id) => ctx.sections.find((s) => s.id === id)?.label || id;
  const rows = [
    [[[MOD, 'K'], ['/']], 'Komut paletini aç'],
    [[[MOD, 'S']], 'Kaydedilmemiş ayarları kaydet'],
    [[['?']], 'Bu listeyi göster'],
    ...GOTO.map(([k, id]) => [[['G', k.toUpperCase()]], label(id)])
  ];
  const keysOf = (alts) => h('span', { class: 'ad-pal-keys' }, alts.flatMap((keys, i) => [i ? h('span', { class: 'ad-keys-or' }, 'ya da') : null, ...keys.map(kbd)]));
  openModal({
    title: 'Klavye kısayolları',
    content: h('div', { class: 'ad-keys' }, rows.map(([alts, text]) => h('div', { class: 'ad-keys-row' }, h('span', {}, text), keysOf(alts)))),
    actions: [{ label: 'Kapat', variant: 'btn-line' }]
  });
}

/**
 * @param {{ nav: Array, actions: Array }} options  nav: [grup, [{ id, icon, label, tone }]] listesi
 */
export function initPalette({ nav, actions = [] }) {
  const keyOf = Object.fromEntries(GOTO.map(([k, id]) => [id, k]));
  ctx = {
    sections: nav.flatMap(([group, items]) => items.map((it) => ({ ...it, hint: group, key: keyOf[it.id], run: () => { location.hash = `#/${it.id}`; } }))),
    actions: [...actions, { icon: 'command', label: 'Klavye kısayolları', keywords: 'yardım kısayol', run: showShortcuts }]
  };
  if (initPalette.wired) return;
  initPalette.wired = true;
  document.addEventListener('keydown', (e) => {
    if (!document.body.classList.contains('is-shell')) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); if (layer) layer.querySelector('input')?.focus(); else openPalette(); return; }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); document.activeElement?.blur?.(); if (!saveVisible()) toast({ title: 'Kaydedilecek değişiklik yok', tone: 'info', timeout: 1800 }); return; }
    if (layer || typing(e.target) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.overlay')) return;
    if (e.key === '/') { e.preventDefault(); openPalette(); return; }
    if (e.key === '?') { e.preventDefault(); showShortcuts(); return; }
    const k = e.key.toLowerCase();
    if (k === 'g') { gPending = Date.now(); return; }
    if (gPending && Date.now() - gPending < 1200) {
      gPending = 0;
      const hit = GOTO.find(([key]) => key === k);
      if (hit) { e.preventDefault(); location.hash = `#/${hit[1]}`; }
    }
  });
}
