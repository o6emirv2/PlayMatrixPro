'use strict';
/**
 * PlayMatrix sunucusu — Express 5 + Socket.io + Firebase Admin.
 * Ön yüz (statik dosyalar) aynı sunucudan veya ayrı bir statik barındırıcıdan (GitHub Pages) sunulabilir.
 */
const path = require('path');
const http = require('http');
const express = require('express');
const compression = require('compression');

const env = require('./server/config/env');
const logger = require('./server/lib/logger');
logger.setLevel(env.logLevel);
const log = logger.child('server');

const fb = require('./server/config/firebase');
const { HttpError, messageFor } = require('./server/lib/errors');
const { helmetMiddleware, corsMiddleware, limiter } = require('./server/middleware/security');
const { configService } = require('./server/services/configService');
const economy = require('./server/services/economy');
const social = require('./server/services/social');
const rewards = require('./server/services/rewards');
const audit = require('./server/services/audit');
const realtime = require('./server/realtime/socket');
const games = require('./server/games');

process.on('unhandledRejection', (reason) => { log.error('İşlenmeyen promise reddi', reason); audit.runtimeEvent('error', 'process', 'unhandledRejection', { reason: String(reason?.message || reason) }); });
process.on('uncaughtException', (error) => { log.error('Yakalanmayan hata', error); audit.runtimeEvent('error', 'process', 'uncaughtException', { message: error.message }); });

const ROOT = __dirname;
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', env.trustProxy);
app.set('etag', 'strong');

app.use(helmetMiddleware());
app.use(compression());

/* ------------------------------ API ------------------------------ */
const api = express.Router();
api.use(corsMiddleware());
api.use(express.json({ limit: '64kb' }));
api.use(limiter({ windowMs: 5 * 60000, max: 900 }));
api.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!fb.dbReady() && !['/health', '/public/config', '/public/live', '/public/feed'].includes(req.path)) {
    return res.status(503).json({ ok: false, error: 'SETUP_REQUIRED', message: messageFor('SETUP_REQUIRED') });
  }
  return next();
});
api.use(require('./server/routes/public'));
api.use(require('./server/routes/auth'));
api.use(require('./server/routes/me'));
api.use(require('./server/routes/rewards'));
api.use(require('./server/routes/social'));
for (const g of games.load()) if (g.router) api.use(`/games/${g.name}`, g.router);
api.use(require('./server/routes/admin'));
api.use((_req, res) => res.status(404).json({ ok: false, error: 'NOT_FOUND', message: messageFor('NOT_FOUND') }));
app.use('/api', api);

/* ------------------------------ Statik dosyalar (yalnızca izinli dizinler) ------------------------------ */
const staticOpts = (maxAge) => ({
  dotfiles: 'ignore',
  index: ['index.html'],
  redirect: true,
  maxAge,
  setHeaders(res, filePath) {
    // HTML, JS ve CSS her istekte ETag ile doğrulanır (güncellemeler anında yansır); görsel/yazı tipi uzun önbellekli.
    if (/\.(html|js|mjs|css|json|webmanifest)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  }
});
app.use('/assets', express.static(path.join(ROOT, 'assets'), { ...staticOpts('7d'), index: false }));
app.use('/shared', express.static(path.join(ROOT, 'shared'), { ...staticOpts('1d'), index: false }));
for (const dir of ['games', 'admin', 'legal']) app.use(`/${dir}`, express.static(path.join(ROOT, dir), staticOpts(0)));
const ROOT_FILES = ['index.html', '404.html', 'offline.html', 'robots.txt', 'sitemap.xml', 'site.webmanifest', 'favicon.ico', 'apple-touch-icon.png', 'sw.js'];
app.get('/', (_req, res) => res.sendFile(path.join(ROOT, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }));
for (const file of ROOT_FILES) app.get(`/${file}`, (_req, res) => res.sendFile(path.join(ROOT, file), { headers: { 'Cache-Control': file.endsWith('.html') || file === 'sw.js' ? 'no-cache' : 'public, max-age=86400' } }));
app.get('/healthz', (_req, res) => res.json({ ok: true }));
app.use((req, res) => {
  if (req.method === 'GET' && req.accepts('html')) return res.status(404).sendFile(path.join(ROOT, '404.html'));
  return res.status(404).json({ ok: false, error: 'NOT_FOUND' });
});

/* ------------------------------ Hata yakalayıcı ------------------------------ */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
    return res.status(400).json({ ok: false, error: 'VALIDATION', message: 'İstek gövdesi geçersiz.' });
  }
  if (err instanceof HttpError || (err?.status && err.status < 500 && err.code)) {
    return res.status(err.status).json({ ok: false, error: err.code, message: err.message, ...(err.extra || {}) });
  }
  if (err?.status === 503) return res.status(503).json({ ok: false, error: 'SERVICE_UNAVAILABLE', message: messageFor('SERVICE_UNAVAILABLE') });
  // Kodsuz istemci hataları (ör. bozuk yüzde kodlamalı URL, aralık hatası): istemci kaynaklıdır, sunucu hatası sayılmaz
  const clientStatus = Number(err?.status || err?.statusCode) || 0;
  if (clientStatus >= 400 && clientStatus < 500) {
    if (clientStatus === 404 && req.method === 'GET' && req.accepts('html')) return res.status(404).sendFile(path.join(ROOT, '404.html'));
    const code = clientStatus === 404 ? 'NOT_FOUND' : 'VALIDATION';
    return res.status(clientStatus).json({ ok: false, error: code, message: messageFor(code) });
  }
  log.error('Sunucu hatası', { path: req.originalUrl, method: req.method, error: err });
  audit.runtimeEvent('error', 'http', `${req.method} ${req.originalUrl}`, { message: err?.message });
  return res.status(500).json({ ok: false, error: 'INTERNAL', message: messageFor('INTERNAL') });
});

/* ------------------------------ Başlatma ------------------------------ */
const server = http.createServer(app);
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
let flushTimer = null;
let dataBooted = false;
let recoveryTimer = null;

/** Veritabanına bağlı açılış işleri (yalnızca bir kez, veri deposu kullanılabilir olunca). */
async function bootData() {
  if (dataBooted) return;
  dataBooted = true;
  await configService.load();
  for (const g of games.load()) { try { await g.onDatabaseReady?.(); } catch (error) { log.error(`Oyun verisi yüklenemedi: ${g.name}`, error); } }
  economy.refundOrphanStakes().catch((error) => log.error('Açılış iadesi başarısız', error));
  social.loadGlobal().catch(() => null);
  rewards.startScheduler();
  social.startMaintenance();
  flushTimer = setInterval(() => economy.weekly.flush().catch(() => null), 30000);
  flushTimer.unref();
}

function reportSetup() {
  const s = fb.get();
  log.warn(`Veri deposu henüz hazır değil (${s.dbStatus}). ${fb.SETUP_HELP[s.dbStatus] || ''}`, { projectId: s.projectId || '-', databaseId: s.databaseId || '-', detail: s.dbError });
}

/** Veri deposu hazır değilse arada bir yeniden dener; hazır olunca servis kendiliğinden tam kapasiteye geçer. */
function scheduleRecovery() {
  if (recoveryTimer || !fb.get().ready) return;
  const tick = async () => {
    recoveryTimer = null;
    let ok = false;
    try { ok = await fb.connect(); } catch (_) { ok = false; }
    if (ok) {
      log.info('Veri deposu erişilebilir oldu; servis tam kapasiteyle açılıyor.');
      await bootData().catch((error) => log.error('Veri açılışı başarısız', error));
      return;
    }
    recoveryTimer = setTimeout(tick, fb.get().dbStatus === 'error' ? 20000 : 60000);
    recoveryTimer.unref();
  };
  recoveryTimer = setTimeout(tick, 20000);
  recoveryTimer.unref();
}

async function connectStorage() {
  let ok = false;
  try { ok = await fb.connect(); } catch (error) { log.warn('Veri deposuna bağlanılamadı, tekrar denenecek', error); }
  if (ok) { await bootData().catch((error) => log.error('Veri açılışı başarısız', error)); return true; }
  reportSetup();
  scheduleRecovery();
  return false;
}

async function start() {
  fb.init();
  const io = realtime.init(server);
  for (const g of games.load()) { try { await g.init?.(io, { dbReady: fb.dbReady() }); } catch (error) { log.error(`Oyun başlatılamadı: ${g.name}`, error); } }
  require('./server/services/metrics').start({ crashProfitFn: () => games.get('crash')?.admin?.state()?.stats?.houseProfit });
  // Önce portu aç (Render dağıtımı beklemesin), veri deposu arkada hazırlanır; o sırada API kısa bakım yanıtı verir.
  await new Promise((resolve, reject) => {
    server.once('error', reject); // kapı doluysa sessizce asılı kalmak yerine açılış hata ile biter
    server.listen(env.port, () => { server.off('error', reject); resolve(); });
  });
  log.info(`PlayMatrix dinleniyor :${env.port}`, { env: env.nodeEnv, origins: env.allowedOrigins });
  await connectStorage();
  const st = fb.storageInfo();
  log.info('Servis hazır', { storage: st.kind, status: st.status });
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`Kapanış sinyali alındı (${signal}). Açık oyunlar iade ediliyor ve veriler kaydediliyor…`);
  const timeout = setTimeout(() => process.exit(0), 20000);
  timeout.unref();
  try {
    for (const g of games.load()) { try { await g.shutdown?.(); } catch (error) { log.error(`Oyun kapanışı hatası: ${g.name}`, error); } }
    if (fb.dbReady()) await economy.weekly.flush().catch(() => null);
    await fb.flush({ timeoutMs: 10000 }).catch(() => null);
  } finally {
    server.close(() => process.exit(0));
    realtime.io?.close();
  }
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

if (require.main === module) start().catch((error) => { log.error('Sunucu başlatılamadı', error); process.exit(1); });

module.exports = { app, server, start, shutdown };
