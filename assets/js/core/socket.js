/* Socket.io istemcisi: oturum değişince yeniden kimlik doğrular, sunucu saati farkını hesaplar. */
import { io } from '../../vendor/socket.io.esm.min.js';
import { resolveApiBase, setServerOffset } from './config.js?v=6';
import { getToken } from './auth.js?v=6';

let socket = null;
let page = 'home';
const handlers = new Map();
const statusListeners = new Set();
let status = 'idle';
let retryTimer = 0;
let retryCount = 0;

function setStatus(next) {
  if (status === next) return;
  status = next;
  statusListeners.forEach((fn) => { try { fn(next); } catch (error) { console.error('[soket durumu]', error); } });
}

/**
 * Socket.io, sunucunun reddettiği ya da kapattığı bağlantıyı kendiliğinden yenilemez (yalnızca ağ kopmalarını yeniler).
 * Bu durumda artan aralıklarla elle yeniden bağlanılır.
 */
function retryLater(base = 1500) {
  clearTimeout(retryTimer);
  const wait = Math.min(30000, base * 2 ** Math.min(5, retryCount));
  retryCount += 1;
  retryTimer = setTimeout(() => { if (socket && !socket.connected) { setStatus('connecting'); socket.connect(); } }, wait);
}
export function onStatus(fn) { statusListeners.add(fn); fn(status); return () => statusListeners.delete(fn); }
export function getSocket() { return socket; }

export async function connectSocket(opts = {}) {
  page = opts.page || page;
  if (socket) return socket;
  const base = await resolveApiBase();
  socket = io(base, {
    transports: ['websocket', 'polling'],
    auth: (cb) => { getToken().then((token) => cb({ token: token || '', page })).catch(() => cb({ page })); },
    reconnectionDelay: 1000,
    reconnectionDelayMax: 8000,
    timeout: 20000
  });
  setStatus('connecting');
  socket.on('connect', () => { retryCount = 0; clearTimeout(retryTimer); setStatus('online'); syncTime(); });
  socket.on('disconnect', (reason) => {
    setStatus('offline');
    if (reason === 'io server disconnect') retryLater();
  });
  socket.on('connect_error', (err) => {
    if (err?.data?.code === 'ACCOUNT_BANNED') { setStatus('banned'); return; }
    setStatus('offline');
    if (!socket.active) retryLater(3000);
  });
  socket.on('hello', (d) => { if (d?.serverTime) setServerOffset(d.serverTime - Date.now()); });
  for (const [event, set] of handlers) for (const fn of set) socket.on(event, fn);
  watchNetwork();
  return socket;
}

/** Oturum açıldı/kapandı: yeni kimlikle yeniden bağlan. */
export function reauthSocket() {
  if (!socket) return;
  clearTimeout(retryTimer);
  retryCount = 0;
  socket.disconnect();
  setStatus('connecting');
  socket.connect();
}

/** Ağ gidip gelince ya da telefon uykudan dönünce ölü bağlantı, ping süresi beklenmeden yenilenir. */
function watchNetwork() {
  let hiddenAt = 0;
  const usable = () => socket && !['idle', 'banned'].includes(status);
  window.addEventListener('offline', () => { if (socket?.connected) socket.io.engine?.close(); });
  window.addEventListener('online', () => { if (usable() && !socket.connected) reauthSocket(); });
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (!usable()) return;
    if (!socket.connected) { reauthSocket(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 20000) {
      const r = await request('time:sync', {}, 3500);
      if (r.error === 'TIMEOUT') reauthSocket();
    }
  });
}

export function onSocket(event, fn) {
  if (!handlers.has(event)) handlers.set(event, new Set());
  handlers.get(event).add(fn);
  if (socket) socket.on(event, fn);
  return () => { handlers.get(event)?.delete(fn); if (socket) socket.off(event, fn); };
}

/** Onaylı (ack) emit; zaman aşımında hata döner. */
export function request(event, payload = {}, timeoutMs = 10000) {
  return new Promise((resolve) => {
    if (!socket || !socket.connected) return resolve({ ok: false, error: 'OFFLINE', message: 'Sunucuyla bağlantı yok. Yeniden bağlanılıyor…' });
    socket.timeout(timeoutMs).emit(event, payload, (err, res) => {
      if (err) resolve({ ok: false, error: 'TIMEOUT', message: 'Sunucu yanıt vermedi. Tekrar dene.' });
      else resolve(res || { ok: false, error: 'EMPTY' });
    });
  });
}

export function send(event, payload) { if (socket && socket.connected) socket.emit(event, payload); }

async function syncTime() {
  const samples = [];
  for (let i = 0; i < 3; i += 1) {
    const t0 = Date.now();
    const res = await request('time:sync', {}, 4000);
    const t1 = Date.now();
    if (res && res.serverTime) samples.push({ rtt: t1 - t0, offset: res.serverTime - (t0 + (t1 - t0) / 2) });
  }
  if (samples.length) { samples.sort((a, b) => a.rtt - b.rtt); setServerOffset(samples[0].offset); }
}
