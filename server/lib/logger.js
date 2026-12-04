'use strict';
/** Küçük, bağımlılıksız yapılandırılmış logger. Gizli alanlar maskelenir. */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET = /(token|secret|password|passwd|pin|hash|salt|authorization|cookie|private|serviceaccount)/i;
let threshold = LEVELS.info;

function setLevel(level) { threshold = LEVELS[level] || LEVELS.info; }

function mask(value, depth = 0) {
  if (value == null || depth > 4) return value;
  if (value instanceof Error) return { message: value.message, code: value.code, stack: String(value.stack || '').split('\n').slice(0, 6).join('\n') };
  if (Array.isArray(value)) return value.slice(0, 30).map((v) => mask(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 50)) out[k] = SECRET.test(k) ? '[gizli]' : mask(v, depth + 1);
    return out;
  }
  if (typeof value === 'string') return value.length > 1200 ? `${value.slice(0, 1200)}…` : value;
  return value;
}

function write(level, scope, message, meta) {
  if (LEVELS[level] < threshold) return;
  const line = { t: new Date().toISOString(), level, scope, msg: message };
  if (meta !== undefined) line.meta = mask(meta);
  const out = JSON.stringify(line);
  // Yalnızca gerçek hatalar stderr'e gider; uyarılar ve bilgiler stdout'ta kalır (Render'da kırmızı hata satırı oluşmaz).
  if (level === 'error') console.error(out);
  else console.log(out);
}

function child(scope) {
  return {
    debug: (m, meta) => write('debug', scope, m, meta),
    info: (m, meta) => write('info', scope, m, meta),
    warn: (m, meta) => write('warn', scope, m, meta),
    error: (m, meta) => write('error', scope, m, meta)
  };
}

module.exports = { setLevel, child, mask };
