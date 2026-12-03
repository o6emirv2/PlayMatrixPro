'use strict';
/** Çevrimiçi durumu (bellek içi). Bir kullanıcının birden çok sekmesi/soketi olabilir. */
const { EventEmitter } = require('events');

const ACTIVITY_LABELS = Object.freeze({ home: 'Lobide', crash: 'Crash oynuyor', chess: 'Satranç oynuyor', pisti: 'Pişti oynuyor', admin: 'Yönetim panelinde' });

class Presence extends EventEmitter {
  constructor() { super(); this.users = new Map(); this.setMaxListeners(20); }
  connect(uid, socketId, activity = 'home') {
    if (!uid) return;
    const row = this.users.get(uid) || { sockets: new Map(), since: Date.now() };
    const wasOnline = row.sockets.size > 0;
    row.sockets.set(socketId, activity);
    row.lastSeen = Date.now();
    this.users.set(uid, row);
    if (!wasOnline) this.emit('change', { uid, online: true, activity: this.activityOf(uid) });
  }
  setActivity(uid, socketId, activity) {
    const row = this.users.get(uid);
    if (!row || !row.sockets.has(socketId)) return;
    const before = this.activityOf(uid);
    row.sockets.set(socketId, ACTIVITY_LABELS[activity] ? activity : 'home');
    const after = this.activityOf(uid);
    if (before !== after) this.emit('change', { uid, online: true, activity: after });
  }
  disconnect(uid, socketId) {
    const row = this.users.get(uid);
    if (!row) return;
    row.sockets.delete(socketId);
    row.lastSeen = Date.now();
    if (row.sockets.size === 0) { this.users.delete(uid); this.emit('change', { uid, online: false, activity: null, lastSeen: row.lastSeen }); }
  }
  activityOf(uid) {
    const row = this.users.get(uid);
    if (!row || !row.sockets.size) return null;
    const acts = [...row.sockets.values()];
    return ['chess', 'pisti', 'crash'].find((a) => acts.includes(a)) || acts[0] || 'home';
  }
  isOnline(uid) { return (this.users.get(uid)?.sockets.size || 0) > 0; }
  info(uid) {
    const activity = this.activityOf(uid);
    return { online: !!activity, activity, activityLabel: activity ? ACTIVITY_LABELS[activity] : '' };
  }
  count() { return this.users.size; }
  socketCount() { let n = 0; for (const r of this.users.values()) n += r.sockets.size; return n; }
  onlineUids() { return [...this.users.keys()]; }
}

module.exports = { presence: new Presence(), ACTIVITY_LABELS };
