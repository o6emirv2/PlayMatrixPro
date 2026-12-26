/* Yönetim: ONE BlackJack. Canlı masa, duraklatma, limitler, yan bahisler ve bahis türüne göre ödeme oranları. */
import { h, fmtNum } from '../core/dom.js?v=9';
import { api } from '../core/api.js?v=9';
import { serverNow } from '../core/config.js?v=9';
import { onSocket } from '../core/socket.js?v=9';
import { A, getPath, page, card, grid, stat, table, chip, empty, playerCell, mc, pct, when, action, field, num, toggle, saveBar, paintIf } from './kit.js?v=9';

const PHASE = {
  idle: 'Masada kimse yok', paused: 'Durduruldu', bet: 'Bahis alınıyor', close: 'Bahisler kapandı', deal: 'Kart dağıtılıyor', insure: 'Sigorta soruluyor', peek: 'Krupiye kartına bakıyor',
  decide: 'Oyuncular karar veriyor', draw: 'Kart çekiliyor', dealer: 'Krupiye oynuyor', result: 'Sonuçlar açıklanıyor', collect: 'Kartlar toplanıyor'
};
const TIMED = ['bet', 'insure', 'decide']; // süresi oyuncuyu ilgilendiren adımlar
const STATE = { bet: ['Bahis koydu', ''], think: ['Düşünüyor', 'warn'], play: ['Elde', ''], win: ['Kazandı', 'good'], push: ['Berabere', ''], loss: ['Kaybetti', 'bad'] };
/** [anahtar, ad, kuralların uzun vadedeki ödeme oranı (%)]. Oranlar 8 desteyle hesaplandı. */
const BETS = [['main', 'Ana bahis', 99.5], ['pp', 'Perfect Pairs', 95.9], ['t3', '21+3', 96.3], ['c7', 'Crazy 7', 95.1], ['bust', 'Bust Bonus', 93.8], ['insurance', 'Sigorta', 92.5]];
const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };

const points = (c) => (c[0] === 'A' ? 1 : 'TJQK'.includes(c[0]) ? 10 : Number(c[0]));
/** Açık kartların toplamı; as, taşırmadıkça 11 sayılır. */
function total(cards) {
  const open = cards.filter(Boolean);
  const sum = open.reduce((s, c) => s + points(c), 0);
  return open.some((c) => c[0] === 'A') && sum + 10 <= 21 ? sum + 10 : sum;
}
const faces = (cards) => cards.map((c) => (c ? h('span', { class: `ad-pc ${'HD'.includes(c[1]) ? 'is-red' : ''}`.trim() }, c[0] === 'T' ? '10' : c[0], h('i', {}, SUIT[c[1]])) : h('span', { class: 'ad-pc is-back', title: 'Kapalı kart' })));

export async function renderBlackjack(ctx) {
  let state = (await api.get('/api/admin/blackjack')).state;
  const S = 'games.blackjack';

  /* ---- Canlı masa ---- */
  const status = h('span', {});
  const clock = h('b', { class: 'num ad-bj-clock' });
  const hands = h('div', { class: 'ad-bj-hands' });
  const stage = h('div', { class: 'ad-bj' }, h('span', { class: 'ad-scene-status' }, h('span', { class: 'live-dot' }), status), clock, hands);
  const read = (label) => { const b = h('b', { class: 'num' }); const small = h('small'); return { el: h('div', { class: 'ad-read' }, h('span', {}, label), b, small), set(value, note = '') { b.textContent = value; small.textContent = note; } }; };
  const round = read('El'); const seated = read('Bahisli oyuncu'); const staked = read('Eldeki bahis'); const watching = read('İzleyen');
  const paintClock = () => { const left = state.round && TIMED.includes(state.phase) ? Math.max(0, state.round.endsAt - serverNow()) : 0; clock.textContent = left ? `${Math.ceil(left / 1000)} sn` : ''; };

  function paintStage() {
    const r = state.round;
    status.textContent = PHASE[state.phase];
    paintClock();
    round.set(r?.no ? `#${fmtNum(r.no)}` : '—', r?.no ? 'el sırası' : 'el yok');
    seated.set(fmtNum(state.playersCount), state.playersCount ? 'bu elde' : 'bahis yok');
    staked.set(mc(state.staked), 'ana ve yan bahisler');
    watching.set(fmtNum(state.watchers), 'açık masa ekranı');
    paintIf(hands, r && [r.dealer, r.lanes], () => {
      const row = (label, cards) => (cards?.length ? h('div', { class: 'ad-bj-hand' }, h('small', {}, label), h('span', { class: 'ad-pcs' }, faces(cards)), h('b', { class: 'num' }, String(total(cards)))) : null);
      const split = r && r.lanes.a;
      return h('div', {}, r ? [row('Krupiye', r.dealer), row(split ? 'Ortak el (bölmeyenler)' : 'Oyuncular', r.lanes.m), row('Bölünen 1. el', r.lanes.a), row('Bölünen 2. el', r.lanes.b)] : null);
    });
  }

  /* ---- Kontrol, oyuncular, geçmiş, istatistik ---- */
  const controls = h('div'); const playersBox = h('div'); const historyBox = h('div'); const statsBox = h('div'); const betsBox = h('div');
  const post = (path) => () => api.post(`/api/admin/blackjack/${path}`, {});
  const took = (r) => { if (r?.state) { state = r.state; paint(); } };

  function paint() {
    const s = state;
    paintStage();
    const stopping = s.paused || s.pauseRequested;
    paintIf(controls, [s.paused, s.pauseRequested, s.phase === 'idle'], () => h('div', { class: 'ad-control' },
      h('p', { class: `ad-phase is-${s.paused ? 'paused' : s.phase === 'idle' ? 'idle' : 'running'}` }, h('span', { class: 'ad-dot' }), s.paused ? 'Durduruldu' : s.phase === 'idle' ? 'Hazır, oyuncu bekliyor' : 'Masa açık', s.pauseRequested ? h('small', {}, 'Bu el bitince duracak') : null),
      stopping
        ? action('Devam ettir', { icon: 'play', variant: 'btn-gold', sm: false, call: post('resume'), ok: 'Masa yeniden açıldı', after: took })
        : action('Durdur', { icon: 'pause', sm: false, call: post('pause'), ok: s.phase === 'idle' ? 'Masa durduruldu' : 'El bitince duracak', after: took })));
    paintIf(playersBox, s.players, () => table([
      { label: 'Oyuncu', render: (p) => playerCell(p, { size: 28, href: `#/users/${encodeURIComponent(p.uid)}` }) },
      { label: 'Bahis', num: true, render: (p) => mc(p.amount) },
      { label: 'Durum', render: (p) => chip(...STATE[p.state]) },
      { label: 'Ödeme', num: true, render: (p) => (p.payout ? h('span', { class: 'is-pos' }, mc(p.payout)) : '—') }
    ], s.players, { empty: 'Bu elde bahis yok.', emptyIcon: 'blackjack' }));
    paintIf(historyBox, s.history, () => (s.history.length
      ? h('div', { class: 'ad-mults is-wide' }, s.history.map((x) => h('span', { class: `ad-mult ${x.dealer > 21 ? 'is-high' : x.hand > x.dealer && x.hand <= 21 && !x.natural ? 'is-mid' : 'is-low'}`, title: `#${x.no}, ${when(x.at)}` }, `${x.natural ? 'BJ' : x.dealer} – ${x.hand}`)))
      : empty('Henüz tamamlanan el yok.', 'history')));
    const st = s.stats;
    paintIf(statsBox, st, () => grid(6,
      stat('Oynanan el', '', { n: st.rounds, key: 'bj:rounds' }),
      stat('Bahisli oyuncu', '', { n: st.bets, key: 'bj:bets' }),
      stat('Toplam bahis', '', { n: st.wagered, key: 'bj:wagered', format: mc }),
      stat('Toplam ödeme', '', { n: st.paid, key: 'bj:paid', format: mc }),
      stat('Ödeme oranı', st.wagered ? pct(st.rtpPct) : '—', { sub: 'Oyunculara dönen pay' }),
      stat('Kasa net', '', { n: st.houseProfit, key: 'bj:house', format: mc, status: st.houseProfit < 0 ? 'bad' : 'good', sub: `${when(st.since)} tarihinden beri` })));
    paintIf(betsBox, st.by, () => table([
      { label: 'Bahis', render: ([, name]) => h('b', {}, name) },
      { label: 'Toplam bahis', num: true, render: ([k]) => mc(st.by[k].wagered) },
      { label: 'Toplam ödeme', num: true, render: ([k]) => mc(st.by[k].paid) },
      { label: 'Ödeme oranı', num: true, render: ([k]) => (st.by[k].wagered ? pct(st.by[k].rtpPct) : '—') },
      { label: 'Beklenen oran', num: true, render: ([, , rtp]) => pct(rtp) },
      { label: 'Kasa net', num: true, render: ([k]) => { const net = st.by[k].wagered - st.by[k].paid; return h('span', { class: net < 0 ? 'is-neg' : 'is-pos' }, mc(net)); } }
    ], BETS));
  }

  /* ---- Ayarlar ---- */
  const settings = card('Oyun ayarları', h('div', { class: 'ad-stack' },
    grid(3,
      field('Durum', toggle(S, 'enabled', 'BlackJack açık')),
      field('En düşük ana bahis', num(S, 'minBet', { min: 10, max: 5000, suffix: 'MC' }), 'En az 10 MC'),
      field('En yüksek ana bahis', num(S, 'maxBet', { min: 10, max: 5000, suffix: 'MC' }), 'En çok 5.000 MC')),
    grid(4,
      field('Yan bahisler', toggle(S, 'sideBetsEnabled', 'Açık')),
      field('En yüksek yan bahis', num(S, 'sideMax', { min: 10, max: 5000, suffix: 'MC' }), 'Her yan bahis için ayrı ayrı uygulanır.'),
      field('Bahis süresi', num(S, 'betSec', { min: 8, max: 30, suffix: 'sn' }), 'Kartlar dağıtılmadan önce'),
      field('Karar süresi', num(S, 'decideSec', { min: 6, max: 25, suffix: 'sn' }), 'Süre dolunca oyuncu kalmış sayılır.')),
    saveBar(S, { note: 'BlackJack ayarlarında kaydedilmemiş değişiklik var', validate: () => {
      const c = getPath(A.draft, S);
      if (c.minBet > c.maxBet) return 'En düşük bahis, en yüksek bahisten büyük olamaz.';
      return c.sideMax < c.minBet ? 'En yüksek yan bahis, en düşük bahisten küçük olamaz.' : '';
    } })), { tone: 'blackjack', icon: 'sliders-horizontal', sub: 'Kaydedince bir sonraki elden itibaren geçerli olur.' });

  /* ---- Canlı güncelleme ---- */
  paint();
  const reload = async () => { const r = await api.get('/api/admin/blackjack').catch(() => null); if (r && ctx.alive()) took(r); };
  const off = onSocket('bj:admin', (s) => { state = s; paint(); });
  const timer = setInterval(paintClock, 250);
  ctx.onLeave(() => { off(); clearInterval(timer); });
  ctx.every(reload, 5000); // bahisler adım değişmeden de gelir
  ctx.onRefresh(reload);

  return page('BlackJack masası', 'Canlı krupiyeli masa, bahis limitleri, yan bahisler ve ödeme oranları.',
    h('div', { class: 'ad-split is-wide' },
      card('Canlı masa', h('div', { class: 'ad-stack' }, stage, h('div', { class: 'ad-reads' }, round.el, seated.el, staked.el, watching.el)), { tone: 'blackjack', icon: 'blackjack', sub: 'Oyuncuların şu an gördüğü gerçek el' }),
      card('Masa kontrolü', h('div', { class: 'ad-stack' }, controls,
        h('p', { class: 'ad-hint' }, 'Durdurunca süren el tamamlanır, bahisler ödenir, yeni el açılmaz. Kartlar her elde 8 desteden güvenli rastgele sayılarla karılır; panelden kart belirlenemez.'),
        h('h3', { class: 'ad-h3' }, 'Son eller'),
        historyBox,
        h('p', { class: 'ad-hint' }, 'Önce krupiyenin, sonra ortak elin toplamı. Yeşil: krupiye battı, mavi: ortak el kazandı.')), { tone: 'wheel', icon: 'gamepad-2' })),
    card('Bu eldeki oyuncular', playersBox, { tone: 'social', icon: 'users' }),
    card('İstatistik', h('div', { class: 'ad-stack' }, statsBox, betsBox), { tone: 'level', icon: 'chart-column', actions: action('Sıfırla', { icon: 'rotate-ccw', variant: 'btn-ghost', confirm: { title: 'İstatistikleri sıfırla', body: 'El, bahis ve ödeme sayaçları sıfırlanır. Oyuncu bakiyeleri etkilenmez.', confirmText: 'Sıfırla', danger: true }, call: post('reset-stats'), ok: 'İstatistikler sıfırlandı', after: took }) }),
    settings);
}
