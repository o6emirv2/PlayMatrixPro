/* Küçük WebAudio sentezleyici: dosya indirmeden arayüz sesleri. Kullanıcı ayarına uyar. */
let ctx = null;
let enabled = true;
try { enabled = localStorage.getItem('pm_sound') !== 'off'; } catch (_) { /* yoksay */ }

/** Kullanıcı sayfayla etkileşime geçti mi? Etkileşimden önce ses/titreşim denemek tarayıcı uyarısı üretir. */
let activated = false;
const userActive = () => (navigator.userActivation ? navigator.userActivation.hasBeenActive : activated);

function ac() {
  if (!userActive()) return null;
  if (!ctx) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; ctx = new C(); }
  if (ctx.state === 'suspended') ctx.resume().catch(() => null);
  return ctx;
}

function tone({ freq = 440, to = null, dur = 0.08, type = 'sine', gain = 0.05, delay = 0 }) {
  const c = ac();
  if (!c) return;
  const t = c.currentTime + delay;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

const SOUNDS = {
  tick: () => tone({ freq: 1800, dur: 0.025, type: 'square', gain: 0.015 }),
  click: () => tone({ freq: 700, dur: 0.04, type: 'triangle', gain: 0.03 }),
  bet: () => { tone({ freq: 520, dur: 0.06, type: 'triangle', gain: 0.05 }); tone({ freq: 780, dur: 0.08, type: 'triangle', gain: 0.04, delay: 0.05 }); },
  cashout: () => { [660, 880, 1320].forEach((f, i) => tone({ freq: f, dur: 0.12, type: 'sine', gain: 0.05, delay: i * 0.07 })); },
  win: () => { [523, 659, 784, 1046].forEach((f, i) => tone({ freq: f, dur: 0.16, type: 'sine', gain: 0.05, delay: i * 0.08 })); },
  lose: () => tone({ freq: 300, to: 120, dur: 0.35, type: 'sawtooth', gain: 0.03 }),
  crash: () => { tone({ freq: 220, to: 60, dur: 0.45, type: 'sawtooth', gain: 0.05 }); tone({ freq: 90, dur: 0.3, type: 'square', gain: 0.02, delay: 0.02 }); },
  card: () => tone({ freq: 1200, to: 500, dur: 0.06, type: 'triangle', gain: 0.03 }),
  move: () => tone({ freq: 420, dur: 0.05, type: 'triangle', gain: 0.05 }),
  capture: () => { tone({ freq: 300, dur: 0.06, type: 'square', gain: 0.03 }); tone({ freq: 600, dur: 0.07, type: 'triangle', gain: 0.04, delay: 0.04 }); },
  notify: () => { tone({ freq: 880, dur: 0.08, gain: 0.04 }); tone({ freq: 1320, dur: 0.1, gain: 0.03, delay: 0.08 }); },
  count: () => tone({ freq: 980, dur: 0.05, type: 'sine', gain: 0.03 }),
  mile: () => { tone({ freq: 740, dur: 0.07, type: 'triangle', gain: 0.035 }); tone({ freq: 1110, dur: 0.12, type: 'triangle', gain: 0.03, delay: 0.06 }); }
};

/* Roket motoru: Crash turu boyunca süren kısık uğultu; çarpan büyüdükçe incelir. */
let motor = null;
function startMotor(c) {
  const len = c.sampleRate; const buf = c.createBuffer(1, len, c.sampleRate); const d = buf.getChannelData(0);
  for (let i = 0; i < len; i += 1) d[i] = Math.random() * 2 - 1;
  const noise = c.createBufferSource(); noise.buffer = buf; noise.loop = true;
  const filter = c.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 160;
  const hum = c.createOscillator(); hum.type = 'sawtooth'; hum.frequency.value = 46;
  const humGain = c.createGain(); humGain.gain.value = 0.16;
  const out = c.createGain(); out.gain.setValueAtTime(0.0001, c.currentTime); out.gain.exponentialRampToValueAtTime(0.03, c.currentTime + 0.5);
  noise.connect(filter); hum.connect(humGain).connect(filter); filter.connect(out).connect(c.destination);
  noise.start(); hum.start();
  return { noise, hum, filter, out };
}
function stopMotor() {
  if (!motor) return;
  const { noise, hum, out } = motor; motor = null;
  const t = ctx.currentTime;
  out.gain.cancelScheduledValues(t); out.gain.setTargetAtTime(0.0001, t, 0.05);
  noise.stop(t + 0.3); hum.stop(t + 0.3);
}

/* Dokunsal geri bildirim (destekleyen telefonlarda kısa titreşim). Ayrı bir kullanıcı ayarıdır. */
let haptics = true;
try { haptics = localStorage.getItem('pm_haptics') !== 'off'; } catch (_) { /* yoksay */ }
const VIBRATE = { win: [14, 50, 22], cashout: [10, 30, 12], lose: 26, crash: [24, 40, 30], capture: 9, notify: 7, bet: 6, move: 5, card: 5 };
export const haptic = {
  get supported() { return typeof navigator.vibrate === 'function'; },
  get enabled() { return haptics; },
  set(on) { haptics = !!on; try { localStorage.setItem('pm_haptics', haptics ? 'on' : 'off'); } catch (_) { /* yoksay */ } },
  play(name) {
    if (!haptics || !this.supported || !VIBRATE[name] || !userActive()) return;
    try { navigator.vibrate(VIBRATE[name]); } catch (_) { /* yoksay */ }
  }
};

export const sound = {
  play(name) { haptic.play(name); if (!enabled) return; try { SOUNDS[name]?.(); } catch (_) { /* yoksay */ } },
  /** m: o anki çarpan; null: motoru susturur. Her karede çağrılabilir. */
  engine(m) {
    if (m === null || !enabled || document.hidden) { stopMotor(); return; }
    try {
      const c = ac();
      if (!c || c.state !== 'running') return;
      motor = motor || startMotor(c);
      const k = Math.log(Math.max(1, m));
      motor.filter.frequency.setTargetAtTime(170 + k * 380, c.currentTime, 0.2);
      motor.hum.frequency.setTargetAtTime(46 + k * 34, c.currentTime, 0.2);
    } catch (_) { /* yoksay */ }
  },
  get enabled() { return enabled; },
  /** Kayıtlı ses (krupiye) çalmak için ortak ses bağlamı; ses kapalıyken ya da ilk dokunuştan önce null. */
  get context() { return enabled ? ac() : null; },
  set(on) { enabled = !!on; if (!enabled) stopMotor(); try { localStorage.setItem('pm_sound', enabled ? 'on' : 'off'); } catch (_) { /* yoksay */ } }
};

document.addEventListener('visibilitychange', () => { if (document.hidden) stopMotor(); });

// Tarayıcılar ses bağlamını ilk kullanıcı etkileşiminde açmaya izin verir.
const UNLOCK_EVENTS = ['pointerup', 'click', 'keydown'];
const unlock = () => {
  activated = true;
  if (!userActive()) return;
  if (enabled) ac();
  for (const ev of UNLOCK_EVENTS) window.removeEventListener(ev, unlock, true);
};
for (const ev of UNLOCK_EVENTS) window.addEventListener(ev, unlock, true);
