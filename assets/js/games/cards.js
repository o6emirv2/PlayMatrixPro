/* PlayMatrix oyun kartları: 52'lik deste, köşe göstergeleri büyük ve okunaklı, sayı kartlarında gerçek işaret dizilimi.
   Vale, kız ve papaz figürleri Byron Knoll'un kamu malı "vector-playing-cards" destesinden gelir (telif hakkı yoktur). */
import { h, icon } from '../core/dom.js?v=10';

const SUIT = {
  S: { icon: 'suit-spade', name: 'Maça', red: false },
  H: { icon: 'suit-heart', name: 'Kupa', red: true },
  D: { icon: 'suit-diamond', name: 'Karo', red: true },
  C: { icon: 'suit-club', name: 'Sinek', red: false }
};
const LABEL = { T: '10' };
const NAME = { A: 'As', K: 'Papaz', Q: 'Kız', J: 'Vale', T: '10' };
const label = (r) => LABEL[r] || r;
export const cardName = (c) => `${SUIT[c[1]].name} ${NAME[c[0]] || c[0]}`;
/** Piştide puan getiren kartlar: as ve vale 1, sinek ikili 2, karo onlu 3. */
const cardPoints = (c) => (c === '2C' ? 2 : c === 'TD' ? 3 : c[0] === 'A' || c[0] === 'J' ? 1 : 0);

/** Sayı kartlarındaki işaretlerin yeri: [sütun, satır], 0–1 arası. Alt yarıdakiler ters durur. */
const L = 0; const C = 0.5; const R = 1;
const four = [[L, 0], [R, 0], [L, 1], [R, 1]];
const six = [...four, [L, 0.5], [R, 0.5]];
const eight = [...four, [L, 1 / 3], [R, 1 / 3], [L, 2 / 3], [R, 2 / 3]];
const PIPS = {
  2: [[C, 0], [C, 1]],
  3: [[C, 0], [C, 0.5], [C, 1]],
  4: four,
  5: [...four, [C, 0.5]],
  6: six,
  7: [...six, [C, 0.25]],
  8: [...six, [C, 0.25], [C, 0.75]],
  9: [...eight, [C, 0.5]],
  T: [...eight, [C, 1 / 6], [C, 5 / 6]]
};
const COURT = { J: 0, Q: 1, K: 2 };

function middle(rank, suit) {
  const ic = SUIT[suit].icon;
  if (rank in COURT) return h('span', { class: 'pc-court', style: { '--c': 'SHDC'.indexOf(suit) * 3 + COURT[rank] } });
  if (rank === 'A') return h('span', { class: 'pc-ace' }, icon(ic));
  return h('span', { class: 'pc-pips' }, PIPS[rank].map(([x, y]) => {
    const el = icon(ic, y > 0.5 ? 'is-down' : '');
    el.style.setProperty('--x', String(x)); el.style.setProperty('--y', y.toFixed(4));
    return el;
  }));
}

/** Açık kart. card: değer + tür (ör. 'TD' karo onlu). plain: Pişti puanı gösterilmez. */
export function cardEl(card, { tag = 'div', cls = '', plain = false, attrs = {} } = {}) {
  const [r, s] = card; const suit = SUIT[s];
  const pts = plain ? 0 : cardPoints(card);
  return h(tag, {
    class: `pc ${suit.red ? 'is-red' : 'is-black'} ${r in COURT ? 'is-court' : ''} ${r === 'T' ? 'is-ten' : ''} ${cls}`.replace(/\s+/g, ' ').trim(),
    'aria-label': cardName(card) + (pts ? `, ${pts} puan` : ''),
    data: { card },
    ...attrs
  },
  h('span', { class: 'pc-idx' }, h('b', {}, label(r)), icon(suit.icon)),
  middle(r, s),
  h('span', { class: 'pc-idx pc-idx-b', 'aria-hidden': 'true' }, h('b', {}, label(r)), icon(suit.icon)),
  pts ? h('span', { class: 'pc-pt', title: `${pts} puan`, 'aria-hidden': 'true' }) : null);
}

/** Kapalı kart. */
export const backEl = (cls = '') => h('div', { class: `pc pc-back ${cls}`.trim(), 'aria-hidden': 'true' });
