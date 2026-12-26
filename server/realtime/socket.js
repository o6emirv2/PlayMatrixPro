'use strict';
/**
 * Socket.io katmanı: kimlik doğrulama, çevrimiçi durum, bakiye/bildirim/sohbet olaylarının iletimi.
 * Oyun modülleri `onConnection` kancası ile kendi olaylarını ekler.
 */
const { Server } = require('socket.io');
const log = require('../lib/logger').child('socket');
const { HttpError, fail, messageFor } = require('../lib/errors');
const { createLimiter } = require('../lib/ttlMap');
const { verifyToken, sessionRevoked } = require('../middleware/auth');
const { isAllowedOrigin } = require('../middleware/security');
const users = require('../services/users');
const economy = require('../services/economy');
const notifications = require('../services/notifications');
const social = require('../services/social');
const support = require('../services/support');
const feed = require('../services/feed');
const adminAuth = require('../services/adminAuth');
const { presence, ACTIVITY_LABELS } = require('../services/presence');
const { configService } = require('../services/configService');

let io = null;
const hooks = [];
const typingLimiter = createLimiter({ windowMs: 10000, max: 20 });
const genericLimiter = createLimiter({ windowMs: 10000, max: 60 });

/** fn(socket, handler): her yeni bağlantıda çağrılır. */
function onConnection(fn) { hooks.push(fn); }

const refusal = (code, message = messageFor(code)) => ({ ok: false, error: code, message });

/** Soket olay işleyicisi: hız sınırı, oturum ve hazırlık denetimi, hata yakalama, onay (ack). */
function handlerFor(socket) {
  return (fn, { auth = true } = {}) => async (payload, cb) => {
    if (typeof payload === 'function') { cb = payload; payload = {}; }
    const reply = (result) => { if (typeof cb === 'function') cb(result); };
    if (!genericLimiter(socket.id)) return reply(refusal('RATE_LIMITED'));
    if (auth && !socket.data.uid) return reply(refusal('AUTH_REQUIRED'));
    if (auth && !configService.ready) return reply(refusal('SETUP_REQUIRED'));
    try { return reply({ ok: true, ...(await fn(payload || {})) }); }
    catch (error) {
      const known = error instanceof HttpError;
      if (!known || error.status >= 500) log.error('Soket işleyici hatası', error);
      return reply(known ? refusal(error.code, error.message) : refusal('INTERNAL'));
    }
  };
}

const connectError = (code) => Object.assign(new Error(code), { data: { code } });

async function authenticate(socket, next) {
  try {
    const token = String(socket.handshake.auth?.token || '');
    const decoded = token ? await verifyToken(token) : null;
    if (decoded) {
      const user = await users.getUser(decoded.uid);
      if (user && users.isBanned(user)) return next(connectError('ACCOUNT_BANNED'));
      // "Tüm cihazlardan çık" sonrası eski belirteçle gelen bağlantı misafir sayılır
      if (!sessionRevoked(user, decoded)) Object.assign(socket.data, { uid: decoded.uid, decoded, hasProfile: !!user });
    }
    return next();
  } catch { return next(connectError('AUTH_ERROR')); }
}

function init(server) {
  io = new Server(server, {
    cors: { origin: (origin, cb) => cb(null, isAllowedOrigin(origin)), methods: ['GET', 'POST'], credentials: false },
    pingInterval: 20000,
    pingTimeout: 25000,
    maxHttpBufferSize: 64 * 1024,
    serveClient: false
  });
  io.use(authenticate);

  io.on('connection', (socket) => {
    const { uid } = socket.data;
    const handler = handlerFor(socket);
    const page = socket.handshake.auth?.page;
    socket.data.activity = Object.hasOwn(ACTIVITY_LABELS, page) ? page : 'home';
    if (uid && socket.data.hasProfile) {
      socket.join(`user:${uid}`);
      presence.connect(uid, socket.id, socket.data.activity);
    }
    socket.emit('hello', { uid: uid || null, serverTime: Date.now() });

    socket.on('time:sync', handler(async () => ({ serverTime: Date.now() }), { auth: false }));
    socket.on('feed:subscribe', handler(async () => { socket.join('feed'); return { items: feed.list(20), thresholds: feed.THRESHOLDS }; }, { auth: false }));
    socket.on('chat:global:join', () => { if (uid) socket.join('chat:global'); });
    socket.on('chat:global:leave', () => socket.leave('chat:global'));
    socket.on('chat:global:send', handler(async (data) => ({ item: await social.sendGlobal(uid, data.text) })));
    socket.on('dm:send', handler(async (data) => ({ item: await social.sendDM(uid, String(data.to || ''), data.text, data.cid) })));
    socket.on('dm:typing', async (data) => {
      const to = String(data?.to || '');
      if (!uid || !to || !typingLimiter(socket.id)) return;
      if (await social.areFriends(uid, to).catch(() => false)) io.to(`user:${to}`).emit('dm:typing', { from: uid, typing: !!data.typing });
    });
    socket.on('admin:join', handler(async (data) => {
      const session = adminAuth.validate(data.session, socket.data.decoded);
      if (!session) throw fail(401, 'AUTH_INVALID', 'Yönetici oturumu geçersiz.');
      socket.data.adminToken = session.token;
      socket.join('admin');
    }));

    for (const hook of hooks) hook(socket, handler);
    socket.on('disconnect', () => { if (uid) presence.disconnect(uid, socket.id); });
  });

  wireEvents();
  return io;
}

function wireEvents() {
  economy.events.on('balance', ({ uid, balance, delta, reason, progress, totalWagered }) => {
    const payload = { balance, delta, reason };
    if (progress) { payload.progress = progress; payload.totalWagered = totalWagered; }
    io.to(`user:${uid}`).emit('wallet', payload);
  });
  economy.events.on('levelUp', ({ uid, level, previousLevel }) => {
    feed.levelUp({ uid, level, previousLevel });
    io.to(`user:${uid}`).emit('level:up', { level, previousLevel });
    notifications.push(uid, { type: 'level', title: `Seviye ${level}!`, body: `Tebrikler, ${level}. seviyeye ulaştın.`, link: '/?panel=profile' }).catch(() => null);
  });
  economy.events.on('orphanRefund', ({ uid, amount }) => {
    notifications.push(uid, { type: 'game', title: 'Bahsin iade edildi', body: `Sunucu yeniden başlatıldığı için yarım kalan ${amount.toLocaleString('tr-TR')} MC bahsin hesabına iade edildi.` }).catch(() => null);
  });
  notifications.events.on('notify', ({ uid, item }) => io.to(`user:${uid}`).emit('notify', item));
  notifications.events.on('broadcast', (item) => io.emit('notify', item));
  social.events.on('global:new', (item) => io.to('chat:global').emit('chat:global:new', item));
  social.events.on('global:deleted', (data) => io.to('chat:global').emit('chat:global:deleted', data));
  social.events.on('global:cleared', () => io.to('chat:global').emit('chat:global:cleared', {}));
  social.events.on('dm:new', ({ item, from, cid }) => {
    io.to(`user:${item.to}`).emit('dm:new', { item, from });
    io.to(`user:${item.from}`).emit('dm:new', { item, from, cid });
  });
  social.events.on('dm:read', ({ uid, peerUid }) => {
    io.to(`user:${peerUid}`).emit('dm:read', { uid });   // karşı taraf "Görüldü" bilgisini görür
    io.to(`user:${uid}`).emit('dm:seen', { uid: peerUid }); // okuyanın diğer cihazlarında sayaç düşer
  });
  social.events.on('friends:changed', ({ uids }) => uids.forEach((u) => io.to(`user:${u}`).emit('friends:changed', {})));
  // Panelden çıkan ya da oturumu düşen yönetici canlı yönetim verisini (ör. sıradaki Crash noktası) almaya devam etmesin
  adminAuth.events.on('end', ({ token, reason }) => {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.adminToken !== token) continue;
      socket.leave('admin');
      socket.data.adminToken = null;
      socket.emit('admin:ended', { reason });
    }
  });
  social.events.on('report', () => emitToAdmins('admin:event', { type: 'report' }));
  support.events.on('ticket', ({ id, subject, reply }) => emitToAdmins('admin:event', { type: 'ticket', id, subject, reply: !!reply }));
  feed.events.on('item', (item) => io.to('feed').emit('feed:item', item));
  presence.on('change', async (change) => {
    const friends = await social.friendUids(change.uid).catch(() => []);
    for (const f of friends) io.to(`user:${f}`).emit('presence', change);
  });
  let configTimer = null;
  configService.on('change', () => {
    clearTimeout(configTimer);
    configTimer = setTimeout(() => io.emit('config', configService.publicView()), 300);
  });
}

/**
 * Profil, soket bağlandıktan sonra oluşturulduysa (yeni kayıt) o soketleri kullanıcının odasına alır.
 * Böylece bakiye, bildirim, mesaj ve çevrimiçi durumu sayfa yenilenmeden çalışır.
 */
function attachProfile(uid) {
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data.uid !== uid || socket.data.hasProfile) continue;
    socket.data.hasProfile = true;
    socket.join(`user:${uid}`);
    presence.connect(uid, socket.id, socket.data.activity);
  }
}

/**
 * Kullanıcının tüm soketlerini kapatır.
 * reason: ACCOUNT_BANNED | SIGNED_OUT (kendi isteği) | REVOKED (yönetici) | KICKED | ACCOUNT_DELETED
 */
function disconnectUser(uid, reason) {
  io.to(`user:${uid}`).emit('session:ended', { reason });
  // Bildirimin istemciye ulaşması için bağlantı kısa bir gecikmeyle kapatılır
  setTimeout(() => io.in(`user:${uid}`).disconnectSockets(true), 150).unref();
}

/** Profil açmamış ziyaretçiler dahil toplam canlı bağlantı sayısı. */
const connectionCount = () => io.sockets.sockets.size;
const emitToUser = (uid, event, payload) => io.to(`user:${uid}`).emit(event, payload);
const emitToAdmins = (event, payload) => io.to('admin').emit(event, payload);
const close = () => io.close();

module.exports = { init, onConnection, attachProfile, disconnectUser, connectionCount, emitToUser, emitToAdmins, close };
