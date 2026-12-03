'use strict';
/**
 * Sohbet metin filtresi: küfür maskeleme, bağlantı temizleme, tekrar/flood tespiti.
 * Liste admin panelinden genişletilebilir (config.chat.bannedWords).
 */
const { lowerTr } = require('./validate');

const EXACT = ['amk', 'aq', 'amq', 'amq', 'oç', 'oc', 'mk', 'göt', 'got', 'sik', 'piç', 'pic', 'ananı', 'anani', 'sikerim', 'sikeyim', 'siktim', 'yarak', 'puşt', 'pust', 'amına', 'amina', 'aminakoyim', 'ibne', 'yavşak', 'yavsak'];
const PREFIX = ['siktir', 'orospu', 'yarrak', 'amcık', 'amcik', 'pezevenk', 'kahpe', 'sürtük', 'surtuk', 'şerefsiz', 'serefsiz', 'gavat', 'ibneler', 'götveren', 'gotveren', 'yavşaklar', 'sikik', 'sikiş', 'sikis'];

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };

function normalizeToken(token) {
  let t = lowerTr(token).replace(/[0-9@$!]/g, (c) => LEET[c] || c);
  t = t.replace(/[^a-zçğıöşü]/g, '');
  t = t.replace(/(.)\1{2,}/g, '$1$1'); // 3+ tekrar → 2
  return t;
}

function buildMatcher(extraWords = []) {
  const exact = new Set(EXACT.map(normalizeToken));
  const prefix = PREFIX.map(normalizeToken);
  for (const w of extraWords) { const n = normalizeToken(w); if (n.length >= 2) exact.add(n); if (n.length >= 5) prefix.push(n); }
  return (token) => {
    const n = normalizeToken(token);
    if (!n) return false;
    const squeezed = n.replace(/(.)\1+/g, '$1');
    if (exact.has(n) || exact.has(squeezed)) return true;
    return prefix.some((p) => n.startsWith(p) || squeezed.startsWith(p));
  };
}

const URL_RE = /\b((?:https?:\/\/|www\.)[^\s]+|[a-z0-9-]+\.(?:com|net|org|xyz|io|me|tr|ru|gg|link|site|club|online|top)(?:\/[^\s]*)?)/gi;

let cachedKey = '';
let cachedMatcher = buildMatcher();

function filterMessage(text, { bannedWords = [], allowLinks = false } = {}) {
  const key = bannedWords.join('|');
  if (key !== cachedKey) { cachedMatcher = buildMatcher(bannedWords); cachedKey = key; }
  let flagged = false;
  let out = String(text || '');
  if (!allowLinks) out = out.replace(URL_RE, () => { flagged = true; return '[bağlantı]'; });
  out = out.split(/(\s+)/).map((part) => {
    if (/^\s+$/.test(part) || !part) return part;
    if (cachedMatcher(part)) { flagged = true; return part[0] + '*'.repeat(Math.max(2, part.length - 1)); }
    return part;
  }).join('');
  return { text: out, flagged };
}

/** Aynı mesajın kısa sürede tekrarlanmasını veya aşırı büyük harf kullanımını yakalar. */
function looksLikeSpam(text, previous = []) {
  const t = lowerTr(text).replace(/\s+/g, ' ').trim();
  if (!t) return true;
  if (previous.some((p) => p === t)) return true;
  if (/(.)\1{9,}/.test(t)) return true;
  return false;
}

module.exports = { filterMessage, looksLikeSpam, normalizeToken };
