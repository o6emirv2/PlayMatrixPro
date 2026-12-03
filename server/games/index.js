'use strict';
/** Oyun modülleri kayıt noktası. Her modül: { name, router?, init(io), shutdown() } */
const modules = [];

function load() {
  if (modules.length) return modules;
  for (const name of ['crash', 'chess', 'pisti']) {
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      modules.push(require(`./${name}`));
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND' || !String(error.message).includes(`./${name}`)) throw error;
    }
  }
  return modules;
}

function get(name) { return load().find((m) => m.name === name) || null; }

module.exports = { load, get };
