'use strict';
/**
 * Yönetim paneli için canlı metrikler.
 * Dakikada bir örnek alınır ve son 6 saat bellekte tutulur (yeniden başlatmada sıfırlanır):
 * çevrimiçi oyuncu, bağlantı, bahis hacmi ve ödemeler, Crash kasa neti, bellek ve olay döngüsü gecikmesi.
 */
const { monitorEventLoopDelay } = require('perf_hooks');
const economy = require('./economy');
const { presence } = require('./presence');

const STEP_MS = 60_000;
const KEEP = 360;
const samples = [];
const RESOLUTION_MS = 20;
const lag = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
let bucket = fresh();
let timer = null;
let crashProfit = () => null;

function fresh() { return { wagered: 0, paid: 0, games: 0, byGame: { crash: 0, chess: 0, pisti: 0 } }; }

economy.events.on('settled', (e) => {
  const amount = Math.max(0, Math.trunc(e.amount || 0));
  bucket.wagered += amount;
  bucket.paid += Math.max(0, Math.trunc(e.payout || 0));
  bucket.games += 1;
  if (bucket.byGame[e.game] !== undefined) bucket.byGame[e.game] += amount;
});

/** Histogram örnekleme aralığını da içerir; gerçek gecikme = ölçülen − çözünürlük. */
const lagMs = (ns) => { const v = Number(ns) / 1e6 - RESOLUTION_MS; return Number.isFinite(v) ? Math.max(0, Math.round(v * 10) / 10) : 0; };

function snapshot() {
  const mem = process.memoryUsage();
  let profit = null;
  try { const v = crashProfit(); profit = Number.isFinite(v) ? Math.trunc(v) : null; } catch { profit = null; }
  return {
    t: Date.now(),
    online: presence.count(),
    sockets: presence.socketCount(),
    wagered: bucket.wagered,
    paid: bucket.paid,
    games: bucket.games,
    byGame: { ...bucket.byGame },
    crashProfit: profit,
    rssMb: Math.round(mem.rss / 1048576),
    heapMb: Math.round(mem.heapUsed / 1048576),
    lagMs: lagMs(lag.mean),
    lagP99Ms: lagMs(lag.percentile(99))
  };
}

function sample() {
  const s = snapshot();
  lag.reset();
  bucket = fresh();
  samples.push(s);
  if (samples.length > KEEP) samples.shift();
  return s;
}

function start({ crashProfitFn } = {}) {
  if (typeof crashProfitFn === 'function') crashProfit = crashProfitFn;
  if (timer) return;
  lag.enable();
  timer = setInterval(sample, STEP_MS);
  timer.unref();
}

function stop() { clearInterval(timer); timer = null; lag.disable(); }

/** Kapanmış dakikalar + içinde bulunulan dakikanın anlık (kısmi) değeri. */
function series(points = KEEP) {
  const n = Math.max(1, Math.min(KEEP, Math.trunc(points) || KEEP));
  return { stepMs: STEP_MS, items: [...samples.slice(-n), { ...snapshot(), partial: true }] };
}

module.exports = { start, stop, sample, series, STEP_MS };
