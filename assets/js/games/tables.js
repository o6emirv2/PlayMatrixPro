/* Satranç ve Pişti ortak istemcisi. Üç ekran: lobi (oda kurma) → oda (oyuncu bekleme) → oyun (yalnızca masa ya da tahta).
   Oyun ekranında site çubuğu ve yan panel yoktur; menü, mesaj, sonuç ve rövanş masanın üstünde açılır. */
import { h, icon, qs, fmtNum, fmtShort, countdown, params, setParam, withLoading, replace, floorSafe, prefersReducedMotion } from '../core/dom.js?v=10';
import { state, on, setInGame } from '../core/store.js?v=10';
import { onSocket, request, onStatus } from '../core/socket.js?v=10';
import { serverNow } from '../core/config.js?v=10';
import { toast, confirmDialog, avatar, errorState, pushLayer, openMenu, openDrawer, closeDrawer } from '../core/ui.js?v=10';
import { api } from '../core/api.js?v=10';
import { refreshProfile } from '../core/app.js?v=10';
import { animateNumber } from '../core/appshell.js?v=10';
import { sound } from '../core/sound.js?v=10';
import { confetti, celebrate } from '../core/fx.js?v=10';
import { introDone, afterIntro } from './intro.js?v=10';
import { initGame, commonMenu, paintDots } from './shell.js?v=10';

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
const fmtX = (n) => `${String(Math.round(n * 100) / 100).replace('.', ',')}x`;
const fmtRake = (n) => `%${String(n).replace('.', ',')}`;

/** Kural metinlerinin yönetici ayarına bağlı ortak parçaları (bahis sınırı, masa payı, bot gücü). */
export function ruleText(c) {
  const b = c.bot;
  let bot = 'Şu an bota karşı bahisli oyun kapalı.';
  if (b.enabled) {
    if (b.mode === 'fixed') bot = `Herkes ${TIER_LABEL[b.defaultLevel]} bota karşı oynar.`;
    else if (b.mode === 'choice') bot = 'Bot gücünü açık kademelerden kendin seçersin; zor bot daha yüksek çarpan öder.';
    else bot = `Bahisli bot oyunlarında botun gücünü seviyen belirler: seviyen yükseldikçe bot güçlenir.${b.allowHarder ? ' İstersen daha zor bir botu seçip daha yüksek çarpanla oynayabilirsin.' : ''}`;
  }
  return {
    bet: `Bahis en az ${fmtNum(c.minBet)}, en çok ${fmtNum(c.maxBet)} MC'dir.`,
    prize: `Oyuncuya karşı kazanan, iki bahis tutarında ödül alır${c.rakePct ? `; ödülden ${fmtRake(c.rakePct)} masa payı düşülür` : ''}. Bota karşı kazanırsan bahsin, botun kademe çarpanıyla ödenir.`,
    bot
  };
}

/** Oyunun bitiş nedeni, oyuncunun gözünden. */
export function reasonText(v) {
  const { outcome, reason, reasonLabel } = v.result;
  const text = {
    resign: { win: 'Rakibin pes etti', loss: 'Pes ettin' },
    abandon: { win: 'Rakibin oyundan ayrıldı', loss: 'Oyundan ayrıldın' },
    timeout: { win: 'Rakibinin süresi doldu', loss: 'Süren doldu' },
    target: { win: `${v.target} puan hedefine ${v.size > 2 ? 'ulaştınız' : 'ulaştın'}`, loss: `${v.size > 2 ? 'Rakip takım' : 'Rakibin'} ${v.target} puana ulaştı` }
  }[reason];
  if (text && reason !== 'target' && outcome === 'win' && v.size > 2) return 'Rakipler oyundan ayrıldı';
  return text?.[outcome] || reasonLabel;
}

/** Oyuncuların masadaki yeri. Ben alttayım, sıra sağımdan döner; iki kişide rakip, dört kişide eş karşımda (üstte) oturur. */
export function seatsOf(view) {
  const sides = view.size > 2 ? ['bottom', 'right', 'top', 'left'] : ['bottom', 'top'];
  const mine = view.players.find((p) => p.uid === view.you).pos;
  return Object.fromEntries(view.players.map((p) => [sides[(p.pos - mine + view.size) % view.size], p]));
}

/** Takımlar: [bizimkiler, rakipler]. İki kişilik masada herkes tek başınadır. */
export function teamsOf(view) {
  const { bottom, right, top, left } = seatsOf(view);
  return view.size > 2 ? [[bottom, top], [left, right]] : [[bottom], [top]];
}

/**
 * Masa istemcisi: lobi, oda, oyun ekranı, sonuç ve soket olayları.
 * @param {object} o
 * @param {'chess'|'pisti'} o.game
 * @param {string} o.title
 * @param {(cfg)=>Array} o.rules         Kurallar; bahis ve süre sınırları yönetici ayarından yazılır
 * @param {string} o.tagline             Lobi başlığının altındaki tek cümle
 * @param {(cfg)=>string} o.settingsText Oda ayarlarının kısa özeti (ör. "10 dk + 0 sn")
 * @param {object} [o.shape]             Masa seçenekleri: groups(cfg) → [{ key, label, items: [[değer, yazı]] }], note(seçim), text(masa);
 *                                       goal(cfg) → oyuncunun yazdığı zorunlu puan hedefi { min, max, initial, chips, note(seçim) }
 * @param {boolean} [o.noDraw]           Oyun berabere bitmez
 * @param {object} o.ui                  Oyuna özel arayüz: mount(stage, ctx, view), unmount(), update(view, ctx, önceki), isTurn(oyuncu, view), canAbort(view),
 *                                       status(view, ctx) → [yazı, durum], seatExtra(oyuncu, view), resultExtra(view), resultDelay(view);
 *                                       isteğe bağlı: strip, dock, details ile detailsTitle, resultScore
 */
export function createTableClient(o) {
  const { game, title, ui } = o;
  const S = {
    view: null, lobby: [], live: null, emotes: [], hello: false, linked: false, helloError: null,
    mode: 'bot', bet: 0, tier: '', practice: false, shape: {}, screen: '', room: null, details: null,
    mounted: false, els: {}, pendingParams: true, resultId: '', resultHidden: false, incomingSeen: false, resultFor: '', resultAt: 0, resultTimer: 0, splashEnd: 0, setupKey: ''
  };
  const main = qs('#tbMain');
  const cfg = () => state.config?.games[game];
  const loggedIn = () => state.auth.status === 'ready' && !!state.profile;
  const clampGoal = (v) => { const g = o.shape.goal(cfg()); return Math.min(g.max, Math.max(g.min, Math.trunc(Number(v)) || g.initial)); };
  /** Seçili masa boyu, deste ve puan hedefi; yönetimden kapatılan seçim ilk seçeneğe döner. */
  const shape = () => {
    if (!o.shape) return {};
    const picked = Object.fromEntries(o.shape.groups(cfg()).map(({ key, items }) => [key, (items.find(([v]) => v === S.shape[key]) || items[0])[0]]));
    return { ...picked, target: clampGoal(S.shape.target) };
  };
  const about = (t) => (o.shape ? o.shape.text(t) : '');
  /** Oyuncuya karşı masada kazananın aldığı tutar (sunucudaki prizeFor ile aynı yuvarlama). */
  const tablePrize = (bet) => floorSafe((2 * bet * (100 - cfg().rakePct)) / 100);
  const rules = () => o.rules(cfg());

  /* ------------------------------ Yardımcılar ------------------------------ */
  async function act(event, payload = {}, { quiet = false } = {}) {
    const res = await request(`${game}:${event}`, payload, 15000);
    if (!res.ok && !quiet) toast({ title: res.message, tone: 'error' });
    if (res.ok && res.table) applyView(res.table);
    return res;
  }

  function clampBet(v) {
    const { minBet, maxBet } = cfg();
    return Math.min(maxBet, Math.max(minBet, Math.trunc(Number(v) || minBet)));
  }

  function savePrefs() { try { localStorage.setItem(`pm_${game}_prefs`, JSON.stringify({ mode: S.mode, bet: S.bet, tier: S.tier, practice: S.practice, shape: S.shape })); } catch (_) { /* yoksay */ } }
  function loadPrefs() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(`pm_${game}_prefs`)) || {}; } catch (_) { /* yoksay */ }
    if (['bot', 'public', 'private'].includes(saved.mode)) S.mode = saved.mode;
    S.bet = Math.trunc(Number(saved.bet)) || 0;
    S.tier = String(saved.tier || '');
    S.practice = saved.practice === true;
    S.shape = saved.shape || {};
  }

  function myLevel() { return state.profile?.level || 1; }
  function baseTier() {
    const t = cfg().bot.levelThresholds; const L = myLevel();
    return L >= t.expert ? 'expert' : L >= t.hard ? 'hard' : L >= t.medium ? 'medium' : 'easy';
  }
  /** Seçilebilir kademeler ve varsayılan seçim. */
  function tierOptions() {
    const b = cfg().bot;
    const allowed = b.allowedLevels;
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
    if (!el) return;
    const free = S.mode === 'bot' && S.practice;
    const short = !free && loggedIn() && state.profile.balance < S.bet;
    el.classList.toggle('is-short', short);
    el.classList.toggle('is-free', free);
    const put = (pic, small, big, note) => {
      replace(el, pic, h('span', { class: 'tb-prize-text' }, h('small', {}, small), h('strong', {}, big)));
      qs('#tbPrizeNote').textContent = note;
    };
    if (free) { put(icon('shield-check'), 'Antrenman', 'Bahissiz', 'Bakiyen değişmez, oyun seviyene sayılmaz.'); return; }
    if (short) { put(icon('circle-alert'), 'Bakiyen yetersiz', `${fmtNum(state.profile.balance)} MC`, `Daha düşük bahis seç${c.bot.practice ? ' ya da antrenman oyna' : ''}.`); return; }
    const p = S.mode === 'bot' ? c.bot.payouts[tierOptions().selected] || 0 : 0;
    const prize = S.mode === 'bot' ? floorSafe(S.bet * p) : tablePrize(S.bet);
    put(h('i', { class: 'tb-potpic', 'aria-hidden': 'true' }), 'Kazanırsan', `${fmtNum(prize)} MC`,
      S.mode === 'bot' ? `Çarpan ${fmtX(p)}.${o.noDraw ? '' : ' Beraberlikte bahsin iade edilir.'}` : [shape().size > 2 && 'Kazanan takımdaki iki oyuncunun her biri alır.', c.rakePct && `${fmtRake(c.rakePct)} masa payı düşülür.`, !o.noDraw && 'Beraberlikte bahisler iade edilir.'].filter(Boolean).join(' '));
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
    const st = loggedIn() ? state.profile.statsDetail[game] : null;
    box.hidden = !st?.played;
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
    return `${fmtNum(l.openRooms)} açık oda, ${fmtNum(l.playing)} oyun sürüyor`;
  }

  function paintSetup() {
    const box = qs('#tbSetup'); if (!box) return;
    const c = cfg();
    S.setupKey = `${loggedIn()}|${myLevel()}`;
    if (!c) { replace(box, h('div', { class: 'skel tb-skel' })); return; }
    if (!S.bet) S.bet = c.minBet;
    S.bet = clampBet(S.bet);
    const botOn = c.bot.enabled || c.bot.practice;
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

    let shapeBlock = null;
    if (o.shape) {
      const picked = shape();
      const pick = (key, v) => { S.shape = { ...picked, [key]: v }; sound.play('click'); savePrefs(); paintSetup(); };
      shapeBlock = h('div', { class: 'tb-field' },
        h('div', { class: 'tb-shape' }, o.shape.groups(c).filter((g) => g.items.length > 1).map((g) => h('div', { class: 'tb-field' },
          h('div', { class: 'tb-field-head' }, h('span', { class: 'mini-label' }, g.label)),
          h('div', { class: 'tabs', role: 'radiogroup', 'aria-label': g.label },
            g.items.map(([v, text]) => h('button', { class: 'tab', type: 'button', role: 'radio', 'aria-checked': String(picked[g.key] === v), on: { click: () => pick(g.key, v) } }, text)))))),
        h('p', { class: 'faint small tb-note' }, o.shape.note(picked)));
    }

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
        }, h('i', { class: 'tb-bars', 'aria-hidden': 'true' }), h('span', {}, TIER_LABEL[x.tier]), !S.practice ? h('small', {}, fmtX(b.payouts[x.tier])) : null, x.locked ? icon('lock', 'i-xs') : null))),
        h('p', { class: 'faint small tb-note' }, note));
    }

    const roomNote = {
      public: 'Hızlı eşleş aynı bahisli açık bir odaya sokar; yoksa senin için oda açar.',
      private: shape().size > 2 ? 'Oda kodunu arkadaşlarınla paylaş. Takımlar odada seçilir.' : 'Oda kodunu paylaştığın arkadaşın girince oyun başlar.'
    }[S.mode];
    const go = (ic, text, fn, cls = 'btn-gold') => h('button', { class: `btn ${cls} btn-lg`, type: 'button', on: { click: (e) => withLoading(e.currentTarget, fn) } }, icon(ic), text);
    const cta = h('div', { class: 'tb-cta' },
      S.mode === 'bot' ? go('play-f', 'Oyunu başlat', startBot)
        : S.mode === 'public' ? [go('zap', 'Hızlı eşleş', quick), go('plus', 'Oda aç', () => createTable('public'), 'btn-line')]
          : go('lock', 'Özel oda kur', () => createTable('private')));

    replace(box,
      h('div', { class: 'tb-card-head' }, h('h2', {}, 'Oda kur'), h('span', { class: 'chip' }, icon('clock', 'i-xs'), o.settingsText(c))),
      modeGrid, roomNote ? h('p', { class: 'faint small tb-note' }, roomNote) : null, shapeBlock, o.shape ? goalBlock(c) : null, betBlock, botBlock,
      h('div', { class: 'tb-foot' }, h('div', { class: 'tb-prize', id: 'tbPrize' }), cta),
      h('p', { class: 'faint small tb-note', id: 'tbPrizeNote' }));
    paintPrize();
  }

  /** Zorunlu puan hedefi: oyuncu yazar, düğmelerle değiştirir ya da hazır değerlerden seçer. */
  function goalBlock(c) {
    const g = o.shape.goal(c);
    const input = h('input', { type: 'number', inputmode: 'numeric', min: String(g.min), max: String(g.max), step: '1', id: 'tbGoal', 'aria-label': 'Puan hedefi', 'aria-describedby': 'tbGoalNote' });
    const note = h('p', { class: 'faint small tb-note', id: 'tbGoalNote' });
    const chips = g.chips.map((v) => h('button', { class: 'tb-goal-chip', type: 'button', data: { v: String(v) }, 'aria-label': `${v} puan`, on: { click: () => { set(v); sound.play('click'); } } }, String(v)));
    const set = (v) => {
      S.shape = { ...S.shape, target: clampGoal(v) };
      input.value = String(S.shape.target);
      note.textContent = g.note(shape());
      savePrefs();
      for (const el of chips) el.setAttribute('aria-pressed', String(Number(el.dataset.v) === S.shape.target));
    };
    input.addEventListener('change', () => {
      const n = Number(input.value);
      set(n || g.initial);
      if (n < g.min || n > g.max) toast({ title: `Puan hedefi ${g.min} ile ${g.max} arasında olmalı`, tone: 'info', timeout: 3000 });
    });
    input.addEventListener('focus', () => input.select());
    set(S.shape.target);
    return h('div', { class: 'tb-field' },
      h('div', { class: 'tb-field-head' }, h('span', { class: 'mini-label' }, 'Puan hedefi'), h('span', { class: 'faint small' }, `${g.min} – ${g.max} puan`)),
      h('div', { class: 'tb-bet' },
        h('div', { class: 'amount' },
          h('button', { type: 'button', 'aria-label': 'Hedefi azalt', on: { click: () => set(S.shape.target - 10) } }, icon('minus')),
          input,
          h('button', { type: 'button', 'aria-label': 'Hedefi artır', on: { click: () => set(S.shape.target + 10) } }, icon('plus'))),
        h('div', { class: 'tb-goal-chips', role: 'group', 'aria-label': 'Hazır hedefler' }, chips)),
      note);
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
      replace(list, h('div', { class: 'empty tb-empty' }, icon('users'), h('strong', {}, 'Şu an açık oda yok'), h('p', { class: 'muted small' }, 'İlk odayı sen aç; masa dolunca oyun başlar.')));
      return;
    }
    replace(list, ...S.lobby.map((t) => {
      const mine = t.host.uid === state.profile?.uid;
      return h('div', { class: 'room' },
        avatar({ avatar: t.host.avatar, frame: t.host.frame, size: 42 }),
        h('div', { class: 'tb-room-meta' }, h('div', { class: 'room-name' }, t.host.username), h('div', { class: 'room-sub' }, about(t) || `Seviye ${t.host.level}`), t.size > 2 ? seatDots(t) : null),
        h('div', { class: 'room-bet' }, fmtNum(t.bet), h('small', {}, ' MC')),
        h('button', { class: `btn btn-sm ${mine ? 'btn-line' : 'btn-gold'}`, type: 'button', disabled: mine, on: { click: (e) => joinTable(e.currentTarget, t) } }, mine ? 'Senin' : 'Gir'));
    }));
  }

  /** Dört kişilik odada dolu koltuk sayısı. */
  const seatDots = (t) => h('div', { class: 'tb-dots', role: 'img', 'aria-label': `${t.size} koltuktan ${t.seated} dolu` }, Array.from({ length: t.size }, (_, i) => h('i', { class: i < t.seated ? 'is-on' : '' })));

  async function refreshLobby() {
    const r = await request(`${game}:lobby`);
    if (r.ok) { S.lobby = r.lobby; S.live = r.live; paintRooms(); }
    return r;
  }

  /* ------------------------------ Lobi işlemleri ------------------------------ */
  const startBot = () => act('bot', { ...shape(), bet: S.bet, tier: S.tier, practice: S.practice });
  async function quick() {
    let r = await act('quick', { ...shape(), bet: S.bet });
    if (r.ok && r.offer) { // aynı bahisli oda var ama puan hedefi farklı: oyuncu onaylamadan girilmez
      const answer = await confirmJoin(r.offer, 'Kendi odamı aç');
      if (!answer) return;
      if (answer === true) { await enter({ id: r.offer.id, target: r.offer.target }); return; }
      r = await act('quick', { ...shape(), bet: S.bet, alone: true });
    }
    if (r.ok && !r.matched) toast({ title: 'Odan açıldı', body: r.table.size > 2 ? 'Oda dolunca takımlar belli olur ve oyun başlar.' : 'Odana giren ilk oyuncuyla oyun başlayacak.', tone: 'info' });
  }
  async function createTable(visibility, invite = '') {
    const r = await act('create', { ...shape(), bet: S.bet, visibility, invite });
    if (r.ok && r.inviteError) toast({ title: 'Davet gönderilemedi', body: r.inviteError, tone: 'error' });
    else if (r.ok && invite) toast({ title: 'Davet gönderildi', body: 'Arkadaşın katıldığında oyun başlayacak.', tone: 'ok' });
  }
  /** Odaya girmeden önceki onay: varsa puan hedefi, masa, bahis, ödül ve oyunun ne zaman başlayacağı. */
  function confirmJoin(t, extra = '') {
    const four = t.size > 2;
    const last = t.size - t.seated === 1;
    const when = last ? (four ? 'Sen girince oda dolar, takımlar onaylanır ve oyun başlar.' : 'Girdiğinde bahsin emanete alınır ve oyun başlar.') : `Masada ${t.seated} oyuncu var; ${t.size} kişi olunca oyun başlar.`;
    const bet = `Bahis ${fmtNum(t.bet)} MC, ${four ? 'kazanan takımdaki her oyuncu' : 'kazanan'} ${fmtNum(t.prize)} MC alır. ${when}`;
    return confirmDialog({
      title: `${t.host.username} seni bekliyor`,
      body: t.target ? h('div', { class: 'tb-approve' },
        h('div', { class: 'tb-goal-badge' }, icon('target'), h('span', {}, 'Puan hedefi'), h('b', {}, String(t.target))),
        h('p', {}, `Kartlar bitse de oyun bitmez, puanlar havuzda birikir. ${t.target} puana ilk ulaşan ya da geçen ${four ? 'takım' : 'oyuncu'} kazanır.`),
        h('p', { class: 'muted small' }, `${o.shape.table(t)}. ${bet}`)) : bet,
      confirmText: t.target ? `${t.target} puanı onayla, gir` : last ? 'Gir ve başla' : 'Masaya otur',
      extra
    });
  }
  async function enter(room) { const r = await act('join', room); if (!r.ok) refreshLobby(); }
  async function joinTable(btn, t) {
    if (await confirmJoin(t)) await withLoading(btn, () => enter({ id: t.id, target: t.target }));
  }
  async function joinByCode(raw) {
    const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 4) { toast({ title: 'Oda kodunu kontrol et', body: 'Kod 6 karakterden oluşur.', tone: 'error' }); return; }
    const p = await request(`${game}:peek`, { code });
    if (!p.ok) { toast({ title: p.message, tone: 'error' }); return; }
    const t = p.table;
    if (t.status !== 'waiting') { toast({ title: 'Bu oda doldu ya da kapandı.', tone: 'error' }); return; }
    if (t.host.uid === state.profile?.uid) { toast({ title: 'Bu senin odan.', tone: 'info' }); return; }
    if (await confirmJoin(t)) await enter({ code, target: t.target });
  }

  /** Ekranı değiştirir. Oyun ekranında site çubuğu gizlenir ve sayfa kaymaz (stil, body[data-screen] değerine bakar). */
  function show(name, node) {
    closeDrawer();
    replace(main, node);
    if (S.screen && S.screen !== name) window.scrollTo(0, 0);
    S.screen = name;
    document.body.dataset.screen = name;
  }

  /* ------------------------------ Oda: oyuncu bekleniyor ------------------------------ */
  const goalTag = (view) => (view.target ? h('span', { class: 'rm-goal' }, icon('target', 'i-xs'), `Hedef ${view.target} puan`) : null);
  const roomPot = (view) => h('div', { class: 'rm-pot' }, h('i', { class: 'tb-potpic', 'aria-hidden': 'true' }), h('small', {}, view.size > 2 ? 'Kazanan kişi başı' : 'Kazanan alır'), h('b', {}, `${fmtNum(view.prize)} MC`), goalTag(view));
  const emptySeat = (...text) => [h('span', { class: 'rm-radar', 'aria-hidden': 'true' }, icon('user-round')), ...text];

  /** İki kişilik oda: karşılıklı iki koltuk. */
  function roomTable(view) {
    const seat = (pos) => {
      const p = view.players.find((x) => x.pos === pos);
      return h('div', { class: 'rm-seat' }, p
        ? [avatar({ avatar: p.avatar, frame: p.frame, size: 84, ring: true }), h('strong', {}, p.username), h('span', {}, p.connected ? `Seviye ${p.level}` : 'Bağlantı koptu')]
        : emptySeat(h('strong', {}, 'Boş koltuk'), h('span', {}, 'Bekleniyor')));
    };
    return h('div', { class: 'rm-table' }, seat(0), roomPot(view), seat(1));
  }

  /** Dört kişilik oda: Takım 1 ve Takım 2 yan yana. Boş yere dokunan o takıma geçer, dolu yerde yer değiştirme istenir. */
  function roomTeams(view) {
    const mine = view.players.find((p) => p.uid === view.you).pos % 2;
    const seats = [0, 1, 2, 3].map((pos) => view.players.find((p) => p.pos === pos)?.uid || '');
    const before = S.room.seats || seats;
    S.room.seats = seats;
    const slot = (pos) => { const el = seat(pos); el.classList.toggle('is-new', before[pos] !== seats[pos]); return el; };
    const seat = (pos) => {
      const p = view.players.find((x) => x.pos === pos);
      const ours = pos % 2 === mine;
      if (!p) {
        if (ours) return h('div', { class: 'rm-slot is-empty' }, emptySeat(h('strong', {}, 'Boş yer'), h('span', {}, 'Oyuncu bekleniyor')));
        return h('button', { class: 'rm-slot is-empty is-open', type: 'button', on: { click: () => act('seat', { pos }) } }, emptySeat(h('strong', {}, `Takım ${pos % 2 ? "2'ye" : "1'e"} geç`), h('span', {}, 'Boş yer')));
      }
      const ready = view.lineup?.ready.includes(p.uid);
      const role = !p.connected ? 'Bağlantı koptu' : ready ? 'Hazır' : p.uid === view.you ? 'Sen' : ours ? 'Takım arkadaşın' : `Seviye ${p.level}`;
      return h('div', { class: `rm-slot ${p.uid === view.you ? 'is-me' : ''} ${ready ? 'is-ready' : ''} ${p.connected ? '' : 'is-off'}`.replace(/\s+/g, ' ').trim(), data: { uid: p.uid } },
        h('span', { class: 'rm-face' }, avatar({ avatar: p.avatar, frame: p.frame, size: 58 }), ready ? h('i', { class: 'rm-check', 'aria-hidden': 'true' }, icon('check')) : null),
        h('strong', {}, p.username), h('span', {}, role),
        !ours && !view.swap && p.connected ? h('button', { class: 'btn btn-line btn-sm rm-swap', type: 'button', 'aria-label': `${p.username} ile yer değiştir`, on: { click: (e) => withLoading(e.currentTarget, () => act('swap', { targetUid: p.uid })) } }, icon('arrow-down-up', 'i-xs'), 'Yer değiş') : null);
    };
    const team = (n) => h('section', { class: `rm-team ${n === mine ? 'is-mine' : ''}`.trim(), 'aria-label': `Takım ${n + 1}` },
      h('header', {}, h('b', {}, `Takım ${n + 1}`), h('small', {}, `${n === mine ? 'Senin takımın' : 'Rakip takım'}, ${view.players.filter((p) => p.pos % 2 === n).length}/2`)), slot(n), slot(n + 2));
    return h('div', { class: 'rm-teams' }, team(0), roomPot(view), team(1));
  }

  const secondsLeft = (until) => h('b', { class: 'num', data: { grace: String(until) } }, ` ${Math.max(0, Math.ceil((until - serverNow()) / 1000))} sn`);

  /** Takım odasının çağrıları: yer değiştirme isteği ve oda dolunca hazır onayı. */
  function roomCalls(view) {
    const name = (uid) => view.players.find((p) => p.uid === uid).username;
    const team = (uid) => (view.players.find((p) => p.uid === uid).pos % 2) + 1;
    const answer = (accept) => (e) => withLoading(e.currentTarget, () => act('swapReply', { accept }));
    const { swap, lineup } = view;
    const calls = [];
    if (swap?.to === view.you) {
      calls.push(h('div', { class: 'rm-call is-ask', role: 'alertdialog', 'aria-label': 'Yer değiştirme isteği' },
        h('p', {}, h('b', {}, name(swap.from)), ` seninle yer değiştirmek istiyor. Kabul edersen Takım ${team(swap.from)} oyuncusu olursun.`, secondsLeft(swap.until)),
        h('div', { class: 'rm-call-row' },
          h('button', { class: 'btn btn-line', type: 'button', on: { click: answer(false) } }, 'Reddet'),
          h('button', { class: 'btn btn-gold', type: 'button', on: { click: answer(true) } }, icon('check'), 'Kabul et'))));
    } else if (swap?.from === view.you) {
      calls.push(h('div', { class: 'rm-call' }, h('p', {}, h('b', {}, name(swap.to)), ' yanıtı bekleniyor.', secondsLeft(swap.until)), h('div', { class: 'rm-call-row' }, h('button', { class: 'btn btn-line', type: 'button', on: { click: answer(false) } }, 'İsteği geri çek'))));
    } else if (swap) calls.push(h('div', { class: 'rm-call' }, h('p', {}, h('b', {}, name(swap.from)), ' ile ', h('b', {}, name(swap.to)), ' yer değiştirmeyi konuşuyor.')));
    if (lineup) {
      const ready = lineup.ready.includes(view.you);
      calls.push(h('div', { class: 'rm-call is-lineup' },
        h('p', {}, h('b', {}, 'Oda doldu.'), ' Takımlar uygunsa hazır olduğunu bildir. Oyun', secondsLeft(lineup.until), ' içinde başlar.'),
        h('div', { class: 'rm-call-row' }, h('button', { class: `btn btn-lg ${ready ? 'btn-line' : 'btn-gold'}`, type: 'button', 'aria-pressed': String(ready), on: { click: (e) => withLoading(e.currentTarget, () => act('ready', { ready: !ready })) } },
          icon(ready ? 'undo-2' : 'check'), ready ? 'Hazır değilim' : 'Hazırım', h('span', { class: 'num' }, `${lineup.ready.length}/${view.size}`)))));
    }
    return calls;
  }

  /** Oda dolmadan önce takım seçme açıklaması ve oda sahibinin botlarla başlatma düğmesi. */
  function roomFill(view) {
    if (view.lineup) return [];
    const { fill } = view;
    const each = fill && `Kazanan her oyuncu ${fmtNum(fill.prize)} MC alır.`;
    const note = !cfg().bot.enabled ? '' : !fill ? 'Botlarla başlamak için takımlarda eşit sayıda oyuncu olmalı ya da hepiniz aynı takımda oturmalısınız.'
      : fill.house ? `Boş yerlere bot oturursa evin botlarına karşı oynanır. ${each}` : `Boş yerlere bot oturursa her takımda bir oyuncu ve bir bot olur. ${each}`;
    const start = fill && view.players[0].uid === view.you;
    return [
      h('p', { class: 'small' }, 'Takım değiştirmek için karşı takımdaki boş yere dokun ya da bir oyuncuya yer değiştirme isteği gönder.'),
      note ? h('p', { class: 'faint small' }, note) : null,
      start ? h('button', { class: 'btn btn-gold btn-block', type: 'button', on: { click: (e) => withLoading(e.currentTarget, () => act('fill')) } }, icon('bot'), 'Botlarla başlat') : null
    ].filter(Boolean);
  }

  /** Oyuncu gelip gittikçe yalnızca masa ve ona bağlı düğmeler yenilenir; davet listesi yerinde kalır. */
  function paintRoom(view) {
    const { table, calls, fill, share, timer, close } = S.room;
    replace(table, view.size > 2 ? roomTeams(view) : roomTable(view));
    if (view.size > 2) {
      const now = roomCalls(view);
      const kind = `${view.swap?.from}|${!!view.lineup}`;
      for (const el of now) el.classList.toggle('is-new', kind !== S.room.kind);
      S.room.kind = kind;
      replace(calls, ...now);
      calls.hidden = !now.length;
      const help = roomFill(view);
      replace(fill, ...help);
      fill.hidden = !help.length;
    }
    share.hidden = timer.hidden = !!view.lineup; // oda dolduysa kod ve davet gerekmez
    replace(close, icon('door-open'), view.players.length > 1 ? 'Odadan kalk' : 'Odayı kapat');
  }

  function renderRoom(view) {
    unmountPlay();
    const link = `${location.origin}/games/${game}/?join=${view.code}`;
    const copy = async (text, label) => {
      try { await navigator.clipboard.writeText(text); toast({ title: `${label} kopyalandı`, tone: 'ok', timeout: 2200 }); }
      catch (_) { toast({ title: 'Kopyalanamadı', body: text, tone: 'error' }); }
    };
    const share = () => (navigator.share ? navigator.share({ title: `PlayMatrix ${title}`, text: `${title} odama gel: ${view.code}`, url: link }).catch(() => null) : copy(link, 'Bağlantı'));
    const timer = h('b', { class: 'num' }, countdown(view.waitUntil - serverNow()));
    S.room = {
      table: h('div'), calls: h('div', { class: 'rm-calls', hidden: true }), fill: h('div', { class: 'rm-fill', hidden: true }),
      share: h('div', { class: 'rm-share' },
        h('div', { class: 'code-box' },
          h('div', {}, h('span', { class: 'mini-label' }, 'Oda kodu'), h('b', {}, view.code)),
          h('div', { class: 'tb-code-actions' },
            h('button', { class: 'btn btn-line btn-sm', type: 'button', on: { click: () => copy(view.code, 'Kod') } }, icon('copy'), 'Kopyala'),
            h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: share } }, icon('share'), 'Paylaş'))),
        h('div', { class: 'tb-invite-head' }, h('h2', {}, 'Arkadaşını davet et'), h('span', { class: 'faint small' }, 'Davet 2 dakika geçerli')),
        h('div', { class: 'tb-invites', id: 'tbInvites' }, h('div', { class: 'skel tb-skel-row' }))),
      timer: h('span', { class: 'rm-timer' }, icon('clock', 'i-xs'), timer),
      close: h('button', { class: 'btn btn-line btn-block', type: 'button', on: { click: (e) => withLoading(e.currentTarget, backToLobby) } })
    };
    show('room', h('section', { class: 'tb-room' },
      h('div', { class: 'rm-stage' }, S.room.table, S.room.calls),
      h('div', { class: 'panel rm-panel' },
        h('div', { class: 'rm-head' },
          h('div', {}, h('h1', {}, view.visibility === 'public' ? 'Açık oda' : 'Özel oda'), h('p', { class: 'muted small' }, [`Bahis ${fmtNum(view.bet)} MC`, about(view), o.settingsText(cfg()).toLocaleLowerCase('tr-TR')].filter(Boolean).join(', '))),
          S.room.timer),
        S.room.fill,
        S.room.share,
        S.room.close)));
    paintRoom(view);
    const tick = setInterval(() => {
      if (timer.isConnected && S.view) timer.textContent = countdown(S.view.waitUntil - serverNow()); else clearInterval(tick);
    }, 1000);
    loadInvites();
  }

  async function loadInvites() {
    const box = qs('#tbInvites'); if (!box) return;
    try {
      const r = await api.get('/api/social/friends');
      const friends = r.friends.slice(0, 30);
      if (!friends.length) { replace(box, h('p', { class: 'muted small' }, 'Henüz arkadaşın yok. Sosyal Merkez\'den ekleyebilir ya da oda kodunu paylaşabilirsin.')); return; }
      replace(box, ...friends.map((f) => h('div', { class: 'tb-invite' },
        avatar({ avatar: f.avatar, frame: f.frame, size: 34, online: f.online }),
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
    } catch (_) { replace(box, errorState(new Error('Arkadaş listesi yüklenemedi.'), () => { replace(box, h('div', { class: 'skel tb-skel-row' })); loadInvites(); }, 'users')); }
  }

  /* ------------------------------ Oyun ------------------------------ */
  const ctx = {
    act,
    repaintHud: paintHud,
    repaintStatus: paintStatus,
    resign,
    leave: backToLobby,
    /** Durum yazısı: oyun, kendi yerleşiminde istediği yere taşıyabilir. */
    get statusEl() { return S.els.status; },
    /** Koltuk kutuları: üst ve alt yerinde durur; dört kişilik masada sol ve sağ kutuyu oyun kendi yerleşimine koyar. */
    get seats() { return S.els.seats; },
    /** Karşılaşma sahnesinin bitmesine kalan süre (ms): kartlar sahne açılınca dağıtılır. */
    splashLeft: () => Math.max(0, S.splashEnd - performance.now())
  };

  function mountPlay() {
    if (S.mounted) return;
    const menuBtn = h('button', { class: 'hud-btn', id: 'tbMenu', type: 'button', 'aria-label': 'Oyun menüsü', 'aria-haspopup': 'menu', 'aria-expanded': 'false', on: { click: () => playMenu(menuBtn) } }, icon('menu'), h('span', { class: 'dot gbar-dot', hidden: true }));
    const emoteBtn = h('button', { class: 'hud-btn', id: 'tbEmoteBtn', type: 'button', 'aria-label': 'Mesaj gönder', 'aria-haspopup': 'menu', on: { click: () => toggleEmotes() } }, icon('message-circle'));
    const pot = h('div', { class: 'tb-pot', id: 'tbPot' });
    const strip = h('div', { class: 'tb-strip', id: 'tbStrip', hidden: true });
    const tools = h('div', { class: 'tb-tools', id: 'tbTools' });
    const status = h('p', { class: 'tb-status', id: 'tbStatus', role: 'status' });
    const seats = Object.fromEntries(Object.keys(seatsOf(S.view)).map((side) => [side, h('div', { class: `tb-seat-wrap is-${side}` })]));
    const stage = h('div', { class: 'tb-stage', id: 'tbStage' });
    const dock = h('div', { class: 'tb-dock', id: 'tbDock', hidden: true });
    const play = h('section', { class: `tb-play tb-play-${game} ${S.view.size > 2 ? 'is-four' : ''}`.trim(), 'aria-label': `${title} oyunu` },
      h('header', { class: 'tb-hud' }, menuBtn, pot, status, strip, tools, emoteBtn), seats.top, stage, seats.bottom, dock);
    S.mounted = true;
    S.els = { play, pot, strip, tools, status, stage, seats, dock, emoteBtn };
    show('play', play);
    paintDots();
    ui.mount(stage, ctx, S.view);
  }

  /** Oyun başlarken kısa karşılaşma sahnesi; dokunuşları engellemez. */
  function versus(view) {
    let seen = ''; // sayfa yenilenince aynı oyunun karşılaşma ekranı yeniden açılmasın
    try { seen = sessionStorage.getItem('pm_vs') || ''; sessionStorage.setItem('pm_vs', view.id); } catch (_) { /* yoksay */ }
    if (seen === view.id || prefersReducedMotion() || view.status !== 'playing' || serverNow() - view.startedAt > 6000) return;
    const [ours, theirs] = teamsOf(view);
    const face = (p) => h('div', { class: 'vs-face' }, avatar({ avatar: p.avatar, frame: p.frame, size: view.size > 2 ? 76 : 92 }), h('strong', {}, p.username), h('span', {}, p.isBot ? 'Bilgisayar' : `Seviye ${p.level}`));
    const el = h('div', { class: 'tb-versus', 'aria-hidden': 'true' },
      h('div', { class: 'vs-side is-opp' }, theirs.map(face)),
      h('div', { class: 'vs-mid' }, h('b', {}, 'VS'), h('span', {}, view.practice ? 'Antrenman' : `${fmtNum(view.prize)} MC`), view.target ? h('span', {}, `Hedef ${view.target} puan`) : null),
      h('div', { class: 'vs-side is-me' }, ours.map(face)));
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
    ui.unmount();
    S.els = {};
  }

  /** Koltuktaki ikinci satır: bağlantı, eşlik, bot gücü ya da seviye. */
  function seatNote(p, view, side) {
    const four = view.size > 2;
    if (p.left) return 'Ayrıldı, bot';
    if (p.graceUntil && view.status === 'playing') return four ? 'Koptu' : 'Bağlantı koptu';
    if (four && side === 'top') return 'Takım arkadaşın';
    if (p.isBot) return four ? `${TIER_LABEL[p.tier]} bot` : view.practice ? 'Antrenman' : `Çarpan ${fmtX(view.bot.payout)}`;
    return `Seviye ${p.level}`;
  }

  function seatEl(p, view, side) {
    const offline = !p.connected && view.status === 'playing';
    const sub = seatNote(p, view, side);
    return h('div', { class: `seat tb-seat ${ui.isTurn(p, view) ? 'is-turn' : ''} ${offline ? 'is-offline' : ''}`.trim(), data: { uid: p.uid } },
      avatar({ avatar: p.avatar, frame: p.frame, size: 48 }),
      h('div', { class: 'seat-meta' },
        h('span', { class: 'seat-name' }, p.username),
        h('span', { class: `seat-sub ${offline ? 'is-warn' : ''}` }, sub, offline && p.graceUntil ? h('span', { class: 'num', data: { grace: String(p.graceUntil) } }, ` ${Math.max(0, Math.ceil((p.graceUntil - serverNow()) / 1000))} sn`) : null)),
      h('div', { class: 'tb-seat-extra' }, ui.seatExtra(p, view)));
  }

  function paintSeats() {
    const v = S.view; if (!v || !S.mounted) return;
    for (const [side, p] of Object.entries(seatsOf(v))) {
      const wrap = S.els.seats[side]; const el = seatEl(p, v, side); const old = wrap.querySelector('.tb-seat');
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
      replace(pot, h('i', { class: 'tb-potpic', 'aria-hidden': 'true' }), h('span', {}, h('small', {}, v.practice ? 'Antrenman' : v.size > 2 ? 'Kişi başı' : 'Ortada'), h('b', {}, v.practice ? 'Bahissiz' : `${fmtNum(v.prize)} MC`)));
    }
    paintStatus();
    const fill = (box, nodes = []) => { const list = [].concat(nodes).filter(Boolean); replace(box, ...list); box.hidden = !list.length; };
    fill(strip, ui.strip?.(v, ctx));
    fill(dock, ui.dock?.(v, ctx));
    fill(tools, [
      ui.details ? h('button', { class: 'hud-btn', id: 'tbDetails', type: 'button', 'aria-label': ui.detailsTitle, on: { click: openDetails } }, icon('list')) : null,
      v.status === 'finished' && S.resultHidden ? h('button', { class: 'btn btn-gold btn-sm', type: 'button', on: { click: () => { S.resultHidden = false; renderResult(v); paintHud(); } } }, icon('trophy'), 'Sonuç') : null
    ]);
    emoteBtn.disabled = !S.emotes.length;
    if (S.details) replace(S.details.body, ...ui.details(v));
  }

  function paintStatus() {
    const v = S.view; const el = S.els.status;
    if (!v || !el) return;
    const [text, tone] = ui.status(v, ctx);
    if (el.textContent !== text) { el.setAttribute('aria-live', /\d sn$/.test(text) ? 'off' : 'polite'); el.textContent = text; } // geri sayım her saniye okunmasın
    const cls = `tb-status ${tone ? `is-${tone}` : ''}`.trim();
    if (el.className !== cls) el.className = cls;
  }
  function openDetails() {
    const d = openDrawer({ title: ui.detailsTitle, className: 'tb-details', content: h('div', { class: 'tb-details-body' }), onClose: () => { S.details = null; } });
    S.details = { body: d.body.firstElementChild, close: d.close };
    paintHud();
  }

  function playMenu(btn) {
    const v = S.view;
    openMenu(btn, [
      ...commonMenu(game, rules),
      'sep',
      v.status === 'playing' ? { icon: 'flag', label: ui.canAbort(v) ? 'Oyunu iptal et' : 'Pes et', danger: true, onClick: resign } : { icon: 'door-open', label: 'Lobiye dön', onClick: backToLobby }
    ]);
  }

  async function resign() {
    const v = S.view;
    const abort = ui.canAbort(v);
    const mate = v.size > 2 && !seatsOf(v).top.isBot;
    const ok = await confirmDialog({
      title: abort ? 'Oyun iptal edilsin mi?' : 'Pes etmek istiyor musun?',
      body: abort ? 'İlk hamleler yapılmadığı için oyun iptal edilir ve bahisler iade edilir.' : v.practice ? 'Antrenman oyunu biter.'
        : mate ? `${fmtNum(v.bet)} MC bahsini kaybedersin. Yerini bot alır, takım arkadaşın oyuna devam eder.` : `Oyunu ve ${fmtNum(v.bet)} MC bahsini kaybedersin.`,
      confirmText: abort ? 'İptal et' : 'Pes et', danger: !abort
    });
    if (ok) act('resign');
  }

  async function backToLobby() {
    await act('leave', {}, { quiet: true });
    toLobby();
  }

  function toLobby() {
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
    if (!r.ok) toast({ title: r.message, tone: 'info', timeout: 2500 });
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
    const r = v.result;
    const fresh = S.resultId !== v.id;
    const incoming = !!v.rematch && !v.rematch.declined && v.rematch.requested.some((u) => u !== v.you);
    if (fresh) { S.resultId = v.id; S.resultHidden = false; S.incomingSeen = false; }
    if (incoming && !S.incomingSeen) { S.incomingSeen = true; S.resultHidden = false; if (!fresh) sound.play('notify'); }
    if (S.resultHidden) return;
    const outcome = r.aborted ? 'aborted' : r.outcome;
    const old = qs('#tbResult');
    if (old?.dataset.id === v.id) { paintResultActions(old, v); return; }
    const four = v.size > 2;
    const titleText = { win: four ? 'Kazandınız' : 'Kazandın', loss: four ? 'Kaybettiniz' : 'Kaybettin', draw: 'Berabere', aborted: 'Oyun iptal edildi' }[outcome];
    let amount;
    if (v.practice) amount = h('p', { class: 'tb-result-amt' }, 'Antrenman oyunu');
    else if (outcome === 'win') amount = h('p', { class: 'tb-result-amt is-win', data: { value: '0' } }, '+0 MC');
    else if (outcome === 'loss') amount = h('p', { class: 'tb-result-amt is-loss' }, `−${fmtNum(v.bet)} MC`);
    else amount = h('p', { class: 'tb-result-amt' }, 'Bahsin iade edildi');
    const extra = ui.resultExtra(v);
    const score = r.aborted ? null : ui.resultScore?.(v);
    const [ours, theirs] = teamsOf(v);
    const faces = (team, name) => h('span', { class: `tb-result-face ${team.some((p) => p.uid === r.winner) ? 'is-winner' : ''}`.trim() },
      h('span', { class: 'tb-result-pair' }, team.map((p) => avatar({ avatar: p.avatar, frame: p.frame, size: four ? 44 : 52 }))), h('small', {}, name));
    const emblem = { win: 'trophy', loss: 'flag', draw: 'handshake' }[outcome] || 'rotate-ccw';
    const card = h('div', { class: `tb-result-card is-${outcome}${extra?.matches('table') ? ' has-table' : ''}`, role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'tbResultTitle' },
      h('button', { class: 'icon-btn tb-result-x', type: 'button', 'aria-label': 'Sonucu gizle', title: 'Masaya bak', on: { click: () => { S.resultHidden = true; closeResult(); paintHud(); } } }, icon('x')),
      h('span', { class: 'tb-result-ico', 'aria-hidden': 'true' }, icon(emblem)),
      h('p', { class: 'tb-result-reason' }, reasonText(v)),
      h('h2', { class: 'tb-result-title display', id: 'tbResultTitle' }, titleText),
      amount,
      score ? h('div', { class: 'tb-result-score' }, faces(ours, four ? 'Biz' : 'Sen'), h('b', { class: 'num' }, score), faces(theirs, four ? 'Rakipler' : theirs[0].username)) : null,
      h('div', { class: 'tb-result-notes' }),
      extra,
      h('div', { class: 'tb-result-actions' }));
    closeResult();
    const layer = h('div', { class: 'tb-result', id: 'tbResult', data: { id: v.id } }, card);
    S.els.play.append(layer);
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
    const key = JSON.stringify(v.rematch);
    if (buttons.dataset.key === key) return;
    buttons.dataset.key = key;
    const notes = [];
    if (!v.bot && !r.aborted && !r.counted) notes.push('Aynı oyuncularla bugün 5 maçı geçtiğin için bu maç seviyene ve haftalık sıralamaya sayılmadı.');
    replace(buttons);
    const humans = v.players.filter((p) => !p.isBot).length;
    if (v.bot && humans === 1) {
      buttons.append(h('button', { class: 'btn btn-gold', type: 'button', on: { click: (e) => withLoading(e.currentTarget, () => act('bot', { size: v.size, decks: v.decks, target: v.target, bet: v.bet, tier: v.bot.tier, practice: v.practice })) } }, icon('refresh-cw'), 'Tekrar oyna'));
    } else if (v.rematch) {
      const rm = v.rematch;
      const meReq = rm.requested.includes(v.you);
      const oppReq = rm.requested.some((u) => u !== v.you);
      const left = Math.max(0, Math.ceil((rm.until - serverNow()) / 1000));
      const label = rm.declined ? 'Rövanş yok' : meReq ? (humans > 2 ? `Bekleniyor (${rm.requested.length}/${humans})` : 'Yanıt bekleniyor') : oppReq ? 'Rövanşı kabul et' : 'Rövanş iste';
      buttons.append(h('button', { class: `btn ${rm.declined || meReq || left <= 0 ? 'btn-line' : 'btn-gold'} ${oppReq && !meReq ? 'is-calling' : ''}`.trim(), type: 'button', disabled: !!rm.declined || meReq || left <= 0, on: { click: (e) => withLoading(e.currentTarget, () => act('rematch')) } }, icon('swords'), label, !rm.declined && left > 0 ? h('small', { class: 'num tb-rm-left', data: { until: String(rm.until) } }, ` ${left} sn`) : null));
      if (rm.declined && rm.declined !== v.you) notes.push(rm.declined === 'system' ? 'Rövanş başlatılamadı.' : `${v.players.find((p) => p.uid === rm.declined).username} masadan ayrıldı.`);
    }
    buttons.append(h('button', { class: 'btn btn-line', type: 'button', on: { click: (e) => withLoading(e.currentTarget, backToLobby) } }, icon('door-open'), 'Lobiye dön'));
    replace(layer.querySelector('.tb-result-notes'), ...notes.map((n) => h('p', { class: 'faint small' }, n)));
  }

  /* ------------------------------ Görünüm yönlendirme ------------------------------ */
  function applyView(view) {
    const cur = S.view;
    if (cur?.id === view.id && view.seq < cur.seq) return;
    if (view.status === 'cancelled') {
      S.view = null;
      setInGame(false);
      closeResult();
      if (CANCEL_TEXT[view.cancelReason]) toast({ title: 'Oda kapandı', body: CANCEL_TEXT[view.cancelReason], tone: 'info' });
      renderLobby();
      refreshLobby();
      return;
    }
    const prev = cur?.id === view.id ? cur : null; // aynı masanın önceki hâli
    S.view = view;
    setInGame(view.status === 'playing');
    if (view.status === 'waiting') {
      if (prev?.status !== 'waiting') renderRoom(view); else paintRoom(view);
      if (prev && (view.players.length > prev.players.length || (view.swap?.to === view.you && !prev.swap))) sound.play('notify');
      return;
    }
    if (cur && cur.size !== view.size) unmountPlay();
    if (!S.mounted) mountPlay();
    if (!prev || prev.status === 'waiting') versus(view);
    if (cur && (!prev || prev.status === 'waiting')) { sound.play('notify'); closeResult(); }
    ui.update(view, ctx, prev);
    paintSeats();
    paintHud();
    if (view.status === 'finished') showResult(view, prev?.status === 'playing'); else closeResult();
  }

  /** Oyun az önce bittiyse sonuç kartı, son hamlenin animasyonu görülsün diye kısa süre bekler. */
  function showResult(view, live) {
    if (S.resultFor !== view.id) {
      S.resultFor = view.id;
      S.resultAt = performance.now() + (live && !prefersReducedMotion() ? ui.resultDelay(view) : 0);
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
      if (!S.hello) { S.helloError = new Error(r.message); if (!S.view) paintRooms(); }
      helloTimer = setTimeout(hello, Math.min(20000, 2000 * 2 ** helloTry));
      helloTry = Math.min(4, helloTry + 1);
      return;
    }
    helloTry = 0;
    S.helloError = null;
    S.hello = true;
    S.linked = true;
    S.lobby = r.lobby;
    S.live = r.live;
    S.emotes = r.emotes;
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

  function handleParams() {
    // Davet ya da masa bağlantısı, soket hazır olmadan harcanmasın: hazır olunca hello() yeniden çağırır
    if (!S.pendingParams || !S.linked) return;
    const p = params();
    const join = p.get('join');
    const create = p.get('create');
    if (!join && !create) { S.pendingParams = false; return; }
    if (!loggedIn()) return; // giriş yapınca tekrar denenir
    S.pendingParams = false;
    for (const k of ['join', 'create', 'bet', 'invite', 'target']) setParam(k, null);
    if (S.view && S.view.status !== 'finished') { toast({ title: 'Önce süren oyununu bitir.', tone: 'info' }); return; }
    if (join) joinByCode(join);
    else if (create === 'private') {
      S.mode = 'private';
      S.shape = { target: p.get('target') };
      S.bet = clampBet(p.get('bet'));
      createTable('private', p.get('invite') || '');
    }
  }

  function wire() {
    onStatus((s) => { if (s === 'online') hello(); else S.linked = false; });
    onSocket(`${game}:table`, applyView);
    onSocket(`${game}:lobby`, (d) => { S.lobby = d.tables; S.live = d.live; if (!S.view) paintRooms(); });
    onSocket(`${game}:emote`, (d) => { showBubble(d.from, d.text); if (d.from !== state.profile?.uid) sound.play('notify'); });
    onSocket(`${game}:notice`, (d) => toast({ title: d.text, tone: d.tone === 'warn' ? 'error' : 'info' }));
    // Oyun sürerken masadan ayrılan ya da düşen oyuncu: yerini bot aldı, lobiye dönülür
    onSocket(`${game}:out`, (d) => { toast({ title: d.text, tone: 'error', timeout: 7000 }); toLobby(); });
    on('config', () => { if (S.view) paintHud(); else { paintSetup(); paintRooms(); } });
    // Form yalnızca seviye ya da oturum değişince yeniden kurulur; yazarken odak kaybolmaz
    const refreshSetup = () => {
      if (S.view || !cfg()) return;
      if (S.setupKey !== `${loggedIn()}|${myLevel()}`) paintSetup(); else paintPrize();
    };
    on('profile', () => { refreshSetup(); if (!S.view) paintRecord(); });
    on('progress', refreshSetup);
    on('balance', () => { if (!S.view) paintPrize(); });
    window.addEventListener('beforeunload', (e) => { if (S.view && S.view.status === 'playing' && !S.view.practice) { e.preventDefault(); e.returnValue = ''; } });
    // geri sayım etiketleri (bağlantı koptu / kadro / yer değiştirme / rövanş)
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
    await initGame({ page: game, rules, onReady: () => { if (!S.view) renderLobby(); handleParams(); } });
  }

  return { start };
}
