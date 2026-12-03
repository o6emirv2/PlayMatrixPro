/* Yönetim: ana sayfa, ödüller ve çark, promosyon kodları, seviye, sohbet ve şikâyetler, destek, duyurular, bakım, denetim. */
import { h, icon, fmtNum, replace } from '../core/dom.js';
import { api } from '../core/api.js';
import { toast, confirmDialog, avatar } from '../core/ui.js';
import { A, getPath, setPath, page, card, grid, stat, table, chip, mc, pct, when, ago, run, field, num, text, toggle, select, saveBar, duration, downloadCsv, csvButton, stamp } from './kit.js';

const GAME_NAMES = { crash: 'Crash', chess: 'Satranç', pisti: 'Pişti' };
function markDirty(section) { A.dirty.add(section); document.querySelectorAll(`[data-savebar="${section}"]`).forEach((el) => el.classList.add('is-dirty')); }

/* ============================== ANA SAYFA ============================== */
export async function renderHome() {
  const wrap = h('div', { class: 'ad-stack' });
  function paint() {
    const order = getPath(A.draft, 'home.gameOrder') || ['crash', 'chess', 'pisti'];
    const orderList = h('ol', { class: 'ad-order' }, order.map((g, i) => h('li', {},
      h('span', {}, `${i + 1}. ${GAME_NAMES[g]}`),
      h('span', { class: 'ad-order-actions' },
        h('button', { class: 'icon-btn', type: 'button', disabled: i === 0, 'aria-label': 'Yukarı taşı', on: { click: () => { const o = order.slice(); [o[i - 1], o[i]] = [o[i], o[i - 1]]; setPath(A.draft, 'home.gameOrder', o); markDirty('home'); paint(); } } }, icon('chevron-up')),
        h('button', { class: 'icon-btn', type: 'button', disabled: i === order.length - 1, 'aria-label': 'Aşağı taşı', on: { click: () => { const o = order.slice(); [o[i + 1], o[i]] = [o[i], o[i + 1]]; setPath(A.draft, 'home.gameOrder', o); markDirty('home'); paint(); } } }, icon('chevron-down'))))));
    replace(wrap,
      card('Duyuru çubuğu', h('div', { class: 'ad-stack' },
        grid(3, field('Durum', toggle('home', 'announcement.enabled', 'Sitenin üstünde göster')), field('Renk', select('home', 'announcement.tone', [['info', 'Bilgi'], ['gold', 'Altın (kampanya)'], ['danger', 'Uyarı']])), field('Bağlantı (isteğe bağlı)', text('home', 'announcement.link', { max: 300, placeholder: 'https://…' }))),
        field('Duyuru metni', text('home', 'announcement.text', { max: 220, placeholder: 'Örn. Hafta sonu çarkta 2 kat ödül!' }), 'En çok 220 karakter.', { wide: true }))),
      card('Karşılama alanı', h('div', { class: 'ad-stack' },
        field('Başlık', text('home', 'heroTitle', { max: 80 }), '', { wide: true }),
        field('Açıklama', text('home', 'heroText', { max: 260, multiline: true, rows: 3 }), '', { wide: true }))),
      grid(2,
        card('Oyun sıralaması ve rozetler', h('div', { class: 'ad-stack' },
          orderList,
          grid(3, field('Crash rozeti', text('home', 'gameBadges.crash', { max: 16, placeholder: 'Canlı' })), field('Satranç rozeti', text('home', 'gameBadges.chess', { max: 16, placeholder: 'Yeni' })), field('Pişti rozeti', text('home', 'gameBadges.pisti', { max: 16 }))))),
        card('İletişim', h('div', { class: 'ad-stack' },
          field('E-posta', text('home', 'contact.email', { max: 120 })),
          field('Telegram', text('home', 'contact.telegram', { max: 300, placeholder: 'https://t.me/…' })),
          field('Instagram', text('home', 'contact.instagram', { max: 300, placeholder: 'https://www.instagram.com/…' })),
          field('TikTok', text('home', 'contact.tiktok', { max: 300, placeholder: 'https://www.tiktok.com/@…' }))))),
      saveBar('home', paint, { note: 'Ana sayfa içeriğinde kaydedilmemiş değişiklik var' }),
      card('Renk paneli', h('div', { class: 'ad-stack' },
        grid(2,
          field('Varsayılan tema', select('theme', 'default', [['cuha', 'Çuha (yeşil)'], ['gece', 'Gece (lacivert)'], ['bordo', 'Bordo'], ['obsidyen', 'Obsidyen (siyah)']])),
          field('Oyuncu seçimi', toggle('theme', 'allowUserChoice', 'Oyuncular kendi temasını seçebilir'))),
        h('div', { class: 'ad-themes' }, ['cuha', 'gece', 'bordo', 'obsidyen'].map((t) => h('span', { class: `ad-theme-swatch t-${t}` }, h('i'), h('i'), h('i')))),
        saveBar('theme', paint, { note: 'Tema ayarında kaydedilmemiş değişiklik var' }))));
  }
  paint();
  return page('Ana sayfa', 'Duyuru, karşılama metni, oyun sırası, iletişim bilgileri ve renk teması. Değişiklikler kaydedince tüm oyunculara anında yansır.', wrap,
    h('a', { class: 'btn btn-line', href: '/', target: '_blank', rel: 'noopener' }, icon('external-link'), 'Ana sayfayı yeni sekmede aç'));
}

/* ============================== ÖDÜLLER VE ÇARK ============================== */
export async function renderRewards() {
  const weekly = await api.get('/api/admin/weekly');
  const wrap = h('div', { class: 'ad-stack' });
  function wheelCard() {
    const segs = getPath(A.draft, 'wheel.segments') || [];
    const total = segs.reduce((s, x) => s + Number(x.weight || 0), 0) || 1;
    const ev = segs.reduce((s, x) => s + Number(x.amount || 0) * (Number(x.weight || 0) / total), 0);
    const rowInput = (seg, key, step) => {
      const el = h('input', { class: 'input ad-input is-compact', type: 'number', step: String(step), min: '0', value: String(seg[key]) });
      el.addEventListener('input', () => { seg[key] = Number(el.value); markDirty('wheel'); });
      el.addEventListener('change', paint);
      return el;
    };
    return card('Günlük çark', h('div', { class: 'ad-stack' },
      grid(2, field('Durum', toggle('wheel', 'enabled', 'Çark açık')), field('Koşul', toggle('wheel', 'requireVerified', 'Yalnızca e-postası doğrulanmış oyuncular çevirebilir'))),
      table([
        { label: 'Ödül', render: (s) => rowInput(s, 'amount', 50) },
        { label: 'Ağırlık', render: (s) => rowInput(s, 'weight', 0.5) },
        { label: 'Olasılık', num: true, render: (s) => pct((Number(s.weight || 0) / total) * 100, 2) },
        { label: '', render: (s) => h('button', { class: 'icon-btn', type: 'button', disabled: segs.length <= 4, 'aria-label': 'Dilimi sil', on: { click: () => { setPath(A.draft, 'wheel.segments', segs.filter((x) => x !== s)); markDirty('wheel'); paint(); } } }, icon('trash-2')) }
      ], segs),
      h('div', { class: 'ad-row' },
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: segs.length >= 12, on: { click: () => { segs.push({ amount: 100, weight: 1 }); setPath(A.draft, 'wheel.segments', segs); markDirty('wheel'); paint(); } } }, icon('plus'), 'Dilim ekle'),
        h('span', { class: 'ad-hint' }, `Beklenen günlük ödül: ${mc(Math.round(ev))}. Çark en az 4, en çok 12 dilimdir.`)),
      saveBar('wheel', paint, { note: 'Çark ayarında kaydedilmemiş değişiklik var' })));
  }
  function paint() {
    replace(wrap,
      card('Hoş geldin ödülleri', h('div', { class: 'ad-stack' },
        grid(2,
          field('Kayıt ödülü', num('rewards', 'signup', { min: 0, max: 1000000, step: 100, suffix: 'MC' }), 'Hesap oluşturulunca bir kez verilir.'),
          field('E-posta doğrulama ödülü', num('rewards', 'emailVerify', { min: 0, max: 1000000, step: 100, suffix: 'MC' }), 'E-posta doğrulanınca bir kez verilir.')),
        h('h3', { class: 'ad-h3' }, 'Haftalık aktiflik yarışı'),
        grid(4,
          field('Durum', toggle('rewards', 'weekly.enabled', 'Açık')),
          field('1. ödül', num('rewards', 'weekly.prizes.0', { min: 0, step: 100, suffix: 'MC' })),
          field('2. ödül', num('rewards', 'weekly.prizes.1', { min: 0, step: 100, suffix: 'MC' })),
          field('3. ödül', num('rewards', 'weekly.prizes.2', { min: 0, step: 100, suffix: 'MC' }))),
        field('Ödüle girmek için en az haftalık harcama', num('rewards', 'weekly.minWager', { min: 0, step: 500, suffix: 'MC' }), 'Sıralama oyunlarda harcanan MC\'ye göre yapılır; hafta Pazartesi 00:00\'da (TSİ) sıfırlanır ve ödüller otomatik dağıtılır.'),
        saveBar('rewards', paint, { note: 'Ödül ayarlarında kaydedilmemiş değişiklik var' }))),
      wheelCard(),
      card('Bu haftanın sıralaması', table([
        { label: '#', render: (r) => String(r.rank) },
        { label: 'Oyuncu', render: (r) => h('span', { class: 'ad-user' }, avatar({ avatar: r.avatar, frame: r.frame, size: 26 }), h('a', { href: `#/users/${r.uid}` }, r.username)) },
        { label: 'Harcama', num: true, render: (r) => mc(r.wagered) },
        { label: 'Oyun', num: true, render: (r) => fmtNum(r.games || 0) }
      ], weekly.current.slice(0, 20), { empty: 'Bu hafta henüz bahis yok.' }), { sub: `${weekly.weekKey}, sıfırlanma ${when(weekly.resetsAt)}` }),
      card('Geçmiş haftalar', h('div', { class: 'ad-stack' },
        table([
          { label: 'Hafta', key: 'weekKey' },
          { label: 'Durum', render: (w) => chip(w.status === 'done' ? 'Dağıtıldı' : w.status === 'running' ? 'Dağıtılıyor' : w.status, w.status === 'done' ? 'good' : 'warn') },
          { label: 'Kazananlar', render: (w) => (w.winners || []).map((x) => `${x.rank}. ${x.username} (${fmtNum(x.amount)})`).join(', ') || '—' },
          { label: 'Tarih', render: (w) => when(w.doneAt || w.startedAt) }
        ], weekly.history, { empty: 'Henüz dağıtılmış hafta yok.' }),
        h('div', { class: 'ad-row' },
          h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: async (e) => {
            if (!(await confirmDialog({ title: `${weekly.previousWeekKey} ödüllerini dağıt`, body: 'Normalde otomatik yapılır. Daha önce dağıtıldıysa tekrar ödeme yapılmaz.', confirmText: 'Dağıt' }))) return;
            const r = await run(e.currentTarget, () => api.post('/api/admin/weekly/distribute', { weekKey: weekly.previousWeekKey }), 'Dağıtım tamamlandı');
            if (r) location.reload();
          } } }, 'Geçen haftayı elle dağıt')))));
  }
  paint();
  return page('Ödüller ve çark', 'Kayıt ve doğrulama ödülleri, haftalık yarış ve günlük çark.', wrap);
}

/* ============================== PROMOSYON KODLARI ============================== */
export async function renderPromos() {
  const listBox = h('div');
  let suggestion = '';
  const load = async () => {
    const r = await api.get('/api/admin/promos');
    suggestion = r.suggestion;
    if (!code.value) code.placeholder = `Boş bırakırsan: ${suggestion}`;
    replace(listBox, table([
      { label: 'Kod', render: (p) => h('b', { class: 'num' }, p.code) },
      { label: 'Ödül', num: true, render: (p) => mc(p.amount) },
      { label: 'Kullanım', num: true, render: (p) => `${fmtNum(p.uses)} / ${p.maxUses ? fmtNum(p.maxUses) : '∞'}` },
      { label: 'Koşul', render: (p) => [p.minLevel > 1 ? `Seviye ${p.minLevel}+` : '', p.requireVerified ? 'Doğrulanmış' : ''].filter(Boolean).join(', ') || '—' },
      { label: 'Bitiş', render: (p) => (p.expiresAt ? when(p.expiresAt) : 'Süresiz') },
      { label: 'Durum', render: (p) => chip(({ active: 'Aktif', inactive: 'Kapalı', expired: 'Süresi doldu', exhausted: 'Tükendi' })[p.state], p.state === 'active' ? 'good' : '') },
      { label: '', render: (p) => h('span', { class: 'ad-row is-tight' },
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: async (e) => { await run(e.currentTarget, () => api.patch(`/api/admin/promos/${p.code}`, { active: !p.active }), p.active ? 'Kod kapatıldı' : 'Kod açıldı'); load(); } } }, p.active ? 'Kapat' : 'Aç'),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => showClaims(p.code) } }, 'Kullananlar'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Sil', on: { click: async (e) => { if (await confirmDialog({ title: `${p.code} silinsin mi?`, body: 'Kod silinir; daha önce verilen ödüller geri alınmaz.', confirmText: 'Sil', danger: true })) { await run(e.currentTarget, () => api.del(`/api/admin/promos/${p.code}`), 'Kod silindi'); load(); } } } }, icon('trash-2'))) }
    ], r.promos, { empty: 'Henüz promosyon kodu yok.' }));
  };
  const claimsBox = h('div');
  async function showClaims(c) {
    const r = await api.get(`/api/admin/promos/${c}/claims`);
    replace(claimsBox, card(`${c} kullananlar`, table([
      { label: 'Oyuncu', render: (x) => h('a', { href: `#/users/${x.uid}` }, x.username || x.uid) },
      { label: 'Tutar', num: true, render: (x) => mc(x.amount) },
      { label: 'Tarih', render: (x) => when(x.at) }
    ], r.claims, { empty: 'Bu kod henüz kullanılmadı.' })));
    claimsBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  const code = h('input', { class: 'input ad-input', type: 'text', maxlength: '24', autocapitalize: 'characters', 'aria-label': 'Kod' });
  const amount = h('input', { class: 'input ad-input', type: 'number', min: '1', step: '1', value: '500' });
  const maxUses = h('input', { class: 'input ad-input', type: 'number', min: '0', step: '1', value: '100' });
  const minLevel = h('input', { class: 'input ad-input', type: 'number', min: '1', step: '1', value: '1' });
  const hours = h('select', { class: 'input ad-input' }, [[0, 'Süresiz'], [24, '24 saat'], [72, '3 gün'], [168, '7 gün'], [720, '30 gün']].map(([v, l]) => h('option', { value: String(v), selected: v === 168 }, l)));
  const verified = h('input', { type: 'checkbox', checked: A.config?.promo?.requireVerified !== false });
  const note = h('input', { class: 'input ad-input', type: 'text', maxlength: '120', placeholder: 'Örn. Instagram çekilişi' });
  const form = h('form', { class: 'ad-stack', on: { submit: async (e) => {
    e.preventDefault();
    const r = await run(e.submitter, () => api.post('/api/admin/promos', { code: code.value.trim() || undefined, amount: Number(amount.value), maxUses: Number(maxUses.value), minLevel: Number(minLevel.value), durationHours: Number(hours.value), requireVerified: verified.checked, note: note.value }));
    if (r) { toast({ title: `${r.promo.code} oluşturuldu`, body: 'Kodu oyuncularla paylaşabilirsin.', tone: 'ok' }); code.value = ''; note.value = ''; load(); }
  } } },
  grid(3, field('Kod', code, 'Harf, rakam, - ve _; 4–24 karakter'), field('Ödül', amount, 'MC'), field('Kullanım limiti', maxUses, '0 = sınırsız')),
  grid(3, field('En düşük seviye', minLevel), field('Geçerlilik', hours), field('Not', note)),
  h('label', { class: 'ad-toggle' }, h('span', { class: 'switch' }, verified, h('span')), h('span', {}, 'Yalnızca e-postası doğrulanmış oyuncular kullanabilir')),
  h('button', { class: 'btn btn-gold', type: 'submit' }, icon('plus'), 'Kodu oluştur'));
  await load();
  return page('Promosyon kodları', 'Her oyuncu bir kodu yalnızca bir kez kullanabilir. Kullanım ve kazanılan ödüller deftere yazılır.',
    card('Yeni kod', form), card('Kodlar', listBox), claimsBox,
    card('Genel kural', h('div', { class: 'ad-stack' }, toggle('promo', 'requireVerified', 'Yeni kodlarda e-posta doğrulaması varsayılan olarak istensin'), saveBar('promo', null))));
}

/* ============================== SEVİYE ============================== */
export async function renderLevels() {
  const wrap = h('div', { class: 'ad-stack' });
  function paint() {
    const rows = A.levelPreview || [];
    const pick = [1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 45, 50, 60, 65, 70, 80, 85, 90, 100].filter((l) => l <= (A.config.levels.maxLevel || 100));
    const shown = rows.filter((r) => pick.includes(r.level));
    const base = Number(getPath(A.draft, 'levels.base')) || 4000;
    replace(wrap,
      card('Eğri', h('div', { class: 'ad-stack' },
        grid(3,
          field('1. seviye için gereken harcama', num('levels', 'base', { min: 1000, max: 1000000, step: 100, suffix: 'MC' }), `1.000 MC harcama barı %${(Math.round((1000 / base) * 10000) / 100).toLocaleString('tr-TR')} ilerletir. 4.000 MC = %25.`),
          field('Seviye başına artış', num('levels', 'growth', { min: 0, max: 50, step: 0.5, suffix: '%' }), 'Her seviye bir öncekinden bu oranda daha fazla harcama ister.'),
          field('En yüksek seviye', num('levels', 'maxLevel', { min: 10, max: 500, step: 1 }))),
        h('p', { class: 'ad-hint' }, 'Seviye yalnızca oyunlarda yapılan harcamayla (bahis) ilerler; ödüller ve promosyonlar seviye kazandırmaz. Kaydettikten sonra tablo güncellenir.'),
        saveBar('levels', async () => { paint(); }, { note: 'Seviye eğrisinde kaydedilmemiş değişiklik var' }))),
      card('Seviye tablosu', table([
        { label: 'Seviye', render: (r) => h('b', {}, String(r.level)) },
        { label: 'Kademe', key: 'tier' },
        { label: 'Bu seviye için', num: true, render: (r) => (r.required ? mc(r.required) : 'Son seviye') },
        { label: '1.000 MC ile ilerleme', num: true, render: (r) => (r.required ? pct(r.perThousandPct, 2) : '—') },
        { label: 'Bu seviyeye toplam', num: true, render: (r) => mc(r.threshold) }
      ], shown)));
  }
  paint();
  return page('Seviye sistemi', 'XP yok: seviye yalnızca harcanan MC ile yükselir. Çerçeveler ve bot zorluğu seviyeye bağlıdır.', wrap);
}

/* ============================== SOHBET VE ŞİKÂYETLER ============================== */
export async function renderChat(main, _arg, { setRefresh } = {}) {
  const live = h('div');
  const reportsBox = h('div');
  async function load() {
    const r = await api.get('/api/admin/chat');
    replace(live, r.messages.length ? h('ol', { class: 'ad-chat' }, r.messages.slice(0, 80).map((m) => h('li', {},
      avatar({ avatar: m.avatar, frame: m.frame, size: 28 }),
      h('div', {}, h('div', { class: 'ad-chat-meta' }, h('a', { href: `#/users/${m.uid}` }, m.username), h('span', {}, ago(m.at))), h('p', {}, m.text)),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Mesajı sil', on: { click: async (e) => { await run(e.currentTarget, () => api.del(`/api/admin/chat/${m.id}`), 'Mesaj silindi'); load(); } } }, icon('trash-2'))))) : h('div', { class: 'ad-empty' }, 'Genel sohbette mesaj yok.'));
    replace(reportsBox, r.reports.length ? h('div', { class: 'ad-stack' }, r.reports.map((rep) => h('div', { class: 'ad-report' },
      h('div', { class: 'ad-report-head' },
        h('b', {}, `${rep.reporter?.username || 'Oyuncu'} şikâyet etti: ${rep.target?.username || 'oyuncu'}`),
        h('span', { class: 'ad-hint' }, `${rep.reason || 'Şikâyet'}, ${({ global: 'genel sohbet', dm: 'özel mesaj', profile: 'profil', game: 'oyun' })[rep.scope] || ''}, ${ago(rep.at)}`)),
      rep.text ? h('blockquote', { class: 'ad-quote' }, rep.text) : null,
      rep.note ? h('p', { class: 'ad-hint' }, rep.note) : null,
      h('div', { class: 'ad-row' },
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: (e) => resolve(e, rep, 'dismiss') } }, 'Yoksay'),
        rep.messageId ? h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: (e) => resolve(e, rep, 'delete') } }, 'Mesajı sil') : null,
        rep.target?.uid ? h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: (e) => resolve(e, rep, 'mute', { minutes: 60 }) } }, '1 saat sustur') : null,
        rep.target?.uid ? h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: (e) => resolve(e, rep, 'mute', { minutes: 1440 }) } }, '24 saat sustur') : null,
        rep.target?.uid ? h('button', { class: 'btn btn-danger btn-sm', type: 'button', on: { click: async (e) => { if (await confirmDialog({ title: 'Hesabı yasakla', body: `${rep.target?.username || 'Oyuncu'} süresiz yasaklanacak.`, confirmText: 'Yasakla', danger: true })) resolve(e, rep, 'ban'); } } }, 'Yasakla') : null)))) : h('div', { class: 'ad-empty' }, 'Bekleyen şikâyet yok.'));
  }
  async function resolve(e, rep, action, extra = {}) {
    const r = await run(e.currentTarget, () => api.post(`/api/admin/reports/${rep.id}/resolve`, { action, target: rep.target?.uid || undefined, messageId: rep.messageId || undefined, ...extra }), 'Şikâyet kapatıldı');
    if (r) load();
  }
  await load();
  setRefresh?.(load, 10000);
  const wordsInput = h('textarea', { class: 'input ad-input', rows: '4', placeholder: 'Her satıra bir kelime' }, (A.draft.chat.bannedWords || []).join('\n'));
  wordsInput.addEventListener('input', () => { A.draft.chat.bannedWords = wordsInput.value.split('\n').map((w) => w.trim()).filter(Boolean); markDirty('chat'); });
  return page('Sohbet ve şikâyetler', 'Genel sohbet akışı, şikâyet kuyruğu ve sohbet kuralları. Hakaret ve bağlantı filtresi her mesajda otomatik uygulanır.',
    grid(2, card('Bekleyen şikâyetler', reportsBox), card('Genel sohbet', h('div', { class: 'ad-stack' }, live,
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: async (e) => { if (await confirmDialog({ title: 'Sohbeti temizle', body: 'Genel sohbetteki tüm mesajlar silinir.', confirmText: 'Temizle', danger: true })) { await run(e.currentTarget, () => api.post('/api/admin/chat/clear'), 'Sohbet temizlendi'); load(); } } } }, 'Tüm sohbeti temizle')), { sub: '10 saniyede bir yenilenir' })),
    card('Sohbet kuralları', h('div', { class: 'ad-stack' },
      grid(3,
        field('Genel sohbet', toggle('chat', 'enabled', 'Açık')),
        field('Doğrulama', toggle('chat', 'requireVerified', 'Yazmak için e-posta doğrulaması gerekir')),
        field('Bağlantılar', toggle('chat', 'allowLinks', 'Bağlantı paylaşımına izin ver'))),
      grid(3,
        field('Yavaş mod', num('chat', 'slowModeSec', { min: 0, max: 120, suffix: 'sn' }), 'İki mesaj arası en az süre'),
        field('Mesaj uzunluğu', num('chat', 'maxLength', { min: 40, max: 500, suffix: 'karakter' })),
        field('Saklama süresi', num('chat', 'retentionDays', { min: 1, max: 90, suffix: 'gün' }))),
      grid(2,
        field('Özel mesaj', toggle('chat', 'dmFriendsOnly', 'Yalnızca arkadaşlar özel mesaj gönderebilir')),
        field('Özel mesaj saklama', num('chat', 'dmRetentionDays', { min: 1, max: 365, suffix: 'gün' }))),
      field('Ek yasaklı kelimeler', wordsInput, 'Yerleşik Türkçe küfür filtresine ek olarak uygulanır.', { wide: true }),
      saveBar('chat', null, { note: 'Sohbet kurallarında kaydedilmemiş değişiklik var' }))),
    card('Kayıt güvenliği', h('div', { class: 'ad-stack' },
      field('Aynı IP\'den en fazla kayıt (24 saat)', num('security', 'maxSignupsPerIp', { min: 1, max: 100 })),
      saveBar('security', null))));
}

/* ============================== DESTEK ============================== */
export async function renderSupport(main, ticketId) {
  let status = 'active';
  const listBox = h('div');
  const detail = h('div');
  async function load() {
    const r = await api.get(`/api/admin/support?status=${status}`);
    replace(listBox, table([
      { label: 'Konu', render: (t) => h('span', {}, h('b', {}, t.subject), h('small', { class: 'ad-hint' }, ` ${t.category}`)) },
      { label: 'Oyuncu', render: (t) => t.username || t.uid },
      { label: 'Durum', render: (t) => chip(({ open: 'Yanıt bekliyor', answered: 'Yanıtlandı', closed: 'Kapalı' })[t.status] || t.status, t.status === 'open' ? 'warn' : t.status === 'answered' ? 'good' : '') },
      { label: 'Son', render: (t) => ago(t.updatedAt) }
    ], r.tickets, { empty: 'Bu filtrede talep yok.', onRow: (t) => openTicket(t) }));
    if (ticketId) { const t = r.tickets.find((x) => x.id === ticketId); if (t) openTicket(t); ticketId = ''; }
  }
  function openTicket(t) {
    const reply = h('textarea', { class: 'input ad-input', rows: '4', maxlength: '2000', placeholder: 'Yanıtın oyuncuya bildirim olarak gider' });
    replace(detail, card(t.subject, h('div', { class: 'ad-stack' },
      h('p', { class: 'ad-hint' }, h('a', { href: `#/users/${t.uid}` }, t.username || t.uid), ` ${t.email || ''}, ${t.category}, açılış ${when(t.createdAt)}`),
      h('ol', { class: 'ad-thread' }, (t.messages || []).map((m) => h('li', { class: m.from === 'admin' ? 'is-admin' : '' }, h('div', { class: 'ad-thread-meta' }, m.from === 'admin' ? `Destek (${m.by || 'yönetici'})` : (t.username || 'Oyuncu'), ', ', when(m.at)), h('p', {}, m.text)))),
      t.status !== 'closed' ? reply : null,
      h('div', { class: 'ad-row' },
        t.status !== 'closed' ? h('button', { class: 'btn btn-gold', type: 'button', on: { click: async (e) => { const r = await run(e.currentTarget, () => api.post(`/api/admin/support/${t.id}/reply`, { text: reply.value }), 'Yanıt gönderildi'); if (r) { openTicket(r.ticket); load(); } } } }, icon('send'), 'Yanıtla') : null,
        t.status !== 'closed'
          ? h('button', { class: 'btn btn-line', type: 'button', on: { click: async (e) => { const r = await run(e.currentTarget, () => api.post(`/api/admin/support/${t.id}/status`, { status: 'closed' }), 'Talep kapatıldı'); if (r) { openTicket({ ...t, ...r.ticket }); load(); } } } }, 'Kapat')
          : h('button', { class: 'btn btn-line', type: 'button', on: { click: async (e) => { const r = await run(e.currentTarget, () => api.post(`/api/admin/support/${t.id}/status`, { status: 'open' }), 'Talep yeniden açıldı'); if (r) { openTicket({ ...t, ...r.ticket }); load(); } } } }, 'Yeniden aç')))));
    detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  const tabs = h('div', { class: 'tabs', role: 'tablist' }, [['active', 'Aktif'], ['open', 'Yanıt bekleyen'], ['answered', 'Yanıtlanan'], ['closed', 'Kapalı'], ['all', 'Tümü']].map(([v, l]) => h('button', { class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(v === status), on: { click: (e) => { status = v; tabs.querySelectorAll('.tab').forEach((x) => x.setAttribute('aria-selected', String(x === e.currentTarget))); load(); } } }, l)));
  await load();
  return page('Destek talepleri', 'Oyuncu talepleri. Yanıt yazdığında oyuncuya bildirim gider.', grid(2, card('', h('div', { class: 'ad-stack' }, tabs, listBox)), detail));
}

/* ============================== DUYURULAR ============================== */
export async function renderBroadcasts() {
  const listBox = h('div');
  async function load() {
    const r = await api.get('/api/admin/broadcasts');
    replace(listBox, table([
      { label: 'Başlık', render: (b) => h('b', {}, b.title) },
      { label: 'Mesaj', render: (b) => h('span', { class: 'ad-clip' }, b.body) },
      { label: 'Tarih', render: (b) => when(b.at) },
      { label: 'Durum', render: (b) => chip(b.active ? 'Yayında' : 'Kaldırıldı', b.active ? 'good' : '') },
      { label: '', render: (b) => h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: async (e) => { await run(e.currentTarget, () => api.post(`/api/admin/broadcasts/${b.id}/active`, { active: !b.active }), b.active ? 'Duyuru kaldırıldı' : 'Duyuru yeniden yayında'); load(); } } }, b.active ? 'Kaldır' : 'Yayınla') }
    ], r.broadcasts, { empty: 'Henüz duyuru yok.' }));
  }
  const title = h('input', { class: 'input ad-input', type: 'text', maxlength: '90', placeholder: 'Başlık' });
  const body = h('textarea', { class: 'input ad-input', rows: '3', maxlength: '400', placeholder: 'Mesaj' });
  const link = h('input', { class: 'input ad-input', type: 'text', maxlength: '200', placeholder: 'Site içi bağlantı (isteğe bağlı), ör. /games/chess/' });
  await load();
  return page('Duyurular', 'Duyurular tüm oyuncuların bildirim merkezine düşer; çevrimiçi olanlar anında görür. Site üstündeki duyuru çubuğu için Ana sayfa bölümünü kullan.',
    card('Yeni duyuru', h('div', { class: 'ad-stack' }, title, body, link,
      h('button', { class: 'btn btn-gold', type: 'button', on: { click: async (e) => {
        if (!(await confirmDialog({ title: 'Duyuru yayınlansın mı?', body: 'Tüm oyunculara bildirim olarak gönderilir.', confirmText: 'Yayınla' }))) return;
        const r = await run(e.currentTarget, () => api.post('/api/admin/broadcasts', { title: title.value, body: body.value, link: link.value }), 'Duyuru yayınlandı');
        if (r) { title.value = ''; body.value = ''; link.value = ''; load(); }
      } } }, icon('megaphone'), 'Yayınla'))),
    card('Geçmiş duyurular', listBox));
}

/* ============================== BAKIM ============================== */
export async function renderMaintenance() {
  const wrap = h('div', { class: 'ad-stack' });
  function paint() {
    const m = A.config.maintenance;
    replace(wrap,
      m.site ? h('div', { class: 'ad-alert is-warn' }, icon('wrench'), 'Site şu an bakım modunda. Yönetim paneli çalışmaya devam eder.') : null,
      card('Site bakımı', h('div', { class: 'ad-stack' },
        field('Durum', toggle('maintenance', 'site', 'Tüm siteyi bakıma al (oyuncular giriş yapamaz)')),
        field('Bakım mesajı', text('maintenance', 'message', { max: 300, multiline: true, rows: 2 }), '', { wide: true }),
        h('h3', { class: 'ad-h3' }, 'Oyun bazında bakım'),
        grid(3,
          field('Crash', toggle('maintenance', 'games.crash', 'Bakımda')),
          field('Satranç', toggle('maintenance', 'games.chess', 'Bakımda')),
          field('Pişti', toggle('maintenance', 'games.pisti', 'Bakımda'))),
        h('p', { class: 'ad-hint' }, 'Bir oyun bakıma alınınca yeni masa açılamaz, bekleyen masalar kapanır ve bahisler iade edilir; süren oyunlar bitmeye bırakılır. Crash\'te bahis alınmaz, süren tur tamamlanır.'),
        saveBar('maintenance', paint, { note: 'Bakım ayarında kaydedilmemiş değişiklik var' }))));
  }
  paint();
  return page('Bakım modu', 'Siteyi ya da tek bir oyunu geçici olarak kapat.', wrap);
}

/* ============================== DENETİM VE SİSTEM ============================== */
export async function renderAudit() {
  const [a, s] = await Promise.all([api.get('/api/admin/audit?limit=200'), api.get('/api/admin/system')]);
  const filter = h('input', { class: 'input ad-input', type: 'search', placeholder: 'İşlem adına göre süz (ör. user.ban)', 'aria-label': 'Süz' });
  const listBox = h('div');
  const paintList = () => {
    const q = filter.value.trim().toLowerCase();
    replace(listBox, table([
      { label: 'Tarih', render: (e) => when(e.at) },
      { label: 'İşlem', render: (e) => h('code', {}, e.action) },
      { label: 'Yönetici', render: (e) => e.actor?.email || '—' },
      { label: 'Hedef', render: (e) => (e.target && /^[A-Za-z0-9_-]{6,}$/.test(e.target) && e.action.startsWith('user.') ? h('a', { href: `#/users/${e.target}` }, e.target) : e.target || '—') },
      { label: 'IP', render: (e) => e.ip || '—' }
    ], a.entries.filter((e) => !q || e.action.toLowerCase().includes(q)), { empty: 'Kayıt yok.', cls: 'is-scroll' }));
  };
  filter.addEventListener('input', paintList);
  paintList();
  const srv = s.server;
  return page('Denetim ve sistem', 'Tüm yönetici işlemleri, aktif yönetici oturumları ve sunucu durumu.',
    grid(6,
      stat('Çalışma süresi', duration(srv.uptimeSec)),
      stat('Bellek', `${srv.rssMb} MB`),
      stat('Node', srv.node),
      stat('Veritabanı', srv.database === 'firestore' ? 'Firestore' : srv.database === 'memory' ? 'Bellek (geliştirme)' : srv.database),
      stat('Ortam', srv.production ? 'Canlı' : 'Geliştirme'),
      stat('Sunucu kimliği', srv.instanceId.slice(0, 8))),
    card('Aktif yönetici oturumları', table([
      { label: 'Yönetici', key: 'email' },
      { label: 'IP', key: 'ip' },
      { label: 'Giriş', render: (x) => when(x.createdAt) },
      { label: 'Son işlem', render: (x) => ago(x.lastSeen) },
      { label: 'Bitiş', render: (x) => when(x.expiresAt) }
    ], s.sessions)),
    card('Denetim kaydı', h('div', { class: 'ad-stack' }, filter, listBox), { actions: csvButton(() => {
      const q = filter.value.trim().toLowerCase();
      const rows = a.entries.filter((e) => !q || e.action.toLowerCase().includes(q));
      downloadCsv('denetim', [
        { label: 'Tarih', value: (e) => stamp(e.at) },
        { label: 'İşlem', value: (e) => e.action },
        { label: 'Yönetici', value: (e) => e.actor?.email || '' },
        { label: 'Hedef', value: (e) => e.target || '' },
        { label: 'IP', value: (e) => e.ip || '' },
        { label: 'Ayrıntı', value: (e) => (e.details ? JSON.stringify(e.details) : '') }
      ], rows);
    }) }),
    card('Çalışma zamanı olayları', table([
      { label: 'Zaman', render: (e) => when(e.at) },
      { label: 'Düzey', render: (e) => chip(({ error: 'Hata', warn: 'Uyarı', info: 'Bilgi' })[e.level] || e.level, e.level === 'error' ? 'bad' : e.level === 'warn' ? 'warn' : '') },
      { label: 'Kaynak', render: (e) => e.scope || '' },
      { label: 'Olay', render: (e) => e.message || '' }
    ], s.runtime.slice(0, 100), { empty: 'Olay yok.', cls: 'is-scroll' })));
}

