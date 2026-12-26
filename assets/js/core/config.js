/*
 * API adresi, herkese açık ayarlar ve sunucu saati.
 * Ön yüz API sunucusundan (Render) ya da ayrı bir statik barındırıcıdan (GitHub Pages) açılabilir. Tanınmayan bir
 * adreste önce aynı köken denenir, orada API yoksa bilinen Render adresine geçilir.
 */
const FALLBACK_API = 'https://zentrastoreproyonlendirme.onrender.com';
const CACHE_KEY = 'pm_api_base_v2';
/** Yalnızca statik ön yüz sunan alan adları (GitHub Pages): /api orada yok, doğrudan API sunucusuna gidilir. */
const STATIC_HOSTS = /(^|\.)playmatrix\.com\.tr$|\.github\.io$/i;

let apiBase = '';
let serverOffset = 0;

/** İstek zaman aşımı sinyali; AbortSignal.timeout olmayan eski Safari sürümlerinde de çalışır. */
export function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), ms);
  return ctl.signal;
}

async function probe(base, timeoutMs) {
  try {
    const res = await fetch(`${base}/api/health`, { signal: timeoutSignal(timeoutMs), cache: 'no-store' });
    if (!res.ok) return false;
    const data = await res.json();
    return data && data.service === 'playmatrix';
  } catch { return false; }
}

export async function resolveApiBase() {
  if (apiBase) return apiBase;
  const host = location.hostname;
  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.onrender.com')) return (apiBase = location.origin);
  if (STATIC_HOSTS.test(host)) return (apiBase = FALLBACK_API);
  try { const cached = sessionStorage.getItem(CACHE_KEY); if (cached) return (apiBase = cached); } catch (_) { /* yoksay */ }
  apiBase = (await probe(location.origin, 2500)) ? location.origin : FALLBACK_API;
  try { sessionStorage.setItem(CACHE_KEY, apiBase); } catch (_) { /* yoksay */ }
  return apiBase;
}

/**
 * Herkese açık yapılandırmayı yükler. Render ücretsiz planda sunucu uykudan uyanırken
 * ilk istek 30–60 sn sürebilir; onSlow geri çağrısıyla kullanıcıya bilgi verilir.
 */
export async function loadPublicConfig(onSlow) {
  await resolveApiBase();
  const slowTimer = setTimeout(onSlow, 3500);
  try {
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      try {
        const res = await fetch(`${apiBase}/api/public/config`, { signal: timeoutSignal(20000), cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          serverOffset = data.serverTime - Date.now();
          return data;
        }
      } catch (_) { /* tekrar dene */ }
      await new Promise((r) => setTimeout(r, Math.min(8000, 1200 * attempt)));
    }
    throw Object.assign(new Error('Sunucuya ulaşılamadı'), { code: 'UNREACHABLE' });
  } finally { clearTimeout(slowTimer); }
}

export function serverNow() { return Date.now() + serverOffset; }
export function setServerOffset(offset) { serverOffset = offset; }
