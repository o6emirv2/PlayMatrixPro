/* Profil çekmecesi: seviye, istatistik, görünüm (avatar/çerçeve), geçmiş, ayarlar, güvenlik. */
import { h, icon, fmtNum, fmtMult, fmtPct, timeAgo, dateTime, withLoading } from '../core/dom.js?v=10';
import { api } from '../core/api.js?v=10';
import * as auth from '../core/auth.js?v=10';
import { state, setProfile, on } from '../core/store.js?v=10';
import { openDrawer, toast, toastError, avatar, THEMES, applyTheme, rememberTheme, confirmDialog, openModal } from '../core/ui.js?v=10';
import { sound, haptic } from '../core/sound.js?v=10';
import { install } from '../core/appshell.js?v=10';
import { checkVerification, signOut } from '../core/app.js?v=10';

const GAMES = { blackjack: ['BlackJack', 'blackjack'], crash: ['Crash', 'rocket'], chess: ['Satranç', 'chess-knight'], pisti: ['Pişti', 'suit-spade'] };
const OUTCOME = { win: 'Kazandın', loss: 'Kaybettin', draw: 'Berabere', refund: 'İade' };

function verifyCard(p) {
  if (p.emailVerified) return null;
  const sendBtn = h('button', { class: 'btn btn-gold btn-sm', type: 'button' }, 'Doğrulama e-postası gönder');
  const checkBtn = h('button', { class: 'btn btn-line btn-sm', type: 'button' }, 'Doğruladım');
  sendBtn.addEventListener('click', () => withLoading(sendBtn, async () => {
    try { await auth.resendVerification(); toast({ title: 'E-posta gönderildi', body: `${p.email} adresine gelen bağlantıya tıkla. Gereksiz klasörünü de kontrol et.`, tone: 'ok' }); }
    catch (error) { toastError({ message: auth.authMessage(error) }, 'Gönderilemedi'); }
  }));
  checkBtn.addEventListener('click', () => withLoading(checkBtn, async () => {
    const ok = await checkVerification();
    if (!ok) toast({ title: 'Henüz doğrulanmamış', body: 'E-postadaki bağlantıya tıkladıktan sonra tekrar dene.', tone: 'error' });
  }));
  const { wheel, promo, chat } = state.config;
  const needs = [wheel.requireVerified && 'günlük çark', promo.requireVerified && 'promosyon kodları', chat.requireVerified && 'sohbet'].filter(Boolean);
  const need = needs.length ? `Doğrulama, ${needs.length > 1 ? `${needs.slice(0, -1).join(', ')} ve ${needs[needs.length - 1]}` : needs[0]} için de gereklidir.` : 'Gelen kutundaki bağlantıya bir kez tıklaman yeterli.';
  return h('div', { class: 'verify-card' },
    h('strong', {}, `E-postanı doğrula, ${fmtNum(p.rewards.emailVerify.amount)} MC kazan`),
    h('span', { class: 'muted', style: { 'font-size': '14px' } }, need),
    h('div', { class: 'verify-actions' }, sendBtn, checkBtn));
}

function levelCard(p) {
  const pr = p.progress;
  return h('div', { class: 'level-card' },
    h('div', { class: 'level-card-top' },
      h('div', {}, h('div', { class: 'level-card-big' }, `Seviye ${pr.level}`), h('div', { class: 'gold-text', style: { 'font-size': '13px', 'font-weight': '600' } }, `${pr.tier} kademe`)),
      h('div', { class: 'display num', style: { 'font-size': '22px' } }, pr.isMax ? 'Maks.' : fmtPct(pr.progressPct))),
    h('div', { class: 'meter', style: { '--pct': `${pr.progressPct}%` } }, h('span')),
    h('div', { class: 'level-card-note' }, pr.isMax
      ? 'En yüksek seviyedesin.'
      : `Sonraki seviye için ${fmtNum(pr.remainingForNext)} MC daha harca. Bu seviyede her 1.000 MC barı ${fmtPct(pr.perThousandPct)} ilerletir.`));
}

function statsGrid(p) {
  const { blackjack, crash, chess, pisti } = p.statsDetail;
  const cell = (label, value) => h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value));
  const { played, wins } = p.stats;
  const record = (g) => `${g.wins || 0}/${g.draws || 0}/${g.losses || 0}`;
  return h('div', { class: 'stat-grid' },
    cell('Toplam oyun', fmtNum(played)),
    cell('Kazanç oranı', played ? fmtPct((wins / played) * 100) : '—'),
    cell('Harcanan MC', fmtNum(p.totalWagered)),
    cell('BlackJack G/B/M', record(blackjack)),
    cell('Crash en iyi', crash.best ? fmtMult(crash.best) : '—'),
    cell('Satranç G/B/M', record(chess)),
    cell('Pişti G/B/M', record(pisti)));
}

function overviewTab(p) {
  return h('div', { class: 'form' }, verifyCard(p), levelCard(p), h('div', { class: 'subhead' }, 'İstatistikler'), statsGrid(p));
}

function appearanceTab(p, rerender) {
  const C = window.PMCatalog;
  let selAvatar = p.avatar;
  let selFrame = p.frame;
  const preview = h('div', { style: { display: 'flex', 'justify-content': 'center', padding: '8px 0' } });
  const paintPreview = () => preview.replaceChildren(avatar({ avatar: selAvatar, frame: selFrame, size: 112 }));
  paintPreview();
  const avatarGrid = h('div', { class: 'picker', role: 'group', 'aria-label': 'Avatarlar' });
  const frameGrid = h('div', { class: 'picker', role: 'group', 'aria-label': 'Çerçeveler' });
  const paintAvatars = () => avatarGrid.replaceChildren(...C.AVATARS.map((a) => h('button', { class: 'pick', type: 'button', 'aria-pressed': String(a.id === selAvatar), title: a.name, on: { click: () => { selAvatar = a.id; paintAvatars(); paintPreview(); } } }, avatar({ avatar: a.id, size: 48 }))));
  const paintFrames = () => frameGrid.replaceChildren(
    h('button', { class: 'pick', type: 'button', 'aria-pressed': String(selFrame === 0), title: 'Çerçevesiz', on: { click: () => { selFrame = 0; paintFrames(); paintPreview(); } } }, avatar({ avatar: selAvatar, size: 48 })),
    ...C.FRAMES.map((f) => {
      const locked = p.level < f.level;
      return h('button', { class: `pick ${locked ? 'is-locked' : ''}`, type: 'button', 'aria-pressed': String(f.id === selFrame), title: locked ? `Seviye ${f.level}'de açılır` : `Çerçeve ${f.id}`, on: { click: () => { if (locked) { toast({ title: 'Çerçeve kilitli', body: `Bu çerçeve ${f.level}. seviyede açılır.` }); return; } selFrame = f.id; paintFrames(); paintPreview(); } } },
        avatar({ avatar: selAvatar, frame: f.id, size: 54 }),
        locked ? h('span', { class: 'pick-lock' }, icon('lock'), String(f.level)) : null);
    }));
  paintAvatars(); paintFrames();
  const save = h('button', { class: 'btn btn-gold btn-block', type: 'button' }, 'Görünümü kaydet');
  save.addEventListener('click', () => withLoading(save, async () => {
    try { const r = await api.patch('/api/me', { avatar: selAvatar, frame: selFrame }); setProfile(r.profile); toast({ title: 'Görünüm kaydedildi', tone: 'ok' }); rerender('appearance'); }
    catch (error) { toastError(error); }
  }));
  return h('div', { class: 'form' }, preview, h('div', { class: 'subhead' }, 'Avatar'), avatarGrid, h('div', { class: 'subhead' }, 'Çerçeve', h('span', { class: 'faint', style: { 'font-size': '12.5px', 'font-weight': '500' } }, 'Seviye atladıkça açılır')), frameGrid, save);
}

function historyTab(p) {
  const ledgerBox = h('div', { class: 'row-list' }, h('div', { class: 'skel', style: { height: '42px' } }));
  api.get('/api/me/ledger').then((r) => {
    if (!r.items.length) { ledgerBox.replaceChildren(h('div', { class: 'empty' }, icon('history'), h('span', {}, 'Henüz ödül veya hesap hareketi yok.'))); return; }
    ledgerBox.replaceChildren(...r.items.map((i) => h('div', { class: 'row-item' },
      h('span', { class: 'game-ico' }, icon(i.delta >= 0 ? 'gift' : 'minus')),
      h('div', {}, h('div', {}, i.label), h('div', { class: 'faint', style: { 'font-size': '12px' } }, dateTime(i.at))),
      h('span', { class: i.delta >= 0 ? 'delta-plus' : 'delta-minus' }, `${i.delta >= 0 ? '+' : ''}${fmtNum(i.delta)} MC`))));
  }).catch(() => ledgerBox.replaceChildren(h('div', { class: 'faint' }, 'Hesap hareketleri yüklenemedi.')));
  const gameRows = p.recentGames.length ? p.recentGames.map((g) => {
    const net = g.payout - g.amount;
    const [name, ico] = GAMES[g.game] || ['Oyun', 'gamepad-2'];
    return h('div', { class: 'row-item' },
      h('span', { class: 'game-ico' }, icon(ico)),
      h('div', {}, h('div', {}, `${name} · ${OUTCOME[g.outcome] || g.outcome}${g.multiplier ? ` · ${fmtMult(g.multiplier)}` : ''}`), h('div', { class: 'faint', style: { 'font-size': '12px' } }, `${fmtNum(g.amount)} MC bahis · ${timeAgo(g.at)}${g.opponent ? ` · ${g.opponent}` : ''}${g.note ? ` · ${g.note}` : ''}`)),
      h('span', { class: net > 0 ? 'delta-plus' : net < 0 ? 'delta-minus' : 'faint' }, `${net > 0 ? '+' : ''}${fmtNum(net)}`));
  }) : [h('div', { class: 'empty' }, icon('gamepad-2'), h('span', {}, 'Henüz oyun oynamadın. Bir masaya otur!'))];
  return h('div', { class: 'form' }, h('div', { class: 'subhead' }, 'Son oyunlar'), h('div', { class: 'row-list' }, ...gameRows), h('div', { class: 'subhead' }, 'Ödüller ve hesap hareketleri'), ledgerBox);
}

function settingsTab(p, rerender) {
  const nameInput = h('input', { class: 'input', id: 'setName', value: p.username, maxlength: 16, autocomplete: 'off' });
  const nameBtn = h('button', { class: 'btn btn-line', type: 'button' }, 'Değiştir');
  nameBtn.addEventListener('click', () => withLoading(nameBtn, async () => {
    try { const r = await api.post('/api/me/username', { username: nameInput.value.trim() }); setProfile(r.profile); toast({ title: 'Kullanıcı adın güncellendi', tone: 'ok' }); rerender('settings'); }
    catch (error) { toastError(error); }
  }));
  const fullInput = h('input', { class: 'input', id: 'setFull', value: p.fullName, maxlength: 60, placeholder: 'Yalnızca sen görürsün' });
  const fullBtn = h('button', { class: 'btn btn-line', type: 'button' }, 'Kaydet');
  fullBtn.addEventListener('click', () => withLoading(fullBtn, async () => {
    try { const r = await api.patch('/api/me', { fullName: fullInput.value.trim() }); setProfile(r.profile); toast({ title: 'Kaydedildi', tone: 'ok' }); }
    catch (error) { toastError(error); }
  }));
  const theme = state.config.theme;
  const current = document.documentElement.dataset.theme;
  const pickTheme = (id) => {
    rememberTheme(id);
    applyTheme(theme.default, id);
    rerender('settings');
    api.patch('/api/me', { settings: { theme: id } }).then((r) => setProfile(r.profile)).catch(toastError);
  };
  const themes = h('div', { class: 'theme-picks' }, ...THEMES.map((t) => h('button', { class: 'theme-pick', type: 'button', 'aria-pressed': String(t.id === current), on: { click: () => pickTheme(t.id) } },
    h('span', { class: 'theme-swatch', style: { background: `linear-gradient(135deg, ${t.swatch[0]} 55%, ${t.swatch[1]} 55%)` } }), t.name)));
  /** Aç/kapat satırı; change(on) kaydı yapar, hata olursa düğme eski yerine döner. */
  const switchRow = (title, text, checked, change) => {
    const input = h('input', { type: 'checkbox', checked, 'aria-label': title });
    input.addEventListener('change', async () => { try { await change(input.checked); } catch (error) { input.checked = !input.checked; toastError(error); } });
    return h('label', { class: 'setting-row' }, h('div', {}, h('strong', {}, title), h('p', {}, text)), h('span', { class: 'switch' }, input, h('span')));
  };
  const saveSetting = async (settings, title) => { setProfile((await api.patch('/api/me', { settings })).profile); toast({ title, tone: 'ok' }); };

  const pwBtn = h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: () => openPasswordChange() } }, 'Şifreyi değiştir');
  const resetBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, 'Sıfırlama e-postası gönder');
  resetBtn.addEventListener('click', () => withLoading(resetBtn, async () => { try { await auth.resetPassword(p.email); toast({ title: 'E-posta gönderildi', body: 'Şifre sıfırlama bağlantısı e-postana gönderildi.', tone: 'ok' }); } catch (error) { toastError({ message: auth.authMessage(error) }); } }));
  const everywhere = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, 'Tüm cihazlardan çıkış yap');
  everywhere.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: 'Tüm oturumlar kapatılsın mı?', body: 'Bu cihaz dahil her yerde yeniden giriş yapman gerekecek.', confirmText: 'Hepsini kapat', danger: true }))) return;
    state.signingOut = true;
    try {
      await api.post('/api/me/sign-out-everywhere');
      await auth.logout();
      toast({ title: 'Tüm oturumlar kapatıldı', body: 'Bütün cihazlarda yeniden giriş yapılması gerekecek.', tone: 'ok' });
    } catch (error) { toastError(error); }
    finally { setTimeout(() => { state.signingOut = false; }, 3000); }
  });

  return h('div', { class: 'form' },
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'setName' }, 'Kullanıcı adı'), h('div', { style: { display: 'flex', gap: '8px' } }, nameInput, nameBtn), h('div', { class: 'field-hint' }, `Kalan değiştirme hakkı: ${p.usernameChangesLeft}. Harf büyüklüğü değişikliği hak düşürmez.`)),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'setFull' }, 'Ad soyad'), h('div', { style: { display: 'flex', gap: '8px' } }, fullInput, fullBtn)),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'E-posta'), h('div', { class: 'muted' }, p.email, ' ', p.emailVerified ? h('span', { class: 'chip chip-mint', style: { height: '22px' } }, 'Doğrulandı') : h('span', { class: 'chip chip-red', style: { height: '22px' } }, 'Doğrulanmadı'))),
    theme.allowUserChoice ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Tema'), themes) : null,
    h('div', {},
      switchRow('Oyun sesleri', 'Çark, kart ve çarpan sesleri.', sound.enabled, (on) => sound.set(on)),
      haptic.supported ? switchRow('Titreşim', 'Kazanç, pişti ve çıkışta kısa titreşim.', haptic.enabled, (on) => { haptic.set(on); if (on) haptic.play('notify'); }) : null,
      install.available ? h('div', { class: 'setting-row' }, h('div', {}, h('strong', {}, 'Uygulama olarak yükle'), h('p', {}, 'Ana ekrandan tam ekran açılır.')), h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: () => install.prompt() } }, icon('smartphone'), 'Yükle')) : null,
      state.config.chat.dmFriendsOnly ? null : switchRow('Herkesten mesaj al', 'Kapalıyken yalnızca arkadaşların yazabilir.', p.settings.dmPolicy === 'all',
        (on) => saveSetting({ dmPolicy: on ? 'all' : 'friends' }, on ? 'Artık herkes sana mesaj yazabilir' : 'Yalnızca arkadaşların mesaj yazabilir')),
      switchRow('Canlı akışta görün', 'Büyük Crash çıkışların, masa galibiyetlerin ve seviye atlamaların ana sayfadaki canlı akışta adınla paylaşılır.', p.settings.showInFeed,
        (on) => saveSetting({ showInFeed: on }, on ? 'Büyük anların canlı akışta görünecek' : 'Artık canlı akışta görünmeyeceksin'))),
    h('div', { class: 'subhead' }, 'Güvenlik'),
    h('div', { style: { display: 'flex', gap: '8px', 'flex-wrap': 'wrap' } }, pwBtn, resetBtn, everywhere),
    h('hr', { class: 'divider' }),
    h('button', { class: 'btn btn-danger btn-block', type: 'button', on: { click: (e) => withLoading(e.currentTarget, signOut) } }, icon('log-out'), 'Çıkış yap'));
}

function openPasswordChange() {
  const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', id: 'pwCur' });
  const next = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', id: 'pwNew' });
  const err = h('div', { class: 'form-error', role: 'alert' });
  const fail = (text, field) => { err.textContent = text; err.classList.add('is-visible'); field?.focus(); };
  const save = h('button', { class: 'btn btn-gold', type: 'submit' }, 'Şifreyi güncelle');
  const form = h('form', { class: 'form', novalidate: true }, err,
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'pwCur' }, 'Mevcut şifre'), cur),
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'pwNew' }, 'Yeni şifre (en az 8 karakter)'), next),
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn btn-ghost', type: 'button', on: { click: () => modal.close() } }, 'Vazgeç'), save));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    err.classList.remove('is-visible');
    if (!cur.value) { fail('Mevcut şifreni yaz.', cur); return; }
    if (next.value.length < 8) { fail('Yeni şifre en az 8 karakter olmalı.', next); return; }
    withLoading(save, async () => {
      try { await auth.changePassword(cur.value, next.value); modal.close(); toast({ title: 'Şifren güncellendi', tone: 'ok' }); }
      catch (error) { fail(auth.authMessage(error)); }
    });
  });
  const modal = openModal({ title: 'Şifreyi değiştir', content: form });
}

export function openProfile(tab = 'overview') {
  const p = state.profile;
  if (!p) return;
  const tabs = h('div', { class: 'tabs', role: 'tablist', style: { width: '100%', display: 'grid', 'grid-template-columns': 'repeat(4, 1fr)' } });
  const panel = h('div');
  const head = h('div', { class: 'profile-head' });
  let current = tab;
  const paintHead = () => {
    const prof = state.profile;
    head.replaceChildren(avatar({ avatar: prof.avatar, frame: prof.frame, size: 76 }), h('div', {}, h('div', { class: 'profile-name' }, prof.username), h('div', { class: 'profile-sub' }, `Seviye ${prof.level}, ${prof.tier} kademe`), h('div', { class: 'profile-sub' }, `Bakiye: ${fmtNum(prof.balance)} MC`)));
  };
  const render = (t) => {
    const prof = state.profile;
    current = t;
    paintHead();
    const names = [['overview', 'Genel'], ['appearance', 'Görünüm'], ['history', 'Geçmiş'], ['settings', 'Ayarlar']];
    tabs.replaceChildren(...names.map(([id, label]) => h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(id === t), on: { click: () => render(id) } }, label)));
    panel.replaceChildren(t === 'appearance' ? appearanceTab(prof, render) : t === 'history' ? historyTab(prof) : t === 'settings' ? settingsTab(prof, render) : overviewTab(prof));
  };
  const offs = [
    on('profile', (prof) => {
      if (!prof) { drawer.close(); return; }
      // Genel sekmesi canlı tazelenir; Ayarlar ve Görünüm'de yarım kalan girişler korunur
      if (current === 'overview') render('overview'); else paintHead();
    }),
    on('balance', paintHead),
    on('progress', () => { if (current === 'overview') render('overview'); else paintHead(); })
  ];
  const drawer = openDrawer({ title: 'Profilim', content: h('div', { class: 'form' }, head, tabs, panel), onClose: () => offs.forEach((off) => off()) });
  render(['overview', 'appearance', 'history', 'settings'].includes(tab) ? tab : 'overview');
}
