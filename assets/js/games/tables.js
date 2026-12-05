/* Satranç ve Pişti ortak masa istemcisi: lobi, masa kurma, bekleme odası, oyuncu koltukları, sonuç, rövanş, hazır mesajlar. */
import { h, icon, qs, fmtNum, countdown, params, setParam, withLoading, replace } from '../core/dom.js?v=5';
import { state, on } from '../core/store.js?v=5';
import { onSocket, request, onStatus } from '../core/socket.js?v=5';
import { serverNow } from '../core/config.js?v=5';
import { toast, confirmDialog, avatar } from '../core/ui.js?v=5';
import { api } from '../core/api.js?v=5';
import { sound } from '../core/sound.js?v=5';
import { openAuth, openUsernameSetup } from '../home/authui.js?v=5';
import { initGame } from './shell.js?v=5';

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

/**
 * @param {object} o
 * @param {'chess'|'pisti'} o.game
 * @param {string} o.title
 * @param {Array} o.rules
 * @param {string} o.tagline            Lobi başlığının altındaki tek cümle
 * @param {(cfg)=>string} o.settingsText Masa ayarlarının kısa özeti (ör. "10 dk + 0 sn")
 * @param {object} o.ui                 Oyuna özel arayüz: { mount(stage, ctx), update(view, ctx), unmount(), seatExtra(player, view, ctx), sidePanel(view, ctx), actions(view, ctx), resultExtra(view, ctx) }
 */
export function createTableClient(o) {
  const { game, title, ui } = o;
  const S = {
    view: null, lobby: [], live: null, emotes: [], hello: false,
    mode: 'bot', bet: 0, tier: '', practice: false,
    mounted: false, els: {}, pendingParams: true, lastResultKey: '', timers: new Set()
  };
  const main = qs('#tbMain');
  const cfg = () => state.config?.games?.[game] || null;
  const me = () => state.profile?.uid || null;
  const loggedIn = () => state.auth.status === 'ready' && !!state.profile;

  /* ------------------------------ Yardımcılar ------------------------------ */
  function needLogin() {
    if (state.auth.status === 'needsProfile') { openUsernameSetup(); return true; }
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

  function prizeText() {
    const c = cfg(); if (!c) return '';
    if (S.mode === 'bot') {
      if (S.practice) return 'Antrenman oyunu: bakiye değişmez, seviyeye sayılmaz.';
      const tier = tierOptions().selected;
      const p = c.bot?.payouts?.[tier] || 0;
      return `Kazanırsan ${fmtNum(Math.floor(S.bet * p))} MC alırsın (${fmtX(p)}). Beraberlikte bahsin iade edilir.`;
    }
    const prize = Math.floor(2 * S.bet * (1 - (c.rakePct || 0) / 100));
    return `Kazanan ${fmtNum(prize)} MC alır${c.rakePct ? ` (%${String(c.rakePct).replace('.', ',')} masa payı düşülür)` : ''}. Beraberlikte bahisler iade edilir.`;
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
    const head = h('header', { class: 'tb-lobby-head' },
      h('div', {},
        h('h1', { class: 'tb-title display' }, title),
        h('p', { class: 'tb-tagline' }, o.tagline)),
      h('div', { class: 'tb-live', id: 'tbLive' }, liveText()));
    const setup = h('div', { class: 'panel tb-setup', id: 'tbSetup' });
    const side = h('div', { class: 'tb-side-col' },
      h('div', { class: 'panel tb-open' },
        h('div', { class: 'tb-card-head' }, h('h2', {}, 'Açık masalar'), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Listeyi yenile', title: 'Yenile', on: { click: refreshLobby } }, icon('refresh-cw'))),
        h('div', { class: 'room-list', id: 'tbRooms' })),
      h('form', { class: 'panel tb-code', on: { submit: (e) => { e.preventDefault(); joinByCode(qs('#tbCodeInput').value); } } },
        h('label', { class: 'tb-card-head', for: 'tbCodeInput' }, h('h2', {}, 'Kodla katıl')),
        h('p', { class: 'muted small' }, 'Arkadaşının paylaştığı 6 karakterli masa kodunu yaz.'),
        h('div', { class: 'tb-code-row' },
          h('input', { class: 'input tb-code-input', id: 'tbCodeInput', maxlength: '6', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'ÖR. K7M2QX', 'aria-label': 'Masa kodu' }),
          h('button', { class: 'btn btn-line', type: 'submit' }, 'Katıl'))));
    lobby.append(head, h('div', { class: 'tb-lobby-grid' }, setup, side));
    replace(main, lobby);
    if (!c) { setup.append(h('div', { class: 'skel tb-skel' })); return; }
    if (!c.enabled || state.config?.maintenance?.games?.[game] || state.config?.maintenance?.site) {
      replace(setup, h('div', { class: 'empty' }, icon('wrench'), h('strong', {}, `${title} şu an bakımda`), h('p', { class: 'muted' }, 'Kısa süre içinde yeniden açılacak. Açık bahis varsa iade edildi.')));
    } else paintSetup();
    paintRooms();
  }

  function liveText() {
    const l = S.live;
    if (!l) return 'Masalar yükleniyor';
    return `${fmtNum(l.openRooms || 0)} açık masa, ${fmtNum(l.playing || 0)} oyun sürüyor`;
  }

  function paintSetup() {
    const box = qs('#tbSetup'); if (!box) return;
    const c = cfg(); if (!c) return;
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
    const setBet = (v) => { S.bet = clampBet(v); amountInput.value = String(S.bet); savePrefs(); qs('#tbPrize').textContent = prizeText(); };
    amountInput.addEventListener('change', () => setBet(amountInput.value));
    const step = (dir) => { const s = S.bet >= 2000 ? 500 : 100; setBet(S.bet + dir * s); };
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
          class: 'level-opt tb-tier', type: 'button', disabled: !x.enabled, 'aria-pressed': String(x.tier === t.selected),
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
      h('p', { class: 'tb-prize', id: 'tbPrize' }, prizeText()),
      cta,
      S.mode === 'public' ? h('p', { class: 'faint small' }, 'Hızlı eşleş aynı bahisli açık bir masaya oturtur; yoksa senin için masa açar.') : null);
  }

  function paintRooms() {
    const list = qs('#tbRooms'); if (!list) return;
    const live = qs('#tbLive'); if (live) live.textContent = liveText();
    if (!S.hello) { replace(list, h('div', { class: 'skel tb-skel-row' }), h('div', { class: 'skel tb-skel-row' })); return; }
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
    const ok = await confirmDialog({ title: 'Masaya otur', body: `${t.host?.username || 'Oyuncu'} ile ${fmtNum(t.bet)} MC bahisli oyuna başlamak üzeresin. Kazanan ${fmtNum(Math.floor(2 * t.bet * (1 - (cfg()?.rakePct || 0) / 100)))} MC alır.`, confirmText: 'Otur ve başla' });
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
        h('span', { class: 'spinner', 'aria-hidden': 'true' }),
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
    replace(main, h('div', { class: 'tb-wait-wrap' }, wrap));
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
          await withLoading(b, async () => { const res = await act('invite', { targetUid: f.uid }); if (res.ok) toast({ title: `${f.username} davet edildi`, tone: 'ok', timeout: 2500 }); });
          b.textContent = 'Gönderildi'; b.disabled = true;
        } } }, 'Davet et'))));
    } catch (error) { replace(box, h('p', { class: 'muted small' }, 'Arkadaş listesi yüklenemedi.')); }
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
    replace(main, h('section', { class: `tb-play tb-play-${game}` }, h('div', { class: 'tb-board-col' }, seatTop, stage, seatBottom), side));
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
    const emoteBtn = h('button', { class: 'btn btn-line btn-sm', type: 'button', disabled: !S.emotes.length || v.status === 'waiting', on: { click: (e) => openEmotes(e.currentTarget) } }, icon('smile'), 'Mesaj');
    const leaveBtn = playing
      ? h('button', { class: 'btn btn-line btn-sm tb-danger', type: 'button', on: { click: resign } }, icon('flag'), ui.canAbort?.(v) ? 'Oyunu iptal et' : 'Pes et')
      : h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: backToLobby } }, icon('door-open'), 'Lobiye dön');
    replace(actions, ...[].concat(ui.actions?.(v, ctx) || []), emoteBtn, leaveBtn);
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
    closeResult();
    renderLobby();
    refreshLobby();
  }

  function openEmotes(anchor) {
    const pop = h('div', { class: 'tb-emotes', role: 'menu' }, S.emotes.map((text, id) => h('button', { type: 'button', role: 'menuitem', on: { click: () => { pop.remove(); act('emote', { id }, { quiet: true }); } } }, text)));
    const close = (e) => { if (!pop.contains(e.target) && e.target !== anchor) { pop.remove(); document.removeEventListener('pointerdown', close, true); } };
    document.addEventListener('pointerdown', close, true);
    anchor.parentElement.append(pop);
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

  function renderResult(v) {
    const r = v.result; if (!r) return;
    const key = `${v.id}:${r.reason}`;
    const fresh = S.lastResultKey !== key;
    S.lastResultKey = key;
    if (fresh && r.settled !== false) {
      if (r.outcome === 'win') sound.play('win'); else if (r.outcome === 'loss') sound.play('lose');
    }
    const outcome = r.aborted ? 'aborted' : r.outcome;
    const titleText = { win: 'Kazandın', loss: 'Kaybettin', draw: 'Berabere', refund: 'Oyun iptal edildi', aborted: 'Oyun iptal edildi' }[outcome] || 'Oyun bitti';
    let amount;
    if (v.practice) amount = h('p', { class: 'tb-result-amt' }, 'Antrenman oyunu');
    else if (outcome === 'win') amount = h('p', { class: 'tb-result-amt is-win' }, `+${fmtNum(r.payout)} MC`);
    else if (outcome === 'loss') amount = h('p', { class: 'tb-result-amt is-loss' }, `−${fmtNum(v.bet)} MC`);
    else amount = h('p', { class: 'tb-result-amt' }, 'Bahsin iade edildi');
    const notes = [];
    if (!v.practice && !v.bot && !r.aborted && r.counted === false) notes.push('Aynı rakiple bugün 5 maçı geçtiğin için bu maç seviyene ve haftalık sıralamaya sayılmadı.');
    const buttons = h('div', { class: 'tb-result-actions' });
    if (v.bot) {
      buttons.append(h('button', { class: 'btn btn-gold', type: 'button', on: { click: async (e) => { const btn = e.currentTarget; closeResult(); await withLoading(btn, () => act('bot', { bet: v.bet, tier: v.bot.tier, practice: v.practice })); } } }, icon('refresh-cw'), 'Tekrar oyna'));
    } else if (v.rematch) {
      const rm = v.rematch;
      const meReq = rm.requested.includes(v.you);
      const oppReq = rm.requested.some((u) => u !== v.you);
      const left = Math.max(0, Math.ceil((rm.until - serverNow()) / 1000));
      const label = rm.declined ? 'Rövanş yok' : meReq ? 'Rakip bekleniyor' : oppReq ? 'Rövanşı kabul et' : 'Rövanş iste';
      buttons.append(h('button', { class: `btn ${oppReq && !meReq ? 'btn-gold' : 'btn-line'}`, type: 'button', disabled: !!rm.declined || meReq || left <= 0, on: { click: (e) => withLoading(e.currentTarget, () => act('rematch')) } }, icon('swords'), label, !rm.declined && left > 0 ? h('small', { class: 'num tb-rm-left', data: { until: String(rm.until) } }, ` ${left} sn`) : null));
      if (rm.declined && rm.declined !== v.you) notes.push(rm.declined === 'system' ? 'Rövanş başlatılamadı.' : 'Rakibin masadan ayrıldı.');
    }
    buttons.append(h('button', { class: 'btn btn-line', type: 'button', on: { click: backToLobby } }, icon('door-open'), 'Lobiye dön'));
    const extra = ui.resultExtra?.(v, ctx);
    const card = h('div', { class: `tb-result-card is-${outcome}`, role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'tbResultTitle' },
      h('button', { class: 'icon-btn tb-result-x', type: 'button', 'aria-label': 'Sonucu gizle', title: 'Tahtaya bak', on: { click: closeResult } }, icon('x')),
      h('p', { class: 'tb-result-reason' }, r.reasonLabel || ''),
      h('h2', { class: 'tb-result-title display', id: 'tbResultTitle' }, titleText),
      amount,
      notes.length ? notes.map((n) => h('p', { class: 'faint small' }, n)) : null,
      extra || null,
      buttons);
    closeResult();
    const layer = h('div', { class: 'tb-result', id: 'tbResult' }, card);
    (S.els.stage || main).append(layer);
  }

  /* ------------------------------ Görünüm yönlendirme ------------------------------ */
  function applyView(view) {
    if (!view) return;
    const cur = S.view;
    if (cur && cur.id === view.id && view.seq < cur.seq) return;
    if (view.status === 'cancelled') {
      S.view = null;
      closeResult();
      if (CANCEL_TEXT[view.cancelReason]) toast({ title: 'Masa kapandı', body: CANCEL_TEXT[view.cancelReason], tone: 'info' });
      renderLobby();
      refreshLobby();
      return;
    }
    const prevStatus = cur && cur.id === view.id ? cur.status : null;
    S.view = view;
    if (view.status === 'waiting') { if (prevStatus !== 'waiting') renderWaiting(view); return; }
    if (!S.mounted) mountPlay(view);
    if (prevStatus === 'waiting' || (cur && cur.id !== view.id)) { sound.play('notify'); closeResult(); }
    ui.update(view, ctx, cur && cur.id === view.id ? cur : null);
    paintSeats();
    paintSide();
    if (view.status === 'finished') renderResult(view); else closeResult();
  }

  /* ------------------------------ Soket ------------------------------ */
  async function hello() {
    const r = await request(`${game}:hello`);
    if (!r.ok) return;
    S.hello = true;
    S.lobby = r.lobby || [];
    S.live = r.live || null;
    S.emotes = r.emotes || [];
    const fresh = !S.view;
    if (r.table && fresh && r.table.status === 'finished' && !(r.table.rematch && !r.table.rematch.declined && r.table.rematch.until > serverNow())) {
      // sayfa yeniden açıldı ve önceki oyun çoktan bitti: lobiyi göster
      request(`${game}:leave`);
      if (!qs('.tb-lobby')) renderLobby(); else paintRooms();
    } else if (r.table) applyView(r.table);
    else if (S.view && S.view.status !== 'finished') { S.view = null; renderLobby(); }
    else if (!S.view) { if (!qs('.tb-lobby')) renderLobby(); else paintRooms(); }
    handleParams();
  }

  async function handleParams() {
    if (!S.pendingParams || state.auth.status === 'loading') return;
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
    onStatus((s) => { if (s === 'online') hello(); });
    onSocket(`${game}:table`, (v) => applyView(v));
    onSocket(`${game}:lobby`, (d) => { S.lobby = d.tables || []; S.live = d.live || S.live; if (!S.view) paintRooms(); });
    onSocket(`${game}:emote`, (d) => { showBubble(d.from, d.text); if (d.from !== me()) sound.play('notify'); });
    onSocket(`${game}:notice`, (d) => toast({ title: d.text, tone: d.tone === 'warn' ? 'error' : 'info' }));
    on('config', () => { if (!S.view) renderLobby(); else paintSide(); });
    on('profile', () => { if (!S.view && qs('#tbSetup')) paintSetup(); });
    on('balance', () => { if (!S.view && qs('#tbSetup')) paintSetup(); });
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
      rules: o.rules,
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
