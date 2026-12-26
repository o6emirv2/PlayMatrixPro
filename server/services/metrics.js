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
let crashProfit = () => null;

function fresh() { return { wagered: 0, paid: 0, games: 0, byGame: { crash: 0, chess: 0, pisti: 0 } }; }

economy.events.on('settled', (e) => {
  bucket.wagered += e.amount;
  bucket.paid += e.payout;
  bucket.games += 1;
  bucket.byGame[e.game] += e.amount;
});

/** Histogram örnekleme aralığını da içerir; gerçek gecikme = ölçülen − çözünürlük. */
const lagMs = (ns) => { const v = Number(ns) / 1e6 - RESOLUTION_MS; return Number.isFinite(v) ? Math.max(0, Math.round(v * 10) / 10) : 0; };

function snapshot() {
  const mem = process.memoryUsage();
  return {
    t: Date.now(),
    online: presence.count(),
    sockets: presence.socketCount(),
    wagered: bucket.wagered,
    paid: bucket.paid,
    games: bucket.games,
    byGame: { ...bucket.byGame },
    crashProfit: crashProfit(),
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

/** getCrashProfit: Crash kasa netini veren fonksiyon. */
function start(getCrashProfit) {
  crashProfit = getCrashProfit;
  lag.enable();
  setInterval(sample, STEP_MS).unref();
}

/** Kapanmış dakikalar + içinde bulunulan dakikanın anlık (kısmi) değeri. */
function series() { return { stepMs: STEP_MS, items: [...samples, { ...snapshot(), partial: true }] }; }

module.exports = { start, sample, series };
