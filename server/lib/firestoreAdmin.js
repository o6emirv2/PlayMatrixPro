'use strict';
/**
 * Firestore Admin REST yardımcıları (bağımlılıksız):
 *  - createDatabase: projede Firestore veritabanı yoksa (Native mod) oluşturmayı dener.
 *  - ensureIndexes:  firebase/firestore.indexes.json'daki bileşik dizinleri kurar (varsa atlanır).
 * Hizmet hesabının yetkisi yetmezse (403) sessizce { ok:false } döner; çağıran taraf yedek depoya geçer.
 */
const API = 'https://firestore.googleapis.com/v1';

async function call(fetchImpl, token, method, url, body, timeoutMs = 20000) {
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    return { ok: false, status: 0, reason: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', message: String(error?.message || error) };
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return { ok: true, status: res.status, data };
  return { ok: false, status: res.status, reason: data?.error?.status || `HTTP_${res.status}`, message: String(data?.error?.message || '').slice(0, 300) };
}

/**
 * Firestore veritabanını oluşturur. Dönüş: { started, exists?, locationId?, reason?, message? }
 * Konumlar sırayla denenir (konum reddedilirse sonrakine geçilir).
 */
async function createDatabase({ projectId, databaseId = '(default)', getToken, locations = ['eur3', 'europe-west1', 'europe-west3'], fetchImpl = globalThis.fetch }) {
  if (!projectId) return { started: false, reason: 'NO_PROJECT' };
  let token;
  try { token = await getToken(); } catch (error) { return { started: false, reason: 'TOKEN', message: String(error?.message || error) }; }
  let last = { started: false, reason: 'LOCATION' };
  for (const locationId of locations) {
    const url = `${API}/projects/${encodeURIComponent(projectId)}/databases?databaseId=${encodeURIComponent(databaseId)}`;
    const r = await call(fetchImpl, token, 'POST', url, { type: 'FIRESTORE_NATIVE', locationId });
    if (r.ok) return { started: true, locationId, operation: r.data?.name || '' };
    if (r.status === 409 || r.reason === 'ALREADY_EXISTS') return { started: true, exists: true };
    last = { started: false, status: r.status, reason: r.reason, message: r.message };
    // Konum geçersiz/uygunsuzsa sonraki konumu dene; yetki veya başka hata ise denemeyi bırak.
    if (!(r.status === 400 && /location/i.test(r.message))) break;
  }
  return last;
}

/** Bileşik dizinleri oluşturur. Var olanlar (409) başarı sayılır. Dönüş: { created, existing, failed } */
async function ensureIndexes({ projectId, databaseId = '(default)', getToken, indexes = [], fetchImpl = globalThis.fetch }) {
  const out = { created: 0, existing: 0, failed: 0, reason: '' };
  if (!projectId || !indexes.length) return out;
  let token;
  try { token = await getToken(); } catch (error) { out.failed = indexes.length; out.reason = 'TOKEN'; return out; }
  for (const idx of indexes) {
    const url = `${API}/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/collectionGroups/${encodeURIComponent(idx.collectionGroup)}/indexes`;
    const r = await call(fetchImpl, token, 'POST', url, { queryScope: idx.queryScope || 'COLLECTION', fields: idx.fields });
    if (r.ok) out.created += 1;
    else if (r.status === 409 || r.reason === 'ALREADY_EXISTS') out.existing += 1;
    else { out.failed += 1; out.reason = r.reason || out.reason; }
  }
  return out;
}

module.exports = { createDatabase, ensureIndexes };
