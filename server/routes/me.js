'use strict';
/** Oturum açmış kullanıcının kendi hesabı: profil, ayarlar, bildirimler, hesap hareketleri. */
const express = require('express');
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const users = require('../services/users');
const rewards = require('../services/rewards');
const wheel = require('../services/wheel');
const economy = require('../services/economy');
const notifications = require('../services/notifications');
const social = require('../services/social');
const support = require('../services/support');
const { requireUser, requireAuth } = require('../middleware/auth');
const { limiter } = require('../middleware/security');
const realtime = require('../realtime/socket');

const router = express.Router();
/** Görünüm, ad ya da ayar değişince oyuncunun açık diğer sekme ve cihazları da tazelenir. */
const tellOtherDevices = (uid, user) => realtime.emitToUser(uid, 'profile:changed', { at: Number(user?.updatedAt || 0) });
// Profil henüz yoksa 403 yerine 200 + needsProfile döner (istemci kullanıcı adı adımını gösterir).
router.get('/me', requireAuth, async (req, res, next) => {
  const user = await users.getUser(req.uid, { fresh: true });
  if (!user) return res.json({ ok: true, needsProfile: true, email: req.auth.email || '', emailVerified: !!req.auth.email_verified });
  return next();
});
router.use('/me', requireUser);

router.get('/me', async (req, res) => {
  const user = await users.getUser(req.uid, { fresh: true });
  const [wheelStatus, notif, dmUnread, tickets] = await Promise.all([
    wheel.status(req.uid).catch(() => null),
    notifications.list(req.uid, 30).catch(() => ({ items: [], unread: 0 })),
    social.unreadDMCount(req.uid).catch(() => 0),
    support.listForUser(req.uid).catch(() => [])
  ]);
  res.json({
    ok: true,
    profile: users.privateProfile(user),
    wheel: wheelStatus,
    unread: { notifications: notif.unread, dm: dmUnread, support: tickets.filter((t) => t.unreadForUser).length }
  });
});

router.patch('/me', limiter({ windowMs: 60000, max: 30 }), async (req, res) => {
  const user = await users.updateProfile(req.uid, req.body || {});
  res.json({ ok: true, profile: users.privateProfile(user) });
  tellOtherDevices(req.uid, user);
});

router.post('/me/username', limiter({ windowMs: 3600000, max: 10 }), async (req, res) => {
  await users.changeUsername(req.uid, req.body?.username);
  const user = await users.getUser(req.uid, { fresh: true });
  res.json({ ok: true, profile: users.privateProfile(user) });
  tellOtherDevices(req.uid, user);
});

router.post('/me/claim-email-bonus', limiter({ windowMs: 60000, max: 6 }), async (req, res) => {
  const result = await rewards.claimEmailBonus(req.uid);
  const user = await users.getUser(req.uid, { fresh: true });
  res.json({ ok: true, ...result, profile: users.privateProfile(user) });
});

router.get('/me/ledger', async (req, res) => {
  const items = await economy.ledgerFor(req.uid, 50);
  res.json({ ok: true, items: items.map((i) => ({ id: i.id, delta: i.delta, balanceAfter: i.balanceAfter, reason: i.reason, label: i.label, at: i.at })) });
});

router.get('/me/notifications', async (req, res) => { res.json({ ok: true, ...(await notifications.list(req.uid, 40)) }); });
router.post('/me/notifications/read', async (req, res) => { await notifications.markRead(req.uid, String(req.body?.id || '')); res.json({ ok: true }); });
router.post('/me/notifications/read-all', async (req, res) => { await notifications.markAllRead(req.uid); res.json({ ok: true }); });
router.post('/me/notifications/clear', async (req, res) => { await notifications.clearAll(req.uid); res.json({ ok: true }); });

/** Tüm cihazlardaki oturumları kapat. */
router.post('/me/sign-out-everywhere', limiter({ windowMs: 3600000, max: 5 }), async (req, res) => {
  const s = fb.get();
  if (!s.db || !s.auth) throw fail(503, 'SERVICE_UNAVAILABLE');
  await s.auth.revokeRefreshTokens(req.uid);
  await s.db.collection('users').doc(req.uid).update({ 'status.sessionsRevokedAt': Date.now() });
  users.invalidate(req.uid);
  realtime.disconnectUser(req.uid, 'SIGNED_OUT');
  res.json({ ok: true });
});

module.exports = router;
