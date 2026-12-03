'use strict';
/** Ödül merkezi: günlük çark, promosyon kodu, haftalık aktiflik yarışı. */
const express = require('express');
const time = require('../lib/time');
const { fail } = require('../lib/errors');
const { TtlMap } = require('../lib/ttlMap');
const wheel = require('../services/wheel');
const promo = require('../services/promo');
const rewards = require('../services/rewards');
const { configService } = require('../services/configService');
const { requireUser } = require('../middleware/auth');
const { limiter } = require('../middleware/security');

const router = express.Router();
const promoFailures = new TtlMap({ ttlMs: 3600000, max: 50000 });

router.use('/rewards', requireUser);

router.get('/rewards', async (req, res) => {
  const cfg = configService.get().rewards;
  const week = time.weekKey();
  const [wheelStatus, standings, history] = await Promise.all([
    wheel.status(req.uid),
    rewards.weeklyStandings(week, 50).catch(() => []),
    rewards.weeklyHistory(1).catch(() => [])
  ]);
  const mine = standings.find((r) => r.uid === req.uid) || null;
  res.json({
    ok: true,
    wheel: wheelStatus,
    weekly: {
      enabled: cfg.weekly.enabled,
      prizes: cfg.weekly.prizes,
      minWager: cfg.weekly.minWager,
      weekKey: week,
      resetsAt: time.nextWeekReset(),
      top: standings.slice(0, 10),
      me: mine ? { rank: mine.rank, wagered: mine.wagered, games: mine.games } : null,
      lastWeek: history[0] && history[0].status === 'done' ? { weekKey: history[0].weekKey, winners: (history[0].winners || []).map((w) => ({ rank: w.rank, username: w.username, avatar: w.avatar, frame: w.frame, amount: w.amount, wagered: w.wagered })) } : null
    },
    amounts: { signup: cfg.signup, emailVerify: cfg.emailVerify }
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
