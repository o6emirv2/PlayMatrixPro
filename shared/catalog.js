/* PlayMatrix ortak katalog: avatarlar, çerçeveler ve seviye eğrisi. Hem sunucu (require) hem tarayıcı (window.PMCatalog) kullanır. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PMCatalog = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // [id, emoji, gradient başlangıç, gradient bitiş, ad]
  const AVATARS = [
    ['e01', '🦁', '#F2C14E', '#B7791F', 'Aslan'],
    ['e02', '🐯', '#F6AD55', '#C05621', 'Kaplan'],
    ['e03', '🦊', '#FBD38D', '#DD6B20', 'Tilki'],
    ['e04', '🐺', '#A0AEC0', '#2D3748', 'Kurt'],
    ['e05', '🦅', '#E2E8F0', '#4A5568', 'Kartal'],
    ['e06', '🐉', '#68D391', '#22543D', 'Ejder'],
    ['e07', '🦄', '#F9A8D4', '#7C3AED', 'Tek Boynuz'],
    ['e08', '🐼', '#F7FAFC', '#718096', 'Panda'],
    ['e09', '🐻', '#D69E2E', '#744210', 'Ayı'],
    ['e10', '🐸', '#9AE6B4', '#2F855A', 'Kurbağa'],
    ['e11', '🐙', '#FEB2B2', '#9B2C2C', 'Ahtapot'],
    ['e12', '🦈', '#90CDF4', '#2C5282', 'Köpekbalığı'],
    ['e13', '🦉', '#D6BCFA', '#553C9A', 'Baykuş'],
    ['e14', '🐍', '#C6F6D5', '#276749', 'Yılan'],
    ['e15', '🦂', '#FBD38D', '#975A16', 'Akrep'],
    ['e16', '🐎', '#E9D8A6', '#7B5E2A', 'At'],
    ['e17', '👑', '#FDE68A', '#B45309', 'Taç'],
    ['e18', '🎩', '#CBD5E0', '#1A202C', 'Silindir'],
    ['e19', '🃏', '#FED7D7', '#9B2C2C', 'Joker'],
    ['e20', '♠️', '#E2E8F0', '#1A202C', 'Maça'],
    ['e21', '♥️', '#FEB2B2', '#C53030', 'Kupa'],
    ['e22', '♦️', '#FBB6CE', '#B83280', 'Karo'],
    ['e23', '♣️', '#C6F6D5', '#22543D', 'Sinek'],
    ['e24', '♟️', '#EDF2F7', '#2D3748', 'Piyon'],
    ['e25', '🚀', '#BEE3F8', '#2B6CB0', 'Roket'],
    ['e26', '🔥', '#FBD38D', '#C53030', 'Ateş'],
    ['e27', '⚡', '#FEFCBF', '#B7791F', 'Şimşek'],
    ['e28', '💎', '#B2F5EA', '#2C7A7B', 'Elmas'],
    ['e29', '🎯', '#FED7D7', '#C53030', 'Hedef'],
    ['e30', '🎲', '#E9D8FD', '#553C9A', 'Zar'],
    ['e31', '🏆', '#FEFCBF', '#B7791F', 'Ödül Kupası'],
    ['e32', '🌙', '#C3DAFE', '#3C366B', 'Hilal'],
    ['e33', '☄️', '#FEEBC8', '#C05621', 'Kuyruklu Yıldız'],
    ['e34', '🧿', '#BEE3F8', '#2A4365', 'Nazar'],
    ['e35', '☕', '#E9D8A6', '#5F370E', 'Kahve'],
    ['e36', '🍀', '#C6F6D5', '#276749', 'Yonca']
  ].map(([id, emoji, from, to, name]) => Object.freeze({ id, emoji, from, to, name }));

  // Çerçeveler: [id, kilit seviyesi, avatar çapı (%), dikey kayma (%)] — 0 = çerçevesiz
  const FRAMES = [
    [1, 2, 70, 0], [2, 3, 70, 0], [3, 5, 66, 0], [4, 7, 66, 0], [5, 10, 64, -3], [6, 13, 60, -3],
    [7, 16, 64, -3], [8, 20, 64, 0], [9, 24, 66, 0], [10, 28, 64, 0], [11, 33, 60, -2], [12, 38, 68, 0],
    [13, 44, 72, 0], [14, 50, 66, 0], [15, 60, 56, -4], [16, 70, 64, 0], [17, 85, 58, 0], [18, 100, 50, -5]
  ].map(([id, level, size, dy]) => Object.freeze({ id, level, size, dy }));

  const DEFAULT_AVATAR = 'e01';
  const avatarById = (id) => AVATARS.find((a) => a.id === id) || AVATARS[0];
  const isAvatar = (id) => AVATARS.some((a) => a.id === id);
  const frameById = (id) => FRAMES.find((f) => f.id === Number(id)) || null;
  const frameUnlocked = (id, level) => Number(id) === 0 || (!!frameById(id) && Number(level) >= frameById(id).level);

  // Seviye kademeleri: from = kademenin başladığı seviye
  const TIERS = [
    { from: 1, name: 'Bronz', key: 'bronze' },
    { from: 10, name: 'Gümüş', key: 'silver' },
    { from: 25, name: 'Altın', key: 'gold' },
    { from: 45, name: 'Platin', key: 'platinum' },
    { from: 65, name: 'Elmas', key: 'diamond' },
    { from: 85, name: 'Kraliyet', key: 'royal' }
  ].map(Object.freeze);
  const tierOf = (level) => TIERS.filter((t) => level >= t.from).pop();

  /** need[seviye]: o seviyeyi geçmek için gereken harcama; threshold[seviye]: o seviyeye gelene kadarki toplam. */
  function levelCurve({ base, growth, maxLevel }) {
    const need = [0];
    const threshold = [0, 0];
    for (let level = 1; level < maxLevel; level += 1) {
      need[level] = Math.max(100, Math.round((base * (1 + growth / 100) ** (level - 1)) / 100) * 100);
      threshold[level + 1] = threshold[level] + need[level];
    }
    need[maxLevel] = 0;
    return { need, threshold, maxLevel };
  }

  return Object.freeze({ AVATARS, FRAMES, TIERS, DEFAULT_AVATAR, avatarById, isAvatar, frameById, frameUnlocked, tierOf, levelCurve });
});
