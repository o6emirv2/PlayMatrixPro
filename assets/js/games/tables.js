/* Satranç ve Pişti ortak masa istemcisi: lobi, masa kurma, bekleme odası, oyuncu koltukları, sonuç, rövanş, hazır mesajlar. */
import { h, icon, qs, fmtNum, countdown, params, setParam, withLoading, replace, floorSafe, append, prefersReducedMotion } from '../core/dom.js?v=6';
import { state, on, setInGame } from '../core/store.js?v=6';
import { onSocket, request, onStatus } from '../core/socket.js?v=6';
import { serverNow } from '../core/config.js?v=6';
import { toast, confirmDialog, avatar, errorState, pushLayer } from '../core/ui.js?v=6';
import { api } from '../core/api.js?v=6';
import { refreshProfile } from '../core/app.js?v=6';
import { animateNumber } from '../core/appshell.js?v=6';
import { sound } from '../core/sound.js?v=6';
import { confetti, celebrate } from '../core/fx.js?v=6';
import { openAuth, openUsernameSetup, openBanned } from '../home/authui.js?v=6';
import { initGame } from './shell.js?v=6';

const TIERS = ['easy', 'medium', 'hard', 'expert'];
const TIER_LABEL = { easy: 'Kolay', medium: 'Orta', hard: 'Zor', expert: 'Usta' };
const CANCEL_TEXT = {
  expired: 'Masa 10 dakika içinde dolmadığı için kapandı. Bahsin iade edildi.',
  host_left: 'Bağlantın koptuğu için masa kapandı. Bahsin iade edildi.',
  maintenance: 'Oyun bakıma alındığı için masa kapandı. Bahsin iade edildi.',
  server: 'Sunucu bakımı nedeniyle masa kapandı. Bahsin iade edildi.',
  admin: 'Masa yönetici tarafından kapatıldı. Bahsin iade edildi.'
};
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
    bet: c.minBet ? `Bahis en az ${fmtNum(c.minBet)}, en çok ${fmtNum(c.maxBet)} MC'dir.` : 'Bahis sınırları masa kurarken görünür.',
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
 * @param {()=>Node[]} o.art            Lobi başlığının yanındaki süs (taşlar ya da kartlar)
 * @param {(cfg)=>string} o.settingsText Masa ayarlarının kısa özeti (ör. "10 dk + 0 sn")
 * @param {object} o.ui                 Oyuna özel arayüz: { mount(stage, ctx), update(view, ctx), unmount(), seatExtra(player, view, ctx), sidePanel(view, ctx), actions(view, ctx), resultExtra(view, ctx), resultDelay(view) }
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
    mode: 'bot', bet: 0, tier: '', practice: false,
    mounted: false, els: {}, pendingParams: true, resultId: '', resultHidden: false, incomingSeen: false, resultFor: '', resultAt: 0, resultTimer: 0, setupKey: '', timers: new Set()
  };
  const main = qs('#tbMain');
  const cfg = () => state.config?.games?.[game] || null;
  const me = () => state.profile?.uid || null;
  const loggedIn = () => state.auth.status === 'ready' && !!state.profile;
  /** Oyuncuya karşı masada kazananın aldığı tutar (sunucudaki prizeFor ile aynı yuvarlama). */
  const tablePrize = (bet) => floorSafe((2 * bet * (100 - (cfg()?.rakePct || 0))) / 100);
  const closed = () => { const c = cfg(); const m = state.config?.maintenance; return !!c && (!c.enabled || !!m?.games?.[game] || !!m?.site); };

  /* ------------------------------ Yardımcılar ------------------------------ */
  function needLogin() {
    if (state.auth.status === 'needsProfile') { openUsernameSetup(); return true; }
    if (state.auth.status === 'banned') { openBanned(); return true; }
    if (!loggedIn()) { openAuth('login'); return true; }
    return false;
  }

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
    if (free) { replace(el, icon('shield-check'), h('span', {}, 'Antrenman oyunu: bakiye değişmez, seviyeye sayılmaz.')); return; }
    if (short) { replace(el, icon('circle-alert'), h('span', {}, `Bakiyen (${fmtNum(state.profile.balance)} MC) bu bahis için yetersiz. Daha düşük bahis seç${c.bot?.practice ? ' ya da antrenman oyna' : ''}.`)); return; }
    const p = S.mode === 'bot' ? c.bot?.payouts?.[tierOptions().selected] || 0 : 0;
    const prize = S.mode === 'bot' ? floorSafe(S.bet * p) : tablePrize(S.bet);
    const note = S.mode === 'bot' ? `Çarpan ${fmtX(p)}. Beraberlikte bahsin iade edilir.`
      : `${c.rakePct ? `${fmtRake(c.rakePct)} masa payı düşülür. ` : ''}Beraberlikte bahisler iade edilir.`;
    replace(el, icon('trophy'), h('span', {}, h('strong', {}, `Kazanırsan ${fmtNum(prize)} MC`), note));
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
    const c = cfg();
    const lobby = h('section', { class: 'tb-lobby' });
    const head = h('header', { class: `tb-hero tb-hero-${game}` },
      h('div', { class: 'tb-hero-text' },
        h('div', { class: 'tb-live', id: 'tbLive' }, liveText()),
        h('h1', { class: 'tb-title display' }, title),
        h('p', { class: 'tb-tagline' }, o.tagline)),
      o.art ? h('div', { class: 'tb-hero-art', 'aria-hidden': 'true' }, o.art()) : null);
    const setup = h('div', { class: 'panel tb-setup', id: 'tbSetup' });
    const side = h('div', { class: 'tb-side-col' },
      h('div', { class: 'panel tb-record', id: 'tbRecord', hidden: true }),
      h('div', { class: 'panel tb-open' },
        h('div', { class: 'tb-card-head' }, h('h2', {}, 'Açık masalar'), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Listeyi yenile', title: 'Yenile', on: { click: async (e) => { const b = e.currentTarget; b.classList.add('is-spinning'); const r = await refreshLobby(); b.classList.remove('is-spinning'); if (!r.ok) toast({ title: 'Masalar yenilenemedi', body: r.message, tone: 'error' }); } } }, icon('refresh-cw'))),
        h('div', { class: 'room-list', id: 'tbRooms' })),
      h('form', { class: 'panel tb-code', on: { submit: (e) => { e.preventDefault(); joinByCode(qs('#tbCodeInput').value); } } },
        h('label', { class: 'tb-card-head', for: 'tbCodeInput' }, h('h2', {}, 'Kodla katıl')),
        h('p', { class: 'muted small' }, 'Arkadaşının paylaştığı 6 karakterli masa kodunu yaz.'),
        h('div', { class: 'tb-code-row' },
          h('input', { class: 'input tb-code-input', id: 'tbCodeInput', maxlength: '6', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'ÖR. K7M2QX', 'aria-label': 'Masa kodu' }),
          h('button', { class: 'btn btn-line', type: 'submit' }, 'Katıl'))));
    lobby.append(head, h('div', { class: 'tb-lobby-grid' }, setup, side));
    show('lobby', lobby);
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
    if (!l) return 'Masalar yükleniyor';
    return `${fmtNum(l.openRooms || 0)} açık masa, ${fmtNum(l.playing || 0)} oyun sürüyor`;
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
      { id: 'bot', ic: 'bot', name: 'Bota karşı', sub: 'Hemen başla, zorluğu seviyen belirler', hidden: !botOn },
      { id: 'public', ic: 'users', name: 'Açık masa', sub: 'Lobideki oyuncularla eşleş' },
      { id: 'private', ic: 'lock', name: 'Özel masa', sub: 'Kodla ya da davetle arkadaşınla' }
    ].filter((m) => !m.hidden);
    const modeGrid = h('div', { class: 'mode-grid', role: 'radiogroup', 'aria-label': 'Rakip türü' }, modes.map((m) => h('button', {
      class: 'mode', type: 'button', role: 'radio', 'aria-checked': String(S.mode === m.id), 'aria-pressed': String(S.mode === m.id),
      on: { click: () => { S.mode = m.id; savePrefs(); paintSetup(); } }
    }, icon(m.ic), h('strong', {}, m.name), h('span', {}, m.sub))));

    const amountInput = h('input', { type: 'number', inputmode: 'numeric', min: String(c.minBet), max: String(c.maxBet), step: '100', value: String(S.bet), 'aria-label': 'Bahis miktarı' });
    const setBet = (v) => { S.bet = clampBet(v); amountInput.value = String(S.bet); savePrefs(); paintPrize(); };
    amountInput.addEventListener('change', () => setBet(amountInput.value));
    amountInput.addEventListener('focus', () => amountInput.select());
    // Küsuratlı tutar bir sonraki yuvarlak basamağa oturur (ör. 730 → 800, geri 700)
    const step = (dir) => { const s = S.bet + dir >= 2000 ? 500 : 100; setBet(dir > 0 ? Math.floor(S.bet / s) * s + s : Math.ceil(S.bet / s) * s - s); };
    const showBet = !(S.mode === 'bot' && S.practice);
    const betBlock = showBet ? h('div', { class: 'tb-field' },
      h('div', { class: 'tb-field-head' }, h('span', { class: 'mini-label' }, 'Bahis'), h('span', { class: 'faint small' }, `${fmtNum(c.minBet)} – ${fmtNum(c.maxBet)} MC`)),
      h('div', { class: 'amount' },
        h('button', { type: 'button', 'aria-label': 'Azalt', on: { click: () => step(-1) } }, '−'),
        amountInput,
        h('button', { type: 'button', 'aria-label': 'Artır', on: { click: () => step(1) } }, '+')),
      h('div', { class: 'quick' },
        h('button', { type: 'button', on: { click: () => setBet(c.minBet) } }, 'En az'),
        h('button', { type: 'button', on: { click: () => setBet(S.bet / 2) } }, '½'),
        h('button', { type: 'button', on: { click: () => setBet(S.bet * 2) } }, '2×'),
        h('button', { type: 'button', on: { click: () => setBet(Math.min(c.maxBet, state.profile?.balance || c.maxBet)) } }, 'En çok'))) : null;

    let botBlock = null;
    if (S.mode === 'bot') {
      const t = tierOptions();
      S.tier = t.selected;
      const b = c.bot;
      const note = S.practice ? 'Antrenmanda istediğin bot gücünü seçebilirsin.'
        : b.mode === 'level' ? `Seviye ${myLevel()} için bot gücün: ${TIER_LABEL[baseTier()]}.${b.allowHarder ? ' Daha zor botu seçip daha yüksek çarpanla oynayabilirsin.' : ''} Seviyen yükseldikçe bot da güçlenir.`
          : b.mode === 'fixed' ? `Tüm oyuncular ${TIER_LABEL[b.defaultLevel]} bota karşı oynar.` : 'Bot gücünü seçebilirsin; zor bot daha yüksek çarpan öder.';
      botBlock = h('div', { class: 'tb-field' },
        h('div', { class: 'tb-field-head' }, h('span', { class: 'mini-label' }, 'Bot gücü'),
          (b.enabled && b.practice) ? h('label', { class: 'switch-row small' },
            h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked: S.practice, on: { change: (e) => { S.practice = e.target.checked; savePrefs(); paintSetup(); } } }), h('span')),
            h('span', {}, 'Antrenman (bahissiz)')) : null),
        h('div', { class: 'level-grid tb-tiers' }, t.list.map((x) => h('button', {
          class: `level-opt tb-tier is-${x.tier}`, type: 'button', disabled: !x.enabled, 'aria-pressed': String(x.tier === t.selected),
          title: x.locked ? 'Seviyen bu kademeyi geçti' : !x.enabled ? 'Bu kademe şu an kapalı' : undefined,
          on: { click: () => { S.tier = x.tier; savePrefs(); paintSetup(); } }
        }, h('span', {}, TIER_LABEL[x.tier]), !S.practice ? h('small', {}, fmtX(b.payouts?.[x.tier])) : null, x.locked ? icon('lock', 'i-xs') : null))),
        h('p', { class: 'faint small tb-note' }, note));
    }

    const cta = h('div', { class: 'tb-cta' });
    if (S.mode === 'bot') cta.append(h('button', { class: 'btn btn-gold btn-lg', type: 'button', on: { click: (e) => startBot(e.currentTarget) } }, icon('bot'), 'Oyunu başlat'));
    else if (S.mode === 'public') cta.append(
      h('button', { class: 'btn btn-gold btn-lg', type: 'button', on: { click: (e) => quick(e.currentTarget) } }, icon('zap'), 'Hızlı eşleş'),
      h('button', { class: 'btn btn-line btn-lg', type: 'button', on: { click: (e) => createTable(e.currentTarget, 'public') } }, icon('plus'), 'Masa aç'));
    else cta.append(h('button', { class: 'btn btn-gold btn-lg', type: 'button', on: { click: (e) => createTable(e.currentTarget, 'private') } }, icon('lock'), 'Özel masa oluştur'));

    replace(box, 
      h('div', { class: 'tb-card-head' }, h('h2', {}, 'Masa kur'), h('span', { class: 'chip' }, icon('clock', 'i-xs'), o.settingsText(c))),
      modeGrid, betBlock, botBlock,
      h('p', { class: 'tb-prize', id: 'tbPrize' }),
      cta,
      S.mode === 'public' ? h('p', { class: 'faint small' }, 'Hızlı eşleş aynı bahisli açık bir masaya oturtur; yoksa senin için masa açar.') : null);
    paintPrize();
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
      replace(list, h('div', { class: 'empty tb-empty' }, icon('users'), h('strong', {}, 'Şu an açık masa yok'), h('p', { class: 'muted small' }, 'İlk masayı sen aç; biri oturduğunda oyun başlar.')));
      return;
    }
    replace(list, ...S.lobby.map((t) => {
      const mine = t.host?.uid === me();
      return h('div', { class: 'room' },
        avatar({ avatar: t.host?.avatar, frame: t.host?.frame, size: 38 }),
        h('div', { class: 'tb-room-meta' }, h('div', { class: 'room-name' }, t.host?.username || 'Oyuncu'), h('div', { class: 'room-sub' }, `Seviye ${t.host?.level || 1}`)),
        h('div', { class: 'room-bet' }, fmtNum(t.bet), h('small', {}, ' MC')),
        h('button', { class: `btn btn-sm ${mine ? 'btn-line' : 'btn-gold'}`, type: 'button', disabled: mine, on: { click: (e) => joinTable(e.currentTarget, t) } }, mine ? 'Senin' : 'Otur'));
    }));
  }

  async function refreshLobby() {
    const r = await request(`${game}:lobby`);
    if (r.ok) { S.lobby = r.lobby || []; S.live = r.live || S.live; paintRooms(); }
    return r;
  }

  /* ------------------------------ Lobi işlemleri ------------------------------ */
  async function startBot(btn) {
    if (needLogin()) return;
    await withLoading(btn, () => act('bot', { bet: S.bet, tier: S.tier, practice: S.practice }));
  }
  async function quick(btn) {
    if (needLogin()) return;
    await withLoading(btn, async () => {
      const r = await act('quick', { bet: S.bet });
      if (r.ok && r.matched === false) toast({ title: 'Masan açıldı', body: 'Aynı bahisle oturan ilk oyuncuyla oyun başlayacak.', tone: 'info' });
    });
  }
  async function createTable(btn, visibility, invite = '') {
    if (needLogin()) return;
    await withLoading(btn, async () => {
      const r = await act('create', { bet: S.bet, visibility, invite: invite || undefined });
      if (r.ok && r.inviteError) toast({ title: 'Davet gönderilemedi', body: r.inviteError, tone: 'error' });
      else if (r.ok && invite) toast({ title: 'Davet gönderildi', body: 'Arkadaşın katıldığında oyun başlayacak.', tone: 'ok' });
    });
  }
  async function joinTable(btn, t) {
    if (needLogin()) return;
    const ok = await confirmDialog({ title: 'Masaya otur', body: `${t.host?.username || 'Oyuncu'} ile ${fmtNum(t.bet)} MC bahisli oyuna başlamak üzeresin. Kazanan ${fmtNum(tablePrize(t.bet))} MC alır.`, confirmText: 'Otur ve başla' });
    if (!ok) return;
    await withLoading(btn, async () => { const r = await act('join', { id: t.id }); if (!r.ok) refreshLobby(); });
  }
  async function joinByCode(raw) {
    const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 4) { toast({ title: 'Masa kodunu kontrol et', body: 'Kod 6 karakterden oluşur.', tone: 'error' }); return; }
    if (needLogin()) return;
    const p = await request(`${game}:peek`, { code });
    if (!p.ok) { toast({ title: p.message || 'Masa bulunamadı.', tone: 'error' }); return; }
    const t = p.table;
    if (t.status !== 'waiting') { toast({ title: 'Bu masa doldu ya da kapandı.', tone: 'error' }); return; }
    if (t.host?.uid === me()) { toast({ title: 'Bu senin masan.', tone: 'info' }); return; }
    const ok = await confirmDialog({ title: `${t.host?.username || 'Oyuncu'} seni bekliyor`, body: `${fmtNum(t.bet)} MC bahisli ${title} masası. Kazanan ${fmtNum(t.prize)} MC alır. Oturduğunda bahsin emanete alınır.`, confirmText: 'Otur ve başla' });
    if (!ok) return;
    await act('join', { code });
  }

  /** Ekran değişince sayfa başa döner: lobide aşağı kaydırmış oyuncu masanın ortasından başlamasın. */
  function show(name, node) {
    replace(main, node);
    if (S.screen && S.screen !== name) window.scrollTo(0, 0);
    S.screen = name;
  }

  /* ------------------------------ Bekleme odası ------------------------------ */
  function renderWaiting(view) {
    unmountPlay();
    const link = `${location.origin}/games/${game}/?join=${view.code}`;
    const copy = async (text, label) => {
      try { await navigator.clipboard.writeText(text); toast({ title: `${label} kopyalandı`, tone: 'ok', timeout: 2200 }); }
      catch (_) { toast({ title: 'Kopyalanamadı', body: text, tone: 'error' }); }
    };
    const invites = h('div', { class: 'tb-invites', id: 'tbInvites' }, h('div', { class: 'skel tb-skel-row' }));
    const timer = h('span', { class: 'num' }, countdown(view.waitUntil - serverNow()));
    const wrap = h('section', { class: 'tb-wait panel' },
      h('div', { class: 'waiting' },
        h('span', { class: 'tb-radar', 'aria-hidden': 'true' }, icon('swords')),
        h('h1', { class: 'tb-wait-title display' }, 'Rakip bekleniyor'),
        h('p', { class: 'muted' }, `${fmtNum(view.bet)} MC bahisli ${view.visibility === 'public' ? 'açık' : 'özel'} masan hazır. Kazanan ${fmtNum(view.prize)} MC alır.`)),
      h('div', { class: 'code-box' },
        h('div', {}, h('span', { class: 'mini-label' }, 'Masa kodu'), h('b', {}, view.code)),
        h('div', { class: 'tb-code-actions' },
          h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: () => copy(view.code, 'Kod') } }, icon('copy'), 'Kodu kopyala'),
          h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: () => (navigator.share ? navigator.share({ title: `PlayMatrix ${title}`, text: `${title} masama gel: ${view.code}`, url: link }).catch(() => null) : copy(link, 'Bağlantı')) } }, icon('send'), 'Bağlantıyı paylaş'))),
      h('div', { class: 'tb-invite-head' }, h('h2', {}, 'Arkadaşını davet et'), h('span', { class: 'faint small' }, 'Davet 2 dakika geçerlidir')),
      invites,
      h('div', { class: 'tb-wait-foot' },
        h('span', { class: 'faint small' }, 'Masa ', timer, ' sonra kapanır'),
        h('button', { class: 'btn btn-line', type: 'button', on: { click: async (e) => { await withLoading(e.currentTarget, () => act('leave')); } } }, icon('x'), 'Masayı kapat')));
    show('wait', h('div', { class: 'tb-wait-wrap' }, wrap));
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
      if (!friends.length) { replace(box, h('p', { class: 'muted small' }, 'Henüz arkadaşın yok. Sosyal Merkez\'den arkadaş ekleyebilir ya da kodu paylaşabilirsin.')); return; }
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
    repaintSide: () => paintSide()
  };

  function mountPlay(view) {
    if (S.mounted) return;
    const stage = h('div', { class: 'tb-stage', id: 'tbStage' });
    const seatTop = h('div', { class: 'tb-seat-wrap', id: 'tbSeatTop' });
    const seatBottom = h('div', { class: 'tb-seat-wrap', id: 'tbSeatBottom' });
    const side = h('aside', { class: 'tb-side panel', id: 'tbSide' },
      h('div', { class: 'tb-stakes', id: 'tbStakes' }),
      h('div', { class: 'tb-side-game', id: 'tbSideGame' }),
      h('div', { class: 'tb-actions', id: 'tbActions' }));
    show('play', h('section', { class: `tb-play tb-play-${game}` }, h('div', { class: 'tb-board-col' }, seatTop, stage, seatBottom), side));
    S.mounted = true;
    S.els = { stage, seatTop, seatBottom, side };
    ui.mount(stage, ctx, view);
  }

  function unmountPlay() {
    if (!S.mounted) return;
    S.mounted = false;
    try { ui.unmount?.(); } catch (_) { /* yoksay */ }
    S.els = {};
  }

  function seatEl(p, view, isTop) {
    if (!p) return h('div', { class: 'seat tb-seat is-empty' }, h('span', { class: 'muted' }, 'Rakip bekleniyor'));
    const turn = ui.isTurn?.(p, view);
    const offline = !p.connected && view.status === 'playing';
    const sub = p.isBot ? (view.bot?.scaled ? 'Seviyene göre güçlendi' : 'Bilgisayar rakip') : offline && p.graceUntil ? 'Bağlantı koptu' : `Seviye ${p.level || 1}`;
    const el = h('div', { class: `seat tb-seat ${turn ? 'is-turn' : ''} ${offline ? 'is-offline' : ''}`.trim(), data: { uid: p.uid } },
      avatar({ avatar: p.avatar, frame: p.frame, size: 42 }),
      h('div', { class: 'seat-meta' },
        h('span', { class: 'seat-name' }, p.username, p.uid === view.you ? h('span', { class: 'tb-you' }, 'Sen') : null),
        h('span', { class: `seat-sub ${offline ? 'is-warn' : ''}` }, sub, offline && p.graceUntil ? h('span', { class: 'num', data: { grace: String(p.graceUntil) } }, ` ${Math.max(0, Math.ceil((p.graceUntil - serverNow()) / 1000))} sn`) : null)),
      h('div', { class: 'tb-seat-extra' }, ui.seatExtra?.(p, view, ctx, isTop)));
    return el;
  }

  function paintSeats() {
    const v = S.view; if (!v || !S.mounted) return;
    replace(S.els.seatTop, seatEl(seatPlayer(v, true), v, true));
    replace(S.els.seatBottom, seatEl(seatPlayer(v, false), v, false));
  }

  function paintSide() {
    const v = S.view; if (!v || !S.mounted) return;
    const stakes = qs('#tbStakes');
    replace(stakes, 
      v.practice ? h('div', { class: 'tb-stake' }, h('span', { class: 'mini-label' }, 'Antrenman'), h('b', {}, 'Bahissiz')) : h('div', { class: 'tb-stake' }, h('span', { class: 'mini-label' }, 'Bahis'), h('b', {}, fmtNum(v.bet), h('small', {}, ' MC'))),
      !v.practice ? h('div', { class: 'tb-stake' }, h('span', { class: 'mini-label' }, 'Kazanç'), h('b', { class: 'is-gold' }, fmtNum(v.prize), h('small', {}, ' MC'))) : null,
      v.bot ? h('div', { class: 'tb-stake' }, h('span', { class: 'mini-label' }, 'Bot'), h('b', {}, v.bot.label)) : null);
    replace(qs('#tbSideGame'), ...[].concat(ui.sidePanel?.(v, ctx) || []));
    const playing = v.status === 'playing';
    const actions = qs('#tbActions');
    const emoteBtn = h('button', { class: 'btn btn-line btn-sm', type: 'button', id: 'tbEmoteBtn', 'aria-haspopup': 'menu', disabled: !S.emotes.length || v.status === 'waiting', on: { click: () => toggleEmotes() } }, icon('smile'), 'Mesaj');
    const resultBtn = v.status === 'finished' && S.resultHidden ? h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: () => { S.resultHidden = false; renderResult(v); paintSide(); } } }, icon('trophy'), 'Sonuç') : null;
    const leaveBtn = playing
      ? h('button', { class: 'btn btn-line btn-sm tb-danger', type: 'button', on: { click: resign } }, icon('flag'), ui.canAbort?.(v) ? 'Oyunu iptal et' : 'Pes et')
      : h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: (e) => withLoading(e.currentTarget, backToLobby) } }, icon('door-open'), 'Lobiye dön');
    replace(actions, ...[].concat(ui.actions?.(v, ctx) || []), emoteBtn, resultBtn, leaveBtn);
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

  /** Hazır mesajlar yan panele bağlanır: rakip oynayınca düğmeler yenilense de açık kalır. */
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
    qs('#tbActions').before(h('div', { class: 'tb-emote-slot' }, pop));
    const release = pushLayer(pop, close, { trap: false });
  }
  async function sendEmote(id) {
    const r = await act('emote', { id }, { quiet: true });
    if (!r.ok) toast({ title: r.message || 'Mesaj gönderilemedi.', tone: 'info', timeout: 2500 });
  }

  function showBubble(uid, text) {
    const seat = document.querySelector(`.tb-seat[data-uid="${CSS.escape(uid)}"]`);
    if (!seat) return;
    seat.querySelector('.tb-bubble')?.remove();
    const b = h('div', { class: 'tb-bubble', role: 'status' }, text);
    seat.append(b);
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
    const emblem = { win: 'trophy', loss: 'flag', draw: 'handshake' }[outcome] || 'rotate-ccw';
    const card = h('div', { class: `tb-result-card is-${outcome}`, role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'tbResultTitle' },
      h('button', { class: 'icon-btn tb-result-x', type: 'button', 'aria-label': 'Sonucu gizle', title: 'Tahtaya bak', on: { click: () => { S.resultHidden = true; closeResult(); paintSide(); } } }, icon('x')),
      h('span', { class: 'tb-result-ico', 'aria-hidden': 'true' }, icon(emblem)),
      h('p', { class: 'tb-result-reason' }, reasonText(v)),
      h('h2', { class: 'tb-result-title display', id: 'tbResultTitle' }, titleText),
      amount,
      h('div', { class: 'tb-result-notes' }),
      extra || null,
      h('div', { class: 'tb-result-actions' }));
    closeResult();
    const layer = h('div', { class: 'tb-result', id: 'tbResult', data: { id: v.id } }, card);
    (S.els.stage || main).append(layer);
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
      if (CANCEL_TEXT[view.cancelReason]) toast({ title: 'Masa kapandı', body: CANCEL_TEXT[view.cancelReason], tone: 'info' });
      renderLobby();
      refreshLobby();
      return;
    }
    const prevStatus = cur && cur.id === view.id ? cur.status : null;
    S.view = view;
    setInGame(view.status === 'playing');
    if (view.status === 'waiting') { if (prevStatus !== 'waiting') renderWaiting(view); return; }
    if (!S.mounted) mountPlay(view);
    if (prevStatus === 'waiting' || (cur && cur.id !== view.id)) { sound.play('notify'); closeResult(); }
    ui.update(view, ctx, cur && cur.id === view.id ? cur : null);
    paintSeats();
    paintSide();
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
      if (!S.hello) { S.helloError = new Error(r.message || 'Masalar yüklenemedi.'); if (!S.view) paintRooms(); }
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
    if (S.view && S.view.status !== 'finished') { toast({ title: 'Önce mevcut masanı bitir.', tone: 'info' }); return; }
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
    on('config', () => { if (S.view) paintSide(); else if (qs('#tbSetup')) { paintSetup(); paintRooms(); } else renderLobby(); });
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
      rules: () => o.rules(cfg() || {}),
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
