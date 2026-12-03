#!/usr/bin/env node
'use strict';
/**
 * Yönetici panel şifresi ve PIN'i için scrypt özeti üretir (ADMIN_PASSWORD_HASH / ADMIN_PIN_HASH).
 *
 *   npm run hash-secret -- "Şifren"          → verilen şifrenin özeti
 *   npm run hash-secret -- --pin 482913      → verilen PIN'in özeti
 *   npm run hash-secret -- --generate        → güçlü rastgele şifre + 6 haneli PIN üretir ve ikisinin özetini yazar
 *
 * Özetler tek yönlüdür; sunucu yalnızca özeti saklar. Açık şifreyi güvenli bir parola yöneticisinde tut.
 */
const crypto = require('crypto');
const { hashSecret, verifySecret } = require('../server/services/adminAuth');

const args = process.argv.slice(2);
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const SYMBOLS = '!@#%*-_=+?';

function strongPassword(len = 20) {
  let out = '';
  while (out.length < len) {
    const b = crypto.randomBytes(1)[0];
    const pool = out.length % 6 === 5 ? SYMBOLS : ALPHABET;
    if (b < Math.floor(256 / pool.length) * pool.length) out += pool[b % pool.length];
  }
  return out;
}
function strongPin() {
  for (;;) {
    const pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    if (/(\d)\1\1/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) continue;
    return pin;
  }
}

if (args.includes('--generate')) {
  const password = strongPassword();
  const pin = strongPin();
  const ph = hashSecret(password); const pinh = hashSecret(pin);
  if (!verifySecret(password, ph) || !verifySecret(pin, pinh)) throw new Error('Doğrulama başarısız');
  console.log(`Panel şifresi : ${password}\nGüvenlik PIN'i: ${pin}\n\nADMIN_PASSWORD_HASH=${ph}\nADMIN_PIN_HASH=${pinh}`);
  process.exit(0);
}

const pinIdx = args.indexOf('--pin');
const secret = pinIdx >= 0 ? args[pinIdx + 1] : args[0];
if (!secret) { console.error('Kullanım: npm run hash-secret -- "şifre" | --pin 123456 | --generate'); process.exit(1); }
if (pinIdx >= 0 && !/^\d{6}$/.test(secret)) { console.error('PIN 6 haneli rakam olmalı.'); process.exit(1); }
if (pinIdx < 0 && secret.length < 12) { console.error('Panel şifresi en az 12 karakter olmalı.'); process.exit(1); }
console.log(`${pinIdx >= 0 ? 'ADMIN_PIN_HASH' : 'ADMIN_PASSWORD_HASH'}=${hashSecret(secret)}`);
