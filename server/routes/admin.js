'use strict';
/**
 * YÖNETİM API'si (/api/admin/*)
 *
 * Giriş üç katmanlıdır: Firebase oturumu (yönetici e-postası/UID'si) → panel şifresi → güvenlik PIN'i.
 * Başarılı girişten sonra her istekte `X-Admin-Session` başlığı zorunludur. Değişiklik yapan her işlem
 * `adminAuditTrail` (adminAudit koleksiyonu) kaydına yazılır.
 */
const os = require('os');
const express = require('express');
const env = require('../config/env');
const fb = require('../config/firebase');
const V = require('../lib/validate');
const time = require('../lib/time');
const { fail } = require('../lib/errors');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { limiter } = require('../middleware/security');
const adminAuth = require('../services/adminAuth');
const adminUsers = require('../services/adminUsers');
const users = require('../services/users');
const audit = require('../services/audit');
const economy = require('../services/economy');
const promo = require('../services/promo');
const rewards = require('../services/rewards');
const notifications = require('../services/notifications');
const social = require('../services/social');
const support = require('../services/support');
const levels = require('../services/levels');
const botStats = require('../services/botStats');
const { configService, DEFAULTS, sanitize, explain } = require('../services/configService');
const { presence, ACTIVITY_LABELS } = require('../services/presence');
const liveStats = require('../realtime/liveStats');
const realtime = require('../realtime/socket');
const games = require('../games');

const router = express.Router();
const ip = (req) => req.ip || '';
const actorOf = (req) => ({ uid: req.admin.uid, email: req.admin.email });
const log = (req, action, target = null, details = {}) => audit.record(action, { actor: actorOf(req), target, details, ip: ip(req) });
const game = (name) => {
  const g = games.get(name);
  if (!g || !g.admin) throw fail(404, 'NOT_FOUND', 'Oyun bulunamadı.');
  return g;
};

/** Pahalı sorguların sonucunu kısa süre bellekte tutar: panel 15 sn'de bir yenilenirken Firestore okuma kotası tükenmesin. */
const memo = new Map();
async function cached(key, ttlMs, fn, fallback) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  try {
    const value = await fn();
    memo.set(key, { at: Date.now(), value });
    return value;
  } catch (_) { return hit ? hit.value : fallback; }
}

/** Bekleyen işler: menü rozetleri ve genel bakış aynı sayıyı gösterir. */
async function pendingCounts() {
  const [reports, tickets] = await Promise.all([
    social.listReports('open', 200).catch(() => []),
    support.pending().catch(() => ({ open: 0, active: 0 }))
  ]);
  return { reports: reports.length, tickets: tickets.open, ticketsActive: tickets.active };
}

/* ============================== Giriş ============================== */
const authLimiter = limiter({ windowMs: 15 * 60000, max: 30, code: 'TOO_MANY_ATTEMPTS' });

router.post('/admin/auth/start', authLimiter, requireAuth, async (req, res) => {
  res.json({ ok: true, ...adminAuth.start(req.auth, ip(req)) });
});

router.post('/admin/auth/password', authLimiter, requireAuth, async (req, res) => {
  res.json({ ok: true, ...adminAuth.step(req.auth, ip(req), req.body?.ticket, 'password', String(req.body?.password || '')) });
});

router.post('/admin/auth/pin', authLimiter, requireAuth, async (req, res) => {
  res.json({ ok: true, ...adminAuth.step(req.auth, ip(req), req.body?.ticket, 'pin', String(req.body?.pin || '')) });
});

router.get('/admin/auth/status', requireAuth, async (req, res) => {
  const session = adminAuth.validate(req.headers['x-admin-session'], req.auth);
  res.json({ ok: true, isAdmin: adminAuth.isAdminIdentity(req.auth), configured: adminAuth.configured(), session: session ? { email: session.email, expiresAt: session.expiresAt, idleMinutes: env.admin.idleMinutes } : null });
});

router.use('/admin', requireAdmin);

router.post('/admin/auth/logout', async (req, res) => {
  adminAuth.logout(req.headers['x-admin-session']);
  await log(req, 'admin.logout');
  res.json({ ok: true });
});

/* ============================== Genel bakış ============================== */
router.get('/admin/dashboard', async (req, res) => {
  const activities = {};
  for (const uid of presence.onlineUids()) {
    const a = presence.activityOf(uid) || 'home';
    activities[a] = (activities[a] || 0) + 1;
  }
  const crash = game('crash').admin.state();
  const week = time.weekKey();
  const [counts, pending, standings, online] = await Promise.all([
    cached('counts', 60000, () => adminUsers.counts(), {}),
    pendingCounts(),
    cached(`weekly:${week}`, 30000, () => rewards.weeklyStandings(week, 5), []),
    onlinePlayers(12).catch(() => [])
  ]);
  res.json({
    ok: true,
    online: presence.count(),
    sockets: presence.socketCount(),
    visitors: Math.max(0, realtime.connectionCount() - presence.socketCount()),
    activities: Object.entries(activities).map(([k, v]) => ({ key: k, label: ACTIVITY_LABELS[k] || k, count: v })).sort((a, b) => b.count - a.count),
    players: online,
    live: liveStats.summary().games,
    users: counts,
    crash: { phase: crash.phase, paused: crash.paused, stats: crash.stats, history: crash.history.slice(0, 20), queue: crash.queue },
    bots: botStats.view(),
    tables: {
      chess: game('chess').admin.stats(),
      pisti: game('pisti').admin.stats()
    },
    pending,
    weekly: { weekKey: week, resetsAt: time.nextWeekReset(), top: standings },
    maintenance: configService.get().maintenance,
    server: systemInfo(),
    metrics: require('../services/metrics').series(),
    feed: require('../services/feed').list(12)
  });
});

/** Şu an çevrimiçi oyuncular (genel bakıştaki liste). */
async function onlinePlayers(limit) {
  const map = await users.getMany(presence.onlineUids().slice(0, limit));
  return [...map.values()].map((u) => { const s = adminUsers.summaryOf(u); return { uid: s.uid, username: s.username, avatar: s.avatar, frame: s.frame, level: s.level, activity: presence.activityOf(u.uid) || 'home', activityLabel: presence.info(u.uid).activityLabel || '' }; });
}

router.get('/admin/pending', async (_req, res) => res.json({ ok: true, pending: await pendingCounts() }));

function systemInfo() {
  const mem = process.memoryUsage();
  return {
    node: process.version,
    uptimeSec: Math.round(process.uptime()),
    rssMb: Math.round(mem.rss / 1048576),
    heapMb: Math.round(mem.heapUsed / 1048576),
    load: os.loadavg().map((x) => Math.round(x * 100) / 100),
    instanceId: env.instanceId,
    production: env.isProduction,
    database: fb.get().mode || (env.isProduction ? 'firestore' : 'memory'),
    storage: fb.storageInfo(),
    siteUrl: env.siteUrl,
    apiUrl: env.apiUrl,
    adminConfigured: adminAuth.configured(),
    serverTime: Date.now()
  };
}

router.get('/admin/system', async (_req, res) => {
  res.json({ ok: true, server: systemInfo(), sessions: adminAuth.activeSessions(), runtime: audit.runtimeLog().slice(0, 200) });
});

/* ============================== Yapılandırma ============================== */
router.get('/admin/config', async (_req, res) => {
  res.json({ ok: true, config: configService.get(), defaults: sanitize(DEFAULTS), levelPreview: levels.previewTable(100) });
});

router.patch('/admin/config', async (req, res) => {
  const patch = req.body && typeof req.body === 'object' ? req.body.patch || req.body : {};
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw fail(400, 'VALIDATION');
  const problem = explain(patch, configService.get());
  if (problem) throw fail(400, 'VALIDATION', problem);
  const next = await configService.update(patch, actorOf(req));
  await log(req, 'config.update', Object.keys(patch).join(','), { patch });
  res.json({ ok: true, config: next, levelPreview: patch.levels ? levels.previewTable(100) : undefined });
});

router.post('/admin/config/reset', async (req, res) => {
  const section = V.oneOf(req.body?.section, ['maintenance', 'home', 'theme', 'rewards', 'wheel', 'promo', 'levels', 'chat', 'security', 'games.crash', 'games.chess', 'games.pisti', 'games.chess.bot', 'games.pisti.bot'], { field: 'Bölüm' });
  const path = section.split('.');
  let value = DEFAULTS;
  for (const k of path) value = value[k];
  const patch = {};
  let cur = patch;
  path.forEach((k, i) => { cur[k] = i === path.length - 1 ? JSON.parse(JSON.stringify(value)) : {}; cur = cur[k]; });
  if (section === 'games.crash') patch.games.crash.queue = configService.get().games.crash.queue;
  const next = await configService.update(patch, actorOf(req));
  await log(req, 'config.reset', section);
  res.json({ ok: true, config: next, levelPreview: section === 'levels' ? levels.previewTable(100) : undefined });
});

router.post('/admin/maintenance', async (req, res) => {
  const site = req.body?.site;
  const message = req.body?.message;
  const patch = { maintenance: {} };
  if (site !== undefined) patch.maintenance.site = V.bool(site);
  if (message !== undefined) patch.maintenance.message = V.cleanText(message, 240);
  if (req.body?.games && typeof req.body.games === 'object') patch.maintenance.games = req.body.games;
  const next = await configService.update(patch, actorOf(req));
  await log(req, 'maintenance.update', null, patch.maintenance);
  res.json({ ok: true, maintenance: next.maintenance });
});

/* ============================== Kullanıcılar ============================== */
router.get('/admin/users', async (req, res) => {
  const list = await adminUsers.list({ q: req.query.q, sort: req.query.sort, filter: req.query.filter, limit: req.query.limit });
  res.json({ ok: true, users: list });
});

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
  const note = V.cleanText(req.body?.note || '', 160);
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
  await log(req, r.mutedUntil ? 'user.mute' : 'user.unmute', uid, { ...r, reason: req.body?.reason || '' });
  if (r.mutedUntil) await notifications.push(uid, { type: 'system', title: 'Sohbet kısıtlaması', body: `Sohbete yazman ${new Date(r.mutedUntil).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })} tarihine kadar kısıtlandı.${req.body?.reason ? ` Sebep: ${V.cleanText(req.body.reason, 120)}` : ''}` }).catch(() => null);
  res.json({ ok: true, ...r });
});

router.post('/admin/users/:uid/revoke', async (req, res) => {
  const uid = V.uid(req.params.uid);
  const r = await adminUsers.revokeSessions(uid);
  await log(req, 'user.revoke', uid);
  res.json({ ok: true, ...r });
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
  res.json({ ok: true, ...r });
});

/* ============================== Hesap hareketleri ============================== */
router.get('/admin/ledger', async (req, res) => {
  const limit = Math.min(300, Math.max(10, Number(req.query.limit) || 100));
  if (req.query.uid) {
    res.json({ ok: true, entries: await economy.ledgerFor(V.uid(req.query.uid), limit) });
    return;
  }
  // before: "daha eski" sayfası için son satırın zamanı (aynı milisaniyedeki kayıt atlanmasın diye eşitlik dahil, tekrarları istemci ayıklar)
  const before = Number(req.query.before) || 0;
  let query = fb.get().db.collection('ledger').orderBy('at', 'desc');
  if (before > 0) query = query.where('at', '<=', before);
  const snap = await query.limit(limit).get();
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const names = await usernamesFor(rows.map((r) => r.uid));
  res.json({ ok: true, more: rows.length === limit, reasons: economy.REASON_LABELS, entries: rows.map((r) => ({ ...r, username: names.get(r.uid) || '', label: economy.REASON_LABELS[r.reason] || r.reason })) });
});

async function usernamesFor(uids) {
  const map = await users.getMany(uids);
  const out = new Map();
  for (const [id, u] of map) out.set(id, u.username);
  return out;
}

/* ============================== Promosyon kodları ============================== */
router.get('/admin/promos', async (_req, res) => res.json({ ok: true, promos: await promo.list(300), suggestion: promo.generateCode() }));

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
  await promo.remove(req.params.code);
  await log(req, 'promo.delete', promo.normalizeCode(req.params.code));
  res.json({ ok: true });
});

router.get('/admin/promos/:code/claims', async (req, res) => res.json({ ok: true, claims: await promo.claims(req.params.code, 300) }));

/* ============================== Ödüller ============================== */
router.get('/admin/weekly', async (_req, res) => {
  const [current, previous, history] = await Promise.all([
    rewards.weeklyStandings(time.weekKey(), 50),
    rewards.weeklyStandings(time.previousWeekKey(), 10),
    rewards.weeklyHistory(12)
  ]);
  res.json({ ok: true, weekKey: time.weekKey(), previousWeekKey: time.previousWeekKey(), resetsAt: time.nextWeekReset(), current, previous, history });
});

router.post('/admin/weekly/distribute', async (req, res) => {
  const weekKey = req.body?.weekKey ? V.str(req.body.weekKey, { min: 6, max: 12, field: 'Hafta', pattern: /^\d{4}-W\d{2}$/ }) : time.previousWeekKey();
  if (weekKey === time.weekKey()) throw fail(409, 'CONFLICT', 'Devam eden hafta dağıtılamaz.');
  const r = await rewards.distributeWeekly(weekKey, { actor: actorOf(req), force: !!req.body?.force });
  await log(req, 'weekly.distribute', weekKey, r);
  res.json({ ok: true, result: r });
});

/* ============================== Crash kontrolü ============================== */
router.get('/admin/crash', async (_req, res) => res.json({ ok: true, state: game('crash').admin.state() }));

router.post('/admin/crash/next', async (req, res) => {
  const c = configService.get().games.crash;
  const point = V.num(req.body?.point, { min: 1, max: c.maxMultiplier, field: 'Çarpan' });
  const live = game('crash').admin.setNextPoint(point);
  let where = 'live';
  if (!live) {
    await configService.update((cur) => ({ games: { crash: { queue: [Math.round(point * 100) / 100, ...cur.games.crash.queue].slice(0, 50) } } }), actorOf(req));
    where = 'queue';
  }
  await log(req, 'crash.next', null, { point, where });
  res.json({ ok: true, where, state: game('crash').admin.state() });
});

router.post('/admin/crash/queue', async (req, res) => {
  const c = configService.get().games.crash;
  const points = Array.isArray(req.body?.points) ? req.body.points : [];
  if (points.length > 50) throw fail(400, 'VALIDATION', 'Kuyrukta en fazla 50 tur olabilir.');
  const clean = points.map((p) => V.num(p, { min: 1, max: c.maxMultiplier, field: 'Çarpan' })).map((p) => Math.round(p * 100) / 100);
  await configService.update({ games: { crash: { queue: clean } } }, actorOf(req));
  await log(req, 'crash.queue', null, { points: clean });
  res.json({ ok: true, state: game('crash').admin.state() });
});

router.post('/admin/crash/force', async (req, res) => {
  const state = game('crash').admin.forceCrashNow();
  await log(req, 'crash.force');
  res.json({ ok: true, state });
});

router.post('/admin/crash/pause', async (req, res) => {
  const state = game('crash').admin.pause();
  await log(req, 'crash.pause');
  res.json({ ok: true, state });
});

router.post('/admin/crash/resume', async (req, res) => {
  const state = game('crash').admin.resume();
  await log(req, 'crash.resume');
  res.json({ ok: true, state });
});

router.post('/admin/crash/simulate', async (req, res) => {
  const b = req.body || {};
  const result = game('crash').admin.simulate({ mode: b.mode === 'table' ? 'table' : 'edge', houseEdge: b.houseEdge, riskTable: b.riskTable, maxMultiplier: b.maxMultiplier, rounds: b.rounds || 50000 });
  res.json({ ok: true, result });
});

router.post('/admin/crash/reset-stats', async (req, res) => {
  const state = game('crash').admin.resetStats();
  await log(req, 'crash.resetStats');
  res.json({ ok: true, state });
});

/* ============================== Masalar ve botlar ============================== */
router.get('/admin/tables', async (_req, res) => {
  res.json({ ok: true, chess: game('chess').admin.list(), pisti: game('pisti').admin.list(), stats: { chess: game('chess').admin.stats(), pisti: game('pisti').admin.stats() } });
});

router.post('/admin/tables/:game/:id/close', async (req, res) => {
  const name = V.oneOf(req.params.game, ['chess', 'pisti'], { field: 'Oyun' });
  const r = await game(name).admin.close(req.params.id);
  await log(req, 'table.close', `${name}:${req.params.id}`);
  res.json({ ok: true, ...r });
});

router.get('/admin/bots', async (_req, res) => {
  const c = configService.get().games;
  res.json({ ok: true, stats: botStats.view(), config: { chess: { botEnabled: c.chess.botEnabled, botPracticeEnabled: c.chess.botPracticeEnabled, bot: c.chess.bot }, pisti: { botEnabled: c.pisti.botEnabled, botPracticeEnabled: c.pisti.botPracticeEnabled, bot: c.pisti.bot } } });
});

router.post('/admin/bots/reset-stats', async (req, res) => {
  const stats = await botStats.reset();
  await log(req, 'bots.resetStats');
  res.json({ ok: true, stats });
});

/* ============================== Sohbet ve şikâyetler ============================== */
router.get('/admin/chat', async (_req, res) => {
  res.json({ ok: true, messages: social.globalHistory().slice().reverse(), reports: await social.listReports('open', 100) });
});

router.delete('/admin/chat/:id', async (req, res) => {
  await social.deleteGlobal(String(req.params.id), actorOf(req), { isAdmin: true });
  await log(req, 'chat.delete', String(req.params.id));
  res.json({ ok: true });
});

router.post('/admin/chat/clear', async (req, res) => {
  await social.clearGlobal();
  await log(req, 'chat.clear');
  res.json({ ok: true });
});

router.get('/admin/reports', async (req, res) => {
  const status = V.oneOf(req.query.status || 'open', ['open', 'resolved', 'all'], { field: 'Durum' });
  res.json({ ok: true, reports: await social.listReports(status, 200) });
});

router.post('/admin/reports/:id/resolve', async (req, res) => {
  const id = String(req.params.id);
  const action = V.oneOf(req.body?.action || 'dismiss', ['dismiss', 'mute', 'ban', 'delete'], { field: 'İşlem' });
  const target = req.body?.target ? V.uid(req.body.target) : null;
  if (['mute', 'ban'].includes(action) && target === req.admin.uid) throw fail(400, 'VALIDATION', 'Kendi hesabına yaptırım uygulayamazsın.');
  if (action === 'mute' && target) await adminUsers.setMute(target, { minutes: Number(req.body?.minutes) || 60, reason: 'Şikâyet üzerine' });
  if (action === 'ban' && target) await adminUsers.setBan(target, { banned: true, reason: V.cleanText(req.body?.reason || 'Şikâyet üzerine', 200), hours: Number(req.body?.hours) || 0 });
  if (action === 'delete' && req.body?.messageId) await social.deleteGlobal(String(req.body.messageId), actorOf(req), { isAdmin: true }).catch(() => null);
  await social.resolveReport(id, actorOf(req), action, req.body?.note || (action === 'mute' ? `${Number(req.body?.minutes) || 60} dakika` : ''));
  await log(req, 'report.resolve', id, { action, target });
  res.json({ ok: true });
});

/* ============================== Destek ============================== */
router.get('/admin/support', async (req, res) => {
  const status = V.oneOf(req.query.status || 'active', ['active', 'open', 'answered', 'closed', 'all'], { field: 'Durum' });
  res.json({ ok: true, tickets: await support.listAll({ status, limit: 200 }), categories: support.CATEGORIES });
});

router.get('/admin/support/:id', async (req, res) => res.json({ ok: true, ticket: await support.get(req.params.id) }));

router.post('/admin/support/:id/reply', async (req, res) => {
  const id = String(req.params.id);
  const text = V.str(req.body?.text, { min: 2, max: 2000, field: 'Yanıt' });
  const ticket = await support.reply(req.admin.uid, id, text, { admin: actorOf(req) });
  await log(req, 'support.reply', id);
  res.json({ ok: true, ticket });
});

router.post('/admin/support/:id/status', async (req, res) => {
  const id = String(req.params.id);
  const status = V.oneOf(req.body?.status, ['open', 'answered', 'closed'], { field: 'Durum' });
  const ticket = await support.setStatus(id, status, actorOf(req));
  await log(req, 'support.status', id, { status });
  res.json({ ok: true, ticket });
});

/* ============================== Duyurular ============================== */
router.get('/admin/broadcasts', async (_req, res) => res.json({ ok: true, broadcasts: await notifications.listBroadcasts(50) }));

router.post('/admin/broadcasts', async (req, res) => {
  const b = await notifications.broadcast({ title: req.body?.title, body: req.body?.body, link: req.body?.link || '', actor: actorOf(req) });
  await log(req, 'broadcast.create', b.id, { title: b.title });
  res.json({ ok: true, broadcast: b });
});

router.post('/admin/broadcasts/:id/active', async (req, res) => {
  await notifications.setBroadcastActive(String(req.params.id), V.bool(req.body?.active));
  await log(req, 'broadcast.active', String(req.params.id), { active: !!req.body?.active });
  res.json({ ok: true });
});

/* ============================== Denetim ============================== */
router.get('/admin/audit', async (req, res) => {
  res.json({ ok: true, entries: await audit.list({ limit: Math.min(300, Number(req.query.limit) || 150), action: String(req.query.action || '') }) });
});

router.post('/admin/kick/:uid', async (req, res) => {
  const uid = V.uid(req.params.uid);
  realtime.disconnectUser(uid, 'KICKED');
  await log(req, 'user.kick', uid);
  res.json({ ok: true });
});

module.exports = router;
