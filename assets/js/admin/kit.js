/* Yönetim paneli araç takımı: yapılandırma taslağı, form alanları, tablolar, kartlar, kaydet çubuğu. */
import { h, icon, fmtNum } from '../core/dom.js?v=5';
import { api } from '../core/api.js?v=5';
import { toast, toastError, confirmDialog } from '../core/ui.js?v=5';

export const A = {
  config: null,      // sunucudaki son yapılandırma
  defaults: null,
  levelPreview: [],
  draft: null,       // düzenlenen kopya
  dirty: new Set(),  // değişen bölümler
  onConfig: new Set()
};

export const clone = (v) => JSON.parse(JSON.stringify(v));
export function getPath(obj, path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
export function setPath(obj, path, value) {
  const keys = path.split('.');
  let cur = obj;
  keys.slice(0, -1).forEach((k) => { if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {}; cur = cur[k]; });
  cur[keys[keys.length - 1]] = value;
}

export async function loadConfig() {
  const r = await api.get('/api/admin/config');
  A.config = r.config; A.defaults = r.defaults; A.levelPreview = r.levelPreview || [];
  A.draft = clone(r.config); A.dirty.clear();
  return r;
}

export function setConfig(next, preview) {
  A.config = next;
  if (preview) A.levelPreview = preview;
  A.draft = clone(next);
  A.dirty.clear();
  for (const fn of A.onConfig) fn(next);
}

/** Bir bölümün (ör. "games.crash") taslağını sunucuya kaydeder. */
export async function saveSection(section, btn) {
  const patch = {};
  setPath(patch, section, clone(getPath(A.draft, section)));
  try {
    if (btn) btn.disabled = true;
    const r = await api.patch('/api/admin/config', { patch });
    setConfig(r.config, r.levelPreview);
    toast({ title: 'Kaydedildi', body: 'Değişiklikler hemen yayına alındı.', tone: 'ok', timeout: 2600 });
    return true;
  } catch (error) {
    toastError(error, 'Kaydedilemedi');
    return false;
  } finally { if (btn) btn.disabled = false; }
}

export async function resetSection(section, rerender) {
  const ok = await confirmDialog({ title: 'Varsayılana döndür', body: 'Bu bölümdeki tüm ayarlar fabrika değerlerine döner. Emin misin?', confirmText: 'Varsayılana döndür', danger: true });
  if (!ok) return;
  try {
    const r = await api.post('/api/admin/config/reset', { section });
    setConfig(r.config);
    toast({ title: 'Varsayılan ayarlar yüklendi', tone: 'ok', timeout: 2400 });
    rerender?.();
  } catch (error) { toastError(error, 'Sıfırlanamadı'); }
}

function markDirty(section) {
  A.dirty.add(section);
  document.querySelectorAll(`[data-savebar="${section}"]`).forEach((el) => el.classList.add('is-dirty'));
}

/* ------------------------------ Form alanları ------------------------------ */
export function field(label, control, hint = '', { wide = false } = {}) {
  return h('label', { class: `ad-field ${wide ? 'is-wide' : ''}` },
    h('span', { class: 'ad-label' }, label),
    control,
    hint ? h('span', { class: 'ad-hint' }, hint) : null);
}

/** Yapılandırma taslağına bağlı sayı alanı. */
export function num(section, path, { min, max, step = 1, suffix = '', onChange } = {}) {
  const full = `${section}.${path}`;
  const input = h('input', { class: 'input ad-input', type: 'number', inputmode: 'decimal', value: String(getPath(A.draft, full) ?? ''), min: min ?? undefined, max: max ?? undefined, step: String(step) });
  input.addEventListener('input', () => {
    const v = input.value === '' ? '' : Number(input.value);
    if (v !== '' && Number.isFinite(v)) { setPath(A.draft, full, v); markDirty(section); onChange?.(v); }
  });
  input.addEventListener('blur', () => {
    let v = Number(input.value);
    if (!Number.isFinite(v)) v = Number(getPath(A.config, full)) || 0;
    if (min != null) v = Math.max(min, v);
    if (max != null) v = Math.min(max, v);
    input.value = String(v);
    setPath(A.draft, full, v);
  });
  return suffix ? h('span', { class: 'ad-suffix' }, input, h('i', {}, suffix)) : input;
}

export function text(section, path, { max = 200, placeholder = '', multiline = false, rows = 3 } = {}) {
  const full = `${section}.${path}`;
  const val = String(getPath(A.draft, full) ?? '');
  const el = multiline
    ? h('textarea', { class: 'input ad-input', rows: String(rows), maxlength: String(max), placeholder }, val)
    : h('input', { class: 'input ad-input', type: 'text', maxlength: String(max), value: val, placeholder });
  el.addEventListener('input', () => { setPath(A.draft, full, el.value); markDirty(section); });
  return el;
}

export function toggle(section, path, label, { onChange } = {}) {
  const full = `${section}.${path}`;
  const input = h('input', { type: 'checkbox', checked: !!getPath(A.draft, full) });
  input.addEventListener('change', () => { setPath(A.draft, full, input.checked); markDirty(section); onChange?.(input.checked); });
  return h('label', { class: 'ad-toggle' }, h('span', { class: 'switch' }, input, h('span')), h('span', {}, label));
}

export function select(section, path, options, { onChange } = {}) {
  const full = `${section}.${path}`;
  const cur = String(getPath(A.draft, full) ?? '');
  const el = h('select', { class: 'input ad-input' }, options.map(([v, l]) => h('option', { value: v, selected: String(v) === cur }, l)));
  el.addEventListener('change', () => { setPath(A.draft, full, el.value); markDirty(section); onChange?.(el.value); });
  return el;
}

/** Kaydet / geri al / varsayılan çubuğu. */
export function saveBar(section, rerender, { resetSection: resetKey = section, note = '' } = {}) {
  const bar = h('div', { class: `ad-savebar ${A.dirty.has(section) ? 'is-dirty' : ''}`, data: { savebar: section } },
    h('span', { class: 'ad-savebar-note' }, h('span', { class: 'ad-dot' }), note || 'Kaydedilmemiş değişiklikler var'),
    h('div', { class: 'ad-savebar-actions' },
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => resetSection(resetKey, rerender) } }, 'Varsayılana döndür'),
      h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: () => { setPath(A.draft, section, clone(getPath(A.config, section))); A.dirty.delete(section); rerender?.(); } } }, 'Geri al'),
      h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: async (e) => { if (await saveSection(section, e.currentTarget)) rerender?.(); } } }, icon('check'), 'Kaydet')));
  return bar;
}

/* ------------------------------ Düzen ------------------------------ */
/** Sayfa iskeleti. `sub` metin ya da { text, actions } olabilir; actions başlığın sağında durur. */
export function page(title, sub, ...children) {
  const meta = sub && typeof sub === 'object' && !(sub instanceof Node) ? sub : { text: sub };
  return h('section', { class: 'ad-page' },
    h('header', { class: 'ad-page-head' },
      h('div', {}, h('h1', { class: 'ad-title' }, title), meta.text ? h('p', { class: 'ad-sub' }, meta.text) : null),
      meta.actions ? h('div', { class: 'ad-page-actions' }, meta.actions) : null),
    ...children);
}

export function card(title, body, { actions = null, sub = '', cls = '' } = {}) {
  return h('div', { class: `ad-card ${cls}`.trim() },
    title ? h('div', { class: 'ad-card-head' }, h('div', {}, h('h2', {}, title), sub ? h('p', { class: 'ad-card-sub' }, sub) : null), actions) : null,
    h('div', { class: 'ad-card-body' }, body));
}

export function grid(cols, ...children) { return h('div', { class: `ad-grid ad-grid-${cols}` }, ...children); }

export function stat(label, value, { sub = '', tone = '', icon: ic = '' } = {}) {
  return h('div', { class: ['ad-stat', tone && `is-${tone}`, ic && 'has-ic'].filter(Boolean).join(' ') },
    ic ? h('span', { class: 'ad-stat-ic', 'aria-hidden': 'true' }, icon(ic)) : null,
    h('span', { class: 'ad-stat-label' }, label), h('b', { class: 'ad-stat-value' }, value), sub ? h('span', { class: 'ad-stat-sub' }, sub) : null);
}

/** Sunucunun veri deposu kutusu: Firestore, Realtime Database yedeği, bellek veya bağlı değil. */
export function dbStat(server) {
  const kind = server.storage?.mode || server.database;
  const docs = server.storage?.docs;
  if (kind === 'firestore') return stat('Veritabanı', 'Firestore', { tone: 'good' });
  if (kind === 'rtdb') {
    return stat('Veritabanı', 'Realtime DB', {
      tone: 'warn',
      sub: server.storage?.firestoreAvailable
        ? 'Firestore hazır: yeniden başlatınca taşınır'
        : `Yedek depo${Number.isFinite(docs) ? ` · ${fmtNum(docs)} kayıt` : ''} · Firestore oluşturulunca taşınır`
    });
  }
  if (kind === 'memory') return stat('Veritabanı', 'Bellek (geliştirme)', { tone: 'warn' });
  return stat('Veritabanı', 'Bağlı değil', { tone: 'bad', sub: server.storage?.status || '' });
}

export function table(columns, rows, { empty = 'Kayıt yok', onRow = null, cls = '' } = {}) {
  if (!rows.length) return h('div', { class: 'ad-empty' }, empty);
  return h('div', { class: `ad-table-wrap ${cls}` },
    h('table', { class: 'ad-table' },
      h('thead', {}, h('tr', {}, columns.map((c) => h('th', { class: c.num ? 'is-num' : '', scope: 'col' }, c.label)))),
      h('tbody', {}, rows.map((r) => h('tr', { class: onRow ? 'is-link' : '', tabindex: onRow ? '0' : undefined, on: onRow ? { click: () => onRow(r), keydown: (e) => { if (e.key === 'Enter') onRow(r); } } : undefined },
        columns.map((c) => h('td', { class: c.num ? 'is-num' : '' }, c.render ? c.render(r) : r[c.key])))))));
}

export function chip(text, tone = '') { return h('span', { class: `ad-chip ${tone ? `is-${tone}` : ''}` }, text); }

export const mc = (n) => `${fmtNum(Math.trunc(Number(n) || 0))} MC`;
export const pct = (n, d = 1) => `%${(Math.round(Number(n || 0) * 10 ** d) / 10 ** d).toLocaleString('tr-TR')}`;
export function when(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}
export function ago(ts) {
  if (!ts) return '—';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'az önce';
  if (s < 3600) return `${Math.floor(s / 60)} dk önce`;
  if (s < 86400) return `${Math.floor(s / 3600)} sa önce`;
  return `${Math.floor(s / 86400)} gün önce`;
}
export function duration(sec) {
  const d = Math.floor(sec / 86400); const hh = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? `${d} gün ${hh} sa` : hh ? `${hh} sa ${m} dk` : `${m} dk`;
}

export async function run(btn, fn, okText) {
  try {
    if (btn) btn.disabled = true;
    const r = await fn();
    if (okText) toast({ title: okText, tone: 'ok', timeout: 2400 });
    return r;
  } catch (error) { toastError(error, 'İşlem tamamlanamadı'); return null; } finally { if (btn) btn.disabled = false; }
}

/* ---------------- CSV dışa aktarma ---------------- */
const pad2 = (n) => String(n).padStart(2, '0');
/** İstanbul saatiyle "2026-12-03 16:04" biçimi (tablolarda sıralanabilir). */
export function stamp(ts) {
  if (!ts) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/**
 * Satırları CSV olarak indirir. Türkçe Excel ile açılsın diye UTF-8 BOM ve noktalı virgül kullanılır;
 * "=, +, -, @" ile başlayan metinler formül olarak çalışmasın diye kaçışlanır.
 * @param {string} name  dosya adı öneki (ör. "kullanicilar")
 * @param {{label:string, value:(row:any)=>any}[]} columns
 * @param {any[]} rows
 */
export function downloadCsv(name, columns, rows) {
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => cell(c.label)).join(';'), ...rows.map((r) => columns.map((c) => cell(c.value(r))).join(';'))];
  const blob = new Blob([`\ufeff${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const now = new Date();
  const file = `playmatrix-${name}-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}.csv`;
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: file, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return file;
}

export function csvButton(onClick, label = 'CSV indir') {
  return h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: onClick } }, icon('download'), label);
}

