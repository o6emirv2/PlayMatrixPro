/* Yönetim: kullanıcı listesi ve kullanıcı ayrıntısı (bakiye, seviye, yaptırımlar, profil, hareketler). */
import { h, icon, fmtNum, replace, debounce } from '../core/dom.js?v=5';
import { api } from '../core/api.js?v=5';
import { toast, avatar, confirmDialog, openModal } from '../core/ui.js?v=5';
import { page, card, grid, stat, table, chip, mc, when, ago, run, downloadCsv, csvButton, stamp } from './kit.js?v=5';

const SORTS = [['recent', 'Yeni kayıt'], ['active', 'Son görülen'], ['balance', 'Bakiye'], ['level', 'Seviye']];
const FILTERS = [['', 'Tümü'], ['online', 'Çevrimiçi'], ['banned', 'Yasaklı']];

function statusChips(u) {
  const out = [];
  if (u.online) out.push(chip('Çevrimiçi', 'good'));
  if (u.banned) out.push(chip('Yasaklı', 'bad'));
  if (u.muted) out.push(chip('Susturuldu', 'warn'));
  if (!u.emailVerified) out.push(chip('E-posta doğrulanmadı'));
  if (!out.length) out.push(chip('Aktif'));
  return h('span', { class: 'ad-chips' }, out);
}

export async function renderUsers(main) {
  const state = { q: '', sort: 'recent', filter: '' };
  try { Object.assign(state, JSON.parse(sessionStorage.getItem('pm_admin_users') || '{}')); } catch (_) { /* yoksay */ }
  const results = h('div', { class: 'ad-results' }, h('div', { class: 'ad-loading' }, h('span', { class: 'spinner' })));
  let lastUsers = [];
  const exportBtn = csvButton(() => {
    if (!lastUsers.length) { toast({ title: 'Dışa aktarılacak kullanıcı yok', tone: 'warn' }); return; }
    const file = downloadCsv('kullanicilar', [
      { label: 'UID', value: (u) => u.uid },
      { label: 'Kullanıcı adı', value: (u) => u.username || '' },
      { label: 'E-posta', value: (u) => u.email || '' },
      { label: 'Bakiye (MC)', value: (u) => Number(u.balance) || 0 },
      { label: 'Seviye', value: (u) => Number(u.level) || 1 },
      { label: 'E-posta doğrulandı', value: (u) => (u.emailVerified ? 'evet' : 'hayır') },
      { label: 'Yasaklı', value: (u) => (u.banned ? 'evet' : 'hayır') },
      { label: 'Susturuldu', value: (u) => (u.muted ? 'evet' : 'hayır') },
      { label: 'Kayıt', value: (u) => stamp(u.createdAt) },
      { label: 'Son görülme', value: (u) => (u.online ? 'çevrimiçi' : stamp(u.lastSeenAt)) }
    ], lastUsers);
    toast({ title: `${lastUsers.length} kullanıcı dışa aktarıldı`, body: file, tone: 'ok' });
  });
  const load = async () => {
    try { sessionStorage.setItem('pm_admin_users', JSON.stringify(state)); } catch (_) { /* yoksay */ }
    const qs = new URLSearchParams({ q: state.q, sort: state.sort, filter: state.filter, limit: '80' });
    try {
      const r = await api.get(`/api/admin/users?${qs}`);
      lastUsers = r.users || [];
      replace(results, table([
        { label: 'Oyuncu', render: (u) => h('span', { class: 'ad-user' }, avatar({ avatar: u.avatar, frame: u.frame, size: 32, online: u.online }), h('span', {}, h('b', {}, u.username || '(profil yok)'), h('small', {}, u.email || u.uid))) },
        { label: 'Bakiye', num: true, render: (u) => mc(u.balance) },
        { label: 'Seviye', num: true, render: (u) => `${u.level}` },
        { label: 'Durum', render: statusChips },
        { label: 'Kayıt', render: (u) => when(u.createdAt) },
        { label: 'Son görülme', render: (u) => (u.online ? 'Şu an' : ago(u.lastSeenAt)) }
      ], r.users, { empty: state.q ? 'Aramaya uyan kullanıcı yok. UID, tam e-posta ya da kullanıcı adının başını yaz.' : 'Kullanıcı yok.', onRow: (u) => { location.hash = `#/users/${encodeURIComponent(u.uid)}`; } }));
    } catch (error) { replace(results, h('div', { class: 'ad-empty' }, error.message)); }
  };
  const search = h('input', { class: 'input ad-search', type: 'search', placeholder: 'Kullanıcı adı, tam e-posta ya da UID', value: state.q, 'aria-label': 'Kullanıcı ara' });
  search.addEventListener('input', debounce(() => { state.q = search.value.trim(); load(); }, 300));
  const sortSel = h('select', { class: 'input ad-input', 'aria-label': 'Sıralama' }, SORTS.map(([v, l]) => h('option', { value: v, selected: v === state.sort }, l)));
  sortSel.addEventListener('change', () => { state.sort = sortSel.value; load(); });
  const filterSel = h('select', { class: 'input ad-input', 'aria-label': 'Filtre' }, FILTERS.map(([v, l]) => h('option', { value: v, selected: v === state.filter }, l)));
  filterSel.addEventListener('change', () => { state.filter = filterSel.value; load(); });
  load();
  return page('Kullanıcılar', 'Bir oyuncuya tıklayarak bakiye, seviye, yaptırım ve profil işlemlerini yap.',
    card('', h('div', { class: 'ad-stack' }, h('div', { class: 'ad-toolbar' }, search, sortSel, filterSel, exportBtn), results)));
}

/* ------------------------------ Ayrıntı ------------------------------ */
export async function renderUser(main, uid) {
  const d = await api.get(`/api/admin/users/${encodeURIComponent(uid)}`);
  const s = d.summary; const p = d.profile; const st = d.status;
  const reload = async () => { const view = await renderUser(main, uid); replace(main, view); };

  /* Bakiye */
  const balMode = h('select', { class: 'input ad-input', 'aria-label': 'İşlem' }, h('option', { value: 'add' }, 'Ekle'), h('option', { value: 'remove' }, 'Düş'), h('option', { value: 'set' }, 'Bakiyeyi ayarla'));
  const balAmount = h('input', { class: 'input ad-input', type: 'number', min: '0', step: '1', placeholder: 'Tutar (MC)', 'aria-label': 'Tutar' });
  const balNote = h('input', { class: 'input ad-input', type: 'text', maxlength: '160', placeholder: 'Açıklama (zorunlu, oyuncu bildiriminde görünür)', 'aria-label': 'Açıklama' });
  const balNotify = h('input', { type: 'checkbox', checked: true });
  const balanceCard = card('Bakiye', h('form', { class: 'ad-stack', on: { submit: async (e) => {
    e.preventDefault();
    const amount = Number(balAmount.value);
    if (!(amount >= 0) || !balNote.value.trim()) { toast({ title: 'Tutar ve açıklama gerekli', tone: 'error' }); return; }
    const verb = balMode.value === 'add' ? `${fmtNum(amount)} MC eklenecek` : balMode.value === 'remove' ? `${fmtNum(amount)} MC düşülecek` : `bakiye ${fmtNum(amount)} MC olarak ayarlanacak`;
    if (!(await confirmDialog({ title: 'Bakiye işlemi', body: `${s.username} hesabına ${verb}. Bu işlem deftere ve denetim kaydına yazılır.`, confirmText: 'Onayla' }))) return;
    const r = await run(e.submitter, () => api.post(`/api/admin/users/${uid}/balance`, { mode: balMode.value, amount, note: balNote.value.trim(), notify: balNotify.checked }), 'Bakiye güncellendi');
    if (r) reload();
  } } },
  h('div', { class: 'ad-big' }, mc(p.balance)),
  h('div', { class: 'ad-row' }, balMode, balAmount),
  balNote,
  h('label', { class: 'ad-toggle' }, h('span', { class: 'switch' }, balNotify, h('span')), h('span', {}, 'Oyuncuya bildirim gönder')),
  h('button', { class: 'btn btn-gold', type: 'submit' }, 'Bakiyeyi güncelle')));

  /* Seviye */
  const lvl = h('input', { class: 'input ad-input', type: 'number', min: '1', max: '1000', value: String(p.level), 'aria-label': 'Seviye' });
  const levelCard = card('Seviye', h('div', { class: 'ad-stack' },
    h('div', { class: 'ad-big' }, `Seviye ${p.level}`, h('small', {}, ` ${p.tier}`)),
    h('div', { class: 'meter', 'aria-hidden': 'true' }, h('span', { style: { '--pct': `${p.progress.progressPct}%` } })),
    h('p', { class: 'ad-hint' }, p.progress.isMax ? 'En yüksek seviyede.' : `Sonraki seviyeye ${mc(p.progress.remainingForNext)} harcama kaldı. Toplam harcama ${mc(p.totalWagered)}.`),
    h('div', { class: 'ad-row' }, lvl, h('button', { class: 'btn btn-line', type: 'button', on: { click: async (e) => {
      const r = await run(e.currentTarget, () => api.post(`/api/admin/users/${uid}/level`, { level: Number(lvl.value) }), 'Seviye ayarlandı');
      if (r) reload();
    } } }, 'Seviyeyi ayarla')),
    h('p', { class: 'ad-hint' }, 'Seviye ayarı, toplam harcamayı o seviyenin başlangıç eşiğine çeker.')));

  /* Yaptırımlar */
  const banReason = h('input', { class: 'input ad-input', type: 'text', maxlength: '200', placeholder: 'Yasak sebebi (oyuncuya gösterilir)', value: st.banReason || '' });
  const banDur = h('select', { class: 'input ad-input', 'aria-label': 'Yasak süresi' }, [[24, '24 saat'], [72, '3 gün'], [168, '7 gün'], [720, '30 gün'], [0, 'Süresiz']].map(([v, l]) => h('option', { value: String(v) }, l)));
  const muteReason = h('input', { class: 'input ad-input', type: 'text', maxlength: '200', placeholder: 'Susturma sebebi' });
  const muteDur = h('select', { class: 'input ad-input', 'aria-label': 'Susturma süresi' }, [[15, '15 dakika'], [60, '1 saat'], [1440, '24 saat'], [10080, '7 gün']].map(([v, l]) => h('option', { value: String(v) }, l)));
  const sanctions = card('Yaptırımlar', h('div', { class: 'ad-stack' },
    st.banned ? h('div', { class: 'ad-alert is-bad' }, icon('ban'), `Yasaklı${st.banUntil ? `, bitiş ${when(st.banUntil)}` : ', süresiz'}${st.banReason ? `. Sebep: ${st.banReason}` : ''}`) : null,
    st.mutedUntil > Date.now() ? h('div', { class: 'ad-alert is-warn' }, icon('message-square-off'), `Sohbette susturuldu, bitiş ${when(st.mutedUntil)}${st.muteReason ? `. Sebep: ${st.muteReason}` : ''}`) : null,
    h('div', { class: 'ad-sub-block' },
      h('b', {}, st.banned ? 'Yasağı kaldır' : 'Hesabı yasakla'),
      st.banned ? null : h('div', { class: 'ad-row' }, banReason, banDur),
      h('button', { class: `btn ${st.banned ? 'btn-line' : 'btn-danger'}`, type: 'button', on: { click: async (e) => {
        if (!st.banned && !(await confirmDialog({ title: 'Hesap yasaklansın mı?', body: `${s.username} oturumları kapatılır ve siteye giremez.`, confirmText: 'Yasakla', danger: true }))) return;
        const r = await run(e.currentTarget, () => api.post(`/api/admin/users/${uid}/ban`, { banned: !st.banned, reason: banReason.value, hours: Number(banDur.value) }), st.banned ? 'Yasak kaldırıldı' : 'Hesap yasaklandı');
        if (r) reload();
      } } }, st.banned ? 'Yasağı kaldır' : 'Yasakla')),
    h('div', { class: 'ad-sub-block' },
      h('b', {}, 'Sohbet kısıtlaması'),
      h('div', { class: 'ad-row' }, muteReason, muteDur),
      h('div', { class: 'ad-row' },
        h('button', { class: 'btn btn-line', type: 'button', on: { click: async (e) => { const r = await run(e.currentTarget, () => api.post(`/api/admin/users/${uid}/mute`, { minutes: Number(muteDur.value), reason: muteReason.value }), 'Oyuncu susturuldu'); if (r) reload(); } } }, 'Sustur'),
        st.mutedUntil > Date.now() ? h('button', { class: 'btn btn-ghost', type: 'button', on: { click: async (e) => { const r = await run(e.currentTarget, () => api.post(`/api/admin/users/${uid}/mute`, { minutes: 0 }), 'Susturma kaldırıldı'); if (r) reload(); } } }, 'Susturmayı kaldır') : null)),
    h('div', { class: 'ad-row' },
      h('button', { class: 'btn btn-line', type: 'button', on: { click: async (e) => { if (await confirmDialog({ title: 'Tüm oturumları kapat', body: 'Oyuncu tüm cihazlardan çıkış yapar ve yeniden giriş yapması gerekir.', confirmText: 'Oturumları kapat' })) run(e.currentTarget, () => api.post(`/api/admin/users/${uid}/revoke`), 'Oturumlar kapatıldı'); } } }, icon('log-out'), 'Oturumları kapat'),
      h('button', { class: 'btn btn-ghost', type: 'button', on: { click: (e) => run(e.currentTarget, () => api.post(`/api/admin/kick/${uid}`), 'Bağlantı kesildi') } }, icon('unplug'), 'Bağlantıyı kes'))));

  /* Profil */
  const uname = h('input', { class: 'input ad-input', type: 'text', maxlength: '16', value: s.username });
  const fullName = h('input', { class: 'input ad-input', type: 'text', maxlength: '60', value: p.fullName || '' });
  const profileCard = card('Profil', h('div', { class: 'ad-stack' },
    h('label', { class: 'ad-field' }, h('span', { class: 'ad-label' }, 'Kullanıcı adı'), uname, h('span', { class: 'ad-hint' }, `Oyuncu ${d.usernameChanges}/3 değişiklik hakkını kullandı. Yönetici değişikliği hak düşürmez.`)),
    h('label', { class: 'ad-field' }, h('span', { class: 'ad-label' }, 'Ad soyad'), fullName),
    h('div', { class: 'ad-row' },
      h('button', { class: 'btn btn-gold', type: 'button', on: { click: async (e) => { const r = await run(e.currentTarget, () => api.patch(`/api/admin/users/${uid}`, { username: uname.value.trim(), fullName: fullName.value }), 'Profil güncellendi'); if (r) reload(); } } }, 'Profili kaydet'),
      h('button', { class: 'btn btn-line', type: 'button', on: { click: async (e) => { const r = await run(e.currentTarget, () => api.patch(`/api/admin/users/${uid}`, { resetUsernameChanges: true }), 'Değişiklik hakkı sıfırlandı'); if (r) reload(); } } }, 'Ad değiştirme hakkını sıfırla'),
      h('button', { class: 'btn btn-line', type: 'button', on: { click: () => pickAvatar(uid, s.avatar, reload) } }, 'Avatarı değiştir')),
    !s.emailVerified ? h('div', { class: 'ad-alert' }, icon('mail-warning'), 'E-posta doğrulanmamış.', h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: async (e) => { const r = await run(e.currentTarget, () => api.post(`/api/admin/users/${uid}/verify-email`), 'E-posta doğrulandı'); if (r) reload(); } } }, 'Elle doğrula ve ödülü ver')) : null));

  /* Bildirim */
  const nTitle = h('input', { class: 'input ad-input', type: 'text', maxlength: '90', placeholder: 'Başlık' });
  const nBody = h('textarea', { class: 'input ad-input', rows: '3', maxlength: '400', placeholder: 'Mesaj' });
  const notifyCard = card('Bildirim gönder', h('div', { class: 'ad-stack' }, nTitle, nBody,
    h('button', { class: 'btn btn-line', type: 'button', on: { click: async (e) => { const r = await run(e.currentTarget, () => api.post(`/api/admin/users/${uid}/notify`, { title: nTitle.value, body: nBody.value }), 'Bildirim gönderildi'); if (r) { nTitle.value = ''; nBody.value = ''; } } } }, icon('send'), 'Gönder')));

  /* Hareketler */
  const ledgerCard = card('Hesap hareketleri', table([
    { label: 'Tarih', render: (r) => when(r.at) },
    { label: 'İşlem', render: (r) => r.label || r.reason },
    { label: 'Tutar', num: true, render: (r) => h('span', { class: r.delta >= 0 ? 'is-pos' : 'is-neg' }, `${r.delta >= 0 ? '+' : '−'}${fmtNum(Math.abs(r.delta))}`) },
    { label: 'Bakiye', num: true, render: (r) => fmtNum(r.balanceAfter) },
    { label: 'Not', render: (r) => r.meta?.note || r.meta?.game || '' }
  ], d.ledger, { empty: 'Hareket yok.', cls: 'is-scroll' }), { actions: d.ledger.length ? csvButton(() => downloadCsv(`hareketler-${(p.username || uid).toLowerCase()}`, [
    { label: 'Tarih', value: (r) => stamp(r.at) },
    { label: 'İşlem', value: (r) => r.label || r.reason },
    { label: 'Kod', value: (r) => r.reason },
    { label: 'Tutar (MC)', value: (r) => Number(r.delta) || 0 },
    { label: 'Bakiye (MC)', value: (r) => Number(r.balanceAfter) || 0 },
    { label: 'Not', value: (r) => r.meta?.note || r.meta?.game || '' }
  ], d.ledger)) : null });

  /* Oyunlar */
  const stats = p.statsDetail || {};
  const gameRows = ['crash', 'chess', 'pisti'].map((g) => ({ g, ...(stats[g] || {}) }));
  const statsCard = card('Oyun istatistikleri', h('div', { class: 'ad-stack' },
    table([
      { label: 'Oyun', render: (r) => ({ crash: 'Crash', chess: 'Satranç', pisti: 'Pişti' })[r.g] },
      { label: 'Oynanan', num: true, render: (r) => fmtNum(r.played || 0) },
      { label: 'Kazanılan', num: true, render: (r) => fmtNum(r.wins || 0) },
      { label: 'Bahis', num: true, render: (r) => mc(r.wagered || 0) },
      { label: 'Kazanılan', num: true, render: (r) => mc(r.won || 0) }
    ], gameRows),
    d.openStakes.length ? h('div', { class: 'ad-alert is-warn' }, icon('hourglass'), `Açık bahis: ${d.openStakes.map((o) => `${o.game} ${mc(o.amount)}`).join(', ')}`) : null));

  const danger = card('Tehlikeli bölge', h('div', { class: 'ad-stack' },
    h('p', { class: 'ad-hint' }, 'Hesap silinince profil, kullanıcı adı ve giriş bilgisi kalıcı olarak kaldırılır. Hesap hareketleri denetim için saklanır.'),
    h('button', { class: 'btn btn-danger', type: 'button', on: { click: () => deleteUser(uid, s.username) } }, icon('trash-2'), 'Hesabı kalıcı olarak sil')), { cls: 'is-danger' });

  return page('Kullanıcı ayrıntısı', '',
    h('a', { class: 'ad-back', href: '#/users' }, icon('chevron-left'), 'Kullanıcılar'),
    h('div', { class: 'ad-profile-head' },
      avatar({ avatar: s.avatar, frame: s.frame, size: 72, online: s.online }),
      h('div', {},
        h('h2', {}, s.username || '(profil yok)'),
        h('p', { class: 'ad-hint ad-ids' }, h('span', {}, s.email || 'E-posta yok'), h('span', { class: 'num' }, `UID ${s.uid}`)),
        statusChips(s))),
    grid(5,
      stat('Bakiye', mc(s.balance)),
      stat('Seviye', String(s.level), { sub: s.tier }),
      stat('Toplam harcama', mc(s.totalWagered)),
      stat('Kayıt', when(s.createdAt)),
      stat('Son görülme', s.online ? (d.activity || 'Çevrimiçi') : ago(s.lastSeenAt))),
    grid(2, balanceCard, levelCard),
    grid(2, sanctions, profileCard),
    grid(2, statsCard, notifyCard),
    ledgerCard,
    d.auth ? card('Giriş bilgisi', grid(4,
      stat('Sağlayıcı', (d.auth.providers || []).join(', ') || 'E-posta'),
      stat('Hesap oluşturma', when(d.auth.createdAt)),
      stat('Son giriş', when(d.auth.lastSignInAt)),
      stat('Oturum kapatma', st.sessionsRevokedAt ? when(st.sessionsRevokedAt) : '—'))) : null,
    d.tickets.length ? card('Destek talepleri', table([
      { label: 'Konu', render: (t) => h('a', { href: `#/support/${t.id}` }, t.subject) },
      { label: 'Durum', render: (t) => chip(({ open: 'Açık', answered: 'Yanıtlandı', closed: 'Kapalı' })[t.status] || t.status) },
      { label: 'Güncelleme', render: (t) => when(t.updatedAt) }
    ], d.tickets)) : null,
    danger);
}

function pickAvatar(uid, current, done) {
  const cat = window.PMCatalog;
  const grid2 = h('div', { class: 'ad-avatars' }, (cat?.AVATARS || []).map(([id]) => h('button', { type: 'button', class: `ad-avatar-opt ${id === current ? 'is-on' : ''}`, 'aria-label': id, on: { click: async () => {
    m.close();
    const r = await run(null, () => api.patch(`/api/admin/users/${uid}`, { avatar: id }), 'Avatar değiştirildi');
    if (r) done();
  } } }, avatar({ avatar: id, size: 44 }))));
  const m = openModal({ title: 'Avatar seç', content: grid2, wide: true });
}

async function deleteUser(uid, username) {
  const input = h('input', { class: 'input', type: 'text', placeholder: username, autocomplete: 'off' });
  const m = openModal({
    title: 'Hesabı sil',
    content: h('div', { class: 'ad-stack' }, h('p', { class: 'muted' }, `Bu işlem geri alınamaz. Onaylamak için kullanıcı adını yaz: ${username}`), input),
    actions: [
      { label: 'Vazgeç', variant: 'btn-ghost', value: false },
      { label: 'Kalıcı olarak sil', variant: 'btn-danger', onClick: async (close) => {
        const r = await run(null, () => api.del(`/api/admin/users/${uid}`, { confirm: input.value }), 'Hesap silindi');
        if (r) { close(); location.hash = '#/users'; }
      } }
    ]
  });
  void m;
}
