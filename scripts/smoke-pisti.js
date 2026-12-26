'use strict';
/* Pişti masa testleri (smoke-test.js "pisti" bölümü). */
const assert = require('assert');

async function run({ connect, emit, step, wait, tokens }) {
  const users = require('../server/services/users');
  const economy = require('../server/services/economy');
  const pisti = require('../server/games/pisti');
  const Engine = require('../server/games/pisti/engine');
  const T = pisti._internals.tables;
  const A = 'aliceuid0'; const B = 'bobbyuid0';
  const actor = { uid: 'test', email: 'test@local' };
  const bal = async (uid) => (await users.getUser(uid, { fresh: true })).balance;
  await economy.setBalance({ uid: A, balance: 30000, actor });
  await economy.setBalance({ uid: B, balance: 30000, actor });

  const sA = await connect(tokens.A, 'pisti');
  const sB = await connect(tokens.B, 'pisti');
  const views = { [A]: null, [B]: null };
  sA.on('pisti:table', (v) => { views[A] = v; });
  sB.on('pisti:table', (v) => { views[B] = v; });
  const sockOf = (uid) => (uid === A ? sA : sB);
  await emit(sA, 'pisti:hello');
  await emit(sB, 'pisti:hello');

  await step('pişti: bahis limitleri (min 500 / maks 5.000)', async () => {
    const low = await emit(sA, 'pisti:create', { bet: 100 });
    assert.equal(low.ok, false); assert.equal(low.error, 'BET_INVALID');
    const high = await emit(sA, 'pisti:create', { bet: 9000 });
    assert.equal(high.ok, false); assert.equal(high.error, 'BET_INVALID');
  });

  let table;
  await step('pişti: özel masa açılır, kodla katılınca 4\'er kart dağıtılır ve eller gizli kalır', async () => {
    const r = await emit(sA, 'pisti:create', { bet: 1000, visibility: 'private' });
    assert.equal(r.ok, true, r.message);
    const j = await emit(sB, 'pisti:join', { code: r.table.code });
    assert.equal(j.ok, true, j.message);
    await wait(200);
    table = T.activeTableOf(A);
    assert.equal(table.status, 'playing');
    const vA = views[A].game; const vB = views[B].game;
    assert.equal(vA.hand.length, 4); assert.equal(vB.hand.length, 4);
    assert.ok(vA.hand.every((c) => !vB.hand.includes(c)), 'eller çakışmamalı');
    assert.equal(vA.handCounts[B], 4);
    assert.equal(vA.deckCount, 40);
    assert.equal(vA.pile.count, 4); assert.equal(vA.pile.hidden, 3); assert.equal(vA.pile.top.length, 1);
    assert.notEqual(Engine.rank(vA.pile.top[0]), 'J', 'yerdeki açık kart vale olamaz');
    const left = vA.turnDeadline - Date.now();
    assert.ok(left > 0 && left <= vA.turnMs + 1000, `ilk hamlenin süresi ilk görünümde belli olmalı (${left} ms)`);
    const json = JSON.stringify(views[A]);
    for (const c of table.state.g.hands[B]) assert.ok(!json.includes(`"${c}"`), 'rakibin kartı istemciye sızmamalı');
    for (const c of table.state.g.deck.slice(-6)) assert.ok(!views[A].game.hand.includes(c));
    assert.equal(await bal(A), 29000); assert.equal(await bal(B), 29000);
  });

  await step('pişti: sırası olmayan oyuncu ve elinde olmayan kart reddedilir', async () => {
    const g = table.state.g;
    const notTurn = g.turn === A ? B : A;
    const r1 = await emit(sockOf(notTurn), 'pisti:play', { card: g.hands[notTurn][0] });
    assert.equal(r1.ok, false);
    const foreign = g.hands[notTurn][0];
    const r2 = await emit(sockOf(g.turn), 'pisti:play', { card: foreign });
    assert.equal(r2.ok, false);
    const r3 = await emit(sockOf(g.turn), 'pisti:play', { card: 'ZZ' });
    assert.equal(r3.ok, false);
  });

  await step('pişti: 48 kartlık oyun sonuna kadar oynanır, puanlar ve ödeme doğru', async () => {
    const g = table.state.g;
    let guard = 0;
    while (table.status === 'playing' && guard < 60) {
      const uid = g.turn;
      const card = g.hands[uid][0];
      const r = await emit(sockOf(uid), 'pisti:play', { card });
      assert.equal(r.ok, true, r.message);
      guard += 1;
    }
    assert.equal(guard, 48);
    await wait(400);
    assert.equal(table.status, 'finished');
    const res = table.result;
    const scores = table.state.final;
    const all = g.players.reduce((n, p) => n + g.captured[p].cards.length, 0);
    assert.equal(all, 52);
    if (res.draw) {
      assert.equal(scores[A].total, scores[B].total);
      assert.equal(await bal(A), 30000); assert.equal(await bal(B), 30000);
    } else {
      const loser = res.winner === A ? B : A;
      assert.ok(scores[res.winner].total > scores[loser].total);
      assert.equal(await bal(res.winner), 29000 + 2000);
      assert.equal(await bal(loser), 29000);
      const u = await users.getUser(res.winner, { fresh: true });
      assert.ok(u.stats.pisti.wins >= 1);
      assert.equal(u.recentGames[0].game, 'pisti');
    }
    assert.ok(views[A].game.final && views[B].game.final, 'son puan dökümü iki tarafa da gönderilmeli');
  });

  await step('pişti: rövanşta ilk oynayan değişir', async () => {
    const firstBefore = table.state.g.players[0];
    await emit(sA, 'pisti:rematch');
    const r = await emit(sB, 'pisti:rematch');
    assert.equal(r.ok, true, r.message);
    table = T.activeTableOf(A);
    assert.equal(table.status, 'playing');
    assert.notEqual(table.state.g.players[0], firstBefore);
  });

  await step('pişti: süre dolunca sistem kart atar, 3. kez dolunca oyuncu kaybeder', async () => {
    const s = table.state;
    s.turnMs = 250;
    const slow = s.g.turn;
    const fast = slow === A ? B : A;
    T.beginTurn(table);
    for (let i = 0; i < 3; i += 1) {
      // yavaş oyuncunun süresi dolsun, hızlı oyuncu hemen oynasın
      for (let k = 0; k < 40 && table.status === 'playing' && s.g.turn === slow; k += 1) await wait(50);
      if (table.status !== 'playing') break;
      if (s.g.turn === fast) {
        const r = await emit(sockOf(fast), 'pisti:play', { card: s.g.hands[fast][0] });
        assert.equal(r.ok, true, r.message);
      }
    }
    for (let k = 0; k < 40 && table.status === 'playing'; k += 1) await wait(50);
    assert.equal(table.status, 'finished');
    assert.equal(table.result.reason, 'timeout');
    assert.equal(table.result.winner, fast);
  });

  await step('pişti: bota karşı oyunda bot kendi sırasında kart atar', async () => {
    await emit(sA, 'pisti:leave'); await emit(sB, 'pisti:leave');
    const a0 = await bal(A);
    const r = await emit(sA, 'pisti:bot', { bet: 800, tier: 'easy' });
    assert.equal(r.ok, true, r.message);
    const t = T.activeTableOf(A);
    t.bot.params.thinkMs = 1;
    const g = t.state.g;
    for (let i = 0; i < 4; i += 1) {
      for (let k = 0; k < 80 && g.turn !== A; k += 1) await wait(50);
      assert.equal(g.turn, A, 'bot sırasını oynamalı');
      const p = await emit(sA, 'pisti:play', { card: g.hands[A][0] });
      assert.equal(p.ok, true, p.message);
    }
    assert.ok(g.plays >= 4);
    const res = await emit(sA, 'pisti:resign');
    assert.equal(res.ok, true, res.message);
    await wait(300);
    assert.equal(await bal(A), a0 - 800);
  });

  await step('pişti: antrenman oyununda bakiye değişmez', async () => {
    await emit(sA, 'pisti:leave');
    const a0 = await bal(A);
    const r = await emit(sA, 'pisti:bot', { practice: true, tier: 'hard' });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.table.practice, true);
    await emit(sA, 'pisti:resign');
    await wait(200);
    assert.equal(await bal(A), a0);
  });

  await step('pişti: bot istatistikleri admin için tutulur', async () => {
    const stats = require('../server/services/botStats').view();
    assert.ok(stats.games.pisti.easy.games >= 1);
    assert.ok(stats.games.pisti.hard.practice >= 1);
  });

  sA.close(); sB.close();
}

module.exports = { run };
