'use strict';
/**
 * Socket.io katmanı: kimlik doğrulama, çevrimiçi durum, bakiye/bildirim/sohbet olaylarının iletimi.
 * Oyun modülleri `onConnection` kancası ile kendi olaylarını ekler.
 */
const { Server } = require('socket.io');
const log = require('../lib/logger').child('socket');
const { createLimiter } = require('../lib/ttlMap');
const { verifyToken, sessionRevoked } = require('../middleware/auth');
const { isAllowedOrigin } = require('../middleware/security');
const users = require('../services/users');
const economy = require('../services/economy');
const notifications = require('../services/notifications');
const social = require('../services/social');
const adminAuth = require('../services/adminAuth');
const { presence } = require('../services/presence');
const { configService } = require('../services/configService');
const fb = require('../config/firebase');

let io = null;
const hooks = [];
const typingLimiter = createLimiter({ windowMs: 10000, max: 20 });
const genericLimiter = createLimiter({ windowMs: 10000, max: 60 });

function onConnection(fn) { hooks.push(fn); }
const ack = (cb, payload) => { if (typeof cb === 'function') { try { cb(payload); } catch (_) { /* yoksay */ } } };
const errPayload = (error) => ({ ok: false, error: error.code || 'INTERNAL', message: error.status && error.status < 500 ? error.message : 'Beklenmeyen bir hata oluştu.' });

/** Soket olay işleyicisi: hata yakalama + hız sınırı + ack. */
function handler(socket, fn, { auth = true } = {}) {
  return async (payload, cb) => {
    if (typeof payload === 'function') { cb = payload; payload = {}; }
    if (!genericLimiter(socket.id)) return ack(cb, { ok: false, error: 'RATE_LIMITED', message: 'Çok hızlı işlem yapıyorsun.' });
    if (auth && !socket.data.uid) return ack(cb, { ok: false, error: 'AUTH_REQUIRED', message: 'Bu işlem için giriş yapmalısın.' });
    if (auth && !fb.dbReady()) return ack(cb, { ok: false, error: 'SETUP_REQUIRED', message: 'PlayMatrix kısa bir bakımda. Birkaç dakika içinde yeniden açılacak.' });
    try { ack(cb, { ok: true, ...((await fn(payload || {}, socket)) || {}) }); }
    catch (error) { if (!error.status || error.status >= 500) log.error('Soket işleyici hatası', error); ack(cb, errPayload(error)); }
  };
}

function init(server) {
  io = new Server(server, {
    cors: { origin: (origin, cb) => cb(null, isAllowedOrigin(origin)), methods: ['GET', 'POST'], credentials: false },
    pingInterval: 20000,
    pingTimeout: 25000,
    maxHttpBufferSize: 64 * 1024,
    serveClient: false
  });

  io.use(async (socket, next) => {
    try {
      const token = String(socket.handshake.auth?.token || '');
      if (token) {
        const decoded = await verifyToken(token);
        if (decoded) {
          const user = await users.getUser(decoded.uid);
          if (user && users.isBanned(user)) return next(Object.assign(new Error('ACCOUNT_BANNED'), { data: { code: 'ACCOUNT_BANNED' } }));
          // "Tüm cihazlardan çık" sonrası eski belirteçle gelen bağlantı misafir sayılır
          if (!sessionRevoked(user, decoded)) {
            socket.data.uid = decoded.uid;
            socket.data.decoded = decoded;
            socket.data.hasProfile = !!user;
          }
        }
      }
      next();
    } catch (error) { next(Object.assign(new Error('AUTH_ERROR'), { data: { code: 'AUTH_ERROR' } })); }
  });

  io.on('connection', (socket) => {
    const uid = socket.data.uid;
    const activity = ['home', 'crash', 'chess', 'pisti', 'admin'].includes(socket.handshake.auth?.page) ? socket.handshake.auth.page : 'home';
    socket.data.activity = activity;
    if (uid && socket.data.hasProfile) {
      socket.join(`user:${uid}`);
      presence.connect(uid, socket.id, activity);
    }
    socket.emit('hello', { uid: uid || null, serverTime: Date.now() });

    socket.on('time:sync', (payload, cb) => ack(typeof payload === 'function' ? payload : cb, { serverTime: Date.now() }));
    socket.on('presence:activity', (data) => {
      if (!uid) return;
      socket.data.activity = String(data?.activity || 'home');
      presence.setActivity(uid, socket.id, socket.data.activity);
    });

    socket.on('chat:global:join', () => socket.join('chat:global'));
    socket.on('feed:subscribe', handler(socket, async () => { const feed = require('../services/feed'); socket.join('feed'); return { items: feed.list(20), thresholds: feed.THRESHOLDS }; }, { auth: false }));
    socket.on('feed:unsubscribe', () => socket.leave('feed'));
    socket.on('chat:global:leave', () => socket.leave('chat:global'));
    socket.on('chat:global:send', handler(socket, async (data) => ({ item: await social.sendGlobal(uid, data.text) })));
    socket.on('dm:send', handler(socket, async (data) => ({ item: await social.sendDM(uid, String(data.to || ''), data.text, data.cid) })));
    socket.on('dm:typing', async (data) => {
      const to = String(data?.to || '');
      if (!uid || !to || !typingLimiter(socket.id)) return;
      if (await social.areFriends(uid, to).catch(() => false)) io.to(`user:${to}`).emit('dm:typing', { from: uid, typing: !!data.typing });
    });

    socket.on('admin:join', handler(socket, async (data) => {
      const session = adminAuth.validate(data.session, socket.data.decoded);
      if (!session) throw Object.assign(new Error('Yönetici oturumu geçersiz.'), { status: 401, code: 'AUTH_INVALID' });
      socket.join('admin');
      socket.data.admin = true;
      socket.data.adminToken = session.token;
      return {};
    }));

    for (const hook of hooks) {
      try { hook(socket, io, { handler: (fn, opts) => handler(socket, fn, opts) }); } catch (error) { log.error('Soket kancası hatası', error); }
    }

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
    const prev = Number(previousLevel) || level - 1;
    const crossed = [10, 25, 45, 65, 85, 100].filter((t) => t > prev && t <= level);
    if (crossed.length) require('../services/feed').levelUp({ uid, level: crossed[crossed.length - 1] });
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
      socket.data.admin = false; socket.data.adminToken = null;
      socket.emit('admin:ended', { reason });
    }
  });
  social.events.on('report', () => io.to('admin').emit('admin:event', { type: 'report' }));
  require('../services/feed').events.on('item', (item) => io.to('feed').emit('feed:item', item));
  require('../services/support').events.on('ticket', (t) => io.to('admin').emit('admin:event', { type: 'ticket', id: t.id, subject: t.subject, reply: !!t.reply }));
  presence.on('change', async ({ uid, online, activity }) => {
    try {
      const friends = await social.friendUids(uid);
      const activityLabel = presence.info(uid).activityLabel;
      for (const f of friends) io.to(`user:${f}`).emit('presence', { uid, online, activity, activityLabel });
    } catch (_) { /* yoksay */ }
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
  if (!io || !uid) return 0;
  let n = 0;
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data.uid !== uid || socket.data.hasProfile) continue;
    socket.data.hasProfile = true;
    socket.join(`user:${uid}`);
    presence.connect(uid, socket.id, socket.data.activity || 'home');
    n += 1;
  }
  return n;
}

/**
 * Kullanıcının tüm soketlerini kapatır.
 * reason: ACCOUNT_BANNED | SIGNED_OUT (kendi isteği) | REVOKED (yönetici) | KICKED | ACCOUNT_DELETED
 */
function disconnectUser(uid, reason = 'ACCOUNT_BANNED') {
  if (!io) return;
  io.to(`user:${uid}`).emit('session:ended', { reason });
  // Bildirimin istemciye ulaşması için bağlantı kısa bir gecikmeyle kapatılır
  setTimeout(() => { if (io) io.in(`user:${uid}`).disconnectSockets(true); }, 150).unref?.();
}

/** Profil açmamış ziyaretçiler dahil toplam canlı bağlantı sayısı. */
function connectionCount() { return io ? io.sockets.sockets.size : 0; }

function emitToUser(uid, event, payload) { if (io) io.to(`user:${uid}`).emit(event, payload); }
function emitToAdmins(event, payload) { if (io) io.to('admin').emit(event, payload); }

module.exports = { init, onConnection, attachProfile, disconnectUser, connectionCount, emitToUser, emitToAdmins, get io() { return io; }, errPayload };
