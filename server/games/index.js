'use strict';
/** Oyun modülleri. Her modül: { name, init(io), shutdown(), admin } */
const list = [require('./blackjack'), require('./crash'), require('./chess'), require('./pisti')];

module.exports = { list, get: (name) => list.find((g) => g.name === name) };
