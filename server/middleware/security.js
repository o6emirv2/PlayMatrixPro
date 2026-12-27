'use strict';
/** Güvenlik başlıkları (Helmet + CSP), CORS ve hız sınırları. */
const { isIP } = require('net');
const helmet = require('helmet');
const cors = require('cors');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const env = require('../config/env');
const { messageFor } = require('../lib/errors');

function originOf(url) { try { return new URL(url).origin; } catch { return ''; } }

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (env.allowedOrigins.includes(origin)) return true;
  if (!env.isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  return false;
}

function helmetMiddleware() {
  const apiOrigins = [env.apiUrl, ...env.allowedOrigins].map(originOf).filter(Boolean);
  const wsOrigins = apiOrigins.map((o) => o.replace(/^http/, 'ws'));
  const authDomain = `https://${env.firebase.web.authDomain}`;
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'", 'https://www.googletagmanager.com'],
        'style-src': ["'self'"],
        'img-src': ["'self'", 'data:', 'blob:', 'https://www.google-analytics.com', 'https://www.googletagmanager.com'],
        'media-src': ["'self'", 'blob:'],
        'font-src': ["'self'"],
        'connect-src': ["'self'", ...apiOrigins, ...wsOrigins,
          'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com', 'https://firebaseinstallations.googleapis.com',
          'https://firebase.googleapis.com', 'https://www.google-analytics.com', 'https://region1.google-analytics.com', 'https://www.googletagmanager.com'],
        'frame-src': [authDomain],
        'frame-ancestors': ["'none'"],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        'manifest-src': ["'self'"],
        'worker-src': ["'self'"],
        ...(env.isProduction ? { 'upgrade-insecure-requests': [] } : {})
      }
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    strictTransportSecurity: env.isProduction ? { maxAge: 31536000, includeSubDomains: false } : false
  });
}

function corsMiddleware() {
  return cors({
    origin(origin, cb) { cb(null, isAllowedOrigin(origin)); },
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Admin-Session'],
    maxAge: 600,
    credentials: false
  });
}

/**
 * Ziyaretçinin gerçek adresi. Render'a her istek Cloudflare üzerinden gelir; bağlantıyı açan adres ara sunucuya
 * aittir ve oyuncular arasında paylaşılır. Gerçek adresi Cloudflare'in kendi yazdığı başlık taşır.
 */
function clientIp(req) {
  const visitor = env.onRender ? String(req.headers['cf-connecting-ip'] || '').trim() : '';
  return isIP(visitor) ? visitor : req.ip || '';
}
/** Sayaç anahtarı: IPv6'da aynı ev/hattın adres bloğu tek ziyaretçi sayılır. */
const visitorKey = (req) => ipKeyGenerator(clientIp(req));

/** İstek sayacı. Girişli isteklerde hesap sayılır: aynı mobil hattı paylaşan oyuncular birbirinin hakkını tüketmez. */
function limiter({ windowMs, max, code = 'RATE_LIMITED' }) {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => (req.uid ? `uid:${req.uid}` : visitorKey(req)),
    handler: (_req, res) => res.status(429).json({ ok: false, error: code, message: messageFor(code) })
  });
}

module.exports = { helmetMiddleware, corsMiddleware, limiter, isAllowedOrigin, clientIp, visitorKey };
