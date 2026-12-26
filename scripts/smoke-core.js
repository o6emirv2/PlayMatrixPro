'use strict';
/* Hesap, ödül, sohbet, ekonomi ve kurulum testleri (smoke-test.js "temel" bölümü). */
const assert = require('assert');

async function run({ call, connect, emit, next, step, wait, devToken, tokens: { A, B, C } }) {
  await step('sağlık', async () => { const r = await call('GET', '/api/health'); assert.equal(r.ok, true); });
  await step('profil yokken /me → needsProfile', async () => { const r = await call('GET', '/api/me', { token: A }); assert.equal(r.needsProfile, true); });
  await step('geçersiz kullanıcı adı reddedilir', async () => { const r = await call('POST', '/api/me/bootstrap', { token: A, body: { username: 'a' } }); assert.equal(r.error, 'USERNAME_INVALID'); });
  await step('ayrılmış kullanıcı adı ve benzer yazımları reddedilir', async () => {
    for (const username of ['PlayMatrixAdmin', 'ADMIN', 'Adm1n_TR', 'a_d_m_i_n']) assert.equal((await call('POST', '/api/me/bootstrap', { token: A, body: { username } })).error, 'USERNAME_RESERVED', username);
  });
  await step('profil oluşturma + 1.000 MC kayıt ödülü', async () => {
    const r = await call('POST', '/api/me/bootstrap', { token: A, body: { username: 'Alice_TR', fullName: 'Alice' } });
    assert.equal(r.status, 201); assert.equal(r.profile.balance, 1000); assert.equal(r.profile.level, 1);
  });
  await step('aynı kullanıcı adı ikinci kez alınamaz (büyük/küçük harf ve ı/i ayrımı yapılmaz)', async () => {
    for (const username of ['alice_tr', 'ALICE_TR', 'Alıce_TR']) assert.equal((await call('POST', '/api/me/bootstrap', { token: B, body: { username } })).error, 'USERNAME_TAKEN', username);
    assert.equal((await call('GET', `/api/auth/username-available?name=${encodeURIComponent('Alıce_TR')}`)).available, false);
  });
  await step('ikinci kullanıcı', async () => { const r = await call('POST', '/api/me/bootstrap', { token: B, body: { username: 'Bobby' } }); assert.equal(r.profile.balance, 1000); });
  await step('doğrulanmamış kullanıcı', async () => { const r = await call('POST', '/api/me/bootstrap', { token: C, body: { username: 'Carol' } }); assert.equal(r.profile.emailVerified, false); });
  await step('kullanıcı adıyla giriş: harf büyüklüğü ve ı/i farkı sorun olmaz, bozuk ad sunucu hatası vermez', async () => {
    await call('POST', '/api/me/bootstrap', { token: devToken('ismail'), body: { username: 'ismail' } });
    const login = (identifier) => call('POST', '/api/auth/login', { body: { identifier, password: '12345678' } });
    assert.equal((await login('BOBBY')).customToken, 'dev:bobbyuid0');
    assert.equal((await login('Ismail')).customToken, 'dev:ismailuid0');
    for (const bad of ['bobby/x', '../users', '__proto__', 'yokboyle']) { const r = await login(bad); assert.equal(r.status, 401, `${bad} → ${r.status}`); assert.equal(r.error, 'LOGIN_FAILED'); }
    const found = await call('GET', '/api/social/search?q=ISM', { token: B });
    assert.deepEqual(found.items.map((x) => x.username), ['ismail']);
  });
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
    const r = await call('POST', '/api/social/friends/request', { token: A, body: { uid: 'bobbyuid0' } }); assert.equal(r.outcome, 'sent');
    const list = await call('GET', '/api/social/friends', { token: B }); assert.equal(list.incoming.length, 1);
    const acc = await call('POST', '/api/social/friends/respond', { token: B, body: { uid: 'aliceuid0', accept: true } }); assert.equal(acc.ok, true, acc.message);
    const fa = await call('GET', '/api/social/friends', { token: A }); assert.equal(fa.friends.length, 1);
  });
  const sA = await connect(A);
  await step('genel sohbet + küfür filtresi + yavaş mod', async () => {
    const r = await emit(sA, 'chat:global:send', { text: 'Merhaba amk herkese' });
    assert.equal(r.ok, true, r.message); assert.equal(r.item.text, 'Merhaba a** herkese');
    assert.equal((await emit(sA, 'chat:global:send', { text: 'ikinci' })).error, 'RATE_LIMITED');
  });
  await step('metin filtresi: tutarlar ve bileşik emojiler bozulmaz, bağlantılar kaldırılır', async () => {
    const { filterMessage } = require('../server/lib/textFilter');
    const { cleanText } = require('../server/lib/validate');
    assert.equal(filterMessage('Kasada 51k ve 2,5x var, 0c olmaz'), 'Kasada 51k ve 2,5x var, 0* olmaz'.replace('0*', filterMessage('0c')));
    assert.equal(filterMessage('Aile 👨‍👩‍👧 burada'), 'Aile 👨‍👩‍👧 burada');
    assert.equal(cleanText('👨‍👩‍👧 selam\u200B', 40), '👨‍👩‍👧 selam');
    for (const link of ['https://ornek.com/x', 'www.ornek.net', 'ornek.com.tr/yol?a=1']) assert.equal(filterMessage(`bak ${link}`), 'bak [bağlantı]', link);
    assert.equal(filterMessage('oyun bitti.sonra gel'), 'oyun bitti.sonra gel');
    assert.equal(filterMessage('Çok yasakla güzel', { bannedWords: ['yasakla'] }), 'Çok y****** güzel');
  });
  await step('DM (arkadaşa) + geçmiş + okunmamış sayısı', async () => {
    const r = await emit(sA, 'dm:send', { to: 'bobbyuid0', text: 'Selam Bobby' }); assert.equal(r.ok, true, r.message);
    const t = await call('GET', '/api/social/dm', { token: B }); assert.equal(t.items[0].unread, 1);
    const h = await call('GET', '/api/social/dm/aliceuid0', { token: B }); assert.equal(h.items.length, 1);
    const t2 = await call('GET', '/api/social/dm', { token: B }); assert.equal(t2.items[0].unread, 0);
  });
  await step('DM: arkadaş olmayana engellenir', async () => { const r = await emit(sA, 'dm:send', { to: 'caroluid0', text: 'hi' }); assert.equal(r.error, 'FORBIDDEN'); });
  sA.close();
  await step('destek talebi: eksik formlar hakkı tüketmez, aynı anda en fazla 3 açık talep olur', async () => {
    const open = (subject, message) => call('POST', '/api/support/tickets', { token: A, body: { subject, category: 'Hesap', message } });
    for (let i = 0; i < 6; i += 1) assert.equal((await open('Bakiye sorunu', 'kısa')).error, 'VALIDATION');
    for (let i = 0; i < 3; i += 1) assert.equal((await open(`Bakiye sorunu ${i}`, 'Bakiyem doğru görünmüyor, yardım eder misiniz?')).status, 201);
    assert.equal((await open('Dördüncü talep', 'Bu talep açılmamalı, sınır doldu.')).error, 'CONFLICT');
    const l = await call('GET', '/api/support/tickets', { token: A }); assert.equal(l.items.length, 3);
  });
  await step('bildirimler (arkadaşlık bildirimi oluştu)', async () => { const r = await call('GET', '/api/me/notifications', { token: B }); assert.ok(r.items.length >= 1); });
  await step('liderlik tabloları', async () => {
    for (const tab of ['level', 'weekly', 'balance']) { const r = await call('GET', `/api/public/leaderboard?tab=${tab}`); assert.equal(r.ok, true); }
  });
  await step('haftalık ödül: yarıda kalan dağıtım aynı listeyle sürer, kimseye iki kez ödenmez', async () => {
    const economy = require('../server/services/economy');
    const rewards = require('../server/services/rewards');
    const users = require('../server/services/users');
    const { db } = require('../server/config/firebase').get();
    const week = require('../server/lib/time').previousWeekKey();
    const balance = async (uid) => (await users.getUser(uid, { fresh: true })).balance;
    economy.weekly.add('bobbyuid0', 90000, 9, week); economy.weekly.add('aliceuid0', 8000, 3, week); economy.weekly.add('silinmisuid0', 99999, 1, week);
    const standings = await rewards.weeklyStandings(week, 10);
    assert.deepEqual(standings.map((r) => [r.rank, r.username, r.wagered]), [[1, 'Bobby', 90000], [2, 'AliceYeni', 8000]], 'silinmiş hesap sırayı kaydırmamalı');
    // İlk deneme Alice birinciyken başlamış, ona ödemiş ve yarıda kalmış
    const winners = [{ rank: 1, uid: 'aliceuid0', username: 'AliceYeni', amount: 2500, wagered: 8000 }, { rank: 2, uid: 'bobbyuid0', username: 'Bobby', amount: 1500, wagered: 7000 }, { rank: 3, uid: 'silinmisuid0', username: 'Silinmis', amount: 500, wagered: 6000 }];
    await db.collection('weeklyRewards').doc(week).set({ weekKey: week, status: 'running', startedAt: Date.now() - 11 * 60000, winners });
    await economy.credit({ uid: 'aliceuid0', amount: 2500, reason: 'weekly_reward', key: `weekly_${week}_1` });
    const before = [await balance('aliceuid0'), await balance('bobbyuid0')];
    const done = await rewards.distributeWeekly(week);
    assert.equal(done.winners.length, 3);
    assert.deepEqual([await balance('aliceuid0'), await balance('bobbyuid0')], [before[0], before[1] + 1500]);
    assert.deepEqual(await rewards.distributeWeekly(week), { skipped: true, reason: 'done' });
    const mine = await call('GET', '/api/rewards', { token: A });
    assert.deepEqual(mine.weekly.lastWeek.winners[0], { rank: 1, username: 'AliceYeni', amount: 2500 });
  });
  await step('soket: kimlikli bağlantı + bakiye olayı', async () => {
    const s = await connect(A);
    const got = next(s, 'wallet', undefined, 2000);
    const economy = require('../server/services/economy');
    await economy.credit({ uid: 'aliceuid0', amount: 10, reason: 'admin_credit', key: `t_${Date.now()}` });
    assert.equal((await got).delta, 10);
    s.close();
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
    await assert.rejects(() => economy.placeStake({ uid: 'caroluid0', amount: 999999, game: 'chess', ref: 'x', stakeId: 'x1' }), /yetersiz/);
  });
  await step('yeniden başlatma iadesi: başka sürece ait emanet iade edilir', async () => {
    const fb = require('../server/config/firebase');
    const economy = require('../server/services/economy');
    const users = require('../server/services/users');
    const before = (await users.getUser('caroluid0', { fresh: true })).balance;
    await fb.get().db.collection('users').doc('caroluid0').update({ balance: before - 300, 'openStakes.pisti_old_1': { amount: 300, game: 'pisti', ref: 'old', at: Date.now(), instance: 'dead-process' }, hasOpenStakes: true });
    users.invalidate('caroluid0');
    const r = await economy.refundOrphanStakes();
    assert.equal(r.refunded, 1);
    const after = (await users.getUser('caroluid0', { fresh: true })).balance;
    assert.equal(after, before);
  });
  await step('ziyaretçi adresi: Render\'da Cloudflare\'in yazdığı gerçek adres kullanılır, başka yerde bu başlığa güvenilmez', async () => {
    const script = "const { clientIp, visitorKey } = require('./server/middleware/security'); const req = (v) => ({ headers: { 'cf-connecting-ip': v }, ip: '10.0.0.7' }); console.log([clientIp(req('203.0.113.9')), clientIp(req('sahte')), visitorKey(req('203.0.113.9'))].join());";
    const run = (env) => require('child_process').execFileSync(process.execPath, ['-e', script], { cwd: require('path').join(__dirname, '..'), env: { ...process.env, ...env } }).toString().trim();
    assert.equal(run({ RENDER: 'true' }), '203.0.113.9,10.0.0.7,203.0.113.9');
    assert.equal(run({ RENDER: '' }), '10.0.0.7,10.0.0.7,10.0.0.7');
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
}

module.exports = { run };
