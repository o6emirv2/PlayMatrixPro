'use strict';
/** Satranç yapay zekâ işçisi: aramayı ana olay döngüsünü bloklamadan ayrı iş parçacığında yapar. */
const { parentPort } = require('worker_threads');
const { chooseMove } = require('./ai');

parentPort.on('message', (job) => {
  const started = Date.now();
  try {
    const move = chooseMove(job.fen, job.opts || {});
    parentPort.postMessage({ id: job.id, move, ms: Date.now() - started });
  } catch (error) {
    parentPort.postMessage({ id: job.id, error: String((error && error.message) || error) });
  }
});
