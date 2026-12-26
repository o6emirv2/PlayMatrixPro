'use strict';
/** İstemciden gelen değerlerin temizlenmesi ve doğrulanması. */
const { fail } = require('./errors');

// Kontrol karakterleri, sıfır genişlikli boşluklar ve yazı yönünü değiştiren işaretler
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B\u200C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
// Görünmez birleştirici yalnızca bileşik emojilerin (ör. astronot, aile) içinde anlamlıdır
const STRAY_JOINER = /(?<![\p{Extended_Pictographic}\uFE0F\u{1F3FB}-\u{1F3FF}])\u200D|\u200D(?!\p{Extended_Pictographic})/gu;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Görünmez karakterleri temizler, boşlukları sadeleştirir ve metni emojiyi bölmeden kısaltır. */
function cleanText(value, max = 500, { multiline = false } = {}) {
  let text = String(value ?? '').replace(INVISIBLE, '').replace(STRAY_JOINER, '');
  text = multiline ? text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n') : text.replace(/\s+/g, ' ');
  text = text.trim();
  if (text.length <= max) return text.replace(LONE_SURROGATE, '');
  return text.slice(0, max).replace(LONE_SURROGATE, '').replace(STRAY_JOINER, '').trim();
}

function str(value, { min = 0, max = 200, field = 'alan', multiline = false } = {}) {
  const text = cleanText(value, Infinity, { multiline });
  if (text.length < min) throw fail(400, 'VALIDATION', `${field} en az ${min} karakter olmalı.`);
  if (text.length > max) throw fail(400, 'VALIDATION', `${field} en fazla ${max} karakter olabilir.`);
  return text;
}

function int(value, { min = 0, max = Number.MAX_SAFE_INTEGER, field = 'değer', code = 'VALIDATION' } = {}) {
  const n = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw fail(400, code, `${field} tam sayı olmalı.`);
  if (n < min) throw fail(400, code, `${field} en az ${min.toLocaleString('tr-TR')} olmalı.`);
  if (n > max) throw fail(400, code, `${field} en fazla ${max.toLocaleString('tr-TR')} olabilir.`);
  return n;
}

function num(value, { min = -Infinity, max = Infinity, field = 'değer', decimals = 2 } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw fail(400, 'VALIDATION', `${field} sayı olmalı.`);
  if (n < min || n > max) throw fail(400, 'VALIDATION', `${field} ${min}–${max} aralığında olmalı.`);
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function bool(value) { return value === true || value === 'true' || value === 1 || value === '1'; }

function oneOf(value, allowed, { field = 'değer', fallback } = {}) {
  if (allowed.includes(value)) return value;
  if (fallback !== undefined) return fallback;
  throw fail(400, 'VALIDATION', `${field} geçersiz.`);
}

const USERNAME_RE = /^[a-zA-Z0-9_çğıöşüÇĞİÖŞÜ]{3,16}$/;
const RESERVED = new Set(['mod', 'destek', 'support', 'sistem', 'system', 'bot', 'root', 'null', 'undefined', 'resmi', 'official', 'kasa', 'banka']);
const RESERVED_PART = /playmatrix|admin|yonetic|moderat/;
const FOLD = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't' };

const lowerTr = (value) => String(value || '').toLocaleLowerCase('tr-TR');

/** Yetkili taklidi denetimi için sade biçim: "ADMIN", "Adm1n" ve "a_d_m_i_n" aynı ada iner. */
const plainName = (lower) => lower.replace(/_/g, '').replace(/[çğıöşü013457]/g, (c) => FOLD[c]);

function username(value) {
  const name = cleanText(value, 32);
  if (!USERNAME_RE.test(name) || /^_|_$|__/.test(name)) throw fail(400, 'USERNAME_INVALID');
  const lower = lowerTr(name);
  const plain = plainName(lower);
  if (RESERVED.has(plain) || RESERVED_PART.test(plain)) throw fail(400, 'USERNAME_RESERVED');
  return { username: name, usernameLower: lower };
}

/**
 * Bir adın aranacağı biçimler, en olası önce. Türkçede "I" küçülünce "ı" olur; telefon klavyesinin
 * büyüttüğü "Ismail" ile kayıtlı "ismail" aynı oyuncuyu bulmalıdır.
 */
function nameVariants(value) {
  const lower = lowerTr(cleanText(value, 32)).replace(/^@/, '');
  return [...new Set([lower, lower.replace(/ı/g, 'i'), lower.replace(/i/g, 'ı')])];
}
/** `usernames` belgelerinde aranabilecek (biçimi geçerli) anahtarlar. */
const nameKeys = (value) => nameVariants(value).filter((k) => USERNAME_RE.test(k));

const isUid = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{6,128}$/.test(value);
function uid(value, field = 'Kullanıcı') {
  const v = String(value || '').trim();
  if (!isUid(v)) throw fail(400, 'VALIDATION', `${field} kimliği geçersiz.`);
  return v;
}

/** İstek yolundan gelen belge kimliği; biçimi bozuksa veritabanına hiç sorulmaz. */
function docId(value) {
  const v = String(value || '');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(v)) throw fail(404, 'NOT_FOUND');
  return v;
}

module.exports = { cleanText, str, int, num, bool, oneOf, username, nameVariants, nameKeys, uid, isUid, docId, lowerTr };
