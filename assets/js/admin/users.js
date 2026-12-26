/* Yönetim: oyuncu listesi ve oyuncu ayrıntısı (bakiye, seviye, yaptırımlar, profil, oyunlar, hareketler). */
import { h, icon, fmtNum, replace, debounce } from '../core/dom.js?v=7';
import { api } from '../core/api.js?v=7';
import { toast, avatar, openModal } from '../core/ui.js?v=7';
import { page, card, grid, stat, table, chip, empty, playerCell, mc, mult, when, ago, run, action, field, switchRow, csvButton, stamp } from './kit.js?v=7';
import { signed, ledgerNote } from './economy.js?v=7';

const SORTS = [['recent', 'Yeni kayıt'], ['active', 'Son görülen'], ['balance', 'Bakiye'], ['level', 'Seviye']];
const FILTERS = [['', 'Tümü'], ['online', 'Çevrimiçi'], ['banned', 'Yasaklı'], ['muted', 'Susturulmuş'], ['unverified', 'Doğrulanmamış']];
const STEP = 60; const MOST = 500;
const GAME = { crash: ['Crash', 'rocket'], chess: ['Satranç', 'chess-knight'], pisti: ['Pişti', 'suit-spade'] };

function statusChips(u) {
  const out = [u.online && chip('Çevrimiçi', 'good'), u.banned && chip('Yasaklı', 'bad'), u.muted && chip('Susturuldu', 'warn'), !u.emailVerified && chip('E-posta doğrulanmadı')].filter(Boolean);
  return h('span', { class: 'ad-chips' }, out.length ? out : chip('Sorunsuz'));
}

/* ------------------------------ Liste ------------------------------ */
export async function renderUsers(ctx) {
  const view = { q: '', sort: 'recent', filter: '' };
  try { Object.assign(view, JSON.parse(sessionStorage.getItem('pm_admin_users') || '{}')); } catch (_) { /* yoksay */ }
  let limit = STEP; let users = []; let seq = 0;
  const results = h('div', { class: 'ad-results' });
  const foot = h('div', { class: 'ad-row is-center' });
  const more = action('Daha fazla göster', { icon: 'chevron-down', call: () => { limit = Math.min(MOST, limit + STEP * 2); return load(); } });

  async function load() {
    try { sessionStorage.setItem('pm_admin_users', JSON.stringify(view)); } catch (_) { /* yoksay */ }
    const mine = ++seq;
    results.classList.add('is-busy');
    try {
      const r = await api.get(`/api/admin/users?${new URLSearchParams({ ...view, limit: String(limit) })}`);
      if (mine !== seq || !ctx.alive()) return;
      users = r.users || [];
      replace(results, table([
        { label: 'Oyuncu', render: (u) => playerCell(u, { size: 36, sub: u.email || u.uid, online: u.online }) },
        { label: 'Bakiye', num: true, render: (u) => mc(u.balance) },
        { label: 'Seviye', num: true, render: (u) => h('span', { class: 'ad-lvl' }, String(u.level), h('small', {}, u.tier)) },
        { label: 'Durum', render: statusChips },
        { label: 'Kayıt', render: (u) => when(u.createdAt) },
        { label: 'Son görülme', render: (u) => (u.online ? 'Şu an' : ago(u.lastSeenAt)) }
      ], users, { empty: view.q ? 'Aramaya uyan oyuncu yok. UID, tam e-posta ya da kullanıcı adının başını yaz.' : 'Bu süzgeçte oyuncu yok.', emptyIcon: 'users', onRow: (u) => { location.hash = `#/users/${encodeURIComponent(u.uid)}`; } }));
      replace(foot, h('span', { class: 'ad-hint' }, `${fmtNum(users.length)} oyuncu listelendi`), users.length >= limit && limit < MOST ? more : null);
    } catch (error) {
      if (mine === seq) replace(results, empty(error.message, 'triangle-alert'));
    } finally { if (mine === seq) results.classList.remove('is-busy'); }
  }
  const again = () => { limit = STEP; return load(); };
  const search = h('input', { class: 'input ad-search', type: 'search', placeholder: 'Kullanıcı adı, tam e-posta ya da UID', value: view.q, 'aria-label': 'Oyuncu ara', autocomplete: 'off' });
  search.addEventListener('input', debounce(() => { view.q = search.value.trim(); again(); }, 300));
  const sort = h('select', { class: 'input ad-input', 'aria-label': 'Sıralama' }, SORTS.map(([v, l]) => h('option', { value: v, selected: v === view.sort }, l)));
  sort.addEventListener('change', () => { view.sort = sort.value; again(); });
  const tabs = h('div', { class: 'ad-tabs', role: 'tablist', 'aria-label': 'Süzgeç' }, FILTERS.map(([v, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(v === view.filter), on: { click: (e) => {
    view.filter = v;
    tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b === e.currentTarget)));
    again();
  } } }, l)));
  await load();
  ctx.onRefresh(load);
  return page('Kullanıcılar', { text: 'Bir oyuncuya dokunarak bakiye, seviye, yaptırım ve profil işlemlerini yap.', actions: csvButton('oyuncular', [
    { label: 'UID', value: (u) => u.uid }, { label: 'Kullanıcı adı', value: (u) => u.username || '' }, { label: 'E-posta', value: (u) => u.email || '' }, { label: 'Bakiye (MC)', value: (u) => Number(u.balance) || 0 }, { label: 'Seviye', value: (u) => Number(u.level) || 1 }, { label: 'Toplam harcama (MC)', value: (u) => Number(u.totalWagered) || 0 },
    { label: 'E-posta doğrulandı', value: (u) => (u.emailVerified ? 'evet' : 'hayır') }, { label: 'Yasaklı', value: (u) => (u.banned ? 'evet' : 'hayır') }, { label: 'Susturuldu', value: (u) => (u.muted ? 'evet' : 'hayır') }, { label: 'Kayıt', value: (u) => stamp(u.createdAt) }, { label: 'Son görülme', value: (u) => (u.online ? 'çevrimiçi' : stamp(u.lastSeenAt)) }
  ], () => users) },
  card('', h('div', { class: 'ad-stack' }, h('div', { class: 'ad-toolbar' }, search, sort), tabs, results, foot)));
}

/* ------------------------------ Ayrıntı ------------------------------ */
const input = (attrs) => h('input', { class: 'input ad-input', type: 'text', ...attrs });
const pick = (label, options, value) => h('select', { class: 'input ad-input', 'aria-label': label }, options.map(([v, l]) => h('option', { value: String(v), selected: String(v) === String(value) }, l)));
const OUTCOME = { win: ['Kazandı', 'good'], loss: ['Kaybetti', 'bad'], draw: ['Berabere', ''], refund: ['İade', 'warn'] };
/** Açık sekme: işlem sonrası yenilemede korunur, başka oyuncuya geçince başa döner. */
const seen = { uid: '', tab: 'account' };

export async function renderUser(ctx) {
  const uid = ctx.arg;
  const base = `/api/admin/users/${encodeURIComponent(uid)}`;
  let d;
  try { d = await api.get(base); } catch (error) {
    if (error.status !== 404 && error.status !== 400) throw error;
    return page('Oyuncu bulunamadı', { text: 'Hesap silinmiş ya da bağlantı hatalı olabilir.', actions: h('a', { class: 'btn btn-line btn-sm', href: '#/users' }, icon('chevron-left'), 'Kullanıcılar') },
      card('', empty('Bu UID ile kayıtlı oyuncu yok. Kullanıcılar bölümünden arayabilirsin.', 'user-x')));
  }
  const s = d.summary; const p = d.profile; const st = d.status;
  const name = s.username || 'Oyuncu';
  const reload = () => ctx.refresh();
  /** Oyuncuya işlem düğmesi: başarılı olunca ayrıntı sessizce tazelenir. */
  const act = (label, path, { body = () => ({}), method = 'post', ...opts } = {}) => action(label, { sm: false, ...opts, call: () => api[method](`${base}${path}`, body()), after: reload });

  /* Hesap */
  const mode = pick('İşlem', [['add', 'Ekle'], ['remove', 'Düş'], ['set', 'Bakiyeyi ayarla']], 'add');
  const amount = input({ type: 'number', min: '0', step: '1', inputmode: 'numeric', placeholder: 'Tutar', 'aria-label': 'Tutar (MC)' });
  const note = input({ maxlength: '160', placeholder: 'Zorunlu, oyuncu bildiriminde görünür' });
  const notify = h('input', { type: 'checkbox', checked: true });
  const after = h('p', { class: 'ad-hint' });
  const nextBalance = () => { const n = Math.trunc(Number(amount.value) || 0); return mode.value === 'set' ? n : mode.value === 'add' ? s.balance + n : s.balance - n; };
  const paintAfter = () => { const n = nextBalance(); after.textContent = amount.value === '' ? `Şu anki bakiye ${mc(s.balance)}` : n < 0 ? 'Bakiye sıfırın altına düşemez.' : `İşlemden sonra bakiye ${mc(n)} olur.`; after.classList.toggle('is-neg', n < 0); };
  amount.addEventListener('input', paintAfter); mode.addEventListener('change', paintAfter); paintAfter();
  const balance = action('Bakiyeyi güncelle', { icon: 'coins', variant: 'btn-gold', sm: false, ok: 'Bakiye güncellendi',
    confirm: () => {
      const n = Math.trunc(Number(amount.value));
      const problem = amount.value === '' || !Number.isFinite(n) || n < 0 || (mode.value !== 'set' && n < 1) ? ['Geçerli bir tutar yaz', amount] : nextBalance() < 0 ? ['Bakiye sıfırın altına düşemez', amount] : !note.value.trim() ? ['Açıklama zorunlu', note] : null;
      if (problem) { toast({ title: problem[0], tone: 'error' }); problem[1].focus(); return false; }
      const verb = mode.value === 'add' ? `${mc(n)} eklenecek` : mode.value === 'remove' ? `${mc(n)} düşülecek` : `bakiye ${mc(n)} olarak ayarlanacak`;
      return { title: 'Bakiye işlemi', body: `${name} hesabına ${verb}. İşlem hesap hareketlerine ve denetim kaydına yazılır.`, confirmText: 'Onayla' };
    },
    call: () => api.post(`${base}/balance`, { mode: mode.value, amount: Math.trunc(Number(amount.value)), note: note.value.trim(), notify: notify.checked }), after: reload });
  const lvl = input({ type: 'number', min: '1', max: String(p.progress.maxLevel), step: '1', value: String(p.level), 'aria-label': 'Yeni seviye' });

  const nTitle = input({ maxlength: '90', placeholder: 'Örn. Hediyen hazır' });
  const nBody = h('textarea', { class: 'input ad-input', rows: '3', maxlength: '400', placeholder: 'Mesajını yaz' });
  const account = () => h('div', { class: 'ad-grid ad-grid-2' },
    card('Bakiye', h('div', { class: 'ad-stack' },
      h('div', { class: 'ad-row' }, mode, amount), after,
      field('Açıklama', note), switchRow(notify, 'Oyuncuya bildirim gönder'), h('div', { class: 'ad-row' }, balance)), { tone: 'weekly', icon: 'coins' }),
    card('Seviye', h('div', { class: 'ad-stack' },
      h('div', { class: 'meter', role: 'img', 'aria-label': `Sonraki seviyeye ilerleme yüzde ${Math.round(p.progress.progressPct)}` }, h('span', { style: { '--pct': `${p.progress.progressPct}%` } })),
      h('p', { class: 'ad-hint' }, p.progress.isMax ? `En yüksek seviyede. Toplam harcama ${mc(p.totalWagered)}.` : `Sonraki seviyeye ${mc(p.progress.remainingForNext)} harcama kaldı. Toplam harcama ${mc(p.totalWagered)}.`),
      h('div', { class: 'ad-row' }, lvl, act('Seviyeyi ayarla', '/level', { ok: 'Seviye ayarlandı', body: () => ({ level: Number(lvl.value) }), confirm: () => {
        const n = Number(lvl.value);
        if (!Number.isInteger(n) || n < 1 || n > p.progress.maxLevel) { toast({ title: `Seviye 1 ile ${p.progress.maxLevel} arasında olmalı`, tone: 'error' }); lvl.focus(); return false; }
        return { title: `Seviye ${n} yapılsın mı?`, body: `${name} oyuncusunun toplam harcaması ${n}. seviyenin başlangıç eşiğine çekilir.`, confirmText: 'Ayarla' };
      } })),
      h('p', { class: 'ad-hint' }, 'Seviye toplam harcamadan hesaplandığı için bu işlem harcama toplamını da değiştirir.')), { tone: 'level', icon: 'trophy' }),
    card('Bildirim gönder', h('div', { class: 'ad-stack' }, field('Başlık', nTitle), field('Mesaj', nBody),
      h('div', { class: 'ad-row' }, action('Gönder', { icon: 'send', sm: false, ok: 'Bildirim gönderildi', confirm: () => { if (nTitle.value.trim() && nBody.value.trim()) return null; toast({ title: 'Başlık ve mesaj zorunlu', tone: 'error' }); (nTitle.value.trim() ? nBody : nTitle).focus(); return false; }, call: () => api.post(`${base}/notify`, { title: nTitle.value, body: nBody.value }), after: () => { nTitle.value = ''; nBody.value = ''; } }))), { tone: 'crash', icon: 'bell' }),
    card('Giriş bilgisi', h('dl', { class: 'ad-facts' }, [
      ['Kayıt', when(s.createdAt)], ['Son giriş', d.auth ? when(d.auth.lastSignInAt) : '—'],
      ['Giriş yöntemi', (d.auth?.providers || []).map((x) => ({ password: 'E-posta ve şifre', 'google.com': 'Google' })[x] || x).join(', ') || 'E-posta ve şifre'],
      ['E-posta', s.emailVerified ? 'Doğrulandı' : 'Doğrulanmadı'], ['Kayıt ödülü', p.rewards.signup.claimed ? `Alındı, ${when(p.rewards.signup.at)}` : 'Alınmadı'], ['Doğrulama ödülü', p.rewards.emailVerify.claimed ? `Alındı, ${when(p.rewards.emailVerify.at)}` : 'Alınmadı'],
      ['Oturumlar', st.sessionsRevokedAt ? `${when(st.sessionsRevokedAt)} tarihinde kapatıldı` : 'Kapatılmadı']
    ].map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))), { tone: 'support', icon: 'key-round' }));

  /* Yaptırımlar */
  const banReason = input({ maxlength: '200', placeholder: 'Oyuncuya gösterilir', value: st.banReason || '' });
  const banTime = pick('Yasak süresi', [[24, '24 saat'], [72, '3 gün'], [168, '7 gün'], [720, '30 gün'], [0, 'Süresiz']], 168);
  const muteReason = input({ maxlength: '200', placeholder: 'Oyuncuya gösterilir' });
  const muteTime = pick('Susturma süresi', [[15, '15 dakika'], [60, '1 saat'], [1440, '24 saat'], [10080, '7 gün']], 60);
  const sanctions = () => h('div', { class: 'ad-grid ad-grid-2' },
    card('Yasak', h('div', { class: 'ad-stack' }, st.banned
      ? [h('div', { class: 'ad-alert is-bad' }, icon('ban'), `Yasaklı, ${st.banUntil ? `bitiş ${when(st.banUntil)}` : 'süresiz'}.${st.banReason ? ` Sebep: ${st.banReason}` : ''}`), h('div', { class: 'ad-row' }, act('Yasağı kaldır', '/ban', { icon: 'undo-2', body: () => ({ banned: false }), ok: 'Yasak kaldırıldı' }))]
      : [field('Sebep', banReason), field('Süre', banTime), h('div', { class: 'ad-row' }, act('Hesabı yasakla', '/ban', { icon: 'ban', variant: 'btn-danger', body: () => ({ banned: true, reason: banReason.value, hours: Number(banTime.value) }), ok: 'Hesap yasaklandı', confirm: () => ({ title: 'Hesap yasaklansın mı?', body: `${name} hesabının oturumları kapatılır ve ${Number(banTime.value) ? `${banTime.selectedOptions[0].textContent} boyunca` : 'yasak kaldırılana kadar'} siteye giremez.`, confirmText: 'Yasakla', danger: true }) }))]), { tone: 'crash', icon: 'ban' }),
    card('Sohbet', h('div', { class: 'ad-stack' },
      st.mutedUntil > Date.now() ? h('div', { class: 'ad-alert is-warn' }, icon('message-square-off'), `Susturuldu, bitiş ${when(st.mutedUntil)}.${st.muteReason ? ` Sebep: ${st.muteReason}` : ''}`) : null,
      field('Sebep', muteReason), field('Süre', muteTime),
      h('div', { class: 'ad-row' }, act(st.mutedUntil > Date.now() ? 'Süreyi değiştir' : 'Sustur', '/mute', { icon: 'message-square-off', body: () => ({ minutes: Number(muteTime.value), reason: muteReason.value }), ok: 'Oyuncu susturuldu' }),
        st.mutedUntil > Date.now() ? act('Susturmayı kaldır', '/mute', { variant: 'btn-ghost', body: () => ({ minutes: 0 }), ok: 'Susturma kaldırıldı' }) : null)), { tone: 'promo', icon: 'message-square-off' }),
    card('Bağlantı ve oturum', h('div', { class: 'ad-stack' }, h('p', { class: 'ad-hint' }, 'Bağlantıyı kesmek oyuncuyu canlı oyundan düşürür, sayfası kendiliğinden yeniden bağlanır. Oturumları kapatmak bütün cihazlardan çıkış yaptırır.'),
      h('div', { class: 'ad-row' },
        action('Bağlantıyı kes', { icon: 'unplug', sm: false, call: () => api.post(`/api/admin/kick/${encodeURIComponent(uid)}`), ok: 'Bağlantı kesildi', after: reload }),
        act('Oturumları kapat', '/revoke', { icon: 'log-out', ok: 'Oturumlar kapatıldı', confirm: { title: 'Bütün oturumlar kapatılsın mı?', body: `${name} bütün cihazlardan çıkış yapar ve yeniden giriş yapması gerekir.`, confirmText: 'Oturumları kapat' } }))), { tone: 'support', icon: 'log-out' }),
    card('Hesabı sil', h('div', { class: 'ad-stack' }, h('p', { class: 'ad-hint' }, 'Profil, kullanıcı adı ve giriş bilgisi kalıcı olarak kaldırılır. Hesap hareketleri denetim için saklanır.'),
      h('div', { class: 'ad-row' }, h('button', { class: 'btn btn-danger', type: 'button', on: { click: () => deleteUser(base, s) } }, icon('trash-2'), 'Kalıcı olarak sil'))), { cls: 'is-danger', tone: 'crash', icon: 'triangle-alert' }));

  /* Profil */
  const uname = input({ maxlength: '16', value: s.username, autocomplete: 'off' });
  const fullName = input({ maxlength: '60', value: p.fullName || '', autocomplete: 'off' });
  const profile = () => h('div', { class: 'ad-grid ad-grid-2' },
    card('Kimlik', h('div', { class: 'ad-stack' },
      field('Kullanıcı adı', uname, `Oyuncu ${d.usernameChanges}/3 değişiklik hakkını kullandı. Yönetici değişikliği hak düşürmez.`), field('Ad soyad', fullName),
      h('div', { class: 'ad-row' }, act('Profili kaydet', '', { method: 'patch', icon: 'check', variant: 'btn-gold', body: () => ({ username: uname.value.trim(), fullName: fullName.value }), ok: 'Profil güncellendi' }),
        d.usernameChanges ? act('Hakkı sıfırla', '', { method: 'patch', variant: 'btn-ghost', body: () => ({ resetUsernameChanges: true }), ok: 'Ad değiştirme hakkı sıfırlandı' }) : null)), { tone: 'social', icon: 'user-cog' }),
    card('Görünüm ve doğrulama', h('div', { class: 'ad-stack' },
      h('div', { class: 'ad-row' }, avatar({ avatar: s.avatar, frame: s.frame, size: 64 }), h('button', { class: 'btn btn-line', type: 'button', on: { click: () => pickAvatar(base, s.avatar, reload) } }, icon('palette'), 'Avatarı değiştir')),
      s.emailVerified ? h('div', { class: 'ad-alert is-good' }, icon('mail-check'), 'E-posta adresi doğrulanmış.')
        : [h('div', { class: 'ad-alert is-warn' }, icon('mail-warning'), 'E-posta adresi doğrulanmamış.'), h('div', { class: 'ad-row' }, act('Elle doğrula ve ödülü ver', '/verify-email', { icon: 'mail-check', ok: 'E-posta doğrulandı', confirm: { title: 'E-posta elle doğrulansın mı?', body: `${s.email || 'Adres'} doğrulanmış sayılır ve doğrulama ödülü hesaba eklenir.`, confirmText: 'Doğrula' } }))]), { tone: 'wheel', icon: 'badge-check' }));

  /* Oyunlar */
  const stats = p.statsDetail || {};
  const games = () => h('div', { class: 'ad-stack is-loose' },
    d.openStakes.length ? h('div', { class: 'ad-alert is-warn' }, icon('hourglass'), `Açık bahis: ${d.openStakes.map((o) => `${GAME[o.game]?.[0] || o.game} ${mc(o.amount)}`).join(', ')}`) : null,
    grid(3, Object.entries(GAME).map(([g, [label, ic]]) => {
      const x = stats[g] || {}; const played = Number(x.played) || 0; const net = (Number(x.won) || 0) - (Number(x.wagered) || 0);
      return card(label, h('dl', { class: 'ad-facts' }, [
        ['Oynanan', fmtNum(played)], ['Kazanılan', `${fmtNum(x.wins || 0)}${played ? ` (%${Math.round(((x.wins || 0) / played) * 100)})` : ''}`],
        ['Toplam bahis', mc(x.wagered)], g === 'crash' ? ['En yüksek çıkış', x.best ? mult(x.best) : '—'] : ['Berabere', fmtNum(x.draws || 0)],
        ['Net', played ? signed(net) : '—']
      ].map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))), { tone: g, icon: ic });
    })),
    card('Son oyunlar', table([
      { label: 'Tarih', render: (r) => when(r.at) },
      { label: 'Oyun', render: (r) => h('span', { class: 'ad-act', data: { tone: r.game } }, h('i'), GAME[r.game]?.[0] || r.game) },
      { label: 'Sonuç', render: (r) => chip(...(OUTCOME[r.outcome] || [r.outcome])) },
      { label: 'Bahis', num: true, render: (r) => mc(r.amount) },
      { label: 'Ödeme', num: true, render: (r) => (r.payout ? h('span', { class: 'is-pos' }, mc(r.payout)) : '—') },
      { label: 'Ayrıntı', wide: true, render: (r) => [r.multiplier && r.game === 'crash' ? mult(r.multiplier) : '', r.opponent ? `Rakip: ${r.opponent}` : '', r.note || ''].filter(Boolean).join(', ') || '—' }
    ], p.recentGames, { empty: 'Henüz oyun oynamadı.', emptyIcon: 'gamepad-2' }), { tone: 'wheel', icon: 'history', sub: 'Son 20 sonuç' }));

  /* Hareketler ve talepler */
  const history = () => h('div', { class: 'ad-stack is-loose' },
    card('Hesap hareketleri', table([
      { label: 'Tarih', render: (r) => when(r.at) }, { label: 'İşlem', render: (r) => r.label || r.reason }, { label: 'Tutar', num: true, render: (r) => signed(r.delta) }, { label: 'Yeni bakiye', num: true, render: (r) => mc(r.balanceAfter) },
      { label: 'Not', wide: true, render: (r) => h('span', { class: 'ad-clip' }, ledgerNote(r) || '—') }
    ], d.ledger, { empty: 'Hareket yok.', emptyIcon: 'wallet', cls: 'is-scroll' }), { tone: 'pisti', icon: 'wallet', sub: 'Son 60 hareket. Oyun bahisleri istatistiklerde yer alır.', actions: csvButton(() => `hareketler-${(s.username || uid).toLowerCase()}`, [
      { label: 'Tarih', value: (r) => stamp(r.at) }, { label: 'İşlem', value: (r) => r.label || r.reason }, { label: 'Kod', value: (r) => r.reason }, { label: 'Tutar (MC)', value: (r) => Number(r.delta) || 0 }, { label: 'Yeni bakiye (MC)', value: (r) => Number(r.balanceAfter) || 0 }, { label: 'Not', value: ledgerNote }
    ], () => d.ledger) }),
    card('Destek talepleri', table([
      { label: 'Konu', render: (t) => h('a', { class: 'ad-link', href: `#/support/${encodeURIComponent(t.id)}` }, t.subject) },
      { label: 'Durum', render: (t) => chip(...({ open: ['Yanıt bekliyor', 'warn'], answered: ['Yanıtlandı', 'good'], closed: ['Kapalı'] }[t.status] || [t.status])) },
      { label: 'Güncelleme', render: (t) => when(t.updatedAt) }
    ], d.tickets, { empty: 'Destek talebi yok.', emptyIcon: 'headset' }), { tone: 'support', icon: 'headset' }));

  /* Sekmeler */
  const TABS = [['account', 'Hesap', 'user-round', account], ['games', 'Oyunlar', 'gamepad-2', games], ['history', 'Hareketler', 'wallet', history], ['profile', 'Profil', 'user-cog', profile], ['sanctions', 'Yaptırımlar', 'shield-alert', sanctions]];
  const body = h('div', { class: 'ad-tabpane', role: 'tabpanel' });
  const show = (id) => {
    seen.tab = id;
    tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === id)));
    replace(body, (TABS.find((t) => t[0] === id) || TABS[0])[3]());
  };
  const tabs = h('div', { class: 'ad-tabs is-fill', role: 'tablist', 'aria-label': 'Oyuncu ayrıntısı' }, TABS.map(([id, label, ic]) => h('button', { type: 'button', role: 'tab', data: { tab: id }, on: { click: () => show(id) } }, icon(ic), h('span', {}, label))));
  if (seen.uid !== uid) Object.assign(seen, { uid, tab: 'account' });
  show(seen.tab);

  const copyId = async () => { try { await navigator.clipboard.writeText(uid); toast({ title: 'UID kopyalandı', tone: 'ok', timeout: 1800 }); } catch (_) { toast({ title: 'Kopyalanamadı', body: uid, tone: 'error' }); } };
  return page('Oyuncu ayrıntısı', { text: 'Hesap, oyunlar, hareketler, profil ve yaptırımlar', actions: h('a', { class: 'btn btn-line btn-sm', href: '#/users' }, icon('chevron-left'), 'Kullanıcılar') },
    h('div', { class: 'ad-card ad-hero' },
      h('div', { class: 'ad-hero-id' }, h('span', { class: 'ad-hero-ava', style: { '--pct': `${p.progress.isMax ? 100 : p.progress.progressPct}` } }, avatar({ avatar: s.avatar, frame: s.frame, size: 84, online: s.online }), h('b', { title: 'Seviye' }, String(s.level))),
        h('div', { class: 'ad-hero-text' }, h('h2', {}, name), h('p', {}, s.email || 'E-posta yok'),
          h('button', { class: 'ad-code is-soft', type: 'button', title: 'UID kopyala', on: { click: copyId } }, h('span', {}, uid), icon('copy', 'i-xs')), statusChips(s))),
      h('div', { class: 'ad-hero-stats' },
        stat('Bakiye', '', { n: s.balance, key: `u:${uid}:bal`, format: mc }), stat('Kademe', s.tier, { sub: `Seviye ${s.level}` }),
        stat('Toplam harcama', '', { n: s.totalWagered, key: `u:${uid}:wag`, format: mc }), stat('Son görülme', s.online ? 'Çevrimiçi' : ago(s.lastSeenAt), { status: s.online ? 'live' : '', sub: s.online ? d.activity || '' : when(s.lastSeenAt) }))),
    tabs, body);
}

function pickAvatar(base, current, done) {
  const m = openModal({ title: 'Avatar seç', wide: true, content: h('div', { class: 'ad-avatars' }, (window.PMCatalog?.AVATARS || []).map(({ id, name }) => h('button', { type: 'button', class: `ad-avatar-opt ${id === current ? 'is-on' : ''}`, title: name, 'aria-label': name, 'aria-pressed': String(id === current), on: { click: async (e) => {
    if (await run(e.currentTarget, () => api.patch(base, { avatar: id }), `Avatar değiştirildi: ${name}`)) { m.close(); done(); }
  } } }, avatar({ avatar: id, size: 48 })))) });
}

function deleteUser(base, s) {
  const word = s.username || s.uid;
  const typed = h('input', { class: 'input', type: 'text', placeholder: word, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Onay için kullanıcı adı' });
  openModal({
    title: 'Hesabı kalıcı olarak sil',
    content: h('div', { class: 'ad-stack' }, h('p', { class: 'muted' }, 'Bu işlem geri alınamaz. Onaylamak için kullanıcı adını yaz: ', h('b', {}, word)), typed),
    actions: [{ label: 'Vazgeç', variant: 'btn-ghost', value: false }, { label: 'Kalıcı olarak sil', variant: 'btn-danger', onClick: async (close, btn) => {
      if (typed.value.trim() !== word) { toast({ title: 'Kullanıcı adı eşleşmiyor', body: 'Büyük küçük harfler dahil birebir yaz.', tone: 'error' }); typed.focus(); return; }
      if (await run(btn, () => api.del(base, { confirm: typed.value.trim() }), 'Hesap silindi')) { close(); location.hash = '#/users'; }
    } }]
  });
}
