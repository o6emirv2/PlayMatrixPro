'use strict';
/* Crash testleri (smoke-test.js "crash" bölümü). */
const assert = require('assert');

async function run({ connect, emit, next, step, wait, tokens }) {
  const { configService } = require('../server/services/configService');
  const users = require('../server/services/users');
  const crash = require('../server/games/crash');

  /* ------------------------------ CRASH ------------------------------ */
  await step('crash: dağılım (kasa avantajı %4) teoriye uygun', async () => {
    const sim = crash.admin.simulate({ mode: 'edge', houseEdge: 4, maxMultiplier: 100, rounds: 60000 });
    assert.ok(Math.abs(sim.rtpAt2xPct - 96) < 2.5, `RTP 2x: ${sim.rtpAt2xPct}`);
  });
  await step('crash: panelden gelen bozuk risk tablosu simülasyonu düşürmez, anlaşılır hata verir', async () => {
    const run = (riskTable, rounds) => crash.admin.simulate({ mode: 'table', riskTable, maxMultiplier: 100, rounds });
    for (const bad of [[], [null], [{ min: 1, max: 2, weight: 0 }], [{ min: 5, max: 2, weight: 1 }]]) assert.throws(() => run(bad), /Risk tablosunda/);
    const r = run([{ min: '1.5', max: '1.5', weight: '3' }], 'bozuk');
    assert.equal(r.rounds, 20000); assert.equal(r.distributionPct['1.01-1.99'], 100);
  });
  await step('crash: maksimum çarpan 100x aşılamaz', async () => {
    for (let i = 0; i < 20000; i += 1) assert.ok(crash._internals.pickFromEdge(0, 100) <= 100);
    const rows = [{ min: 50, max: 500, weight: 1 }];
    for (let i = 0; i < 2000; i += 1) assert.ok(crash._internals.pickFromTable(rows, 100) <= 100);
  });

  await configService.update({ games: { crash: { countdownSec: 4, queue: [1.5, 100] } } });
  // mevcut turu hızla bitir: duraklat/sürdür ile yeni tur başlat
  crash.admin.pause();
  const sA = await connect(tokens.A, 'crash');
  const sB = await connect(tokens.B, 'crash');
  const waitPhase = (s, event, timeout = 20000) => new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error(`${event} gelmedi`)), timeout); s.once(event, (d) => { clearTimeout(t); resolve(d); }); });
  await step('crash: abonelik durum verir', async () => { const r = await emit(sA, 'crash:subscribe'); assert.equal(r.ok, true); assert.ok(r.state.maxMultiplier === 100); });
  await emit(sB, 'crash:subscribe');
  // bekleyen tur bitip duraklayınca sürdür
  for (let i = 0; i < 80 && crash.admin.state().phase !== 'paused'; i += 1) {
    if (crash.admin.state().phase === 'running') { try { crash.admin.forceCrashNow(); } catch (_) { /* yoksay */ } }
    await wait(500);
  }
  crash.admin.resume();
  await waitPhase(sA, 'crash:round').catch(() => null);
  const balA0 = (await users.getUser('aliceuid0', { fresh: true })).balance;
  const balB0 = (await users.getUser('bobbyuid0', { fresh: true })).balance;
  await step('crash: limit dışı bahis reddedilir (min 10 / maks 5.000)', async () => {
    const low = await emit(sA, 'crash:bet', { slot: 1, amount: 5 }); assert.equal(low.ok, false);
    const high = await emit(sA, 'crash:bet', { slot: 1, amount: 5001 }); assert.equal(high.ok, false);
  });
  await step('crash: bahis + otomatik çıkış (1,20x) kazanır, çıkışsız bahis kaybeder (tur 1,50x)', async () => {
    const b1 = await emit(sA, 'crash:bet', { slot: 1, amount: 100, autoCashout: 1.2 });
    assert.equal(b1.ok, true, b1.message);
    const b2 = await emit(sA, 'crash:bet', { slot: 2, amount: 50 });
    assert.equal(b2.ok, true, b2.message);
    const dup = await emit(sA, 'crash:bet', { slot: 1, amount: 100 });
    assert.equal(dup.ok, false);
    const bb = await emit(sB, 'crash:bet', { slot: 1, amount: 200 });
    assert.equal(bb.ok, true, bb.message);
    await waitPhase(sA, 'crash:start');
    await wait(1500);
    const co = await emit(sB, 'crash:cashout', { slot: 1 });
    assert.equal(co.ok, true, co.message);
    assert.ok(co.multiplier >= 1 && co.multiplier < 1.5);
    const crashed = await waitPhase(sA, 'crash:crash');
    assert.equal(crashed.point, 1.5);
    await wait(800);
    const a = (await users.getUser('aliceuid0', { fresh: true })).balance;
    assert.equal(a, balA0 - 150 + 120, `Alice bakiye ${a}`);
    const b = (await users.getUser('bobbyuid0', { fresh: true })).balance;
    assert.equal(b, balB0 - 200 + Math.floor(200 * co.multiplier));
    const u = await users.getUser('aliceuid0', { fresh: true });
    assert.equal(u.hasOpenStakes, false);
    assert.ok(u.stats.crash.played >= 2);
  });
  await step('crash: tur sırasında bahis iptali yapılamaz, geri sayımda yapılır', async () => {
    await configService.update({ games: { crash: { speed: 1, queue: [1.3] } } });
    await waitPhase(sA, 'crash:round');
    const before = (await users.getUser('aliceuid0', { fresh: true })).balance;
    const r = await emit(sA, 'crash:bet', { slot: 1, amount: 40 });
    assert.equal(r.ok, true);
    const c = await emit(sA, 'crash:cancel', { slot: 1 });
    assert.equal(c.ok, true);
    const after = (await users.getUser('aliceuid0', { fresh: true })).balance;
    assert.equal(after, before);
  });
  await step('crash: iptal edilen bahsin yerine aynı turda yenisi konabilir ve doğru sonuçlanır', async () => {
    await configService.update({ games: { crash: { queue: [1.4] } } });
    await waitPhase(sA, 'crash:round');
    const before = (await users.getUser('aliceuid0', { fresh: true })).balance;
    const s0 = crash.admin.state().stats;
    assert.equal((await emit(sA, 'crash:bet', { slot: 1, amount: 60 })).ok, true);
    assert.equal((await emit(sA, 'crash:cancel', { slot: 1 })).ok, true);
    const again = await emit(sA, 'crash:bet', { slot: 1, amount: 100, autoCashout: 1.15 });
    assert.equal(again.ok, true, again.message);
    const won = await next(sA, 'crash:cashout', (d) => d.uid === 'aliceuid0', 20000);
    assert.equal(won.payout, 115, '1,15x × 100 = 115 (kayan nokta kaybı olmamalı)');
    const s1 = crash.admin.state();
    assert.equal(s1.phase, 'running');
    assert.deepEqual([s1.stats.bets - s0.bets, s1.stats.wagered - s0.wagered, s1.stats.paid - s0.paid], [1, 100, 115], 'kasa toplamı tur sürerken de tutarlı olmalı, iptal edilen bahis sayılmamalı');
    await waitPhase(sA, 'crash:crash');
    await wait(500);
    const u = await users.getUser('aliceuid0', { fresh: true });
    assert.equal(u.balance, before + 15); assert.equal(u.hasOpenStakes, false);
  });
  await step('crash: tek bahisteki kazanç sınırına ulaşan bahis kendiliğinden ve tam sınırdan çıkar', async () => {
    await configService.update({ games: { crash: { maxWinPerBet: 100, queue: [1.6] } } });
    await waitPhase(sB, 'crash:round');
    const st = (await emit(sB, 'crash:subscribe')).state;
    assert.equal(st.limits.maxWinPerBet, 100); assert.ok(st.countdownMs >= 4000);
    const before = (await users.getUser('bobbyuid0', { fresh: true })).balance;
    const r = await emit(sB, 'crash:bet', { slot: 1, amount: 80 });
    assert.equal(r.ok, true, r.message);
    const won = await next(sB, 'crash:cashout', (d) => d.uid === 'bobbyuid0', 20000);
    assert.equal(won.payout, 100); assert.equal(won.multiplier, 1.25);
    await wait(300);
    assert.equal((await users.getUser('bobbyuid0', { fresh: true })).balance, before + 20);
    await configService.update({ games: { crash: { maxWinPerBet: 100000 } } });
  });
  await step('crash: patlama noktasına eşit otomatik çıkış kazanır, bir fazlası kaybeder', async () => {
    await configService.update({ games: { crash: { queue: [1.3] } } });
    await waitPhase(sA, 'crash:round');
    const before = (await users.getUser('aliceuid0', { fresh: true })).balance;
    assert.equal((await emit(sA, 'crash:bet', { slot: 1, amount: 100, autoCashout: 1.3 })).ok, true);
    assert.equal((await emit(sA, 'crash:bet', { slot: 2, amount: 100, autoCashout: 1.31 })).ok, true);
    assert.equal((await waitPhase(sA, 'crash:crash')).point, 1.3);
    await wait(500);
    assert.equal((await users.getUser('aliceuid0', { fresh: true })).balance, before - 200 + 130);
  });
  await step('crash: yöneticinin durdurduğu oyun bakım açılıp kapanınca kendiliğinden başlamaz, tek "devam" tek tur açar', async () => {
    crash.admin.pause();
    for (let i = 0; i < 80 && crash.admin.state().phase !== 'paused'; i += 1) { if (crash.admin.state().phase === 'running') { try { crash.admin.forceCrashNow(); } catch (_) { /* tur az önce bitti */ } } await wait(200); }
    await configService.update({ maintenance: { games: { crash: true } } });
    await configService.update({ maintenance: { games: { crash: false } } });
    await wait(300);
    assert.equal(crash.admin.state().phase, 'paused');
    let rounds = 0; const count = () => { rounds += 1; };
    sA.on('crash:round', count);
    crash.admin.resume(); crash.admin.resume();
    await wait(600);
    sA.off('crash:round', count);
    assert.equal(rounds, 1); assert.equal(crash.admin.state().phase, 'betting');
  });
  await step('crash: açılışta okunamayan istatistikler sonradan toplama eklenir, üzerine yazılmaz', async () => {
    const { st } = crash._internals;
    const live = { ...st.stats };
    await require('../server/config/firebase').get().db.collection('config').doc('crashStats').set({ rounds: 100, bets: 50, wagered: 1000, paid: 900, since: 5, history: [] });
    st.statsLoaded = false;
    await Promise.all([crash.loadStats(), crash.loadStats()]);
    assert.deepEqual([st.stats.rounds, st.stats.bets, st.stats.wagered, st.stats.paid, st.stats.since], [live.rounds + 100, live.bets + 50, live.wagered + 1000, live.paid + 900, 5]);
  });
  sA.close(); sB.close();
  await configService.update({ games: { crash: { countdownSec: 7, speed: 1, queue: [] } } });
}

module.exports = { run };
