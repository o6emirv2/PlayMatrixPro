/* Yönetim: genel bakış. Her parça ayrı bir yuvada durur; 15 saniyelik yenilemede yalnızca verisi değişen yuva
   yeniden çizilir. Böylece kaydırma, ipucu ve canlı Crash sahnesi yerinden oynamaz, sayılar kaldığı yerden sayar. */
import { h, icon, fmtNum, replace } from '../core/dom.js?v=10';
import { api } from '../core/api.js?v=10';
import { avatar } from '../core/ui.js?v=10';
import { describe as describeFeedItem } from '../home/feed.js?v=10';
import { mountLiveCrash } from '../home/livecrash.js?v=10';
import { page, card, grid, stat, dbStat, table, chip, empty, playerCell, mc, pct, mult, when, duration } from './kit.js?v=10';
import { chartCard, bucketize, clock, spark } from './charts.js?v=10';
import { openPalette } from './palette.js?v=10';

const TIER = { easy: 'Kolay', medium: 'Orta', hard: 'Zor', expert: 'Usta' };
const TIER_TONE = { easy: 'pisti', medium: 'chess', hard: 'weekly', expert: 'crash' };
const WINDOWS = [{ id: '60', label: 'Son 1 saat', minutes: 60, bucket: 2 }, { id: '360', label: 'Son 6 saat', minutes: 360, bucket: 10 }];
let win = (() => { try { return localStorage.getItem('pm_admin_window') || '60'; } catch (_) { return '60'; } })();
const windowOf = () => WINDOWS.find((x) => x.id === win) || WINDOWS[0];
const spanText = (w) => (w.minutes === 60 ? 'son 1 saatte' : 'son 6 saatte');
const fmtMs = (v) => `${String(Math.round(v * 10) / 10).replace('.', ',')} ms`;
const more = (href, label) => h('a', { class: 'btn btn-line btn-sm', href }, label, icon('chevron-right'));

/** Kısayol düğmeleri: en sık yapılan işler tek dokunuşta. */
const QUICK = [
  { icon: 'search', label: 'Oyuncu bul', tone: 'social', run: () => openPalette() },
  { icon: 'megaphone', label: 'Duyuru yayınla', tone: 'crash', href: '#/broadcasts' },
  { icon: 'ticket', label: 'Kod oluştur', tone: 'promo', href: '#/promos' },
  { icon: 'gift', label: 'Çark ve ödüller', tone: 'weekly', href: '#/rewards' },
  { icon: 'bot', label: 'Bot zorluğu', tone: 'wheel', href: '#/bots' },
  { icon: 'wrench', label: 'Bakım modu', tone: 'support', href: '#/maintenance' }
];
const quickBar = () => h('div', { class: 'ad-quick' }, QUICK.map((q) => h(q.href ? 'a' : 'button', { class: 'ad-quick-btn', type: q.href ? null : 'button', href: q.href || null, data: { tone: q.tone }, on: q.run ? { click: (e) => { e.stopPropagation(); q.run(); } } : {} },
  h('span', { class: 'ad-ico', 'aria-hidden': 'true' }, icon(q.icon)), h('span', {}, q.label))));

/**
 * Yuva: `pick(veri)` değişmedikçe yeniden çizilmez. Kullanıcı o an grafiğin üstündeyse ya da klavyeyle içindeyse beklenir.
 * build(veri, first): first ilk çizimde true (açılış animasyonu yalnızca o zaman oynar).
 */
function slot(pick, build, cls = '') {
  const el = h('div', { class: `ad-slot ${cls}`.trim() });
  let last = null;
  return {
    el,
    update(x, force = false) {
      const key = JSON.stringify(pick(x));
      if (key === last) return;
      if (last !== null && !force && el.querySelector('.ch:hover, .ch:focus, .ch-table:hover, .ch-table:focus')) return;
      const first = last === null;
      last = key;
      replace(el, build(x, first));
    }
  };
}

const recentOnline = (x) => x.metrics.items.slice(-40).map((it) => it.online);

function kpis(x) {
  const u = x.users;
  return grid(5,
    stat('Çevrimiçi oyuncu', '', { n: x.online, key: 'dash:online', status: 'live', tone: 'pisti', icon: 'activity', sub: `${fmtNum(x.visitors)} ziyaretçi, ${fmtNum(x.sockets)} bağlantı`, extra: spark(recentOnline(x)) }),
    stat('Toplam kullanıcı', '—', { n: u.total, key: 'dash:total', tone: 'social', icon: 'users', sub: u.newDay === null ? '' : `Son 24 saatte +${fmtNum(u.newDay)}`, href: '#/users' }),
    stat('Bu hafta yeni', '—', { n: u.newWeek, key: 'dash:week', tone: 'wheel', icon: 'user-plus', sub: u.banned ? `${fmtNum(u.banned)} yasaklı hesap` : 'Yasaklı hesap yok' }),
    stat('Bekleyen destek', '', { n: x.pending.tickets, key: 'dash:tickets', status: x.pending.tickets ? 'warn' : '', tone: 'support', icon: 'headset', sub: `${fmtNum(x.pending.ticketsActive)} aktif talep`, href: '#/support' }),
    stat('Bekleyen şikâyet', '', { n: x.pending.reports, key: 'dash:reports', status: x.pending.reports ? 'warn' : '', tone: 'promo', icon: 'flag', sub: x.pending.reports ? 'İnceleme bekliyor' : 'Hepsi incelendi', href: '#/chat' }));
}

const itemsOf = (x) => x.metrics.items.slice(-(windowOf().minutes + 1));

function trends(x, first) {
  const w = windowOf();
  const items = itemsOf(x);
  const last = items[items.length - 1];
  const start = items.find((it) => Number.isFinite(it.crashProfit)) || last;
  const total = (key) => items.reduce((a, it) => a + it[key], 0);
  const wagered = total('wagered'); const paid = total('paid'); const played = total('games');
  const peak = Math.max(...items.map((it) => it.online));
  const change = Number.isFinite(last.crashProfit) && Number.isFinite(start.crashProfit) ? last.crashProfit - start.crashProfit : null;
  return grid(3,
    chartCard({ title: 'Çevrimiçi oyuncular', tone: 'social', icon: 'users', n: last.online, format: fmtNum, note: `${fmtNum(last.sockets)} bağlantı, ${spanText(w)} en çok ${fmtNum(peak)}`, animate: first,
      chart: { points: bucketize(items, 1, (it) => it.online), name: 'Çevrimiçi oyuncular', format: (v) => `${fmtNum(v)} oyuncu` } }),
    chartCard({ title: 'Bahis hacmi', tone: 'wheel', icon: 'coins', n: wagered, format: mc, note: played ? `${fmtNum(played)} el, geri ödeme ${pct(wagered ? (paid / wagered) * 100 : 0)}` : `${spanText(w)} bahis yok`, animate: first,
      chart: { kind: 'bar', points: bucketize(items, w.bucket, (it) => it.wagered), name: `Bahis hacmi, ${w.bucket} dakikalık`, format: mc } }),
    chartCard({ title: 'Crash kasa neti', tone: 'level', icon: 'trending-up', value: '—', n: last.crashProfit, format: mc, note: 'Tüm zamanların toplamı', animate: first,
      delta: change === null ? null : { tone: change > 0 ? 'good' : change < 0 ? 'bad' : 'flat', text: `${change > 0 ? '+' : change < 0 ? '−' : '±'}${mc(Math.abs(change))} ${spanText(w)}` },
      chart: { zero: true, points: bucketize(items, 1, (it) => it.crashProfit), name: 'Crash kasa neti', format: mc } }));
}

/** Sunucudaki gerçek tur; sahne genel bakış açıkken bir kez kurulur, yenilemelerde dokunulmaz. */
function crashStage() {
  return h('div', { class: 'ad-scene', data: { liveCrash: '1', phase: 'idle', tone: 'crash' } },
    h('canvas', { 'aria-hidden': 'true' }),
    h('div', { class: 'ad-scene-read' }, h('b', { class: 'num', data: { lc: 'mult' } }, '…'), h('span', { data: { lc: 'sub' } }, 'Tur bekleniyor')),
    h('span', { class: 'ad-scene-status' }, h('span', { class: 'live-dot' }), h('span', { data: { lc: 'status' } }, 'Bağlanıyor…')));
}
const multChips = (list) => h('div', { class: 'ad-mults' }, list.map((x) => h('span', { class: `ad-mult ${x.point >= 10 ? 'is-high' : x.point >= 2 ? 'is-mid' : 'is-low'}`, title: when(x.at) }, mult(x.point))));

function crashNumbers(x) {
  const c = x.crash;
  return h('div', { class: 'ad-stack' },
    grid(4,
      stat('Oynanan tur', '', { n: c.stats.rounds, key: 'dash:rounds' }),
      stat('Bahis', '', { n: c.stats.bets, key: 'dash:bets' }),
      stat('Ödeme oranı', pct(c.stats.rtpPct)),
      stat('Kasa net', '', { n: c.stats.houseProfit, key: 'dash:house', format: mc, status: c.stats.houseProfit < 0 ? 'bad' : 'good' })),
    c.history.length ? multChips(c.history.slice(0, 14)) : null,
    c.queue.length ? h('p', { class: 'ad-hint' }, `Kuyrukta ${c.queue.length} elle girilmiş tur var: ${c.queue.slice(0, 8).map(mult).join(', ')}`) : null);
}

function tablesNow(x) {
  const line = (game, ic, name, note, n, unit) => h('a', { class: 'ad-now', href: `#/${game}`, data: { tone: game } },
    h('span', { class: 'ad-ico', 'aria-hidden': 'true' }, icon(ic)),
    h('span', { class: 'ad-now-text' }, h('b', {}, name), h('small', {}, note)),
    h('strong', { class: 'num' }, fmtNum(n)), h('span', { class: 'ad-now-unit' }, unit));
  const rooms = (d) => `${fmtNum(d.openRooms)} açık oda, ${fmtNum(d.botGames)} bot oyunu`;
  const { live, blackjack: bj } = x;
  const max = Math.max(1, ...x.activities.map((a) => a.count));
  return h('div', { class: 'ad-stack' }, 
    line('blackjack', 'blackjack', 'BlackJack', bj.wagered ? `${fmtNum(bj.rounds)} el, geri ödeme ${pct(bj.rtpPct)}, kasa net ${mc(bj.houseProfit)}` : 'Henüz bahisli el yok', live.blackjack.players, 'oyuncu'),
    line('chess', 'chess-knight', 'Satranç', rooms(live.chess), live.chess.playing, 'oyun'),
    line('pisti', 'suit-spade', 'Pişti', rooms(live.pisti), live.pisti.playing, 'oyun'),
    h('h3', { class: 'ad-h3' }, 'Oyuncular nerede?'),
    x.activities.length ? h('ul', { class: 'ad-meters' }, x.activities.map((a) => h('li', {}, h('span', {}, a.label), h('span', { class: 'ad-meter' }, h('i', { style: { '--w': `${(a.count / max) * 100}%` } })), h('b', { class: 'num' }, fmtNum(a.count))))) : empty('Şu an çevrimiçi oyuncu yok.', 'users'));
}

function feedList(items) {
  if (!items.length) return empty('Büyük Crash çıkışları, masa galibiyetleri ve seviye atlamaları burada görünür.', 'sparkles');
  return h('ol', { class: 'ad-feed' }, items.map((it) => {
    const d = describeFeedItem(it);
    return h('li', { data: { tone: it.game || it.type } }, h('a', { class: 'ad-feed-row', href: `#/users/${encodeURIComponent(it.uid)}` },
      avatar({ avatar: it.avatar, frame: it.frame, size: 34 }),
      h('span', { class: 'ad-feed-text' }, h('b', {}, it.username), h('span', {}, ...d.text)),
      d.amount ? h('span', { class: 'num ad-feed-amt' }, `+${fmtNum(d.amount)}`) : d.badge ? chip(`Sv. ${d.badge}`, 'gold') : h('span'),
      h('time', { class: 'ad-feed-time' }, clock(it.at))));
  }));
}

function podium(w) {
  if (!w.top.length) return empty('Bu hafta henüz bahis yapılmadı.', 'trophy');
  const best = Math.max(1, w.top[0].wagered);
  return h('ol', { class: 'ad-podium' }, w.top.map((r) => h('li', { class: r.rank <= 3 ? `is-${r.rank}` : '' },
    h('span', { class: 'ad-rank' }, String(r.rank)), avatar({ avatar: r.avatar, frame: r.frame, size: 34 }),
    h('a', { class: 'ad-podium-name', href: `#/users/${encodeURIComponent(r.uid)}` }, h('b', {}, r.username), h('span', { class: 'ad-meter' }, h('i', { style: { '--w': `${(r.wagered / best) * 100}%` } }))),
    h('span', { class: 'num' }, mc(r.wagered)))));
}

const onlineList = (x) => (x.players.length
  ? h('ul', { class: 'ad-online' }, x.players.map((p) => h('li', {}, playerCell(p, { size: 34, online: true, sub: `Seviye ${p.level}, ${p.activityLabel}`, href: `#/users/${encodeURIComponent(p.uid)}` }))),
    x.online > x.players.length ? h('li', { class: 'ad-hint' }, `ve ${fmtNum(x.online - x.players.length)} oyuncu daha`) : null)
  : empty('Şu an çevrimiçi oyuncu yok.', 'users'));

function botTable(x) {
  const rows = [];
  for (const g of ['chess', 'pisti']) for (const [tier, r] of Object.entries(x.bots.games[g])) if (r.games || r.practice) rows.push({ game: g === 'chess' ? 'Satranç' : 'Pişti', tier, ...r });
  return table([
    { label: 'Oyun', render: (r) => h('b', {}, r.game) },
    { label: 'Kademe', render: (r) => h('span', { class: 'ad-tierchip', data: { tone: TIER_TONE[r.tier] } }, TIER[r.tier]) },
    { label: 'Oynanan', num: true, render: (r) => fmtNum(r.games) },
    { label: 'Oyuncu kazanma oranı', num: true, render: (r) => pct(r.winRate) },
    { label: 'Ödeme oranı', num: true, render: (r) => pct(r.rtp) },
    { label: 'Kasa net', num: true, render: (r) => h('span', { class: r.houseNet < 0 ? 'is-neg' : 'is-pos' }, mc(r.houseNet)) }
  ], rows, { empty: 'Henüz bahisli bot oyunu oynanmadı.', emptyIcon: 'bot' });
}

function serverCharts(x, first) {
  const items = itemsOf(x);
  const last = items[items.length - 1];
  return grid(2,
    chartCard({ title: 'Bellek', tone: 'chess', icon: 'database', n: last.rssMb, format: (v) => `${fmtNum(v)} MB`, note: `Yığın ${fmtNum(last.heapMb)} MB`, animate: first,
      chart: { height: 96, points: bucketize(items, 1, (it) => it.rssMb), name: 'Bellek kullanımı', format: (v) => `${fmtNum(v)} MB` } }),
    chartCard({ title: 'Olay döngüsü gecikmesi', tone: 'promo', icon: 'gauge', value: fmtMs(last.lagMs), note: `En yavaş %1: ${fmtMs(last.lagP99Ms)}. 50 ms üstü yavaşlama demektir.`, animate: first,
      chart: { height: 96, points: bucketize(items, 1, (it) => it.lagMs), name: 'Olay döngüsü gecikmesi', format: fmtMs } }));
}

export async function renderDashboard(ctx) {
  let data = await api.get('/api/admin/dashboard');
  const stamp = h('span', {});
  const metricsKey = (x) => [win, itemsOf(x)];
  const slots = {
    alert: slot((x) => x.maintenance.site, (x) => (x.maintenance.site ? h('div', { class: 'ad-alert is-warn' }, icon('wrench'), 'Site bakım modunda. Oyuncular siteye erişemiyor.', h('a', { href: '#/maintenance' }, 'Bakım ayarları')) : null)),
    kpis: slot((x) => [x.online, x.visitors, x.sockets, x.users, x.pending, recentOnline(x)], kpis),
    trends: slot(metricsKey, trends),
    crash: slot((x) => [x.crash.stats, x.crash.history, x.crash.queue], crashNumbers),
    tables: slot((x) => [x.live, x.blackjack, x.activities], tablesNow),
    feed: slot((x) => x.feed, (x) => feedList(x.feed)),
    weekly: slot((x) => x.weekly.top, (x) => podium(x.weekly)),
    online: slot((x) => [x.players, x.online], onlineList),
    bots: slot((x) => x.bots.games, botTable),
    charts: slot(metricsKey, serverCharts),
    server: slot((x) => [Math.floor(x.server.uptimeSec / 60), x.server.storage, x.server.adminConfigured], (x) => grid(5,
      stat('Çalışma süresi', duration(x.server.uptimeSec)),
      stat('Node', x.server.node),
      dbStat(x.server),
      stat('Ortam', x.server.production ? 'Canlı' : 'Geliştirme'),
      stat('Yönetici şifreleri', x.server.adminConfigured ? 'Tanımlı' : 'Eksik', { status: x.server.adminConfigured ? 'good' : 'bad' })))
  };
  const paint = (force = false) => {
    stamp.textContent = `Son güncelleme ${new Date(data.server.serverTime).toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul' })}, 15 saniyede bir yenilenir`;
    for (const s of Object.values(slots)) s.update(data, force);
    ctx.setPending(data.pending);
  };
  const load = async () => {
    const next = await api.get('/api/admin/dashboard').catch(() => null);
    if (!next || !ctx.alive()) return;
    data = next;
    paint();
  };
  const seg = h('div', { class: 'ad-seg', role: 'radiogroup', 'aria-label': 'Grafiklerin zaman aralığı', title: 'Grafikler dakikada bir örneklenir ve sunucu yeniden başlayınca sıfırlanır.' });
  const paintSeg = () => replace(seg, WINDOWS.map((w) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(w.id === win), class: w.id === win ? 'is-on' : '', on: { click: () => {
    if (w.id === win) return;
    win = w.id;
    try { localStorage.setItem('pm_admin_window', win); } catch (_) { /* yoksay */ }
    paintSeg(); paint(true);
  } } }, w.label)));
  paintSeg();
  paint(true);
  ctx.every(load, 15000);
  ctx.onEvent(load);
  ctx.onRefresh(load);

  const stage = crashStage();
  ctx.onLeave(mountLiveCrash(stage, { compact: true }));
  return page('Genel bakış', { text: stamp, actions: seg },
    slots.alert.el,
    quickBar(),
    slots.kpis.el,
    slots.trends.el,
    h('div', { class: 'ad-split' },
      card('Crash', h('div', { class: 'ad-stack' }, stage, slots.crash.el), { tone: 'crash', icon: 'rocket', sub: 'Oyuncuların şu an gördüğü gerçek tur', actions: more('#/crash', 'Kontrol merkezi') }),
      card('Masalar', slots.tables.el, { tone: 'chess', icon: 'layers' })),
    grid(3,
      card('Canlı akış', slots.feed.el, { tone: 'wheel', icon: 'sparkles', sub: 'Ana sayfadaki son büyük anlar' }),
      card('Haftalık yarış', slots.weekly.el, { tone: 'weekly', icon: 'trophy', sub: `Sıfırlanma: ${when(data.weekly.resetsAt)}`, actions: more('#/rewards', 'Ödüller') }),
      card('Çevrimiçi oyuncular', slots.online.el, { tone: 'pisti', icon: 'users' })),
    card('Bot oyunları', slots.bots.el, { tone: 'wheel', icon: 'bot', actions: more('#/bots', 'Zorluk ayarları') }),
    slots.charts.el,
    card('Sunucu', slots.server.el, { tone: 'support', icon: 'server', actions: more('#/audit', 'Denetim ve sistem') }));
}
