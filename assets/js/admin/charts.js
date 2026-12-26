/* Yönetim paneli grafikleri: tek serili çizgi ve sütun grafiği, mini çizgi ve tablo görünümü.
   Artı imleç + ipucu fareyle, dokunarak ve klavyeyle (ok tuşları) çalışır; her grafiğin tablo görünümü de vardır.
   Seri renkleri (--s) koyu yüzeyde ayırt edilebilirlik denetiminden geçmiş sabit tonlardır. CSP gereği stiller CSSOM ile verilir. */
import { h, icon, replace } from '../core/dom.js?v=6';
import { countUp } from './kit.js?v=6';

const VW = 600;
const VH = 100;
const SVGNS = 'http://www.w3.org/2000/svg';
let uid = 0;

export const clock = (t) => new Date(t).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' });
const known = (v) => v !== null && v !== undefined && Number.isFinite(v);
/** Noktanın okunur adı: zaman aralığı ya da hazır etiket (p.x, ör. "Seviye 12"). */
const nameOf = (p) => p.x ?? (p.partial ? 'şimdi (sürüyor)' : p.end && p.end !== p.t ? `${clock(p.t)} – ${clock(p.end)}` : clock(p.t));

function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

/** Ardışık örnekleri `size` adımlık kovalara toplar (sütunlar için) ya da son değeri alır (çizgiler için). */
export function bucketize(items, size, pick, mode = 'sum') {
  if (size <= 1) return items.map((it) => ({ t: it.t, v: pick(it), partial: !!it.partial }));
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    const chunk = items.slice(i, i + size);
    const vals = chunk.map(pick).filter(known);
    const v = !vals.length ? null : mode === 'sum' ? vals.reduce((a, b) => a + b, 0) : mode === 'max' ? Math.max(...vals) : vals[vals.length - 1];
    out.push({ t: chunk[0].t, end: chunk[chunk.length - 1].t, v, partial: chunk.some((c) => c.partial) });
  }
  return out;
}

/** Çizgi ve altındaki geçişli dolgu; boşluklarda çizgi kesilir. */
function lineSvg(points, xOf, yOf, cls = '') {
  const id = `chg${uid += 1}`;
  const parts = [];
  let cur = null;
  points.forEach((p, i) => {
    if (!known(p.v)) { cur = null; return; }
    if (!cur) { cur = []; parts.push(cur); }
    cur.push(`${((xOf(i) / 100) * VW).toFixed(2)} ${((yOf(p.v) / 100) * VH).toFixed(2)}`);
  });
  const paths = parts.filter((s) => s.length > 1);
  const x = (pt) => pt.split(' ')[0];
  return svg('svg', { viewBox: `0 0 ${VW} ${VH}`, preserveAspectRatio: 'none', class: `ch-svg ${cls}`.trim(), 'aria-hidden': 'true', focusable: 'false' },
    svg('defs', {}, svg('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 }, svg('stop', { offset: 0, class: 'ch-g0' }), svg('stop', { offset: 1, class: 'ch-g1' }))),
    ...paths.map((s) => svg('path', { d: `M${s.join(' L')} L${x(s[s.length - 1])} ${VH} L${x(s[0])} ${VH} Z`, fill: `url(#${id})`, class: 'ch-area' })),
    ...paths.map((s) => svg('path', { d: `M${s.join(' L')}`, class: 'ch-line', 'vector-effect': 'non-scaling-stroke' })));
}

/** Gösterge kutuları için eksensiz mini çizgi (süs amaçlı; değer kutunun kendisinde yazar). */
export function spark(values) {
  const pts = values.map((v) => ({ v }));
  const nums = values.filter(known);
  if (nums.length < 2) return null;
  const hi = Math.max(...nums); const lo = Math.min(...nums, hi - 1);
  return h('span', { class: 'ch-spark', 'aria-hidden': 'true' }, lineSvg(pts, (i) => (i / (pts.length - 1)) * 100, (v) => 8 + ((hi - v) / (hi - lo)) * 80));
}

/**
 * @param {object} o
 * @param {{t?:number,v:number|null,end?:number,x?:string}[]} o.points  x: zaman yerine kullanılacak etiket
 * @param {'line'|'bar'} [o.kind]
 * @param {(v:number)=>string} o.format  değer biçimi
 * @param {string} o.name  erişilebilir ad ("Çevrimiçi oyuncular")
 * @param {number} [o.height]
 * @param {boolean} [o.zero]  0 çizgisi (negatif değer alabilen seriler)
 * @param {{i:number,label:string}[]} [o.marks]  dikey bölüm çizgileri (ör. seviye kademeleri)
 * @param {boolean} [o.animate]  ilk çizimde soldan sağa açılma; sessiz yenilemede kapalı
 */
export function trendChart({ points, kind = 'line', format, name, height = 132, zero = false, marks = [], animate = true }) {
  const vals = points.map((p) => p.v).filter(known);
  const box = h('div', { class: `ch is-${kind} ${animate ? 'is-in' : ''}`.trim(), tabindex: '0', role: 'group', style: { '--ch-h': `${height}px` } });
  if (!vals.length || (vals.length < 2 && kind === 'line')) {
    box.removeAttribute('tabindex');
    box.append(h('div', { class: 'ch-empty' }, 'Veri birikiyor. İlk grafik birkaç dakika içinde oluşur.'));
    return box;
  }
  let lo = Math.min(...vals, kind === 'bar' || !zero ? Infinity : 0);
  let hi = Math.max(...vals, zero ? 0 : -Infinity);
  if (kind === 'bar' || (!zero && lo >= 0 && lo < hi * 0.5)) lo = Math.min(0, lo);
  if (hi === lo) { hi += 1; lo = Math.min(lo, 0); }
  const pad = (hi - lo) * 0.08;
  const top = hi + pad;
  const bottom = kind === 'bar' ? lo : lo - (lo === 0 ? 0 : pad);
  const yPct = (v) => ((top - v) / (top - bottom)) * 100;
  const xPct = (i) => (kind === 'bar' ? ((i + 0.5) / points.length) * 100 : points.length === 1 ? 50 : (i / (points.length - 1)) * 100);
  const at = (cls, pos, ...children) => h('span', { class: cls, style: pos }, ...children);
  const max = Math.max(...vals);

  const plot = h('div', { class: 'ch-plot' });
  if (max > 0) plot.append(at('ch-grid', { top: `${yPct(hi)}%` }), at('ch-grid-label', { top: `${yPct(hi)}%` }, `en yüksek ${format(hi)}`));
  if (zero && lo < 0 && hi > 0) plot.append(at('ch-grid is-zero', { top: `${yPct(0)}%` }));
  marks.forEach((m, k) => plot.append(at(`ch-mark${xPct(m.i) > 80 ? ' is-left' : ''}${k % 2 ? ' is-alt' : ''}`, { left: `${xPct(m.i)}%` }, h('i', {}, m.label))));

  let bars = [];
  if (kind === 'line') {
    plot.append(lineSvg(points, xPct, yPct));
    let last = points.length - 1;
    while (last >= 0 && !known(points[last].v)) last -= 1;
    plot.append(at('ch-end', { left: `${xPct(last)}%`, top: `${yPct(points[last].v)}%` }));
  } else {
    bars = points.map((p, i) => h('span', { class: `ch-bar ${i === points.length - 1 ? 'is-current' : ''}`, style: { height: `${p.v ? Math.max(2, 100 - yPct(p.v)) : 0}%`, '--i': String(i) } }));
    plot.append(h('div', { class: 'ch-bars' }, bars));
  }

  const cross = h('span', { class: 'ch-cross', hidden: true });
  const dot = h('span', { class: 'ch-dot', hidden: true });
  const tipVal = h('b');
  const tipName = h('span');
  const tip = h('div', { class: 'ch-tip', hidden: true, 'aria-live': 'polite' }, tipVal, tipName);
  plot.append(cross, dot, tip);
  const end = points[points.length - 1];
  box.append(plot, h('div', { class: 'ch-axis', 'aria-hidden': 'true' }, h('span', {}, points[0].x ?? clock(points[0].t)), h('span', {}, end.x ?? (end.partial ? 'şimdi' : clock(end.end || end.t)))));
  box.setAttribute('aria-label', `${name}: ${nameOf(points[0])} ile ${nameOf(end)} arası, en düşük ${format(Math.min(...vals))}, en yüksek ${format(max)}, son değer ${format(vals[vals.length - 1])}. Değerleri ok tuşlarıyla gez.`);

  let active = -1;
  function show(i) {
    if (i < 0 || i >= points.length) return;
    active = i;
    const p = points[i];
    const x = xPct(i);
    cross.hidden = false; cross.style.left = `${x}%`;
    dot.hidden = kind !== 'line' || !known(p.v);
    if (!dot.hidden) { dot.style.left = `${x}%`; dot.style.top = `${yPct(p.v)}%`; }
    bars.forEach((b, k) => b.classList.toggle('is-hover', k === i));
    tipVal.textContent = known(p.v) ? format(p.v) : 'Veri yok';
    tipName.textContent = nameOf(p);
    tip.hidden = false;
    tip.classList.toggle('is-left', x > 62);
    tip.style.left = `${x}%`;
  }
  function hide() { active = -1; cross.hidden = true; dot.hidden = true; tip.hidden = true; bars.forEach((b) => b.classList.remove('is-hover')); }
  const pick = (e) => {
    const r = plot.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    show(kind === 'bar' ? Math.min(points.length - 1, Math.floor(ratio * points.length)) : Math.round(ratio * (points.length - 1)));
  };
  plot.addEventListener('pointerdown', pick);
  plot.addEventListener('pointermove', pick);
  plot.addEventListener('pointerleave', () => { if (document.activeElement !== box) hide(); });
  box.addEventListener('focus', () => show(active >= 0 ? active : points.length - 1));
  box.addEventListener('blur', hide);
  box.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) { e.preventDefault(); show(Math.min(points.length - 1, Math.max(0, (active < 0 ? points.length - 1 : active) + step))); }
    else if (e.key === 'Home') { e.preventDefault(); show(0); }
    else if (e.key === 'End') { e.preventDefault(); show(points.length - 1); }
    else if (e.key === 'Escape') hide();
  });
  return box;
}

/** Tablo görünümü açık olan grafikler; kart yenilenince de açık kalır. */
const asTable = new Set();
function chartTable({ points, format, name, height = 132 }) {
  const rows = points.filter((p) => known(p.v));
  const body = points[0]?.x !== undefined ? rows : rows.slice().reverse(); // zaman serisinde en yeni üstte
  return h('div', { class: 'ch-table', tabindex: '0', role: 'region', 'aria-label': `${name} tablosu`, style: { '--ch-h': `${height + 22}px` } },
    rows.length ? h('table', {}, h('tbody', {}, body.map((p) => h('tr', {}, h('th', { scope: 'row' }, nameOf(p)), h('td', {}, format(p.v)))))) : h('div', { class: 'ch-empty' }, 'Henüz veri yok.'));
}

/**
 * Grafik kartı: başlık, büyük güncel değer, karşılaştırma notu, grafik ve tablo görünümü düğmesi.
 * n + format verilirse değer sayarak değişir; chart: trendChart seçenekleri.
 */
export function chartCard({ title, tone = 'social', icon: ic = '', value = '', n = null, format, note = '', delta = null, chart, animate = true }) {
  const body = h('div', { class: 'ad-chart-body' });
  const toggle = h('button', { class: 'icon-btn ad-chart-toggle', type: 'button' });
  const figure = h('b', {}, value);
  if (Number.isFinite(n)) countUp(figure, n, { key: `chart:${title}`, format });
  const paint = (move) => {
    const on = asTable.has(title);
    replace(toggle, icon(on ? 'activity' : 'list'));
    toggle.title = on ? 'Grafik olarak göster' : 'Tablo olarak göster';
    toggle.setAttribute('aria-label', `${title}: ${toggle.title.toLocaleLowerCase('tr-TR')}`);
    replace(body, on ? chartTable(chart) : trendChart({ ...chart, animate: move }));
  };
  toggle.addEventListener('click', () => { if (asTable.has(title)) asTable.delete(title); else asTable.add(title); paint(true); });
  paint(animate);
  return h('div', { class: 'ad-card ad-chart-card', data: { tone } },
    h('div', { class: 'ad-chart-head' },
      ic ? h('span', { class: 'ad-ico', 'aria-hidden': 'true' }, icon(ic)) : null,
      h('div', { class: 'ad-chart-meta' },
        h('h2', {}, title),
        h('div', { class: 'ad-chart-figure' }, figure, delta ? h('span', { class: `ad-delta is-${delta.tone}` }, delta.tone === 'flat' ? null : icon(delta.tone === 'good' ? 'chevron-up' : 'chevron-down', 'i-xs'), delta.text) : null),
        note ? h('p', { class: 'ad-card-sub' }, note) : null),
      toggle),
    body);
}
