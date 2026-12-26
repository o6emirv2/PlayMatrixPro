/* Uygulama durumu ve olay yolu. */
const listeners = new Map();

export const state = {
  config: null,       // sunucudan gelen herkese açık ayarlar
  firebase: null,
  auth: { status: 'loading' }, // loading | guest | needsProfile | ready
  profile: null,      // özel profil (bakiye, seviye…)
  wheel: null,
  unread: { notifications: 0, dm: 0, support: 0 },
  live: null,
  inGame: false,      // süren maç ya da açık bahis: bakım perdesi oyun bitene kadar bekler
  socialOpen: false,  // Sosyal Merkez açık: gelen mesaj için ayrıca bildirim gösterilmez
  signingOut: false   // bu cihaz "tüm cihazlardan çık" dedi: kendi kapanış bildirimi gösterilmez
};

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event)?.delete(fn);
}

export function emit(event, payload) {
  for (const fn of listeners.get(event) || []) { try { fn(payload); } catch (e) { console.error(`[olay:${event}]`, e); } }
}

export function setState(patch, event = 'state') {
  Object.assign(state, patch);
  emit(event, state);
}

export function setProfile(profile) {
  state.profile = profile;
  if (profile && held) { held.value = profile.balance; profile.balance = held.shown; }
  emit('profile', profile);
  if (profile) emit('balance', profile.balance);
}

let held = null;
let balanceTick = 0;
/** Kaç kez anlık bakiye geldi: profil isteği sırasında gelen daha yeni bakiyeyi korumak için. */
export const balanceVersion = () => balanceTick;

export function setBalance(balance) {
  if (!state.profile) return;
  const value = Math.max(0, Math.trunc(Number(balance) || 0));
  balanceTick += 1;
  if (held) { held.value = value; return; }
  state.profile.balance = value;
  emit('balance', state.profile.balance);
}

/** Bakiye gösterimini bekletir (ör. çark dönerken sonuç belli olmasın). Dönen fonksiyon son değeri uygular. */
export function holdBalance() {
  if (held || !state.profile) return () => {};
  held = { value: null, shown: state.profile.balance };
  return () => {
    const h = held;
    held = null;
    if (h && h.value !== null) setBalance(h.value);
  };
}

/** Seviye ilerlemesi (bahis sonuçlanınca sunucudan anlık gelir). */
export function setProgress(progress, totalWagered) {
  const p = state.profile;
  if (!p || !progress) return;
  p.progress = progress;
  p.level = progress.level;
  p.tier = progress.tier;
  p.tierKey = progress.tierKey;
  if (Number.isFinite(totalWagered)) p.totalWagered = totalWagered;
  emit('progress', progress);
}

export function setInGame(on) {
  const next = !!on;
  if (state.inGame === next) return;
  state.inGame = next;
  emit('ingame', next);
}

export function setUnread(patch) {
  state.unread = { ...state.unread, ...patch };
  emit('unread', state.unread);
}
