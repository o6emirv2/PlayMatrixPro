'use strict';
/**
 * Ortam değişkenleri tek noktadan okunur ve doğrulanır.
 * Gizli değerler (servis hesabı, admin hash'leri) hiçbir zaman istemciye gönderilmez.
 */

const list = (value) => String(value || '').split(',').map((v) => v.trim()).filter(Boolean);
const int = (value, fallback, { min = -Infinity, max = Infinity } = {}) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};
const trimUrl = (value) => String(value || '').trim().replace(/\/+$/, '');

const nodeEnv = String(process.env.NODE_ENV || 'production').toLowerCase();
const isProduction = nodeEnv === 'production';

const siteUrl = trimUrl(process.env.PUBLIC_SITE_URL || 'https://playmatrix.com.tr');
const apiUrl = trimUrl(process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL || '');

const defaultOrigins = [siteUrl, siteUrl.replace('://', '://www.'), apiUrl].filter(Boolean);
const allowedOrigins = Array.from(new Set([...list(process.env.ALLOWED_ORIGINS), ...defaultOrigins]
  .map(trimUrl)
  .filter((o) => /^https?:\/\/[^\s/]+$/i.test(o))));

const firebaseWeb = Object.freeze({
  apiKey: process.env.FIREBASE_WEB_API_KEY || 'AIzaSyANhKrb7zuSzXouFq03Q_oWQJCQUglCNhE',
  authDomain: process.env.FIREBASE_AUTH_DOMAIN || 'playmatrixpro-b18b7.firebaseapp.com',
  databaseURL: process.env.FIREBASE_DATABASE_URL || 'https://playmatrixpro-b18b7-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: process.env.FIREBASE_PROJECT_ID || 'playmatrixpro-b18b7',
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET || 'playmatrixpro-b18b7.firebasestorage.app',
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '401147567674',
  appId: process.env.FIREBASE_APP_ID || '1:401147567674:web:2238fbd8f536956f2c5f03',
  measurementId: process.env.FIREBASE_MEASUREMENT_ID || 'G-QT1DY6JWM1'
});

const devAuth = !isProduction && process.env.DEV_AUTH === '1';

const env = Object.freeze({
  nodeEnv,
  isProduction,
  port: int(process.env.PORT, 3000, { min: 1, max: 65535 }),
  logLevel: String(process.env.LOG_LEVEL || 'info').toLowerCase(),
  trustProxy: int(process.env.TRUST_PROXY, 1, { min: 0, max: 10 }),
  onRender: process.env.RENDER === 'true', // Render bu değişkeni kendisi tanımlar
  siteUrl,
  apiUrl,
  allowedOrigins,
  firebase: {
    serviceAccountRaw: process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_KEY || '',
    databaseId: String(process.env.FIRESTORE_DATABASE_ID || '').trim(),
    projectId: firebaseWeb.projectId,
    web: firebaseWeb
  },
  admin: {
    emails: list(process.env.ADMIN_EMAILS).map((e) => e.toLowerCase()),
    uids: list(process.env.ADMIN_UIDS),
    passwordHash: String(process.env.ADMIN_PASSWORD_HASH || '').trim(),
    pinHash: String(process.env.ADMIN_PIN_HASH || '').trim(),
    sessionHours: int(process.env.ADMIN_SESSION_HOURS, 8, { min: 1, max: 24 }),
    idleMinutes: int(process.env.ADMIN_IDLE_MINUTES, 60, { min: 5, max: 600 })
  },
  devAuth,
  instanceId: `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
});

module.exports = env;
