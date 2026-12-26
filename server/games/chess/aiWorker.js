'use strict';
/** Satranç yapay zekâ işçisi: aramayı ana olay döngüsünü bloklamadan ayrı iş parçacığında yapar. */
const { parentPort } = require('worker_threads');
const { chooseMove } = require('./ai');

parentPort.on('message', (job) => {
  try {
    parentPort.postMessage({ id: job.id, move: chooseMove(job.fen, job.opts) });
  } catch (error) {
    parentPort.postMessage({ id: job.id, error: String((error && error.message) || error) });
  }
});
