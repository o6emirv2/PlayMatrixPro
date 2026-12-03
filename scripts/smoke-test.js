'use strict';
/**
 * Uçtan uca duman testi (geliştirme modunda, bellek içi veritabanıyla).
 * Çalıştırma: npm test
 */
process.env.NODE_ENV = 'development';
process.env.DEV_AUTH = '1';
process.env.PORT = process.env.PORT || '3998';
process.env.LOG_LEVEL = 'warn';

const assert = require('assert');
const { io: ioClient } = require('socket.io-client');

const BASE = `http://127.0.0.1:${process.env.PORT}`;
const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['✓', name]); }
  catch (error) { results.push(['✗', name, error.message]); }
}

async function call(method, path, { token, body, admin } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (admin) headers['X-Admin-Session'] = admin;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ...data };
}

const devToken = (name, verified = true) => `dev:${name}uid0:${name}@dev.local:${verified ? 1 : 0}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(token, page = 'home') {
  return new Promise((resolve, reject) => {
    const s = ioClient(BASE, { auth: { token, page }, transports: ['websocket'], forceNew: true });
    s.once('hello', () => resolve(s));
    s.once('connect_error', reject);
  });
}
const emit = (s, ev, payload = {}) => new Promise((resolve) => s.emit(ev, payload, resolve));

(async () => {
  const { start } = require('../server');
  await start();
  const A = devToken('alice');
  const B = devToken('bobby');
  const C = devToken('carol', false);
  const ADM = devToken('admin1');

  await step('sağlık', async () => { const r = await call('GET', '/api/health'); assert.equal(r.ok, true); });
  await step('profil yokken /me → needsProfile', async () => { const r = await call('GET', '/api/me', { token: A }); assert.equal(r.needsProfile, true); });
  await step('geçersiz kullanıcı adı reddedilir', async () => { const r = await call('POST', '/api/me/bootstrap', { token: A, body: { username: 'a' } }); assert.equal(r.error, 'USERNAME_INVALID'); });
  await step('ayrılmış kullanıcı adı reddedilir', async () => { const r = await call('POST', '/api/me/bootstrap', { token: A, body: { username: 'PlayMatrixAdmin' } }); assert.equal(r.error, 'USERNAME_RESERVED'); });
  await step('profil oluşturma + 1.000 MC kayıt ödülü', async () => {
    const r = await call('POST', '/api/me/bootstrap', { token: A, body: { username: 'Alice_TR', fullName: 'Alice' } });
    assert.equal(r.status, 201); assert.equal(r.profile.balance, 1000); assert.equal(r.profile.level, 1);
  });
  await step('aynı kullanıcı adı ikinci kez alınamaz (büyük/küçük harf duyarsız)', async () => {
    const r = await call('POST', '/api/me/bootstrap', { token: B, body: { username: 'alice_tr' } }); assert.equal(r.error, 'USERNAME_TAKEN');
  });
  await step('ikinci kullanıcı', async () => { const r = await call('POST', '/api/me/bootstrap', { token: B, body: { username: 'Bobby' } }); assert.equal(r.profile.balance, 1000); });
  await step('doğrulanmamış kullanıcı', async () => { const r = await call('POST', '/api/me/bootstrap', { token: C, body: { username: 'Carol' } }); assert.equal(r.profile.emailVerified, false); });
  await step('e-posta ödülü 2.500 MC (bir kez)', async () => {
    const r1 = await call('POST', '/api/me/claim-email-bonus', { token: A });
    assert.equal(r1.claimed, true); assert.equal(r1.balance, 3500);
    const r2 = await call('POST', '/api/me/claim-email-bonus', { token: A });
    assert.equal(r2.claimed, false); assert.equal(r2.balance, 3500);
  });
  await step('doğrulanmamış hesap e-posta ödülü alamaz', async () => { const r = await call('POST', '/api/me/claim-email-bonus', { token: C }); assert.equal(r.error, 'EMAIL_NOT_VERIFIED'); });
  await step('çark: günde bir kez', async () => {
    const r1 = await call('POST', '/api/rewards/wheel/spin', { token: A });
    assert.equal(r1.ok, true); assert.ok(r1.amount > 0);
    const r2 = await call('POST', '/api/rewards/wheel/spin', { token: A });
    assert.equal(r2.error, 'WHEEL_USED');
  });
  await step('çark: doğrulanmamış e-posta engellenir', async () => { const r = await call('POST', '/api/rewards/wheel/spin', { token: C }); assert.equal(r.error, 'EMAIL_NOT_VERIFIED'); });
  await step('promo: olmayan kod', async () => { const r = await call('POST', '/api/rewards/promo', { token: A, body: { code: 'YOKBOYLE1' } }); assert.equal(r.error, 'PROMO_NOT_FOUND'); });
  await step('promo: oluştur + kullan + tekrar kullanılamaz + limit', async () => {
    const promo = require('../server/services/promo');
    await promo.create({ code: 'HOSGELDIN', amount: 500, maxUses: 1 }, { uid: 'x', email: 'x' });
    const before = (await call('GET', '/api/me', { token: A })).profile.balance;
    const r = await call('POST', '/api/rewards/promo', { token: A, body: { code: 'hosgeldin' } });
    assert.equal(r.amount, 500); assert.equal(r.balance, before + 500);
    const again = await call('POST', '/api/rewards/promo', { token: A, body: { code: 'HOSGELDIN' } });
    assert.equal(again.error, 'PROMO_USED');
    const other = await call('POST', '/api/rewards/promo', { token: B, body: { code: 'HOSGELDIN' } });
    assert.equal(other.error, 'PROMO_LIMIT');
  });
  await step('profil güncelleme: avatar ok, kilitli çerçeve reddedilir', async () => {
    const r = await call('PATCH', '/api/me', { token: A, body: { avatar: 'e05' } }); assert.equal(r.profile.avatar, 'e05');
    const f = await call('PATCH', '/api/me', { token: A, body: { frame: 18 } }); assert.equal(f.error, 'FORBIDDEN');
  });
  await step('kullanıcı adı değişikliği', async () => { const r = await call('POST', '/api/me/username', { token: A, body: { username: 'AliceYeni' } }); assert.equal(r.profile.username, 'AliceYeni'); assert.equal(r.profile.usernameChangesLeft, 2); });
  await step('arkadaşlık isteği + kabul', async () => {
    const r = await call('POST', '/api/social/friends/request', { token: A, body: { username: 'Bobby' } }); assert.equal(r.outcome, 'sent');
    const list = await call('GET', '/api/social/friends', { token: B }); assert.equal(list.incoming.length, 1);
    const acc = await call('POST', '/api/social/friends/respond', { token: B, body: { uid: 'aliceuid0', accept: true } }); assert.equal(acc.accepted, true);
    const fa = await call('GET', '/api/social/friends', { token: A }); assert.equal(fa.friends.length, 1);
  });
  await step('genel sohbet + küfür filtresi + yavaş mod', async () => {
    const r = await call('POST', '/api/social/global', { token: A, body: { text: 'Merhaba amk herkese' } });
    assert.equal(r.ok, true); assert.ok(!r.item.text.includes('amk'));
    const r2 = await call('POST', '/api/social/global', { token: A, body: { text: 'ikinci' } });
    assert.equal(r2.error, 'RATE_LIMITED');
  });
  await step('DM (arkadaşa) + geçmiş + okunmamış sayısı', async () => {
    const r = await call('POST', '/api/social/dm/bobbyuid0', { token: A, body: { text: 'Selam Bobby' } }); assert.equal(r.ok, true);
    const t = await call('GET', '/api/social/dm', { token: B }); assert.equal(t.items[0].unread, 1);
    const h = await call('GET', '/api/social/dm/aliceuid0', { token: B }); assert.equal(h.items.length, 1);
    const t2 = await call('GET', '/api/social/dm', { token: B }); assert.equal(t2.items[0].unread, 0);
  });
  await step('DM: arkadaş olmayana engellenir', async () => { const r = await call('POST', '/api/social/dm/carolLuid0'.replace('L', ''), { token: A, body: { text: 'hi' } }); assert.equal(r.error, 'FORBIDDEN'); });
  await step('destek talebi + liste', async () => {
    const r = await call('POST', '/api/support/tickets', { token: A, body: { subject: 'Bakiye sorunu', category: 'Hesap', message: 'Bakiyem doğru görünmüyor, yardım eder misiniz?' } });
    assert.equal(r.status, 201);
    const l = await call('GET', '/api/support/tickets', { token: A }); assert.equal(l.items.length, 1);
  });
  await step('bildirimler (arkadaşlık bildirimi oluştu)', async () => { const r = await call('GET', '/api/me/notifications', { token: B }); assert.ok(r.items.length >= 1); });
  await step('liderlik tabloları', async () => {
    for (const tab of ['level', 'weekly', 'balance']) { const r = await call('GET', `/api/public/leaderboard?tab=${tab}`); assert.equal(r.ok, true); }
  });
  await step('soket: kimlikli bağlantı + bakiye olayı', async () => {
    const s = await connect(A);
    const got = new Promise((resolve) => s.once('wallet', resolve));
    const economy = require('../server/services/economy');
    await economy.credit({ uid: 'aliceuid0', amount: 10, reason: 'admin_credit', key: `t_${Date.now()}` });
    const w = await Promise.race([got, wait(2000).then(() => null)]);
    s.close();
    assert.ok(w && w.delta === 10);
  });
  await step('emanet (stake): yatırma + sonuçlandırma + tekrar sonuçlandırma yok + seviye ilerlemesi', async () => {
    const economy = require('../server/services/economy');
    const users = require('../server/services/users');
    const before = (await users.getUser('bobbyuid0', { fresh: true })).balance;
    await economy.placeStake({ uid: 'bobbyuid0', amount: 1000, game: 'crash', ref: 'r1', stakeId: 'crash_r1_b1' });
    const s1 = await economy.settleStake({ uid: 'bobbyuid0', stakeId: 'crash_r1_b1', payout: 2000, outcome: 'win', game: 'crash', extra: { multiplier: 2 } });
    assert.equal(s1.balance, before + 1000);
    const s2 = await economy.settleStake({ uid: 'bobbyuid0', stakeId: 'crash_r1_b1', payout: 2000, outcome: 'win', game: 'crash' });
    assert.equal(s2.duplicate, true);
    const u = await users.getUser('bobbyuid0', { fresh: true });
    assert.equal(u.totalWagered, 1000);
    const me = await call('GET', '/api/me', { token: B });
    assert.equal(me.profile.progress.progressPct, 25);
  });
  await step('yetersiz bakiye ile emanet açılamaz', async () => {
    const economy = require('../server/services/economy');
    await assert.rejects(() => economy.placeStake({ uid: 'carolLuid0'.replace('L', ''), amount: 999999, game: 'chess', ref: 'x', stakeId: 'x1' }), /yetersiz/);
  });
  await step('yeniden başlatma iadesi: başka sürece ait emanet iade edilir', async () => {
    const fb = require('../server/config/firebase');
    const economy = require('../server/services/economy');
    const users = require('../server/services/users');
    const before = (await users.getUser('carolLuid0'.replace('L', ''), { fresh: true })).balance;
    await fb.get().db.collection('users').doc('caroluid0').update({ balance: before - 300, 'openStakes.pisti_old_1': { amount: 300, game: 'pisti', ref: 'old', at: Date.now(), instance: 'dead-process' }, hasOpenStakes: true });
    users.invalidate('caroluid0');
    const r = await economy.refundOrphanStakes();
    assert.equal(r.refunded, 1);
    const after = (await users.getUser('caroluid0', { fresh: true })).balance;
    assert.equal(after, before);
  });
  await step('admin girişi: yetkisiz hesap reddedilir', async () => { const r = await call('POST', '/api/admin/auth/start', { token: A }); assert.ok(['FORBIDDEN', 'NOT_FOUND'].includes(r.error)); });
  await step('kurulum durumu: veritabanı hazır, sağlık ve yapılandırma bildirir', async () => {
    const hl = await call('GET', '/api/health');
    assert.equal(hl.ready, true); assert.equal(hl.dbStatus, 'ok');
    const c = await call('GET', '/api/public/config');
    assert.deepEqual(c.setup, { ready: true });
  });
  await step('canlı akış: büyük anlar yayınlanır, "akışta görünme" kapalıysa yazılmaz', async () => {
    const feed = require('../server/services/feed');
    const s = await connect(A);
    const got = [];
    s.on('feed:item', (it) => got.push(it));
    const sub = await emit(s, 'feed:subscribe');
    assert.equal(sub.ok, true); assert.ok(Array.isArray(sub.items)); assert.equal(sub.thresholds.crashMult, 5);
    feed.crashCashout({ uid: 'bobbyuid0', multiplier: 12.5, payout: 6250 });
    feed.crashCashout({ uid: 'bobbyuid0', multiplier: 1.4, payout: 140 }); // eşik altı: yazılmaz
    await wait(250);
    assert.equal(got.length, 1); assert.equal(got[0].username, 'Bobby'); assert.equal(got[0].mult, 12.5);
    const off = await call('PATCH', '/api/me', { token: B, body: { settings: { showInFeed: false } } });
    assert.equal(off.profile.settings.showInFeed, false);
    feed.tableWin({ game: 'pisti', uid: 'bobbyuid0', payout: 4000 });
    await wait(250);
    assert.equal(got.length, 1);
    const pub = await call('GET', '/api/public/feed');
    assert.equal(pub.items[0].username, 'Bobby'); assert.ok(pub.thresholds);
    await call('PATCH', '/api/me', { token: B, body: { settings: { showInFeed: true } } });
    s.close();
  });
  await step('metrikler: sonuçlanan bahis dakikalık hacme yazılır', async () => {
    const metrics = require('../server/services/metrics');
    const economy = require('../server/services/economy');
    const before = metrics.series().items.at(-1).wagered;
    economy.events.emit('settled', { uid: 'x', game: 'crash', outcome: 'loss', amount: 700, payout: 0 });
    const now = metrics.series().items.at(-1);
    assert.equal(now.wagered - before, 700); assert.equal(now.partial, true);
    const closed = metrics.sample();
    assert.ok(closed.wagered >= 700); assert.ok(Number.isFinite(closed.lagMs) && closed.lagMs >= 0);
    assert.equal(metrics.series().items.at(-1).wagered, 0);
  });

  try { await require('./smoke-games').run({ call, connect, emit, step, wait, tokens: { A, B, C, ADM } }); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') results.push(['✗', 'oyun testleri yüklenemedi', error.message]); }
  try { await require('./smoke-admin').run({ call, connect, emit, step, wait, tokens: { A, B, C, ADM } }); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') results.push(['✗', 'admin testleri yüklenemedi', error.message]); }

  for (const r of results) console.log(r.join('  '));
  const failed = results.filter((r) => r[0] === '✗').length;
  console.log(`\n${results.length - failed}/${results.length} başarılı`);
  setTimeout(() => process.exit(failed ? 1 : 0), 200);
})();
