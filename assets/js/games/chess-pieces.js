/* PlayMatrix satranç taşları: özgün SVG çizimleri (fildişi ve abanoz-altın). Sayfaya bir kez gizli sprite olarak eklenir. */
const BASE = '<path d="M11.2 39.6h22.6a1.6 1.6 0 0 0 1.6-1.6v-1.5a1.6 1.6 0 0 0-1.6-1.6H11.2a1.6 1.6 0 0 0-1.6 1.6V38a1.6 1.6 0 0 0 1.6 1.6z"/><rect x="12.8" y="32" width="19.4" height="3" rx="1.1"/>';

const SHAPES = {
  p: {
    body: '<path d="M19.8 16.8h5.4c.2 5.5 2.7 10.6 4.6 15.2H15.2c1.9-4.6 4.4-9.7 4.6-15.2z"/><rect x="17.2" y="17.6" width="10.6" height="2.8" rx="1.4"/><circle cx="22.5" cy="12.3" r="5.2"/>',
    detail: ''
  },
  r: {
    body: '<path d="M13.5 10.2h4v3.3h3v-3.3h4v3.3h3v-3.3h4v6.9l-2.6 2.3V32H16.1V19.4l-2.6-2.3z"/>',
    detail: '<path d="M16.4 19.6h12.2M18 26.2h9"/>'
  },
  n: {
    body: '<path d="M14.5 32c.3-4.4 2.7-7.4 6.1-9.7-2.4.3-5 1.2-7 2.1-1.5.7-3-.0-3.3-1.5l-.4-1.9c-.2-1.1.3-2.1 1.2-2.7l7.4-5.7c.9-2.3 2.4-4 4.1-5l.6-2.8 2.2 2.5c5.8 1.1 9.2 6.5 9.2 14.2 0 4.1-1.2 7.7-3 10.5z"/>',
    detail: '<circle cx="17.9" cy="14.7" r="1.15" data-fill="1"/><circle cx="12.4" cy="20.7" r=".6" data-fill="1"/><path d="M25.8 9.8c3.4 2.5 5.4 6.7 5.4 11.6"/>'
  },
  b: {
    body: '<path d="M18.8 26.4h7.4l2.6 5.6H16.2z"/><rect x="16.8" y="25.4" width="11.4" height="2.5" rx="1.2"/><path d="M22.5 9.6c-4.6 3.4-7.2 7.6-7.2 11.6 0 3.3 2.7 5.4 7.2 5.4s7.2-2.1 7.2-5.4c0-4-2.6-8.2-7.2-11.6z"/><circle cx="22.5" cy="7.1" r="2"/>',
    detail: '<path d="M24.7 13.7l-4.1 4.6"/>'
  },
  q: {
    body: '<path d="M14.4 29.4h16.2l1.4 2.6H13z"/><path d="M13.6 27.6 11.6 14.8l4.6 6.6 1.9-10.2 2.9 8.4 1.5-10.2 1.5 10.2 2.9-8.4 1.9 10.2 4.6-6.6-2 12.8z"/><rect x="13.4" y="27" width="18.2" height="2.7" rx="1.1"/><circle cx="11.6" cy="13.6" r="1.8"/><circle cx="18.1" cy="10" r="1.8"/><circle cx="22.5" cy="8.2" r="1.8"/><circle cx="26.9" cy="10" r="1.8"/><circle cx="33.4" cy="13.6" r="1.8"/>',
    detail: ''
  },
  k: {
    body: '<path d="M14.4 29.4h16.2l1.4 2.6H13z"/><path d="M13.2 27.6c-1.8-7 2.2-13.4 9.3-14.6 7.1 1.2 11.1 7.6 9.3 14.6z"/><rect x="13.2" y="27" width="18.6" height="2.7" rx="1.1"/><path d="M21.2 3.4h2.6v2.7h2.7v2.6h-2.7v3.6h-2.6V8.7h-2.7V6.1h2.7z"/>',
    detail: '<path d="M22.5 16.2v10.4M17.4 21.2c3.2 1.4 7 1.4 10.2 0"/>'
  }
};

const PALETTE = {
  w: { grad: ['#FFF9EA', '#D9C7A0'], stroke: '#3D2B1D', sw: 1.3, detail: '#3D2B1D' },
  b: { grad: ['#3B312A', '#110D0B'], stroke: '#D7B25A', sw: 1.15, detail: '#D7B25A' }
};

let injected = false;

export function injectPieceSprite() {
  if (injected || document.getElementById('pmPieces')) return;
  injected = true;
  let defs = '';
  for (const c of ['w', 'b']) {
    const p = PALETTE[c];
    defs += `<linearGradient id="pcG${c}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.grad[0]}"/><stop offset="1" stop-color="${p.grad[1]}"/></linearGradient>`;
  }
  let symbols = '';
  for (const c of ['w', 'b']) {
    const p = PALETTE[c];
    for (const [t, s] of Object.entries(SHAPES)) {
      const detail = s.detail.replace(/<circle([^>]*) data-fill="1"\/>/g, `<circle$1 fill="${p.detail}" stroke="none"/>`);
      symbols += `<symbol id="pc-${c}${t}" viewBox="0 0 45 45"><g fill="url(#pcG${c})" stroke="${p.stroke}" stroke-width="${p.sw}" stroke-linejoin="round">${BASE}${s.body}</g>${detail ? `<g fill="none" stroke="${p.detail}" stroke-width="1.15" stroke-linecap="round">${detail}</g>` : ''}</symbol>`;
    }
  }
  const holder = document.createElement('div');
  holder.innerHTML = `<svg id="pmPieces" xmlns="http://www.w3.org/2000/svg" width="0" height="0" aria-hidden="true" focusable="false" class="sr-only"><defs>${defs}</defs>${symbols}</svg>`;
  document.body.prepend(holder.firstChild);
}

const NS = 'http://www.w3.org/2000/svg';
/** Taş elemanı: 3B görsel (stil dosyasında, data-pc ile seçilir) ve klasik çizim birlikte bulunur; hangisinin görüneceğini data-pieces belirler. */
export function pieceEl(color, type, cls = 'ch-pc') {
  const el = document.createElement('span');
  el.className = cls;
  el.dataset.pc = color + type;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 45 45');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#pc-${color}${type}`);
  svg.append(use);
  el.append(svg);
  return el;
}

export const PIECE_NAMES = { p: 'piyon', n: 'at', b: 'fil', r: 'kale', q: 'vezir', k: 'şah' };
