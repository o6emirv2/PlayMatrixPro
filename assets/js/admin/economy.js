/* Yönetim: ödüller ve çark, promosyon kodları, seviye sistemi, hesap hareketleri. */
import { h, icon, fmtNum, replace, prefersReducedMotion } from '../core/dom.js?v=7';
import { api } from '../core/api.js?v=7';
import { toast, openModal } from '../core/ui.js?v=7';
import { drawWheel } from '../home/wheel.js?v=7';
import { A, getPath, page, card, grid, stat, table, chip, empty, playerCell, mc, pct, when, run, action, field, num, toggle, switchRow, rowsEditor, live, saveBar, csvButton, stamp } from './kit.js?v=7';
import { trendChart } from './charts.js?v=7';

const TAU = Math.PI * 2;

/* ============================== ÖDÜLLER VE ÇARK ============================== */
const sumWeight = (list) => list.reduce((s, x) => s + Math.max(0, Number(x.weight) || 0), 0);

/** Taslağı izleyen çark: dilimler değiştikçe yeniden çizilir; "Dene" gerçek ağırlıklarla bir sonuç seçer. */
function wheelPreview(ctx) {
  const segs = () => getPath(A.draft, 'wheel.segments') || [];
  const canvas = h('canvas', { width: 560, height: 560, role: 'img', 'aria-label': 'Çarkın oyuncuya görünen hâli' });
  const facts = h('div', { class: 'ad-reads' });
  const result = h('p', { class: 'ad-hint', 'aria-live': 'polite' }, 'Deneme çevirisi ödül vermez, yalnızca olasılıkları gösterir.');
  let rotation = 0; let raf = 0;
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };
  ctx.onLeave(stop);
  const paint = () => {
    stop();
    const list = segs();
    drawWheel(canvas, list, rotation);
    const total = sumWeight(list) || 1;
    const best = list.reduce((a, x) => (Number(x.amount) > Number(a?.amount || 0) ? x : a), null);
    const fact = (label, value, small) => h('div', { class: 'ad-read' }, h('span', {}, label), h('b', { class: 'num' }, value), h('small', {}, small));
    replace(facts,
      fact('Ortalama ödül', mc(Math.round(list.reduce((s, x) => s + Number(x.amount || 0) * (Number(x.weight || 0) / total), 0))), 'çevirme başına'),
      fact('En büyük ödül', best ? mc(best.amount) : '—', best ? `olasılığı ${pct((Number(best.weight || 0) / total) * 100, 2)}` : ''));
  };
  function spin() {
    const list = segs();
    const total = sumWeight(list);
    if (raf || !total) return;
    let left = Math.random() * total; let win = 0;
    for (let i = 0; i < list.length; i += 1) { left -= Math.max(0, Number(list[i].weight) || 0); if (left < 0) { win = i; break; } }
    const arc = TAU / list.length;
    const from = rotation % TAU;
    const to = TAU * 5 - win * arc + (Math.random() - 0.5) * arc * 0.7;
    const done = () => { rotation = to; drawWheel(canvas, list, rotation, { win, pulse: 0.8 }); result.textContent = `Deneme sonucu: ${mc(list[win].amount)}. Bu dilimin olasılığı ${pct((Number(list[win].weight) / total) * 100, 2)}.`; };
    if (prefersReducedMotion()) { done(); return; }
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, Math.max(0, (now - t0) / 2600));
      rotation = from + (to - from) * (1 - (1 - k) ** 4);
      drawWheel(canvas, list, rotation, { lights: now / 90 });
      if (k < 1) raf = requestAnimationFrame(step); else { raf = 0; done(); }
    };
    raf = requestAnimationFrame(step);
  }
  return live('wheel', h('div', { class: 'ad-wheel' },
    h('div', { class: 'ad-wheel-stage' }, canvas, h('span', { class: 'ad-wheel-pin', 'aria-hidden': 'true' })),
    facts,
    h('button', { class: 'btn btn-line', type: 'button', on: { click: spin } }, icon('refresh-cw'), 'Dene'), result), paint);
}

export async function renderRewards(ctx) {
  let weekly = await api.get('/api/admin/weekly');
  const standings = h('div'); const past = h('div');
  const chance = (s, all) => pct((Number(s.weight || 0) / (sumWeight(all) || 1)) * 100, 2);

  function paint() {
    replace(standings, table([
      { label: 'Oyuncu', render: (r) => h('span', { class: 'ad-row is-tight' }, h('span', { class: `ad-rank ${r.rank <= 3 ? `is-${r.rank}` : ''}` }, String(r.rank)), playerCell(r, { href: `#/users/${encodeURIComponent(r.uid)}` })) },
      { label: 'Harcama', num: true, render: (r) => mc(r.wagered) },
      { label: 'Oyun', num: true, render: (r) => fmtNum(r.games || 0) }
    ], weekly.current.slice(0, 20), { empty: 'Bu hafta henüz bahis yok.', emptyIcon: 'trophy', cls: 'is-scroll' }));
    replace(past, table([
      { label: 'Hafta', render: (w) => h('b', { class: 'num' }, w.weekKey) },
      { label: 'Durum', render: (w) => chip(w.status === 'done' ? 'Dağıtıldı' : w.status === 'running' ? 'Dağıtılıyor' : w.status, w.status === 'done' ? 'good' : 'warn') },
      { label: 'Kazananlar', wide: true, render: (w) => ((w.winners || []).length ? h('span', { class: 'ad-chips' }, w.winners.map((x) => h('a', { class: 'ad-chip', href: `#/users/${encodeURIComponent(x.uid)}` }, `${x.rank}. ${x.username}, ${mc(x.amount)}`))) : 'Koşulu sağlayan oyuncu yok') },
      { label: 'Tarih', render: (w) => when(w.finishedAt || w.startedAt) }
    ], weekly.history, { empty: 'Henüz dağıtılmış hafta yok.', emptyIcon: 'history' }));
  }
  const reload = async () => { const r = await api.get('/api/admin/weekly').catch(() => null); if (r && ctx.alive()) { weekly = r; paint(); } };
  paint();
  ctx.onRefresh(reload);

  const distribute = action('Geçen haftayı dağıt', { icon: 'gift', confirm: () => ({ title: `${weekly.previousWeekKey} ödüllerini dağıt`, body: 'Dağıtım normalde kendiliğinden yapılır. Hafta daha önce dağıtıldıysa ikinci kez ödeme yapılmaz.', confirmText: 'Dağıt' }),
    call: () => api.post('/api/admin/weekly/distribute', { weekKey: weekly.previousWeekKey }),
    after: ({ result: r }) => {
      if (r.skipped) toast(r.reason === 'disabled' ? { title: 'Dağıtılmadı', body: 'Haftalık yarış ayarlardan kapalı.', tone: 'error' } : { title: 'Bu hafta zaten dağıtılmış', body: 'Yeni ödeme yapılmadı.', tone: 'info' });
      else toast({ title: 'Dağıtım tamamlandı', body: r.winners.length ? `${r.winners.length} oyuncuya ödül verildi.` : 'Koşulu sağlayan oyuncu yoktu.', tone: 'ok' });
      return reload();
    } });

  return page('Ödüller ve çark', 'Günlük çark, kayıt ve doğrulama ödülleri, haftalık aktiflik yarışı.',
    card('Günlük çark', h('div', { class: 'ad-split is-wheel' },
      wheelPreview(ctx),
      h('div', { class: 'ad-stack' },
        grid(2, field('Durum', toggle('wheel', 'enabled', 'Çark açık')), field('Koşul', toggle('wheel', 'requireVerified', 'Yalnızca e-postası doğrulanmış oyuncular çevirebilir'))),
        rowsEditor('wheel', 'segments', {
          cols: [{ key: 'amount', label: 'Ödül (MC)', step: 50, min: 1 }, { key: 'weight', label: 'Ağırlık', step: 0.5, min: 0 }],
          derived: [{ label: 'Olasılık', of: chance }],
          add: () => ({ amount: 100, weight: 1 }), min: 4, max: 12, addLabel: 'Dilim ekle', note: 'Çark en az 4, en çok 12 dilimdir. Ağırlığı 0 olan dilim görünür ama çıkmaz.'
        }),
        saveBar('wheel', { note: 'Çark ayarında kaydedilmemiş değişiklik var', validate: () => (getPath(A.draft, 'wheel.segments').filter((s) => s.amount >= 1 && s.weight > 0).length < 4 ? 'Ağırlığı 0\'dan büyük en az 4 dilim olmalı.' : '') }))),
    { tone: 'wheel', icon: 'dices', sub: 'Her oyuncu günde bir kez çevirir.' }),
    card('Ödül ayarları', h('div', { class: 'ad-stack' },
      grid(2,
        field('Kayıt ödülü', num('rewards', 'signup', { min: 0, max: 1000000, step: 100, suffix: 'MC' }), 'Hesap oluşturulunca bir kez verilir.'),
        field('E-posta doğrulama ödülü', num('rewards', 'emailVerify', { min: 0, max: 1000000, step: 100, suffix: 'MC' }), 'E-posta doğrulanınca bir kez verilir.')),
      h('div', { class: 'ad-block' }, h('h3', { class: 'ad-h3' }, 'Haftalık aktiflik yarışı'),
        grid(4,
          field('Durum', toggle('rewards', 'weekly.enabled', 'Açık')),
          ...[0, 1, 2].map((i) => field(`${i + 1}. ödül`, num('rewards', `weekly.prizes.${i}`, { min: 0, step: 100, suffix: 'MC' })))),
        field('Ödüle girmek için en az haftalık harcama', num('rewards', 'weekly.minWager', { min: 0, step: 500, suffix: 'MC' }), 'Sıralama oyunlarda harcanan MC\'ye göre yapılır. Hafta Pazartesi 00.00\'da (TSİ) biter, ödüller kendiliğinden dağıtılır.')),
      saveBar('rewards', { note: 'Ödül ayarlarında kaydedilmemiş değişiklik var' })), { tone: 'weekly', icon: 'gift' }),
    grid(2,
      card('Bu haftanın sıralaması', standings, { tone: 'level', icon: 'trophy', sub: `${weekly.weekKey}, sıfırlanma ${when(weekly.resetsAt)}` }),
      card('Geçmiş haftalar', past, { tone: 'support', icon: 'history', actions: distribute })));
}

/* ============================== PROMOSYON KODLARI ============================== */
const PROMO_STATE = { active: ['Aktif', 'good'], inactive: ['Kapalı', ''], expired: ['Süresi doldu', 'warn'], exhausted: ['Tükendi', 'warn'] };
const DURATIONS = [[0, 'Süresiz'], [24, '24 saat'], [72, '3 gün'], [168, '7 gün'], [720, '30 gün']];
const plain = (attrs) => h('input', { class: 'input ad-input', type: 'number', min: '0', step: '1', ...attrs });

export async function renderPromos(ctx) {
  const listBox = h('div');
  let promos = [];
  const load = async () => {
    const r = await api.get('/api/admin/promos');
    if (!ctx.alive()) return;
    promos = r.promos;
    code.placeholder = `Boş bırakırsan: ${r.suggestion}`;
    replace(listBox, table([
      { label: 'Kod', render: (p) => h('span', { class: 'ad-two' }, h('button', { class: 'ad-code', type: 'button', title: 'Kodu kopyala', on: { click: () => copy(p.code) } }, p.code, icon('copy', 'i-xs')), p.note ? h('small', {}, p.note) : null) },
      { label: 'Ödül', num: true, render: (p) => mc(p.amount) },
      { label: 'Kullanım', num: true, render: (p) => h('span', { class: 'ad-use' }, `${fmtNum(p.uses)} / ${p.maxUses ? fmtNum(p.maxUses) : 'sınırsız'}`, p.maxUses ? h('span', { class: 'ad-meter' }, h('i', { style: { '--w': `${Math.min(100, (p.uses / p.maxUses) * 100)}%` } })) : null) },
      { label: 'Koşul', wide: true, render: (p) => [p.minLevel > 1 ? `Seviye ${p.minLevel}+` : '', p.requireVerified ? 'E-posta doğrulanmış' : ''].filter(Boolean).join(', ') || 'Herkes' },
      { label: 'Bitiş', render: (p) => (p.expiresAt ? when(p.expiresAt) : 'Süresiz') },
      { label: 'Durum', render: (p) => chip(...(PROMO_STATE[p.state] || [p.state])) },
      { label: '', render: (p) => h('span', { class: 'ad-row is-tight' },
        action(p.active ? 'Kapat' : 'Aç', { variant: 'btn-ghost', call: () => api.patch(`/api/admin/promos/${p.code}`, { active: !p.active }), ok: p.active ? 'Kod kapatıldı' : 'Kod açıldı', after: load }),
        h('button', { class: 'icon-btn', type: 'button', title: 'Düzenle', 'aria-label': `${p.code} kodunu düzenle`, on: { click: () => edit(p) } }, icon('pencil')),
        action('', { icon: 'users', title: 'Kullananlar', call: () => api.get(`/api/admin/promos/${p.code}/claims`), after: (r2) => showClaims(p, r2.claims) }),
        action('', { icon: 'trash-2', title: 'Sil', confirm: { title: `${p.code} silinsin mi?`, body: 'Kod silinir. Daha önce verilen ödüller geri alınmaz.', confirmText: 'Sil', danger: true }, call: () => api.del(`/api/admin/promos/${p.code}`), ok: 'Kod silindi', after: load })) }
    ], promos, { empty: 'Henüz promosyon kodu yok. Yukarıdan ilk kodunu oluştur.', emptyIcon: 'ticket' }));
  };
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast({ title: 'Kod kopyalandı', body: text, tone: 'ok', timeout: 2000 }); } catch (_) { toast({ title: 'Kopyalanamadı', body: `Kodu elle seç: ${text}`, tone: 'error' }); }
  }
  function showClaims(p, claims) {
    const m = openModal({ title: `${p.code} kodunu kullananlar`, wide: true, content: h('div', { class: 'ad-stack' }, table([
      { label: 'Oyuncu', render: (x) => h('a', { class: 'ad-link', href: `#/users/${encodeURIComponent(x.uid)}`, on: { click: () => m.close() } }, x.username || x.uid) },
      { label: 'Tutar', num: true, render: (x) => mc(x.amount) },
      { label: 'Tarih', render: (x) => when(x.at) }
    ], claims, { empty: 'Bu kod henüz kullanılmadı.', emptyIcon: 'ticket', cls: 'is-scroll' }), claims.length ? h('p', { class: 'ad-hint' }, `${fmtNum(claims.length)} oyuncuya toplam ${mc(claims.reduce((a, x) => a + x.amount, 0))} verildi.`) : null) });
  }
  function edit(p) {
    const amount = plain({ min: '1', value: String(p.amount) }); const max = plain({ value: String(p.maxUses) }); const lvl = plain({ min: '1', value: String(p.minLevel) });
    const until = h('select', { class: 'input ad-input' }, h('option', { value: 'keep' }, p.expiresAt ? `Değiştirme (${when(p.expiresAt)})` : 'Değiştirme (süresiz)'), DURATIONS.map(([v, l]) => h('option', { value: String(v) }, v ? `Şimdiden itibaren ${l}` : l)));
    const ver = h('input', { type: 'checkbox', checked: p.requireVerified }); const memo = h('input', { class: 'input ad-input', type: 'text', maxlength: '120', value: p.note });
    openModal({ title: `${p.code} kodunu düzenle`, wide: true,
      content: h('div', { class: 'ad-stack' }, grid(2, field('Ödül (MC)', amount), field('Kullanım limiti', max, `Şu ana kadar ${fmtNum(p.uses)} kullanıldı. 0 = sınırsız`), field('En düşük seviye', lvl), field('Geçerlilik', until)), field('Not', memo), switchRow(ver, 'Yalnızca e-postası doğrulanmış oyuncular kullanabilir')),
      actions: [{ label: 'Vazgeç', variant: 'btn-ghost' }, { label: 'Kaydet', variant: 'btn-gold', onClick: async (close, btn) => {
        const patch = { amount: Number(amount.value), maxUses: Number(max.value), minLevel: Number(lvl.value), requireVerified: ver.checked, note: memo.value };
        if (until.value !== 'keep') patch.expiresAt = Number(until.value) ? Date.now() + Number(until.value) * 3600000 : 0;
        if (await run(btn, () => api.patch(`/api/admin/promos/${p.code}`, patch), 'Kod güncellendi')) { close(); load(); }
      } }] });
  }

  const code = h('input', { class: 'input ad-input', type: 'text', maxlength: '24', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' });
  const amount = plain({ min: '1', value: '500' }); const maxUses = plain({ value: '100' }); const minLevel = plain({ min: '1', value: '1' });
  const hours = h('select', { class: 'input ad-input' }, DURATIONS.map(([v, l]) => h('option', { value: String(v), selected: v === 168 }, l)));
  const verified = h('input', { type: 'checkbox', checked: A.config?.promo?.requireVerified !== false });
  const note = h('input', { class: 'input ad-input', type: 'text', maxlength: '120', placeholder: 'Örn. Instagram çekilişi' });
  const form = h('form', { class: 'ad-stack', on: { submit: async (e) => {
    e.preventDefault();
    const r = await run(e.submitter, () => api.post('/api/admin/promos', { code: code.value.trim() || undefined, amount: Number(amount.value), maxUses: Number(maxUses.value), minLevel: Number(minLevel.value), durationHours: Number(hours.value), requireVerified: verified.checked, note: note.value }));
    if (!r) return;
    toast({ title: `${r.promo.code} oluşturuldu`, body: 'Kodu oyuncularla paylaşabilirsin.', tone: 'ok', timeout: 8000, actions: [{ label: 'Kopyala', primary: true, onClick: () => copy(r.promo.code) }] });
    code.value = ''; note.value = '';
    load();
  } } },
  grid(3, field('Kod', code, 'Harf, rakam, - ve _ kullanılabilir; 4 ile 24 karakter'), field('Ödül (MC)', amount), field('Kullanım limiti', maxUses, '0 = sınırsız')),
  grid(3, field('En düşük seviye', minLevel), field('Geçerlilik', hours), field('Not', note, 'Yalnızca panelde görünür')),
  h('div', { class: 'ad-row is-between' }, switchRow(verified, 'Yalnızca e-postası doğrulanmış oyuncular kullanabilir'),
    h('button', { class: 'btn btn-gold', type: 'submit' }, icon('plus'), 'Kodu oluştur')));
  await load();
  ctx.onRefresh(() => load().catch(() => null));
  return page('Promosyon kodları', 'Her oyuncu bir kodu yalnızca bir kez kullanabilir. Verilen ödüller hesap hareketlerine yazılır.',
    card('Yeni kod', form, { tone: 'promo', icon: 'square-plus' }),
    card('Kodlar', listBox, { tone: 'promo', icon: 'ticket', actions: csvButton('promosyon-kodlari', [
      { label: 'Kod', value: (p) => p.code }, { label: 'Ödül (MC)', value: (p) => p.amount }, { label: 'Kullanım', value: (p) => p.uses }, { label: 'Limit', value: (p) => p.maxUses || 'sınırsız' },
      { label: 'En düşük seviye', value: (p) => p.minLevel }, { label: 'E-posta doğrulama', value: (p) => (p.requireVerified ? 'evet' : 'hayır') }, { label: 'Bitiş', value: (p) => stamp(p.expiresAt) || 'süresiz' }, { label: 'Durum', value: (p) => PROMO_STATE[p.state]?.[0] || p.state }, { label: 'Not', value: (p) => p.note }
    ], () => promos) }),
    card('Genel kural', h('div', { class: 'ad-stack' }, toggle('promo', 'requireVerified', 'Yeni kodlarda e-posta doğrulaması varsayılan olarak istensin'), saveBar('promo')), { tone: 'support', icon: 'shield-check' }));
}

/* ============================== SEVİYE ============================== */
/** Sunucudaki seviye eğrisiyle aynı hesap (server/services/levels.js buildCurve). */
function curveOf({ base, growth, maxLevel }) {
  const rows = []; let threshold = 0;
  for (let level = 1; level <= maxLevel; level += 1) {
    const need = level >= maxLevel ? 0 : Math.max(100, Math.round((base * (1 + growth / 100) ** (level - 1)) / 100) * 100);
    rows.push({ level, need, threshold });
    threshold += need;
  }
  return rows;
}
const TIERS = [[1, 'Bronz'], [10, 'Gümüş'], [25, 'Altın'], [45, 'Platin'], [65, 'Elmas'], [85, 'Kraliyet']];
const tierOf = (level) => TIERS.filter(([from]) => level >= from).pop()[1];
const short = (n) => (n >= 1e6 ? `${(Math.round(n / 1e5) / 10).toLocaleString('tr-TR')} Mn` : fmtNum(n));

export async function renderLevels() {
  const draft = () => { const l = A.draft.levels; return { base: Math.max(100, Number(l.base) || 4000), growth: Math.max(0, Number(l.growth) || 0), maxLevel: Math.min(500, Math.max(10, Math.trunc(Number(l.maxLevel) || 100))) }; };
  const facts = live('levels', h('div', { class: 'ad-slot' }), (el) => {
    const rows = curveOf(draft());
    replace(el, grid(4,
      stat('2. seviyeye', mc(rows[0].need), { tone: 'pisti', icon: 'flag', sub: `1.000 MC harcama ${pct((1000 / rows[0].need) * 100, 2)} ilerletir` }),
      stat('10. seviyeye toplam', `${short(rows[9].threshold)} MC`, { tone: 'chess', icon: 'medal', sub: 'Gümüş kademe başlar' }),
      rows[24] ? stat('25. seviyeye toplam', `${short(rows[24].threshold)} MC`, { tone: 'weekly', icon: 'crown', sub: 'Altın kademe başlar' }) : null,
      stat('Son seviyeye toplam', `${short(rows[rows.length - 1].threshold)} MC`, { tone: 'wheel', icon: 'trophy', sub: `Seviye ${rows.length}` })));
  });
  let drawn = false;
  const chart = live('levels', h('div'), (el) => {
    const rows = curveOf(draft()).filter((r) => r.need);
    replace(el, trendChart({ height: 220, animate: !drawn, name: 'Seviye başına gereken harcama', format: mc, points: rows.map((r) => ({ x: `Seviye ${r.level}`, v: r.need })), marks: TIERS.slice(1).filter(([from]) => from < rows.length).map(([from, label]) => ({ i: from - 1, label })) }));
    drawn = true;
  });
  const list = live('levels', h('div'), (el) => {
    const rows = curveOf(draft());
    const pick = new Set([1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 45, 50, 60, 65, 70, 80, 85, 90, 100, 150, 200, 300, 400, 500, rows.length]);
    replace(el, table([
      { label: 'Seviye', render: (r) => h('b', { class: 'num' }, String(r.level)) },
      { label: 'Kademe', render: (r) => tierOf(r.level) },
      { label: 'Bu seviyede gereken', num: true, render: (r) => (r.need ? mc(r.need) : 'Son seviye') },
      { label: '1.000 MC ilerletir', num: true, render: (r) => (r.need ? pct((1000 / r.need) * 100, 2) : '—') },
      { label: 'Bu seviyeye kadar toplam', num: true, render: (r) => mc(r.threshold) }
    ], rows.filter((r) => pick.has(r.level)), { cls: 'is-scroll' }));
  });
  return page('Seviye sistemi', 'XP yok: seviye yalnızca oyunlarda harcanan MC ile yükselir. Çerçeveler ve bot zorluğu seviyeye bağlıdır.',
    facts,
    card('Eğri', h('div', { class: 'ad-stack' },
      grid(3,
        field('1. seviyede gereken harcama', num('levels', 'base', { min: 1000, max: 1000000, step: 100, suffix: 'MC' }), '4.000 MC seçilirse her 1.000 MC harcama barı %25 ilerletir.'),
        field('Seviye başına artış', num('levels', 'growth', { min: 0, max: 50, step: 0.5, suffix: '%' }), 'Her seviye bir öncekinden bu oranda fazla harcama ister.'),
        field('En yüksek seviye', num('levels', 'maxLevel', { min: 10, max: 500, step: 1 }))),
      chart,
      h('div', { class: 'ad-alert' }, icon('info'), 'Eğri kaydedilince bütün oyuncuların seviyesi toplam harcamalarına göre yeniden hesaplanır.'),
      saveBar('levels', { note: 'Seviye eğrisinde kaydedilmemiş değişiklik var', confirm: () => ({ title: 'Yeni eğri yayına alınsın mı?', body: 'Bütün oyuncuların seviyesi toplam harcamalarına göre hemen yeniden hesaplanır. Bazı oyuncuların seviyesi değişebilir.', confirmText: 'Yayına al' }) })), { tone: 'level', icon: 'chart-line', sub: 'Yazdıkça güncellenen önizleme: her seviyede gereken harcama' }),
    card('Seviye tablosu', list, { tone: 'weekly', icon: 'list' }));
}

/* ============================== HESAP HAREKETLERİ ============================== */
export const ledgerNote = (r) => [r.meta?.note || r.meta?.code || r.meta?.weekKey || r.meta?.game || '', r.actor?.email ? `(${r.actor.email})` : ''].filter(Boolean).join(' ');
export const signed = (n) => h('span', { class: `num ${n >= 0 ? 'is-pos' : 'is-neg'}` }, `${n >= 0 ? '+' : '−'}${fmtNum(Math.abs(n))}`);

export async function renderLedger(ctx) {
  let rows = []; let more = false; let labels = {}; let reason = '';
  const listBox = h('div'); const facts = h('div', { class: 'ad-slot' });
  const pick = h('select', { class: 'input ad-input', 'aria-label': 'İşlem türü' });
  const shownRows = () => rows.filter((r) => !reason || r.reason === reason);
  const older = action('Daha eskileri yükle', { icon: 'chevron-down', call: () => fetchPage(rows[rows.length - 1]?.at), after: () => paint() });
  async function fetchPage(before) {
    const r = await api.get(`/api/admin/ledger?limit=100${before ? `&before=${before}` : ''}`);
    const seen = new Set(before ? rows.map((x) => x.id) : []);
    rows = before ? [...rows, ...r.entries.filter((x) => !seen.has(x.id))] : r.entries;
    more = r.more; labels = r.reasons;
    return r;
  }
  function paint() {
    const list = shownRows();
    const plus = list.filter((r) => r.delta > 0).reduce((a, r) => a + r.delta, 0);
    const minus = list.filter((r) => r.delta < 0).reduce((a, r) => a - r.delta, 0);
    replace(facts, grid(4,
      stat('Listelenen hareket', '', { n: list.length, key: 'lg:n', tone: 'social', icon: 'list', sub: rows.length ? `${when(rows[rows.length - 1].at)} sonrası` : '' }),
      stat('Oyunculara verilen', '', { n: plus, key: 'lg:plus', format: mc, tone: 'pisti', icon: 'trending-up' }),
      stat('Hesaplardan düşülen', '', { n: minus, key: 'lg:minus', format: mc, tone: 'crash', icon: 'minus' }),
      stat('Net', '', { n: plus - minus, key: 'lg:net', format: mc, tone: 'level', icon: 'wallet' })));
    replace(pick, h('option', { value: '' }, 'Tüm işlemler'), Object.entries(labels).map(([k, l]) => h('option', { value: k, selected: k === reason }, l)));
    replace(listBox, table([
      { label: 'Tarih', render: (r) => when(r.at) },
      { label: 'Oyuncu', render: (r) => h('a', { class: 'ad-link', href: `#/users/${encodeURIComponent(r.uid)}` }, r.username || r.uid) },
      { label: 'İşlem', render: (r) => r.label },
      { label: 'Tutar', num: true, render: (r) => signed(r.delta) },
      { label: 'Yeni bakiye', num: true, render: (r) => mc(r.balanceAfter) },
      { label: 'Not', wide: true, render: (r) => h('span', { class: 'ad-clip' }, ledgerNote(r) || '—') }
    ], list, { empty: reason ? 'Yüklenen hareketler içinde bu türden kayıt yok.' : 'Henüz hareket yok.', emptyIcon: 'wallet' }));
    older.hidden = !more;
  }
  await fetchPage();
  paint();
  pick.addEventListener('change', () => { reason = pick.value; paint(); });
  ctx.onRefresh(async () => { try { await fetchPage(); if (ctx.alive()) paint(); } catch (_) { /* mevcut liste kalır */ } });
  return page('Hesap hareketleri', 'Ödül, promosyon, iade ve yönetici işlemleriyle değişen bakiyeler. Oyun bahisleri oyuncu ayrıntısındaki istatistiklerde yer alır.',
    facts,
    card('Hareketler', h('div', { class: 'ad-stack' }, h('div', { class: 'ad-toolbar' }, pick), listBox, h('div', { class: 'ad-row is-center' }, older)), { tone: 'pisti', icon: 'wallet', actions: csvButton('hesap-hareketleri', [
      { label: 'Tarih', value: (r) => stamp(r.at) }, { label: 'UID', value: (r) => r.uid }, { label: 'Oyuncu', value: (r) => r.username }, { label: 'İşlem', value: (r) => r.label }, { label: 'Kod', value: (r) => r.reason },
      { label: 'Tutar (MC)', value: (r) => Number(r.delta) || 0 }, { label: 'Yeni bakiye (MC)', value: (r) => Number(r.balanceAfter) || 0 }, { label: 'Not', value: ledgerNote }
    ], shownRows) }));
}
