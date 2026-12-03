'use strict';
/**
 * Seviye sistemi (XP yok): seviye yalnızca oyunlarda harcanan (sonuçlanan bahis) MC'den hesaplanır.
 * Seviye 1'de her 1.000 MC barı %25 ilerletir (base=4.000). Her seviyede gereken miktar growth% artar.
 */
const { configService } = require('./configService');

const TIERS = Object.freeze([
  { from: 1, name: 'Bronz', key: 'bronze' },
  { from: 10, name: 'Gümüş', key: 'silver' },
  { from: 25, name: 'Altın', key: 'gold' },
  { from: 45, name: 'Platin', key: 'platinum' },
  { from: 65, name: 'Elmas', key: 'diamond' },
  { from: 85, name: 'Kraliyet', key: 'royal' }
]);

let cacheKey = '';
let curve = null;

function buildCurve({ base, growth, maxLevel }) {
  const req = [0];
  const threshold = [0, 0];
  for (let level = 1; level <= maxLevel; level += 1) {
    const raw = base * Math.pow(1 + growth / 100, level - 1);
    req[level] = level >= maxLevel ? 0 : Math.max(100, Math.round(raw / 100) * 100);
    if (level < maxLevel) threshold[level + 1] = threshold[level] + req[level];
  }
  return { req, threshold, maxLevel, base, growth };
}

function getCurve() {
  const cfg = configService.get().levels;
  const key = `${cfg.base}|${cfg.growth}|${cfg.maxLevel}`;
  if (key !== cacheKey) { curve = buildCurve(cfg); cacheKey = key; }
  return curve;
}

function tierFor(level) {
  let tier = TIERS[0];
  for (const t of TIERS) if (level >= t.from) tier = t;
  return tier;
}

function levelFromWagered(totalWagered = 0) {
  const c = getCurve();
  const total = Math.max(0, Math.trunc(Number(totalWagered) || 0));
  let lo = 1; let hi = c.maxLevel;
  while (lo < hi) { // ikili arama: threshold[level] <= total olan en büyük seviye
    const mid = Math.ceil((lo + hi) / 2);
    if (c.threshold[mid] <= total) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** İstemciye gönderilen seviye özeti. */
function progressOf(totalWagered = 0) {
  const c = getCurve();
  const total = Math.max(0, Math.trunc(Number(totalWagered) || 0));
  const level = levelFromWagered(total);
  const isMax = level >= c.maxLevel;
  const need = isMax ? 0 : c.req[level];
  const into = isMax ? 0 : total - c.threshold[level];
  const pct = isMax ? 100 : Math.min(100, Math.floor((into / need) * 10000) / 100);
  const tier = tierFor(level);
  return {
    level,
    maxLevel: c.maxLevel,
    isMax,
    progressPct: pct,
    spentInLevel: into,
    requiredForNext: need,
    remainingForNext: isMax ? 0 : Math.max(0, need - into),
    perThousandPct: isMax ? 0 : Math.round((1000 / need) * 10000) / 100,
    tier: tier.name,
    tierKey: tier.key
  };
}

/** Admin "seviyeyi ayarla" için: hedef seviyenin başlangıç eşiği. */
function wageredForLevel(level) {
  const c = getCurve();
  const l = Math.min(c.maxLevel, Math.max(1, Math.trunc(level)));
  return c.threshold[l];
}

function previewTable(limit = 100) {
  const c = getCurve();
  const rows = [];
  for (let level = 1; level <= Math.min(limit, c.maxLevel); level += 1) {
    rows.push({ level, required: c.req[level], threshold: c.threshold[level], perThousandPct: c.req[level] ? Math.round((1000 / c.req[level]) * 10000) / 100 : 0, tier: tierFor(level).name });
  }
  return rows;
}

module.exports = { levelFromWagered, progressOf, wageredForLevel, previewTable, tierFor, TIERS };
