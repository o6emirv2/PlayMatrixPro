'use strict';
/** Oyun modüllerinin canlı özet sağlayıcıları (ana sayfa ve admin paneli için). */
const { presence } = require('../services/presence');

const providers = new Map();

function register(name, fn) { providers.set(name, fn); }

function summary() {
  return { online: presence.count(), games: Object.fromEntries([...providers].map(([name, fn]) => [name, fn()])) };
}

module.exports = { register, summary };
