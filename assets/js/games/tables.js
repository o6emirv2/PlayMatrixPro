/* Satranç ve Pişti ortak istemcisi. Üç ekran: lobi (oda kurma) → oda (rakip bekleme) → oyun (yalnızca masa ya da tahta).
   Oyun ekranında site çubuğu ve yan panel yoktur; menü, mesaj, sonuç ve rövanş masanın üstünde açılır. */
import { h, icon, qs, fmtNum, fmtShort, countdown, params, setParam, withLoading, replace, floorSafe, append, prefersReducedMotion } from '../core/dom.js?v=7';
import { state, on, setInGame } from '../core/store.js?v=7';
import { onSocket, request, onStatus } from '../core/socket.js?v=7';
import { serverNow } from '../core/config.js?v=7';
import { toast, confirmDialog, avatar, errorState, pushLayer, openMenu, openDrawer, closeDrawer } from '../core/ui.js?v=7';
import { api } from '../core/api.js?v=7';
import { refreshProfile } from '../core/app.js?v=7';
import { animateNumber } from '../core/appshell.js?v=7';
import { sound } from '../core/sound.js?v=7';
import { confetti, celebrate } from '../core/fx.js?v=7';
import { introDone, afterIntro } from './intro.js?v=7';
import { initGame, commonMenu, paintDots } from './shell.js?v=7';

const TIERS = ['easy', 'medium', 'hard', 'expert'];
const TIER_LABEL = { easy: 'Kolay', medium: 'Orta', hard: 'Zor', expert: 'Usta' };
const CANCEL_TEXT = {
  expired: 'Oda 10 dakika içinde dolmadığı için kapandı. Bahsin iade edildi.',
  host_left: 'Bağlantın koptuğu için oda kapandı. Bahsin iade edildi.',
  maintenance: 'Oyun bakıma alındığı için oda kapandı. Bahsin iade edildi.',
  server: 'Sunucu bakımı nedeniyle oda kapandı. Bahsin iade edildi.',
  admin: 'Oda yönetici tarafından kapatıldı. Bahsin iade edildi.'
};
const SPLASH_MS = 1500;
const fmtX = (n) => `${String(Math.round(Number(n || 0) * 100) / 100).replace('.', ',')}x`;
const fmtRake = (n) => `%${String(n).replace('.', ',')}`;

/** Kural metinlerinin yönetici ayarına bağlı ortak parçaları (bahis sınırı, masa payı, bot gücü). */
export function ruleText(c) {
  const b = c.bot || {};
  let bot = 'Şu an bota karşı bahisli oyun kapalı.';
  if (b.enabled !== false) {
    if (b.mode === 'fixed') bot = `Herkes ${TIER_LABEL[b.defaultLevel] || 'aynı'} bota karşı oynar.`;
    else if (b.mode === 'choice') bot = 'Bot gücünü açık kademelerden kendin seçersin; zor bot daha yüksek çarpan öder.';
    else bot = `Bahisli bot oyunlarında botun gücünü seviyen belirler: seviyen yükseldikçe bot güçlenir.${b.allowHarder ? ' İstersen daha zor bir botu seçip daha yüksek çarpanla oynayabilirsin.' : ''}`;
  }
  return {
    bet: c.minBet ? `Bahis en az ${fmtNum(c.minBet)}, en çok ${fmtNum(c.maxBet)} MC'dir.` : 'Bahis sınırları oda kurarken görünür.',
    prize: `Oyuncuya karşı kazanan iki bahsin toplamını alır${c.rakePct ? `; toplamdan ${fmtRake(c.rakePct)} masa payı düşülür` : ''}. Bota karşı kazanırsan bahsin, botun kademe çarpanıyla ödenir.`,
    bot
  };
}

/**
 * @param {object} o
 * @param {'chess'|'pisti'} o.game
 * @param {string} o.title
 * @param {(cfg)=>Array} o.rules        Kurallar; bahis ve süre sınırları yönetici ayarından yazılır
 * @param {string} o.tagline            Lobi başlığının altındaki tek cümle
 * @param {(cfg)=>string} o.settingsText Oda ayarlarının kısa özeti (ör. "10 dk + 0 sn")
 * @param {object} o.ui                 Oyuna özel arayüz: { mount(stage, ctx), update(view, ctx), unmount(), isTurn, canAbort, status(view) → [yazı, durum],
 *                                      seatExtra(player, view, ctx), strip?, tools?, dock?, menu?, details? (view, ctx), resultScore?, resultExtra?, resultDelay? }
 */
/** Oyunun bitiş nedeni, oyuncunun gözünden. */
export function reasonText(v) {
  const r = v.result || {};
  const won = r.outcome === 'win'; const lost = r.outcome === 'loss';
  const text = {
    resign: ['Rakibin pes etti', 'Pes ettin'],
    abandon: ['Rakibin oyundan ayrıldı', 'Oyundan ayrıldın'],
    timeout: ['Rakibinin süresi doldu', 'Süren doldu']
  }[r.reason];
  return (text && (won ? text[0] : lost ? text[1] : '')) || r.reasonLabel || 'Oyun bitti';
}

export function createTableClient(o) {
  const { game, title, ui } = o;
  const S = {
    view: null, lobby: [], live: null, emotes: [], hello: false, linked: false, helloError: null,
    mode: 'bot', bet: 0, tier: '', practice: false, screen: '', details: null,
    mounted: false, els: {}, pendingParams: true, resultId: '', resultHidden: false, incomingSeen: false, resultFor: '', resultAt: 0, resultTimer: 0, splashEnd: 0, setupKey: '', timers: new Set()
  };
  const main = qs('#tbMain');
  const cfg = () => state.config?.games?.[game] || null;
  const me = () => state.profile?.uid || null;
  const loggedIn = () => state.auth.status === 'ready' && !!state.profile;
  /** Oyuncuya karşı masada kazananın aldığı tutar (sunucudaki prizeFor ile aynı yuvarlama). */
  const tablePrize = (bet) => floorSafe((2 * bet * (100 - (cfg()?.rakePct || 0))) / 100);
  const rules = () => o.rules(cfg() || {});
  const closed = () => { const c = cfg(); const m = state.config?.maintenance; return !!c && (!c.enabled || !!m?.games?.[game] || !!m?.site); };

  /* ------------------------------ Yardımcılar ------------------------------ */
  async function act(event, payload = {}, { quiet = false } = {}) {
    const res = await request(`${game}:${event}`, payload, 15000);
    if (!res.ok && !quiet) toast({ title: res.message || 'İşlem tamamlanamadı.', tone: 'error' });
    if (res.ok && res.table) applyView(res.table);
    return res;
  }

  function clampBet(v) {
    const c = cfg();
    if (!c) return Math.trunc(Number(v) || 0);
    return Math.min(c.maxBet, Math.max(c.minBet, Math.trunc(Number(v) || c.minBet)));
  }

  function savePrefs() { try { localStorage.setItem(`pm_${game}_prefs`, JSON.stringify({ mode: S.mode, bet: S.bet, tier: S.tier, practice: S.practice })); } catch (_) { /* yoksay */ } }
  function loadPrefs() {
    try { Object.assign(S, JSON.parse(localStorage.getItem(`pm_${game}_prefs`) || '{}')); } catch (_) { /* yoksay */ }
    if (!['bot', 'public', 'private'].includes(S.mode)) S.mode = 'bot';
  }

  function myLevel() { return state.profile?.level || 1; }
  function baseTier() {
    const b = cfg()?.bot; if (!b) return 'easy';
    const t = b.levelThresholds; const L = myLevel();
    return L >= t.expert ? 'expert' : L >= t.hard ? 'hard' : L >= t.medium ? 'medium' : 'easy';
  }
  /** Seçilebilir kademeler ve varsayılan seçim. */
  function tierOptions() {
    const b = cfg()?.bot;
    if (!b) return { list: [], selected: '' };
    const allowed = b.allowedLevels || [];
    let list;
    if (S.practice) list = TIERS.map((t) => ({ tier: t, enabled: allowed.includes(t) }));
    else if (b.mode === 'fixed') list = TIERS.map((t) => ({ tier: t, enabled: t === b.defaultLevel }));
    else if (b.mode === 'choice') list = TIERS.map((t) => ({ tier: t, enabled: allowed.includes(t) }));
    else {
      const base = baseTier(); const bi = TIERS.indexOf(base);
      list = TIERS.map((t, i) => ({ tier: t, enabled: i === bi || (i > bi && b.allowHarder && allowed.includes(t)), locked: i < bi }));
    }
    const fallback = b.mode === 'level' && !S.practice ? baseTier() : (list.find((x) => x.tier === b.defaultLevel && x.enabled) || list.find((x) => x.enabled))?.tier || '';
    const selected = list.find((x) => x.tier === S.tier && x.enabled) ? S.tier : fallback;
    return { list, selected };
  }

  function paintPrize() {
    const el = qs('#tbPrize'); const c = cfg();
    if (!el || !c) return;
    const free = S.mode === 'bot' && S.practice;
    const short = !free && loggedIn() && state.profile.balance < S.bet;
    el.classList.toggle('is-short', short);
    el.classList.toggle('is-free', free);
    const put = (pic, small, big, note) => {
      replace(el, pic, h('span', { class: 'tb-prize-text' }, h('small', {}, small), h('strong', {}, big)));
      qs('#tbPrizeNote').textContent = note;
    };
    if (free) { put(icon('shield-check'), 'Antrenman', 'Bahissiz', 'Bakiyen değişmez, oyun seviyene sayılmaz.'); return; }
    if (short) { put(icon('circle-alert'), 'Bakiyen yetersiz', `${fmtNum(state.profile.balance)} MC`, `Daha düşük bahis seç${c.bot?.practice ? ' ya da antrenman oyna' : ''}.`); return; }
    const p = S.mode === 'bot' ? c.bot?.payouts?.[tierOptions().selected] || 0 : 0;
    const prize = S.mode === 'bot' ? floorSafe(S.bet * p) : tablePrize(S.bet);
    put(h('i', { class: 'tb-potpic', 'aria-hidden': 'true' }), 'Kazanırsan', `${fmtNum(prize)} MC`,
      S.mode === 'bot' ? `Çarpan ${fmtX(p)}. Beraberlikte bahsin iade edilir.` : `${c.rakePct ? `${fmtRake(c.rakePct)} masa payı düşülür. ` : ''}Beraberlikte bahisler iade edilir.`);
  }

  function seatPlayer(view, top) {
    const myUid = view.you;
    const players = view.players || [];
    const mine = players.find((p) => p.uid === myUid) || players[0];
    const other = players.find((p) => p !== mine) || null;
    return top ? other : mine;
  }

  /* ------------------------------ Lobi ------------------------------ */
  function renderLobby() {
    unmountPlay();
    const setup = h('div', { class: 'panel tb-setup', id: 'tbSetup' });
    const reload = async (e) => {
      const b = e.currentTarget;
      b.classList.add('is-spinning');
      const r = await refreshLobby();
      b.classList.remove('is-spinning');
      if (!r.ok) toast({ title: 'Odalar yenilenemedi', body: r.message, tone: 'error' });
    };
    show('lobby', h('section', { class: 'tb-lobby' },
      h('header', { class: 'tb-hero' },
        h('span', { class: 'tb-hero-pic', 'aria-hidden': 'true' }),
        h('div', { class: 'tb-hero-text' },
          h('div', { class: 'tb-live', id: 'tbLive' }, liveText()),
          h('h1', { class: 'tb-title display' }, title),
          h('p', { class: 'tb-tagline' }, o.tagline))),
      h('div', { class: 'tb-lobby-grid' }, setup,
        h('div', { class: 'tb-side-col' },
          h('div', { class: 'panel tb-open' },
            h('div', { class: 'tb-card-head' }, h('h2', {}, 'Açık odalar'), h('button', { class: 'circle-btn', type: 'button', 'aria-label': 'Listeyi yenile', on: { click: reload } }, icon('refresh-cw'))),
            h('div', { class: 'room-list', id: 'tbRooms' })),
          h('form', { class: 'panel tb-code', on: { submit: (e) => { e.preventDefault(); joinByCode(qs('#tbCodeInput').value); } } },
            h('label', { class: 'tb-card-head', for: 'tbCodeInput' }, h('h2', {}, 'Kodla katıl')),
            h('div', { class: 'tb-code-row' },
              h('input', { class: 'input tb-code-input', id: 'tbCodeInput', maxlength: '6', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'Oda kodu' }),
              h('button', { class: 'btn btn-gold', type: 'submit' }, 'Katıl'))),
          h('div', { class: 'panel tb-record', id: 'tbRecord', hidden: true })))));
    paintSetup();
    paintRecord();
    paintRooms();
  }

  /** Oyuncunun bu oyundaki karnesi: kazanma oranı ve sonuç dağılımı. */
  function paintRecord() {
    const box = qs('#tbRecord'); if (!box) return;
    const st = loggedIn() ? state.profile.statsDetail?.[game] : null;
    box.hidden = !st || !st.played;
    if (box.hidden) return;
    const w = st.wins || 0; const d = st.draws || 0; const l = st.losses || 0;
    const total = Math.max(1, w + d + l);
    const part = (n, cls) => (n ? h('i', { class: cls, style: { 'flex-grow': String(n) } }) : null);
    const key = (cls, name, n) => h('span', { class: `tb-rec-key ${cls}` }, `${name} `, h('b', {}, fmtNum(n)));
    replace(box,
      h('div', { class: 'tb-card-head' }, h('h2', {}, 'Karnen'), h('span', { class: 'tb-rec-rate' }, `%${Math.round((w / total) * 100)}`, h('small', {}, ' kazanma'))),
      h('div', { class: 'tb-rec-bar', role: 'img', 'aria-label': `${st.played} oyun: ${w} galibiyet, ${d} beraberlik, ${l} mağlubiyet` }, part(w, 'is-win'), part(d, 'is-draw'), part(l, 'is-loss')),
      h('div', { class: 'tb-rec-keys' }, key('is-win', 'Galibiyet', w), key('is-draw', 'Beraberlik', d), key('is-loss', 'Mağlubiyet', l)));
  }

  function liveText() {
    const l = S.live;
    if (!l) return 'Odalar yükleniyor';
    return `${fmtNum(l.openRooms || 0)} açık oda, ${fmtNum(l.playing || 0)} oyun sürüyor`;
  }

  function paintSetup() {
    const box = qs('#tbSetup'); if (!box) return;
    const c = cfg();
    S.setupKey = `${loggedIn()}|${myLevel()}`;
    if (!c) { replace(box, h('div', { class: 'skel tb-skel' })); return; }
    if (closed()) {
      replace(box, h('div', { class: 'empty' }, icon('wrench'), h('strong', {}, `${title} şu an bakımda`), h('p', { class: 'muted' }, 'Kısa süre içinde yeniden açılacak. Açık bahis varsa iade edildi.')));
      return;
    }
    if (!S.bet) S.bet = c.minBet;
    S.bet = clampBet(S.bet);
    const botOn = c.bot?.enabled || c.bot?.practice;
    if (!botOn && S.mode === 'bot') S.mode = 'public';
    if (S.mode === 'bot' && !c.bot.enabled) S.practice = true;
    if (S.mode === 'bot' && !c.bot.practice) S.practice = false;
    const modes = [
      { id: 'bot', ic: 'bot', name: 'Bota karşı', sub: 'Beklemeden başla', hidden: !botOn },
      { id: 'public', ic: 'users', name: 'Açık oda', sub: 'Lobiden rakip gelir' },
      { id: 'private', ic: 'lock', name: 'Özel oda', sub: 'Kodla arkadaşın gelir' }
    ].filter((m) => !m.hidden);
    const modeGrid = h('div', { class: 'mode-grid', role: 'radiogroup', 'aria-label': 'Rakip türü' }, modes.map((m) => h('button', {
      class: 'mode', type: 'button', role: 'radio', 'aria-checked': String(S.mode === m.id),
      on: { click: () => { S.mode = m.id; sound.play('click'); savePrefs(); paintSetup(); } }
    }, icon(m.ic), h('strong', {}, m.name), h('span', {}, m.sub))));

    let betBlock = null;
    if (!(S.mode === 'bot' && S.practice)) {
      const input = h('input', { type: 'number', inputmode: 'numeric', min: String(c.minBet), max: String(c.maxBet), step: '100', value: String(S.bet), 'aria-label': 'Bahis miktarı' });
      const chips = stakeChips(c).map((v, i) => h('button', { class: `cchip is-c${(i % 5) + 1}`, type: 'button', data: { v: String(v) }, 'aria-label': `${fmtNum(v)} MC`, on: { click: () => { setBet(v); sound.play('click'); } } }, h('span', {}, fmtShort(v))));
      const setBet = (v) => {
        S.bet = clampBet(v); input.value = String(S.bet); savePrefs(); paintPrize();
        for (const el of chips) el.setAttribute('aria-pressed', String(Number(el.dataset.v) === S.bet));
      };
      input.addEventListener('change', () => setBet(input.value));
      input.addEventListener('focus', () => input.select());
      // Küsuratlı tutar bir sonraki yuvarlak basamağa oturur (ör. 730 → 800, geri 700)
      const step = (dir) => { const s = S.bet + dir >= 2000 ? 500 : 100; setBet(dir > 0 ? Math.floor(S.bet / s) * s + s : Math.ceil(S.bet / s) * s - s); };
      setBet(S.bet);
      betBlock = h('div', { class: 'tb-field' },
        h('div', { class: 'tb-field-head' }, h('span', { class: 'mini-label' }, 'Bahis'), h('span', { class: 'faint small' }, `${fmtNum(c.minBet)} – ${fmtNum(c.maxBet)} MC`)),
        h('div', { class: 'tb-bet' },
          h('div', { class: 'amount' },
            h('button', { type: 'button', 'aria-label': 'Azalt', on: { click: () => step(-1) } }, icon('minus')),
            input,
            h('button', { type: 'button', 'aria-label': 'Artır', on: { click: () => step(1) } }, icon('plus'))),
          h('div', { class: 'tb-chips', role: 'group', 'aria-label': 'Hazır bahisler' }, chips)));
    }

    let botBlock = null;
    if (S.mode === 'bot') {
      const t = tierOptions();
      S.tier = t.selected;
      const b = c.bot;
      const note = S.practice ? 'Antrenmanda istediğin gücü seçebilirsin.'
        : b.mode === 'level' ? `Seviye ${myLevel()} için bot gücün ${TIER_LABEL[baseTier()]}.${b.allowHarder ? ' Daha zorunu seçersen çarpan yükselir.' : ' Seviyen yükseldikçe bot da güçlenir.'}`
          : b.mode === 'fixed' ? `Tüm oyuncular ${TIER_LABEL[b.defaultLevel]} bota karşı oynar.` : 'Zor bot daha yüksek çarpan öder.';
      botBlock = h('div', { class: 'tb-field' },
        h('div', { class: 'tb-field-head' }, h('span', { class: 'mini-label' }, 'Bot gücü'),
          (b.enabled && b.practice) ? h('label', { class: 'switch-row small' },
            h('span', {}, 'Bahissiz antrenman'),
            h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked: S.practice, on: { change: (e) => { S.practice = e.target.checked; savePrefs(); paintSetup(); } } }), h('span'))) : null),
        h('div', { class: 'tb-tiers' }, t.list.map((x) => h('button', {
          class: `tb-tier is-${x.tier}`, type: 'button', disabled: !x.enabled, 'aria-pressed': String(x.tier === t.selected),
          title: x.locked ? 'Seviyen bu kademeyi geçti' : !x.enabled ? 'Bu kademe şu an kapalı' : undefined,
          on: { click: () => { S.tier = x.tier; sound.play('click'); savePrefs(); paintSetup(); } }
        }, h('i', { class: 'tb-bars', 'aria-hidden': 'true' }), h('span', {}, TIER_LABEL[x.tier]), !S.practice ? h('small', {}, fmtX(b.payouts?.[x.tier])) : null, x.locked ? icon('lock', 'i-xs') : null))),
        h('p', { class: 'faint small tb-note' }, note));
    }

    const roomNote = { public: 'Hızlı eşleş aynı bahisli açık bir odaya sokar; yoksa senin için oda açar.', private: 'Oda kodunu paylaştığın arkadaşın girince oyun başlar.' }[S.mode];
    const go = (ic, text, fn, cls = 'btn-gold') => h('button', { class: `btn ${cls} btn-lg`, type: 'button', on: { click: (e) => fn(e.currentTarget) } }, icon(ic), text);
    const cta = h('div', { class: 'tb-cta' },
      S.mode === 'bot' ? go('play-f', 'Oyunu başlat', startBot)
        : S.mode === 'public' ? [go('zap', 'Hızlı eşleş', quick), go('plus', 'Oda aç', (b) => createTable(b, 'public'), 'btn-line')]
          : go('lock', 'Özel oda kur', (b) => createTable(b, 'private')));

    replace(box,
      h('div', { class: 'tb-card-head' }, h('h2', {}, 'Oda kur'), h('span', { class: 'chip' }, icon('clock', 'i-xs'), o.settingsText(c))),
      modeGrid, roomNote ? h('p', { class: 'faint small tb-note' }, roomNote) : null, betBlock, botBlock,
      h('div', { class: 'tb-foot' }, h('div', { class: 'tb-prize', id: 'tbPrize' }), cta),
      h('p', { class: 'faint small tb-note', id: 'tbPrizeNote' }));
    paintPrize();
  }

  /** Yönetimdeki bahis aralığından en çok beş pul: en az, en çok ve aradaki yuvarlak tutarlar. */
  function stakeChips({ minBet, maxBet }) {
    const round = [];
    for (let p = 1; p < maxBet; p *= 10) for (const k of [1, 2.5, 5]) { const v = k * p; if (Number.isInteger(v) && v > minBet && v < maxBet) round.push(v); }
    const mid = round.length <= 3 ? round : [0, 1, 2].map((i) => round[Math.round((i * (round.length - 1)) / 2)]);
    return [...new Set([minBet, ...mid, maxBet])];
  }

  function paintRooms() {
    const list = qs('#tbRooms'); if (!list) return;
    const live = qs('#tbLive'); if (live) live.textContent = liveText();
    if (!S.hello) {
      if (S.helloError) replace(list, errorState(S.helloError, () => { S.helloError = null; paintRooms(); hello(); }));
      else replace(list, h('div', { class: 'skel tb-skel-row' }), h('div', { class: 'skel tb-skel-row' }));
      return;
    }
    if (!S.lobby.length) {
      replace(list, h('div', { class: 'empty tb-empty' }, icon('users'), h('strong', {}, 'Şu an açık oda yok'), h('p', { class: 'muted small' }, 'İlk odayı sen aç; biri girdiğinde oyun başlar.')));
      return;
    }
    replace(list, ...S.lobby.map((t) => {
      const mine = t.host?.uid === me();
      return h('div', { class: 'room' },
        avatar({ avatar: t.host?.avatar, frame: t.host?.frame, size: 42 }),
        h('div', { class: 'tb-room-meta' }, h('div', { class: 'room-name' }, t.host?.username || 'Oyuncu'), h('div', { class: 'room-sub' }, `Seviye ${t.host?.level || 1}`)),
        h('div', { class: 'room-bet' }, fmtNum(t.bet), h('small', {}, ' MC')),
        h('button', { class: `btn btn-sm ${mine ? 'btn-line' : 'btn-gold'}`, type: 'button', disabled: mine, on: { click: (e) => joinTable(e.currentTarget, t) } }, mine ? 'Senin' : 'Gir'));
    }));
  }

  async function refreshLobby() {
    const r = await request(`${game}:lobby`);
    if (r.ok) { S.lobby = r.lobby || []; S.live = r.live || S.live; paintRooms(); }
    return r;
  }

  /* ------------------------------ Lobi işlemleri ------------------------------ */
  async function startBot(btn) {
    await withLoading(btn, () => act('bot', { bet: S.bet, tier: S.tier, practice: S.practice }));
  }
  async function quick(btn) {
    await withLoading(btn, async () => {
      const r = await act('quick', { bet: S.bet });
      if (r.ok && r.matched === false) toast({ title: 'Odan açıldı', body: 'Aynı bahisle giren ilk oyuncuyla oyun başlayacak.', tone: 'info' });
    });
  }
  async function createTable(btn, visibility, invite = '') {
    await withLoading(btn, async () => {
      const r = await act('create', { bet: S.bet, visibility, invite: invite || undefined });
      if (r.ok && r.inviteError) toast({ title: 'Davet gönderilemedi', body: r.inviteError, tone: 'error' });
      else if (r.ok && invite) toast({ title: 'Davet gönderildi', body: 'Arkadaşın katıldığında oyun başlayacak.', tone: 'ok' });
    });
  }
  async function joinTable(btn, t) {
    const ok = await confirmDialog({ title: 'Odaya gir', body: `${t.host?.username || 'Oyuncu'} ile ${fmtNum(t.bet)} MC bahisli oyuna başlamak üzeresin. Kazanan ${fmtNum(tablePrize(t.bet))} MC alır.`, confirmText: 'Gir ve başla' });
    if (!ok) return;
    await withLoading(btn, async () => { const r = await act('join', { id: t.id }); if (!r.ok) refreshLobby(); });
  }
  async function joinByCode(raw) {
    const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 4) { toast({ title: 'Oda kodunu kontrol et', body: 'Kod 6 karakterden oluşur.', tone: 'error' }); return; }
    const p = await request(`${game}:peek`, { code });
    if (!p.ok) { toast({ title: p.message || 'Oda bulunamadı.', tone: 'error' }); return; }
    const t = p.table;
    if (t.status !== 'waiting') { toast({ title: 'Bu oda doldu ya da kapandı.', tone: 'error' }); return; }
    if (t.host?.uid === me()) { toast({ title: 'Bu senin odan.', tone: 'info' }); return; }
    const ok = await confirmDialog({ title: `${t.host?.username || 'Oyuncu'} seni bekliyor`, body: `${fmtNum(t.bet)} MC bahisli ${title} odası. Kazanan ${fmtNum(t.prize)} MC alır. Girdiğinde bahsin emanete alınır.`, confirmText: 'Gir ve başla' });
    if (!ok) return;
    await act('join', { code });
  }

  /** Ekranı değiştirir. Oyun ekranında site çubuğu gizlenir ve sayfa kaymaz (stil, body[data-screen] değerine bakar). */
  function show(name, node) {
    closeDrawer();
    replace(main, node);
    if (S.screen && S.screen !== name) window.scrollTo(0, 0);
    S.screen = name;
    document.body.dataset.screen = name;
  }

  /* ------------------------------ Oda: rakip bekleniyor ------------------------------ */
  function renderRoom(view) {
    unmountPlay();
    const link = `${location.origin}/games/${game}/?join=${view.code}`;
    const copy = async (text, label) => {
      try { await navigator.clipboard.writeText(text); toast({ title: `${label} kopyalandı`, tone: 'ok', timeout: 2200 }); }
      catch (_) { toast({ title: 'Kopyalanamadı', body: text, tone: 'error' }); }
    };
    const share = () => (navigator.share ? navigator.share({ title: `PlayMatrix ${title}`, text: `${title} odama gel: ${view.code}`, url: link }).catch(() => null) : copy(link, 'Bağlantı'));
    const timer = h('b', { class: 'num' }, countdown(view.waitUntil - serverNow()));
    const host = view.players[0];
    show('room', h('section', { class: 'tb-room tb-wait' },
      h('div', { class: 'rm-table' },
        h('div', { class: 'rm-seat' }, avatar({ avatar: host?.avatar, frame: host?.frame, size: 84, ring: true }), h('strong', {}, host?.username || 'Sen'), h('span', {}, `Seviye ${host?.level || 1}`)),
        h('div', { class: 'rm-pot' }, h('i', { class: 'tb-potpic', 'aria-hidden': 'true' }), h('small', {}, 'Kazanan alır'), h('b', {}, `${fmtNum(view.prize)} MC`)),
        h('div', { class: 'rm-seat is-empty' }, h('span', { class: 'rm-radar', 'aria-hidden': 'true' }, icon('user-round')), h('strong', {}, 'Boş koltuk'), h('span', {}, 'Bekleniyor'))),
      h('div', { class: 'panel rm-panel' },
        h('div', { class: 'rm-head' },
          h('div', {}, h('h1', {}, view.visibility === 'public' ? 'Açık oda' : 'Özel oda'), h('p', { class: 'muted small' }, `Bahis ${fmtNum(view.bet)} MC, ${o.settingsText(cfg() || {})}`)),
          h('span', { class: 'rm-timer' }, icon('clock', 'i-xs'), timer)),
        h('div', { class: 'code-box' },
          h('div', {}, h('span', { class: 'mini-label' }, 'Oda kodu'), h('b', {}, view.code)),
          h('div', { class: 'tb-code-actions' },
            h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: () => copy(view.code, 'Kod') } }, icon('copy'), 'Kopyala'),
            h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: share } }, icon('share'), 'Paylaş'))),
        h('div', { class: 'tb-invite-head' }, h('h2', {}, 'Arkadaşını davet et'), h('span', { class: 'faint small' }, 'Davet 2 dakika geçerli')),
        h('div', { class: 'tb-invites', id: 'tbInvites' }, h('div', { class: 'skel tb-skel-row' })),
        h('button', { class: 'btn btn-line btn-block rm-close', type: 'button', on: { click: (e) => withLoading(e.currentTarget, () => act('leave')) } }, icon('door-open'), 'Odayı kapat'))));
    const tick = setInterval(() => {
      if (!document.body.contains(timer)) { clearInterval(tick); S.timers.delete(tick); return; }
      timer.textContent = countdown(view.waitUntil - serverNow());
    }, 1000);
    S.timers.add(tick);
    loadInvites();
  }

  async function loadInvites() {
    const box = qs('#tbInvites'); if (!box) return;
    try {
      const r = await api.get('/api/social/friends');
      const friends = (r.friends || []).slice(0, 30);
      if (!friends.length) { replace(box, h('p', { class: 'muted small' }, 'Henüz arkadaşın yok. Sosyal Merkez\'den ekleyebilir ya da oda kodunu paylaşabilirsin.')); return; }
      replace(box, ...friends.map((f) => h('div', { class: 'tb-invite' },
        avatar({ avatar: f.avatar, frame: f.frame, size: 34, online: !!f.online }),
        h('div', { class: 'tb-room-meta' }, h('div', { class: 'room-name' }, f.username), h('div', { class: 'room-sub' }, f.online ? 'Çevrimiçi' : 'Çevrimdışı')),
        h('button', { class: 'btn btn-sm btn-line', type: 'button', on: { click: async (e) => {
          const b = e.currentTarget;
          const res = await withLoading(b, () => act('invite', { targetUid: f.uid }));
          if (!res.ok) return;
          toast({ title: `${f.username} davet edildi`, tone: 'ok', timeout: 2500 });
          b.textContent = 'Gönderildi'; b.disabled = true;
          // Davet iki dakika geçerli; sonra yeniden gönderilebilir
          setTimeout(() => { if (b.isConnected) { b.textContent = 'Yeniden davet et'; b.disabled = false; } }, 120000);
        } } }, 'Davet et'))));
    } catch (error) { replace(box, errorState(new Error('Arkadaş listesi yüklenemedi.'), () => { replace(box, h('div', { class: 'skel tb-skel-row' })); loadInvites(); }, 'users')); }
  }

  /* ------------------------------ Oyun ------------------------------ */
  const ctx = {
    get view() { return S.view; },
    act, me, sound,
    toast,
    seatPlayer,
    serverNow,
    repaintSeats: () => paintSeats(),
    repaintHud: () => paintHud(),
    repaintStatus: () => paintStatus(),
    resign: () => resign(),
    leave: () => backToLobby(),
    /** Durum yazısı: oyun, kendi yerleşiminde istediği yere taşıyabilir. */
    get statusEl() { return S.els.status; },
    /** Karşılaşma sahnesinin bitmesine kalan süre (ms): kartlar sahne açılınca dağıtılır. */
    splashLeft: () => Math.max(0, S.splashEnd - performance.now())
  };

  function mountPlay(view) {
    if (S.mounted) return;
    const menuBtn = h('button', { class: 'hud-btn', id: 'tbMenu', type: 'button', 'aria-label': 'Oyun menüsü', 'aria-haspopup': 'menu', 'aria-expanded': 'false', on: { click: () => playMenu(menuBtn) } }, icon('menu'), h('span', { class: 'dot gbar-dot', hidden: true }));
    const emoteBtn = h('button', { class: 'hud-btn', id: 'tbEmoteBtn', type: 'button', 'aria-label': 'Mesaj gönder', 'aria-haspopup': 'menu', on: { click: () => toggleEmotes() } }, icon('message-circle'));
    const pot = h('div', { class: 'tb-pot', id: 'tbPot' });
    const strip = h('div', { class: 'tb-strip', id: 'tbStrip', hidden: true });
    const tools = h('div', { class: 'tb-tools', id: 'tbTools' });
    const status = h('p', { class: 'tb-status', id: 'tbStatus', role: 'status' });
    const seatTop = h('div', { class: 'tb-seat-wrap is-top', id: 'tbSeatTop' });
    const seatBottom = h('div', { class: 'tb-seat-wrap is-bottom', id: 'tbSeatBottom' });
    const stage = h('div', { class: 'tb-stage', id: 'tbStage' });
    const dock = h('div', { class: 'tb-dock', id: 'tbDock', hidden: true });
    const play = h('section', { class: `tb-play tb-play-${game}`, 'aria-label': `${title} oyunu` },
      h('header', { class: 'tb-hud' }, menuBtn, pot, status, strip, tools, emoteBtn), seatTop, stage, seatBottom, dock);
    S.mounted = true;
    S.els = { play, pot, strip, tools, status, stage, seatTop, seatBottom, dock, emoteBtn };
    show('play', play);
    paintDots();
    ui.mount(stage, ctx, view);
  }

  /** Oyun başlarken kısa karşılaşma sahnesi; dokunuşları engellemez. */
  function versus(view) {
    let seen = ''; // sayfa yenilenince aynı oyunun karşılaşma ekranı yeniden açılmasın
    try { seen = sessionStorage.getItem('pm_vs') || ''; sessionStorage.setItem('pm_vs', view.id); } catch (_) { /* yoksay */ }
    if (seen === view.id || prefersReducedMotion() || view.status !== 'playing' || serverNow() - view.startedAt > 6000) return;
    const side = (p, cls) => h('div', { class: `vs-side ${cls}` }, avatar({ avatar: p?.avatar, frame: p?.frame, size: 92 }), h('strong', {}, p?.username || 'Oyuncu'), h('span', {}, p?.isBot ? 'Bilgisayar' : `Seviye ${p?.level || 1}`));
    const el = h('div', { class: 'tb-versus', 'aria-hidden': 'true' },
      side(seatPlayer(view, true), 'is-opp'),
      h('div', { class: 'vs-mid' }, h('b', {}, 'VS'), h('span', {}, view.practice ? 'Antrenman' : `${fmtNum(view.prize)} MC`)),
      side(seatPlayer(view, false), 'is-me'));
    afterIntro(() => {
      if (S.view?.id !== view.id || !S.els.play) return;
      S.splashEnd = performance.now() + SPLASH_MS;
      S.els.play.append(el);
      setTimeout(() => el.classList.add('is-leaving'), SPLASH_MS);
      setTimeout(() => el.remove(), SPLASH_MS + 450);
    });
  }

  function unmountPlay() {
    if (!S.mounted) return;
    S.mounted = false;
    emotes?.close();
    S.details?.close();
    try { ui.unmount?.(); } catch (_) { /* yoksay */ }
    S.els = {};
  }

  function seatEl(p, view, isTop) {
    if (!p) return h('div', { class: 'seat tb-seat is-empty' }, h('span', { class: 'muted' }, 'Rakip bekleniyor'));
    const turn = ui.isTurn?.(p, view);
    const offline = !p.connected && view.status === 'playing';
    const sub = p.isBot ? (view.practice ? 'Antrenman' : `Çarpan ${fmtX(view.bot?.payout)}`) : offline && p.graceUntil ? 'Bağlantı koptu' : `Seviye ${p.level || 1}`;
    const el = h('div', { class: `seat tb-seat ${turn ? 'is-turn' : ''} ${offline ? 'is-offline' : ''}`.trim(), data: { uid: p.uid } },
      avatar({ avatar: p.avatar, frame: p.frame, size: 48 }),
      h('div', { class: 'seat-meta' },
        h('span', { class: 'seat-name' }, p.username),
        h('span', { class: `seat-sub ${offline ? 'is-warn' : ''}` }, sub, offline && p.graceUntil ? h('span', { class: 'num', data: { grace: String(p.graceUntil) } }, ` ${Math.max(0, Math.ceil((p.graceUntil - serverNow()) / 1000))} sn`) : null)),
      h('div', { class: 'tb-seat-extra' }, ui.seatExtra?.(p, view, ctx, isTop)));
    return el;
  }

  function paintSeats() {
    const v = S.view; if (!v || !S.mounted) return;
    for (const [wrap, top] of [[S.els.seatTop, true], [S.els.seatBottom, false]]) {
      const el = seatEl(seatPlayer(v, top), v, top); const old = wrap.querySelector('.tb-seat');
      if (old) old.replaceWith(el); else wrap.prepend(el);
    }
  }

  /** Üst çubuk: ortadaki tutar, durum yazısı, oyunun kendi araçları. Değişmeyen parça yeniden kurulmaz. */
  function paintHud() {
    const v = S.view; if (!v || !S.mounted) return;
    const { pot, strip, tools, dock, emoteBtn } = S.els;
    const key = `${v.id}|${v.prize}`;
    if (pot.dataset.key !== key) {
      pot.dataset.key = key;
      replace(pot, h('i', { class: 'tb-potpic', 'aria-hidden': 'true' }), h('span', {}, h('small', {}, v.practice ? 'Antrenman' : 'Ortada'), h('b', {}, v.practice ? 'Bahissiz' : `${fmtNum(v.prize)} MC`)));
    }
    paintStatus();
    const fill = (box, nodes) => { const list = [].concat(nodes || []).filter(Boolean); replace(box, ...list); box.hidden = !list.length; };
    fill(strip, ui.strip?.(v, ctx));
    fill(dock, ui.dock?.(v, ctx));
    fill(tools, [
      ...[].concat(ui.tools?.(v, ctx) || []),
      ui.details ? h('button', { class: 'hud-btn', id: 'tbDetails', type: 'button', 'aria-label': ui.detailsTitle, on: { click: openDetails } }, icon('list')) : null,
      v.status === 'finished' && S.resultHidden ? h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: () => { S.resultHidden = false; renderResult(v); paintHud(); } } }, icon('trophy'), 'Sonuç') : null
    ]);
    emoteBtn.disabled = !S.emotes.length;
    if (S.details) replace(S.details.body, ...[].concat(ui.details(v, ctx)).filter(Boolean));
  }

  function paintStatus() {
    const v = S.view; const el = S.els?.status;
    if (!v || !el) return;
    const [text, tone] = ui.status(v, ctx);
    if (el.textContent !== text) { el.setAttribute('aria-live', /\d sn$/.test(text) ? 'off' : 'polite'); el.textContent = text; } // geri sayım her saniye okunmasın
    const cls = `tb-status ${tone ? `is-${tone}` : ''}`.trim();
    if (el.className !== cls) el.className = cls;
  }
  function openDetails() {
    const v = S.view; if (!v) return;
    const d = openDrawer({ title: ui.detailsTitle, className: 'tb-details', content: h('div', { class: 'tb-details-body' }), onClose: () => { S.details = null; } });
    S.details = { body: d.body.firstElementChild, close: d.close };
    paintHud();
  }

  function playMenu(btn) {
    const v = S.view; if (!v) return;
    openMenu(btn, [
      ...(ui.menu?.(v, ctx) || []),
      ...commonMenu(game, rules),
      'sep',
      v.status === 'playing' ? { icon: 'flag', label: ui.canAbort?.(v) ? 'Oyunu iptal et' : 'Pes et', danger: true, onClick: resign } : { icon: 'door-open', label: 'Lobiye dön', onClick: backToLobby }
    ]);
  }

  async function resign() {
    const v = S.view; if (!v) return;
    const abort = ui.canAbort?.(v);
    const ok = await confirmDialog({
      title: abort ? 'Oyun iptal edilsin mi?' : 'Pes etmek istiyor musun?',
      body: abort ? 'İlk hamleler yapılmadığı için oyun iptal edilir ve bahisler iade edilir.' : v.practice ? 'Antrenman oyunu biter.' : `Oyunu kaybedersin ve ${fmtNum(v.bet)} MC bahsin rakibe geçer.`,
      confirmText: abort ? 'İptal et' : 'Pes et', danger: !abort
    });
    if (ok) act('resign');
  }

  async function backToLobby() {
    await act('leave', {}, { quiet: true });
    S.view = null;
    setInGame(false);
    closeResult();
    renderLobby();
    refreshLobby();
    refreshProfile({ fresh: true }).catch(() => null); // karne ve seviye son oyunla güncellensin
  }

  /** Hazır mesajlar oyun ekranına bağlanır: rakip oynayınca çubuk yenilense de açık kalır. */
  let emotes = null;
  function toggleEmotes() {
    if (emotes) { emotes.close(); return; }
    const pop = h('div', { class: 'tb-emotes', role: 'menu', 'aria-label': 'Hazır mesajlar' }, S.emotes.map((text, id) => h('button', { type: 'button', role: 'menuitem', on: { click: () => { close(); sendEmote(id); } } }, text)));
    const outside = (e) => { if (!pop.contains(e.target) && !e.target.closest?.('#tbEmoteBtn')) close(); };
    function close() {
      if (!emotes) return;
      emotes = null;
      release();
      pop.remove();
      document.removeEventListener('pointerdown', outside, true);
    }
    emotes = { close };
    document.addEventListener('pointerdown', outside, true);
    S.els.play.append(pop);
    const release = pushLayer(pop, close, { trap: false });
  }
  async function sendEmote(id) {
    const r = await act('emote', { id }, { quiet: true });
    if (!r.ok) toast({ title: r.message || 'Mesaj gönderilemedi.', tone: 'info', timeout: 2500 });
  }

  /** Balon koltuk kutusuna eklenir: koltuk hamle geldiğinde yenilense de balon süresi dolana kadar kalır. */
  function showBubble(uid, text) {
    const wrap = document.querySelector(`.tb-seat[data-uid="${CSS.escape(uid)}"]`)?.parentElement;
    if (!wrap) return;
    wrap.querySelector('.tb-bubble')?.remove();
    const b = h('div', { class: 'tb-bubble', role: 'status' }, text);
    wrap.append(b);
    setTimeout(() => b.classList.add('is-leaving'), 2800);
    setTimeout(() => b.remove(), 3200);
  }

  /* ------------------------------ Sonuç ------------------------------ */
  function closeResult() { qs('#tbResult')?.remove(); }

  /** Sonuç kartı bir kez kurulur; rövanş isteği gibi sonraki güncellemeler yalnızca düğmeleri ve notu yeniler. */
  function renderResult(v) {
    const r = v.result; if (!r) return;
    const fresh = S.resultId !== v.id;
    const incoming = !!v.rematch && !v.rematch.declined && v.rematch.requested.some((u) => u !== v.you);
    if (fresh) { S.resultId = v.id; S.resultHidden = false; S.incomingSeen = false; }
    if (incoming && !S.incomingSeen) { S.incomingSeen = true; S.resultHidden = false; if (!fresh) sound.play('notify'); }
    if (S.resultHidden) return;
    const outcome = r.aborted ? 'aborted' : r.outcome;
    const old = qs('#tbResult');
    if (old && old.dataset.id === v.id) { paintResultActions(old, v); return; }
    const titleText = { win: 'Kazandın', loss: 'Kaybettin', draw: 'Berabere', refund: 'Oyun iptal edildi', aborted: 'Oyun iptal edildi' }[outcome] || 'Oyun bitti';
    let amount;
    if (v.practice) amount = h('p', { class: 'tb-result-amt' }, 'Antrenman oyunu');
    else if (outcome === 'win') amount = h('p', { class: 'tb-result-amt is-win', data: { value: '0' } }, '+0 MC');
    else if (outcome === 'loss') amount = h('p', { class: 'tb-result-amt is-loss' }, `−${fmtNum(v.bet)} MC`);
    else amount = h('p', { class: 'tb-result-amt' }, 'Bahsin iade edildi');
    const extra = ui.resultExtra?.(v, ctx);
    const score = r.aborted ? null : ui.resultScore?.(v);
    const face = (p) => h('span', { class: `tb-result-face ${r.winner && r.winner === p?.uid ? 'is-winner' : ''}`.trim() }, avatar({ avatar: p?.avatar, frame: p?.frame, size: 52 }), h('small', {}, p?.uid === v.you ? 'Sen' : p?.username || 'Rakip'));
    const emblem = { win: 'trophy', loss: 'flag', draw: 'handshake' }[outcome] || 'rotate-ccw';
    const card = h('div', { class: `tb-result-card is-${outcome}${extra?.matches('table') ? ' has-table' : ''}`, role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'tbResultTitle' },
      h('button', { class: 'icon-btn tb-result-x', type: 'button', 'aria-label': 'Sonucu gizle', title: 'Masaya bak', on: { click: () => { S.resultHidden = true; closeResult(); paintHud(); } } }, icon('x')),
      h('span', { class: 'tb-result-ico', 'aria-hidden': 'true' }, icon(emblem)),
      h('p', { class: 'tb-result-reason' }, reasonText(v)),
      h('h2', { class: 'tb-result-title display', id: 'tbResultTitle' }, titleText),
      amount,
      score ? h('div', { class: 'tb-result-score' }, face(seatPlayer(v, false)), h('b', { class: 'num' }, score), face(seatPlayer(v, true))) : null,
      h('div', { class: 'tb-result-notes' }),
      extra || null,
      h('div', { class: 'tb-result-actions' }));
    closeResult();
    const layer = h('div', { class: 'tb-result', id: 'tbResult', data: { id: v.id } }, card);
    (S.els.play || main).append(layer);
    paintResultActions(layer, v);
    if (outcome === 'win' && !v.practice) animateNumber(amount, r.payout, { duration: 1100, format: (n) => `+${fmtNum(n)} MC` });
    if (!fresh) return;
    if (outcome === 'win') { sound.play('win'); if (v.practice) confetti({ el: card, count: 70 }); else celebrate(); }
    else if (outcome === 'loss') sound.play('lose');
    else sound.play('notify');
  }

  function paintResultActions(layer, v) {
    const r = v.result;
    const buttons = layer.querySelector('.tb-result-actions');
    // Değişen bir şey yoksa düğmeler yeniden kurulmaz: parmak basılıyken düğme altından kaçmaz
    const key = JSON.stringify([v.id, r.counted, v.bot?.tier, v.rematch ? [v.rematch.requested, v.rematch.declined, v.rematch.until] : null]);
    if (buttons.dataset.key === key) return;
    buttons.dataset.key = key;
    const notes = [];
    if (!v.practice && !v.bot && !r.aborted && r.counted === false) notes.push('Aynı rakiple bugün 5 maçı geçtiğin için bu maç seviyene ve haftalık sıralamaya sayılmadı.');
    replace(buttons);
    if (v.bot) {
      buttons.append(h('button', { class: 'btn btn-gold', type: 'button', on: { click: (e) => withLoading(e.currentTarget, () => act('bot', { bet: v.bet, tier: v.bot.tier, practice: v.practice })) } }, icon('refresh-cw'), 'Tekrar oyna'));
    } else if (v.rematch) {
      const rm = v.rematch;
      const meReq = rm.requested.includes(v.you);
      const oppReq = rm.requested.some((u) => u !== v.you);
      const left = Math.max(0, Math.ceil((rm.until - serverNow()) / 1000));
      const label = rm.declined ? 'Rövanş yok' : meReq ? 'Rakip bekleniyor' : oppReq ? 'Rövanşı kabul et' : 'Rövanş iste';
      buttons.append(h('button', { class: `btn ${rm.declined || meReq || left <= 0 ? 'btn-line' : 'btn-gold'} ${oppReq && !meReq ? 'is-calling' : ''}`.trim(), type: 'button', disabled: !!rm.declined || meReq || left <= 0, on: { click: (e) => withLoading(e.currentTarget, () => act('rematch')) } }, icon('swords'), label, !rm.declined && left > 0 ? h('small', { class: 'num tb-rm-left', data: { until: String(rm.until) } }, ` ${left} sn`) : null));
      if (rm.declined && rm.declined !== v.you) notes.push(rm.declined === 'system' ? 'Rövanş başlatılamadı.' : 'Rakibin masadan ayrıldı.');
    }
    buttons.append(h('button', { class: 'btn btn-line', type: 'button', on: { click: (e) => withLoading(e.currentTarget, backToLobby) } }, icon('door-open'), 'Lobiye dön'));
    append(replace(layer.querySelector('.tb-result-notes')), notes.map((n) => h('p', { class: 'faint small' }, n)));
  }

  /* ------------------------------ Görünüm yönlendirme ------------------------------ */
  function applyView(view) {
    if (!view) return;
    const cur = S.view;
    if (cur && cur.id === view.id && view.seq < cur.seq) return;
    if (view.status === 'cancelled') {
      S.view = null;
      setInGame(false);
      closeResult();
      if (CANCEL_TEXT[view.cancelReason]) toast({ title: 'Oda kapandı', body: CANCEL_TEXT[view.cancelReason], tone: 'info' });
      renderLobby();
      refreshLobby();
      return;
    }
    const prevStatus = cur && cur.id === view.id ? cur.status : null;
    S.view = view;
    setInGame(view.status === 'playing');
    if (view.status === 'waiting') { if (prevStatus !== 'waiting') renderRoom(view); return; }
    if (!S.mounted) mountPlay(view);
    if (!cur || cur.id !== view.id || prevStatus === 'waiting') versus(view);
    if (prevStatus === 'waiting' || (cur && cur.id !== view.id)) { sound.play('notify'); closeResult(); }
    ui.update(view, ctx, cur && cur.id === view.id ? cur : null);
    paintSeats();
    paintHud();
    if (view.status === 'finished') showResult(view, cur?.id === view.id && cur.status === 'playing'); else closeResult();
  }

  /** Oyun az önce bittiyse sonuç kartı, son hamlenin animasyonu görülsün diye kısa süre bekler. */
  function showResult(view, live) {
    if (S.resultFor !== view.id) {
      S.resultFor = view.id;
      S.resultAt = performance.now() + (live && !prefersReducedMotion() ? ui.resultDelay?.(view) || 0 : 0);
    }
    clearTimeout(S.resultTimer);
    const left = S.resultAt - performance.now();
    if (left <= 0) renderResult(view);
    else S.resultTimer = setTimeout(() => { if (S.view?.id === view.id && S.view.status === 'finished') renderResult(S.view); }, left);
  }

  /* ------------------------------ Soket ------------------------------ */
  let helloTimer = 0; let helloTry = 0;
  async function hello() {
    clearTimeout(helloTimer);
    const r = await request(`${game}:hello`);
    if (!r.ok) {
      // Bağlantı koptuysa yeniden bağlanınca zaten çağrılır; diğer hatalarda artan aralıklarla denenir
      if (!S.hello) { S.helloError = new Error(r.message || 'Odalar yüklenemedi.'); if (!S.view) paintRooms(); }
      helloTimer = setTimeout(hello, Math.min(20000, 2000 * 2 ** helloTry));
      helloTry = Math.min(4, helloTry + 1);
      return;
    }
    helloTry = 0;
    S.helloError = null;
    S.hello = true;
    S.linked = true;
    S.lobby = r.lobby || [];
    S.live = r.live || null;
    S.emotes = r.emotes || [];
    introDone('state');
    const fresh = !S.view;
    if (r.table && fresh && r.table.status === 'finished' && !(r.table.rematch && !r.table.rematch.declined && r.table.rematch.until > serverNow())) {
      // sayfa yeniden açıldı ve önceki oyun çoktan bitti: lobiyi göster
      request(`${game}:leave`);
      if (!qs('.tb-lobby')) renderLobby(); else paintRooms();
    } else if (r.table) applyView(r.table);
    else if (S.view && S.view.status !== 'finished') { S.view = null; setInGame(false); renderLobby(); }
    else if (!S.view) { if (!qs('.tb-lobby')) renderLobby(); else paintRooms(); }
    handleParams();
  }

  async function handleParams() {
    // Davet ya da masa bağlantısı, soket hazır olmadan harcanmasın: hazır olunca hello() yeniden çağırır
    if (!S.pendingParams || !S.linked || state.auth.status === 'loading') return;
    const p = params();
    const join = p.get('join');
    const create = p.get('create');
    if (!join && !create) { S.pendingParams = false; return; }
    if (!loggedIn()) return; // giriş yapınca tekrar denenir
    S.pendingParams = false;
    setParam('join', null); setParam('create', null); setParam('bet', null); setParam('invite', null);
    if (S.view && S.view.status !== 'finished') { toast({ title: 'Önce süren oyununu bitir.', tone: 'info' }); return; }
    if (join) joinByCode(join);
    else if (create === 'private') {
      S.mode = 'private';
      S.bet = clampBet(p.get('bet'));
      await createTable(null, 'private', p.get('invite') || '');
    }
  }

  function wire() {
    onStatus((s) => { if (s === 'online') hello(); else S.linked = false; });
    onSocket(`${game}:table`, (v) => applyView(v));
    onSocket(`${game}:lobby`, (d) => { S.lobby = d.tables || []; S.live = d.live || S.live; if (!S.view) paintRooms(); });
    onSocket(`${game}:emote`, (d) => { showBubble(d.from, d.text); if (d.from !== me()) sound.play('notify'); });
    onSocket(`${game}:notice`, (d) => toast({ title: d.text, tone: d.tone === 'warn' ? 'error' : 'info' }));
    on('config', () => { if (S.view) paintHud(); else if (qs('#tbSetup')) { paintSetup(); paintRooms(); } else renderLobby(); });
    // Form yalnızca seviye ya da oturum değişince yeniden kurulur; yazarken odak kaybolmaz
    const refreshSetup = () => {
      if (S.view || !qs('#tbSetup')) return;
      if (S.setupKey !== `${loggedIn()}|${myLevel()}`) paintSetup(); else paintPrize();
    };
    on('profile', () => { refreshSetup(); if (!S.view) paintRecord(); });
    on('progress', refreshSetup);
    on('balance', () => { if (!S.view) paintPrize(); });
    window.addEventListener('beforeunload', (e) => { if (S.view && S.view.status === 'playing' && !S.view.practice) { e.preventDefault(); e.returnValue = ''; } });
    // geri sayım etiketleri (bağlantı koptu / rövanş)
    setInterval(() => {
      for (const el of document.querySelectorAll('[data-grace]')) el.textContent = ` ${Math.max(0, Math.ceil((Number(el.dataset.grace) - serverNow()) / 1000))} sn`;
      for (const el of document.querySelectorAll('.tb-rm-left')) {
        const left = Math.max(0, Math.ceil((Number(el.dataset.until) - serverNow()) / 1000));
        el.textContent = ` ${left} sn`;
        if (left <= 0) el.closest('button')?.setAttribute('disabled', '');
      }
    }, 500);
  }

  async function start() {
    loadPrefs();
    renderLobby();
    wire();
    await initGame({
      page: game,
      rules,
      onReady: () => {
        if (!S.view) renderLobby();
        handleParams();
        // giriş/çıkış sonrası soket yeniden bağlanır ve hello tekrar çağrılır
      }
    });
  }

  return { start, ctx, state: S, applyView };
}

export { TIER_LABEL, fmtX };
