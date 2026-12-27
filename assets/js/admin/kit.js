/* Yönetim paneli araç takımı: ayar taslağı, form alanları, kartlar, tablolar, işlem düğmeleri ve CSV. */
import { h, icon, fmtNum, replace, withLoading } from '../core/dom.js?v=10';
import { api } from '../core/api.js?v=10';
import { serverNow } from '../core/config.js?v=10';
import { toast, toastError, confirmDialog, avatar } from '../core/ui.js?v=10';
import { animateNumber } from '../core/appshell.js?v=10';

export const A = {
  config: null,      // sunucudaki son ayarlar
  draft: null,       // düzenlenen kopya
  dirty: new Set(),  // yayındakinden farklı bölümler
  listeners: new Set(), // açık bölümün canlı olay dinleyicileri (yeni talep, şikâyet)
  section: { icon: 'layout-dashboard', tone: 'board' } // açık bölümün simgesi ve rengi (yönlendirici belirler)
};

const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function getPath(obj, path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
export function setPath(obj, path, value) {
  const keys = path.split('.');
  let cur = obj;
  keys.slice(0, -1).forEach((k) => { if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {}; cur = cur[k]; });
  cur[keys[keys.length - 1]] = value;
}

/* ------------------------------ Ayar taslağı ------------------------------ */
/** Aynı ağaçta duran ama ayrı yönetilen dallar: kayda ve karşılaştırmaya girmez (ör. Crash kuyruğu turlar oynandıkça sunucuda değişir). */
const APART = { 'games.crash': ['queue'], 'games.chess': ['bot'], 'games.pisti': ['bot'] };
function valueOf(root, section) {
  const v = clone(getPath(root, section));
  for (const k of APART[section] || []) delete v[k];
  return v;
}

export async function loadConfig() {
  A.config = (await api.get('/api/admin/config')).config;
  discardDrafts();
}

/** Sunucudan dönen ayarları işler. Kaydedilen bölüm yenilenir, başka bölümlerdeki kaydedilmemiş taslaklar korunur. */
function applyConfig(next, saved) {
  const keep = [...A.dirty].filter((s) => s !== saved).map((s) => [s, getPath(A.draft, s)]);
  A.config = next;
  A.draft = clone(next);
  A.dirty.clear();
  for (const [s, value] of keep) { setPath(A.draft, s, value); A.dirty.add(s); }
  syncFields(saved);
}

/** Kayıtlar sırayla gönderilir: aynı anda iki bölüm kaydedilirse geç gelen eski yanıt yenisinin üstüne yazılmasın. */
let queue = Promise.resolve();
function inTurn(fn) {
  const turn = queue.then(fn);
  queue = turn.catch(() => null);
  return turn;
}

export function discardDrafts() { A.draft = clone(A.config); A.dirty.clear(); }

/** Taslağı yayındaki ayarla karşılaştırıp kaydet çubuğunu günceller; eski değere dönülürse çubuk kapanır. */
export function touch(section) {
  const on = !same(valueOf(A.draft, section), valueOf(A.config, section));
  if (on) A.dirty.add(section); else A.dirty.delete(section);
  for (const bar of document.querySelectorAll(`[data-savebar="${section}"]`)) paintBar(bar, on);
  syncFields(section, true);
}

async function saveSection(section, btn, { validate, confirm }) {
  const problem = validate?.();
  if (problem) { toast({ title: 'Kaydedilemedi', body: problem, tone: 'error' }); return false; }
  const ask = confirm?.();
  if (ask && !(await confirmDialog(ask))) return false;
  const patch = {};
  setPath(patch, section, valueOf(A.draft, section));
  try {
    await withLoading(btn, () => inTurn(async () => applyConfig((await api.patch('/api/admin/config', { patch })).config, section)));
    toast({ title: 'Kaydedildi', body: 'Değişiklikler hemen yayına alındı.', tone: 'ok', timeout: 2600 });
    return true;
  } catch (error) { toastError(error, 'Kaydedilemedi'); return false; }
}

async function resetSection(section, btn) {
  const ok = await confirmDialog({ title: 'Varsayılana döndür', body: 'Bu bölümdeki tüm ayarlar fabrika değerlerine döner ve hemen yayına alınır. Emin misin?', confirmText: 'Varsayılana döndür', danger: true });
  if (!ok) return false;
  try {
    await withLoading(btn, () => inTurn(async () => applyConfig((await api.post('/api/admin/config/reset', { section })).config, section)));
    toast({ title: 'Varsayılan ayarlar yüklendi', tone: 'ok', timeout: 2400 });
    return true;
  } catch (error) { toastError(error, 'Sıfırlanamadı'); return false; }
}

/* ------------------------------ Form alanları ------------------------------ */
/** Taslağa bağlı denetimler: kayıt, geri alma ve sıfırlama sonrası değerleri kendiliğinden tazelenir. */
const bound = new Set();
export function bind(section, el, sync, live = false) { bound.add({ section, el, sync, live }); sync(); return el; }
function syncFields(section, onlyLive = false) {
  for (const b of bound) {
    if (!b.el.isConnected) bound.delete(b);
    else if (b.section === section && (b.live || !onlyLive)) b.sync();
  }
}
/** Taslağı izleyen önizleme: bölümde her değişiklikte `paint(el)` yeniden çalışır (çark, seviye eğrisi, duyuru çubuğu). */
export function live(section, el, paint) { return bind(section, el, () => paint(el), true); }
/** Taslaktaki değere göre görünen bölüm (ör. yalnızca risk tablosu modunda). */
export function showIf(section, path, test, el) { return live(section, el, () => { el.hidden = !test(getPath(A.draft, `${section}.${path}`)); }); }

/** Etiketli alan. Denetim başka bir <label> içeriyorsa (anahtar, onay kutuları) iç içe etiket oluşmasın diye <div> kullanılır. */
export function field(label, control, hint = '', { wide = false } = {}) {
  const list = [control].flat();
  const nested = list.some((c) => c instanceof Element && (c.tagName === 'LABEL' || c.querySelector('label') || !c.matches('input, select, textarea, .ad-suffix')));
  return h(nested ? 'div' : 'label', { class: `ad-field ${wide ? 'is-wide' : ''}`.trim() },
    h('span', { class: 'ad-label' }, label), list, hint ? h('span', { class: 'ad-hint' }, hint) : null);
}

const parseNum = (v) => { const t = String(v).trim().replace(',', '.'); const n = Number(t); return t === '' || !Number.isFinite(n) ? null : n; };

/** Sayı alanı. Boş bırakılırsa yayındaki değere, sınır dışına çıkılırsa en yakın sınıra döner. */
export function num(section, path, { min, max, step = 1, suffix = '', onChange } = {}) {
  const full = `${section}.${path}`;
  const input = h('input', { class: 'input ad-input', type: 'number', inputmode: Number.isInteger(step) ? 'numeric' : 'decimal', min, max, step: String(step) });
  const write = (v) => { setPath(A.draft, full, v); touch(section); onChange?.(v); };
  input.addEventListener('input', () => { const v = parseNum(input.value); if (v !== null) write(v); });
  input.addEventListener('change', () => {
    let v = parseNum(input.value);
    if (v === null) v = Number(getPath(A.config, full)) || 0;
    if (min != null) v = Math.max(min, v);
    if (max != null) v = Math.min(max, v);
    input.value = String(v);
    write(v);
  });
  bind(section, input, () => { input.value = String(getPath(A.draft, full) ?? ''); });
  return suffix ? h('span', { class: 'ad-suffix' }, input, h('i', {}, suffix)) : input;
}

export function text(section, path, { max = 200, placeholder = '', multiline = false, rows = 3, onChange } = {}) {
  const full = `${section}.${path}`;
  const el = multiline
    ? h('textarea', { class: 'input ad-input', rows: String(rows), maxlength: String(max), placeholder })
    : h('input', { class: 'input ad-input', type: 'text', maxlength: String(max), placeholder });
  el.addEventListener('input', () => { setPath(A.draft, full, el.value); touch(section); onChange?.(el.value); });
  return bind(section, el, () => { el.value = String(getPath(A.draft, full) ?? ''); });
}

export function toggle(section, path, label, { onChange } = {}) {
  const full = `${section}.${path}`;
  const input = h('input', { type: 'checkbox', role: 'switch' });
  input.addEventListener('change', () => { setPath(A.draft, full, input.checked); touch(section); onChange?.(input.checked); });
  bind(section, input, () => { input.checked = !!getPath(A.draft, full); });
  return switchRow(input, label);
}
export function switchRow(input, label) { return h('label', { class: 'ad-toggle' }, h('span', { class: 'switch' }, input, h('span')), h('span', {}, label)); }

export function select(section, path, options, { onChange } = {}) {
  const full = `${section}.${path}`;
  const el = h('select', { class: 'input ad-input' }, options.map(([v, l]) => h('option', { value: v }, l)));
  el.addEventListener('change', () => { setPath(A.draft, full, el.value); touch(section); onChange?.(el.value); });
  return bind(section, el, () => { el.value = String(getPath(A.draft, full) ?? ''); });
}

/** Liste değerli ayar için onay kutuları (ör. açık bot kademeleri). En az biri seçili kalır. */
export function checks(section, path, options) {
  const full = `${section}.${path}`;
  return h('div', { class: 'ad-chips' }, options.map(([value, label]) => {
    const input = h('input', { type: 'checkbox' });
    input.addEventListener('change', () => {
      const cur = new Set(getPath(A.draft, full));
      if (input.checked) cur.add(value); else cur.delete(value);
      if (!cur.size) { input.checked = true; toast({ title: 'En az bir seçenek açık kalmalı', tone: 'error' }); return; }
      setPath(A.draft, full, options.map(([v]) => v).filter((v) => cur.has(v)));
      touch(section);
    });
    bind(section, input, () => { input.checked = (getPath(A.draft, full) || []).includes(value); });
    return h('label', { class: 'ad-check' }, input, h('span', {}, label));
  }));
}

/**
 * Satırlı düzenleyici (risk tablosu, çark dilimleri). cols: sayı alanları; derived: diğer satırlara bağlı hesaplanan
 * sütunlar (olasılık gibi), yazarken yerinde güncellenir. Satır ekleme ve silme sınırları min / max ile verilir.
 */
export function rowsEditor(section, path, { cols, derived = [], add, min = 1, max = 50, addLabel = 'Satır ekle', note = null }) {
  const full = `${section}.${path}`;
  const box = h('div', { class: 'ad-rows' });
  const rows = () => getPath(A.draft, full) || [];
  let cells = [];
  const change = () => { cells.forEach((c) => { c.el.textContent = c.of(c.row, rows()); }); touch(section); };
  const setRows = (next) => { setPath(A.draft, full, next); paint(); touch(section); };
  function cell(row, col, i) {
    const input = h('input', { class: 'input ad-input', type: 'number', inputmode: 'decimal', step: String(col.step || 1), min: col.min ?? 0, max: col.max ?? null, value: String(row[col.key]), 'aria-label': `${i + 1}. satır, ${col.label}` });
    input.addEventListener('input', () => { const v = parseNum(input.value); if (v !== null) { row[col.key] = v; change(); } });
    input.addEventListener('change', () => { let v = parseNum(input.value); if (v === null) v = Number(row[col.key]) || 0; v = Math.max(col.min ?? 0, v); if (col.max != null) v = Math.min(col.max, v); input.value = String(v); row[col.key] = v; change(); });
    return input;
  }
  function paint() {
    cells = [];
    const list = rows();
    replace(box,
      h('div', { class: 'ad-rows-grid', role: 'group', style: { '--n': String(cols.length + derived.length) } },
        [...cols, ...derived].map((c) => h('span', { class: 'ad-rows-head' }, c.label)), h('span'),
        list.flatMap((row, i) => [
          ...cols.map((c) => cell(row, c, i)),
          ...derived.map((d) => { const el = h('b', { class: 'num ad-rows-out' }, d.of(row, list)); cells.push({ el, of: d.of, row }); return el; }),
          h('button', { class: 'icon-btn', type: 'button', disabled: list.length <= min, title: 'Satırı sil', 'aria-label': `${i + 1}. satırı sil`, on: { click: () => setRows(rows().filter((x) => x !== row)) } }, icon('trash-2'))])),
      h('div', { class: 'ad-row' },
        h('button', { class: 'btn btn-line btn-sm', type: 'button', disabled: list.length >= max, on: { click: () => setRows([...rows(), add(rows())]) } }, icon('plus'), addLabel),
        note ? h('span', { class: 'ad-hint' }, note) : null));
  }
  return bind(section, box, paint);
}

function paintBar(bar, on) {
  bar.classList.toggle('is-dirty', on);
  for (const b of bar.querySelectorAll('[data-needs-dirty]')) b.disabled = !on;
}

/** Kaydet / geri al / varsayılan çubuğu. `validate` sorun metni dönerse kayıt gönderilmez; `confirm` onay penceresi ayarı dönerse önce sorulur. */
export function saveBar(section, { note = 'Kaydedilmemiş değişiklikler var', validate = null, confirm = null } = {}) {
  const save = h('button', { class: 'btn btn-gold btn-sm', type: 'button', data: { needsDirty: '1', save: section } }, icon('check'), 'Kaydet');
  const undo = h('button', { class: 'btn btn-line btn-sm is-undo', type: 'button', data: { needsDirty: '1' } }, icon('undo-2'), 'Geri al');
  const reset = h('button', { class: 'btn btn-ghost btn-sm is-reset', type: 'button' }, icon('rotate-ccw'), 'Varsayılana döndür');
  save.addEventListener('click', async () => { if (await saveSection(section, save, { validate, confirm })) touch(section); });
  undo.addEventListener('click', () => { setPath(A.draft, section, clone(getPath(A.config, section))); syncFields(section); touch(section); });
  reset.addEventListener('click', async () => { if (await resetSection(section, reset)) touch(section); });
  const bar = h('div', { class: 'ad-savebar', data: { savebar: section } },
    h('span', { class: 'ad-savebar-note' }, h('span', { class: 'ad-dot' }), note),
    h('div', { class: 'ad-savebar-actions' }, reset, undo, save));
  paintBar(bar, A.dirty.has(section));
  return bar;
}

/** Ctrl/⌘ + S: ekrandaki kaydedilmemiş bölümleri kaydeder. */
export function saveVisible() {
  const btns = [...document.querySelectorAll('.ad-savebar.is-dirty [data-save]')];
  btns.forEach((b) => b.click());
  return btns.length > 0;
}

/* ------------------------------ Düzen ------------------------------ */
/** Verisi değişmediyse kutuyu yeniden çizmez: canlı listelerde kaydırma ve imleç yerinden oynamaz. */
const painted = new WeakMap();
export function paintIf(el, key, build) {
  const k = JSON.stringify(key);
  if (painted.get(el) === k) return false;
  painted.set(el, k);
  replace(el, build());
  return true;
}
/** Zamana bağlı metinler ("3 dk önce") dakikada bir tazelensin diye anahtara eklenir. */
export const minute = () => Math.floor(Date.now() / 60000);

/** Sayfa iskeleti. `sub` metin ya da { text, actions } olabilir; actions başlığın sağında durur. */
export function page(title, sub, ...children) {
  const meta = sub && typeof sub === 'object' && !(sub instanceof Node) ? sub : { text: sub };
  const { icon: ic, tone } = A.section;
  return h('section', { class: 'ad-page', data: { tone } },
    h('header', { class: 'ad-page-head' },
      h('div', { class: 'ad-page-id' }, h('span', { class: 'ad-ico is-lg', 'aria-hidden': 'true' }, icon(ic)),
        h('div', {}, h('h1', { class: 'ad-title' }, title), meta.text ? h('p', { class: 'ad-sub' }, meta.text) : null)),
      meta.actions ? h('div', { class: 'ad-page-actions' }, meta.actions) : null),
    ...children);
}

/** tone: bölüm rengi (crash, chess, pisti, wheel, weekly, promo, social, level, support), icon: başlık simgesi. */
export function card(title, body, { actions = null, sub = '', cls = '', icon: ic = '', tone = null } = {}) {
  return h('div', { class: `ad-card ${cls}`.trim(), data: tone ? { tone } : {} },
    title ? h('div', { class: 'ad-card-head' },
      h('div', { class: 'ad-card-id' }, ic ? h('span', { class: 'ad-ico', 'aria-hidden': 'true' }, icon(ic)) : null,
        h('div', {}, h('h2', {}, title), sub ? h('p', { class: 'ad-card-sub' }, sub) : null)),
      actions ? h('div', { class: 'ad-row' }, actions) : null) : null,
    h('div', { class: 'ad-card-body' }, body));
}

export function grid(cols, ...children) { return h('div', { class: `ad-grid ad-grid-${cols}` }, ...children); }

/** Sayıyı sayarak gösterir. `key` verilirse son değer hatırlanır: yenilemede sıfırdan değil, kaldığı yerden sayar. */
const shown = new Map();
export function countUp(el, n, { key = '', format = fmtNum } = {}) {
  const from = key && shown.has(key) ? shown.get(key) : 0;
  if (key) shown.set(key, n);
  el.dataset.value = String(from);
  el.textContent = format(from);
  animateNumber(el, n, { duration: from ? 600 : 950, format });
  return el;
}

/**
 * Gösterge kutusu. `value` metindir; `n` + `format` verilirse sayı sayarak gelir (`key` son değeri hatırlar).
 * status: good|warn|bad|live durum rengi, tone: bölüm rengi, href: kutuyu bağlantı yapar, extra: mini grafik gibi ek öğe.
 */
export function stat(label, value, { sub = '', tone = null, status = '', icon: ic = '', n = null, format = fmtNum, key = '', href = '', extra = null } = {}) {
  const size = (Number.isFinite(n) ? format(n) : String(value)).length; // büyük tutarlar kutuya sığsın
  const val = h('b', { class: `ad-stat-value ${size > 13 ? 'is-xlong' : size > 11 ? 'is-long' : ''}`.trim() }, value);
  if (Number.isFinite(n)) countUp(val, n, { key, format });
  return h(href ? 'a' : 'div', { class: ['ad-stat', status && `is-${status}`, ic && 'has-ic', href && 'is-link'].filter(Boolean).join(' '), href: href || null, data: tone ? { tone } : {} },
    ic ? h('span', { class: 'ad-ico', 'aria-hidden': 'true' }, icon(ic)) : null,
    h('span', { class: 'ad-stat-label' }, label), val, sub ? h('span', { class: 'ad-stat-sub' }, sub) : null, extra);
}

/** Sunucunun veri deposu kutusu: Firestore, Realtime Database yedeği, bellek veya bağlı değil. */
export function dbStat({ storage }) {
  const { kind, docs, failures, pending, status } = storage;
  if (failures) return stat('Veritabanı', 'Yazılamıyor', { status: 'bad', sub: `${fmtNum(pending)} kayıt bekliyor, yeniden deneniyor` });
  if (kind === 'firestore') return stat('Veritabanı', 'Firestore', { status: 'good' });
  if (kind === 'rtdb') {
    return stat('Veritabanı', 'Realtime DB', { status: 'warn', sub: storage.firestoreAvailable ? 'Firestore hazır: yeniden başlatınca taşınır' : `Yedek depo, ${fmtNum(docs)} kayıt. Firestore oluşturulunca taşınır` });
  }
  if (kind === 'memory') return stat('Veritabanı', 'Bellek', { status: 'warn', sub: 'Geliştirme modu' });
  return stat('Veritabanı', 'Bağlı değil', { status: 'bad', sub: status });
}

export function empty(textValue, ic = 'inbox') { return h('div', { class: 'ad-empty' }, h('span', { class: 'ad-empty-ic', 'aria-hidden': 'true' }, icon(ic)), h('span', {}, textValue)); }

/** Tablo; dar ekranda her satır etiketli bir karta dönüşür. Sütunda num: sağa yaslı sayı, wide: kartta tam satır kaplar. */
export function table(columns, rows, { empty: emptyText = 'Kayıt yok', emptyIcon = 'inbox', onRow = null, cls = '' } = {}) {
  if (!rows.length) return empty(emptyText, emptyIcon);
  const cell = (c, i, r) => {
    const v = c.render ? c.render(r) : r[c.key];
    const none = v === null || v === undefined || v === '' || v === '—' || (v instanceof Node && v.textContent === '—');
    return h('td', { class: [c.num && 'is-num', !c.label && 'is-actions', i === 0 && 'is-lead', c.wide && 'is-wide', none && 'is-void'].filter(Boolean).join(' '), data: { l: c.label || '' } }, v);
  };
  return h('div', { class: `ad-table-wrap ${cls}`.trim(), tabindex: cls.includes('is-scroll') ? '0' : null },
    h('table', { class: 'ad-table' },
      h('thead', {}, h('tr', {}, columns.map((c) => h('th', { class: c.num ? 'is-num' : '', scope: 'col' }, c.label)))),
      h('tbody', {}, rows.map((r) => h('tr', { class: onRow ? 'is-link' : '', tabindex: onRow ? '0' : null, on: onRow ? { click: () => onRow(r), keydown: (e) => { if (e.key === 'Enter') onRow(r); } } : {} },
        columns.map((c, i) => cell(c, i, r)))))));
}

export function chip(textValue, tone = '') { return h('span', { class: `ad-chip ${tone ? `is-${tone}` : ''}`.trim() }, textValue); }
export function playerCell(p, { size = 30, sub = '', href = '', online = null } = {}) {
  return h(href ? 'a' : 'span', { class: 'ad-user', href: href || null }, avatar({ avatar: p.avatar, frame: p.frame, size, online }), h('span', {}, h('b', {}, p.username || '(profil yok)'), sub ? h('small', {}, sub) : null));
}

/* ------------------------------ Sayı ve tarih ------------------------------ */
export const mc = (n) => `${fmtNum(Math.trunc(Number(n) || 0))} MC`;
export const pct = (n, d = 1) => `%${(Math.round(Number(n || 0) * 10 ** d) / 10 ** d).toLocaleString('tr-TR')}`;
export const mult = (n) => `${(Math.round(Number(n || 0) * 100) / 100).toLocaleString('tr-TR', { minimumFractionDigits: 2 })}x`;
const keep = (s) => s.replace(/ /g, '\u00a0'); // dar hücrede tarih ortasından bölünmesin
export function when(ts) {
  if (!ts) return '—';
  return keep(new Date(ts).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }));
}
export function ago(ts) {
  if (!ts) return '—';
  const s = Math.round((serverNow() - ts) / 1000);
  return keep(s < 60 ? 'az önce' : s < 3600 ? `${Math.floor(s / 60)} dk önce` : s < 86400 ? `${Math.floor(s / 3600)} sa önce` : `${Math.floor(s / 86400)} gün önce`);
}
export function duration(sec) {
  const d = Math.floor(sec / 86400); const hh = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? `${d} gün ${hh} sa` : hh ? `${hh} sa ${m} dk` : `${m} dk`;
}

/* ------------------------------ İşlemler ------------------------------ */
/** İsteği yükleniyor göstergesiyle çalıştırır; hata olursa bildirir ve null döner. */
export async function run(btn, fn, okText) {
  try {
    const r = await withLoading(btn, fn);
    if (okText) toast({ title: okText, tone: 'ok', timeout: 2400 });
    return r ?? {};
  } catch (error) { toastError(error, 'İşlem tamamlanamadı'); return null; }
}

/**
 * İşlem düğmesi: gerekirse onay sorar, çalışırken döner, bitince `after(sonuç, düğme)` çağrılır.
 * confirm: onay penceresi ayarları ya da bunları üreten fonksiyon (false dönerse işlem yapılmaz).
 */
export function action(label, { icon: ic = '', variant = 'btn-line', sm = true, confirm = null, call, ok = '', after = null, disabled = false, title = '', cls = '' } = {}) {
  const only = !label;
  const b = h('button', { class: `${only ? 'icon-btn' : `btn ${variant} ${sm ? 'btn-sm' : ''}`} ${cls}`.trim(), type: 'button', disabled, title: title || null, 'aria-label': only ? title : null }, ic ? icon(ic) : null, label || null);
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const ask = typeof confirm === 'function' ? confirm() : confirm;
    if (ask === false) return;
    if (ask && !(await confirmDialog(ask))) return;
    const r = await run(b, call, ok);
    if (r) await after?.(r, b);
  });
  return b;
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
function downloadCsv(name, columns, rows) {
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    let s = String(v).replace(/\u00a0/g, ' ');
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

/** rows(): o an ekranda olan satırlar. Satır yoksa dosya yerine açıklama gösterilir. */
export function csvButton(name, columns, rows, label = 'CSV indir') {
  return h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => {
    const list = rows();
    if (!list.length) { toast({ title: 'Dışa aktarılacak kayıt yok', tone: 'info' }); return; }
    const file = downloadCsv(typeof name === 'function' ? name() : name, columns, list);
    toast({ title: `${fmtNum(list.length)} satır dışa aktarıldı`, body: file, tone: 'ok' });
  } } }, icon('download'), label);
}
