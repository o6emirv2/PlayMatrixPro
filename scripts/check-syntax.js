#!/usr/bin/env node
'use strict';
/**
 * Sözdizimi denetimi: sunucu (CommonJS) ve istemci (ES modülü) dosyalarını çalıştırmadan derler.
 * Kullanım: npm run check
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CJS_DIRS = ['server', 'shared', 'scripts'];
const ESM_DIRS = ['assets/js'];
const ROOT_FILES = ['server.js', 'sw.js'];
const SKIP = /node_modules|assets\/vendor/;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (SKIP.test(full)) continue;
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

let failed = 0; let total = 0;
function check(file, asModule) {
  total += 1;
  let target = file;
  if (asModule) {
    target = path.join(os.tmpdir(), `pm-check-${process.pid}-${total}.mjs`);
    fs.writeFileSync(target, fs.readFileSync(file));
  }
  try { execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' }); }
  catch (error) {
    failed += 1;
    console.error(`✗ ${path.relative(ROOT, file)}\n${String(error.stderr || error.message).split('\n').slice(0, 6).join('\n')}`);
  } finally { if (asModule) fs.rmSync(target, { force: true }); }
}

for (const f of ROOT_FILES) check(path.join(ROOT, f), false);
for (const d of CJS_DIRS) for (const f of walk(path.join(ROOT, d))) check(f, false);
for (const d of ESM_DIRS) for (const f of walk(path.join(ROOT, d))) check(f, true);

// HTML sayfalarında satır içi betik / stil olmamalı (CSP)
const htmlFiles = ['index.html', '404.html', 'admin/index.html', 'games/crash/index.html', 'games/chess/index.html', 'games/pisti/index.html', ...fs.readdirSync(path.join(ROOT, 'legal')).map((f) => `legal/${f}`)];
for (const f of htmlFiles) {
  const full = path.join(ROOT, f);
  if (!fs.existsSync(full)) continue;
  total += 1;
  const html = fs.readFileSync(full, 'utf8');
  const inlineScript = /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i.test(html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/gi, ''));
  const inlineStyle = /<style[\s>]|\sstyle="/i.test(html);
  const inlineHandler = /\son[a-z]+="/i.test(html);
  if (inlineScript || inlineStyle || inlineHandler) { failed += 1; console.error(`✗ ${f}: CSP ihlali (satır içi ${inlineScript ? 'betik' : inlineStyle ? 'stil' : 'olay işleyici'})`); }
}

// Önbellek sürümü: HTML'deki CSS/JS bağlantıları, sw.js ön önbelleği ve modüller arası yerel içe aktarımlar
// aynı ?v= etiketini taşımalı. Eksik etiket, yayın sonrası eski/yeni dosyaların karışmasına ya da aynı modülün
// iki kez yüklenmesine (iki ayrı durum deposu) yol açar. Satıcı (vendor) dosyaları etiketsiz kalır: kendi
// içlerinde birbirlerini etiketsiz içe aktarırlar.
{
  const tag = (fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/\/assets\/js\/[\w/-]+\.js\?v=(\w+)/) || [])[1];
  const want = `?v=${tag}`;
  const problems = [];
  if (!tag) problems.push('index.html: giriş betiğinde ?v= etiketi yok');
  const assetRef = /(?:href|src)="(\/assets\/(?:css|js)\/[^"]+)"/g;
  for (const f of [...htmlFiles, 'offline.html']) {
    const full = path.join(ROOT, f);
    if (!fs.existsSync(full)) continue;
    for (const m of fs.readFileSync(full, 'utf8').matchAll(assetRef)) if (!m[1].endsWith(want)) problems.push(`${f}: ${m[1]}`);
  }
  for (const m of fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').matchAll(/'(\/assets\/(?:css|js)\/[^']+)'/g)) if (!m[1].endsWith(want)) problems.push(`sw.js: ${m[1]}`);
  const spec = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]+)\1/g;
  for (const file of walk(path.join(ROOT, 'assets/js'))) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(spec)) {
      const target = path.resolve(path.dirname(file), m[2].split('?')[0]);
      const vendor = target.startsWith(path.join(ROOT, 'assets/vendor') + path.sep);
      if (vendor ? m[2].includes('?') : !m[2].endsWith(want)) problems.push(`${path.relative(ROOT, file)}: ${m[2]}`);
    }
  }
  total += 1;
  if (problems.length) { failed += 1; console.error(`✗ önbellek sürümü (${want}) tutarsız:\n  ${problems.slice(0, 12).join('\n  ')}`); }
}

if (failed) { console.error(`\n${failed}/${total} dosyada hata var.`); process.exit(1); }
console.log(`✓ ${total} dosya denetlendi, hata yok.`);
