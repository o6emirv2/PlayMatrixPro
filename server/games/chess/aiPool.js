'use strict';
/**
 * Satranç yapay zekâ havuzu (worker_threads).
 * İşçi çökerse yeniden başlatılır; zaman aşımında ana iş parçacığında sığ (derinlik 1) bir hamleye düşülür.
 */
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const log = require('../../lib/logger').child('chess-ai');
const { chooseMove } = require('./ai');

const SIZE = Math.max(1, Math.min(2, (os.availableParallelism ? os.availableParallelism() : os.cpus().length) - 1));
const workers = [];
const queue = [];
const pending = new Map();
let seq = 0;
let closed = false;

function spawn(slot) {
  const w = new Worker(path.join(__dirname, 'aiWorker.js'));
  const entry = { w, busy: null, slot };
  w.on('message', (msg) => {
    const job = pending.get(msg.id);
    entry.busy = null;
    if (job) {
      pending.delete(msg.id);
      clearTimeout(job.timer);
      if (msg.error || !msg.move) job.resolve(fallback(job));
      else job.resolve(msg.move);
    }
    drain();
  });
  w.on('error', (error) => log.error('Satranç işçisi hatası', error));
  w.on('exit', (code) => {
    const job = entry.busy && pending.get(entry.busy);
    if (job) { pending.delete(entry.busy); clearTimeout(job.timer); job.resolve(fallback(job)); }
    entry.busy = null;
    if (!closed) {
      if (code !== 0) log.warn('Satranç işçisi yeniden başlatılıyor', { code });
      workers[slot] = spawn(slot);
      drain();
    }
  });
  w.unref();
  return entry;
}

function fallback(job) {
  try { return chooseMove(job.fen, { depth: 1, blunderPct: 0, thinkMs: 300 }); } catch (_) { return null; }
}

function drain() {
  while (queue.length) {
    const free = workers.find((x) => x && !x.busy);
    if (!free) return;
    const job = queue.shift();
    if (!pending.has(job.id)) continue;
    free.busy = job.id;
    free.w.postMessage({ id: job.id, fen: job.fen, opts: job.opts });
  }
}

/** Hamle ister. Her zaman çözülür (null = hamle yok). */
function requestMove(fen, opts = {}) {
  if (!workers.length && !closed) for (let i = 0; i < SIZE; i += 1) workers.push(spawn(i));
  return new Promise((resolve) => {
    const id = ++seq;
    const budget = Math.min(6000, Math.max(400, Number(opts.thinkMs || 1200) * 1.6));
    const job = { id, fen, opts, resolve };
    job.timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      const idx = queue.indexOf(job);
      if (idx >= 0) queue.splice(idx, 1);
      log.warn('Satranç yapay zekâsı zaman aşımı, sığ hamle kullanılıyor');
      const busyWorker = workers.find((x) => x && x.busy === id);
      if (busyWorker) busyWorker.w.terminate();
      resolve(fallback(job));
    }, budget + 4000);
    pending.set(id, job);
    queue.push(job);
    drain();
  });
}

async function close() {
  closed = true;
  await Promise.allSettled(workers.map((x) => x && x.w.terminate()));
  workers.length = 0;
}

module.exports = { requestMove, close, SIZE };
