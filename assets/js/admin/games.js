/* Yönetim: Crash kontrol merkezi, Satranç / Pişti ayarları ve masaları, bot zorlukları. */
import { h, icon, fmtNum, replace } from '../core/dom.js?v=10';
import { api } from '../core/api.js?v=10';
import { serverNow } from '../core/config.js?v=10';
import { onSocket } from '../core/socket.js?v=10';
import { toast } from '../core/ui.js?v=10';
import { multFor, timeFor } from '../games/crash-scene.js?v=10';
import { mountLiveCrash } from '../home/livecrash.js?v=10';
import { A, getPath, page, card, grid, stat, table, chip, empty, playerCell, mc, pct, mult, when, ago, run, action, field, num, toggle, select, checks, rowsEditor, showIf, saveBar, paintIf, minute } from './kit.js?v=10';

const TIERS = ['easy', 'medium', 'hard', 'expert'];
const TIER = { easy: 'Kolay', medium: 'Orta', hard: 'Zor', expert: 'Usta' };
const TIER_TONE = { easy: 'pisti', medium: 'chess', hard: 'weekly', expert: 'crash' };
const TIER_NOTE = { easy: 'Yeni oyunculara', medium: 'Alışmış oyunculara', hard: 'Deneyimlilere', expert: 'En iyilere' };
const PHASE = { betting: 'Bahis alınıyor', running: 'Tur sürüyor', crashed: 'Tur bitti', idle: 'Beklemede', paused: 'Durduruldu' };
const SOURCE = { edge: 'Kasa avantajı', table: 'Risk tablosu', manual: 'Elle, kuyruktan', 'manual-live': 'Elle, bu tura' };

/* ============================== CRASH ============================== */
/**
 * Toplu çarpan metnini ayırır. "1.5, 2, 10", "1,5 2,5 3", "1,5; 2,5" ve "1.5,2,10" çalışır;
 * tek başına "2,5" ondalık sayıdır. Anlaşılamayan parça NaN olarak döner, sessizce atlanmaz.
 */
function parsePoints(raw) {
  const t = raw.trim().replace(/\s*,\s+|\s+,\s*/g, ';').replace(/^;+|;+$/g, '');
  if (!t) return [];
  const parts = /[;\s]/.test(t) ? t.split(/[;\s]+/) : t.includes('.') || (t.match(/,/g) || []).length > 1 ? t.split(',') : [t];
  return parts.filter(Boolean).map((p) => Number(p.replace(/x$/i, '').replace(',', '.')));
}

export async function renderCrash(ctx) {
  let state = (await api.get('/api/admin/crash')).state;
  const S = 'games.crash';
  const top = () => A.config.games.crash.maxMultiplier;

  /* ---- Canlı sahne ve gösterge şeridi ---- */
  const stage = h('div', { class: 'ad-scene is-big', data: { liveCrash: '1', phase: 'idle' } },
    h('canvas', { 'aria-hidden': 'true' }),
    h('div', { class: 'ad-scene-read' }, h('b', { class: 'num', data: { lc: 'mult' } }, '…'), h('span', { data: { lc: 'sub' } }, 'Tur bekleniyor')),
    h('span', { class: 'ad-scene-status' }, h('span', { class: 'live-dot' }), h('span', { data: { lc: 'status' } }, 'Bağlanıyor…')));
  const out = (label) => { const b = h('b', { class: 'num' }, '—'); const small = h('small', {}, ''); return { el: h('div', { class: 'ad-read' }, h('span', {}, label), b, small), b, small }; };
  const point = out('Bu turun noktası');
  const eta = out('Patlamaya');
  const stake = out('Turdaki bahis');
  const risk = out('Şu an çıkılsa ödenecek');
  const progress = h('i');
  const reads = h('div', { class: 'ad-reads' }, point.el, eta.el, stake.el, risk.el, h('span', { class: 'ad-reads-bar', 'aria-hidden': 'true' }, progress));
  const set = (o, value, small = '') => { if (o.b.textContent !== value) o.b.textContent = value; if (o.small.textContent !== small) o.small.textContent = small; };

  function paintReads() {
    const r = state.round;
    const running = state.phase === 'running' && r?.startedAt;
    const passed = running ? Math.max(0, serverNow() - r.startedAt) : 0;
    const now = running ? multFor(passed, r.speed, state.maxMultiplier) : 1;
    set(point, r ? mult(r.crashPoint) : '—', r ? SOURCE[r.source] : '');
    if (running) {
      const total = timeFor(r.crashPoint, r.speed);
      set(eta, `${(Math.max(0, total - passed) / 1000).toFixed(1).replace('.', ',')} sn`, `${(total / 1000).toFixed(1).replace('.', ',')} saniyelik uçuş`);
      progress.style.setProperty('--w', `${Math.min(100, (passed / Math.max(1, total)) * 100)}%`);
    } else {
      set(eta, state.phase === 'betting' && r ? `${(Math.max(0, r.countdownEndsAt - serverNow()) / 1000).toFixed(1).replace('.', ',')} sn` : '—', state.phase === 'betting' ? 'kalkışa kalan' : '');
      progress.style.setProperty('--w', state.phase === 'crashed' ? '100%' : '0%');
    }
    const open = state.bets.filter((b) => !b.cashedAt);
    set(stake, mc(state.bets.reduce((a, b) => a + b.amount, 0)), `${fmtNum(state.bets.length)} bahis, ${fmtNum(open.length)} açık`);
    set(risk, state.phase === 'crashed' ? '—' : mc(Math.floor(open.reduce((a, b) => a + b.amount * now, 0))), state.phase === 'crashed' ? 'tur bitti' : 'açık bahisler');
  }

  /* ---- Kontrol, kuyruk, bahisler, geçmiş, istatistik ---- */
  const presetsBox = h('div'); const controls = h('div'); const queueBox = h('div'); const betsBox = h('div'); const historyBox = h('div'); const statsBox = h('div');
  const post = (path, body) => () => api.post(`/api/admin/crash/${path}`, body || {});
  const took = (r) => { if (r?.state) { state = r.state; paint(); } };
  const setQueue = (points) => post('queue', { points })();

  function paint() {
    const s = state;
    paintReads();
    const stopping = s.paused || s.pauseRequested;
    paintIf(controls, [s.phase === 'running', stopping, s.paused, s.phase], () => h('div', { class: 'ad-control' },
      h('p', { class: `ad-phase is-${s.paused ? 'paused' : s.phase}` }, h('span', { class: 'ad-dot' }), s.paused ? 'Durduruldu' : PHASE[s.phase], s.pauseRequested && !s.paused ? h('small', {}, 'Bu tur bitince duracak') : null),
      stopping
        ? action('Devam ettir', { icon: 'play', variant: 'btn-gold', sm: false, call: post('resume'), ok: 'Crash yeniden başladı', after: took })
        : action('Durdur', { icon: 'pause', sm: false, call: post('pause'), ok: 'Tur bitince duracak', after: took }),
      action('Şimdi patlat', { icon: 'zap', variant: 'btn-danger', sm: false, disabled: s.phase !== 'running', confirm: { title: 'Turu şimdi bitir', body: 'Süren tur o anki çarpanda patlar. Çıkış yapmamış bahisler kaybeder.', confirmText: 'Şimdi patlat', danger: true }, call: post('force'), ok: 'Tur bitirildi', after: took })));
    // Tavan ayarı değişince hazır çarpanlar da değişir
    paintIf(presetsBox, top(), () => h('div', { class: 'ad-stack' },
      h('div', { class: 'ad-presets', role: 'group', 'aria-label': 'Hazır çarpanlar' }, [1, 1.2, 1.5, 2, 3, 5, 10].filter((v) => v <= top()).map((v) => h('button', { type: 'button', on: { click: () => { nextInput.value = String(v).replace('.', ','); nextInput.focus(); } } }, mult(v)))),
      nextForm,
      h('p', { class: 'ad-hint' }, `Bahisler açıkken bu tura uygulanır; tur başladıysa kuyruğun başına eklenir. En çok ${mult(top())}.`)));
    paintIf(queueBox, s.queue, () => h('div', { class: 'ad-stack' },
      s.queue.length
        ? h('ol', { class: 'ad-queue' }, s.queue.map((p, i) => h('li', {}, h('small', {}, String(i + 1)), h('b', { class: 'num' }, mult(p)),
          h('button', { type: 'button', title: 'Kuyruktan çıkar', 'aria-label': `${i + 1}. sıradaki ${mult(p)} değerini kuyruktan çıkar`, on: { click: async (e) => took(await run(e.currentTarget, () => setQueue(s.queue.filter((_, k) => k !== i)), 'Kuyruktan çıkarıldı')) } }, icon('x', 'i-xs')))))
        : h('p', { class: 'ad-hint' }, 'Kuyruk boş. Turlar seçili moda göre rastgele belirlenir.'),
      s.queue.length > 1 ? h('div', { class: 'ad-row' }, action('Kuyruğu temizle', { icon: 'trash-2', variant: 'btn-ghost', call: () => setQueue([]), ok: 'Kuyruk temizlendi', after: took })) : null));
    paintIf(betsBox, [s.bets, s.phase === 'crashed'], () => table([
      { label: 'Oyuncu', render: (b) => playerCell(b, { size: 28, href: `#/users/${encodeURIComponent(b.uid)}` }) },
      { label: 'Bahis', num: true, render: (b) => mc(b.amount) },
      { label: 'Otomatik çıkış', num: true, render: (b) => (b.autoCashout ? mult(b.autoCashout) : '—') },
      { label: 'Sonuç', num: true, render: (b) => (b.cashedAt ? h('span', { class: 'is-pos' }, `${mult(b.cashedAt)}, ${mc(b.payout)}`) : s.phase === 'crashed' ? h('span', { class: 'is-neg' }, 'Kaybetti') : chip('Uçuyor', 'good')) }
    ], s.bets, { empty: 'Bu turda bahis yok.', emptyIcon: 'rocket' }));
    paintIf(historyBox, s.history, () => (s.history.length
      ? h('div', { class: 'ad-mults is-wide' }, s.history.map((x) => h('span', { class: `ad-mult ${x.point >= 10 ? 'is-high' : x.point >= 2 ? 'is-mid' : 'is-low'} ${x.source.startsWith('manual') ? 'is-manual' : ''}`, title: `${when(x.at)}, ${SOURCE[x.source]}, ${x.bets} bahis` }, mult(x.point))))
      : empty('Henüz tamamlanan tur yok.', 'history')));
    const st = s.stats;
    paintIf(statsBox, st, () => grid(6,
      stat('Oynanan tur', '', { n: st.rounds, key: 'cr:rounds' }),
      stat('Bahis', '', { n: st.bets, key: 'cr:bets' }),
      stat('Toplam bahis', '', { n: st.wagered, key: 'cr:wagered', format: mc }),
      stat('Toplam ödeme', '', { n: st.paid, key: 'cr:paid', format: mc }),
      stat('Ödeme oranı', pct(st.rtpPct), { status: st.rtpPct > 100 ? 'bad' : '', sub: st.rtpPct > 100 ? 'Kasa zarar ediyor' : 'Oyunculara dönen pay' }),
      stat('Kasa net', '', { n: st.houseProfit, key: 'cr:house', format: mc, status: st.houseProfit < 0 ? 'bad' : 'good', sub: `${when(st.since)} tarihinden beri` })));
  }

  /* ---- Elle çarpan ---- */
  const nextInput = h('input', { class: 'input ad-input', type: 'text', inputmode: 'decimal', placeholder: 'Örn. 2,50', 'aria-label': 'Sonraki çarpan' });
  const checkPoint = (p) => (!Number.isFinite(p) ? 'Geçerli bir çarpan yaz, ör. 2,50.' : p < 1 || p > top() ? `Çarpan 1,00x ile ${mult(top())} arasında olmalı.` : '');
  const applyNext = async (e) => {
    e.preventDefault();
    const p = parsePoints(nextInput.value)[0] ?? NaN;
    const problem = checkPoint(p);
    if (problem) { toast({ title: problem, tone: 'error' }); nextInput.focus(); return; }
    const r = await run(e.submitter, post('next', { point: p }));
    if (!r) return;
    toast(r.where === 'live' ? { title: `Bu tur ${mult(p)} değerinde patlayacak`, tone: 'ok' } : { title: `${mult(p)} kuyruğun başına eklendi`, body: 'Tur başladığı için bir sonraki tura uygulanır.', tone: 'ok' });
    nextInput.value = '';
    took(r);
  };
  const multiInput = h('input', { class: 'input ad-input', type: 'text', placeholder: 'Örn. 1,5; 2; 10', 'aria-label': 'Toplu kuyruk' });
  const addMany = async (e) => {
    e.preventDefault();
    const pts = parsePoints(multiInput.value);
    if (!pts.length) { toast({ title: 'En az bir çarpan yaz', tone: 'error' }); return; }
    const problem = pts.map(checkPoint).find(Boolean);
    if (problem) { toast({ title: 'Kuyruğa eklenmedi', body: problem, tone: 'error' }); return; }
    if (state.queue.length + pts.length > 50) { toast({ title: 'Kuyrukta en fazla 50 tur olabilir', body: `Şu an ${state.queue.length} tur var.`, tone: 'error' }); return; }
    const r = await run(e.submitter, () => setQueue([...state.queue, ...pts]), `${pts.length} tur kuyruğa eklendi`);
    if (r) { multiInput.value = ''; took(r); }
  };
  const nextForm = h('form', { class: 'ad-row is-tight', on: { submit: applyNext } }, nextInput, h('button', { class: 'btn btn-gold', type: 'submit' }, 'Uygula'));

  /* ---- Ayarlar ---- */
  const settings = card('Oyun ayarları', h('div', { class: 'ad-stack' },
    grid(3,
      field('Durum', toggle(S, 'enabled', 'Crash açık')),
      field('En düşük bahis', num(S, 'minBet', { min: 10, max: 5000, suffix: 'MC' }), 'En az 10 MC'),
      field('En yüksek bahis', num(S, 'maxBet', { min: 10, max: 5000, suffix: 'MC' }), 'En çok 5.000 MC')),
    grid(3,
      field('En yüksek çarpan', num(S, 'maxMultiplier', { min: 2, max: 100, step: 1, suffix: 'x' }), 'Tavana ulaşan tur, açık bahisleri tavandan öder.'),
      field('Tek bahiste en yüksek kazanç', num(S, 'maxWinPerBet', { min: 100, step: 1000, suffix: 'MC' }), 'Bu tutara ulaşan bahis kendiliğinden çıkış yapar.'),
      field('Geri sayım', num(S, 'countdownSec', { min: 4, max: 30, suffix: 'sn' }), 'İki tur arasında bahis süresi')),
    grid(3,
      field('Çarpan belirleme', select(S, 'mode', [['edge', 'Kasa avantajı (önerilen)'], ['table', 'Risk tablosu']])),
      showIf(S, 'mode', (v) => v !== 'table', field('Kasa avantajı', num(S, 'houseEdge', { min: 0, max: 30, step: 0.5, suffix: '%' }), 'Örn. %4: uzun vadede ödeme oranı %96 olur.')),
      field('Yükselme hızı', num(S, 'speed', { min: 0.5, max: 3, step: 0.1, suffix: '×' }), '1 standart, 2 iki kat hızlı yükselir.')),
    showIf(S, 'mode', (v) => v === 'table', h('div', { class: 'ad-block' }, h('h3', { class: 'ad-h3' }, 'Risk tablosu'),
      rowsEditor(S, 'riskTable', {
        cols: [{ key: 'min', label: 'En az', step: 0.01, min: 1, max: 100 }, { key: 'max', label: 'En çok', step: 0.01, min: 1, max: 100 }, { key: 'weight', label: 'Ağırlık', step: 0.1, min: 0 }],
        derived: [{ label: 'Olasılık', of: (r, all) => pct((Number(r.weight || 0) / (all.reduce((a, x) => a + Number(x.weight || 0), 0) || 1)) * 100, 2) }],
        add: (all) => { const from = Number(all[all.length - 1]?.max) || 2; return { min: from, max: Math.min(100, Math.round(from * 2 * 100) / 100), weight: 1 }; },
        max: 20, note: 'Tur önce ağırlığa göre bir satır seçer, sonra o aralıktan rastgele bir çarpan alır.'
      }))),
    saveBar(S, { note: 'Crash ayarlarında kaydedilmemiş değişiklik var', validate: () => {
      const c = getPath(A.draft, S);
      if (c.minBet > c.maxBet) return 'En düşük bahis, en yüksek bahisten büyük olamaz.';
      if (c.mode === 'table' && !c.riskTable.some((r) => r.weight > 0)) return 'Risk tablosunda ağırlığı 0\'dan büyük en az bir satır olmalı.';
      if (c.riskTable.some((r) => r.max < r.min)) return 'Risk tablosunda "en çok" değeri "en az" değerinden küçük olamaz.';
      return '';
    } })), { tone: 'crash', icon: 'sliders-horizontal', sub: 'Kaydedince bir sonraki turdan itibaren geçerli olur.' });

  /* ---- Simülasyon ---- */
  const simOut = h('div', {}, h('p', { class: 'ad-hint' }, 'Ekrandaki (kaydedilmemiş olsa da) ayarlarla 50.000 tur hesaplanır. Canlı oyunu etkilemez.'));
  const simulate = action('Simüle et', { icon: 'flame', call: () => { const c = getPath(A.draft, S); return post('simulate', { mode: c.mode, houseEdge: c.houseEdge, riskTable: c.riskTable, maxMultiplier: c.maxMultiplier, rounds: 50000 })(); }, after: (r) => {
    const dist = Object.entries(r.result.distributionPct);
    const most = Math.max(...dist.map(([, v]) => v), 1);
    replace(simOut, h('div', { class: 'ad-stack' },
      h('ul', { class: 'ad-meters is-wide' }, dist.map(([k, v]) => h('li', {}, h('span', { class: 'num' }, `${k.replace(/\./g, ',')}x`), h('span', { class: 'ad-meter' }, h('i', { style: { '--w': `${(v / most) * 100}%` } })), h('b', { class: 'num' }, pct(v, 2))))),
      h('p', { class: 'ad-hint' }, `${fmtNum(r.result.rounds)} turda hep 2,00x hedefleyen bir oyuncunun ödeme oranı ${pct(r.result.rtpAt2xPct, 2)}.`)));
  } });

  /* ---- Canlı güncelleme ---- */
  paint();
  ctx.onLeave(mountLiveCrash(stage, { compact: false }));
  const timer = setInterval(() => { if (document.visibilityState === 'visible' && ['running', 'betting'].includes(state.phase)) paintReads(); }, 200);
  let pull = 0;
  const reload = async () => { pull = 0; const r = await api.get('/api/admin/crash').catch(() => null); if (r && ctx.alive()) took(r); };
  const offs = [
    onSocket('crash:admin', (s) => { state = s; paint(); }),
    // Bahisler art arda gelir: 1,5 saniyede en çok bir kez çekilir, son bahis atlanmaz
    onSocket('crash:players', () => { if (!pull) pull = setTimeout(reload, 1500); })
  ];
  ctx.onLeave(() => { clearInterval(timer); clearTimeout(pull); offs.forEach((off) => off()); });
  ctx.onRefresh(reload);

  return page('Crash kontrol merkezi', 'Canlı tur, elle çarpan ve kuyruk, oran ayarları ve simülasyon.',
    h('div', { class: 'ad-split is-wide' },
      card('Canlı tur', h('div', { class: 'ad-stack' }, stage, reads), { tone: 'crash', icon: 'rocket', sub: 'Turun noktasını yalnızca yöneticiler görür' }),
      card('Tur kontrolü', h('div', { class: 'ad-stack' }, controls,
        h('h3', { class: 'ad-h3' }, 'Sonraki çarpan'),
        presetsBox,
        h('h3', { class: 'ad-h3' }, 'Kuyruk'),
        queueBox,
        h('form', { class: 'ad-row is-tight', on: { submit: addMany } }, multiInput, h('button', { class: 'btn btn-line', type: 'submit' }, 'Ekle'))), { tone: 'wheel', icon: 'gamepad-2' })),
    grid(2,
      card('Bu turdaki bahisler', betsBox, { tone: 'social', icon: 'users' }),
      card('Son turlar', historyBox, { tone: 'crash', icon: 'history', sub: 'Çerçeveli olanlar elle belirlenmiştir' })),
    card('İstatistik', statsBox, { tone: 'level', icon: 'chart-column', actions: action('Sıfırla', { icon: 'rotate-ccw', variant: 'btn-ghost', confirm: { title: 'İstatistikleri sıfırla', body: 'Tur, bahis ve ödeme sayaçları sıfırlanır. Oyuncu bakiyeleri etkilenmez.', confirmText: 'Sıfırla', danger: true }, call: post('reset-stats'), ok: 'İstatistikler sıfırlandı', after: took }) }),
    settings,
    card('Simülasyon', simOut, { tone: 'weekly', icon: 'activity', actions: simulate }));
}

/* ============================== SATRANÇ / PİŞTİ ============================== */
const TABLE_STATUS = { waiting: ['Oyuncu bekliyor', 'warn'], playing: ['Oynanıyor', 'good'], finished: ['Bitti', ''], cancelled: ['İptal', ''] };
const VISIBILITY = { public: 'Herkese açık', private: 'Özel', bot: 'Bot' };

export async function renderTableGame(ctx, game) {
  const S = `games.${game}`;
  const chess = game === 'chess';
  const title = chess ? 'Satranç' : 'Pişti';
  const statsBox = h('div'); const tablesBox = h('div');
  const load = async () => {
    const r = await api.get('/api/admin/tables');
    if (!ctx.alive()) return;
    const s = r.stats[game];
    paintIf(statsBox, s, () => grid(5,
      stat('Şu an oynanan', '', { n: s.live.playing, key: `${game}:playing`, tone: game, icon: chess ? 'chess-knight' : 'suit-spade', status: s.live.playing ? 'live' : '', sub: `${fmtNum(s.live.botGames)} bot oyunu` }),
      stat('Açık oda', '', { n: s.live.openRooms, key: `${game}:open`, tone: 'social', icon: 'door-open', sub: 'Oyuncu bekliyor' }),
      stat('Başlayan oyun', '', { n: s.started, key: `${game}:started`, tone: 'wheel', icon: 'play', sub: `${when(s.since)} tarihinden beri` }),
      stat('Biten / iptal', `${fmtNum(s.finished)} / ${fmtNum(s.aborted)}`, { tone: 'level', icon: 'flag' }),
      stat('Ödeme oranı', s.wagered ? pct((s.paid / s.wagered) * 100) : '—', { tone: 'weekly', icon: 'percent', sub: `${mc(s.wagered)} bahis` })));
    const rows = r[game].filter((t) => t.status !== 'finished').concat(r[game].filter((t) => t.status === 'finished').slice(0, 10));
    paintIf(tablesBox, [rows, minute()], () => table([
      { label: 'Oda', render: (t) => h('span', { class: 'ad-two' }, h('b', { class: 'num' }, t.code || 'Bot oyunu'), h('small', {}, `${t.practice ? 'Antrenman' : VISIBILITY[t.visibility]}${chess ? '' : `, ${t.size} kişi, ${52 * t.decks} kart, hedef ${t.target}`}`)) },
      { label: 'Oyuncular', wide: true, render: (t) => h('span', { class: 'ad-chips' }, t.players.map((p) => chip(`${p.username}${p.connected ? '' : ' (koptu)'}`, p.isBot ? '' : p.connected ? 'good' : 'warn'))) },
      { label: 'Bahis', num: true, render: (t) => (t.practice ? '—' : mc(t.bet)) },
      { label: 'Durum', render: (t) => h('span', { class: 'ad-two' }, chip(...TABLE_STATUS[t.status]), t.detail ? h('small', {}, t.detail) : null) },
      { label: 'Başlangıç', render: (t) => ago(t.startedAt || t.createdAt) },
      { label: '', render: (t) => (t.status === 'waiting' || t.status === 'playing' ? action('Kapat', { icon: 'x', variant: 'btn-ghost', confirm: { title: 'Odayı kapat', body: 'Oyun iptal edilir ve bahisler iade edilir.', confirmText: 'Kapat ve iade et', danger: true }, call: () => api.post(`/api/admin/tables/${game}/${t.id}/close`), ok: 'Masa kapatıldı', after: load }) : null) }
    ], rows, { empty: 'Şu an açık oda yok.', emptyIcon: 'layers' }));
  };
  await load();
  const reload = () => load().catch(() => null);
  ctx.every(reload, 8000);
  ctx.onRefresh(reload);

  return page(title, 'Oyun kuralları, bahis limitleri ve canlı odalar.',
    statsBox,
    card('Canlı odalar', tablesBox, { tone: game, icon: 'layers', sub: '8 saniyede bir yenilenir' }),
    card('Oyun ayarları', h('div', { class: 'ad-stack' },
      grid(3,
        field('Durum', toggle(S, 'enabled', `${title} açık`)),
        field('En düşük bahis', num(S, 'minBet', { min: 500, max: 5000, suffix: 'MC' }), 'En az 500 MC'),
        field('En yüksek bahis', num(S, 'maxBet', { min: 500, max: 5000, suffix: 'MC' }), 'En çok 5.000 MC')),
      grid(3,
        field('Masa payı (oyuncuya karşı)', num(S, 'rakePct', { min: 0, max: 20, step: 0.5, suffix: '%' }), 'Kazananın iki bahis tutarındaki ödülünden düşülür.'),
        chess ? field('Süre', num(S, 'clockMin', { min: 1, max: 60, suffix: 'dk' }), 'Her oyuncunun toplam süresi') : field('Hamle süresi', num(S, 'turnSec', { min: 8, max: 60, suffix: 'sn' }), 'Süre dolunca sistem kart atar.'),
        chess ? field('Artış', num(S, 'incrementSec', { min: 0, max: 30, suffix: 'sn' }), 'Her hamleden sonra eklenen süre')
          : field('Masa seçenekleri', h('div', { class: 'ad-switches' }, toggle(S, 'fourPlayerEnabled', '4 kişilik eşli masa'), toggle(S, 'doubleDeckEnabled', '104 kart (çift deste)')))),
      grid(3,
        field('Bota karşı bahisli oyun', toggle(S, 'botEnabled', 'Açık')),
        field('Antrenman (bahissiz)', toggle(S, 'botPracticeEnabled', 'Açık')),
        field('Bot zorluğu', h('div', {}, h('a', { class: 'btn btn-line', href: '#/bots' }, icon('bot'), 'Zorluk ayarlarını aç')))),
      saveBar(S, { note: `${title} ayarlarında kaydedilmemiş değişiklik var`, validate: () => { const c = getPath(A.draft, S); return c.minBet > c.maxBet ? 'En düşük bahis, en yüksek bahisten büyük olamaz.' : ''; } })), { tone: game, icon: 'sliders-horizontal' }));
}

/* ============================== BOTLAR ============================== */
export async function renderBots(ctx) {
  let stats = (await api.get('/api/admin/bots')).stats;
  const paints = [];

  function tier(game, t) {
    const S = `games.${game}.bot`;
    const numbers = h('div', { class: 'ad-tier-stats' });
    const count = h('span', { class: 'ad-tierchip' });
    paints.push(() => {
      const s = stats.games[game][t];
      count.textContent = `${fmtNum(s.games)} oyun`;
      paintIf(numbers, s, () => [
        h('span', {}, 'Oyuncu kazanma', h('b', { class: 'num' }, pct(s.winRate))),
        h('span', {}, 'Ödeme oranı', h('b', { class: `num ${s.rtp > 100 ? 'is-neg' : ''}` }, pct(s.rtp))),
        h('span', {}, 'Kasa net', h('b', { class: `num ${s.houseNet < 0 ? 'is-neg' : 'is-pos'}` }, mc(s.houseNet))),
        h('span', {}, 'Antrenman', h('b', { class: 'num' }, fmtNum(s.practice)))]);
    });
    return h('div', { class: 'ad-tier', data: { tone: TIER_TONE[t] } },
      h('div', { class: 'ad-tier-head' }, h('span', { class: 'ad-tier-pips', 'aria-hidden': 'true' }, TIERS.map((_, i) => h('i', { class: i <= TIERS.indexOf(t) ? 'is-on' : '' }))), h('div', {}, h('b', {}, TIER[t]), h('small', {}, TIER_NOTE[t])), count),
      field('Kazanç çarpanı', num(S, `payouts.${t}`, { min: 1, max: 5, step: 0.05, suffix: 'x' }), 'Bahsin kaç katı ödenir'),
      game === 'chess'
        ? [field('Arama derinliği', num(S, `levels.${t}.depth`, { min: 1, max: 5 }), '1 en zayıf, 5 en güçlü'), field('Hata oranı', num(S, `levels.${t}.blunderPct`, { min: 0, max: 90, suffix: '%' }), 'Bilerek zayıf hamle yapma olasılığı')]
        : [field('Hata oranı', num(S, `levels.${t}.mistakePct`, { min: 0, max: 90, suffix: '%' }), 'Rastgele kart atma olasılığı'), field('Hafıza', num(S, `levels.${t}.memoryPct`, { min: 0, max: 100, suffix: '%' }), 'Oynanmış kartları hatırlama oranı')],
      field('Düşünme süresi', num(S, `levels.${t}.thinkMs`, { min: 300, max: game === 'chess' ? 6000 : 5000, step: 100, suffix: 'ms' })),
      numbers);
  }

  function gameCard(game) {
    const S = `games.${game}.bot`;
    const title = game === 'chess' ? 'Satranç botu' : 'Pişti botu';
    return card(title, h('div', { class: 'ad-stack' },
      grid(3,
        field('Zorluk belirleme', select(S, 'mode', [['level', 'Oyuncu seviyesine göre (önerilen)'], ['choice', 'Oyuncu seçer'], ['fixed', 'Herkese aynı']])),
        field('Varsayılan kademe', select(S, 'defaultLevel', TIERS.map((t) => [t, TIER[t]]))),
        field('Açık kademeler', checks(S, 'allowedLevels', TIERS.map((t) => [t, TIER[t]])))),
      showIf(S, 'mode', (v) => v === 'level', h('div', { class: 'ad-block' },
        grid(2,
          field('Daha zor bot seçimi', toggle(S, 'allowHarder', 'Oyuncu kendi kademesinden zor botu seçebilir')),
          field('Kademeli zorlaşma', toggle(S, 'smooth', 'İki eşik arasında her seviyede bot biraz güçlenir'))),
        grid(3,
          field('Orta kademe başlangıcı', num(S, 'levelThresholds.medium', { min: 2, max: 999, suffix: 'seviye' })),
          field('Zor kademe başlangıcı', num(S, 'levelThresholds.hard', { min: 3, max: 999, suffix: 'seviye' })),
          field('Usta kademe başlangıcı', num(S, 'levelThresholds.expert', { min: 4, max: 1000, suffix: 'seviye' }))),
        h('p', { class: 'ad-hint' }, 'Bahisli oyunda oyuncu kendi seviyesinin altındaki kademeyi seçemez. Antrenmanda tüm açık kademeler seçilebilir.'))),
      h('div', { class: 'ad-tiers' }, TIERS.map((t) => tier(game, t))),
      saveBar(S, { note: `${title} ayarlarında kaydedilmemiş değişiklik var`, validate: () => {
        const x = getPath(A.draft, `${S}.levelThresholds`);
        return x.medium < x.hard && x.hard < x.expert ? '' : 'Kademe başlangıçları artan sırada olmalı: orta, zor, usta.';
      } })), { tone: game, icon: game === 'chess' ? 'chess-knight' : 'suit-spade' });
  }

  const since = h('span');
  const paint = () => { paints.forEach((fn) => fn()); since.textContent = `${when(stats.since)} tarihinden beri toplanıyor. %100 üstü ödeme oranı, kasanın zarar ettiği anlamına gelir.`; };
  const view = page('Bot zorlukları', { text: 'Kademe ayarları, seviye eşikleri ve kazanç çarpanları.', actions: action('İstatistikleri sıfırla', { icon: 'rotate-ccw', variant: 'btn-ghost', confirm: { title: 'Bot istatistiklerini sıfırla', body: 'Tüm bot oyun sayaçları sıfırlanır. Ayarlar değişmez.', confirmText: 'Sıfırla', danger: true }, call: () => api.post('/api/admin/bots/reset-stats'), ok: 'Bot istatistikleri sıfırlandı', after: (r) => { stats = r.stats; paint(); } }) },
    gameCard('chess'), gameCard('pisti'), h('p', { class: 'ad-hint' }, since));
  paint();
  const reload = async () => { const r = await api.get('/api/admin/bots').catch(() => null); if (r && ctx.alive()) { stats = r.stats; paint(); } };
  ctx.every(reload, 20000);
  ctx.onRefresh(reload);
  return view;
}
