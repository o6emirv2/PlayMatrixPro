/*
 * Uygulama davranışı: çift dokunma, iki parmak ve basılı tutma ile yakınlaştırma ya da metin seçme olmaz.
 * Kuralların çoğu core.css'te (touch-action, user-select); burada CSS'in kapatamadığı tarayıcı hareketleri durdurulur.
 * Yazı alanları etkilenmez: imleç, seçim ve yapıştırma orada normal çalışır.
 */
const EDITABLE = 'input, textarea, select, [contenteditable="true"]';
const editable = (t) => !!t?.closest?.(EDITABLE);
let on = false;

export function guardTouch() {
  if (on) return;
  on = true;
  const stop = (e) => { if (e.cancelable) e.preventDefault(); };
  // Safari: iki parmakla yakınlaştırma
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, stop, { passive: false });
  document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) stop(e); }, { passive: false });
  // Dizüstü dokunmatik yüzeyi ve ctrl+tekerlek
  window.addEventListener('wheel', (e) => { if (e.ctrlKey) stop(e); }, { passive: false });
  // Çift dokunuş: touch-action'ı tanımayan eski Safari için ikinci dokunuş tıklamaya çevrilir
  let lastEnd = 0;
  document.addEventListener('touchend', (e) => {
    const now = Date.now(); const gap = now - lastEnd; lastEnd = now;
    if (gap > 320 || editable(e.target) || CSS.supports?.('touch-action', 'pan-x pan-y')) return;
    const hit = e.target.closest?.('a, button, label, summary, [role="button"], [role="tab"]');
    stop(e);
    hit?.click();
  }, { passive: false });
  // Basılı tutunca açılan menü, büyüteç ve sürüklenen görsel
  document.addEventListener('contextmenu', (e) => { if (!editable(e.target) && (e.pointerType === 'touch' || e.pointerType === 'pen' || matchMedia('(pointer: coarse)').matches)) stop(e); });
  document.addEventListener('dragstart', (e) => { if (!editable(e.target) && !e.target.closest?.('[draggable="true"]')) stop(e); });
  document.addEventListener('selectstart', (e) => { const t = e.target.nodeType === 3 ? e.target.parentElement : e.target; if (!editable(t) && !t?.closest?.('.can-select')) stop(e); });
  document.addEventListener('dblclick', (e) => { if (!editable(e.target)) stop(e); });
}
