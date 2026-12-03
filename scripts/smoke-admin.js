'use strict';
/* Yönetim paneli API testleri (smoke-test.js tarafından çağrılır). */
const assert = require('assert');

async function run({ call, step, tokens, wait }) {
  const { ADM, A, B, C } = tokens;
  let session = null;
  const adm = (method, path, body) => call(method, path, { token: ADM, admin: session, body });

  await step('admin: oturum başlığı olmadan yönetim API\'si kapalı', async () => {
    const r = await call('GET', '/api/admin/dashboard', { token: ADM });
    assert.equal(r.ok, false); assert.equal(r.error, 'AUTH_INVALID');
    const u = await call('GET', '/api/admin/dashboard', { token: A, admin: 'sahte' });
    assert.equal(u.ok, false); assert.equal(u.error, 'FORBIDDEN');
  });

  await step('admin: 3 adımlı giriş (kimlik → şifre → PIN), hatalı şifre sayılır', async () => {
    const s = await call('POST', '/api/admin/auth/start', { token: ADM });
    assert.equal(s.ok, true, s.message); assert.equal(s.next, 'password');
    const bad = await call('POST', '/api/admin/auth/password', { token: ADM, body: { ticket: s.ticket, password: 'yanlis' } });
    assert.equal(bad.ok, false); assert.match(bad.message, /Kalan deneme/);
    const pin = await call('POST', '/api/admin/auth/password', { token: ADM, body: { ticket: s.ticket, password: 'dev-admin' } });
    assert.equal(pin.ok, true, pin.message); assert.equal(pin.next, 'pin');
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
    assert.ok(r.crash && r.bots && r.tables && r.server);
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
    const l = await adm('GET', '/api/admin/ledger?uid=aliceuid0&limit=20');
    assert.ok(l.entries.some((e) => e.reason === 'admin_credit') && l.entries.some((e) => e.reason === 'admin_set'));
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
    const g = await call('POST', '/api/social/global', { token: B, body: { text: 'merhaba' } });
    assert.equal(g.ok, false);
    await adm('POST', '/api/admin/users/bobbyuid0/mute', { minutes: 0 });
    const n = await adm('POST', '/api/admin/users/bobbyuid0/notify', { title: 'Merhaba', body: 'Test bildirimi' });
    assert.equal(n.ok, true);
    const list = await call('GET', '/api/me/notifications', { token: B });
    assert.ok((list.items || list.notifications || []).some((x) => x.title === 'Merhaba'));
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
    assert.equal(rep.ok, true, rep.message); assert.equal(rep.ticket.status, 'answered');
    const cl = await adm('POST', `/api/admin/support/${ticket.id}/status`, { status: 'closed' });
    assert.equal(cl.ticket.status, 'closed');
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
    const r = await adm('POST', '/api/admin/maintenance', { games: { pisti: true }, message: 'Pişti güncelleniyor' });
    assert.equal(r.ok, true); assert.equal(r.maintenance.games.pisti, true);
    const pub = await call('GET', '/api/public/config');
    assert.equal(pub.config.maintenance.games.pisti, true);
    await adm('POST', '/api/admin/maintenance', { games: { pisti: false } });
  });

  await step('admin: hesap silme kullanıcı adı onayı ister', async () => {
    const r = await adm('DELETE', '/api/admin/users/caroluid0', { confirm: 'yanlis' });
    assert.equal(r.ok, false);
  });

  await step('admin: denetim kaydı işlemleri içerir, çıkış oturumu kapatır', async () => {
    await wait(100);
    const a = await adm('GET', '/api/admin/audit?limit=200');
    assert.equal(a.ok, true);
    const actions = new Set(a.entries.map((e) => e.action));
    for (const x of ['admin.login.success', 'config.update', 'user.balance.set', 'user.ban', 'promo.create']) assert.ok(actions.has(x), `${x} kaydı yok`);
    const out = await adm('POST', '/api/admin/auth/logout');
    assert.equal(out.ok, true);
    const after = await adm('GET', '/api/admin/dashboard');
    assert.equal(after.ok, false);
  });
}

module.exports = { run };
