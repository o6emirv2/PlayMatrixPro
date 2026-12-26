'use strict';
/* Satranç masa testleri (smoke-test.js "satranc" bölümü). */
const assert = require('assert');

async function run({ connect, emit, step, wait, tokens }) {
  const { configService } = require('../server/services/configService');
  const users = require('../server/services/users');
  const economy = require('../server/services/economy');
  const chess = require('../server/games/chess');
  const { TIMINGS } = require('../server/games/common/tables');
  const T = chess._internals.tables;
  const A = 'aliceuid0'; const B = 'bobbyuid0';
  const bal = async (uid) => (await users.getUser(uid, { fresh: true })).balance;
  const actor = { uid: 'test', email: 'test@local' };
  await economy.setBalance({ uid: A, balance: 20000, actor });
  await economy.setBalance({ uid: B, balance: 20000, actor });

  const sA = await connect(tokens.A, 'chess');
  const sB = await connect(tokens.B, 'chess');
  const next = (s, event, pred = () => true, timeout = 15000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => { s.off(event, fn); reject(new Error(`${event} gelmedi`)); }, timeout);
    function fn(d) { if (pred(d)) { clearTimeout(t); s.off(event, fn); resolve(d); } }
    s.on(event, fn);
  });
  const SCHOLAR = [['e2', 'e4'], ['e7', 'e5'], ['f1', 'c4'], ['b8', 'c6'], ['d1', 'h5'], ['g8', 'f6'], ['h5', 'f7']];

  await step('satranç: hello lobi ve emoji listesini verir', async () => {
    const r = await emit(sA, 'chess:hello');
    assert.equal(r.ok, true, r.message);
    assert.ok(Array.isArray(r.lobby) && Array.isArray(r.emotes));
    await emit(sB, 'chess:hello');
  });

  await step('satranç: bahis limitleri (min 500 / maks 5.000)', async () => {
    const low = await emit(sA, 'chess:create', { bet: 499 });
    assert.equal(low.ok, false); assert.equal(low.error, 'BET_INVALID');
    const high = await emit(sA, 'chess:create', { bet: 5001 });
    assert.equal(high.ok, false);
  });

  let code = null;
  await step('satranç: özel masa — bahis emanete alınır, kodla katılınır, oyun başlar', async () => {
    const r = await emit(sA, 'chess:create', { bet: 1000, visibility: 'private' });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.table.status, 'waiting');
    code = r.table.code;
    assert.equal(await bal(A), 19000);
    const dup = await emit(sA, 'chess:create', { bet: 1000 });
    assert.equal(dup.ok, false);
    const lobby = await emit(sB, 'chess:lobby');
    assert.ok(!lobby.lobby.some((t) => t.id === r.table.id), 'özel masa lobide görünmemeli');
    const peek = await emit(sB, 'chess:peek', { code });
    assert.equal(peek.ok, true); assert.equal(peek.table.bet, 1000); assert.equal(peek.table.prize, 2000);
    const started = next(sA, 'chess:table', (t) => t.status === 'playing');
    const j = await emit(sB, 'chess:join', { code: code.toLowerCase() });
    assert.equal(j.ok, true, j.message);
    assert.equal(j.table.status, 'playing');
    await started;
    assert.equal(await bal(B), 19000);
  });

  await step('satranç: kural dışı hamle ve sıra dışı hamle reddedilir', async () => {
    const t = T.activeTableOf(A);
    const whiteSock = t.state.colors.w === A ? sA : sB;
    const blackSock = whiteSock === sA ? sB : sA;
    const bad = await emit(whiteSock, 'chess:move', { from: 'e2', to: 'e5' });
    assert.equal(bad.ok, false);
    const notTurn = await emit(blackSock, 'chess:move', { from: 'e7', to: 'e5' });
    assert.equal(notTurn.ok, false);
    const junk = await emit(whiteSock, 'chess:move', { from: 'z9', to: 'e4' });
    assert.equal(junk.ok, false);
  });

  await step('satranç: Çoban matı — kazanan 2.000 MC alır, istatistik ve seviye işlenir', async () => {
    const t = T.activeTableOf(A);
    const white = t.state.colors.w;
    const sock = (i) => ((i % 2 === 0) === (white === A) ? sA : sB);
    const ended = next(sA, 'chess:table', (x) => x.status === 'finished' && x.rematch);
    for (let i = 0; i < SCHOLAR.length; i += 1) {
      const [from, to] = SCHOLAR[i];
      const r = await emit(sock(i), 'chess:move', { from, to });
      assert.equal(r.ok, true, `${from}${to}: ${r.message}`);
    }
    const end = await ended;
    assert.equal(end.result.reason, 'checkmate');
    assert.equal(end.result.winner, white);
    const loser = white === A ? B : A;
    assert.equal(await bal(white), 19000 + 2000);
    assert.equal(await bal(loser), 19000);
    const wu = await users.getUser(white, { fresh: true });
    assert.equal(wu.hasOpenStakes, false);
    assert.ok(wu.stats.chess.wins >= 1);
    assert.equal(wu.recentGames[0].game, 'chess');
    assert.ok(wu.totalWagered >= 1000);
  });

  await step('satranç: rövanş — iki taraf kabul edince renkler değişir', async () => {
    const old = T.activeTableOf(A);
    const oldWhite = old.state.colors.w;
    const r1 = await emit(sA, 'chess:rematch');
    assert.equal(r1.ok, true, r1.message); assert.equal(r1.waiting, true);
    const r2 = await emit(sB, 'chess:rematch');
    assert.equal(r2.ok, true, r2.message);
    const t = T.activeTableOf(A);
    assert.notEqual(t.id, old.id);
    assert.equal(t.status, 'playing');
    assert.notEqual(t.state.colors.w, oldWhite);
  });

  await step('satranç: ilk hamleler yapılmadan çıkış → iptal, iki tarafa tam iade', async () => {
    const a0 = await bal(A); const b0 = await bal(B);
    const r = await emit(sA, 'chess:resign');
    assert.equal(r.ok, true, r.message);
    await wait(300);
    assert.equal(T.activeTableOf(A).result.reason, 'aborted');
    assert.equal(await bal(A), a0 + 1000);
    assert.equal(await bal(B), b0 + 1000);
  });

  await step('satranç: rakip masadan ayrılınca rövanş isteği kapanır', async () => {
    const r = await emit(sA, 'chess:create', { bet: 500, visibility: 'private' });
    if (!r.ok) { await emit(sA, 'chess:leave'); await emit(sB, 'chess:leave'); }
    const t0 = r.ok ? r : await emit(sA, 'chess:create', { bet: 500, visibility: 'private' });
    await emit(sB, 'chess:join', { code: t0.table.code });
    const t = T.activeTableOf(A);
    const ws = t.state.colors.w === A ? sA : sB; const bs = ws === sA ? sB : sA;
    await emit(ws, 'chess:move', { from: 'e2', to: 'e4' }); await emit(bs, 'chess:move', { from: 'e7', to: 'e5' });
    await emit(sB, 'chess:resign');
    const closed = next(sA, 'chess:table', (x) => x.rematch && x.rematch.declined === B);
    await emit(sB, 'chess:leave');
    await closed;
    const late = await emit(sA, 'chess:rematch');
    assert.equal(late.ok, false);
  });

  await step('satranç: bağlantısı yenilenen oyuncu oyununa kaldığı yerden döner', async () => {
    await emit(sA, 'chess:leave');
    const r = await emit(sA, 'chess:create', { bet: 500, visibility: 'private' });
    await emit(sB, 'chess:join', { code: r.table.code });
    const t = T.activeTableOf(A);
    const extra = await connect(tokens.A, 'chess');
    const back = await emit(extra, 'chess:hello');
    assert.equal(back.table.id, t.id); assert.equal(back.table.status, 'playing'); assert.equal(back.table.game.plies, 0);
    extra.close();
    await wait(80);
    assert.equal(t.status, 'playing');
    await emit(sA, 'chess:resign');
  });

  await step('satranç: açık masa lobide görünür, hızlı eşleşme aynı bahisli masaya oturtur', async () => {
    await emit(sA, 'chess:leave'); await emit(sB, 'chess:leave');
    const r = await emit(sA, 'chess:create', { bet: 700 });
    assert.equal(r.ok, true, r.message);
    await wait(500);
    const lobby = await emit(sB, 'chess:lobby');
    assert.ok(lobby.lobby.some((x) => x.id === r.table.id && x.bet === 700));
    const q = await emit(sB, 'chess:quick', { bet: 700 });
    assert.equal(q.ok, true, q.message);
    assert.equal(q.matched, true);
    assert.equal(q.table.id, r.table.id);
  });

  await step('satranç: anlaşmalı beraberlik → iki tarafa iade', async () => {
    const t = T.activeTableOf(A);
    const white = t.state.colors.w;
    const ws = white === A ? sA : sB; const bs = ws === sA ? sB : sA;
    await emit(ws, 'chess:move', { from: 'g1', to: 'f3' });
    await emit(bs, 'chess:move', { from: 'g8', to: 'f6' });
    const a0 = await bal(A); const b0 = await bal(B);
    const offer = await emit(ws, 'chess:draw', { action: 'offer' });
    assert.equal(offer.ok, true, offer.message);
    const acc = await emit(bs, 'chess:draw', { action: 'accept' });
    assert.equal(acc.ok, true, acc.message);
    await wait(300);
    assert.equal(T.activeTableOf(A).result.reason, 'agreement');
    assert.equal(await bal(A), a0 + 700);
    assert.equal(await bal(B), b0 + 700);
  });

  await step('satranç: hamle yapılınca açık beraberlik teklifi düşer ve teklif sahibine haber gider; üçlü tekrar berabere biter', async () => {
    await emit(sA, 'chess:leave'); await emit(sB, 'chess:leave');
    const r = await emit(sA, 'chess:create', { bet: 500, visibility: 'private' });
    await emit(sB, 'chess:join', { code: r.table.code });
    const t = T.activeTableOf(A);
    const ws = t.state.colors.w === A ? sA : sB; const bs = ws === sA ? sB : sA;
    const play = async (sock, from, to) => { const m = await emit(sock, 'chess:move', { from, to }); assert.equal(m.ok, true, `${from}${to}: ${m.message}`); };
    await play(ws, 'g1', 'f3'); await play(bs, 'g8', 'f6');
    const told = next(ws, 'chess:notice', (n) => /geçersiz kaldı/.test(n.text));
    assert.equal((await emit(ws, 'chess:draw', { action: 'offer' })).ok, true);
    await play(ws, 'f3', 'g1'); // teklif sahibi oynayınca teklif açık kalır
    assert.ok(t.state.drawOffer);
    await play(bs, 'f6', 'g8');
    await told;
    assert.equal(t.state.drawOffer, null);
    const ended = next(sA, 'chess:table', (x) => x.status === 'finished');
    await play(ws, 'g1', 'f3'); await play(bs, 'g8', 'f6'); await play(ws, 'f3', 'g1'); await play(bs, 'f6', 'g8');
    const end = await ended;
    assert.equal(end.result.draw, true); assert.equal(end.result.reason, 'threefold');
  });

  await step('satranç: süre biten oyuncu kaybeder', async () => {
    await emit(sA, 'chess:leave'); await emit(sB, 'chess:leave');
    const r = await emit(sA, 'chess:create', { bet: 500, visibility: 'private' });
    const j = await emit(sB, 'chess:join', { code: r.table.code });
    assert.equal(j.ok, true, j.message);
    const t = T.activeTableOf(A);
    const white = t.state.colors.w;
    const ws = white === A ? sA : sB; const bs = ws === sA ? sB : sA;
    await emit(ws, 'chess:move', { from: 'e2', to: 'e4' });
    await emit(bs, 'chess:move', { from: 'e7', to: 'e5' });
    t.state.clocks.w = 200; // beyazın saati neredeyse bitti
    T.armTimers(t);
    const ended = next(bs, 'chess:table', (x) => x.status === 'finished');
    const end = await ended;
    assert.equal(end.result.reason, 'timeout');
    assert.equal(end.result.winner, t.state.colors.b);
  });

  await step('satranç: bağlantısı kopan oyuncu süre sonunda hükmen kaybeder', async () => {
    await emit(sA, 'chess:leave'); await emit(sB, 'chess:leave');
    const r = await emit(sA, 'chess:create', { bet: 500, visibility: 'private' });
    await emit(sB, 'chess:join', { code: r.table.code });
    const t = T.activeTableOf(A);
    const ws = t.state.colors.w === A ? sA : sB; const bs = ws === sA ? sB : sA;
    await emit(ws, 'chess:move', { from: 'd2', to: 'd4' });
    await emit(bs, 'chess:move', { from: 'd7', to: 'd5' });
    const saved = TIMINGS.playGrace;
    TIMINGS.playGrace = 800;
    const sB2 = await connect(tokens.B, 'chess');
    await emit(sB2, 'chess:hello');
    sB.close(); // B'nin bir soketi kapandı, diğeri açık → hükmen yenilgi olmamalı
    await wait(1200);
    assert.equal(t.status, 'playing');
    const ended = next(sA, 'chess:table', (x) => x.status === 'finished');
    sB2.close();
    const end = await ended;
    TIMINGS.playGrace = saved;
    assert.equal(end.result.reason, 'abandon');
    assert.equal(end.result.winner, A);
  });

  const sB3 = await connect(tokens.B, 'chess');
  await emit(sB3, 'chess:hello');

  await step('satranç: bota karşı bahisli oyun — bot hamle yapar, pes edince bahis kaybedilir', async () => {
    await emit(sA, 'chess:leave');
    const a0 = await bal(A);
    const r = await emit(sA, 'chess:bot', { bet: 500, tier: 'easy' });
    assert.equal(r.ok, true, r.message);
    assert.ok(r.table.bot && r.table.bot.payout > 1);
    const t = T.activeTableOf(A);
    const humanWhite = t.state.colors.w === A;
    if (humanWhite) {
      const moved = next(sA, 'chess:table', (x) => x.game && x.game.plies === 2, 20000);
      const m = await emit(sA, 'chess:move', { from: 'e2', to: 'e4' });
      assert.equal(m.ok, true, m.message);
      await moved;
    } else {
      await next(sA, 'chess:table', (x) => x.game && x.game.plies === 1, 20000);
      const g = T.activeTableOf(A).state;
      const legal = g.engine.moves();
      const m = await emit(sA, 'chess:move', { from: legal[0].from, to: legal[0].to, promotion: legal[0].promotion });
      assert.equal(m.ok, true, m.message);
      await next(sA, 'chess:table', (x) => x.game && x.game.plies === 3, 20000);
    }
    const res = await emit(sA, 'chess:resign');
    assert.equal(res.ok, true, res.message);
    await wait(300);
    assert.equal(T.activeTableOf(A).result.reason, 'resign');
    assert.equal(await bal(A), a0 - 500);
  });

  await step('satranç: antrenman modunda bakiye değişmez', async () => {
    await emit(sA, 'chess:leave');
    const a0 = await bal(A);
    const r = await emit(sA, 'chess:bot', { practice: true, tier: 'expert' });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.table.practice, true);
    assert.equal(r.table.bot.tier, 'expert');
    await emit(sA, 'chess:resign');
    await wait(200);
    assert.equal(await bal(A), a0);
  });

  await step('satranç: seviye moduna göre bot kademesi (seviye 1 → Kolay; daha zor seçilebilir)', async () => {
    await emit(sA, 'chess:leave');
    const r1 = configService.resolveBot('chess', { requested: 'easy', playerLevel: 1 });
    assert.equal(r1.tier, 'easy');
    const r2 = configService.resolveBot('chess', { requested: 'easy', playerLevel: 30 });
    assert.equal(r2.tier, 'hard', 'yüksek seviyede kolay bot seçilememeli');
    const r3 = configService.resolveBot('chess', { requested: 'expert', playerLevel: 1 });
    assert.equal(r3.tier, 'expert');
  });

  await step('satranç: yetersiz bakiye bahisli masayı engeller', async () => {
    await economy.setBalance({ uid: B, balance: 100, actor });
    const r = await emit(sB3, 'chess:create', { bet: 500 });
    assert.equal(r.ok, false); assert.equal(r.error, 'INSUFFICIENT_BALANCE');
    await economy.setBalance({ uid: B, balance: 20000, actor });
  });

  await step('satranç: admin masayı kapatınca bahisler iade edilir', async () => {
    await emit(sB3, 'chess:leave');
    const a0 = await bal(A); const b0 = await bal(B);
    const r = await emit(sA, 'chess:create', { bet: 600, visibility: 'private' });
    await emit(sB3, 'chess:join', { code: r.table.code });
    const t = T.activeTableOf(A);
    const ws = t.state.colors.w === A ? sA : sB3; const bs = ws === sA ? sB3 : sA;
    await emit(ws, 'chess:move', { from: 'c2', to: 'c4' });
    await emit(bs, 'chess:move', { from: 'c7', to: 'c5' });
    await chess.admin.close(t.id);
    await wait(300);
    assert.equal(await bal(A), a0);
    assert.equal(await bal(B), b0);
    assert.ok(chess.admin.list().some((x) => x.id === t.id && x.detail === 'Yönetici kapattı'));
  });

  await step('satranç: bakım açılınca bekleyen masa kapanır ve iade edilir', async () => {
    await emit(sA, 'chess:leave'); await emit(sB3, 'chess:leave');
    const a0 = await bal(A);
    const r = await emit(sA, 'chess:create', { bet: 500 });
    assert.equal(r.ok, true, r.message);
    await configService.update({ maintenance: { games: { chess: true } } });
    await wait(400);
    assert.equal(await bal(A), a0);
    const blocked = await emit(sA, 'chess:create', { bet: 500 });
    assert.equal(blocked.ok, false); assert.equal(blocked.error, 'MAINTENANCE');
    await configService.update({ maintenance: { games: { chess: false } } });
  });

  sA.close(); sB3.close();
}

module.exports = { run };
