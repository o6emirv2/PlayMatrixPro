'use strict';
const { fail } = require('./errors');

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g;

/** Kontrol karakterlerini ve yön değiştirme işaretlerini temizler. */
function cleanText(value, max = 500, { multiline = false } = {}) {
  let text = String(value ?? '').replace(CONTROL, '');
  text = multiline ? text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n') : text.replace(/\s+/g, ' ');
  return text.trim().slice(0, max);
}

function str(value, { min = 0, max = 200, field = 'alan', pattern = null, multiline = false } = {}) {
  const text = cleanText(value, max + 1, { multiline });
  if (text.length < min) throw fail(400, 'VALIDATION', `${field} en az ${min} karakter olmalı.`);
  if (text.length > max) throw fail(400, 'VALIDATION', `${field} en fazla ${max} karakter olabilir.`);
  if (pattern && text && !pattern.test(text)) throw fail(400, 'VALIDATION', `${field} geçersiz.`);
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
const RESERVED = new Set(['admin', 'administrator', 'yonetici', 'yönetici', 'playmatrix', 'moderator', 'moderatör', 'mod', 'destek', 'support', 'sistem', 'system', 'bot', 'root', 'null', 'undefined', 'resmi', 'official', 'kasa', 'banka']);

function lowerTr(value) { return String(value || '').toLocaleLowerCase('tr-TR'); }

function username(value) {
  const name = cleanText(value, 32);
  if (!USERNAME_RE.test(name)) throw fail(400, 'USERNAME_INVALID');
  if (/^_|_$/.test(name) || /__/.test(name)) throw fail(400, 'USERNAME_INVALID');
  const lower = lowerTr(name);
  if (RESERVED.has(lower) || /playmatrix|admin|yonetic|yönetic|moderat/.test(lower)) throw fail(400, 'USERNAME_RESERVED');
  return { username: name, usernameLower: lower };
}

function email(value) {
  const e = cleanText(value, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) throw fail(400, 'VALIDATION', 'Geçerli bir e-posta adresi gir.');
  return e;
}

const isUid = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{6,128}$/.test(value);
function uid(value, field = 'Kullanıcı') {
  const v = String(value || '').trim();
  if (!isUid(v)) throw fail(400, 'VALIDATION', `${field} kimliği geçersiz.`);
  return v;
}

module.exports = { cleanText, str, int, num, bool, oneOf, username, email, uid, isUid, lowerTr, USERNAME_RE };
