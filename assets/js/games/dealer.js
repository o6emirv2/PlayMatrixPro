/*
 * Canlı krupiye: stüdyo görüntüsünün üstünde oynayan kısa sahneler, krupiyenin sesi ve masadaki kartlar.
 *
 * Görüntü: bütün stüdyo tek sabit resimdir (plate.webp); hareket eden bölge (CAST) resmin üstüne video olarak oturur.
 * Her sahne aynı nötr duruşta başlar ve biter, bu yüzden art arda oynarken ek yeri görünmez. Sahneler sayfa açılırken
 * bütün olarak indirilir (blob), oynarken ağ beklenmez. Video oynatılamazsa sabit krupiye kalır, oyun aynen sürer.
 * Kartlar: masa düzlemi (mm) resme FELT matrisiyle oturtulur. Videodaki kart yerine varınca aynı noktada bu kart görünür.
 * Görüntü, sahne süreleri ve matris aynı 3B sahneden üretilmiştir; biri değişirse hepsi birlikte yenilenir.
 */
import { h, qs } from '../core/dom.js?v=10';
import { sound } from '../core/sound.js?v=10';
import { cardEl, backEl } from './cards.js?v=10';
import { LINES, FILES } from './dealer-lines.js?v=10';

const BASE = '/assets/media/blackjack/';
const PLATE_W = 2400; const PLATE_H = 1264;
const FELT = [0.749654561, 0, 0, 0, -0.374771736, 0.103603576, 0, -0.000312309771, 0, 0, 1, 0, 1200, 654.062966, 0, 1];
/** Açılışta ilk gerekenler önde; ötekiler oyun açıldıktan sonra iner. */
const CLIPS = ['bekle1', 'kartO', 'kartK', 'ac', 'kapa', 'sor', 'cevir', 'topla', 'say', 'tebrik', 'kaybet', 'bak', 'konus1', 'konus2', 'konus3', 'kapa2', 'bekle2', 'bekle3', 'selam'];
const FIRST = 3;
const IDLE = ['bekle1', 'bekle2', 'bekle3'];
/** Sahnede dudakların oynadığı aralık: [başladığı an (ms), süresi (sn)]. */
const TALK = {
  selam: [300, 0.87], ac: [280, 1.79], kapa: [300, 1.2], sor: [260, 1], tebrik: [260, 1.46], kaybet: [260, 1], bak: [180, 1.1],
  kapa2: [260, 1.95], say: [160, 0.68], konus1: [160, 1.2], konus2: [180, 1.85], konus3: [180, 2.6]
};
/** Yalnızca konuşulan sahneler, kısadan uzuna: söz, hareketli sahnenin dudaklarından uzunsa süresi yeten biri oynar. */
const SPEAKERS = ['say', 'konus1', 'konus2', 'konus3'];
/** Aynı hareketin uzun söze uyan biçimi. */
const LONGER = { kapa: 'kapa2' };
/** Sahnede kartın masaya değdiği, kapalı kartın kaldırıldığı an (ms). */
const LAND = { kartO: 860, kartK: 760, cevir: 510 };
/** Videodaki kartın masaya değdiği yer (mm). Video yoksa kart ayakkabıdan gelir. */
const DROP = { d: [-35, 335], m: [0, 665] };
const SHOE = [430, 342]; const TRAY = [-565, 235];
const CARD_W = 63.5; const CARD_H = 88.9;

/* ------------------------------ Sahne oynatıcı ------------------------------ */
const POOL = 4;
const urls = new Map();
const videos = [];
let shown = null; let turn = 0; let layer = 1; let blocked = false; let idleAt = 0;

const makeVideo = () => {
  const v = h('video', { muted: true, playsinline: true, preload: 'auto', disablepictureinpicture: true, disableremoteplayback: true });
  v.muted = true; // öznitelik tek başına yeterli değil: betikle eklenen videoda ses açık sayılır
  // Sahne nötr duruşta biter; hemen ardından yeni bir hareket gelecekse araya bekleme sahnesi girmez
  v.addEventListener('ended', () => { const at = turn; setTimeout(() => { if (v === shown && at === turn) idle(); }, 140); });
  return v;
};

/** İlk kare gerçekten ekrana çizilince çözülür. */
const firstFrame = (v) => new Promise((resolve) => {
  const t = setTimeout(resolve, 600);
  const done = () => { clearTimeout(t); resolve(); };
  if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(done); else v.addEventListener('timeupdate', done, { once: true });
});

/** Sahneyi görünmeyen bir videoya hazırlar. */
function prepare(name) {
  if (!urls.has(name)) return null;
  const ready = videos.find((v) => v.dataset.clip === name && v !== shown) || (shown?.dataset.clip === name ? shown : null);
  if (ready) { ready.usedAt = performance.now(); return ready; }
  const v = videos.filter((x) => x !== shown).sort((a, b) => (a.usedAt || 0) - (b.usedAt || 0))[0];
  v.usedAt = performance.now();
  v.dataset.clip = name;
  v.src = urls.get(name);
  return v;
}

/** Sahneyi oynatır; ilk karesi göründüğünde true döner. Araya yeni sahne girerse ya da video açılamazsa false. */
async function play(name, fade = 150) {
  const mine = ++turn;
  const v = prepare(name);
  if (!v || document.hidden) return false;
  try {
    if (v.currentTime > 0) v.currentTime = 0;
    await v.play();
  } catch (_) { if (mine === turn) blocked = true; return false; } // düşük güç kipi: ilk dokunuşta yeniden denenir
  await firstFrame(v);
  if (mine !== turn) { if (v !== shown) v.pause(); return false; }
  blocked = false;
  const old = shown;
  shown = v;
  v.style.zIndex = String(++layer);
  v.classList.add('is-on');
  if (old && old !== v) {
    v.animate([{ opacity: 0 }, { opacity: 1 }], { duration: fade, easing: 'linear' });
    setTimeout(() => { if (old !== shown) { old.pause(); old.classList.remove('is-on'); } }, fade + 40);
  }
  return true;
}

/** Bekleme: krupiye nefes alır, etrafına bakar; aynı sahne art arda gelmez. */
function idle() {
  const list = IDLE.filter((n) => urls.has(n));
  if (!list.length) return;
  idleAt += 1;
  play(list[idleAt % list.length]);
}

/* ------------------------------ Konuşma ------------------------------ */
const files = []; // inen ses dosyaları: 0 temel sözler, 1 ekler
const heard = new Map(); // durum → son söylenenler
const ready = new Map(); // son çözülen sözler
const talk = { until: 0, level: 0, stop: () => null };
let onLine = () => null; let serial = 0; let after = Promise.resolve();
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const talking = () => talk.until > performance.now();

/** Durum için söz seçer: aynı söz art arda gelmez. max: en uzun süre (sn). Ek dosya inmediyse temel sözlerden seçilir. */
function pick(key, max = Infinity) {
  const have = (LINES[key] || []).filter(([file]) => !file || files[file]);
  const fit = have.filter((x) => x[3] <= max);
  const pool = fit.length ? fit : [...have].sort((x, y) => x[3] - y[3]).slice(0, 1);
  const past = heard.get(key) || [];
  const fresh = pool.filter((x) => !past.includes(x));
  const list = fresh.length ? fresh : pool;
  const line = list[Math.floor(Math.random() * list.length)];
  if (line) heard.set(key, [line, ...past].slice(0, Math.floor(have.length / 2)));
  return line;
}

/** Sözün sesi; her söz dosyanın içinde başlı başına bir kayıttır. */
function voiceOf(ctx, line) {
  let job = ready.get(line);
  if (!job) {
    const [file, start, size] = line;
    job = ctx.decodeAudioData(files[file].slice(start, start + size)).catch(() => null);
    ready.set(line, job);
    if (ready.size > 24) ready.delete(ready.keys().next().value);
  }
  return job;
}

/**
 * Sözü söyler. level: 2 oyunun kendisi (kart, sonuç), 1 soru ve duyuru, 0 sohbet. Krupiye konuşurken önceliği düşük söz
 * ve sohbet atlanır; süren söz bitmek üzereyse beklenir, değilse kesilir. Ses kapalıyken de yazısı görünür.
 */
function speak(line, delay, level) {
  const now = performance.now(); let at = now + delay;
  if (talk.until > at) {
    if (!level || level < talk.level) return;
    if (talk.until - at < 700) at = talk.until + 60; else talk.stop();
  }
  let source = null; let over = false;
  const shown = setTimeout(() => onLine(line[4]), at - now);
  talk.until = at + line[3] * 1000; talk.level = level;
  talk.stop = () => { over = true; clearTimeout(shown); try { source?.stop(); } catch (_) { /* henüz başlamadı */ } };
  const ctx = sound.context;
  if (ctx?.state !== 'running' || !files[line[0]]) return;
  const start = ctx.currentTime + (at - now) / 1000;
  voiceOf(ctx, line).then((buffer) => {
    if (over || !buffer || ctx.currentTime - start > 0.8) return; // kesildi ya da söz çoktan geçti
    source = ctx.createBufferSource(); source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(Math.max(start, ctx.currentTime));
  });
}

/** Sözün süresine uyan sahne. Kart sahnelerinde dudak oynamaz, söz üstüne konuşulur. */
function sceneFor(name, seconds) {
  const fits = (n) => seconds <= TALK[n][1] + 0.3;
  if (!TALK[name] || fits(name)) return name;
  const list = [LONGER[name], ...SPEAKERS].filter((n) => urls.has(n));
  return list.find(fits) || list.at(-1) || name;
}

async function perform(name, key, { level = 1, max } = {}) {
  if (key && talking() && (!level || level < talk.level)) { if (TALK[name]) return false; key = ''; } // sözsüz dudak oynamasın
  const line = key ? pick(key, max) : null;
  const scene = line ? sceneFor(name, line[3]) : name;
  const ok = await play(scene);
  if (line) speak(line, ok ? TALK[scene]?.[0] || 0 : 0, level);
  return ok;
}

/* ------------------------------ Masadaki kartlar ------------------------------ */
const felt = new Map(); // anahtar: sıra + kaçıncı kart (ör. d0, m2)
let feltEl; let plateEl;

const place = ([x, y], extra = '') => `translate(${(x - CARD_W / 2).toFixed(1)}px, ${(y - CARD_H / 2).toFixed(1)}px) ${extra}`.trim();
const face = (code) => (code ? cardEl(code, { plain: true }) : backEl());

/** Sıradaki i. kartın yeri: krupiyenin kartları (d) önünde, ortak kartlar (m) çerçevenin içinde yan yana. */
function spot(row, i, n) {
  const [y, wide, gap] = row === 'd' ? [335, 168, 70] : [665, 226, 42];
  const s = n > 1 ? Math.min(gap, (wide - CARD_W) / (n - 1)) : 0;
  return [(i - (n - 1) / 2) * s, y];
}

/** Masadaki kartları istenen dizilişe getirir. cards: { d: krupiye, m: ortak kartlar }; null kart kapalıdır. */
function layCards(cards, { shoe = false, jump = false } = {}) {
  const keep = new Set();
  for (const row of ['d', 'm']) {
    const list = cards[row];
    list.forEach((code, i) => {
      const key = row + i; keep.add(key);
      const to = spot(row, i, list.length);
      const old = felt.get(key);
      if (!old) {
        const el = h('div', { class: 'bj-fc' }, face(code));
        el.style.transform = place(to);
        feltEl.append(el);
        felt.set(key, { el, code, to });
        if (jump) return;
        el.animate([{ transform: place(shoe ? SHOE : DROP[row]) }, { transform: place(to) }], { duration: shoe ? 420 : 260, easing: 'cubic-bezier(.2, .8, .3, 1)' });
        return;
      }
      if (old.code !== code) { old.code = code; if (jump) old.el.replaceChildren(face(code)); else flip(old, code); }
      if (old.to[0] !== to[0] || old.to[1] !== to[1]) {
        if (!jump) old.el.animate([{ transform: place(old.to) }, { transform: place(to) }], { duration: 260, easing: 'ease-out' });
        old.to = to; old.el.style.transform = place(to);
      }
    });
  }
  for (const [key, c] of felt) if (!keep.has(key)) { c.el.remove(); felt.delete(key); }
}

/** Kapalı kart uzak kenarından kaldırılıp çevrilir. */
function flip(c, code) {
  const at = c.to;
  c.el.animate([{ transform: place(at) }, { transform: place([at[0] + 10, at[1] - 26], 'scale(1.16, .06)') }], { duration: 130, easing: 'ease-in' }).finished
    .then(() => { c.el.replaceChildren(face(code)); c.el.animate([{ transform: place([at[0] + 10, at[1] - 26], 'scale(1.16, .06)') }, { transform: place(at) }], { duration: 150, easing: 'ease-out' }); }).catch(() => null);
}

/** Krupiye kapalı kartın kendine yakın kenarını kaldırıp bakar. */
function peekCard() {
  const c = felt.get('d1');
  if (!c) return;
  const flat = place(c.to); const up = place([c.to[0], c.to[1] - 5], 'scale(1.03, 1.12)');
  c.el.animate([{ transform: flat }, { transform: flat, offset: 0.3 }, { transform: up, offset: 0.42 }, { transform: up, offset: 0.66 }, { transform: flat, offset: 0.76 }, { transform: flat }], { duration: 1700 });
}

/** Kartlar önce ortada birleşir, sonra elle atık kutusuna gider. */
function sweepCards() {
  const list = [...felt.values()]; felt.clear();
  list.forEach(({ el, to }, i) => {
    const mid = [-6 + i * 3, 452 - i * 2];
    el.animate([
      { transform: place(to), offset: 0 }, { transform: place(to), offset: 0.33, easing: 'ease-in-out' }, { transform: place(mid), offset: 0.62 },
      { transform: place(mid), offset: 0.7, opacity: 1, easing: 'ease-in-out' }, { transform: place(TRAY, 'rotate(18deg)'), offset: 0.96, opacity: 1 }, { transform: place(TRAY, 'rotate(18deg)'), offset: 1, opacity: 0 }
    ], { duration: 1600, fill: 'forwards' }).finished.then(() => el.remove(), () => el.remove());
  });
}

function fit() {
  const s = plateEl.clientWidth / PLATE_W;
  feltEl.style.transform = `scale(${s}) matrix3d(${FELT.join()})`;
}

/* ------------------------------ İndirme ------------------------------ */
async function fetchClip(name, ext) {
  try {
    const res = await fetch(`${BASE}${name}.${ext}`);
    if (res.ok) urls.set(name, URL.createObjectURL(await res.blob()));
  } catch (_) { /* sahne inmediyse krupiye beklemede kalır */ }
}

async function fetchVoice(i) {
  try {
    const res = await fetch(BASE + FILES[i]);
    if (res.ok) files[i] = await res.arrayBuffer();
  } catch (_) { /* ses inmediyse sözler yalnızca yazıyla görünür */ }
}

/** caption: söylenen sözün yazısını gösterir. */
function load(caption) {
  onLine = caption;
  plateEl = qs('#bjPlate'); feltEl = qs('#bjFelt');
  const cast = qs('#bjCast');
  for (let i = 0; i < POOL; i += 1) videos.push(makeVideo());
  cast.append(...videos);
  new ResizeObserver(fit).observe(plateEl);
  fit();
  const set = qs('#bjSet');
  const plate = new Image(); plate.src = `${BASE}plate.webp`;
  const ext = videos[0].canPlayType('video/mp4; codecs="avc1.64001f"') ? 'mp4' : 'webm';
  const saver = !!navigator.connection?.saveData;
  const first = Promise.all([
    plate.decode().then(() => { set.src = plate.src; }).catch(() => null),
    ...(saver ? [] : CLIPS.slice(0, FIRST).map((n) => fetchClip(n, ext)))
  ]);
  first.then(async () => {
    await fetchVoice(0);
    if (saver) return;
    for (const n of CLIPS.slice(FIRST)) { await fetchClip(n, ext); if (n === 'kaybet') await fetchVoice(1); }
  });
  // Düşük güç kipinde video ancak dokunuşla başlar: ilk dokunuş bütün oynatıcıları açar
  const unlock = () => {
    if (!blocked) return;
    blocked = false;
    for (const v of videos) v.play().then(() => { if (v !== shown) v.pause(); }, () => null);
    idle();
  };
  for (const ev of ['pointerup', 'click']) document.addEventListener(ev, unlock, true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) idle(); });
  return first;
}

export const dealer = {
  load, idle, prepare, layCards, peekCard, sweepCards,
  /** Oynayan sahnede kartın masaya değdiği ana kadar bekler. */
  reach: (name) => new Promise((resolve) => { setTimeout(resolve, Math.max(0, LAND[name] - shown.currentTime * 1000)); }),
  /** Sahneyi ve varsa sözünü hemen oynatır; dönüş: sahne göründü mü. Bekleyen sözlerden vazgeçilir. */
  act(name, key = '', opts) { serial += 1; return perform(name, key, opts); },
  /** Krupiye süren sözünü bitirince oynar; araya yeni bir hareket girerse atlanır. */
  follow(name, key, opts) {
    const mine = serial;
    after = after.then(async () => {
      while (mine === serial && talking()) await sleep(Math.min(150, talk.until - performance.now() + 30));
      if (mine === serial) await perform(name, key, opts);
    });
  },
  /** Sırada bekleyen sorudan vazgeçer: oyuncu kararını verdi. */
  hush() { serial += 1; },
  /** Sahneyi değiştirmeden konuşur (kart dağıtırken). */
  say(key, { level = 1, max } = {}) { const line = pick(key, max); if (line) speak(line, 0, level); }
};
