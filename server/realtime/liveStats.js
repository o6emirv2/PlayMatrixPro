'use strict';
/** Oyun modüllerinin canlı özet sağlayıcıları (ana sayfa ve admin paneli için). */
const { presence } = require('../services/presence');

const providers = new Map();

function register(name, fn) { providers.set(name, fn); }

function summary() {
  const games = {};
  for (const [name, fn] of providers) {
    try { games[name] = fn(); } catch { games[name] = null; }
  }
  return { online: presence.count(), games, at: Date.now() };
}

module.exports = { register, summary };
