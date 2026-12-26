'use strict';
/**
 * Uçtan uca duman testi (geliştirme modunda, bellek içi veritabanıyla).
 *   npm test                              → bütün bölümler, her biri kendi sunucusunda ve aynı anda
 *   node scripts/smoke-test.js satranc    → tek bölüm
 * Bölümler: temel, canli, blackjack, crash, tavan, satranc, pisti, esli, yonetim
 */
const PARTS = { temel: './smoke-core', canli: './smoke-live', blackjack: './smoke-blackjack', crash: './smoke-crash', tavan: './smoke-crash-cap', satranc: './smoke-chess', pisti: './smoke-pisti', esli: './smoke-pisti-team', yonetim: './smoke-admin' };
const part = process.argv[2] || '';

if (!part) runAll();
else if (!PARTS[part]) { console.error(`Bilinmeyen bölüm: ${part}. Seçenekler: ${Object.keys(PARTS).join(', ')}`); process.exit(2); }
else runPart(part);

/** Her bölüm ayrı süreç ve kapıda koşar; biri takılırsa ötekiler etkilenmez. */
function runAll() {
  const { spawn } = require('child_process');
  const base = Number(process.env.TEST_PORT) || 4310;
  const started = Date.now();
  const jobs = Object.keys(PARTS).map((name, i) => new Promise((resolve) => {
    let out = '';
    const child = spawn(process.execPath, [__filename, name], { env: { ...process.env, PORT: String(base + i) } });
    const kill = setTimeout(() => { out += `\n✗  ${name}: 150 saniyede bitmedi`; child.kill('SIGKILL'); }, 150000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => { clearTimeout(kill); console.log(`\n[${name}]\n${out.trim()}`); resolve({ name, code, ok: (out.match(/^✓/gm) || []).length, bad: (out.match(/^✗/gm) || []).length }); });
  }));
  Promise.all(jobs).then((rows) => {
    const ok = rows.reduce((a, r) => a + r.ok, 0);
    const bad = rows.reduce((a, r) => a + r.bad, 0);
    const broken = rows.filter((r) => r.code !== 0 || !r.ok);
    console.log(`\nToplam ${ok}/${ok + bad} başarılı, ${Math.round((Date.now() - started) / 1000)} sn${broken.length ? `. Sorunlu bölüm: ${broken.map((r) => r.name).join(', ')}` : ''}`);
    process.exit(broken.length || bad ? 1 : 0);
  });
}

async function runPart(name) {
  process.env.NODE_ENV = 'development';
  process.env.DEV_AUTH = '1';
  process.env.PORT = process.env.PORT || '4310';
  process.env.LOG_LEVEL = 'warn';

  const { io: ioClient } = require('socket.io-client');
  const BASE = `http://127.0.0.1:${process.env.PORT}`;
  const results = [];
  async function step(title, fn) {
    try { await fn(); results.push(['✓', title]); }
    catch (error) { results.push(['✗', title, error.message]); }
  }

  async function call(method, path, { token, body, admin } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (admin) headers['X-Admin-Session'] = admin;
    const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ...data };
  }

  /** at: girişin yapıldığı an (ms); "tüm cihazlardan çık" denetimi bununla sınanır. */
  const devToken = (who, verified = true, at = 0) => `dev:${who}uid0:${who}@dev.local:${verified ? 1 : 0}${at ? `:${at}` : ''}`;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  function connect(token, page = 'home') {
    return new Promise((resolve, reject) => {
      const s = ioClient(BASE, { auth: { token, page }, transports: ['websocket'], forceNew: true });
      s.once('hello', (d) => { s.helloData = d; resolve(s); });
      s.once('connect_error', reject);
    });
  }
  const emit = (s, ev, payload = {}) => new Promise((resolve) => s.emit(ev, payload, resolve));
  /** Koşula uyan ilk olayı bekler. */
  const next = (s, event, pred = () => true, timeout = 5000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => { s.off(event, fn); reject(new Error(`${event} gelmedi`)); }, timeout);
    function fn(d) { if (pred(d)) { clearTimeout(t); s.off(event, fn); resolve(d); } }
    s.on(event, fn);
  });

  const { start } = require('../server');
  try { await start(); } catch (error) { console.error(`✗  sunucu ${process.env.PORT} kapısında açılamadı: ${error.message}`); process.exit(1); }
  const tokens = { A: devToken('alice'), B: devToken('bobby'), C: devToken('carol', false), ADM: devToken('admin1') };
  if (name !== 'temel') {
    for (const [token, username] of [[tokens.A, 'Alice_TR'], [tokens.B, 'Bobby'], [tokens.C, 'Carol']]) await call('POST', '/api/me/bootstrap', { token, body: { username } });
  }

  try { await require(PARTS[name]).run({ call, connect, emit, next, step, wait, devToken, tokens }); } catch (error) { results.push(['✗', `${name} bölümü yarıda kaldı`, error.stack || error.message]); }

  for (const r of results) console.log(r.join('  '));
  const failed = results.filter((r) => r[0] === '✗').length;
  console.log(`\n${results.length - failed}/${results.length} başarılı`);
  setTimeout(() => process.exit(failed ? 1 : 0), 200);
}
