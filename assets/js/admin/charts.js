/* Yönetim paneli grafikleri: tek serili çizgi ve sütun grafiği.
   Artı imleç + ipucu fareyle ve klavyeyle (ok tuşları) çalışır; değerler ipucunun dışında da okunur
   (başlıktaki güncel değer, en yüksek değer etiketi ve erişilebilir özet). CSP gereği stiller CSSOM ile verilir. */
import { h } from '../core/dom.js?v=5';

const VW = 600;
const VH = 100;
const SVGNS = 'http://www.w3.org/2000/svg';

export const clock = (t) => new Date(t).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' });

function svg(tag, attrs = {}) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** Ardışık örnekleri `size` adımlık kovalara toplar (sütunlar için) ya da son değeri alır (çizgiler için). */
export function bucketize(items, size, pick, mode = 'sum') {
  if (size <= 1) return items.map((it) => ({ t: it.t, v: pick(it), partial: !!it.partial }));
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    const chunk = items.slice(i, i + size);
    const vals = chunk.map(pick).filter((v) => v !== null && v !== undefined);
    const v = !vals.length ? null : mode === 'sum' ? vals.reduce((a, b) => a + b, 0) : mode === 'max' ? Math.max(...vals) : vals[vals.length - 1];
    out.push({ t: chunk[0].t, end: chunk[chunk.length - 1].t, v, partial: chunk.some((c) => c.partial) });
  }
  return out;
}

/**
 * @param {object} o
 * @param {{t:number,v:number|null,end?:number}[]} o.points
 * @param {'line'|'bar'} [o.kind]
 * @param {(v:number)=>string} o.format  değer biçimi
 * @param {string} o.name  erişilebilir ad ("Çevrimiçi oyuncular")
 * @param {number} [o.height]
 * @param {boolean} [o.zero]  0 çizgisi ve alan (negatif değer alabilen seriler)
 */
export function trendChart({ points, kind = 'line', format, name, height = 132, zero = false }) {
  const vals = points.map((p) => p.v).filter((v) => v !== null && v !== undefined && Number.isFinite(v));
  const box = h('div', { class: `ch is-${kind}`, tabindex: '0', role: 'group' });
  box.style.setProperty('--ch-h', `${height}px`);
  if (vals.length < 2 && kind === 'line') {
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

  const plot = h('div', { class: 'ch-plot' });
  // Izgara: üst değer çizgisi + taban (çekingen)
  const maxLine = h('div', { class: 'ch-grid' }); maxLine.style.top = `${yPct(hi)}%`;
  const maxLabel = h('span', { class: 'ch-grid-label' }, `en yüksek ${format(hi)}`); maxLabel.style.top = `${yPct(hi)}%`;
  plot.append(maxLine, maxLabel);
  if (zero && lo < 0 && hi > 0) { const z = h('div', { class: 'ch-grid is-zero' }); z.style.top = `${yPct(0)}%`; plot.append(z); }

  let bars = [];
  if (kind === 'line') {
    const s = svg('svg', { viewBox: `0 0 ${VW} ${VH}`, preserveAspectRatio: 'none', class: 'ch-svg', 'aria-hidden': 'true', focusable: 'false' });
    let d = ''; let pen = false;
    points.forEach((p, i) => {
      if (p.v === null || p.v === undefined) { pen = false; return; }
      const x = (xPct(i) / 100) * VW; const y = (yPct(p.v) / 100) * VH;
      d += `${pen ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)} `;
      pen = true;
    });
    s.append(svg('path', { d: d.trim(), class: 'ch-line', 'vector-effect': 'non-scaling-stroke' }));
    plot.append(s);
    const lastIdx = points.map((p) => p.v).findLastIndex((v) => v !== null && v !== undefined);
    if (lastIdx >= 0) { const end = h('span', { class: 'ch-end' }); end.style.left = `${xPct(lastIdx)}%`; end.style.top = `${yPct(points[lastIdx].v)}%`; plot.append(end); }
  } else {
    const row = h('div', { class: 'ch-bars' });
    bars = points.map((p, i) => {
      const b = h('span', { class: `ch-bar ${i === points.length - 1 ? 'is-current' : ''}` });
      b.style.height = `${p.v ? Math.max(1.5, 100 - yPct(p.v)) : 0}%`;
      row.append(b);
      return b;
    });
    plot.append(row);
  }

  const cross = h('span', { class: 'ch-cross', hidden: true });
  const dot = h('span', { class: 'ch-dot', hidden: true });
  const tipVal = h('b');
  const tipTime = h('span');
  const tip = h('div', { class: 'ch-tip', hidden: true, 'aria-live': 'polite' }, tipVal, tipTime);
  plot.append(cross, dot, tip);
  const axis = h('div', { class: 'ch-axis', 'aria-hidden': 'true' }, h('span', {}, clock(points[0].t)), h('span', {}, points[points.length - 1].partial ? 'şimdi' : clock(points[points.length - 1].end || points[points.length - 1].t)));
  box.append(plot, axis);

  const lastVal = vals[vals.length - 1];
  box.setAttribute('aria-label', `${name}: ${clock(points[0].t)} ile ${clock(points[points.length - 1].t)} arası, en düşük ${format(Math.min(...vals))}, en yüksek ${format(Math.max(...vals))}, son değer ${format(lastVal)}. Değerleri ok tuşlarıyla gez.`);

  let active = -1;
  function show(i) {
    if (i < 0 || i >= points.length) return;
    active = i;
    const p = points[i];
    const x = xPct(i);
    cross.hidden = false; cross.style.left = `${x}%`;
    if (kind === 'line' && p.v !== null && p.v !== undefined) { dot.hidden = false; dot.style.left = `${x}%`; dot.style.top = `${yPct(p.v)}%`; } else dot.hidden = true;
    bars.forEach((b, k) => b.classList.toggle('is-hover', k === i));
    tipVal.textContent = p.v === null || p.v === undefined ? 'Veri yok' : format(p.v);
    tipTime.textContent = p.partial ? 'şimdi (sürüyor)' : p.end && p.end !== p.t ? `${clock(p.t)} – ${clock(p.end)}` : clock(p.t);
    tip.hidden = false;
    tip.classList.toggle('is-left', x > 62);
    tip.style.left = `${x}%`;
  }
  function hide() { active = -1; cross.hidden = true; dot.hidden = true; tip.hidden = true; bars.forEach((b) => b.classList.remove('is-hover')); }
  plot.addEventListener('pointermove', (e) => {
    const r = plot.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    show(kind === 'bar' ? Math.min(points.length - 1, Math.floor(ratio * points.length)) : Math.round(ratio * (points.length - 1)));
  });
  plot.addEventListener('pointerleave', () => { if (document.activeElement !== box) hide(); });
  box.addEventListener('focus', () => show(active >= 0 ? active : points.length - 1));
  box.addEventListener('blur', hide);
  box.addEventListener('keydown', (e) => {
    const map = { ArrowLeft: -1, ArrowRight: 1 };
    if (e.key in map) { e.preventDefault(); show(Math.min(points.length - 1, Math.max(0, (active < 0 ? points.length - 1 : active) + map[e.key]))); }
    else if (e.key === 'Home') { e.preventDefault(); show(0); }
    else if (e.key === 'End') { e.preventDefault(); show(points.length - 1); }
    else if (e.key === 'Escape') hide();
  });
  return box;
}

/** Grafik kartı: başlık, büyük güncel değer, karşılaştırma notu ve grafik. */
export function chartCard({ title, value, note = '', delta = null, chart }) {
  return h('div', { class: 'ad-card ad-chart-card' },
    h('div', { class: 'ad-chart-head' },
      h('h2', {}, title),
      h('div', { class: 'ad-chart-figure' }, h('b', {}, value), delta ? h('span', { class: `ad-delta is-${delta.tone}` }, delta.text) : null),
      note ? h('p', { class: 'ad-card-sub' }, note) : null),
    chart);
}
