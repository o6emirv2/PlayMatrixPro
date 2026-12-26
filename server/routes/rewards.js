'use strict';
/** Ödül merkezi: günlük çark, promosyon kodu, haftalık aktiflik yarışı. */
const express = require('express');
const time = require('../lib/time');
const { fail } = require('../lib/errors');
const { TtlMap } = require('../lib/ttlMap');
const wheel = require('../services/wheel');
const promo = require('../services/promo');
const rewards = require('../services/rewards');
const leaderboard = require('../services/leaderboard');
const { configService } = require('../services/configService');
const { requireUser } = require('../middleware/auth');
const { limiter } = require('../middleware/security');

const router = express.Router();
const promoFailures = new TtlMap({ ttlMs: 3600000, max: 50000 });

router.use('/rewards', requireUser);

/** Haftalık yarışın oyuncuya özel görünümü. */
router.get('/rewards', async (req, res) => {
  const { enabled, prizes, minWager } = configService.get().rewards.weekly;
  const [standings, [last]] = await Promise.all([leaderboard.weekly(), rewards.weeklyHistory(1)]);
  const mine = standings.find((r) => r.uid === req.uid);
  res.json({
    ok: true,
    weekly: {
      enabled,
      prizes,
      minWager,
      resetsAt: time.nextWeekReset(),
      top: standings.slice(0, 10),
      me: mine ? { rank: mine.rank, wagered: mine.wagered, games: mine.games } : null,
      lastWeek: last?.status === 'done' ? { weekKey: last.weekKey, winners: last.winners.map(({ rank, username, amount }) => ({ rank, username, amount })) } : null
    }
  });
});

router.post('/rewards/wheel/spin', limiter({ windowMs: 60000, max: 10 }), async (req, res) => {
  res.json({ ok: true, ...(await wheel.spin(req.uid)) });
});

router.post('/rewards/promo', limiter({ windowMs: 60000, max: 10 }), async (req, res) => {
  if ((promoFailures.get(req.uid) || 0) >= 15) throw fail(429, 'TOO_MANY_ATTEMPTS', 'Çok fazla geçersiz kod denedin. Bir saat sonra tekrar dene.');
  try {
    res.json({ ok: true, ...(await promo.claim(req.uid, req.body?.code)) });
  } catch (error) {
    if (error.code === 'PROMO_NOT_FOUND') promoFailures.set(req.uid, (promoFailures.get(req.uid) || 0) + 1);
    throw error;
  }
});

module.exports = router;
