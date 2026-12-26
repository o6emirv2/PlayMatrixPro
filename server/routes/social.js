'use strict';
/** Sosyal Merkez HTTP uç noktaları (anlık olaylar soket üzerinden de iletilir). */
const express = require('express');
const V = require('../lib/validate');
const social = require('../services/social');
const support = require('../services/support');
const { requireUser } = require('../middleware/auth');
const { limiter } = require('../middleware/security');

const router = express.Router();
router.use('/social', requireUser);
router.use('/support', requireUser);

router.get('/social/summary', async (req, res) => {
  const [friends, dmUnread] = await Promise.all([social.listFriends(req.uid), social.unreadDMCount(req.uid)]);
  res.json({ ok: true, counts: { ...friends.counts, dmUnread } });
});

router.get('/social/friends', async (req, res) => { res.json({ ok: true, ...(await social.listFriends(req.uid)) }); });
router.post('/social/friends/request', async (req, res) => { res.json({ ok: true, ...(await social.sendRequest(req.uid, { uid: req.body?.uid, username: req.body?.username })) }); });
router.post('/social/friends/respond', async (req, res) => { res.json({ ok: true, ...(await social.respondRequest(req.uid, req.body?.uid, V.bool(req.body?.accept))) }); });
router.post('/social/friends/remove', async (req, res) => { await social.removeFriend(req.uid, req.body?.uid); res.json({ ok: true }); });
router.get('/social/search', limiter({ windowMs: 60000, max: 40 }), async (req, res) => { res.json({ ok: true, items: await social.search(req.uid, req.query.q) }); });
router.post('/social/block', async (req, res) => { await social.block(req.uid, req.body?.uid); res.json({ ok: true }); });
router.post('/social/unblock', async (req, res) => { await social.unblock(req.uid, req.body?.uid); res.json({ ok: true }); });
router.get('/social/relation/:uid', async (req, res) => { res.json({ ok: true, ...(await social.relation(req.uid, req.params.uid)) }); });
router.get('/social/blocked', async (req, res) => { res.json({ ok: true, items: await social.blockedList(req.uid) }); });

router.get('/social/global', (_req, res) => { res.json({ ok: true, items: social.globalHistory() }); });
router.post('/social/global', async (req, res) => { res.json({ ok: true, item: await social.sendGlobal(req.uid, req.body?.text) }); });
router.delete('/social/global/:id', async (req, res) => { await social.deleteGlobal(req.params.id, { uid: req.uid }); res.json({ ok: true }); });

router.get('/social/dm', async (req, res) => { res.json({ ok: true, items: await social.dmThreads(req.uid) }); });
router.get('/social/dm/:uid', async (req, res) => { res.json({ ok: true, ...(await social.dmHistory(req.uid, req.params.uid, Number(req.query.before) || 0)) }); });
router.post('/social/dm/:uid', async (req, res) => { res.json({ ok: true, item: await social.sendDM(req.uid, req.params.uid, req.body?.text, req.body?.cid) }); });
router.post('/social/dm/:uid/read', async (req, res) => { await social.markDMRead(req.uid, req.params.uid); res.json({ ok: true }); });

router.post('/social/report', limiter({ windowMs: 3600000, max: 20 }), async (req, res) => { await social.report(req.uid, req.body || {}); res.json({ ok: true }); });
router.post('/social/invite', async (req, res) => { res.json({ ok: true, invite: await social.sendInvite(req.uid, req.body || {}) }); });
router.get('/social/invites', (req, res) => { res.json({ ok: true, items: social.pendingInvites(req.uid) }); });
router.post('/social/invite/:id/respond', (req, res) => { res.json({ ok: true, ...social.respondInvite(req.uid, req.params.id, V.bool(req.body?.accept)) }); });

router.get('/support/meta', (_req, res) => { res.json({ ok: true, categories: support.CATEGORIES }); });
router.get('/support/tickets', async (req, res) => { res.json({ ok: true, items: await support.listForUser(req.uid) }); });
router.post('/support/tickets', async (req, res) => { res.status(201).json({ ok: true, ticket: await support.create(req.uid, req.body || {}) }); });
router.post('/support/tickets/:id/reply', async (req, res) => { res.json({ ok: true, ticket: await support.reply(req.uid, req.params.id, req.body?.text) }); });
router.post('/support/tickets/:id/close', async (req, res) => { res.json({ ok: true, ticket: await support.setStatus(req.params.id, 'closed', null, req.uid) }); });
router.post('/support/tickets/:id/seen', async (req, res) => { await support.markSeen(req.uid, req.params.id); res.json({ ok: true }); });

module.exports = router;
