/* Yönetim: Crash kontrol merkezi, Satranç / Pişti ayarları ve masaları, bot zorlukları. */
import { h, icon, fmtNum, replace } from '../core/dom.js?v=5';
import { api } from '../core/api.js?v=5';
import { onSocket, send } from '../core/socket.js?v=5';
import { toast, confirmDialog, avatar } from '../core/ui.js?v=5';
import { A, getPath, setPath, page, card, grid, stat, table, chip, mc, pct, when, ago, run, field, num, toggle, select, saveBar } from './kit.js?v=5';

const TIERS = ['easy', 'medium', 'hard', 'expert'];
const TIER_LABEL = { easy: 'Kolay', medium: 'Orta', hard: 'Zor', expert: 'Usta' };
const PHASE = { betting: 'Bahis alınıyor', running: 'Tur sürüyor', crashed: 'Patladı', idle: 'Beklemede', paused: 'Durduruldu' };
const SOURCE = { edge: 'Kasa avantajı', table: 'Risk tablosu', manual: 'Manuel kuyruk', 'manual-live': 'Manuel (canlı)' };
const fx = (n) => `${String(Math.round(Number(n) * 100) / 100).replace('.', ',')}x`;

/* ============================== CRASH ============================== */
let crashSubs = [];
function unsubscribeCrash() { crashSubs.forEach((off) => off && off()); crashSubs = []; send('crash:unsubscribe'); }

export async function renderCrash(main) {
  unsubscribeCrash();
  let state = (await api.get('/api/admin/crash')).state;
  const S = 'games.crash';
  const live = h('div', { class: 'ad-crash-live' });
  const bets = h('div');
  const queueBox = h('div');
  const history = h('div');
  const statsBox = h('div');
  const big = h('b', { class: 'ad-crash-mult num' }, '1,00x');

  function paintLive() {
    const s = state;
    const r = s.round;
    big.textContent = s.phase === 'running' && r?.currentMultiplier ? fx(r.currentMultiplier) : s.phase === 'crashed' && s.history[0] ? fx(s.history[0].point) : '—';
    big.className = `ad-crash-mult num is-${s.phase}`;
    replace(live,
      h('div', { class: 'ad-crash-head' },
        h('div', {}, h('span', { class: 'ad-label' }, 'Durum'), h('b', { class: 'ad-phase' }, s.paused ? 'Durduruldu' : PHASE[s.phase] || s.phase, s.pauseRequested && !s.paused ? ' (tur sonunda durur)' : '')),
        big,
        h('div', { class: 'ad-crash-next' }, h('span', { class: 'ad-label' }, 'Bu turun noktası'), h('b', { class: 'num' }, r ? fx(r.crashPoint) : '—'), r ? h('small', {}, SOURCE[r.source] || r.source) : null)),
      h('div', { class: 'ad-row' },
        s.paused || s.pauseRequested
          ? h('button', { class: 'btn btn-gold', type: 'button', on: { click: (e) => act(e, '/api/admin/crash/resume', 'Crash yeniden başladı') } }, icon('play'), 'Devam ettir')
          : h('button', { class: 'btn btn-line', type: 'button', on: { click: (e) => act(e, '/api/admin/crash/pause', 'Tur sonunda duracak') } }, icon('pause'), 'Durdur'),
        h('button', { class: 'btn btn-danger', type: 'button', disabled: s.phase !== 'running', on: { click: async (e) => { if (await confirmDialog({ title: 'Turu şimdi bitir', body: 'Devam eden tur o anki çarpanda patlar. Çıkış yapmamış bahisler kaybeder.', confirmText: 'Şimdi patlat', danger: true })) act(e, '/api/admin/crash/force', 'Tur bitirildi'); } } }, icon('zap'), 'Şimdi patlat')));
    replace(bets, table([
      { label: 'Oyuncu', render: (b) => h('span', { class: 'ad-user' }, avatar({ avatar: b.avatar, frame: b.frame, size: 26 }), h('b', {}, b.username)) },
      { label: 'Bahis', num: true, render: (b) => mc(b.amount) },
      { label: 'Otomatik', num: true, render: (b) => (b.autoCashout ? fx(b.autoCashout) : '—') },
      { label: 'Sonuç', num: true, render: (b) => (b.cashedAt ? h('span', { class: 'is-pos' }, `${fx(b.cashedAt)} → ${fmtNum(b.payout)}`) : s.phase === 'crashed' ? h('span', { class: 'is-neg' }, 'Kaybetti') : '—') }
    ], s.bets, { empty: 'Bu turda bahis yok.' }));
    replace(queueBox,
      h('div', { class: 'ad-queue' }, s.queue.length ? s.queue.map((p, i) => h('span', { class: 'ad-chip is-gold' }, `${i + 1}. ${fx(p)}`, h('button', { type: 'button', 'aria-label': 'Kuyruktan çıkar', on: { click: (e) => setQueue(e, s.queue.filter((_, k) => k !== i)) } }, icon('x', 'i-xs')))) : h('span', { class: 'ad-hint' }, 'Kuyruk boş. Turlar seçili moda göre rastgele belirlenir.')),
      s.queue.length ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: (e) => setQueue(e, []) } }, 'Kuyruğu temizle') : null);
    replace(history, h('div', { class: 'ad-mults is-wide' }, s.history.map((x) => h('span', { class: `ad-mult ${x.point >= 10 ? 'is-high' : x.point >= 2 ? 'is-mid' : 'is-low'}`, title: `${when(x.at)}, ${SOURCE[x.source] || x.source}, ${x.bets} bahis` }, fx(x.point)))));
    const st = s.stats;
    replace(statsBox, grid(6,
      stat('Tur', fmtNum(st.rounds)),
      stat('Bahis', fmtNum(st.bets)),
      stat('Toplam bahis', mc(st.wagered)),
      stat('Toplam ödeme', mc(st.paid)),
      stat('RTP', pct(st.rtpPct), { tone: st.rtpPct > 100 ? 'bad' : '' }),
      stat('Kasa net', mc(st.houseProfit), { tone: st.houseProfit < 0 ? 'bad' : 'good', sub: `${when(st.since)} tarihinden beri` })));
  }

  async function act(e, path, okText, body) {
    const r = await run(e.currentTarget, () => api.post(path, body || {}), okText);
    if (r?.state) { state = r.state; paintLive(); }
    return r;
  }
  async function setQueue(e, points) {
    const r = await run(e?.currentTarget, () => api.post('/api/admin/crash/queue', { points }), 'Kuyruk güncellendi');
    if (r?.state) { state = r.state; A.config.games.crash.queue = r.state.queue; A.draft.games.crash.queue = r.state.queue; paintLive(); }
  }

  const nextInput = h('input', { class: 'input ad-input', type: 'number', min: '1', max: String(A.config.games.crash.maxMultiplier), step: '0.01', placeholder: 'Örn. 2,50', 'aria-label': 'Sonraki çarpan' });
  const multiInput = h('input', { class: 'input ad-input', type: 'text', placeholder: 'Toplu ekle: 1.5, 2, 10, 1', 'aria-label': 'Toplu kuyruk' });
  const manual = card('Manuel çarpan', h('div', { class: 'ad-stack' },
    h('p', { class: 'ad-hint' }, `Bahis aşamasındaki tura uygulanır; tur başladıysa kuyruğun başına eklenir. Çarpan 1,00x ile ${fx(A.config.games.crash.maxMultiplier)} arasında olmalı.`),
    h('div', { class: 'ad-row' }, nextInput, h('button', { class: 'btn btn-gold', type: 'button', on: { click: async (e) => {
      const p = Number(String(nextInput.value).replace(',', '.'));
      if (!(p >= 1)) { toast({ title: 'Geçerli bir çarpan yaz', tone: 'error' }); return; }
      const r = await run(e.currentTarget, () => api.post('/api/admin/crash/next', { point: p }));
      if (r) { toast({ title: r.where === 'live' ? `Bu tur ${fx(p)}'de patlayacak` : `${fx(p)} kuyruğun başına eklendi`, tone: 'ok' }); state = r.state; paintLive(); nextInput.value = ''; }
    } } }, 'Uygula')),
    h('div', { class: 'ad-row' }, multiInput, h('button', { class: 'btn btn-line', type: 'button', on: { click: (e) => {
      const pts = multiInput.value.split(/[\s;]+|,(?=\s)|,(?!\d)/).map((x) => Number(String(x).replace(',', '.'))).filter((x) => x >= 1);
      if (!pts.length) { toast({ title: 'Çarpanları virgül ya da boşlukla ayır', tone: 'error' }); return; }
      setQueue(e, [...state.queue, ...pts].slice(0, 50));
      multiInput.value = '';
    } } }, 'Kuyruğa ekle')),
    queueBox));

  // Ayarlar formu
  function settings() {
    const mode = getPath(A.draft, `${S}.mode`);
    const rows = getPath(A.draft, `${S}.riskTable`) || [];
    const totalW = rows.reduce((s2, r) => s2 + Number(r.weight || 0), 0) || 1;
    const riskEditor = h('div', { class: 'ad-risk' },
      table([
        { label: 'En az', render: (r) => rowInput(r, 'min', 0.01) },
        { label: 'En çok', render: (r) => rowInput(r, 'max', 0.01) },
        { label: 'Ağırlık', render: (r) => rowInput(r, 'weight', 0.1) },
        { label: 'Olasılık', num: true, render: (r) => pct((Number(r.weight || 0) / totalW) * 100, 2) },
        { label: '', render: (r) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Satırı sil', on: { click: () => { setPath(A.draft, `${S}.riskTable`, rows.filter((x) => x !== r)); dirty(); rerender(); } } }, icon('trash-2')) }
      ], rows),
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: () => { rows.push({ min: 2, max: 3, weight: 1 }); setPath(A.draft, `${S}.riskTable`, rows); dirty(); rerender(); } } }, icon('plus'), 'Satır ekle'));
    function rowInput(r, key, step) {
      const el = h('input', { class: 'input ad-input is-compact', type: 'number', step: String(step), value: String(r[key]) });
      el.addEventListener('input', () => { r[key] = Number(el.value); dirty(); });
      return el;
    }
    return card('Oyun ayarları', h('div', { class: 'ad-stack' },
      grid(3,
        field('Durum', toggle(S, 'enabled', 'Crash açık')),
        field('En düşük bahis', num(S, 'minBet', { min: 10, max: 5000, suffix: 'MC' }), 'En az 10 MC'),
        field('En yüksek bahis', num(S, 'maxBet', { min: 10, max: 5000, suffix: 'MC' }), 'En çok 5.000 MC')),
      grid(3,
        field('En yüksek çarpan', num(S, 'maxMultiplier', { min: 2, max: 100, step: 1, suffix: 'x' }), 'Tavan 100x. Tavana ulaşan tur açık bahisleri tavandan öder.'),
        field('Tek bahiste en yüksek kazanç', num(S, 'maxWinPerBet', { min: 100, step: 1000, suffix: 'MC' }), 'Bu tutara ulaşan bahis otomatik çıkış yapar.'),
        field('Geri sayım', num(S, 'countdownSec', { min: 4, max: 30, suffix: 'sn' }))),
      grid(3,
        field('Çarpan belirleme', select(S, 'mode', [['edge', 'Kasa avantajı (önerilen)'], ['table', 'Risk tablosu']], { onChange: rerender })),
        mode === 'edge' ? field('Kasa avantajı', num(S, 'houseEdge', { min: 0, max: 30, step: 0.5, suffix: '%' }), 'Örn. %4 → uzun vadede ödeme oranı %96.') : field('Risk tablosu', h('span', { class: 'ad-hint' }, 'Aşağıdaki tablodan aralık ve ağırlık belirle.')),
        field('Yükselme hızı', num(S, 'speed', { min: 0.5, max: 3, step: 0.1, suffix: '×' }), '1 = standart. 2 = iki kat hızlı yükselir.')),
      mode === 'table' ? riskEditor : null,
      saveBar(S, rerender, { note: 'Crash ayarlarında kaydedilmemiş değişiklik var' })));
  }
  function dirty() { A.dirty.add(S); document.querySelectorAll(`[data-savebar="${S}"]`).forEach((el) => el.classList.add('is-dirty')); }
  const settingsWrap = h('div');
  function rerender() { replace(settingsWrap, settings()); }
  rerender();

  // Simülasyon
  const simOut = h('div', { class: 'ad-sim' }, h('p', { class: 'ad-hint' }, 'Taslak ayarlarla 50.000 tur simüle edilir; sonuç canlı oyunu etkilemez.'));
  const simCard = card('Simülasyon', h('div', { class: 'ad-stack' },
    h('button', { class: 'btn btn-line', type: 'button', on: { click: async (e) => {
      const c = getPath(A.draft, S);
      const r = await run(e.currentTarget, () => api.post('/api/admin/crash/simulate', { mode: c.mode, houseEdge: c.houseEdge, riskTable: c.riskTable, maxMultiplier: c.maxMultiplier, rounds: 50000 }));
      if (!r) return;
      const dist = Object.entries(r.result.distributionPct);
      const maxV = Math.max(...dist.map(([, v]) => v), 1);
      replace(simOut,
        h('div', { class: 'ad-bars' }, dist.map(([k, v]) => h('div', { class: 'ad-bar' }, h('span', { class: 'ad-bar-label' }, `${k}x`), h('span', { class: 'ad-bar-track' }, h('i', { style: { '--w': `${(v / maxV) * 100}%` } })), h('b', { class: 'num' }, pct(v, 2))))),
        h('p', { class: 'ad-hint' }, `2x hedefleyen bir oyuncu için beklenen ödeme oranı: ${pct(r.result.rtpAt2xPct, 2)}. ${r.result.rounds.toLocaleString('tr-TR')} tur.`));
    } } }, icon('activity'), 'Simüle et'),
    simOut));

  paintLive();
  // canlı güncellemeler
  send('crash:subscribe');
  crashSubs.push(onSocket('crash:admin', (s) => { state = s; paintLive(); }));
  crashSubs.push(onSocket('crash:tick', (t) => { if (state.round && t.roundId === state.round.id) { state.round.currentMultiplier = t.m; state.phase = 'running'; big.textContent = fx(t.m); big.className = 'ad-crash-mult num is-running'; } }));
  let lastPull = 0;
  crashSubs.push(onSocket('crash:players', () => {
    const now = Date.now();
    if (now - lastPull < 2000) return;
    lastPull = now;
    api.get('/api/admin/crash').then((r) => { state = r.state; paintLive(); }).catch(() => null);
  }));
  window.addEventListener('hashchange', unsubscribeCrash, { once: true });

  return page('Crash kontrol merkezi', 'Canlı tur, manuel çarpan kuyruğu, oran ayarları ve simülasyon.',
    grid(2, card('Canlı tur', h('div', { class: 'ad-stack' }, live, h('span', { class: 'ad-label' }, 'Bu turdaki bahisler'), bets)), manual),
    card('Son turlar', history),
    card('İstatistik', h('div', { class: 'ad-stack' }, statsBox, h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: async (e) => { if (await confirmDialog({ title: 'İstatistikleri sıfırla', body: 'Tur, bahis ve RTP sayaçları sıfırlanır. Oyuncu bakiyeleri etkilenmez.', confirmText: 'Sıfırla', danger: true })) act(e, '/api/admin/crash/reset-stats', 'İstatistikler sıfırlandı'); } } }, 'İstatistikleri sıfırla'))),
    settingsWrap,
    simCard);
}

/* ============================== SATRANÇ / PİŞTİ ============================== */
export async function renderTableGame(main, game, { setRefresh } = {}) {
  const S = `games.${game}`;
  const title = game === 'chess' ? 'Satranç' : 'Pişti';
  const tablesBox = h('div');
  async function loadTables() {
    try {
      const r = await api.get('/api/admin/tables');
      const list = r[game];
      replace(tablesBox, table([
        { label: 'Masa', render: (t) => h('span', {}, h('b', {}, t.code || 'Bot'), h('small', { class: 'ad-hint' }, ` ${({ public: 'Açık', private: 'Özel', bot: t.practice ? 'Antrenman' : 'Bot' })[t.visibility]}`)) },
        { label: 'Oyuncular', render: (t) => h('span', { class: 'ad-chips' }, t.players.map((p) => chip(`${p.username}${p.connected ? '' : ' (koptu)'}`, p.isBot ? '' : p.connected ? 'good' : 'warn'))) },
        { label: 'Bahis', num: true, render: (t) => (t.practice ? '—' : mc(t.bet)) },
        { label: 'Durum', render: (t) => chip(({ waiting: 'Rakip bekliyor', playing: 'Oynanıyor', finished: 'Bitti', cancelled: 'İptal' })[t.status] || t.status, t.status === 'playing' ? 'good' : '') },
        { label: 'Başlangıç', render: (t) => ago(t.startedAt || t.createdAt) },
        { label: '', render: (t) => (t.status === 'waiting' || t.status === 'playing' ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: async (e) => { if (await confirmDialog({ title: 'Masayı kapat', body: 'Oyun iptal edilir, bahisler iade edilir.', confirmText: 'Kapat ve iade et', danger: true })) { await run(e.currentTarget, () => api.post(`/api/admin/tables/${game}/${t.id}/close`), 'Masa kapatıldı'); loadTables(); } } } }, 'Kapat') : null) }
      ], list.filter((t) => t.status !== 'finished').concat(list.filter((t) => t.status === 'finished').slice(0, 10)), { empty: 'Şu an açık masa yok.' }));
    } catch (error) { replace(tablesBox, h('div', { class: 'ad-empty' }, error.message)); }
  }
  const wrap = h('div');
  function rerender() {
    replace(wrap, card('Oyun ayarları', h('div', { class: 'ad-stack' },
      grid(3,
        field('Durum', toggle(S, 'enabled', `${title} açık`)),
        field('En düşük bahis', num(S, 'minBet', { min: 500, max: 5000, suffix: 'MC' }), 'En az 500 MC'),
        field('En yüksek bahis', num(S, 'maxBet', { min: 500, max: 5000, suffix: 'MC' }), 'En çok 5.000 MC')),
      grid(3,
        field('Masa payı (oyuncuya karşı)', num(S, 'rakePct', { min: 0, max: 20, step: 0.5, suffix: '%' }), 'Kazananın alacağı iki bahsin toplamından düşülür.'),
        game === 'chess' ? field('Süre', num(S, 'clockMin', { min: 1, max: 60, suffix: 'dk' }), 'Her oyuncunun toplam süresi') : field('Hamle süresi', num(S, 'turnSec', { min: 8, max: 60, suffix: 'sn' }), 'Süre dolarsa sistem kart atar'),
        game === 'chess' ? field('Artış', num(S, 'incrementSec', { min: 0, max: 30, suffix: 'sn' }), 'Her hamleden sonra eklenen süre') : h('span')),
      grid(3,
        field('Bota karşı bahisli oyun', toggle(S, 'botEnabled', 'Açık')),
        field('Antrenman (bahissiz)', toggle(S, 'botPracticeEnabled', 'Açık')),
        h('a', { class: 'btn btn-line', href: '#/bots' }, icon('bot'), 'Bot zorluk ayarları')),
      saveBar(S, rerender, { note: `${title} ayarlarında kaydedilmemiş değişiklik var` }))));
  }
  rerender();
  loadTables();
  setRefresh?.(loadTables, 8000);
  const stats = await api.get('/api/admin/tables').then((r) => r.stats[game]).catch(() => null);
  return page(title, 'Masa kuralları, bahis limitleri ve canlı masalar.',
    stats ? grid(5,
      stat('Oynanan', fmtNum(stats.live.playing), { sub: `${fmtNum(stats.live.botGames)} bot oyunu` }),
      stat('Açık masa', fmtNum(stats.live.openRooms)),
      stat('Başlayan oyun', fmtNum(stats.started), { sub: `${when(stats.since)} itibarıyla` }),
      stat('Biten / iptal', `${fmtNum(stats.finished)} / ${fmtNum(stats.aborted)}`),
      stat('Ödeme oranı', stats.wagered ? pct((stats.paid / stats.wagered) * 100) : '—', { sub: `${mc(stats.wagered)} bahis` })) : null,
    wrap,
    card('Canlı masalar', tablesBox, { sub: '8 saniyede bir yenilenir' }));
}

/* ============================== BOTLAR ============================== */
export async function renderBots() {
  const r = await api.get('/api/admin/bots');
  const wrap = h('div', { class: 'ad-stack' });
  function gameCard(game) {
    const S = `games.${game}.bot`;
    const title = game === 'chess' ? 'Satranç botu' : 'Pişti botu';
    const b = getPath(A.draft, S);
    const stats = r.stats.games[game];
    const thresholds = grid(3,
      field('Orta kademe seviyesi', num(S, 'levelThresholds.medium', { min: 2, max: 999 })),
      field('Zor kademe seviyesi', num(S, 'levelThresholds.hard', { min: 3, max: 999 })),
      field('Usta kademe seviyesi', num(S, 'levelThresholds.expert', { min: 4, max: 1000 })));
    const allowed = new Set(b.allowedLevels);
    const allowedRow = h('div', { class: 'ad-chips' }, TIERS.map((t) => {
      const input = h('input', { type: 'checkbox', checked: allowed.has(t) });
      input.addEventListener('change', () => {
        const cur = new Set(getPath(A.draft, `${S}.allowedLevels`));
        if (input.checked) cur.add(t); else cur.delete(t);
        setPath(A.draft, `${S}.allowedLevels`, TIERS.filter((x) => cur.has(x)));
        A.dirty.add(S); document.querySelectorAll(`[data-savebar="${S}"]`).forEach((el) => el.classList.add('is-dirty'));
      });
      return h('label', { class: 'ad-check' }, input, h('span', {}, TIER_LABEL[t]));
    }));
    const tierCols = TIERS.map((t) => h('div', { class: 'ad-tier' },
      h('div', { class: 'ad-tier-head' }, h('b', {}, TIER_LABEL[t]), chip(`${fmtNum(stats[t].games)} oyun`)),
      field('Kazanç çarpanı', num(S, `payouts.${t}`, { min: 1, max: 5, step: 0.05, suffix: 'x' })),
      game === 'chess'
        ? [field('Arama derinliği', num(S, `levels.${t}.depth`, { min: 1, max: 5 }), '1 en zayıf, 5 en güçlü'), field('Hata oranı', num(S, `levels.${t}.blunderPct`, { min: 0, max: 90, suffix: '%' }), 'Bilerek zayıf hamle yapma olasılığı')]
        : [field('Hata oranı', num(S, `levels.${t}.mistakePct`, { min: 0, max: 90, suffix: '%' }), 'Rastgele kart atma olasılığı'), field('Hafıza', num(S, `levels.${t}.memoryPct`, { min: 0, max: 100, suffix: '%' }), 'Oynanmış kartları hatırlama oranı')],
      field('Düşünme süresi', num(S, `levels.${t}.thinkMs`, { min: 300, max: game === 'chess' ? 6000 : 5000, step: 100, suffix: 'ms' })),
      h('div', { class: 'ad-tier-stats' },
        h('span', {}, 'Oyuncu kazancı ', h('b', {}, pct(stats[t].winRate))),
        h('span', {}, 'RTP ', h('b', { class: stats[t].rtp > 100 ? 'is-neg' : '' }, pct(stats[t].rtp))),
        h('span', {}, 'Kasa ', h('b', { class: stats[t].houseNet < 0 ? 'is-neg' : 'is-pos' }, mc(stats[t].houseNet))))));
    return card(title, h('div', { class: 'ad-stack' },
      grid(3,
        field('Zorluk belirleme', select(S, 'mode', [['level', 'Oyuncu seviyesine göre (önerilen)'], ['choice', 'Oyuncu seçer'], ['fixed', 'Herkese aynı']], { onChange: paint })),
        field('Varsayılan kademe', select(S, 'defaultLevel', TIERS.map((t) => [t, TIER_LABEL[t]]))),
        field('Seçilebilir kademeler', allowedRow)),
      b.mode === 'level' ? h('div', { class: 'ad-stack' },
        grid(2,
          field('Daha zor bot seçimi', toggle(S, 'allowHarder', 'Oyuncu kendi kademesinden zor botu seçebilir')),
          field('Kademeli zorlaşma', toggle(S, 'smooth', 'İki eşik arasında her seviyede bot biraz daha güçlenir'))),
        thresholds,
        h('p', { class: 'ad-hint' }, 'Seviye moduna göre bahisli oyunda oyuncunun kademesi seviyesiyle belirlenir; seviyesinin altındaki kademeleri seçemez. Antrenmanda tüm açık kademeler seçilebilir.')) : null,
      h('div', { class: 'ad-tiers' }, tierCols),
      saveBar(S, paint, { note: `${title} ayarlarında kaydedilmemiş değişiklik var` })));
  }
  function paint() { replace(wrap, gameCard('chess'), gameCard('pisti')); }
  paint();
  return page('Bot zorlukları', 'Kademe parametreleri, seviye eşikleri ve ödeme çarpanları. Tablodaki RTP, oyunculara ödenen tutarın bahse oranıdır; %100 üstü kasanın zarar ettiği anlamına gelir.',
    wrap,
    card('İstatistikler', h('div', { class: 'ad-stack' },
      h('p', { class: 'ad-hint' }, `${when(r.stats.since)} tarihinden beri toplanıyor.`),
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', on: { click: async (e) => { if (await confirmDialog({ title: 'Bot istatistiklerini sıfırla', body: 'Tüm bot oyun sayaçları sıfırlanır.', confirmText: 'Sıfırla', danger: true })) { await run(e.currentTarget, () => api.post('/api/admin/bots/reset-stats'), 'Sıfırlandı'); location.reload(); } } } }, 'İstatistikleri sıfırla'))));
}

