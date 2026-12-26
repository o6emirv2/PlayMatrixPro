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
const feed = require('../services/feed');
const { presence } = require('../services/presence');
const live = require('../realtime/liveStats');
const { limiter } = require('../middleware/security');
const { version } = require('../../package.json');

const router = express.Router();

router.get('/health', (_req, res) => {
  const s = fb.get();
  res.json({ ok: true, service: 'playmatrix', version, db: s.mode, ready: configService.ready, dbStatus: s.dbStatus, storage: s.storage.kind, uptimeSec: Math.round(process.uptime()), time: Date.now() });
});

function setupView() {
  if (configService.ready) return { ready: true };
  const s = fb.get();
  const status = fb.dbReady() ? 'connecting' : s.dbStatus; // depo bağlandı, kayıtlı ayarlar okunuyor
  return { ready: false, status, projectId: s.projectId, databaseId: s.databaseId, help: fb.SETUP_HELP[status] };
}

router.get('/public/config', (_req, res) => {
  res.json({
    ok: true,
    serverTime: Date.now(),
    devAuth: env.devAuth,
    firebase: env.firebase.web,
    config: configService.publicView(),
    live: live.summary(),
    setup: setupView()
  });
});

router.get('/public/feed', (_req, res) => res.json({ ok: true, items: feed.list(20), thresholds: feed.THRESHOLDS }));

router.get('/public/live', (_req, res) => res.json({ ok: true, ...live.summary() }));

router.get('/public/leaderboard', limiter({ windowMs: 60000, max: 60 }), async (req, res) => {
  const tab = V.oneOf(String(req.query.tab || 'level'), ['level', 'weekly', 'balance'], { fallback: 'level' });
  res.json({ ok: true, ...(await leaderboard.get(tab, 20)) });
});

router.get('/public/player/:uid', limiter({ windowMs: 60000, max: 60 }), async (req, res) => {
  const uid = V.uid(req.params.uid);
  const user = await users.getUser(uid);
  if (!user || users.isBanned(user)) throw fail(404, 'NOT_FOUND', 'Oyuncu bulunamadı.');
  res.json({ ok: true, player: { ...users.publicProfile(user), ...presence.info(uid) } });
});

module.exports = router;
