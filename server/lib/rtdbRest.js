'use strict';
/**
 * Firebase Realtime Database REST istemcisi (bağımlılıksız).
 * Admin SDK'nın websocket istemcisi yerine REST kullanılır: bağlantı denemesi/uyarı gürültüsü yoktur,
 * her istek tek seferlik ve zaman aşımlıdır. Kimlik: hizmet hesabının OAuth2 erişim belirteci (access_token).
 */

class RtdbError extends Error {
  constructor(message, { status = 0, code = 'RTDB_ERROR' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Anahtar güvenli mi? RTDB yolu olarak `.`, `#`, `$`, `[`, `]` ve kontrol karakterleri kullanılamaz. */
const SEGMENT_RE = /^[^.#$[\]\u0000-\u001f\u007f]+$/;

function createRtdbClient({ url, getToken, fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
  const base = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^/\s]+$/i.test(base)) return null;

  const endpoint = (path, query = {}) => {
    const clean = String(path || '').split('/').filter(Boolean);
    for (const seg of clean) if (!SEGMENT_RE.test(seg)) throw new RtdbError(`Geçersiz RTDB yolu: ${path}`, { code: 'BAD_PATH' });
    const qs = new URLSearchParams(query);
    return `${base}/${clean.map(encodeURIComponent).join('/')}.json${qs.toString() ? `?${qs}` : ''}`;
  };

  async function request(method, path, body, query = {}) {
    const token = await getToken();
    const target = endpoint(path, { ...query, access_token: token });
    let res;
    try {
      res = await fetchImpl(target, {
        method,
        headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      throw new RtdbError(`Realtime Database'e ulaşılamadı: ${error?.message || error}`, { code: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK' });
    }
    const text = await res.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    if (!res.ok) {
      const message = (data && (data.error || data.message)) || text.slice(0, 200) || `HTTP ${res.status}`;
      const code = res.status === 404 ? 'NOT_FOUND' : res.status === 401 || res.status === 403 ? 'DENIED' : 'HTTP_ERROR';
      throw new RtdbError(String(message), { status: res.status, code });
    }
    return data;
  }

  return {
    url: base,
    /** Yolu okur (yoksa null). */
    get: (path, query) => request('GET', path, undefined, query),
    /** Çok yollu güncelleme: { 'a/b': değer, 'c': null (siler) }. */
    patch: (path, updates) => request('PATCH', path, updates),
    put: (path, value) => request('PUT', path, value),
    remove: (path) => request('DELETE', path)
  };
}

module.exports = { createRtdbClient, RtdbError };
