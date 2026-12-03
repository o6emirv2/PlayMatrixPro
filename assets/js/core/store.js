/* Uygulama durumu ve olay yolu. */
const listeners = new Map();

export const state = {
  config: null,       // sunucudan gelen herkese açık ayarlar
  firebase: null,
  auth: { status: 'loading' }, // loading | guest | needsProfile | ready
  profile: null,      // özel profil (bakiye, seviye…)
  wheel: null,
  unread: { notifications: 0, dm: 0, support: 0 },
  live: null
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
  emit('profile', profile);
  if (profile) emit('balance', profile.balance);
}

export function setBalance(balance) {
  if (!state.profile) return;
  state.profile.balance = Math.max(0, Math.trunc(Number(balance) || 0));
  emit('balance', state.profile.balance);
}

export function setUnread(patch) {
  state.unread = { ...state.unread, ...patch };
  emit('unread', state.unread);
}
