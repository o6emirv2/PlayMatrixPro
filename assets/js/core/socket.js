/* Socket.io istemcisi: oturum değişince yeniden kimlik doğrular, sunucu saati farkını hesaplar. */
import { io } from '../../vendor/socket.io.esm.min.js';
import { resolveApiBase, setServerOffset } from './config.js?v=5';
import { getToken } from './auth.js?v=5';

let socket = null;
let page = 'home';
const handlers = new Map();
const statusListeners = new Set();
let status = 'idle';

function setStatus(next) { status = next; statusListeners.forEach((fn) => fn(next)); }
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
  socket.on('connect', () => { setStatus('online'); syncTime(); });
  socket.on('disconnect', () => setStatus('offline'));
  socket.on('connect_error', (err) => { setStatus(err?.data?.code === 'ACCOUNT_BANNED' ? 'banned' : 'offline'); });
  socket.on('hello', (d) => { if (d?.serverTime) setServerOffset(d.serverTime - Date.now()); });
  for (const [event, set] of handlers) for (const fn of set) socket.on(event, fn);
  return socket;
}

/** Oturum açıldı/kapandı: yeni kimlikle yeniden bağlan. */
export function reauthSocket() {
  if (!socket) return;
  socket.disconnect();
  socket.connect();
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
