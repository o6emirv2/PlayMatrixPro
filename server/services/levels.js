'use strict';
/**
 * Seviye sistemi (XP yok): seviye yalnızca oyunlarda harcanan (sonuçlanan bahis) MC'den hesaplanır.
 * Seviye 1'de her 1.000 MC barı %25 ilerletir (base=4.000). Her seviyede gereken miktar growth% artar.
 */
const { configService } = require('./configService');
const { levelCurve, tierOf } = require('../../shared/catalog');

let cacheKey = '';
let curve = null;

function getCurve() {
  const cfg = configService.get().levels;
  const key = `${cfg.base}|${cfg.growth}|${cfg.maxLevel}`;
  if (key !== cacheKey) { curve = levelCurve(cfg); cacheKey = key; }
  return curve;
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
  const need = c.need[level];
  const into = isMax ? 0 : total - c.threshold[level];
  const pct = isMax ? 100 : Math.min(100, Math.floor((into / need) * 10000) / 100);
  const tier = tierOf(level);
  return {
    level,
    maxLevel: c.maxLevel,
    isMax,
    progressPct: pct,
    remainingForNext: need - into,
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

module.exports = { levelFromWagered, progressOf, wageredForLevel };
