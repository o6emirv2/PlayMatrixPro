'use strict';
/**
 * YÖNETİM API'si (/api/admin/*)
 *
 * Giriş üç katmanlıdır: Firebase oturumu (yönetici e-postası/UID'si) → panel şifresi → güvenlik PIN'i.
 * Başarılı girişten sonra her istekte `X-Admin-Session` başlığı zorunludur. Değişiklik yapan her işlem
 * adminAudit koleksiyonuna yazılır.
 */
const express = require('express');
const env = require('../config/env');
const fb = require('../config/firebase');
const V = require('../lib/validate');
const time = require('../lib/time');
const { fail } = require('../lib/errors');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { limiter, clientIp } = require('../middleware/security');
const adminAuth = require('../services/adminAuth');
const adminUsers = require('../services/adminUsers');
const users = require('../services/users');
const audit = require('../services/audit');
const economy = require('../services/economy');
const promo = require('../services/promo');
const rewards = require('../services/rewards');
const leaderboard = require('../services/leaderboard');
const notifications = require('../services/notifications');
const social = require('../services/social');
const support = require('../services/support');
const botStats = require('../services/botStats');
const metrics = require('../services/metrics');
const feed = require('../services/feed');
const { configService, DEFAULTS, explain } = require('../services/configService');
const { presence, ACTIVITY_LABELS } = require('../services/presence');
const liveStats = require('../realtime/liveStats');
const realtime = require('../realtime/socket');
const games = require('../games');

const router = express.Router();
const actorOf = (req) => ({ uid: req.admin.uid, email: req.admin.email });
const log = (req, action, target = null, details = {}) => audit.record(action, { actor: actorOf(req), target, details, ip: clientIp(req) });
const crash = games.get('crash').admin;
const blackjack = games.get('blackjack').admin;
const chess = games.get('chess').admin;
const pisti = games.get('pisti').admin;

/** Bekleyen işler: menü rozetleri ve genel bakış aynı sayıyı gösterir. */
async function pendingCounts() {
  const [reports, tickets] = await Promise.all([social.listReports('open', 200), support.pending()]);
  return { reports: reports.length, tickets: tickets.open, ticketsActive: tickets.active };
}

/* ============================== Giriş ============================== */
const authLimiter = limiter({ windowMs: 15 * 60000, max: 30, code: 'TOO_MANY_ATTEMPTS' });

router.post('/admin/auth/start', authLimiter, requireAuth, (req, res) => {
  res.json({ ok: true, ...adminAuth.start(req.auth, clientIp(req)) });
});

router.post('/admin/auth/password', authLimiter, requireAuth, (req, res) => {
  res.json({ ok: true, ...adminAuth.step(req.auth, clientIp(req), req.body?.ticket, 'password', String(req.body?.password || '')) });
});

router.post('/admin/auth/pin', authLimiter, requireAuth, (req, res) => {
  res.json({ ok: true, ...adminAuth.step(req.auth, clientIp(req), req.body?.ticket, 'pin', String(req.body?.pin || '')) });
});

router.get('/admin/auth/status', requireAuth, (req, res) => {
  res.json({ ok: true, isAdmin: adminAuth.isAdminIdentity(req.auth), configured: adminAuth.configured(), session: !!adminAuth.validate(req.headers['x-admin-session'], req.auth) });
});

router.use('/admin', requireAdmin);

router.post('/admin/auth/logout', async (req, res) => {
  adminAuth.logout(req.headers['x-admin-session']);
  await log(req, 'admin.logout');
  res.json({ ok: true });
});

/* ============================== Genel bakış ============================== */
router.get('/admin/dashboard', async (_req, res) => {
  const activities = {};
  for (const uid of presence.onlineUids()) {
    const label = ACTIVITY_LABELS[presence.activityOf(uid)];
    activities[label] = (activities[label] || 0) + 1;
  }
  const { stats, history, queue } = crash.state();
  const [counts, pending, standings, players] = await Promise.all([adminUsers.counts(), pendingCounts(), leaderboard.weekly(), onlinePlayers(12)]);
  res.json({
    ok: true,
    online: presence.count(),
    sockets: presence.socketCount(),
    visitors: Math.max(0, realtime.connectionCount() - presence.socketCount()),
    activities: Object.entries(activities).map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
    players,
    live: liveStats.summary().games,
    users: counts,
    crash: { stats, history: history.slice(0, 20), queue },
    blackjack: blackjack.state().stats,
    bots: botStats.view(),
    pending,
    weekly: { resetsAt: time.nextWeekReset(), top: standings.slice(0, 5) },
    maintenance: configService.get().maintenance,
    server: systemInfo(),
    metrics: metrics.series(),
    feed: feed.list(12)
  });
});

/** Şu an çevrimiçi oyuncular (genel bakıştaki liste). */
async function onlinePlayers(limit) {
  const profiles = await users.getMany(presence.onlineUids().slice(0, limit));
  return [...profiles.values()].map((user) => {
    const { uid, username, avatar, frame, level } = users.publicProfile(user);
    return { uid, username, avatar, frame, level, activityLabel: presence.info(uid).activityLabel };
  });
}

router.get('/admin/pending', async (_req, res) => { res.json({ ok: true, pending: await pendingCounts() }); });

function systemInfo() {
  return {
    node: process.version,
    uptimeSec: Math.round(process.uptime()),
    rssMb: Math.round(process.memoryUsage().rss / 1048576),
    instanceId: env.instanceId,
    production: env.isProduction,
    storage: fb.storageInfo(),
    adminConfigured: adminAuth.configured(),
    serverTime: Date.now()
  };
}

router.get('/admin/system', (_req, res) => {
  res.json({ ok: true, server: systemInfo(), sessions: adminAuth.activeSessions(), runtime: audit.runtimeLog() });
});

/* ============================== Yapılandırma ============================== */
router.get('/admin/config', (_req, res) => { res.json({ ok: true, config: configService.get() }); });

router.patch('/admin/config', async (req, res) => {
  const patch = req.body?.patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw fail(400, 'VALIDATION');
  const problem = explain(patch, configService.get());
  if (problem) throw fail(400, 'VALIDATION', problem);
  const next = await configService.update(patch, actorOf(req));
  await log(req, 'config.update', Object.keys(patch).join(','), { patch });
  res.json({ ok: true, config: next });
});

const SECTIONS = ['maintenance', 'home', 'theme', 'rewards', 'wheel', 'promo', 'levels', 'chat', 'security', 'games.blackjack', 'games.crash', 'games.chess', 'games.pisti', 'games.chess.bot', 'games.pisti.bot'];
router.post('/admin/config/reset', async (req, res) => {
  const section = V.oneOf(req.body?.section, SECTIONS, { field: 'Bölüm' });
  const path = section.split('.');
  const value = structuredClone(path.reduce((node, key) => node[key], DEFAULTS));
  if (section === 'games.crash') value.queue = configService.get().games.crash.queue;
  const next = await configService.update(path.reduceRight((inner, key) => ({ [key]: inner }), value), actorOf(req));
  await log(req, 'config.reset', section);
  res.json({ ok: true, config: next });
});

/* ============================== Kullanıcılar ============================== */
router.get('/admin/users', async (req, res) => { res.json({ ok: true, users: await adminUsers.list(req.query) }); });

router.get('/admin/users/:uid', async (req, res) => {
  res.json({ ok: true, ...(await adminUsers.detail(V.uid(req.params.uid))) });
});

router.patch('/admin/users/:uid', async (req, res) => {
  const uid = V.uid(req.params.uid);
  const changes = await adminUsers.updateProfile(uid, req.body || {});
  await log(req, 'user.update', uid, changes);
  res.json({ ok: true, changes });
});

router.post('/admin/users/:uid/balance', async (req, res) => {
  const uid = V.uid(req.params.uid);
  const mode = V.oneOf(req.body?.mode, ['add', 'remove', 'set'], { field: 'İşlem' });
  const note = V.cleanText(req.body?.note, 160);
  if (!note) throw fail(400, 'VALIDATION', 'Bakiye işlemleri için açıklama zorunludur.');
  let result;
  if (mode === 'set') {
    const balance = V.int(req.body?.amount, { min: 0, max: 1_000_000_000, field: 'Bakiye' });
    result = await economy.setBalance({ uid, balance, actor: actorOf(req), note });
  } else {
    const amount = V.int(req.body?.amount, { min: 1, max: 100_000_000, field: 'Tutar' });
    const delta = mode === 'add' ? amount : -amount;
    result = await economy.credit({ uid, amount: delta, reason: mode === 'add' ? 'admin_credit' : 'admin_debit', key: `admin_${uid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, meta: { note }, actor: actorOf(req), allowNegativeResult: true });
  }
  await log(req, `user.balance.${mode}`, uid, { amount: req.body?.amount, note, balance: result.balance });
  if (req.body?.notify) {
    await notifications.push(uid, { type: mode === 'remove' ? 'system' : 'reward', title: mode === 'remove' ? 'Bakiyen düzenlendi' : 'Hesabına MC eklendi', body: `${note}. Yeni bakiyen: ${result.balance.toLocaleString('tr-TR')} MC.` }).catch(() => null);
  }
  res.json({ ok: true, balance: result.balance, delta: result.delta });
});

router.post('/admin/users/:uid/level', async (req, res) => {
  const uid = V.uid(req.params.uid);
  const r = await adminUsers.setLevel(uid, req.body?.level);
  await log(req, 'user.level', uid, r);
  res.json({ ok: true, ...r });
});

router.post('/admin/users/:uid/ban', async (req, res) => {
  const uid = V.uid(req.params.uid);
  if (uid === req.admin.uid) throw fail(400, 'VALIDATION', 'Kendi hesabını yasaklayamazsın.');
  const r = await adminUsers.setBan(uid, req.body || {});
  await log(req, r.banned ? 'user.ban' : 'user.unban', uid, r);
  res.json({ ok: true, ...r });
});

router.post('/admin/users/:uid/mute', async (req, res) => {
  const uid = V.uid(req.params.uid);
  const r = await adminUsers.setMute(uid, req.body || {});
  await log(req, r.mutedUntil ? 'user.mute' : 'user.unmute', uid, r);
  res.json({ ok: true, ...r });
});

router.post('/admin/users/:uid/revoke', async (req, res) => {
  const uid = V.uid(req.params.uid);
  await adminUsers.revokeSessions(uid, 'REVOKED');
  await log(req, 'user.revoke', uid);
  res.json({ ok: true });
});

router.post('/admin/kick/:uid', async (req, res) => {
  const uid = V.uid(req.params.uid);
  realtime.disconnectUser(uid, 'KICKED');
  await log(req, 'user.kick', uid);
  res.json({ ok: true });
});

router.post('/admin/users/:uid/verify-email', async (req, res) => {
  const uid = V.uid(req.params.uid);
  const r = await adminUsers.verifyEmail(uid);
  await log(req, 'user.verifyEmail', uid, r);
  res.json({ ok: true, ...r });
});

router.post('/admin/users/:uid/notify', async (req, res) => {
  const uid = V.uid(req.params.uid);
  const title = V.str(req.body?.title, { min: 2, max: 90, field: 'Başlık' });
  const body = V.str(req.body?.body, { min: 2, max: 400, field: 'Mesaj' });
  await adminUsers.mustGet(uid);
  await notifications.push(uid, { type: 'system', title, body });
  await log(req, 'user.notify', uid, { title });
  res.json({ ok: true });
});

router.delete('/admin/users/:uid', async (req, res) => {
  const uid = V.uid(req.params.uid);
  if (uid === req.admin.uid) throw fail(400, 'VALIDATION', 'Kendi hesabını silemezsin.');
  const r = await adminUsers.remove(uid, req.body?.confirm);
  await log(req, 'user.delete', uid, r);
  res.json({ ok: true });
});

/* ============================== Hesap hareketleri ============================== */
router.get('/admin/ledger', async (req, res) => {
  const limit = Math.min(300, Math.max(10, Math.trunc(Number(req.query.limit)) || 100));
  const entries = await economy.recentLedger({ before: Number(req.query.before) || 0, limit });
  const owners = await users.getMany(entries.map((r) => r.uid));
  res.json({ ok: true, more: entries.length === limit, reasons: economy.REASON_LABELS, entries: entries.map((r) => ({ ...r, username: owners.get(r.uid)?.username || '' })) });
});

/* ============================== Promosyon kodları ============================== */
router.get('/admin/promos', async (_req, res) => { res.json({ ok: true, promos: await promo.list(), suggestion: promo.generateCode() }); });

router.post('/admin/promos', async (req, res) => {
  const created = await promo.create(req.body || {}, actorOf(req));
  await log(req, 'promo.create', created.code, { amount: created.amount, maxUses: created.maxUses });
  res.json({ ok: true, promo: created });
});

router.patch('/admin/promos/:code', async (req, res) => {
  const updated = await promo.update(req.params.code, req.body || {}, actorOf(req));
  await log(req, 'promo.update', updated.code, req.body || {});
  res.json({ ok: true, promo: updated });
});

router.delete('/admin/promos/:code', async (req, res) => {
  await log(req, 'promo.delete', await promo.remove(req.params.code));
  res.json({ ok: true });
});

router.get('/admin/promos/:code/claims', async (req, res) => { res.json({ ok: true, claims: await promo.claims(req.params.code) }); });

/* ============================== Ödüller ============================== */
router.get('/admin/weekly', async (_req, res) => {
  const [current, history] = await Promise.all([leaderboard.weekly(), rewards.weeklyHistory(12)]);
  res.json({ ok: true, weekKey: time.weekKey(), previousWeekKey: time.previousWeekKey(), resetsAt: time.nextWeekReset(), current: current.slice(0, 20), history });
});

router.post('/admin/weekly/distribute', async (req, res) => {
  const weekKey = String(req.body?.weekKey || '');
  if (!/^\d{4}-W\d{2}$/.test(weekKey)) throw fail(400, 'VALIDATION', 'Hafta geçersiz.');
  if (weekKey >= time.weekKey()) throw fail(409, 'CONFLICT', 'Devam eden hafta dağıtılamaz.');
  const result = await rewards.distributeWeekly(weekKey, { actor: actorOf(req) });
  await log(req, 'weekly.distribute', weekKey, result);
  res.json({ ok: true, result });
});

/* ============================== Crash kontrolü ============================== */
const crashPoint = (value) => V.num(value, { min: 1, max: configService.get().games.crash.maxMultiplier, field: 'Çarpan' });

router.get('/admin/crash', (_req, res) => { res.json({ ok: true, state: crash.state() }); });

router.post('/admin/crash/next', async (req, res) => {
  const point = crashPoint(req.body?.point);
  const where = crash.setNextPoint(point) ? 'live' : 'queue';
  if (where === 'queue') await configService.update((cur) => ({ games: { crash: { queue: [point, ...cur.games.crash.queue].slice(0, 50) } } }), actorOf(req));
  await log(req, 'crash.next', null, { point, where });
  res.json({ ok: true, where, state: crash.state() });
});

router.post('/admin/crash/queue', async (req, res) => {
  const list = Array.isArray(req.body?.points) ? req.body.points : [];
  if (list.length > 50) throw fail(400, 'VALIDATION', 'Kuyrukta en fazla 50 tur olabilir.');
  const points = list.map(crashPoint);
  await configService.update({ games: { crash: { queue: points } } }, actorOf(req));
  await log(req, 'crash.queue', null, { points });
  res.json({ ok: true, state: crash.state() });
});

for (const [path, action, run] of [
  ['force', 'crash.force', () => crash.forceCrashNow()],
  ['pause', 'crash.pause', () => crash.pause()],
  ['resume', 'crash.resume', () => crash.resume()],
  ['reset-stats', 'crash.resetStats', () => crash.resetStats()]
]) {
  router.post(`/admin/crash/${path}`, async (req, res) => {
    const state = run();
    await log(req, action);
    res.json({ ok: true, state });
  });
}

router.post('/admin/crash/simulate', (req, res) => { res.json({ ok: true, result: crash.simulate(req.body || {}) }); });

/* ============================== BlackJack masası ============================== */
router.get('/admin/blackjack', (_req, res) => { res.json({ ok: true, state: blackjack.state() }); });

for (const [path, action, run] of [
  ['pause', 'blackjack.pause', blackjack.pause],
  ['resume', 'blackjack.resume', blackjack.resume],
  ['reset-stats', 'blackjack.resetStats', blackjack.resetStats]
]) {
  router.post(`/admin/blackjack/${path}`, async (req, res) => {
    const state = run();
    await log(req, action);
    res.json({ ok: true, state });
  });
}

/* ============================== Masalar ve botlar ============================== */
router.get('/admin/tables', (_req, res) => {
  res.json({ ok: true, chess: chess.list(), pisti: pisti.list(), stats: { chess: chess.stats(), pisti: pisti.stats() } });
});

router.post('/admin/tables/:game/:id/close', async (req, res) => {
  const name = V.oneOf(req.params.game, ['chess', 'pisti'], { field: 'Oyun' });
  await games.get(name).admin.close(req.params.id);
  await log(req, 'table.close', `${name}:${req.params.id}`);
  res.json({ ok: true });
});

router.get('/admin/bots', (_req, res) => { res.json({ ok: true, stats: botStats.view() }); });

router.post('/admin/bots/reset-stats', async (req, res) => {
  const stats = await botStats.reset();
  await log(req, 'bots.resetStats');
  res.json({ ok: true, stats });
});

/* ============================== Sohbet ve şikâyetler ============================== */
router.get('/admin/chat', async (_req, res) => {
  res.json({ ok: true, messages: social.globalHistory().reverse(), reports: await social.listReports('open', 100) });
});

router.delete('/admin/chat/:id', async (req, res) => {
  await social.deleteGlobal(req.params.id, actorOf(req), { isAdmin: true });
  await log(req, 'chat.delete', req.params.id);
  res.json({ ok: true });
});

router.post('/admin/chat/clear', async (req, res) => {
  await social.clearGlobal();
  await log(req, 'chat.clear');
  res.json({ ok: true });
});

router.get('/admin/reports', async (req, res) => {
  const status = V.oneOf(req.query.status, ['open', 'resolved'], { field: 'Durum' });
  res.json({ ok: true, reports: await social.listReports(status, 200) });
});

/** Yaptırım, şikâyetin sunucudaki kaydında yazan oyuncuya ve mesaja uygulanır. */
router.post('/admin/reports/:id/resolve', async (req, res) => {
  const action = V.oneOf(req.body?.action, ['dismiss', 'mute', 'ban', 'delete'], { field: 'İşlem' });
  const report = await social.getReport(req.params.id);
  if (report.status !== 'open') throw fail(409, 'CONFLICT', 'Bu şikâyet zaten kapatılmış.');
  const target = report.target.uid;
  if (['mute', 'ban'].includes(action) && target === req.admin.uid) throw fail(400, 'VALIDATION', 'Kendi hesabına yaptırım uygulayamazsın.');
  const minutes = V.int(req.body?.minutes ?? 60, { min: 1, max: 60 * 24 * 365, field: 'Süre' });
  if (action === 'mute') await adminUsers.setMute(target, { minutes, reason: 'Şikâyet üzerine' });
  if (action === 'ban') await adminUsers.setBan(target, { banned: true, reason: 'Şikâyet üzerine' });
  if (action === 'delete') await social.deleteGlobal(report.messageId, actorOf(req), { isAdmin: true }).catch((error) => { if (error.status !== 404) throw error; }); // mesaj zaten silinmiş olabilir
  await social.resolveReport(report.id, actorOf(req), action, action === 'mute' ? `${minutes} dakika` : '');
  await log(req, 'report.resolve', report.id, { action, target });
  res.json({ ok: true });
});

/* ============================== Destek ============================== */
router.get('/admin/support', async (req, res) => {
  const status = V.oneOf(req.query.status, ['active', 'open', 'answered', 'closed', 'all'], { fallback: 'active' });
  res.json({ ok: true, tickets: await support.listAll({ status, limit: 200 }) });
});

router.get('/admin/support/:id', async (req, res) => { res.json({ ok: true, ticket: await support.get(req.params.id) }); });

router.post('/admin/support/:id/reply', async (req, res) => {
  const ticket = await support.reply(req.params.id, req.body?.text, { admin: actorOf(req) });
  await log(req, 'support.reply', ticket.id);
  res.json({ ok: true, ticket });
});

router.post('/admin/support/:id/status', async (req, res) => {
  const status = V.oneOf(req.body?.status, ['open', 'answered', 'closed'], { field: 'Durum' });
  const ticket = await support.setStatus(req.params.id, status);
  await log(req, 'support.status', ticket.id, { status });
  res.json({ ok: true, ticket });
});

/* ============================== Duyurular ============================== */
router.get('/admin/broadcasts', async (_req, res) => { res.json({ ok: true, broadcasts: await notifications.listBroadcasts(50) }); });

router.post('/admin/broadcasts', async (req, res) => {
  const b = await notifications.broadcast({ title: req.body?.title, body: req.body?.body, link: req.body?.link, actor: actorOf(req) });
  await log(req, 'broadcast.create', b.id, { title: b.title });
  res.json({ ok: true, broadcast: b });
});

router.post('/admin/broadcasts/:id/active', async (req, res) => {
  const active = V.bool(req.body?.active);
  await notifications.setBroadcastActive(req.params.id, active);
  await log(req, 'broadcast.active', req.params.id, { active });
  res.json({ ok: true });
});

/* ============================== Denetim ============================== */
router.get('/admin/audit', async (_req, res) => { res.json({ ok: true, entries: await audit.list(300) }); });

module.exports = router;
