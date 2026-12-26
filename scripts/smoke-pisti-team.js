'use strict';
/* Pişti: 52/104 kart, 4 kişilik eşli masa, oda koltukları, botla doldurma ve ayrılma testleri (smoke-test.js "esli" bölümü). */
const assert = require('assert');

async function run({ call, connect, emit, next, step, wait, devToken, tokens }) {
  const users = require('../server/services/users');
  const economy = require('../server/services/economy');
  const botStats = require('../server/services/botStats');
  const { configService } = require('../server/services/configService');
  const { TIMINGS } = require('../server/games/common/tables');
  const Engine = require('../server/games/pisti/engine');
  const Bot = require('../server/games/pisti/bot');
  const T = require('../server/games/pisti')._internals.tables;
  const A = 'aliceuid0'; const B = 'bobbyuid0'; const C = 'caroluid0'; const D = 'daviduid0';
  const ALL = [A, B, C, D];
  const actor = { uid: 'test', email: 'test@local' };
  const token = { [A]: tokens.A, [B]: tokens.B, [C]: tokens.C, [D]: devToken('david') };
  await call('POST', '/api/me/bootstrap', { token: token[D], body: { username: 'David' } });
  const bal = async (uid) => (await users.getUser(uid, { fresh: true })).balance;
  const refill = () => Promise.all(ALL.map((uid) => economy.setBalance({ uid, balance: 30000, actor })));
  await refill();

  const sock = {}; const views = {};
  const open = async (uid) => {
    sock[uid] = await connect(token[uid], 'pisti');
    sock[uid].on('pisti:table', (v) => { views[uid] = v; });
    return emit(sock[uid], 'pisti:hello');
  };
  for (const uid of ALL) await open(uid);
  const ok = async (uid, event, payload) => { const r = await emit(sock[uid], `pisti:${event}`, payload); assert.equal(r.ok, true, `${event}: ${r.message}`); return r; };
  const refused = async (uid, event, payload, part) => { const r = await emit(sock[uid], `pisti:${event}`, payload); assert.equal(r.ok, false, `${event} reddedilmeliydi`); assert.match(r.message, part); };
  const until = async (test, ms = 4000) => { for (let i = 0; i < ms / 25 && !test(); i += 1) await wait(25); assert.ok(test(), `beklenen durum oluşmadı: ${test}`); };
  const posOf = (t, uid) => T.playerOf(t, uid).pos;
  const leaveAll = async () => { for (const uid of ALL) await emit(sock[uid], 'pisti:leave'); };
  /** Botlar beklemeden, oyuncular ellerindeki ilk kartla oynar. İlk hamleler soketten, kalanı hız sınırına takılmasın diye doğrudan. */
  const playOut = async (t) => {
    for (const p of t.players) if (p.bot) p.bot = { ...p.bot, params: { ...p.bot.params, thinkMs: 1 } };
    const { g } = t.state;
    for (let i = 0; i < 4000 && t.status === 'playing'; i += 1) {
      const { bot } = T.playerOf(t, g.turn);
      const card = g.hands[g.turn][0];
      if (!bot) await (i < 16 ? ok(g.turn, 'play', { card }) : T.play(g.turn, { card }));
      else { const { plays } = g; T.beginTurn(t); await until(() => g.plays > plays || t.status !== 'playing', 3000); }
    }
    await until(() => t.status === 'finished');
    await wait(250);
  };

  await step('pişti kuralı: 2/4 oyuncu ve 52/104 kartta deste eksiksiz dağılır, puanlar tutar', async () => {
    for (const size of [2, 4]) for (const decks of [1, 2]) for (let n = 0; n < 40; n += 1) {
      const players = ['p0', 'p1', 'p2', 'p3'].slice(0, size);
      const g = Engine.create(players, decks);
      assert.equal(g.pile.length, 4 * decks); assert.equal(g.hidden, 4 * decks - 1);
      assert.notEqual(Engine.rank(g.pile[g.pile.length - 1]), 'J', 'açık kart vale olamaz');
      assert.equal(g.rounds, (48 * decks) / (4 * size));
      const order = [];
      while (!g.over) {
        assert.ok(g.players.every((p) => g.hands[p].length <= 4));
        order.push(g.turn);
        Engine.play(g, g.turn, Bot.chooseCard(g, g.turn, { mistakePct: 20, memoryPct: 60 }, 'x'));
      }
      assert.equal(g.plays, 48 * decks); assert.equal(g.round, g.rounds);
      assert.ok(order.every((p, i) => p === players[i % size]), 'sıra koltuk sırasıyla döner');
      const cards = g.teams.flatMap((t) => t.cards);
      assert.equal(cards.length, 52 * decks);
      const copies = {}; for (const c of cards) copies[c] = (copies[c] || 0) + 1;
      assert.equal(Object.keys(copies).length, 52); assert.ok(Object.values(copies).every((k) => k === decks));
      const { scores, winner, draw } = Engine.result(g);
      const fixed = scores.reduce((s, x) => s + x.aces + x.jacks + x.twoClubs + x.tenDiamonds, 0);
      assert.equal(fixed, 13 * decks, 'as, vale, sinek 2 ve karo 10 puanları');
      assert.equal(scores[0].majority + scores[1].majority, scores[0].cards === scores[1].cards ? 0 : 3);
      if (draw) assert.equal(scores[0].total, scores[1].total);
      else { const w = Engine.teamOf(g, winner); assert.ok(scores[w].total > scores[1 - w].total); }
    }
  });

  await step('pişti kuralı: eşlerin aldıkları ortak yığında toplanır, çift destede aynı karttan iki tane oynanabilir', async () => {
    const g = Engine.create(['n', 'e', 's', 'w'], 2);
    Object.assign(g, { pile: ['5S'], hidden: 0, seen: ['5S'], hands: { n: ['5S', '9H'], e: ['KD', '2C'], s: ['KD', '3C'], w: ['7C', '7C'] }, deck: [] });
    assert.equal(Engine.play(g, 'n', '5S').pisti, 10);
    Engine.play(g, 'e', 'KD');
    assert.equal(Engine.play(g, 's', 'KD').pisti, 10);
    assert.equal(g.teams[0].pisti, 2); assert.equal(g.teams[0].cards.length, 4); assert.equal(g.teams[1].cards.length, 0);
    Engine.play(g, 'w', '7C');
    assert.deepEqual(g.hands.w, ['7C'], 'aynı karttan yalnızca biri eksilir');
    assert.throws(() => Engine.play(g, 'w', '7C'), /ILLEGAL/, 'sırası olmayan oynayamaz');
  });

  await step('eşli oda: yönetim 4 kişilik masayı ve 104 kartı kapatabilir', async () => {
    await configService.update({ games: { pisti: { fourPlayerEnabled: false, doubleDeckEnabled: false } } }, actor);
    await refused(A, 'create', { bet: 500, size: 4 }, /4 kişilik masa/);
    await refused(A, 'bot', { bet: 500, decks: 2 }, /104 kart/);
    const pub = configService.publicView().games.pisti;
    assert.equal(pub.fourPlayerEnabled, false); assert.equal(pub.doubleDeckEnabled, false);
    await configService.update({ games: { pisti: { fourPlayerEnabled: true, doubleDeckEnabled: true } } }, actor);
  });

  let table;
  await step('eşli oda: koltuk seçilir, kalkana bahsi iade edilir, oda sahibi kalkınca oda devredilir', async () => {
    const r = await ok(A, 'create', { bet: 1000, visibility: 'public', size: 4, decks: 2 });
    table = T.activeTableOf(A);
    assert.equal(r.table.size, 4); assert.equal(r.table.decks, 2); assert.equal(r.table.prize, 2000);
    const { lobby } = await ok(D, 'lobby');
    const row = lobby.find((x) => x.id === table.id);
    assert.equal(row.size, 4); assert.equal(row.decks, 2); assert.equal(row.seated, 1); assert.equal(row.prize, 2000);
    await ok(B, 'join', { id: table.id });
    assert.equal(posOf(table, B), 2, 'ilk gelen oda sahibinin karşısına oturur');
    await ok(C, 'join', { id: table.id });
    assert.equal(posOf(table, C), 1);
    assert.equal(table.status, 'waiting');
    await refused(C, 'seat', { pos: 2 }, /dolu/);
    await ok(C, 'seat', { pos: 3 });
    assert.equal(posOf(table, C), 3);
    await wait(60);
    assert.equal(views[A].players.find((p) => p.uid === C).pos, 3, 'koltuk değişimi herkese gider');
    await ok(B, 'leave');
    assert.equal(await bal(B), 30000); assert.equal(table.players.length, 2);
    await refused(C, 'fill', {}, /oda sahibi/);
    const told = next(sock[C], 'pisti:notice', (n) => /artık senin/.test(n.text));
    await ok(A, 'leave');
    await told;
    assert.equal(table.players[0].uid, C); assert.equal(table.status, 'waiting');
    assert.equal(await bal(A), 30000); assert.equal(await bal(C), 29000);
    await ok(C, 'leave');
    assert.equal(T.tables.has(table.id), false, 'son oyuncu kalkınca oda kapanır');
    assert.equal(await bal(C), 30000);
  });

  await step('eşli oda: aynı anda girenler ayrı koltuklara oturur, dolu odaya girilmez', async () => {
    await ok(A, 'create', { bet: 1000, size: 4 });
    table = T.activeTableOf(A);
    const E = devToken('erin'); await call('POST', '/api/me/bootstrap', { token: E, body: { username: 'Erin' } });
    await economy.setBalance({ uid: 'erinuid0', balance: 5000, actor });
    const sE = await connect(E, 'pisti'); await emit(sE, 'pisti:hello');
    const rs = await Promise.all([B, C, D].map((uid) => emit(sock[uid], 'pisti:join', { id: table.id })).concat(emit(sE, 'pisti:join', { id: table.id })));
    sE.close();
    assert.equal(rs.filter((r) => r.ok).length, 3, 'dört oyuncudan üçü oturur');
    assert.equal(rs.find((r) => !r.ok).error, 'CONFLICT');
    assert.deepEqual(table.players.map((p) => p.pos).sort(), [0, 1, 2, 3]);
    assert.equal(table.status, 'playing', 'masa dolunca oyun başlar');
    if (table.players.some((p) => p.uid === 'erinuid0')) { await T.adminClose(table.id); await leaveAll(); await refill(); await ok(A, 'create', { bet: 1000, size: 4 }); table = T.activeTableOf(A); for (const uid of [B, C, D]) await ok(uid, 'join', { id: table.id }); }
  });

  await step('eşli oyun: herkes yalnızca kendi elini görür, eşler aynı puanı görür', async () => {
    await wait(120);
    const { g } = table.state;
    assert.equal(g.pile.length, 4); assert.equal(g.deck.length, 32); assert.equal(g.rounds, 3);
    for (const uid of ALL) {
      const v = views[uid];
      assert.equal(v.players.length, 4); assert.equal(v.game.hand.length, 4); assert.equal(v.game.rounds, 3);
      const json = JSON.stringify(v);
      for (const other of ALL) if (other !== uid) for (const c of g.hands[other]) assert.ok(!json.includes(`"${c}"`), 'başkasının kartı istemciye sızmamalı');
    }
    const mate = table.players.find((p) => p.uid !== A && p.pos % 2 === posOf(table, A) % 2).uid;
    assert.equal(Engine.teamOf(g, mate), Engine.teamOf(g, A), 'karşılıklı oturanlar eştir');
    await refused(g.players[1], 'play', { card: g.hands[g.players[1]][0] }, /Sıra sende değil/);
  });

  await step('eşli oyun: sonuna kadar oynanır, kazanan iki oyuncuya ödenir, iki rakibin adı kayda geçer', async () => {
    const before = Object.fromEntries(await Promise.all(ALL.map(async (uid) => [uid, await bal(uid)])));
    await playOut(table);
    const { result } = table; const { g, final } = table.state;
    const win = result.draw ? [] : ALL.filter((uid) => Engine.teamOf(g, uid) === Engine.teamOf(g, result.winner));
    for (const uid of ALL) {
      const mine = result.draw ? 'draw' : win.includes(uid) ? 'win' : 'loss';
      assert.equal(views[uid].result.outcome, mine);
      assert.equal(await bal(uid), before[uid] + { draw: 1000, win: 2000, loss: 0 }[mine]);
      assert.equal(final[uid].total, final[g.players[(g.players.indexOf(uid) + 2) % 4]].total, 'eşlerin puanı ortak');
    }
    const u = await users.getUser(A, { fresh: true });
    assert.match(u.recentGames[0].opponent, /^.+ ve .+$/);
    assert.ok(views[A].rematch, 'dört oyuncu da masadaysa rövanş açılır');
  });

  await step('eşli rövanş: dördü de isteyince koltuklar korunur, sıradaki koltuk başlar', async () => {
    const seats = Object.fromEntries(ALL.map((uid) => [uid, posOf(table, uid)])); const { starter } = table;
    for (const uid of [A, B, C]) assert.equal((await ok(uid, 'rematch')).waiting, true);
    await ok(D, 'rematch');
    table = T.activeTableOf(A);
    assert.equal(table.status, 'playing');
    for (const uid of ALL) assert.equal(posOf(table, uid), seats[uid]);
    assert.equal(T.playerOf(table, table.state.g.turn).pos, (starter + 1) % 4);
  });

  await step('eşli oyun: ayrılan bahsini kaybeder, yerini bot alır, oyun kalanlarla sürer', async () => {
    const { g } = table.state; const quitter = g.turn;
    const mate = g.players[2]; const before = await bal(quitter); const mateBefore = await bal(mate);
    const out = next(sock[quitter], 'pisti:out');
    await ok(quitter, 'resign');
    assert.match((await out).text, /Yerini bot aldı, 1.000 MC/);
    assert.equal(table.status, 'playing'); assert.equal(T.activeTableOf(quitter), null, 'ayrılan başka oda açabilir');
    await wait(80);
    const seat = views[mate].players.find((p) => p.uid === quitter);
    assert.equal(seat.isBot, true); assert.equal(seat.left, true);
    const u = await users.getUser(quitter, { fresh: true });
    assert.equal(u.balance, before); assert.equal(u.recentGames[0].outcome, 'loss'); assert.equal(Object.keys(u.openStakes || {}).length, 0);
    await playOut(table);
    assert.equal(await bal(mate), mateBefore + { win: 2000, draw: 1000, loss: 0 }[views[mate].result.outcome]);
    assert.equal(views[mate].rematch, null, 'ayrılan varsa rövanş yok');
    assert.equal((await users.getUser(quitter, { fresh: true })).balance, before, 'ayrılana ödeme yapılmaz');
    await leaveAll();
  });

  await step('eşli oyun: takımın son oyuncusu da ayrılırsa karşı takım kazanır', async () => {
    await refill();
    await ok(A, 'create', { bet: 500, size: 4 });
    table = T.activeTableOf(A);
    for (const uid of [B, C, D]) await ok(uid, 'join', { id: table.id }); // A ile B eş
    await ok(A, 'resign'); await ok(B, 'resign');
    await until(() => table.status === 'finished');
    await wait(200);
    assert.equal(table.result.reason, 'resign');
    for (const [uid, balance] of [[A, 29500], [B, 29500], [C, 30500], [D, 30500]]) assert.equal(await bal(uid), balance);
    await leaveAll();
  });

  await step('eşli oyun: süresi üst üste 3 kez dolan oyuncunun yerini bot alır', async () => {
    await refill();
    await ok(A, 'create', { bet: 500, size: 4 });
    table = T.activeTableOf(A);
    for (const uid of [B, C, D]) await ok(uid, 'join', { id: table.id });
    const s = table.state; const slow = s.g.turn;
    s.timeouts[slow] = 2; s.turnMs = 60;
    const out = next(sock[slow], 'pisti:out');
    T.beginTurn(table);
    assert.match((await out).text, /3 kez dolduğu için/);
    s.turnMs = 20000;
    assert.equal(table.status, 'playing'); assert.ok(T.playerOf(table, slow).bot);
    await T.adminClose(table.id);
    await wait(150);
    for (const uid of ALL) assert.equal(await bal(uid), uid === slow ? 29500 : 30000, 'yönetici kapatınca kalanlara iade edilir');
    await leaveAll();
  });

  await step('eşli oda: bağlantısı kopup dönmeyen oyuncu odadan kalkar, bahsi iade edilir', async () => {
    await refill();
    const saved = TIMINGS.waitGrace; TIMINGS.waitGrace = 150;
    try {
      await ok(A, 'create', { bet: 500, size: 4 });
      table = T.activeTableOf(A);
      await ok(B, 'join', { id: table.id });
      sock[B].close();
      await until(() => table.players.length === 1);
      await wait(100);
      assert.equal(await bal(B), 30000); assert.equal(table.status, 'waiting');
      const hello = await open(B);
      assert.equal(hello.table, null);
    } finally { TIMINGS.waitGrace = saved; }
  });

  await step('eşli oyun: kopup dönmeyen oyuncuya nedeni bildirim olarak kalır', async () => {
    const saved = TIMINGS.playGrace; TIMINGS.playGrace = 150;
    try {
      for (const uid of [B, C, D]) await ok(uid, 'join', { id: table.id });
      sock[B].close();
      await until(() => T.playerOf(table, B).left);
      await wait(100);
      const { items } = await call('GET', '/api/me/notifications', { token: token[B] });
      assert.ok(items.some((n) => /60 saniye kopuk/.test(n.body)), 'ayrılma bildirimi');
      await open(B);
      await T.adminClose(table.id);
      await leaveAll();
    } finally { TIMINGS.playGrace = saved; }
  });

  await step('botla doldurma: eşit takımlarda oyuncular karşılaşır, dengesiz takımda izin verilmez', async () => {
    await refill();
    await ok(A, 'create', { bet: 1000, size: 4, decks: 2 });
    table = T.activeTableOf(A);
    await ok(B, 'join', { id: table.id }); await ok(C, 'join', { id: table.id }); // A-B eş, C rakip
    await wait(60);
    assert.equal(views[A].fill, null);
    await refused(A, 'fill', {}, /eşit olmalı/);
    await ok(B, 'leave');
    await wait(60);
    assert.deepEqual(views[A].fill, { house: false, prize: 2000 });
    await ok(A, 'fill');
    assert.equal(table.status, 'playing'); assert.equal(table.bot, null);
    assert.equal(table.players.filter((p) => p.bot).length, 2);
    assert.equal(new Set(table.players.map((p) => p.username)).size, 4, 'botların adları ayrı');
    assert.equal(table.state.g.pile.length, 8); assert.equal(table.state.g.rounds, 6);
    await playOut(table);
    const [a, c] = [await bal(A), await bal(C)];
    assert.equal(a + c, 60000, 'ikili bahis oyuncular arasında kalır');
    assert.ok(table.result.draw ? a === 30000 : Math.abs(a - c) === 2000);
    assert.ok(views[A].rematch, 'iki oyuncu masadaysa rövanş açılır');
    await ok(A, 'rematch'); await ok(C, 'rematch');
    const again = T.activeTableOf(A);
    assert.equal(again.players.filter((p) => p.bot).length, 2, 'rövanşta botlar da oturur');
    await T.adminClose(again.id); await leaveAll();
  });

  await step('botla doldurma: iki eş evin botlarına karşı oynar, ikisine de çarpan ödenir', async () => {
    await refill();
    await configService.update({ games: { pisti: { rakePct: 10 } } }, actor);
    await ok(A, 'create', { bet: 1000, size: 4 });
    table = T.activeTableOf(A);
    await ok(B, 'join', { id: table.id });
    await wait(60);
    const { payout } = configService.resolveBot('pisti', { playerLevel: 1 });
    assert.deepEqual(views[B].fill, { house: true, prize: 1000 * payout });
    assert.equal(views[B].prize, 1800, 'oyuncular arası ödülden masa payı düşer');
    const stats = () => botStats.view().games.pisti.easy.games;
    const games = stats();
    await ok(A, 'fill');
    assert.equal(views[A].bot.payout, payout);
    await playOut(table);
    const gain = { win: 1000 * payout, draw: 1000, loss: 0 }[views[A].result.outcome];
    assert.equal(await bal(A), 29000 + gain); assert.equal(await bal(B), 29000 + gain);
    assert.equal(stats(), games + 2, 'iki oyuncu da bot istatistiğine işlenir');
    await configService.update({ games: { pisti: { rakePct: 0 } } }, actor);
    await leaveAll();
  });

  await step('bota karşı 4 kişilik ve 104 kartlık oyun sonuna kadar oynanır', async () => {
    await refill();
    const r = await ok(A, 'bot', { bet: 500, tier: 'easy', size: 4, decks: 2 });
    table = T.activeTableOf(A);
    assert.equal(r.table.players.filter((p) => p.isBot).length, 3);
    assert.equal(r.table.game.pile.count, 8); assert.equal(r.table.game.pile.hidden, 7); assert.equal(r.table.game.pile.top.length, 1);
    await playOut(table);
    assert.equal(table.state.g.plays, 96);
    const gain = { win: 500 * table.bot.payout, draw: 500, loss: 0 }[views[A].result.outcome];
    assert.equal(await bal(A), 29500 + gain);
    assert.equal(views[A].rematch, null);
    await leaveAll();
  });

  await step('hızlı eşleşme masa boyunu ve deste sayısını gözetir, en dolu odayı seçer', async () => {
    await refill();
    const mk = async (uid, p) => { await ok(uid, 'create', { bet: 700, ...p }); return T.activeTableOf(uid); };
    const two = await mk(A, { size: 2, decks: 1 }); const four = await mk(B, { size: 4, decks: 1 });
    const r = await ok(C, 'quick', { bet: 700, size: 4, decks: 1 });
    assert.equal(r.matched, true); assert.equal(r.table.id, four.id);
    const none = await ok(D, 'quick', { bet: 700, size: 4, decks: 2 });
    assert.equal(none.matched, false); assert.equal(none.table.decks, 2);
    assert.equal(two.status, 'waiting');
    await leaveAll();
    for (const uid of ALL) assert.equal(await bal(uid), 30000);
    assert.equal(T.tables.size === 0 || [...T.tables.values()].every((t) => t.status === 'finished'), true);
  });

  for (const uid of ALL) sock[uid].close();
}

module.exports = { run };
