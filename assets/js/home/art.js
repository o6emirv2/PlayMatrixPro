/* Ana sayfa hareketi: imlece göre eğilen kartlar ve kaydırdıkça beliren bölümler. Azaltılmış hareket ayarında durur. */
import { qsa, prefersReducedMotion } from '../core/dom.js?v=7';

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
