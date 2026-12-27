/* BlackJack oyun yardımı: kurallar, kart değerleri, yan bahisler, ödemeler ve limitler. Limitler ile oranlar sunucudan gelir. */
import { h, icon, fmtNum } from '../core/dom.js?v=10';
import { cardEl } from './cards.js?v=10';

export const miniCards = (cards) => h('span', { class: 'bj-minis' }, cards.map((c) => cardEl(c, { plain: true, cls: 'is-mini' })));

/** Yan bahisler: adı, neye bakıldığı ve kazandıran eller [anahtar, ad, örnek kartlar, açıklama]; en yüksek ödemeden başlar. */
export const SIDE_BETS = {
  t3: {
    name: '21+3', base: 'İlk iki kartın ve krupiyenin açık kartı', hits: [
      ['suitedTrips', 'Aynı tür üçlü', ['AH', 'AH', 'AH'], 'tamamen aynı üç kart'],
      ['straightFlush', 'Sıralı floş', ['TS', 'JS', 'QS'], 'ardışık ve aynı tür üç kart'],
      ['trips', 'Üçlü', ['QH', 'QD', 'QC'], 'aynı değerde, farklı türde üç kart'],
      ['straight', 'Sıralı', ['6S', '7D', '8S'], 'ardışık, farklı türde üç kart; as hem A-2-3 hem Q-K-A sırasında sayılır'],
      ['flush', 'Floş', ['2C', '6C', 'KC'], 'ardışık olmayan, aynı tür üç kart']
    ]
  },
  pp: {
    name: 'Kusursuz Çiftler', base: 'Senin ilk iki kartın', hits: [
      ['perfect', 'Kusursuz çift', ['AH', 'AH'], 'tamamen aynı iki kart'],
      ['color', 'Renkli çift', ['KD', 'KH'], 'aynı renk, farklı tür'],
      ['mixed', 'Karışık çift', ['QD', 'QS'], 'farklı renk ve tür']
    ]
  },
  bust: {
    name: 'Eliniz Yandı Bonusu', base: 'Krupiyenin kaç kartla battığı',
    hits: [['8', '8 ve üstü kart'], ['7', '7 kart'], ['6', '6 kart'], ['5', '5 kart'], ['4', '4 kart'], ['3', '3 kart']]
  },
  c7: {
    name: 'Crazy 7', base: 'Sana gelen ilk üç kart', hits: [
      ['threeSuited', '7-7-7 aynı tür', ['7H', '7H', '7H'], 'tamamen aynı üç yedili'],
      ['three', '7-7-7', ['7C', '7H', '7S'], 'türleri farklı üç yedili'],
      ['twoSuited', '7-7 aynı tür', ['7C', '7C'], 'ilk iki kart aynı türden yedili'],
      ['two', '7-7', ['7H', '7S'], 'ilk iki kart farklı türden yedili'],
      ['one', '7', ['7D'], 'yalnızca ilk kart yedili']
    ]
  }
};
export const hitName = (k, hit) => SIDE_BETS[k].hits.find(([key]) => key === hit)?.[1] || '';

const range = (min, max) => `${fmtNum(min)} – ${fmtNum(max)} MC`;
const ratio = (n) => `${fmtNum(n)}:1`;

/** Ödemeler ve limitler tablosu. */
export function paysView(limits, pays) {
  const block = (name, note, min, max, rows) => h('section', { class: 'bj-pay' },
    h('h3', {}, name, h('span', {}, range(min, max))), h('p', {}, note),
    h('dl', {}, rows.map(([label, value, cards]) => h('div', {}, h('dt', {}, label, cards ? miniCards(cards) : null), h('dd', {}, value)))));
  return [
    block('Ana bahis', 'Elin krupiyenin eliyle karşılaştırılır', limits.minBet, limits.maxBet, [['En iyi el', '1:1'], ['Batmadan altı kart', '1:1'], ['Sigorta', '2:1'], ['BlackJack', '3:2']]),
    ...(limits.sides ? Object.entries(SIDE_BETS).map(([k, { name, base, hits }]) => block(name, base, limits.sideMin, limits.sideMax[k], hits.map(([hit, label, cards]) => [label, ratio(pays[k][hit]), cards]))) : [])
  ];
}

const p = (...text) => h('p', {}, ...text);
const list = (...items) => h('ul', {}, items.map((x) => h('li', {}, x)));
const b = (text) => h('b', {}, text);
const sum = (cards, text) => h('li', {}, miniCards(cards), h('span', {}, text));

/** Oyun yardımı: başlığına dokunulunca açılan bölümler. */
export function helpView(limits, pays) {
  const part = (title, body, open = false) => h('details', { class: 'bj-help-part', open }, h('summary', {}, title, icon('chevron-down')), h('div', { class: 'bj-help-body' }, body));
  const hitList = (k) => list(...SIDE_BETS[k].hits.map(([, label, cards, note]) => h('span', { class: 'bj-help-hit' }, h('span', {}, b(label), ` – ${note}`), miniCards(cards))));
  return h('div', { class: 'bj-help' },
    part('Nasıl oynanır', [
      p('Amaç, 21\'i geçmeden krupiyeden daha yüksek bir el yapmaktır. Tek masa vardır ve oyuncu sayısı sınırsızdır: herkes aynı iki kartla başlar, kararını kendi verir.'),
      p('Her adımda herkes karar verince tek kart çekilir. O adımda kart bekleyen herkese aynı kart gelir; kalan oyuncunun eli değişmez.'),
      list(
        [b('Kart al'), ' – bir kart daha alırsın.'],
        [b('Kal'), ' – elin olduğu gibi kalır.'],
        [b('İkiye katla'), ' – elin ilk iki kartında bahsini ikiye katlar, tek kart alırsın. Böldüğün ellerde de yapılır.'],
        [b('Böl'), ' – ilk iki kartın aynı değerdeyse ana bahis kadar ek bahisle iki el açarsın. Önce birinci elini bitirirsin, ikinci el kartını ondan sonra alır. Her elde bir kez bölünür; bölünen aslara birer kart gelir ve onlukla gelen 21 BlackJack sayılmaz.']),
      p('Krupiye 16\'ya kadar kart çeker, bütün 17\'lerde kalır. Batmadan altı karta ulaşan el, krupiyenin elinden bağımsız kazanır.'),
      p('Süre dolarsa o el kalmış sayılır.')
    ], true),
    part('BlackJack ve sigorta', [
      p('İlk iki kartın as ve onluksa (10, vale, kız, papaz) BlackJack yaptın demektir. Krupiyede BlackJack yoksa 3\'e 2 kazanırsın, varsa bahsin iade edilir.'),
      p('Krupiyenin açık kartı as ise ana bahsin yarısıyla sigorta alabilirsin. Sonra krupiye kapalı kartına bakar: BlackJack varsa sigorta 2\'ye 1 öder ve el biter, yoksa sigorta kaybeder ve oyun sürer.'),
      p('Açık kart onluksa krupiye kartına bakmaz. BlackJack\'i varsa herkes oynadıktan sonra ortaya çıkar; katlanan ve bölünen bahisler de kaybeder.')
    ]),
    part('Kart değerleri', [
      p('Her el, yeniden karılan 52 kartlık 8 desteyle oynanır. Ana oyunda kartın türü önemsizdir.'),
      list([b('2 – 10'), ' üstünde yazan değerdedir.'], [b('Vale, kız, papaz'), ' 10 sayılır.'], [b('As'), ' hangisi elin için iyiyse 1 ya da 11 sayılır.']),
      h('ul', { class: 'bj-help-sums' }, sum(['7C', '4D'], '11'), sum(['5C', 'TS'], '15'), sum(['KH', 'QC'], '20'), sum(['AC', '5H'], '6 ya da 16'), sum(['AH', 'TS'], 'BlackJack'))
    ]),
    limits.sides ? part('Yan bahisler', [
      p('Yan bahisler isteğe bağlıdır ve ana bahisle birlikte konur. Ana bahsi kaybetsen de yan bahsin kazanabilir. İlk kartlara bağlı kazançlar, kartlar dağıtılır dağıtılmaz görünür.'),
      h('h4', {}, '21+3'), p('İlk iki kartın ve krupiyenin açık kartı aşağıdakilerden birini oluşturursa kazanır. İki kombinasyon birden varsa yüksek olan ödenir.'), hitList('t3'),
      h('h4', {}, 'Kusursuz Çiftler'), p('İlk iki kartın çiftse kazanır; krupiyenin elinden etkilenmez.'), hitList('pp'),
      h('h4', {}, 'Eliniz Yandı Bonusu'), p('Krupiye 21\'i geçip batarsa kazanır; kartı ne kadar çoksa ödeme o kadar yüksektir. Başlangıç elin BlackJack ise bu bahis iade edilir.'),
      h('h4', {}, 'Crazy 7'), p('Sana gelen ilk üç karttaki yedilere göre öder: iki başlangıç kartın ve ilk kararından sonra gelen kart. Yedileri bölersen birinci eline gelen kart üçüncü kart sayılır. Krupiye as açıp BlackJack yaptıysa üçüncü kart çekilmez.'), hitList('c7')
    ]) : null,
    part('Ödemeler ve limitler', [p('Kazanan el bahsi kadar, BlackJack bahsinin bir buçuk katı kazandırır. Beraberlikte bahsin iade edilir.'), h('div', {}, paysView(limits, pays))]),
    part('Bahis koyma', [
      list(
        'Pulu seç, sonra masadaki alana dokun. Aynı alana her dokunuş bir pul daha ekler.',
        [b('Son bahis'), ' bir önceki elin bahsini yeniden koyar, ', b('Katla'), ' masadaki bütün bahisleri iki katına çıkarır.'],
        [b('Geri al'), ' son pulu, ', b('Temizle'), ' bütün bahsini kaldırır.'],
        'Bahis, süre dolduğunda hesabından alınır. O ana kadar değiştirebilirsin.')
    ]),
    part('Oto bahis', [
      p(b('Oto'), ' düğmesine dokunup kaç el süreceğini seç: 10, 25, 50, 100 el ya da sen durdurana kadar. Son bahsin her elde kendiliğinden konur, kararları yine sen verirsin.'),
      p('Düğmede kalan el sayısı görünür. Düğmeye yeniden dokunursan ya da bakiyen yetmezse oto bahis kapanır. Sayfa arka plandayken bahis konmaz.')
    ]),
    part('Bağlantı ve iade', [
      p('Bağlantın kopsa da bahsin oyunda kalır; karar vermediğin el kalmış sayılır ve kazancın bakiyene eklenir. Sunucu yeniden başlarsa yarım kalan elin bütün bahisleri iade edilir.'),
      p('Krupiye, bilgisayarla canlandırılmış dijital bir karakterdir. Kartlar sunucuda, güvenli rastgele sayılarla çekilir.')
    ]));
}
