/* Yönetim: ana sayfa içeriği ve tema, bakım modu, denetim kaydı ve sistem durumu. */
import { h, icon, fmtNum, replace } from '../core/dom.js?v=10';
import { api } from '../core/api.js?v=10';
import { THEMES } from '../core/ui.js?v=10';
import { A, getPath, setPath, touch, bind, live, page, card, grid, stat, dbStat, table, chip, mc, mult, when, ago, duration, field, text, toggle, select, saveBar, csvButton, stamp, paintIf, minute } from './kit.js?v=10';

const GAMES = [['blackjack', 'BlackJack', 'blackjack'], ['crash', 'Crash', 'rocket'], ['chess', 'Satranç', 'chess-knight'], ['pisti', 'Pişti', 'suit-spade']];
const GAME = Object.fromEntries(GAMES.map(([id, name, ic]) => [id, { name, ic }]));

/* ============================== ANA SAYFA ============================== */
/** Taslağın sitede nasıl görüneceği: duyuru çubuğu, oyun kartları ve tanıtım metni. Yazdıkça güncellenir. */
function homePreview() {
  return live('home', h('div', { class: 'ad-preview', role: 'img', 'aria-label': 'Ana sayfa önizlemesi' }), (el) => {
    const d = A.draft.home;
    const a = d.announcement;
    replace(el,
      h('div', { class: 'ad-preview-bar' }, h('i'), h('i'), h('i'), h('span', {}, location.host)),
      a.enabled && a.text.trim() ? h('div', { class: 'announce', data: { tone: a.tone } }, icon(a.tone === 'danger' ? 'triangle-alert' : 'megaphone', 'i-sm'), a.link ? h('u', {}, a.text) : h('span', {}, a.text)) : null,
      h('div', { class: 'ad-preview-games' }, d.gameOrder.map((g) => h('div', { class: 'ad-preview-game', data: { tone: g } },
        d.gameBadges[g] ? h('em', {}, d.gameBadges[g]) : null, icon(GAME[g].ic), h('b', {}, GAME[g].name)))),
      h('div', { class: 'ad-preview-hero' }, h('small', {}, 'Neden PlayMatrix?'), h('b', {}, d.heroTitle || 'Başlık'), h('p', {}, d.heroText)));
  });
}

function orderEditor() {
  const list = h('ol', { class: 'ad-order' });
  function move(g, by) {
    const order = [...getPath(A.draft, 'home.gameOrder')];
    const i = order.indexOf(g);
    [order[i], order[i + by]] = [order[i + by], order[i]];
    setPath(A.draft, 'home.gameOrder', order);
    paint();
    touch('home');
    // Klavyeyle art arda taşınabilsin diye odak aynı oyunun düğmesinde kalır
    const row = list.querySelector(`[data-game="${g}"]`);
    (row.querySelector(`[data-by="${by}"]:not(:disabled)`) || row.querySelector('button:not(:disabled)'))?.focus();
  }
  function paint() {
    const order = getPath(A.draft, 'home.gameOrder');
    const btn = (g, by, off) => h('button', { class: 'icon-btn', type: 'button', disabled: off, data: { by: String(by) }, title: by < 0 ? 'Yukarı taşı' : 'Aşağı taşı', 'aria-label': `${GAME[g].name}: ${by < 0 ? 'yukarı taşı' : 'aşağı taşı'}`, on: { click: () => move(g, by) } }, icon(by < 0 ? 'chevron-up' : 'chevron-down'));
    replace(list, order.map((g, i) => h('li', { data: { game: g, tone: g } }, h('span', { class: 'ad-ico', 'aria-hidden': 'true' }, icon(GAME[g].ic)), h('b', {}, GAME[g].name), i === 0 ? chip('Öne çıkan') : null, h('span', { class: 'ad-order-actions' }, btn(g, -1, i === 0), btn(g, 1, i === order.length - 1)))));
  }
  return bind('home', list, paint);
}

function themePicker() {
  return h('div', { class: 'ad-themes', role: 'radiogroup', 'aria-label': 'Varsayılan tema' }, THEMES.map((t) => {
    const input = h('input', { type: 'radio', name: 'adTheme', value: t.id });
    input.addEventListener('change', () => { setPath(A.draft, 'theme.default', t.id); touch('theme'); });
    bind('theme', input, () => { input.checked = A.draft.theme.default === t.id; });
    return h('label', { class: 'ad-theme' }, input, h('span', { class: 'ad-theme-sw', style: { '--a': t.swatch[0], '--b': t.swatch[1] }, 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('b', {}, t.name));
  }));
}

export async function renderHome() {
  return page('Ana sayfa', { text: 'Duyuru çubuğu, oyun sırası, tanıtım metni, iletişim bağlantıları ve renk teması. Kaydedince bütün oyunculara anında yansır.',
    actions: h('a', { class: 'btn btn-line btn-sm', href: '/', target: '_blank', rel: 'noopener' }, icon('external-link'), 'Ana sayfayı aç') },
  h('div', { class: 'ad-split' },
    h('div', { class: 'ad-stack is-loose' },
      card('Duyuru çubuğu', h('div', { class: 'ad-stack' },
        field('Durum', toggle('home', 'announcement.enabled', 'Sitenin en üstünde göster')),
        field('Metin', text('home', 'announcement.text', { max: 220, placeholder: 'Örn. Hafta sonu çarkta büyük ödül var' }), 'En çok 220 karakter'),
        grid(2, field('Renk', select('home', 'announcement.tone', [['info', 'Bilgi'], ['gold', 'Kampanya (limon)'], ['danger', 'Uyarı (kırmızı)']])),
          field('Bağlantı (isteğe bağlı)', text('home', 'announcement.link', { max: 300, placeholder: 'https://… ya da /games/crash/' })))), { tone: 'crash', icon: 'megaphone' }),
      card('Tanıtım metni', h('div', { class: 'ad-stack' },
        field('Başlık', text('home', 'heroTitle', { max: 80 })),
        field('Açıklama', text('home', 'heroText', { max: 260, multiline: true, rows: 3 }), 'Ana sayfadaki "Neden PlayMatrix?" bölümünde görünür.')), { tone: 'social', icon: 'sparkles' })),
    card('Önizleme', homePreview(), { tone: 'wheel', icon: 'smartphone', sub: 'Kaydetmeden önce sonucu gör', cls: 'is-sticky' })),
  grid(2,
    card('Oyun sırası ve rozetler', h('div', { class: 'ad-stack' }, orderEditor(),
      grid(2, GAMES.map(([id, name]) => field(`${name} rozeti`, text('home', `gameBadges.${id}`, { max: 16, placeholder: 'Boşsa gösterilmez' }))))), { tone: 'pisti', icon: 'gamepad-2', sub: 'İlk sıradaki oyun büyük kartla öne çıkar' }),
    card('İletişim', h('div', { class: 'ad-stack' },
      field('E-posta', text('home', 'contact.email', { max: 120 })),
      field('Telegram', text('home', 'contact.telegram', { max: 300, placeholder: 'https://t.me/…' })),
      field('Instagram', text('home', 'contact.instagram', { max: 300, placeholder: 'https://www.instagram.com/…' })),
      field('TikTok', text('home', 'contact.tiktok', { max: 300, placeholder: 'https://www.tiktok.com/@…' }))), { tone: 'support', icon: 'mail', sub: 'Boş bırakılan kanal sitede gösterilmez' })),
  h('div', { class: 'ad-card is-bar' }, saveBar('home', { note: 'Ana sayfa içeriğinde kaydedilmemiş değişiklik var', validate: () => (A.draft.home.announcement.enabled && !A.draft.home.announcement.text.trim() ? 'Duyuru çubuğu açık ama metni boş. Metin yaz ya da çubuğu kapat.' : '') })),
  card('Renk teması', h('div', { class: 'ad-stack' }, themePicker(), toggle('theme', 'allowUserChoice', 'Oyuncular kendi temasını seçebilir'),
    saveBar('theme', { note: 'Tema ayarında kaydedilmemiş değişiklik var' })), { tone: 'level', icon: 'palette', sub: 'Tema seçmemiş oyuncular bu görünümle açar' }));
}

/* ============================== BAKIM ============================== */
export async function renderMaintenance() {
  const rows = [['site', 'server', 'Tüm site', 'Oyuncular giriş yapamaz, bakım ekranını görür. Yönetim paneli çalışmaya devam eder.', 'support'],
    ['games.blackjack', 'blackjack', 'BlackJack', 'Yeni el açılmaz, süren el tamamlanır ve ödenir.', 'blackjack'],
    ['games.crash', 'rocket', 'Crash', 'Yeni bahis alınmaz, süren tur tamamlanır.', 'crash'],
    ['games.chess', 'chess-knight', 'Satranç', 'Yeni oda açılmaz, bekleyen odalar kapanır ve bahisler iade edilir.', 'chess'],
    ['games.pisti', 'suit-spade', 'Pişti', 'Yeni oda açılmaz, bekleyen odalar kapanır ve bahisler iade edilir.', 'pisti']];
  const names = (m) => (m.site ? ['Tüm site'] : GAMES.filter(([id]) => m.games[id]).map(([, name]) => name));
  const now = live('maintenance', h('div', { class: 'ad-slot' }), (el) => {
    const off = names(A.config.maintenance);
    replace(el, h('div', { class: `ad-alert ${off.length ? 'is-warn' : 'is-good'}` }, icon(off.length ? 'wrench' : 'circle-check'), off.length ? `Şu an bakımda: ${off.join(', ')}.` : 'Şu an her şey açık. Bakımda olan bir bölüm yok.'));
  });
  return page('Bakım modu', 'Siteyi ya da tek bir oyunu geçici olarak kapat. Süren oyunlar yarıda kesilmez.',
    now,
    card('Bakım anahtarları', h('div', { class: 'ad-stack' },
      h('div', { class: 'ad-switches' }, rows.map(([path, ic, name, info, tone]) => {
        const box = toggle('maintenance', path, '');
        box.querySelector('input').setAttribute('aria-label', `${name} bakımda`);
        const state = h('span', { class: 'ad-chip' });
        const row = h('div', { class: 'ad-switchrow', data: { tone } }, h('span', { class: 'ad-ico', 'aria-hidden': 'true' }, icon(ic)), h('div', {}, h('b', {}, name), h('p', {}, info)), state, box);
        return live('maintenance', row, () => { const on = !!getPath(A.draft, `maintenance.${path}`); row.classList.toggle('is-on', on); state.textContent = on ? 'Bakımda' : 'Açık'; state.className = `ad-chip ${on ? 'is-warn' : 'is-good'}`; });
      })),
      field('Oyuncuya gösterilecek mesaj', text('maintenance', 'message', { max: 300, multiline: true, rows: 2 }), 'Bakım ekranında başlığın altında görünür.'),
      saveBar('maintenance', { note: 'Bakım ayarında kaydedilmemiş değişiklik var', confirm: () => (A.draft.maintenance.site && !A.config.maintenance.site ? { title: 'Site bakıma alınsın mı?', body: 'Bütün oyuncular bakım ekranını görür ve sen kapatana kadar siteye giremez.', confirmText: 'Bakıma al', danger: true } : null) })), { tone: 'weekly', icon: 'wrench' }));
}

/* ============================== DENETİM VE SİSTEM ============================== */
/** İşlem kodu → [okunur ad, grup]. */
const ACTIONS = {
  'admin.login.success': ['Panele giriş yapıldı', 'giris'], 'admin.login.failed': ['Hatalı giriş denemesi', 'giris'], 'admin.login.denied': ['Yetkisiz giriş denemesi', 'giris'], 'admin.logout': ['Panelden çıkıldı', 'giris'],
  'config.update': ['Ayar kaydedildi', 'ayar'], 'config.reset': ['Ayar varsayılana döndü', 'ayar'], 'maintenance.update': ['Bakım ayarı değişti', 'ayar'],
  'user.update': ['Profil düzenlendi', 'oyuncu'], 'user.balance.add': ['Bakiye eklendi', 'oyuncu'], 'user.balance.remove': ['Bakiye düşüldü', 'oyuncu'], 'user.balance.set': ['Bakiye ayarlandı', 'oyuncu'], 'user.level': ['Seviye ayarlandı', 'oyuncu'],
  'user.ban': ['Hesap yasaklandı', 'oyuncu'], 'user.unban': ['Yasak kaldırıldı', 'oyuncu'], 'user.mute': ['Oyuncu susturuldu', 'oyuncu'], 'user.unmute': ['Susturma kaldırıldı', 'oyuncu'], 'user.revoke': ['Oturumlar kapatıldı', 'oyuncu'], 'user.kick': ['Bağlantı kesildi', 'oyuncu'],
  'user.verifyEmail': ['E-posta elle doğrulandı', 'oyuncu'], 'user.notify': ['Bildirim gönderildi', 'oyuncu'], 'user.delete': ['Hesap silindi', 'oyuncu'],
  'promo.create': ['Promosyon kodu oluşturuldu', 'ekonomi'], 'promo.update': ['Promosyon kodu düzenlendi', 'ekonomi'], 'promo.delete': ['Promosyon kodu silindi', 'ekonomi'], 'weekly.distribute': ['Haftalık ödül dağıtıldı', 'ekonomi'],
  'blackjack.pause': ['BlackJack durduruldu', 'oyun'], 'blackjack.resume': ['BlackJack devam ettirildi', 'oyun'], 'blackjack.resetStats': ['BlackJack istatistikleri sıfırlandı', 'oyun'],
  'crash.next': ['Crash: sonraki çarpan', 'oyun'], 'crash.queue': ['Crash: kuyruk değişti', 'oyun'], 'crash.force': ['Crash: tur elle bitirildi', 'oyun'], 'crash.pause': ['Crash durduruldu', 'oyun'], 'crash.resume': ['Crash devam ettirildi', 'oyun'], 'crash.resetStats': ['Crash istatistikleri sıfırlandı', 'oyun'],
  'table.close': ['Oda kapatıldı', 'oyun'], 'bots.resetStats': ['Bot istatistikleri sıfırlandı', 'oyun'],
  'chat.delete': ['Sohbet mesajı silindi', 'topluluk'], 'chat.clear': ['Sohbet temizlendi', 'topluluk'], 'report.resolve': ['Şikâyet kapatıldı', 'topluluk'], 'support.reply': ['Destek yanıtı gönderildi', 'topluluk'], 'support.status': ['Destek talebi durumu', 'topluluk'], 'broadcast.create': ['Duyuru yayınlandı', 'topluluk'], 'broadcast.active': ['Duyuru durumu değişti', 'topluluk']
};
/** Sunucu olaylarının kaynağı. */
const SOURCE = { admin: 'Yönetici girişi', http: 'İstek', process: 'Sunucu' };
const NOT_DISTRIBUTED = { disabled: 'yarış kapalı', running: 'dağıtım sürüyor' };
const GROUPS = [['', 'Tüm işlemler'], ['giris', 'Giriş'], ['oyuncu', 'Oyuncular'], ['oyun', 'Oyunlar'], ['ekonomi', 'Ekonomi'], ['topluluk', 'Topluluk'], ['ayar', 'Ayarlar']];
const GROUP_TONE = { giris: 'support', oyuncu: 'social', oyun: 'crash', ekonomi: 'weekly', topluluk: 'promo', ayar: 'level' };
const SECTION = { home: 'ana sayfa', theme: 'tema', rewards: 'ödüller', wheel: 'çark', promo: 'promosyon', levels: 'seviye', chat: 'sohbet', security: 'kayıt güvenliği', maintenance: 'bakım', games: 'oyunlar', 'games.blackjack': 'BlackJack', 'games.crash': 'Crash', 'games.chess': 'Satranç', 'games.pisti': 'Pişti', 'games.chess.bot': 'Satranç botu', 'games.pisti.bot': 'Pişti botu' };
const VERDICT = { dismiss: 'yoksayıldı', mute: 'susturuldu', ban: 'yasaklandı', delete: 'mesaj silindi' };
const TICKET = { open: 'açık', answered: 'yanıtlandı', closed: 'kapalı' };
const actionName = (a) => ACTIONS[a]?.[0] || a;
const groupOf = (a) => ACTIONS[a]?.[1] || '';
/** Ayar yamasındaki bölümlerin okunur adları: { games: { crash: … } } → "Crash". */
const patchNames = (patch) => Object.keys(patch || {}).flatMap((k) => (k === 'games' ? Object.entries(patch.games).map(([g, v]) => (v?.bot && Object.keys(v).length === 1 ? SECTION[`games.${g}.bot`] : SECTION[`games.${g}`] || g)) : [SECTION[k] || k]));

/** Kaydın ayrıntısını tek satırlık metne çevirir. */
function detailOf(e) {
  const d = e.details || {};
  switch (e.action) {
    case 'config.update': return patchNames(d.patch).join(', ');
    case 'config.reset': return SECTION[e.target] || e.target || '';
    case 'maintenance.update': return [d.site === undefined ? '' : `site ${d.site ? 'bakımda' : 'açık'}`, ...Object.entries(d.games || {}).map(([g, on]) => `${GAME[g]?.name || g} ${on ? 'bakımda' : 'açık'}`)].filter(Boolean).join(', ');
    case 'user.balance.add': case 'user.balance.remove': case 'user.balance.set': return `${mc(d.amount)}${d.note ? `, ${d.note}` : ''}, yeni bakiye ${mc(d.balance)}`;
    case 'user.level': return d.level ? `Seviye ${d.level}` : '';
    case 'user.ban': return [d.banUntil ? `bitiş ${when(d.banUntil)}` : 'süresiz', d.banReason || d.reason].filter(Boolean).join(', ');
    case 'user.mute': return [d.mutedUntil ? `bitiş ${when(d.mutedUntil)}` : '', d.reason].filter(Boolean).join(', ');
    case 'user.notify': case 'broadcast.create': return d.title || '';
    case 'broadcast.active': return d.active ? 'yayında' : 'kaldırıldı';
    case 'promo.create': return `${mc(d.amount)}, ${d.maxUses ? `${fmtNum(d.maxUses)} kullanım` : 'sınırsız'}`;
    case 'promo.update': return Object.entries(d).map(([k, v]) => ({ active: v ? 'açıldı' : 'kapatıldı', amount: mc(v), maxUses: v ? `${fmtNum(v)} kullanım` : 'sınırsız', minLevel: `seviye ${v}+`, expiresAt: v ? `bitiş ${when(v)}` : 'süresiz' })[k]).filter(Boolean).join(', ');
    case 'weekly.distribute': return d.skipped ? NOT_DISTRIBUTED[d.reason] || 'zaten dağıtılmış' : (d.winners || []).map((w) => `${w.rank}. ${w.username}`).join(', ') || 'kazanan yok';
    case 'crash.next': return `${mult(d.point)}, ${d.where === 'live' ? 'bu tura' : 'kuyruğa'}`;
    case 'crash.queue': return (d.points || []).length ? d.points.map(mult).join(', ') : 'kuyruk temizlendi';
    case 'report.resolve': return VERDICT[d.action] || '';
    case 'support.status': return TICKET[d.status] || '';
    case 'admin.login.failed': return d.step === 'pin' ? 'PIN hatalı' : 'şifre hatalı';
    case 'admin.login.denied': return 'yönetici değil';
    default: {
      const flat = Object.entries(d).filter(([, v]) => v !== null && v !== '' && typeof v !== 'object');
      return flat.map(([k, v]) => `${k}: ${v}`).join(', ');
    }
  }
}
function targetOf(e) {
  if (!e.target || e.action.startsWith('config.')) return '—';
  const link = (href, label) => h('a', { class: 'ad-link', href }, label);
  if (e.action === 'user.delete') return h('span', { class: 'ad-clip' }, e.target);
  if (e.action.startsWith('user.')) return link(`#/users/${encodeURIComponent(e.target)}`, 'Oyuncuyu aç');
  if (e.action.startsWith('support.')) return link(`#/support/${encodeURIComponent(e.target)}`, 'Talebi aç');
  if (e.action === 'report.resolve') return e.details?.target ? link(`#/users/${encodeURIComponent(e.details.target)}`, 'Oyuncuyu aç') : '—';
  if (e.action.startsWith('promo.') || e.action.startsWith('weekly.')) return h('b', { class: 'num' }, e.target);
  if (e.action === 'table.close') return GAME[e.target.split(':')[0]]?.name || e.target;
  return '—';
}

export async function renderAudit(ctx) {
  let entries = []; let sys = null; let group = '';
  const facts = h('div'); const sessions = h('div'); const listBox = h('div'); const events = h('div');
  const search = h('input', { class: 'input ad-search', type: 'search', placeholder: 'İşlem, yönetici, IP ya da ayrıntıda ara', 'aria-label': 'Denetim kaydında ara' });
  const pick = h('select', { class: 'input ad-input', 'aria-label': 'İşlem grubu' }, GROUPS.map(([v, l]) => h('option', { value: v }, l)));
  const fold = (s) => String(s || '').replace(/\u00a0/g, ' ').toLocaleLowerCase('tr-TR');
  const rows = () => {
    const q = fold(search.value.trim());
    return entries.filter((e) => (!group || groupOf(e.action) === group) && (!q || fold([actionName(e.action), e.action, e.actor?.email, e.ip, e.target, detailOf(e)].join(' ')).includes(q)));
  };
  const paintList = () => {
    const list = rows();
    paintIf(listBox, [list.map((e) => e.id), group], () => table([
      { label: 'Tarih', render: (e) => when(e.at) },
      { label: 'İşlem', render: (e) => h('span', { class: 'ad-act', data: { tone: GROUP_TONE[groupOf(e.action)] || 'support' }, title: e.action }, h('i'), actionName(e.action)) },
      { label: 'Ayrıntı', wide: true, render: (e) => { const d = detailOf(e); return h('span', { class: 'ad-clip', title: d || null }, d || '—'); } },
      { label: 'Hedef', render: targetOf },
      { label: 'Yönetici', render: (e) => h('span', { class: 'ad-two' }, h('span', {}, e.actor?.email || '—'), e.ip ? h('small', {}, e.ip) : null) }
    ], list, { empty: 'Bu süzgece uyan kayıt yok.', emptyIcon: 'search', cls: 'is-scroll' }));
  };
  const paint = () => {
    const srv = sys.server;
    paintIf(facts, [Math.floor(srv.uptimeSec / 60), srv.rssMb, srv.storage], () => grid(6,
      stat('Çalışma süresi', duration(srv.uptimeSec)), stat('Bellek', `${fmtNum(srv.rssMb)} MB`), stat('Node', srv.node), dbStat(srv), stat('Ortam', srv.production ? 'Canlı' : 'Geliştirme'), stat('Sunucu kimliği', srv.instanceId.slice(0, 8))));
    paintIf(sessions, [sys.sessions, minute()], () => table([
      { label: 'Yönetici', render: (x) => h('span', { class: 'ad-two' }, h('span', {}, x.email), x.ip ? h('small', {}, x.ip) : null) }, { label: 'Giriş', render: (x) => when(x.createdAt) }, { label: 'Son işlem', render: (x) => ago(x.lastSeen) }, { label: 'Bitiş', render: (x) => when(x.expiresAt) }
    ], sys.sessions, { empty: 'Açık yönetici oturumu yok.', emptyIcon: 'shield-check' }));
    paintIf(events, sys.runtime, () => table([
      { label: 'Zaman', render: (e) => when(e.at) },
      { label: 'Düzey', render: (e) => chip(e.level === 'error' ? 'Hata' : 'Uyarı', e.level === 'error' ? 'bad' : 'warn') },
      { label: 'Kaynak', render: (e) => SOURCE[e.scope] }, { label: 'Olay', wide: true, render: (e) => e.message }
    ], sys.runtime, { empty: 'Sunucu başladığından beri uyarı ya da hata yok.', emptyIcon: 'circle-check', cls: 'is-scroll' }));
    paintList();
  };
  const fetchAll = async () => { const [a, s] = await Promise.all([api.get('/api/admin/audit'), api.get('/api/admin/system')]); entries = a.entries; sys = s; };
  await fetchAll();
  paint();
  search.addEventListener('input', paintList);
  pick.addEventListener('change', () => { group = pick.value; paintList(); });
  const reload = async () => { try { await fetchAll(); if (ctx.alive()) paint(); } catch (_) { /* mevcut görünüm kalır */ } };
  ctx.every(reload, 30000);
  ctx.onRefresh(reload);
  return page('Denetim ve sistem', 'Bütün yönetici işlemleri, açık yönetici oturumları ve sunucunun durumu.',
    facts,
    card('Denetim kaydı', h('div', { class: 'ad-stack' }, h('div', { class: 'ad-toolbar' }, search, pick), listBox), { tone: 'support', icon: 'shield-check', actions: csvButton('denetim', [
      { label: 'Tarih', value: (e) => stamp(e.at) }, { label: 'İşlem', value: (e) => actionName(e.action) }, { label: 'Kod', value: (e) => e.action }, { label: 'Ayrıntı', value: detailOf }, { label: 'Hedef', value: (e) => e.target || '' }, { label: 'Yönetici', value: (e) => e.actor?.email || '' }, { label: 'IP', value: (e) => e.ip || '' }
    ], rows) }),
    grid(2,
      card('Açık yönetici oturumları', sessions, { tone: 'social', icon: 'key-round' }),
      card('Sunucu olayları', events, { tone: 'crash', icon: 'activity', sub: 'Yalnızca uyarı ve hatalar; sunucu yeniden başlayınca sıfırlanır' })));
}
