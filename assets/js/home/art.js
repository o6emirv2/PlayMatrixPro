/* Ana sayfa çizimleri ve hareketi: eğik satranç tahtası, pişti yelpazesi, afiş süsleri;
   imlece göre eğilen kartlar ve kaydırdıkça beliren bölümler. Azaltılmış hareket ayarında hareketler durur. */
import { h, icon, qsa, prefersReducedMotion } from '../core/dom.js?v=6';
import { injectPieceSprite, pieceEl } from '../games/chess-pieces.js?v=6';

/** 6×6 tahta kesiti: [renk, taş, sütun, satır, ek sınıf]. At (1,4) karesinden (2,2) karesindeki piyonu alır. */
const POSITION = [
  ['b', 'r', 0, 0], ['b', 'k', 2, 0], ['b', 'b', 4, 0], ['b', 'p', 0, 1], ['b', 'p', 3, 1], ['b', 'p', 5, 1],
  ['b', 'p', 2, 2, 'is-taken'],
  ['w', 'n', 1, 4, 'is-hopper'], ['w', 'p', 3, 3], ['w', 'p', 0, 4], ['w', 'q', 3, 5], ['w', 'k', 5, 5], ['w', 'b', 5, 3]
];
const at = (x, y) => ({ '--x': x, '--y': y });

function chessArt() {
  injectPieceSprite();
  return h('span', { class: 'ga-chess', 'aria-hidden': 'true' },
    h('span', { class: 'ga-plane' },
      h('span', { class: 'ga-base' }), h('span', { class: 'ga-squares' }),
      h('span', { class: 'ga-sq', style: at(1, 4) }), h('span', { class: 'ga-sq is-to', style: at(2, 2) }),
      POSITION.map(([c, t, x, y, cls = '']) => h('span', { class: `ga-pc is-${c}${t} ${cls}`.trim(), style: at(x, y) }, h('i', { class: 'ga-shadow' }), pieceEl(c, t, 'ga-svg')))));
}

const CARDS = [['10', 'diamond', true], ['J', 'spade'], ['A', 'heart', true], ['J', 'club'], ['2', 'club']];
/** Oyun kartı yüzü: köşede değer ve simge, ortada büyük simge. */
const face = (v, suit, red) => h('span', { class: `pcard ${red ? 'pcard-red' : ''}`.trim() },
  h('b', {}, v), icon(`suit-${suit}`, 'pcard-pip'), icon(`suit-${suit}`, 'pcard-suit'));

function pistiArt() {
  return h('span', { class: 'ga-pisti', 'aria-hidden': 'true' },
    ['spade', 'heart', 'club', 'diamond', 'spade', 'heart'].map((s, i) => h('span', { class: 'ga-float', style: { '--i': i } }, icon(`suit-${s}`))),
    h('span', { class: 'ga-fan' }, CARDS.map(([v, s, red], i) => h('span', { class: 'ga-card', style: { '--i': i - 2, '--n': i } }, face(v, s, red)))),
    h('span', { class: 'ga-burst' }, 'Pişti', h('b', {}, '+10')));
}

export function mountArt() {
  const make = { chess: chessArt, pisti: pistiArt };
  for (const el of qsa('[data-art]')) el.replaceChildren(make[el.dataset.art]());
}

/** Fare ile üzerine gelinen kart imlece doğru hafifçe eğilir; ışık imleci izler. */
export function initTilt() {
  if (prefersReducedMotion() || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  for (const el of qsa('[data-tilt]')) {
    let raf = 0;
    el.addEventListener('pointermove', (e) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
        const power = Math.min(1, 420 / r.width); // geniş kart daha az eğilir
        for (const [k, v] of [['--rx', `${((0.5 - y) * 7 * power).toFixed(2)}deg`], ['--ry', `${((x - 0.5) * 9 * power).toFixed(2)}deg`], ['--mx', `${Math.round(x * 100)}%`], ['--my', `${Math.round(y * 100)}%`]]) el.style.setProperty(k, v);
      });
    });
    el.addEventListener('pointerleave', () => { cancelAnimationFrame(raf); el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); });
  }
}

/** Ekranın altında kalan bölümler, kaydırınca bir kez belirir. İlk ekranda görünenlere dokunulmaz. */
export function initReveal() {
  if (prefersReducedMotion() || !('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver((list) => {
    for (const e of list) if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
  for (const el of qsa('[data-reveal]')) {
    if (el.offsetParent !== null && el.getBoundingClientRect().top < innerHeight) continue;
    el.classList.add('reveal');
    io.observe(el);
  }
}
