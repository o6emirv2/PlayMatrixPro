'use strict';
/** Yönetici işlem kaydı (Firestore adminAudit) + bellek içi sistem olay günlüğü. */
const fb = require('../config/firebase');
const log = require('../lib/logger').child('audit');
const { mask } = require('../lib/logger');

const runtime = [];
const RUNTIME_MAX = 300;

function runtimeEvent(level, scope, message, meta) {
  runtime.unshift({ at: Date.now(), level, scope, message: String(message || '').slice(0, 300), meta: mask(meta) });
  if (runtime.length > RUNTIME_MAX) runtime.length = RUNTIME_MAX;
}

async function record(action, { actor = null, target = null, details = {}, ip = '' } = {}) {
  const doc = {
    action: String(action).slice(0, 80),
    actor: actor ? { uid: actor.uid || '', email: actor.email || '' } : null,
    target: target ? String(target).slice(0, 128) : null,
    details: mask(details),
    ip: String(ip || '').slice(0, 64),
    at: Date.now()
  };
  runtimeEvent(action.includes('fail') || action.includes('denied') ? 'warn' : 'info', 'admin', action, { actor: doc.actor?.email, target: doc.target });
  const s = fb.get();
  if (!s.db) return doc;
  try { await s.db.collection('adminAudit').add(doc); } catch (error) { log.error('Denetim kaydı yazılamadı', error); }
  return doc;
}

async function list({ limit = 100, action = '' } = {}) {
  const s = fb.get();
  if (!s.db) return [];
  const snap = await s.db.collection('adminAudit').orderBy('at', 'desc').limit(Math.min(500, limit * (action ? 4 : 1))).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => !action || r.action.startsWith(action)).slice(0, limit);
}

module.exports = { record, list, runtimeEvent, runtimeLog: () => runtime.slice(0, RUNTIME_MAX) };
