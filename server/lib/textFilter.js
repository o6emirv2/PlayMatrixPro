'use strict';
/**
 * Sohbet metin filtresi: küfür maskeleme, bağlantı temizleme, tekrar tespiti.
 * Liste admin panelinden genişletilebilir (config.chat.bannedWords).
 */
const { lowerTr } = require('./validate');

const EXACT = ['amk', 'aq', 'amq', 'oç', 'oc', 'mk', 'göt', 'got', 'sik', 'piç', 'pic', 'ananı', 'anani', 'sikerim', 'sikeyim', 'siktim', 'yarak', 'puşt', 'pust', 'amına', 'amina', 'aminakoyim', 'ibne', 'yavşak', 'yavsak'];
const PREFIX = ['siktir', 'orospu', 'yarrak', 'amcık', 'amcik', 'pezevenk', 'kahpe', 'sürtük', 'surtuk', 'şerefsiz', 'serefsiz', 'gavat', 'ibneler', 'götveren', 'gotveren', 'yavşaklar', 'sikik', 'sikiş', 'sikis'];

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };
/** "51k", "+5.000", "2,5x" gibi tutarlar: rakamlar harfe çevrilince küfre benzeyebilir, filtreye sokulmaz. */
const AMOUNT = /^[^\p{L}\p{N}]*\d[\d.,]*(?:k|m|b|x|mc|tl|bin|mn|%)?[^\p{L}\p{N}]*$/iu;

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
    if (AMOUNT.test(token)) return false;
    const n = normalizeToken(token);
    if (!n) return false;
    const squeezed = n.replace(/(.)\1+/g, '$1');
    if (exact.has(n) || exact.has(squeezed)) return true;
    return prefix.some((p) => n.startsWith(p) || squeezed.startsWith(p));
  };
}

const TLD = 'com|net|org|info|xyz|io|me|tr|ru|gg|tv|link|site|club|online|top|app|shop|live|vip|bet|casino';
/** Tam adres (http, www) ya da bilinen uzantıyla biten alan adı; önünde e-posta adı, ardında yol olabilir. */
const URL_RE = new RegExp(`(?:https?://|www\\.)[^\\s]+|(?<![\\p{L}\\p{N}_.-])(?:[\\p{L}\\p{N}._%+-]*@)?(?:[\\p{L}\\p{N}-]+\\.)+(?:${TLD})(?![\\p{L}\\p{N}_-])(?:[/?#:][^\\s]*)?`, 'giu');

const baseMatcher = buildMatcher();
let cachedKey = '';
let cachedMatcher = baseMatcher;

function filterMessage(text, { bannedWords = [], allowLinks = false } = {}) {
  const key = bannedWords.join('|');
  if (key !== cachedKey) { cachedMatcher = buildMatcher(bannedWords); cachedKey = key; }
  const linked = allowLinks ? text : text.replace(URL_RE, '[bağlantı]');
  return linked.split(/(\s+)/).map((part) => (cachedMatcher(part) ? [...part][0] + '*'.repeat(Math.max(2, part.length - 1)) : part)).join('');
}

/** Kullanıcı adında küfür var mı? ("_" ile ayrılmış parçalar da tek tek bakılır) */
const isProfane = (name) => [name, ...String(name).split('_')].some(baseMatcher);

/** Aynı mesajın kısa sürede tekrarlanmasını ve tek harfin uzatılmasını yakalar. */
function looksLikeSpam(text, previous = []) {
  const t = lowerTr(text).replace(/\s+/g, ' ').trim();
  if (!t) return true;
  if (previous.some((p) => p === t)) return true;
  if (/(.)\1{9,}/.test(t)) return true;
  return false;
}

module.exports = { filterMessage, looksLikeSpam, isProfane };
