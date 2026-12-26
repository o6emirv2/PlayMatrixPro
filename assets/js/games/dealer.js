/*
 * Canlı krupiye: stüdyo görüntüsünün üstünde oynayan kısa sahneler, krupiyenin sesi ve masadaki kartlar.
 *
 * Görüntü: bütün stüdyo tek sabit resimdir (plate.webp); hareket eden bölge (CAST) resmin üstüne video olarak oturur.
 * Her sahne aynı nötr duruşta başlar ve biter, bu yüzden art arda oynarken ek yeri görünmez. Sahneler sayfa açılırken
 * bütün olarak indirilir (blob), oynarken ağ beklenmez. Video oynatılamazsa sabit krupiye kalır, oyun aynen sürer.
 * Kartlar: masa düzlemi (mm) resme FELT matrisiyle oturtulur. Videodaki kart yerine varınca aynı noktada bu kart görünür.
 * Görüntü, sahne süreleri ve matris aynı 3B sahneden üretilmiştir; biri değişirse hepsi birlikte yenilenir.
 */
import { h, qs } from '../core/dom.js?v=8';
import { sound } from '../core/sound.js?v=8';
import { cardEl, backEl } from './cards.js?v=8';

const BASE = '/assets/media/blackjack/';
const PLATE_W = 2400; const PLATE_H = 1264;
const FELT = [0.749654561, 0, 0, 0, -0.374771736, 0.103603576, 0, -0.000312309771, 0, 0, 1, 0, 1200, 654.062966, 0, 1];
/** Açılışta ilk gerekenler önde; ötekiler oyun açıldıktan sonra iner. */
const CLIPS = ['bekle1', 'kartO', 'kartK', 'ac', 'kapa', 'sor', 'cevir', 'topla', 'say', 'tebrik', 'kaybet', 'bekle2', 'bekle3', 'selam'];
const FIRST = 3;
const IDLE = ['bekle1', 'bekle2', 'bekle3'];
/** Krupiyenin sözleri: [ses dosyasındaki yeri (sn), süresi (sn), yazısı]. */
const LINES = {
  hello: [0.25, 0.871, 'Hoş geldiniz.'], open: [1.371, 1.787, 'Bahislerinizi yapın, lütfen.'], last: [3.408, 1.237, 'Son bahisler.'],
  close: [4.895, 1.198, 'Bahisler kapandı.'], ask: [6.343, 0.993, 'Kararınızı verin.'], ins: [7.586, 1.599, 'Sigorta ister misiniz?'],
  win: [9.435, 1.461, 'Tebrikler, kazandınız!'], lose: [11.146, 1.003, 'Krupiye kazandı.'], push: [12.399, 0.775, 'Beraberlik.'],
  bj: [13.424, 0.667, 'BlackJack!'], dbj: [14.341, 1.387, 'Krupiye BlackJack yaptı.'], bust: [15.978, 0.864, 'Krupiye battı!'],
  pbust: [17.092, 1.018, 'Oyuncu battı.'], six: [18.36, 1.519, 'Altı kart, kazandınız!'],
  n4: [20.129, 0.459, 'Dört.'], n5: [20.837, 0.816, 'Toplam beş.'], n6: [21.903, 0.316, 'Altı.'], n7: [22.469, 0.342, 'Yedi.'], n8: [23.062, 0.548, 'Sekiz.'], n9: [23.859, 0.522, 'Dokuz.'],
  n10: [24.632, 0.664, 'Toplam on.'], n11: [25.546, 0.55, 'On bir.'], n12: [26.346, 0.691, 'On iki.'], n13: [27.287, 0.502, 'On üç.'], n14: [28.039, 0.642, 'On dört.'], n15: [28.931, 0.623, 'On beş.'],
  n16: [29.804, 0.511, 'On altı.'], n17: [30.565, 0.658, 'On yedi.'], n18: [31.474, 0.692, 'On sekiz.'], n19: [32.416, 0.746, 'On dokuz.'], n20: [33.412, 0.834, 'Toplam yirmi.'], n21: [34.496, 0.669, 'Yirmi bir.']
};
/** Sahnede sözün başladığı an (ms). */
const SPEECH = { selam: 300, ac: 280, kapa: 300, sor: 260, tebrik: 260, kaybet: 260, say: 160 };
/** Sahnede kartın masaya değdiği, kapalı kartın kaldırıldığı an (ms). */
const LAND = { kartO: 860, kartK: 760, cevir: 510 };
/** Videodaki kartın masaya değdiği yer (mm). Video yoksa kart ayakkabıdan gelir. */
const DROP = { d: [-35, 335], m: [0, 665], a: [0, 665], b: [0, 665] };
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

/* ------------------------------ Ses ------------------------------ */
let voiceFile = null; let voice = null; let speaking = null;
async function say(key, delay = 0) {
  const line = LINES[key]; const ctx = sound.context;
  if (!line || !ctx || !voiceFile) return;
  const at = ctx.currentTime + delay / 1000;
  voice = voice || ctx.decodeAudioData(voiceFile.slice(0));
  try {
    const buffer = await voice;
    if (ctx.currentTime - at > 1) return; // söz çoktan geçti
    speaking?.stop();
    speaking = ctx.createBufferSource(); speaking.buffer = buffer;
    speaking.connect(ctx.destination);
    speaking.start(Math.max(at, ctx.currentTime), line[0], line[1]);
  } catch (_) { voice = null; }
}

/* ------------------------------ Masadaki kartlar ------------------------------ */
const felt = new Map(); // anahtar: yol + sıra (ör. d0, m2)
let feltEl; let plateEl;

const place = ([x, y], extra = '') => `translate(${(x - CARD_W / 2).toFixed(1)}px, ${(y - CARD_H / 2).toFixed(1)}px) ${extra}`.trim();
const face = (code) => (code ? cardEl(code, { plain: true }) : backEl());

/** Yoldaki i. kartın yeri: krupiyenin kartları yan yana, oyuncununkiler çerçevenin içinde, bölünen eller önde. */
function spot(lane, i, n) {
  const row = (cx, y, wide, gap) => { const s = n > 1 ? Math.min(gap, (wide - CARD_W) / (n - 1)) : 0; return [cx + (i - (n - 1) / 2) * s, y]; };
  if (lane === 'd') return row(0, 335, 168, 70);
  if (lane === 'm') return row(0, 665, 226, 42);
  return row(lane === 'a' ? -150 : 150, 800, 220, 36);
}

/** Masadaki kartları istenen dizilişe getirir. cards: { d: [...], m: [...], a, b }; null kart kapalıdır. */
function layCards(cards, { shoe = false, jump = false } = {}) {
  const keep = new Set();
  for (const lane of ['d', 'm', 'a', 'b']) {
    const list = cards[lane] || [];
    list.forEach((code, i) => {
      const key = lane + i; keep.add(key);
      const to = spot(lane, i, list.length);
      const old = felt.get(key);
      if (!old) {
        const el = h('div', { class: 'bj-fc', data: { lane } }, face(code));
        el.style.transform = place(to);
        feltEl.append(el);
        felt.set(key, { el, code, to });
        if (jump) return;
        el.animate([{ transform: place(shoe ? SHOE : DROP[lane]) }, { transform: place(to) }], { duration: shoe ? 420 : 260, easing: 'cubic-bezier(.2, .8, .3, 1)' });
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

function load() {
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
    try { voiceFile = await (await fetch(`${BASE}voice.mp3`)).arrayBuffer(); } catch (_) { /* sessiz sürer */ }
    if (!saver) for (const n of CLIPS.slice(FIRST)) await fetchClip(n, ext);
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
  load, idle, prepare, layCards, sweepCards,
  text: (key) => LINES[key]?.[2] || '',
  /** Oynayan sahnede kartın masaya değdiği ana kadar bekler. */
  reach: (name) => new Promise((resolve) => { setTimeout(resolve, Math.max(0, LAND[name] - shown.currentTime * 1000)); }),
  /** Sahneyi ve varsa sözünü oynatır; dönüş: sahne göründü mü. Söz, sahnedeki dudak hareketiyle başlar. */
  async act(name, line = '') {
    const ok = await play(name);
    if (line) say(line, ok ? SPEECH[name] || 0 : 0);
    return ok;
  },
  say
};
