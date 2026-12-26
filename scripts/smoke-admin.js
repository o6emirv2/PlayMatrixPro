'use strict';
/* Yönetim paneli API testleri (smoke-test.js "yonetim" bölümü). */
const assert = require('assert');

async function run({ call, connect, emit, next, step, tokens, devToken, wait }) {
  const { ADM, A, B, C } = tokens;
  let session = null;
  let adminSocket = null;
  const adm = (method, path, body) => call(method, path, { token: ADM, admin: session, body });

  await step('admin: oturum başlığı olmadan yönetim API\'si kapalı', async () => {
    const r = await call('GET', '/api/admin/dashboard', { token: ADM });
    assert.equal(r.ok, false); assert.equal(r.error, 'AUTH_INVALID');
    const u = await call('GET', '/api/admin/dashboard', { token: A, admin: 'sahte' });
    assert.equal(u.ok, false); assert.equal(u.error, 'FORBIDDEN');
  });

  await step('admin: 3 adımlı giriş (kimlik → şifre → PIN), hatalı şifre sayılır', async () => {
    const s = await call('POST', '/api/admin/auth/start', { token: ADM });
    assert.equal(s.ok, true, s.message);
    const bad = await call('POST', '/api/admin/auth/password', { token: ADM, body: { ticket: s.ticket, password: 'yanlis' } });
    assert.equal(bad.ok, false); assert.match(bad.message, /Kalan deneme/);
    const pin = await call('POST', '/api/admin/auth/password', { token: ADM, body: { ticket: s.ticket, password: 'dev-admin' } });
    assert.equal(pin.ok, true, pin.message);
    const skip = await call('POST', '/api/admin/auth/pin', { token: A, body: { ticket: s.ticket, pin: '000000' } });
    assert.equal(skip.ok, false, 'başka hesap bileti kullanamaz');
    const done = await call('POST', '/api/admin/auth/pin', { token: ADM, body: { ticket: pin.ticket, pin: '000000' } });
    assert.equal(done.ok, true, done.message); assert.ok(done.sessionToken && done.sessionToken.length >= 64);
    session = done.sessionToken;
    const reuse = await call('POST', '/api/admin/auth/pin', { token: ADM, body: { ticket: pin.ticket, pin: '000000' } });
    assert.equal(reuse.ok, false, 'bilet ikinci kez kullanılamaz');
  });

  await step('admin: genel bakış verileri', async () => {
    const r = await adm('GET', '/api/admin/dashboard');
    assert.equal(r.ok, true, r.message);
    assert.ok(r.users.total >= 2);
    assert.ok(r.crash.stats && r.bots.games && r.server.storage.kind === 'memory');
    assert.deepEqual(r.players.map((p) => p.activityLabel), []);
    assert.ok(Array.isArray(r.metrics.items) && r.metrics.items.length >= 1 && r.metrics.stepMs === 60000);
    assert.ok(Array.isArray(r.feed));
  });

  await step('admin: crash tavanı 100x üstüne çıkarılamaz, kuyruk ve simülasyon çalışır', async () => {
    const r = await adm('PATCH', '/api/admin/config', { patch: { games: { crash: { maxMultiplier: 250 } } } });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.config.games.crash.maxMultiplier, 100);
    const n = await adm('POST', '/api/admin/crash/next', { point: 7.5 });
    assert.equal(n.ok, true, n.message);
    const over = await adm('POST', '/api/admin/crash/next', { point: 101 });
    assert.equal(over.ok, false);
    const q = await adm('POST', '/api/admin/crash/queue', { points: [] });
    assert.equal(q.ok, true);
    const sim = await adm('POST', '/api/admin/crash/simulate', { mode: 'edge', houseEdge: 4, rounds: 20000 });
    assert.equal(sim.ok, true); assert.ok(sim.result.rtpAt2xPct > 85 && sim.result.rtpAt2xPct < 105);
  });

  await step('admin: bot zorluğu ve kademe ayarları kaydedilir ve sınırlanır', async () => {
    const r = await adm('PATCH', '/api/admin/config', { patch: { games: { chess: { bot: { mode: 'choice', levels: { expert: { depth: 9, blunderPct: 0, thinkMs: 1800 } }, payouts: { hard: 2.2 } } } } } });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.config.games.chess.bot.mode, 'choice');
    assert.equal(r.config.games.chess.bot.levels.expert.depth, 5, 'derinlik en çok 5');
    assert.equal(r.config.games.chess.bot.payouts.hard, 2.2);
    const reset = await adm('POST', '/api/admin/config/reset', { section: 'games.chess.bot' });
    assert.equal(reset.ok, true); assert.equal(reset.config.games.chess.bot.mode, 'level');
    const b = await adm('GET', '/api/admin/bots');
    assert.equal(b.ok, true); assert.ok(b.stats.games.chess);
  });

  await step('admin: kullanıcı arama ve ayrıntı', async () => {
    const r = await adm('GET', '/api/admin/users?q=alice');
    assert.equal(r.ok, true); assert.ok(r.users.some((u) => u.uid === 'aliceuid0'));
    const byMail = await adm('GET', '/api/admin/users?q=bobby@dev.local');
    assert.ok(byMail.users.some((u) => u.uid === 'bobbyuid0'));
    const d = await adm('GET', '/api/admin/users/aliceuid0');
    assert.equal(d.ok, true); assert.equal(d.summary.uid, 'aliceuid0'); assert.ok(d.summary.username.length >= 3); assert.ok(Array.isArray(d.ledger));
    const sorted = await adm('GET', '/api/admin/users?sort=balance&limit=5');
    assert.ok(sorted.users.length >= 2);
    for (let i = 1; i < sorted.users.length; i += 1) assert.ok(sorted.users[i - 1].balance >= sorted.users[i].balance);
  });

  await step('admin: bakiye ekle / düş / ayarla (açıklama zorunlu, deftere yazılır)', async () => {
    const noNote = await adm('POST', '/api/admin/users/aliceuid0/balance', { mode: 'add', amount: 100 });
    assert.equal(noNote.ok, false);
    const set = await adm('POST', '/api/admin/users/aliceuid0/balance', { mode: 'set', amount: 5000, note: 'Test ayarı' });
    assert.equal(set.balance, 5000);
    const add = await adm('POST', '/api/admin/users/aliceuid0/balance', { mode: 'add', amount: 250, note: 'Etkinlik ödülü', notify: true });
    assert.equal(add.balance, 5250);
    const rem = await adm('POST', '/api/admin/users/aliceuid0/balance', { mode: 'remove', amount: 50, note: 'Düzeltme' });
    assert.equal(rem.balance, 5200);
    const { entries } = await adm('GET', '/api/admin/ledger?limit=20');
    const mine = entries.filter((e) => e.uid === 'aliceuid0');
    assert.ok(mine.every((e) => e.username === 'Alice_TR' && e.label));
    assert.deepEqual(mine.slice(0, 3).map((e) => e.reason).sort(), ['admin_credit', 'admin_debit', 'admin_set']);
  });

  await step('admin: seviye ayarı ilerleme eşiğine göre yapılır', async () => {
    const r = await adm('POST', '/api/admin/users/bobbyuid0/level', { level: 12 });
    assert.equal(r.ok, true, r.message); assert.equal(r.level, 12);
    const me = await call('GET', '/api/me', { token: B });
    assert.equal(me.profile.level, 12);
  });

  await step('admin: yasaklanan kullanıcı API\'ye erişemez, yasak kalkınca erişir', async () => {
    const ban = await adm('POST', '/api/admin/users/caroluid0/ban', { banned: true, reason: 'Test', hours: 1 });
    assert.equal(ban.ok, true, ban.message);
    const me = await call('GET', '/api/me', { token: C });
    assert.ok(['ACCOUNT_BANNED', 'SESSION_REVOKED'].includes(me.error), me.error);
    const unban = await adm('POST', '/api/admin/users/caroluid0/ban', { banned: false });
    assert.equal(unban.ok, true);
    const self = await adm('POST', '/api/admin/users/admin1uid0/ban', { banned: true });
    assert.equal(self.ok, false);
  });

  await step('admin: susturma ve kullanıcıya özel bildirim', async () => {
    const m = await adm('POST', '/api/admin/users/bobbyuid0/mute', { minutes: 30, reason: 'Spam' });
    assert.equal(m.ok, true); assert.ok(m.mutedUntil > Date.now());
    const s = await connect(B);
    assert.equal((await emit(s, 'chat:global:send', { text: 'merhaba' })).error, 'ACCOUNT_MUTED');
    s.close();
    await adm('POST', '/api/admin/users/bobbyuid0/mute', { minutes: 0 });
    const n = await adm('POST', '/api/admin/users/bobbyuid0/notify', { title: 'Merhaba', body: 'Test bildirimi' });
    assert.equal(n.ok, true);
    const list = await call('GET', '/api/me/notifications', { token: B });
    assert.ok(list.items.some((x) => x.title === 'Merhaba'));
    assert.match(list.items.find((x) => x.title === 'Sohbet kısıtlaması').body, /Sebep: Spam/);
  });

  await step('admin: promosyon kodu oluştur, güncelle, kullanım kaydı, sil', async () => {
    const c = await adm('POST', '/api/admin/promos', { code: 'ADMINTEST', amount: 300, maxUses: 2 });
    assert.equal(c.ok, true, c.message);
    const claim = await call('POST', '/api/rewards/promo', { token: A, body: { code: 'admintest' } });
    assert.equal(claim.ok, true, claim.message);
    const claims = await adm('GET', '/api/admin/promos/ADMINTEST/claims');
    assert.equal(claims.claims.length, 1);
    const off = await adm('PATCH', '/api/admin/promos/ADMINTEST', { active: false });
    assert.equal(off.promo.active, false);
    const del = await adm('DELETE', '/api/admin/promos/ADMINTEST');
    assert.equal(del.ok, true);
  });

  await step('admin: destek talebine yanıt ve durum', async () => {
    const t = await call('POST', '/api/support/tickets', { token: A, body: { category: 'Diğer', subject: 'Test talebi', message: 'Merhaba, bir sorum var.' } });
    assert.equal(t.ok, true, t.message);
    const list = await adm('GET', '/api/admin/support?status=active');
    const ticket = list.tickets.find((x) => x.subject === 'Test talebi');
    assert.ok(ticket);
    const rep = await adm('POST', `/api/admin/support/${ticket.id}/reply`, { text: 'Merhaba, yardımcı olalım.' });
    assert.equal(rep.ok, true, rep.message); assert.equal(rep.ticket.status, 'answered'); assert.equal(rep.ticket.messages[1].by, 'admin1@dev.local');
    const seen = (await call('GET', '/api/support/tickets', { token: A })).items.find((x) => x.id === ticket.id);
    assert.deepEqual(Object.keys(seen.messages[1]).sort(), ['at', 'from', 'text'], 'yöneticinin e-postası oyuncuya gitmemeli');
    const cl = await adm('POST', `/api/admin/support/${ticket.id}/status`, { status: 'closed' });
    assert.equal(cl.ticket.status, 'closed');
  });

  await step('admin: bekleyen iş sayıları anında güncellenir', async () => {
    const count = async () => (await adm('GET', '/api/admin/pending')).pending;
    const p0 = await count();
    const t = await call('POST', '/api/support/tickets', { token: B, body: { category: 'Hesap', subject: 'Sayaç denemesi', message: 'Bekleyen sayacı artmalı.' } });
    assert.equal((await count()).tickets, p0.tickets + 1);
    await adm('POST', `/api/admin/support/${t.ticket.id}/reply`, { text: 'Bakıyoruz.' });
    const p2 = await count();
    assert.equal(p2.tickets, p0.tickets); assert.equal(p2.ticketsActive, p0.ticketsActive + 1);
    await call('POST', '/api/social/report', { token: A, body: { targetUid: 'bobbyuid0', reason: 'Spam' } });
    assert.equal((await count()).reports, p0.reports + 1);
    const open = await adm('GET', '/api/admin/reports?status=open');
    const resolve = (action, extra) => adm('POST', `/api/admin/reports/${open.reports[0].id}/resolve`, { action, ...extra });
    const res = await resolve('dismiss');
    assert.equal(res.ok, true, res.message);
    assert.equal((await resolve('mute')).error, 'CONFLICT', 'kapatılmış şikâyetten ikinci yaptırım çıkmamalı');
    assert.equal((await count()).reports, p0.reports);
    const done = await adm('GET', '/api/admin/reports?status=resolved');
    assert.equal(done.reports[0].action, 'dismiss'); assert.equal(done.reports[0].resolvedBy.email, 'admin1@dev.local');
  });

  await step('admin: olmayan oyuncu, talep, şikâyet ve duyuru 404 döner', async () => {
    const tries = [['POST', '/api/admin/users/yokuid0/mute', { minutes: 5 }], ['POST', '/api/admin/users/yokuid0/revoke'], ['POST', '/api/admin/users/yokuid0/verify-email'], ['POST', '/api/admin/users/yokuid0/ban', { banned: true }],
      ['POST', '/api/admin/users/yokuid0/notify', { title: 'Merhaba', body: 'Deneme' }], ['POST', '/api/admin/users/yokuid0/balance', { mode: 'set', amount: 5, note: 'x' }], ['PATCH', '/api/admin/users/yokuid0', { fullName: 'X' }], ['GET', '/api/admin/users/yokuid0'],
      ['GET', '/api/admin/support/yok1'], ['POST', '/api/admin/reports/yok1/resolve', { action: 'dismiss' }], ['POST', '/api/admin/broadcasts/yok1/active', { active: false }],
      ['PATCH', '/api/admin/promos/a%2Fb', { active: false }], ['GET', '/api/admin/support/a%2Fb'], ['DELETE', '/api/admin/chat/a%2Fb'], ['POST', '/api/admin/tables/chess/yok1/close']];
    for (const [m, path, body] of tries) { const r = await adm(m, path, body); assert.equal(r.status, 404, `${m} ${path} → ${r.status} ${r.message}`); }
  });

  await step('admin: şikâyetten yaptırım yalnızca şikâyet edilen oyuncuya uygulanır', async () => {
    await call('POST', '/api/social/report', { token: A, body: { targetUid: 'bobbyuid0', reason: 'Hakaret' } });
    const [rep] = (await adm('GET', '/api/admin/reports?status=open')).reports;
    const r = await adm('POST', `/api/admin/reports/${rep.id}/resolve`, { action: 'mute', minutes: 90, target: 'aliceuid0' });
    assert.equal(r.ok, true, r.message);
    const muted = (await adm('GET', '/api/admin/users?filter=muted')).users.map((u) => u.uid);
    assert.deepEqual(muted, ['bobbyuid0']);
    assert.equal((await adm('GET', '/api/admin/reports?status=resolved')).reports.find((x) => x.id === rep.id).note, '90 dakika');
    await adm('POST', '/api/admin/users/bobbyuid0/mute', { minutes: 0 });
  });

  await step('admin: devam eden ya da biçimi bozuk hafta dağıtılamaz', async () => {
    const { weekKey } = await adm('GET', '/api/admin/weekly');
    const send = async (key) => (await adm('POST', '/api/admin/weekly/distribute', { weekKey: key })).status;
    assert.deepEqual([await send(weekKey), await send('2099-W10'), await send('gecen'), await send('')], [409, 409, 400, 400]);
  });

  await step('admin: geçersiz ayar anlaşılır mesajla reddedilir, kayıtlı ayar değişmez', async () => {
    const bad = [
      [{ games: { crash: { minBet: 900, maxBet: 100 } } }, /düşük bahis/i],
      [{ home: { announcement: { enabled: true, text: ' ' } } }, /metni boş/],
      [{ home: { announcement: { enabled: true, text: 'Deneme', link: 'javascript:alert(1)' } } }, /bağlantısı/],
      [{ wheel: { segments: [{ amount: 100, weight: 1 }] } }, /en az 4 dilim/]
    ];
    const before = JSON.stringify((await adm('GET', '/api/admin/config')).config);
    for (const [patch, text] of bad) { const r = await adm('PATCH', '/api/admin/config', { patch }); assert.equal(r.status, 400); assert.match(r.message, text); }
    assert.equal(JSON.stringify((await adm('GET', '/api/admin/config')).config), before);
  });

  await step('admin: oyuncu süzgeçleri (yasaklı, susturulmuş, doğrulanmamış)', async () => {
    await adm('POST', '/api/admin/users/bobbyuid0/mute', { minutes: 30 });
    await adm('POST', '/api/admin/users/caroluid0/ban', { banned: true, reason: 'x' });
    const uids = async (f) => (await adm('GET', `/api/admin/users?filter=${f}`)).users.map((u) => u.uid);
    assert.deepEqual(await uids('muted'), ['bobbyuid0']); assert.deepEqual(await uids('banned'), ['caroluid0']); assert.deepEqual(await uids('unverified'), ['caroluid0']);
    await adm('POST', '/api/admin/users/bobbyuid0/mute', { minutes: 0 }); await adm('POST', '/api/admin/users/caroluid0/ban', { banned: false });
    assert.deepEqual(await uids('banned'), []);
  });

  await step('admin: hesap hareketleri sayfalanırken aynı andaki kayıt atlanmaz', async () => {
    await Promise.all(Array.from({ length: 24 }, (_, i) => adm('POST', '/api/admin/users/aliceuid0/balance', { mode: 'add', amount: 1 + i, note: `sayfa ${i}` })));
    const all = (await adm('GET', '/api/admin/ledger?limit=300')).entries.map((e) => e.id);
    const seen = new Set(); let before = 0;
    for (let i = 0; i < 40; i += 1) {
      const r = await adm('GET', `/api/admin/ledger?limit=10${before ? `&before=${before}` : ''}`);
      const fresh = r.entries.filter((e) => !seen.has(e.id)); fresh.forEach((e) => seen.add(e.id));
      if (!r.more || !fresh.length) break;
      before = r.entries[r.entries.length - 1].at;
    }
    assert.equal(seen.size, all.length);
  });

  await step('admin: bakım ayarı varsayılana dönünce bütün anahtarlar kapanır', async () => {
    await adm('PATCH', '/api/admin/config', { patch: { maintenance: { games: { crash: true, chess: true } } } });
    const r = await adm('POST', '/api/admin/config/reset', { section: 'maintenance' });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual([r.config.maintenance.site, ...Object.values(r.config.maintenance.games)], [false, false, false, false]);
  });

  await step('admin: canlı yönetim odası yalnızca geçerli oturumla açılır, çıkışta kapanır', async () => {
    const s = await connect(ADM, 'admin');
    assert.equal((await emit(s, 'admin:join', { session: 'sahte' })).ok, false);
    assert.equal((await emit(s, 'admin:join', { session })).ok, true);
    const event = next(s, 'admin:event', (e) => e.type === 'ticket');
    await call('POST', '/api/support/tickets', { token: B, body: { category: 'Hesap', subject: 'Canlı bildirim', message: 'Panele anında düşmeli.' } });
    assert.equal((await event).subject, 'Canlı bildirim');
    const player = await connect(A);
    assert.equal((await emit(player, 'admin:join', { session })).ok, false, 'oyuncu yönetici oturumunu kullanamaz');
    player.close();
    s.once('admin:ended', (d) => { s.ended = d; });
    adminSocket = s;
  });

  await step('admin: duyuru yayınla ve kapat', async () => {
    const b = await adm('POST', '/api/admin/broadcasts', { title: 'Bakım duyurusu', body: 'Yarın 03:00\'te kısa bakım.' });
    assert.equal(b.ok, true, b.message);
    const l = await adm('GET', '/api/admin/broadcasts');
    assert.ok(l.broadcasts.some((x) => x.title === 'Bakım duyurusu'));
    const off = await adm('POST', `/api/admin/broadcasts/${b.broadcast.id}/active`, { active: false });
    assert.equal(off.ok, true);
  });

  await step('admin: bakım modu ve oyun kapatma', async () => {
    const r = await adm('PATCH', '/api/admin/config', { patch: { maintenance: { games: { pisti: true }, message: 'Pişti güncelleniyor' } } });
    assert.equal(r.ok, true); assert.equal(r.config.maintenance.games.pisti, true);
    const pub = await call('GET', '/api/public/config');
    assert.equal(pub.config.maintenance.games.pisti, true);
    await adm('PATCH', '/api/admin/config', { patch: { maintenance: { games: { pisti: false } } } });
  });

  await step('admin: hesap silme ad onayı ister; arkadaşlıklar kalkar, ad yeniden alınabilir', async () => {
    const gone = devToken('silinecek');
    await call('POST', '/api/me/bootstrap', { token: gone, body: { username: 'Silinecek' } });
    await call('POST', '/api/social/friends/request', { token: A, body: { uid: 'silinecekuid0' } });
    await call('POST', '/api/social/friends/respond', { token: gone, body: { uid: 'aliceuid0', accept: true } });
    const friends = async () => (await call('GET', '/api/social/friends', { token: A })).friends.length;
    assert.equal(await friends(), 1);
    assert.equal((await adm('DELETE', '/api/admin/users/silinecekuid0', { confirm: 'yanlis' })).ok, false);
    const r = await adm('DELETE', '/api/admin/users/silinecekuid0', { confirm: 'Silinecek' });
    assert.equal(r.ok, true, r.message);
    assert.equal(await friends(), 0);
    assert.equal((await call('GET', '/api/auth/username-available?name=Silinecek')).available, true);
    assert.equal((await adm('GET', '/api/admin/users/silinecekuid0')).status, 404);
  });

  await step('admin: denetim kaydı işlemleri içerir, çıkış oturumu kapatır', async () => {
    await wait(100);
    const a = await adm('GET', '/api/admin/audit?limit=200');
    assert.equal(a.ok, true);
    const actions = new Set(a.entries.map((e) => e.action));
    for (const x of ['admin.login.success', 'config.update', 'user.balance.set', 'user.ban', 'promo.create']) assert.ok(actions.has(x), `${x} kaydı yok`);
    const sys = await adm('GET', '/api/admin/system');
    assert.match(sys.runtime.at(-1).message, /hatalı şifre: admin1@dev\.local/); assert.equal(sys.sessions.length, 1);
    const out = await adm('POST', '/api/admin/auth/logout');
    assert.equal(out.ok, true);
    const after = await adm('GET', '/api/admin/dashboard');
    assert.equal(after.ok, false);
    await wait(100);
    assert.ok(adminSocket?.ended, 'panelden çıkınca canlı yönetim verisi de kesilmeli');
    adminSocket.close();
  });
}

module.exports = { run };
