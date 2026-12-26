'use strict';
/** Çevrimiçi durumu (bellek içi). Bir kullanıcının birden çok sekmesi/soketi olabilir. */
const { EventEmitter } = require('events');

const ACTIVITY_LABELS = Object.freeze({ home: 'Lobide', blackjack: 'BlackJack oynuyor', crash: 'Crash oynuyor', chess: 'Satranç oynuyor', pisti: 'Pişti oynuyor', admin: 'Yönetim panelinde' });
/** Sayfa değiştirirken bağlantı kısa süre kopar; oyuncu bu sürede çevrimdışı görünmez. */
const LEAVE_GRACE_MS = 5000;

class Presence extends EventEmitter {
  constructor() { super(); this.users = new Map(); }

  connect(uid, socketId, activity) {
    const row = this.users.get(uid) || { sockets: new Map(), activity: null, leaving: null };
    this.users.set(uid, row);
    clearTimeout(row.leaving);
    row.sockets.set(socketId, activity);
    this.announce(uid, row);
  }

  disconnect(uid, socketId) {
    const row = this.users.get(uid);
    if (!row || !row.sockets.delete(socketId)) return;
    if (row.sockets.size) { this.announce(uid, row); return; }
    row.leaving = setTimeout(() => { this.users.delete(uid); this.emit('change', { uid, ...this.info(uid) }); }, LEAVE_GRACE_MS);
    row.leaving.unref();
  }

  /** Görünen etkinlik değiştiyse duyurur; oyun sekmesi ana sayfa sekmesinden önce gelir. */
  announce(uid, row) {
    const open = [...row.sockets.values()];
    const activity = ['chess', 'pisti', 'blackjack', 'crash'].find((a) => open.includes(a)) || open[0];
    if (activity === row.activity) return;
    row.activity = activity;
    this.emit('change', { uid, ...this.info(uid) });
  }

  activityOf(uid) { return this.users.get(uid)?.activity || null; }
  isOnline(uid) { return this.users.has(uid); }
  info(uid) {
    const activity = this.activityOf(uid);
    return { online: !!activity, activity, activityLabel: activity ? ACTIVITY_LABELS[activity] : '' };
  }
  count() { return this.users.size; }
  socketCount() { let n = 0; for (const r of this.users.values()) n += r.sockets.size; return n; }
  onlineUids() { return [...this.users.keys()]; }
}

module.exports = { presence: new Presence(), ACTIVITY_LABELS };
