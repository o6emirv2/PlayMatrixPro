'use strict';
/** Yönetici işlem kaydı (Firestore adminAudit) ve sunucu açıldığından beri görülen hata ve uyarılar. */
const fb = require('../config/firebase');
const log = require('../lib/logger').child('audit');
const { mask } = require('../lib/logger');

const RUNTIME_MAX = 200;
const runtime = [];

/** level: error | warn */
function runtimeEvent(level, scope, message) {
  runtime.unshift({ at: Date.now(), level, scope, message: String(message).slice(0, 300) });
  if (runtime.length > RUNTIME_MAX) runtime.length = RUNTIME_MAX;
}

/** Kayıt yazılamazsa işlem başarısız sayılmaz; hata günlüğe düşer. */
async function record(action, { actor, target = null, details = {}, ip }) {
  const doc = { action, actor: { uid: actor.uid, email: actor.email || '' }, target, details: mask(details), ip, at: Date.now() };
  try { await fb.get().db.collection('adminAudit').add(doc); } catch (error) { log.error('Denetim kaydı yazılamadı', error); }
}

async function list(limit) {
  const snap = await fb.get().db.collection('adminAudit').orderBy('at', 'desc').limit(limit).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

module.exports = { record, list, runtimeEvent, runtimeLog: () => runtime };
