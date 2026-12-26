/* Sunucu API istemcisi: Bearer token ekler, hataları { error, message } biçiminde fırlatır. */
import { resolveApiBase, timeoutSignal } from './config.js?v=6';

let tokenProvider = async () => null;
let adminSessionProvider = () => null;
let activityHook = null;
const listeners = new Set();

export function setTokenProvider(fn) { tokenProvider = fn; }
export function setAdminSessionProvider(fn) { adminSessionProvider = fn; }
/** Ağ etkinliği göstergesi için: istek başlarken +1, biterken -1 bildirilir. */
export function setActivityHook(fn) { activityHook = fn; }
/** Oturum geçersizleştiğinde (401/ACCOUNT_BANNED) dinleyicilere haber verir. */
export function onAuthError(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export class ApiError extends Error {
  constructor(status, code, message, data) { super(message); this.status = status; this.code = code; this.data = data; }
}

const NETWORK_MESSAGE = 'Sunucuya ulaşılamadı. İnternet bağlantını kontrol edip tekrar dene.';

async function request(method, path, body, opts = {}) {
  activityHook?.(1);
  try { return await send(method, path, body, opts); } finally { activityHook?.(-1); }
}

async function send(method, path, body, { auth = true, timeout = 20000, retries = method === 'GET' ? 2 : 0 } = {}) {
  const base = await resolveApiBase();
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth) {
    const token = await tokenProvider();
    if (token) headers.Authorization = `Bearer ${token}`;
    const adminSession = adminSessionProvider();
    if (adminSession) headers['X-Admin-Session'] = adminSession;
  }
  let lastError = null;
  const pause = (attempt) => new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: timeoutSignal(timeout), cache: 'no-store' });
      let data = {};
      try { data = await res.json(); } catch (_) { data = {}; }
      if (!res.ok || data.ok === false) {
        // Sunucu yeniden başlarken barındırıcının döndürdüğü 502/503/504: okuma isteklerinde kısa aralıkla yinele
        if (!data.error && res.status >= 502 && res.status <= 504 && attempt < retries) { await pause(attempt); continue; }
        const err = new ApiError(res.status, data.error || 'HTTP_' + res.status, data.message || (res.status >= 502 ? 'Sunucu şu an yanıt vermiyor. Birkaç saniye sonra tekrar dene.' : 'İşlem tamamlanamadı.'), data);
        err.path = path;
        if (res.status === 401 || data.error === 'ACCOUNT_BANNED') listeners.forEach((fn) => { try { fn(err); } catch (_) { /* yoksay */ } });
        throw err;
      }
      return data;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      lastError = error;
      if (attempt < retries) await pause(attempt);
    }
  }
  throw new ApiError(0, 'NETWORK', ['TimeoutError', 'AbortError'].includes(lastError?.name) ? 'Sunucu zamanında yanıt vermedi. Tekrar dene.' : NETWORK_MESSAGE);
}

export const api = {
  get: (path, opts) => request('GET', path, undefined, opts),
  post: (path, body = {}, opts) => request('POST', path, body, opts),
  patch: (path, body = {}, opts) => request('PATCH', path, body, opts),
  put: (path, body = {}, opts) => request('PUT', path, body, opts),
  del: (path, body, opts) => request('DELETE', path, body, opts)
};
