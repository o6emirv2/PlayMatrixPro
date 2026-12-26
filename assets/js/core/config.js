/*
 * API adresi çözümleme ve istemci yapılandırması.
 * Ön yüz aynı sunucudan (Render) veya ayrı bir statik barındırıcıdan (GitHub Pages) açılabilir:
 *  - <meta name="pm-api" content="https://..."> varsa o kullanılır.
 *  - Değilse önce aynı köken denenir; yanıt yoksa bilinen Render adresine geçilir.
 */
const FALLBACK_API = 'https://zentrastoreproyonlendirme.onrender.com';
const FALLBACK_FIREBASE = Object.freeze({
  apiKey: 'AIzaSyANhKrb7zuSzXouFq03Q_oWQJCQUglCNhE',
  authDomain: 'playmatrixpro-b18b7.firebaseapp.com',
  databaseURL: 'https://playmatrixpro-b18b7-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'playmatrixpro-b18b7',
  storageBucket: 'playmatrixpro-b18b7.firebasestorage.app',
  messagingSenderId: '401147567674',
  appId: '1:401147567674:web:2238fbd8f536956f2c5f03',
  measurementId: 'G-QT1DY6JWM1'
});
const CACHE_KEY = 'pm_api_base_v2';
/** Yalnızca statik ön yüz sunan alan adları (GitHub Pages): /api orada yok, doğrudan API sunucusuna gidilir. */
const STATIC_HOSTS = /(^|\.)playmatrix\.com\.tr$|\.github\.io$/i;

let apiBase = '';
let publicConfig = null;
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
  const meta = document.querySelector('meta[name="pm-api"]')?.content?.trim();
  if (meta) return (apiBase = meta.replace(/\/+$/, ''));
  const host = location.hostname;
  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.onrender.com')) return (apiBase = location.origin);
  if (STATIC_HOSTS.test(host)) return (apiBase = FALLBACK_API);
  try { const cached = sessionStorage.getItem(CACHE_KEY); if (cached) return (apiBase = cached); } catch (_) { /* yoksay */ }
  apiBase = (await probe(location.origin, 2500)) ? location.origin : FALLBACK_API;
  try { sessionStorage.setItem(CACHE_KEY, apiBase); } catch (_) { /* yoksay */ }
  return apiBase;
}

export function getApiBase() { return apiBase; }

/**
 * Herkese açık yapılandırmayı yükler. Render ücretsiz planda sunucu uykudan uyanırken
 * ilk istek 30–60 sn sürebilir; onSlow geri çağrısıyla kullanıcıya bilgi verilir.
 */
export async function loadPublicConfig({ onSlow } = {}) {
  await resolveApiBase();
  let attempt = 0;
  let slowTimer = setTimeout(() => onSlow && onSlow(), 3500);
  try {
    while (attempt < 8) {
      attempt += 1;
      try {
        const res = await fetch(`${apiBase}/api/public/config`, { signal: timeoutSignal(20000), cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          serverOffset = Number(data.serverTime || Date.now()) - Date.now();
          publicConfig = { ...data, firebase: data.firebase && data.firebase.apiKey ? data.firebase : FALLBACK_FIREBASE };
          return publicConfig;
        }
      } catch (_) { /* tekrar dene */ }
      await new Promise((r) => setTimeout(r, Math.min(8000, 1200 * attempt)));
    }
    throw new Error('Sunucuya ulaşılamadı.');
  } finally { clearTimeout(slowTimer); slowTimer = null; }
}

export function getConfig() { return publicConfig; }
export function setConfig(next) { if (publicConfig) publicConfig.config = next; }
export function serverNow() { return Date.now() + serverOffset; }
export function setServerOffset(offset) { serverOffset = offset; }
export const FIREBASE_DEFAULTS = FALLBACK_FIREBASE;
