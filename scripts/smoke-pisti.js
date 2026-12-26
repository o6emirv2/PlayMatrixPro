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

  await step('pişti: bahis 500–5.000, puan hedefi zorunlu ve 50–500 arasında', async () => {
    const refused = async (input, code, event = 'create') => { const r = await emit(sA, `pisti:${event}`, input); assert.equal(r.ok, false); assert.equal(r.error, code); };
    await refused({ bet: 100, target: 101 }, 'BET_INVALID');
    await refused({ bet: 9000, target: 101 }, 'BET_INVALID');
    for (const target of [undefined, '', 0, 49, 501, 100.5, 'yüz']) await refused({ bet: 1000, target }, 'TARGET_INVALID');
    await refused({ bet: 1000 }, 'TARGET_INVALID', 'quick');
    await refused({ bet: 1000 }, 'TARGET_INVALID', 'bot');
    assert.deepEqual(require('../server/services/configService').configService.publicView().games.pisti.target, { min: 50, max: 500 });
  });

  let table;
  await step('pişti: katılan hedefi görür, onaylamadan giremez; girince 4\'er kart dağıtılır ve eller gizli kalır', async () => {
    const r = await emit(sA, 'pisti:create', { bet: 1000, visibility: 'private', target: 50 });
    assert.equal(r.ok, true, r.message);
    const seen = await emit(sB, 'pisti:peek', { code: r.table.code });
    assert.equal(seen.table.target, 50);
    for (const target of [undefined, 51]) {
      const no = await emit(sB, 'pisti:join', { code: r.table.code, target });
      assert.equal(no.error, 'TARGET_UNCONFIRMED'); assert.match(no.message, /puan hedefi 50/);
    }
    assert.equal(await bal(B), 30000, 'onay verilmeden bahis alınmaz');
    const j = await emit(sB, 'pisti:join', { code: r.table.code, target: seen.table.target });
    assert.equal(j.ok, true, j.message);
    await wait(200);
    table = T.activeTableOf(A);
    assert.equal(table.status, 'playing');
    const vA = views[A].game; const vB = views[B].game;
    assert.equal(vA.hand.length, 4); assert.equal(vB.hand.length, 4);
    assert.ok(vA.hand.every((c) => !vB.hand.includes(c)), 'eller çakışmamalı');
    assert.equal(vA.handCounts[B], 4);
    assert.equal(vA.deckCount, 40);
    assert.equal(views[B].target, 50); assert.equal(vA.deckNo, 1); assert.equal(vA.scores[A].total, 0);
    assert.equal(vA.pile.count, 4); assert.equal(vA.pile.hidden, 3); assert.equal(vA.pile.top.length, 1);
    assert.notEqual(Engine.rank(vA.pile.top[0]), 'J', 'yerdeki açık kart vale olamaz');
    const left = vA.turnDeadline - Date.now();
    assert.ok(left > 0 && left <= vA.turnMs + 3000, `ilk hamlenin süresi ilk görünümde belli olmalı (${left} ms)`);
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

  await step('pişti: kartlar bitse de oyun bitmez, puanlar havuzda birikir ve hedefe ilk ulaşan kazanır', async () => {
    const { g } = table.state;
    // İlk destede kimse 50 puana ulaşmasın diye herkes elindeki alamayan kartı seçer
    const dull = (uid) => g.hands[uid].find((c) => g.pile.length !== 1 && Engine.rank(c) !== 'J' && Engine.rank(c) !== Engine.rank(g.pile.at(-1) || 'x')) || g.hands[uid][0];
    const starter = g.players[0];
    let pool = null; let decks = 0;
    for (let i = 0; i < 9000 && table.status === 'playing'; i += 1) {
      const uid = g.turn; const before = { deckNo: g.deckNo, totals: g.teams.map((t) => t.score.total) };
      const card = before.deckNo === 1 ? dull(uid) : g.hands[uid][0];
      if (i < 48) { const r = await emit(sockOf(uid), 'pisti:play', { card }); assert.equal(r.ok, true, r.message); } else T.play(uid, { card });
      if (g.deckNo > before.deckNo) {
        decks += 1;
        g.teams.forEach((t, k) => assert.ok(t.score.total >= before.totals[k], 'havuz yeni destede sıfırlanmaz'));
        assert.equal(g.turn, g.players[(g.deckNo - 1) % 2], 'her destede sıradaki oyuncu başlar');
        if (decks === 1) {
          pool = g.teams.map((t) => t.score.total);
          await wait(120);
          const v = views[A].game;
          assert.equal(v.lastPlay.newDeck, true); assert.equal(v.deckNo, 2); assert.equal(v.hand.length, 4); assert.equal(v.deckCount, 40); assert.equal(v.pile.count, 4);
          assert.deepEqual([v.scores[g.players[0]].total, v.scores[g.players[1]].total], pool);
          assert.equal(v.scores[A].deckCards, 0, 'yeni destede kart sayımı baştan başlar');
          assert.ok(v.turnDeadline - Date.now() > v.turnMs, 'deste geçişi hamle süresinden sayılmaz');
        }
      }
    }
    assert.ok(decks >= 1 && pool, 'en az bir deste bitip yenisi açılmalı');
    assert.equal(starter, g.players[0]);
    await wait(400);
    assert.equal(table.status, 'finished');
    const res = table.result;
    const loser = res.winner === A ? B : A;
    const { scores } = views[A].game;
    assert.equal(res.reason, 'target'); assert.equal(res.draw, false);
    assert.ok(scores[res.winner].total >= 50, 'kazanan hedefe ulaştı'); assert.ok(scores[loser].total < 50, 'kaybeden ulaşamadı');
    assert.equal(await bal(res.winner), 29000 + 2000);
    assert.equal(await bal(loser), 29000);
    const u = await users.getUser(res.winner, { fresh: true });
    assert.ok(u.stats.pisti.wins >= 1);
    assert.equal(u.recentGames[0].game, 'pisti'); assert.equal(u.recentGames[0].note, 'Puan hedefine ulaşıldı');
    assert.deepEqual(views[A].game.scores, views[B].game.scores, 'puan dökümü iki tarafa da aynı gider');
  });

  await step('pişti: rövanşta puan hedefi korunur, ilk oynayan değişir', async () => {
    const firstBefore = table.state.g.players[0];
    await emit(sA, 'pisti:rematch');
    const r = await emit(sB, 'pisti:rematch');
    assert.equal(r.ok, true, r.message);
    table = T.activeTableOf(A);
    assert.equal(table.status, 'playing');
    assert.notEqual(table.state.g.players[0], firstBefore);
    assert.equal(table.target, 50); assert.equal(table.state.g.target, 50);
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
    const r = await emit(sA, 'pisti:bot', { bet: 800, tier: 'easy', target: 500 });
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
    const r = await emit(sA, 'pisti:bot', { practice: true, tier: 'hard', target: 151 });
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
