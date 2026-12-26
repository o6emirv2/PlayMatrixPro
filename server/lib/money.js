'use strict';
/**
 * Çarpan ve ödeme yuvarlaması. İki basamaklı çarpanlar kayan noktada tam gösterilemez (1.15 * 100 = 114.99999…);
 * düz Math.floor bu yüzden 1,15x yerine 1,14x'ten ya da 1 MC eksik öderdi. Küçük bir pay eklenerek aşağı yuvarlanır.
 */
const EPS = 1e-6;
const floorSafe = (n) => Math.floor(Number(n) + EPS);
const floor2 = (n) => floorSafe(Number(n) * 100) / 100;

module.exports = { floorSafe, floor2 };
