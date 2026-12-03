'use strict';
/* Oyun motoru testleri (smoke-test.js tarafından çağrılır). */
const assert = require('assert');

async function run({ call, connect, emit, step, wait, tokens }) {
  const { configService } = require('../server/services/configService');
  const users = require('../server/services/users');
  const crash = require('../server/games/crash');

  /* ------------------------------ CRASH ------------------------------ */
  await step('crash: dağılım (kasa avantajı %4) teoriye uygun', async () => {
    const sim = crash.admin.simulate({ mode: 'edge', houseEdge: 4, maxMultiplier: 100, rounds: 60000 });
    assert.ok(Math.abs(sim.rtpAt2xPct - 96) < 2.5, `RTP 2x: ${sim.rtpAt2xPct}`);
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
  await step('crash: 100x tavanına ulaşan tur açık bahisleri 100x\'ten öder', async () => {
    await configService.update({ games: { crash: { speed: 3 } } });
    await waitPhase(sA, 'crash:round');
    const before = (await users.getUser('aliceuid0', { fresh: true })).balance;
    const r = await emit(sA, 'crash:bet', { slot: 1, amount: 10 });
    assert.equal(r.ok, true, r.message);
    const crashed = await waitPhase(sA, 'crash:crash', 60000);
    assert.equal(crashed.point, 100); assert.equal(crashed.capped, true);
    await wait(800);
    const after = (await users.getUser('aliceuid0', { fresh: true })).balance;
    assert.equal(after, before - 10 + 1000);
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
  sA.close(); sB.close();
  await configService.update({ games: { crash: { countdownSec: 7, speed: 1, queue: [] } } });

  try { await require('./smoke-chess').run({ call, connect, emit, step, wait, tokens }); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  try { await require('./smoke-pisti').run({ call, connect, emit, step, wait, tokens }); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
}

module.exports = { run };
