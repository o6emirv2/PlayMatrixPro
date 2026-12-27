'use strict';
/**
 * Sistem ayarları: Firestore `config/system` belgesinde tutulur, bellekte önbelleklenir.
 * Admin paneli bu servis üzerinden günceller; her alan sınırlandırılarak (clamp) doğrulanır.
 */
const { EventEmitter } = require('events');
const fb = require('../config/firebase');
const { fail } = require('../lib/errors');
const { TARGET: PISTI_TARGET } = require('../games/pisti/engine');
const { LIMITS: BJ_LIMITS, SIDES: BJ_SIDES } = require('../games/blackjack/engine');

const BOT_LEVELS = ['easy', 'medium', 'hard', 'expert'];
const MAX_CRASH_MULTIPLIER = 100; // gereksinim: crash çarpanı en fazla 100x
const BOT_MODES = ['level', 'choice', 'fixed'];
const BOT_LABELS = { easy: 'Kolay', medium: 'Orta', hard: 'Zor', expert: 'Usta' };
const THEMES = ['cuha', 'gece', 'bordo', 'obsidyen'];
/** Oyunlar, ana sayfadaki varsayılan sıralarıyla. */
const GAMES = ['blackjack', 'crash', 'chess', 'pisti'];
/** Üç oyunlu sürümün hazır ana sayfa ayarları: yönetici değiştirmediyse yenileri kullanılır. */
const FORMER_HOME = {
  heroTitle: 'Üç masa, tek hesap.',
  heroText: 'Crash\'te zamanlamanı, satrançta hamleni, piştide hafızanı konuştur. Gerçek para yok; sadece MC ve rekabet var.',
  gameOrder: ['crash', 'chess', 'pisti']
};

const DEFAULTS = Object.freeze({
  maintenance: {
    site: false,
    message: 'Kısa bir bakım çalışması yapıyoruz. Birazdan tekrar buradayız.',
    games: { blackjack: false, crash: false, chess: false, pisti: false }
  },
  theme: { default: 'cuha', allowUserChoice: true },
  home: {
    announcement: { enabled: false, text: '', link: '', tone: 'info' },
    heroTitle: 'Dört masa, tek hesap.',
    heroText: 'Canlı krupiyeli BlackJack\'te kararını, Crash\'te zamanlamanı, satrançta hamleni, piştide hafızanı konuştur. Gerçek para yok; sadece MC ve rekabet var.',
    gameBadges: { blackjack: 'Yeni', crash: 'Canlı', chess: '', pisti: '' },
    gameOrder: GAMES,
    contact: {
      email: 'playmatrixdestek@gmail.com',
      telegram: 'https://t.me/playmatrixresmi',
      instagram: 'https://www.instagram.com/playmatrix_games',
      tiktok: 'https://www.tiktok.com/@playmatrixresmi'
    }
  },
  rewards: {
    signup: 1000,
    emailVerify: 2500,
    weekly: { enabled: true, prizes: [2500, 1500, 500], minWager: 1000 }
  },
  wheel: {
    enabled: true,
    requireVerified: true,
    segments: [
      { amount: 100, weight: 30 },
      { amount: 250, weight: 25 },
      { amount: 500, weight: 18 },
      { amount: 750, weight: 10 },
      { amount: 1000, weight: 8 },
      { amount: 1500, weight: 5 },
      { amount: 2500, weight: 3 },
      { amount: 5000, weight: 1 }
    ]
  },
  promo: { requireVerified: true },
  levels: { base: 4000, growth: 7, maxLevel: 100 },
  games: {
    blackjack: {
      enabled: true,
      minBet: BJ_LIMITS.main[0],
      maxBet: BJ_LIMITS.main[1],
      sideBetsEnabled: true,
      sideMax: Object.fromEntries(BJ_SIDES.map((k) => [k, BJ_LIMITS[k][1]])),
      betSec: 15,
      decideSec: 10
    },
    crash: {
      enabled: true,
      minBet: 10,
      maxBet: 5000,
      maxMultiplier: 100,
      countdownSec: 7,
      mode: 'edge',
      houseEdge: 4,
      speed: 1,
      maxWinPerBet: 500000,
      riskTable: [
        { min: 1.0, max: 1.0, weight: 4 },
        { min: 1.01, max: 1.49, weight: 30 },
        { min: 1.5, max: 1.99, weight: 20 },
        { min: 2.0, max: 2.99, weight: 16 },
        { min: 3.0, max: 4.99, weight: 12 },
        { min: 5.0, max: 9.99, weight: 9 },
        { min: 10.0, max: 24.99, weight: 5 },
        { min: 25.0, max: 49.99, weight: 2.4 },
        { min: 50.0, max: 99.99, weight: 1.2 },
        { min: 100, max: 100, weight: 0.4 }
      ],
      queue: []
    },
    chess: {
      enabled: true,
      minBet: 500,
      maxBet: 5000,
      rakePct: 0,
      clockMin: 10,
      incrementSec: 0,
      botEnabled: true,
      botPracticeEnabled: true,
      bot: {
        mode: 'level',
        defaultLevel: 'medium',
        allowedLevels: ['easy', 'medium', 'hard', 'expert'],
        allowHarder: true,
        smooth: true,
        levelThresholds: { medium: 10, hard: 25, expert: 45 },
        payouts: { easy: 1.5, medium: 1.75, hard: 2, expert: 2.4 },
        levels: {
          easy: { depth: 1, blunderPct: 35, thinkMs: 900 },
          medium: { depth: 2, blunderPct: 12, thinkMs: 1200 },
          hard: { depth: 3, blunderPct: 4, thinkMs: 1500 },
          expert: { depth: 4, blunderPct: 0, thinkMs: 2000 }
        }
      }
    },
    pisti: {
      enabled: true,
      minBet: 500,
      maxBet: 5000,
      rakePct: 0,
      turnSec: 20,
      fourPlayerEnabled: true,
      doubleDeckEnabled: true,
      botEnabled: true,
      botPracticeEnabled: true,
      bot: {
        mode: 'level',
        defaultLevel: 'medium',
        allowedLevels: ['easy', 'medium', 'hard', 'expert'],
        allowHarder: true,
        smooth: true,
        levelThresholds: { medium: 10, hard: 25, expert: 45 },
        payouts: { easy: 1.5, medium: 1.7, hard: 1.85, expert: 2 },
        levels: {
          easy: { mistakePct: 45, memoryPct: 0, thinkMs: 1100 },
          medium: { mistakePct: 20, memoryPct: 50, thinkMs: 1000 },
          hard: { mistakePct: 7, memoryPct: 90, thinkMs: 900 },
          expert: { mistakePct: 0, memoryPct: 100, thinkMs: 800 }
        }
      }
    }
  },
  chat: {
    enabled: true,
    requireVerified: false,
    slowModeSec: 3,
    maxLength: 280,
    allowLinks: false,
    bannedWords: [],
    retentionDays: 7,
    dmFriendsOnly: true,
    dmRetentionDays: 30
  },
  security: { maxSignupsPerIp: 3 }
});

const clone = (v) => structuredClone(v);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

function deepMerge(base, patch) {
  if (!isObj(patch)) return clone(base);
  const out = clone(base);
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (isObj(v) && isObj(out[k])) out[k] = deepMerge(out[k], v);
    else if (v !== undefined) out[k] = clone(v);
  }
  return out;
}

const clampInt = (v, min, max, d) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const clampNum = (v, min, max, d, dec = 2) => { const n = Number(v); if (!Number.isFinite(n)) return d; const f = 10 ** dec; return Math.round(Math.min(max, Math.max(min, n)) * f) / f; };
const text = (v, max, d = '') => (typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max) : d);
const bool = (v, d) => (typeof v === 'boolean' ? v : d);
/** "t.me/playmatrix" gibi yazılan adresin başına https:// ekler. */
const withScheme = (t) => (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#].*)?$/i.test(t) ? `https://${t}` : t);
const url = (v, d = '') => { const t = withScheme(text(v, 300, d)); return !t || /^https:\/\/[^\s<>"']+$/i.test(t) || /^mailto:[^\s<>"']+$/i.test(t) ? t : d; };
/** Dış bağlantı ya da site içi yol (ör. /games/crash/). */
const isPath = (t) => /^\/(?!\/)[\w\-./?=&#%]*$/.test(t);
const link = (v) => { const t = text(v, 300); return isPath(t) ? t : url(t); };

function sanitizeBot(input, defaults, kind) {
  const b = isObj(input) ? input : {};
  const allowed = Array.isArray(b.allowedLevels) ? b.allowedLevels.filter((l) => BOT_LEVELS.includes(l)) : defaults.allowedLevels;
  const t = isObj(b.levelThresholds) ? b.levelThresholds : {};
  const medium = clampInt(t.medium, 2, 999, defaults.levelThresholds.medium);
  const hard = clampInt(t.hard, medium + 1, 999, Math.max(medium + 1, defaults.levelThresholds.hard));
  const expert = clampInt(t.expert, hard + 1, 1000, Math.max(hard + 1, defaults.levelThresholds.expert));
  const out = {
    mode: BOT_MODES.includes(b.mode) ? b.mode : defaults.mode,
    defaultLevel: BOT_LEVELS.includes(b.defaultLevel) ? b.defaultLevel : defaults.defaultLevel,
    allowedLevels: allowed.length ? BOT_LEVELS.filter((l) => allowed.includes(l)) : [defaults.defaultLevel],
    allowHarder: bool(b.allowHarder, defaults.allowHarder),
    smooth: bool(b.smooth, defaults.smooth),
    levelThresholds: { medium, hard, expert },
    payouts: {},
    levels: {}
  };
  if (!out.allowedLevels.includes(out.defaultLevel)) out.allowedLevels = BOT_LEVELS.filter((l) => l === out.defaultLevel || out.allowedLevels.includes(l));
  for (const level of BOT_LEVELS) {
    const src = isObj(b.levels?.[level]) ? b.levels[level] : {};
    const d = defaults.levels[level];
    out.levels[level] = kind === 'chess'
      ? { depth: clampInt(src.depth, 1, 5, d.depth), blunderPct: clampInt(src.blunderPct, 0, 90, d.blunderPct), thinkMs: clampInt(src.thinkMs, 300, 6000, d.thinkMs) }
      : { mistakePct: clampInt(src.mistakePct, 0, 90, d.mistakePct), memoryPct: clampInt(src.memoryPct, 0, 100, d.memoryPct), thinkMs: clampInt(src.thinkMs, 300, 5000, d.thinkMs) };
    out.payouts[level] = clampNum(b.payouts?.[level], 1, 5, defaults.payouts[level]);
  }
  return out;
}

/**
 * Bahis limitleri. Proje gereksinimi olan mutlak sınırlar (BlackJack 20–100.000, Crash 10–5.000,
 * Satranç/Pişti 500–5.000) admin panelinden daraltılabilir ama aşılamaz.
 */
const BET_BOUNDS = { blackjack: BJ_LIMITS.main, crash: [10, 5000], chess: [500, 5000], pisti: [500, 5000] };
function sanitizeBets(src, d, game) {
  const [lo, hi] = BET_BOUNDS[game];
  const minBet = clampInt(src.minBet, lo, hi, d.minBet);
  const maxBet = Math.max(minBet, clampInt(src.maxBet, lo, hi, d.maxBet));
  return { minBet, maxBet };
}

function sanitizeRiskTable(rows, maxMultiplier, fallback) {
  if (!Array.isArray(rows)) return clone(fallback);
  const clean = rows.slice(0, 30).map((r) => {
    const min = clampNum(r?.min, 1, maxMultiplier, 1);
    const max = clampNum(r?.max, min, maxMultiplier, min);
    const weight = clampNum(r?.weight, 0, 100000, 0, 3);
    return { min, max, weight };
  }).filter((r) => r.weight > 0);
  return clean.length ? clean.sort((a, b) => a.min - b.min) : clone(fallback);
}

function sanitize(input) {
  const c = deepMerge(DEFAULTS, input);
  const D = DEFAULTS;
  for (const [k, former] of Object.entries(FORMER_HOME)) if (String(c.home[k]) === String(former)) c.home[k] = D.home[k];
  const out = {};
  out.maintenance = {
    site: bool(c.maintenance.site, false),
    message: text(c.maintenance.message, 300, D.maintenance.message) || D.maintenance.message,
    games: Object.fromEntries(GAMES.map((g) => [g, bool(c.maintenance.games?.[g], false)]))
  };
  out.theme = { default: THEMES.includes(c.theme.default) ? c.theme.default : 'cuha', allowUserChoice: bool(c.theme.allowUserChoice, true) };
  const order = Array.isArray(c.home.gameOrder) ? c.home.gameOrder.filter((g) => GAMES.includes(g)) : [];
  out.home = {
    announcement: {
      enabled: bool(c.home.announcement?.enabled, false),
      text: text(c.home.announcement?.text, 220),
      link: link(c.home.announcement?.link),
      tone: ['info', 'gold', 'danger'].includes(c.home.announcement?.tone) ? c.home.announcement.tone : 'info'
    },
    heroTitle: text(c.home.heroTitle, 80, D.home.heroTitle) || D.home.heroTitle,
    heroText: text(c.home.heroText, 260, D.home.heroText) || D.home.heroText,
    gameBadges: Object.fromEntries(GAMES.map((g) => [g, text(c.home.gameBadges?.[g], 16)])),
    gameOrder: [...new Set([...order, ...GAMES])],
    contact: {
      email: text(c.home.contact?.email, 120, D.home.contact.email),
      telegram: url(c.home.contact?.telegram, ''),
      instagram: url(c.home.contact?.instagram, ''),
      tiktok: url(c.home.contact?.tiktok, '')
    }
  };
  const prizes = Array.isArray(c.rewards.weekly?.prizes) ? c.rewards.weekly.prizes : D.rewards.weekly.prizes;
  out.rewards = {
    signup: clampInt(c.rewards.signup, 0, 1_000_000, D.rewards.signup),
    emailVerify: clampInt(c.rewards.emailVerify, 0, 1_000_000, D.rewards.emailVerify),
    weekly: {
      enabled: bool(c.rewards.weekly?.enabled, true),
      prizes: [0, 1, 2].map((i) => clampInt(prizes[i], 0, 10_000_000, D.rewards.weekly.prizes[i])),
      minWager: clampInt(c.rewards.weekly?.minWager, 0, 100_000_000, D.rewards.weekly.minWager)
    }
  };
  const segs = Array.isArray(c.wheel.segments) ? c.wheel.segments.slice(0, 12).map((s) => ({ amount: clampInt(s?.amount, 1, 10_000_000, 100), weight: clampNum(s?.weight, 0, 100000, 1, 3) })).filter((s) => s.weight > 0) : [];
  out.wheel = {
    enabled: bool(c.wheel.enabled, true),
    requireVerified: bool(c.wheel.requireVerified, true),
    segments: segs.length >= 4 ? segs : clone(D.wheel.segments)
  };
  out.promo = { requireVerified: bool(c.promo.requireVerified, true) };
  out.levels = {
    base: clampInt(c.levels.base, 1000, 1_000_000, D.levels.base),
    growth: clampNum(c.levels.growth, 0, 50, D.levels.growth, 2),
    maxLevel: clampInt(c.levels.maxLevel, 10, 500, D.levels.maxLevel)
  };
  const bj = c.games.blackjack;
  const cr = c.games.crash;
  const maxMultiplier = clampNum(cr.maxMultiplier, 2, MAX_CRASH_MULTIPLIER, D.games.crash.maxMultiplier);
  // 5.2.0 bütün yan bahisler için tek sınır tutardı: o sürümden kalan kaydın limitleri yenileriyle değişir
  const bjLimits = isObj(bj.sideMax) ? bj : D.games.blackjack;
  out.games = {
    blackjack: {
      enabled: bool(bj.enabled, true),
      ...sanitizeBets(bjLimits, D.games.blackjack, 'blackjack'),
      sideBetsEnabled: bool(bj.sideBetsEnabled, true),
      sideMax: Object.fromEntries(BJ_SIDES.map((k) => [k, clampInt(bjLimits.sideMax[k], ...BJ_LIMITS[k], BJ_LIMITS[k][1])])),
      betSec: clampInt(bj.betSec, 8, 30, D.games.blackjack.betSec),
      decideSec: clampInt(bj.decideSec, 6, 25, D.games.blackjack.decideSec)
    },
    crash: {
      enabled: bool(cr.enabled, true),
      ...sanitizeBets(cr, D.games.crash, 'crash'),
      maxMultiplier,
      countdownSec: clampInt(cr.countdownSec, 4, 30, D.games.crash.countdownSec),
      mode: ['edge', 'table'].includes(cr.mode) ? cr.mode : 'edge',
      houseEdge: clampNum(cr.houseEdge, 0, 30, D.games.crash.houseEdge),
      speed: clampNum(cr.speed, 0.5, 3, 1),
      maxWinPerBet: clampInt(cr.maxWinPerBet, 100, 1_000_000_000, D.games.crash.maxWinPerBet),
      riskTable: sanitizeRiskTable(cr.riskTable, maxMultiplier, D.games.crash.riskTable),
      queue: Array.isArray(cr.queue) ? cr.queue.slice(0, 50).map((v) => clampNum(v, 1, maxMultiplier, 1)) : []
    }
  };
  for (const g of ['chess', 'pisti']) {
    const src = c.games[g];
    const d = D.games[g];
    const base = {
      enabled: bool(src.enabled, true),
      ...sanitizeBets(src, d, g),
      rakePct: clampNum(src.rakePct, 0, 25, d.rakePct),
      botEnabled: bool(src.botEnabled, true),
      botPracticeEnabled: bool(src.botPracticeEnabled, true),
      bot: sanitizeBot(src.bot, d.bot, g)
    };
    if (g === 'chess') { base.clockMin = clampInt(src.clockMin, 1, 60, d.clockMin); base.incrementSec = clampInt(src.incrementSec, 0, 60, d.incrementSec); }
    else { base.turnSec = clampInt(src.turnSec, 8, 90, d.turnSec); base.fourPlayerEnabled = bool(src.fourPlayerEnabled, true); base.doubleDeckEnabled = bool(src.doubleDeckEnabled, true); }
    out.games[g] = base;
  }
  const words = Array.isArray(c.chat.bannedWords) ? c.chat.bannedWords.map((w) => text(w, 40)).filter(Boolean).slice(0, 500) : [];
  out.chat = {
    enabled: bool(c.chat.enabled, true),
    requireVerified: bool(c.chat.requireVerified, false),
    slowModeSec: clampInt(c.chat.slowModeSec, 0, 120, D.chat.slowModeSec),
    maxLength: clampInt(c.chat.maxLength, 40, 500, D.chat.maxLength),
    allowLinks: bool(c.chat.allowLinks, false),
    bannedWords: [...new Set(words)],
    retentionDays: clampInt(c.chat.retentionDays, 1, 90, D.chat.retentionDays),
    dmFriendsOnly: bool(c.chat.dmFriendsOnly, true),
    dmRetentionDays: clampInt(c.chat.dmRetentionDays, 1, 365, D.chat.dmRetentionDays)
  };
  out.security = { maxSignupsPerIp: clampInt(c.security.maxSignupsPerIp, 1, 100, D.security.maxSignupsPerIp) };
  return out;
}

/**
 * Yönetici kaydından önce: temizleme sırasında sessizce değişecek ya da düşecek değerleri açıkça söyler.
 * Sorun yoksa boş metin döner. next: güncel ayarlarla birleştirilmiş taslak.
 */
function explain(patch, current) {
  const next = deepMerge(current, patch);
  const home = patch.home || {};
  if (home.announcement) {
    const a = next.home.announcement;
    if (a.enabled && !text(a.text, 220)) return 'Duyuru çubuğu açık ama metni boş. Metin yaz ya da çubuğu kapat.';
    if (text(a.link, 300) && !link(a.link)) return 'Duyuru bağlantısı https:// ile ya da site içi bir yolla (ör. /games/crash/) başlamalı.';
  }
  if (home.contact) for (const [key, name] of [['telegram', 'Telegram'], ['instagram', 'Instagram'], ['tiktok', 'TikTok']]) if (text(next.home.contact[key], 300) && !url(next.home.contact[key])) return `${name} bağlantısı geçersiz. https:// ile başlayan tam adresi yaz.`;
  if (home.contact && text(next.home.contact.email, 120) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(next.home.contact.email, 120))) return 'İletişim e-postası geçersiz.';
  if (patch.wheel?.segments) {
    const ok = (Array.isArray(next.wheel.segments) ? next.wheel.segments : []).filter((s) => Number(s?.amount) >= 1 && Number(s?.weight) > 0).length;
    if (ok < 4) return "Çarkta ödülü ve ağırlığı 0'dan büyük en az 4 dilim olmalı.";
  }
  const crash = patch.games?.crash;
  if (crash?.riskTable && !(Array.isArray(crash.riskTable) && crash.riskTable.some((r) => Number(r?.weight) > 0))) return "Risk tablosunda ağırlığı 0'dan büyük en az bir satır olmalı.";
  if (crash?.riskTable?.some?.((r) => Number(r?.max) < Number(r?.min))) return 'Risk tablosunda "en çok" değeri "en az" değerinden küçük olamaz.';
  for (const g of GAMES) if ((patch.games?.[g]?.minBet !== undefined || patch.games?.[g]?.maxBet !== undefined) && Number(next.games[g].minBet) > Number(next.games[g].maxBet)) return 'En düşük bahis, en yüksek bahisten büyük olamaz.';
  return '';
}

class ConfigService extends EventEmitter {
  constructor() { super(); this.current = sanitize({}); this.loaded = false; this.chain = Promise.resolve(); }

  /** Kayıtlı ayarları okur. Okunamazsa hata fırlatır; varsayılanlar kayıtlı ayarların üzerine yazılmasın diye o sırada kayıt da kapalıdır. */
  async load() {
    const saved = (await this.doc().get()).data();
    const previous = this.current;
    if (saved) this.current = sanitize(saved.data);
    this.loaded = true;
    if (saved) this.emit('change', this.current, previous); // daha önce bağlanan istemciler varsayılanlarla kalmasın
  }

  doc() { return fb.get().db.collection('config').doc('system'); }

  /** Veri deposu bağlı ve kayıtlı ayarlar okundu mu? Değilse API "hazırlanıyor" yanıtı verir. */
  get ready() { return this.loaded && fb.dbReady(); }

  get() { return this.current; }

  /**
   * patch: kısmi ayar nesnesi ya da (güncel ayarlar) => patch fonksiyonu; null dönerse yazılmaz.
   * Diziler bütün olarak değiştirilir. Güncellemeler sıraya alınır: aynı anda gelen iki kayıt
   * (ör. yönetici kaydı ile Crash kuyruğunun ilerlemesi) birbirini ezmez.
   */
  update(patch, actor = {}) {
    const run = this.chain.then(() => this.apply(patch, actor));
    this.chain = run.catch(() => null);
    return run;
  }

  async apply(input, actor) {
    if (!this.ready) throw fail(503, 'SERVICE_UNAVAILABLE');
    const patch = typeof input === 'function' ? input(this.current) : input;
    if (!patch) return this.current;
    const next = sanitize(deepMerge(this.current, patch));
    await this.doc().set({ data: next, updatedAt: Date.now(), updatedBy: actor.uid || 'system' });
    const previous = this.current;
    this.current = next;
    this.emit('change', next, previous);
    return next;
  }

  /** İstemcilere gönderilebilecek, gizli olmayan alt küme. */
  publicView() {
    const c = this.current;
    const botView = (g) => ({
      enabled: c.games[g].botEnabled,
      practice: c.games[g].botPracticeEnabled,
      mode: c.games[g].bot.mode,
      defaultLevel: c.games[g].bot.defaultLevel,
      allowedLevels: c.games[g].bot.allowedLevels,
      allowHarder: c.games[g].bot.allowHarder,
      levelThresholds: c.games[g].bot.levelThresholds,
      payouts: c.games[g].bot.payouts
    });
    return {
      maintenance: c.maintenance,
      theme: c.theme,
      home: c.home,
      rewards: { signup: c.rewards.signup, emailVerify: c.rewards.emailVerify, weekly: c.rewards.weekly },
      wheel: { enabled: c.wheel.enabled, requireVerified: c.wheel.requireVerified, segments: c.wheel.segments.map((s) => ({ amount: s.amount })) },
      promo: c.promo,
      levels: c.levels,
      games: {
        blackjack: { enabled: c.games.blackjack.enabled, minBet: c.games.blackjack.minBet, maxBet: c.games.blackjack.maxBet },
        crash: { enabled: c.games.crash.enabled, minBet: c.games.crash.minBet, maxBet: c.games.crash.maxBet, maxMultiplier: c.games.crash.maxMultiplier, countdownSec: c.games.crash.countdownSec, maxWinPerBet: c.games.crash.maxWinPerBet },
        chess: { enabled: c.games.chess.enabled, minBet: c.games.chess.minBet, maxBet: c.games.chess.maxBet, rakePct: c.games.chess.rakePct, clockMin: c.games.chess.clockMin, incrementSec: c.games.chess.incrementSec, bot: botView('chess') },
        pisti: { enabled: c.games.pisti.enabled, minBet: c.games.pisti.minBet, maxBet: c.games.pisti.maxBet, rakePct: c.games.pisti.rakePct, turnSec: c.games.pisti.turnSec, fourPlayerEnabled: c.games.pisti.fourPlayerEnabled, doubleDeckEnabled: c.games.pisti.doubleDeckEnabled, target: PISTI_TARGET, bot: botView('pisti') }
      },
      chat: { enabled: c.chat.enabled, requireVerified: c.chat.requireVerified, slowModeSec: c.chat.slowModeSec, maxLength: c.chat.maxLength, dmFriendsOnly: c.chat.dmFriendsOnly, retentionDays: c.chat.retentionDays, dmRetentionDays: c.chat.dmRetentionDays }
    };
  }

  /**
   * Bota karşı oyunun zorluğunu belirler.
   *   mode 'level'  : oyuncunun seviyesi kademeyi belirler (Kolay → Orta → Zor → Usta). "smooth" açıksa
   *                   iki eşik arasındaki her seviyede parametreler kademeli olarak sertleşir. allowHarder açıksa
   *                   oyuncu kendi kademesinden daha zor bir botu seçebilir, daha kolayını seçemez.
   *   mode 'choice' : oyuncu izin verilen kademelerden seçer.
   *   mode 'fixed'  : herkes varsayılan kademeye karşı oynar.
   * Antrenman (bahissiz) oyunlarda oyuncu izin verilen her kademeyi seçebilir.
   * Dönüş: { tier, label, params, payout }
   */
  resolveBot(game, { requested = '', playerLevel = 1, practice = false } = {}) {
    const bot = this.current.games[game].bot;
    const pack = (tier, params = bot.levels[tier]) => ({ tier, label: BOT_LABELS[tier], params: { ...params }, payout: practice ? 0 : bot.payouts[tier] });
    const allowed = bot.allowedLevels;
    if (practice) return pack(allowed.includes(requested) ? requested : (allowed.includes(bot.defaultLevel) ? bot.defaultLevel : allowed[0]));
    if (bot.mode === 'fixed') return pack(bot.defaultLevel);
    if (bot.mode === 'choice') return pack(allowed.includes(requested) ? requested : bot.defaultLevel);
    const base = this.tierForLevel(game, playerLevel);
    const baseIdx = BOT_LEVELS.indexOf(base);
    if (bot.allowHarder && allowed.includes(requested) && BOT_LEVELS.indexOf(requested) > baseIdx) return pack(requested);
    if (!bot.smooth || base === 'expert') return pack(base);
    // kademe içi yumuşak geçiş
    const t = bot.levelThresholds;
    const starts = { easy: 1, medium: t.medium, hard: t.hard, expert: t.expert };
    const next = BOT_LEVELS[baseIdx + 1];
    const span = Math.max(1, starts[next] - starts[base]);
    const f = Math.min(1, Math.max(0, (playerLevel - starts[base]) / span));
    const a = bot.levels[base]; const b = bot.levels[next];
    const lerp = (x, y) => Math.round(x + (y - x) * f);
    const params = game === 'chess'
      ? { depth: a.depth, nextDepth: b.depth, deeperPct: Math.round(f * 100), blunderPct: lerp(a.blunderPct, b.blunderPct), thinkMs: lerp(a.thinkMs, b.thinkMs) }
      : { mistakePct: lerp(a.mistakePct, b.mistakePct), memoryPct: lerp(a.memoryPct, b.memoryPct), thinkMs: lerp(a.thinkMs, b.thinkMs) };
    return pack(base, params);
  }

  tierForLevel(game, playerLevel = 1) {
    const t = this.current.games[game].bot.levelThresholds;
    if (playerLevel >= t.expert) return 'expert';
    if (playerLevel >= t.hard) return 'hard';
    if (playerLevel >= t.medium) return 'medium';
    return 'easy';
  }
}

const configService = new ConfigService();
module.exports = { configService, DEFAULTS, explain, BOT_LEVELS, THEMES };
