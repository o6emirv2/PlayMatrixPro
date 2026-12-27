/* DOM ve biçimlendirme yardımcıları. Dinamik metin her zaman düz metin olarak basılır (XSS koruması). */
import { serverNow } from './config.js?v=10';

/* ?v=: simge seti değişince önbellekteki eski sprite yerine yenisi alınsın (servis çalışanı simgeleri önbellekten verir) */
const SPRITE = `${new URL('../../icons/sprite.svg', import.meta.url).pathname}?v=10`;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** h('div', { class, on: { click }, data: {...}, attrs }, ...children) */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'on') for (const [ev, fn] of Object.entries(value)) el.addEventListener(ev, fn);
    else if (key === 'data') for (const [k, v] of Object.entries(value)) el.dataset[k] = v;
    else if (key === 'style') for (const [k, v] of Object.entries(value)) el.style.setProperty(k, v);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function icon(name, cls = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', `i ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `${SPRITE}#i-${name}`);
  svg.append(use);
  return svg;
}

export const qs = (sel, root = document) => root.querySelector(sel);
export const qsa = (sel, root = document) => [...root.querySelectorAll(sel)];
/** Elemanın içeriğini değiştirir; null ve false çocuklar atlanır (yerleşik replaceChildren bunları yazıya döker). */
/** Yazıyı yalnızca değiştiyse yazar: sık yenilenen alanlar boşuna yeniden çizilmez. */
export function setText(el, text) { if (el && el.textContent !== text) el.textContent = text; }
export function replace(el, ...children) { el.replaceChildren(); return append(el, children); }

/* ---------- Biçimlendirme (tr-TR) ---------- */
const nf = new Intl.NumberFormat('tr-TR');
/** 1000 → 1B, 2500 → 2,5B, 1000000 → 1M: pulun üstüne sığacak kısa tutar. */
export const fmtShort = (v) => { const t = (n) => String(Math.round(n * 100) / 100).replace('.', ','); return v >= 1e6 ? `${t(v / 1e6)}M` : v >= 1000 ? `${t(v / 1000)}B` : String(v); };
export const fmtNum = (n) => nf.format(Math.trunc(Number(n) || 0));
/** Aşağı yuvarlama (sunucudaki server/lib/money.js ile aynı): 1.15 * 100 = 114.99999… olduğundan küçük bir pay eklenir. */
export const floorSafe = (n) => Math.floor(Number(n) + 1e-6);
export const floor2 = (n) => floorSafe(Number(n) * 100) / 100;
export const fmtMult = (m) => `${floor2(m || 1).toFixed(2).replace('.', ',')}x`;
export const fmtPct = (p) => `%${(Math.round(Number(p || 0) * 10) / 10).toString().replace('.', ',')}`;

export function timeAgo(ts) {
  const diff = serverNow() - Number(ts || 0);
  if (diff < 45000) return 'az önce';
  const min = Math.round(diff / 60000);
  if (min < 60) return `${min} dk önce`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} sa önce`;
  const day = Math.round(hr / 24);
  if (day === 1) return 'dün';
  if (day < 7) return `${day} gün önce`;
  return new Date(Number(ts)).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short', timeZone: 'Europe/Istanbul' });
}

export function clock(ts) { return new Date(Number(ts)).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' }); }
export function dateTime(ts) { return new Date(Number(ts)).toLocaleString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' }); }

export function countdown(ms) {
  let s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400); s -= d * 86400;
  const hh = Math.floor(s / 3600); s -= hh * 3600;
  const mm = Math.floor(s / 60); s -= mm * 60;
  const p = (n) => String(n).padStart(2, '0');
  if (d > 0) return `${d}g ${p(hh)}:${p(mm)}:${p(s)}`;
  if (hh > 0) return `${p(hh)}:${p(mm)}:${p(s)}`;
  return `${p(mm)}:${p(s)}`;
}

/** Kendiliğinden ilerlemeyen metinler için saniyesiz kalan süre: "2 gün 5 sa", "5 sa 12 dk", "12 dk". */
export function timeLeft(ms) {
  const min = Math.max(1, Math.ceil(ms / 60000));
  const days = Math.floor(min / 1440); const hours = Math.floor((min % 1440) / 60);
  if (days) return `${days} gün ${hours} sa`;
  return hours ? `${hours} sa ${min % 60} dk` : `${min} dk`;
}

export function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Butonu yükleniyor durumuna alır, iş bitince eski haline döndürür. */
export async function withLoading(btn, fn) {
  btn.classList.add('is-loading');
  btn.disabled = true;
  try { return await fn(); } finally { btn.classList.remove('is-loading'); btn.disabled = false; }
}

export function params() { return new URLSearchParams(location.search); }
export function setParam(key, value) {
  const url = new URL(location.href);
  if (value === null || value === undefined || value === '') url.searchParams.delete(key); else url.searchParams.set(key, value);
  history.replaceState(null, '', url);
}

export const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
