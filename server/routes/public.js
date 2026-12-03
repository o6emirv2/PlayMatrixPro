'use strict';
/** Herkese açık uç noktalar: sağlık, istemci yapılandırması, liderlik, canlı özet, oyuncu kartı. */
const express = require('express');
const env = require('../config/env');
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const V = require('../lib/validate');
const { configService } = require('../services/configService');
const leaderboard = require('../services/leaderboard');
const users = require('../services/users');
const { presence } = require('../services/presence');
const live = require('../realtime/liveStats');
const { limiter } = require('../middleware/security');

const router = express.Router();
const startedAt = Date.now();

router.get('/health', (_req, res) => {
  const s = fb.get();
  res.json({ ok: true, service: 'playmatrix', version: '2.0.0', db: s.mode, uptimeSec: Math.round((Date.now() - startedAt) / 1000), time: Date.now() });
});

router.get('/public/config', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    ok: true,
    serverTime: Date.now(),
    siteUrl: env.siteUrl,
    apiUrl: env.apiUrl,
    devAuth: env.devAuth,
    firebase: env.firebase.web,
    config: configService.publicView(),
    live: live.summary()
  });
});

router.get('/public/live', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json({ ok: true, ...live.summary() }); });

router.get('/public/leaderboard', limiter({ windowMs: 60000, max: 60 }), async (req, res) => {
  const tab = V.oneOf(String(req.query.tab || 'level'), ['level', 'weekly', 'balance'], { fallback: 'level' });
  res.json({ ok: true, ...(await leaderboard.get(tab, 20)) });
});

router.get('/public/player/:uid', limiter({ windowMs: 60000, max: 60 }), async (req, res) => {
  const uid = V.uid(req.params.uid);
  const user = await users.getUser(uid);
  if (!user || users.isBanned(user)) throw fail(404, 'NOT_FOUND', 'Oyuncu bulunamadı.');
  res.json({ ok: true, player: users.publicProfile(user, presence.info(uid)) });
});

module.exports = router;
