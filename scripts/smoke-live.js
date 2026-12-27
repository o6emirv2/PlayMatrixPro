'use strict';
/* Canlı bağlantı, oturum, ayar ve Sosyal Merkez testleri (smoke-test.js "canli" bölümü). */
const assert = require('assert');

async function run({ call, connect, emit, next, step, wait, devToken, tokens: { A, B, C } }) {
  const { configService } = require('../server/services/configService');
  const users = require('../server/services/users');
  const economy = require('../server/services/economy');
  const actor = { uid: 'test', email: 'test@local' };
  const credit = (uid, amount) => economy.credit({ uid, amount, reason: 'admin_credit', key: `t_${uid}_${Date.now()}_${Math.random()}` });

  await step('oturum: profil soket açıkken oluşturulursa bakiye olayı yenilemeden gelir', async () => {
    const token = devToken('yenioyuncu');
    const s = await connect(token);
    const r = await call('POST', '/api/me/bootstrap', { token, body: { username: 'YeniOyuncu' } });
    assert.equal(r.status, 201);
    const got = next(s, 'wallet');
    await credit('yenioyuncuuid0', 25);
    assert.equal((await got).delta, 25);
    s.close();
  });

  await step('oturum: "tüm cihazlardan çık" açık bağlantıları kapatır, eski belirteç misafir sayılır', async () => {
    const old = devToken('cikis', true, Date.now() - 60000);
    await call('POST', '/api/me/bootstrap', { token: old, body: { username: 'CikisYapan' } });
    const s1 = await connect(old); const s2 = await connect(old, 'crash');
    assert.equal(s1.helloData.uid, 'cikisuid0');
    const ended = Promise.all([next(s1, 'session:ended'), next(s2, 'session:ended')]);
    const r = await call('POST', '/api/me/sign-out-everywhere', { token: old });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual((await ended).map((x) => x.reason), ['SIGNED_OUT', 'SIGNED_OUT']);
    s1.close(); s2.close();
    const again = await connect(old);
    assert.equal(again.helloData.uid, null, 'eski belirteç kimlikli bağlanmamalı');
    again.close();
    const me = await call('GET', '/api/me', { token: old });
    assert.equal(me.error, 'AUTH_INVALID'); assert.match(me.message, /sonlandırıldı/);
    const fresh = await connect(devToken('cikis', true, Date.now() + 1000));
    assert.equal(fresh.helloData.uid, 'cikisuid0');
    fresh.close();
  });

  const sA = await connect(A); const sB = await connect(B);

  await step('profil: bir cihazda değişince öteki cihazlara haber gider', async () => {
    const got = next(sA, 'profile:changed');
    await call('PATCH', '/api/me', { token: A, body: { avatar: 'e07' } });
    assert.ok((await got).at > 0);
  });

  await step('cüzdan: sonuçlanan bahis olayı seviye ilerlemesini de taşır', async () => {
    await economy.setBalance({ uid: 'aliceuid0', balance: 5000, actor });
    await economy.placeStake({ uid: 'aliceuid0', amount: 1000, game: 'crash', ref: 'canli', stakeId: 'crash_canli_1' });
    const got = next(sA, 'wallet', (d) => d.reason === 'crash_loss');
    await economy.settleStake({ uid: 'aliceuid0', stakeId: 'crash_canli_1', payout: 0, outcome: 'loss', game: 'crash' });
    const w = await got;
    assert.equal(w.balance, 4000); assert.equal(w.totalWagered, 1000); assert.equal(w.progress.progressPct, 25);
  });

  await step('ayarlar: aynı anda gelen kayıtlar birbirini ezmez', async () => {
    await Promise.all([
      configService.update({ rewards: { signup: 1111 } }), configService.update({ chat: { slowModeSec: 7 } }),
      configService.update({ home: { heroTitle: 'Eşzamanlı' } }), configService.update({ games: { crash: { minBet: 20 } } }), configService.update({ games: { chess: { minBet: 600 } } })
    ]);
    const c = configService.get();
    assert.deepEqual([c.rewards.signup, c.chat.slowModeSec, c.home.heroTitle, c.games.crash.minBet, c.games.chess.minBet], [1111, 7, 'Eşzamanlı', 20, 600]);
    await configService.update({ games: { crash: { minBet: 10 }, chess: { minBet: 500 } } });
  });

  /* ------------------------------ Sosyal Merkez ------------------------------ */
  const rel = async (token, uid) => (await call('GET', `/api/social/relation/${uid}`, { token }));
  await step('arkadaşlık: istek, durum ve karşılıklı bildirim', async () => {
    assert.equal((await rel(A, 'bobbyuid0')).relation, 'none');
    const seen = next(sB, 'friends:changed');
    await call('POST', '/api/social/friends/request', { token: A, body: { uid: 'bobbyuid0' } });
    await seen;
    assert.equal((await rel(A, 'bobbyuid0')).relation, 'outgoing'); assert.equal((await rel(B, 'aliceuid0')).relation, 'incoming');
    const done = next(sA, 'friends:changed');
    await call('POST', '/api/social/friends/respond', { token: B, body: { uid: 'aliceuid0', accept: true } });
    await done;
    const r = await rel(A, 'bobbyuid0');
    assert.equal(r.relation, 'friend'); assert.equal(r.canMessage, true);
  });

  await step('mesaj: aynı istemci numarasıyla iki kez gelen mesaj bir kez yazılır', async () => {
    const mine = next(sA, 'dm:new'); const theirs = next(sB, 'dm:new');
    const [m1, m2] = await Promise.all([emit(sA, 'dm:send', { to: 'bobbyuid0', text: 'Tek mesaj', cid: 'c-1' }), emit(sA, 'dm:send', { to: 'bobbyuid0', text: 'Tek mesaj', cid: 'c-1' })]);
    assert.equal(m1.ok, true, m1.message); assert.equal(m1.item.id, m2.item.id);
    assert.equal((await mine).cid, 'c-1'); assert.equal((await theirs).item.text, 'Tek mesaj');
    const later = await emit(sA, 'dm:send', { to: 'bobbyuid0', text: 'Tek mesaj', cid: 'c-1' });
    assert.equal(later.item.id, m1.item.id);
    const hist = await call('GET', '/api/social/dm/bobbyuid0', { token: A });
    assert.equal(hist.items.length, 1); assert.equal(hist.hasMore, false); assert.equal(hist.peerUnread, 1); assert.equal(hist.note, '');
  });

  await step('mesaj: okununca gönderene "görüldü", okuyanın öteki cihazına sayaç bilgisi gider', async () => {
    const read = next(sA, 'dm:read'); const seen = next(sB, 'dm:seen');
    await call('GET', '/api/social/dm/aliceuid0', { token: B });
    assert.equal((await read).uid, 'bobbyuid0'); assert.equal((await seen).uid, 'aliceuid0');
    const hist = await call('GET', '/api/social/dm/bobbyuid0', { token: A });
    assert.equal(hist.peerUnread, 0);
  });

  await step('mesaj: aynı anda yazılmış mesajlar eski mesajların sayfa sınırında kaybolmaz', async () => {
    const box = require('../server/config/firebase').get().db.collection('dmThreads').doc('aliceuid0--bobbyuid0').collection('messages');
    const from = Date.now() - 60000; // dörder dörder aynı milisaniyede 60 mesaj: sınır bir dörtlüyü böler
    for (let i = 0; i < 60; i += 1) await box.doc(`eski${i}`).set({ from: i % 2 ? 'aliceuid0' : 'bobbyuid0', text: `Eski ${i}`, at: from + Math.floor(i / 4) });
    const first = await call('GET', '/api/social/dm/bobbyuid0', { token: A });
    assert.equal(first.items.length, 40); assert.equal(first.hasMore, true);
    const older = await call('GET', `/api/social/dm/bobbyuid0?before=${first.items[0].at}`, { token: A });
    assert.equal(new Set([...first.items, ...older.items].map((m) => m.id)).size, 61);
    assert.equal(older.hasMore, false);
  });

  await step('mesaj: arkadaş olmayana yazılamaz, sebebi geçmişle birlikte gelir', async () => {
    const hist = await call('GET', '/api/social/dm/caroluid0', { token: A });
    assert.match(hist.note, /arkadaş/);
    const r = await emit(sA, 'dm:send', { to: 'caroluid0', text: 'selam', cid: 'c-2' });
    assert.equal(r.ok, false); assert.equal(r.error, 'FORBIDDEN');
  });

  await step('davet: yalnızca açık odadan arkadaşa gider, listede bekler, yanıtlanınca kalkar', async () => {
    const invites = async () => (await call('GET', '/api/social/invites', { token: B })).items;
    assert.equal((await emit(sA, 'chess:invite', { targetUid: 'bobbyuid0' })).ok, false, 'odası olmayan davet gönderemez');
    const room = await emit(sA, 'chess:create', { bet: 750, visibility: 'private' });
    assert.equal(room.ok, true, room.message);
    const got = next(sB, 'notify', (n) => n.type === 'invite');
    const sent = await emit(sA, 'chess:invite', { targetUid: 'bobbyuid0' });
    assert.equal(sent.ok, true, sent.message);
    assert.deepEqual([(await got).link, (await got).title], [`/games/chess/?join=${room.table.code}`, 'Satranç daveti']);
    const [inv] = await invites();
    assert.deepEqual([inv.bet, inv.from.username, inv.roomCode], [750, 'Alice_TR', room.table.code]);
    assert.equal((await call('POST', `/api/social/invite/${inv.id}/respond`, { token: B, body: { accept: true } })).ok, true);
    assert.equal((await invites()).length, 0);
    assert.equal((await emit(sA, 'chess:invite', { targetUid: 'caroluid0' })).ok, false, 'arkadaş olmayan davet edilemez');
    await emit(sA, 'chess:leave');
  });

  await step('çevrimiçi durumu: oyuna giren arkadaş okunur etkinlik adıyla iletilir', async () => {
    const got = next(sA, 'presence', (p) => p.uid === 'bobbyuid0' && p.activity === 'pisti');
    const game = await connect(B, 'pisti');
    assert.match((await got).activityLabel, /Pişti/);
    const back = next(sA, 'presence', (p) => p.uid === 'bobbyuid0' && p.activity === 'home');
    game.close();
    await back;
  });

  await step('genel sohbet: mesaj anında düşer, sahibi silince herkesten kalkar', async () => {
    await configService.update({ chat: { slowModeSec: 0 } });
    sB.emit('chat:global:join'); await wait(60);
    const got = next(sB, 'chat:global:new');
    const m = await emit(sA, 'chat:global:send', { text: 'Merhaba herkese' });
    assert.equal(m.ok, true, m.message); assert.equal((await got).id, m.item.id);
    const gone = next(sB, 'chat:global:deleted');
    assert.equal((await call('DELETE', `/api/social/global/${m.item.id}`, { token: B })).ok, false, 'başkasının mesajı silinemez');
    assert.equal((await call('DELETE', `/api/social/global/${m.item.id}`, { token: A })).ok, true);
    assert.equal((await gone).id, m.item.id);
  });

  await step('şikâyet: mesaj metni bildirenden değil sunucu kaydından alınır', async () => {
    const m = await emit(sA, 'chat:global:send', { text: 'Asıl mesaj burada' });
    const report = (body) => call('POST', '/api/social/report', { token: B, body: { targetUid: 'aliceuid0', reason: 'Spam', ...body } });
    assert.equal((await report({ messageId: m.item.id, text: 'uydurma metin' })).ok, true);
    assert.equal((await call('POST', '/api/social/report', { token: B, body: { targetUid: 'caroluid0', messageId: m.item.id } })).status, 404, 'mesaj başkasının üzerine yazılamaz');
    const [row] = await require('../server/services/social').listReports('open', 1);
    assert.deepEqual([row.text, row.scope, row.target.uid, row.reporter.username], ['Asıl mesaj burada', 'global', 'aliceuid0', 'Bobby']);
  });

  await step('engelleme: konuşma ve okunmamış rozeti birlikte kalkar, engel kalkınca geri gelir', async () => {
    const unread = async () => (await call('GET', '/api/social/summary', { token: B })).counts.dmUnread;
    assert.equal((await emit(sA, 'dm:send', { to: 'bobbyuid0', text: 'Okunmamış mesaj' })).ok, true);
    assert.equal(await unread(), 1);
    assert.equal((await call('POST', '/api/social/block', { token: B, body: { uid: 'aliceuid0' } })).ok, true);
    assert.equal(await unread(), 0);
    assert.equal((await call('GET', '/api/social/dm', { token: B })).items.length, 0);
    assert.equal((await rel(A, 'bobbyuid0')).canMessage, false);
    assert.equal((await call('POST', '/api/social/unblock', { token: B, body: { uid: 'aliceuid0' } })).ok, true);
    assert.equal(await unread(), 1);
  });

  await step('misafir: giriş gerektiren olaylar anlaşılır hata döner', async () => {
    const g = await connect('');
    assert.equal(g.helloData.uid, null);
    const r = await emit(g, 'dm:send', { to: 'bobbyuid0', text: 'x' });
    assert.equal(r.ok, false); assert.equal(r.error, 'AUTH_REQUIRED');
    assert.equal((await emit(g, 'crash:subscribe')).ok, true, 'misafir canlı turu izleyebilir');
    g.close();
  });

  await step('yasak: oturum kapanır, yeniden bağlanma reddedilir', async () => {
    const s = await connect(C);
    const ended = next(s, 'session:ended');
    await require('../server/services/adminUsers').setBan('caroluid0', { banned: true, reason: 'Test' });
    assert.equal((await ended).reason, 'ACCOUNT_BANNED');
    s.close();
    await assert.rejects(() => connect(C), /ACCOUNT_BANNED/);
    assert.equal(users.isBanned(await users.getUser('caroluid0', { fresh: true })), true);
  });

  sA.close(); sB.close();
}

module.exports = { run };
