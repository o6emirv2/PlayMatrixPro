'use strict';
/* Crash tavan testi: 100x'e çıkan uzun tur ayrı bölümde koşar ki öteki testler onu beklemesin. */
const assert = require('assert');

async function run({ connect, emit, next, step, wait, tokens }) {
  const { configService } = require('../server/services/configService');
  const users = require('../server/services/users');
  const crash = require('../server/games/crash');
  await configService.update({ games: { crash: { countdownSec: 4, speed: 3, queue: [1, 100] } } });
  const sA = await connect(tokens.A, 'crash');
  await emit(sA, 'crash:subscribe');
  const waitPhase = (s, event, timeout = 20000) => next(s, event, undefined, timeout);
  // Açılışta başlayan tur bitsin ki 100x'lik tur baştan bahis alsın
  for (let i = 0; i < 80 && !(crash.admin.state().phase === 'crashed'); i += 1) {
    if (crash.admin.state().phase === 'running') { try { crash.admin.forceCrashNow(); } catch (_) { /* tur az önce bitti */ } }
    await wait(150);
  }
  for (let i = 0; i < 3 && crash.admin.state().round?.crashPoint !== 100; i += 1) await waitPhase(sA, 'crash:round');
  await step('crash: 100x tavanına ulaşan tur açık bahisleri 100x\'ten öder', async () => {
    const before = (await users.getUser('aliceuid0', { fresh: true })).balance;
    const r = await emit(sA, 'crash:bet', { slot: 1, amount: 10 });
    assert.equal(r.ok, true, r.message);
    const crashed = await waitPhase(sA, 'crash:crash', 60000);
    assert.equal(crashed.point, 100); assert.equal(crashed.capped, true);
    await wait(800);
    const after = (await users.getUser('aliceuid0', { fresh: true })).balance;
    assert.equal(after, before - 10 + 1000);
  });
  sA.close();
}

module.exports = { run };
