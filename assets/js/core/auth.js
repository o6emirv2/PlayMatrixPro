/*
 * Kimlik doğrulama: Firebase Auth (e-posta/şifre). Kullanıcı adıyla giriş sunucu üzerinden "custom token" ile yapılır.
 * Geliştirme modunda (sunucu devAuth=true) sahte oturum kullanılır.
 */
import { api } from './api.js?v=10';

let mod = null;
let auth = null;
let current = null;
let devMode = false;
let devToken = null;
let ready = false;
const subscribers = new Set();
// Sunucu uykudan uyanırken gönderilen giriş formu, giriş servisi hazır olana kadar burada bekler
let settle;
const started = new Promise((resolve, reject) => { settle = { resolve, reject }; });
started.catch(() => null); // bekleyen form yoksa hata zaten sayfada gösterilir
export function failAuth(error) { settle.reject(error); }

const ERRORS = {
  'auth/invalid-credential': 'E-posta veya şifre hatalı.',
  'auth/invalid-login-credentials': 'E-posta veya şifre hatalı.',
  'auth/wrong-password': 'E-posta veya şifre hatalı.',
  'auth/user-not-found': 'E-posta veya şifre hatalı.',
  'auth/invalid-email': 'Geçerli bir e-posta adresi gir.',
  'auth/email-already-in-use': 'Bu e-posta adresiyle zaten bir hesap var. Giriş yapmayı dene.',
  'auth/weak-password': 'Şifre en az 8 karakter olmalı.',
  'auth/too-many-requests': 'Çok fazla deneme yapıldı. Birkaç dakika sonra tekrar dene.',
  'auth/network-request-failed': 'Bağlantı kurulamadı. İnternetini kontrol et.',
  'auth/user-disabled': 'Bu hesap devre dışı bırakılmış.',
  'auth/operation-not-allowed': 'E-posta ile giriş şu an kapalı. Lütfen destekle iletişime geç.',
  'auth/requires-recent-login': 'Güvenlik için tekrar giriş yapman gerekiyor.',
  'auth/missing-email': 'E-posta adresini yaz.',
  'auth/invalid-custom-token': 'Oturum açılamadı. Tekrar dene.',
  'auth/unauthorized-continue-uri': 'Bu alan adı Firebase\'de yetkilendirilmemiş.',
  'auth/quota-exceeded': 'Günlük e-posta gönderim sınırına ulaşıldı. Yarın tekrar dene.'
};

export function authMessage(error) {
  if (!error) return 'Bir hata oluştu.';
  if (error.message && error.code && !String(error.code).startsWith('auth/')) return error.message;
  return ERRORS[error.code] || 'İşlem tamamlanamadı. Tekrar dene.';
}

function notify() { subscribers.forEach((fn) => { try { fn(snapshot()); } catch (e) { console.error(e); } }); }

function snapshot() {
  if (devMode) {
    if (!devToken) return { signedIn: false };
    const [, uid, email, verified] = devToken.split(':');
    return { signedIn: true, uid, email, emailVerified: verified !== '0' };
  }
  if (!current) return { signedIn: false };
  return { signedIn: true, uid: current.uid, email: current.email || '', emailVerified: !!current.emailVerified };
}

export function onAuth(fn) { subscribers.add(fn); if (ready) fn(snapshot()); }
export function currentAuth() { return snapshot(); }

export async function initAuth(cfg) {
  devMode = !!cfg.devAuth;
  if (devMode) {
    try { devToken = localStorage.getItem('pm_dev_token'); } catch { devToken = null; }
    ready = true; settle.resolve(); notify();
    return;
  }
  let app;
  try {
    app = await import('../../vendor/firebase/firebase-app.js');
    mod = await import('../../vendor/firebase/firebase-auth.js');
  } catch (error) { failAuth(error); throw error; }
  const fbApp = app.getApps().length ? app.getApp() : app.initializeApp(cfg.firebase);
  // getAuth(), kullanılmayan açılır pencere/yönlendirme girişi için apis.google.com betiğini de yükler;
  // yalnızca e-posta/şifre ve özel token kullanıldığından çözümleyicisiz başlatılır.
  try {
    auth = mod.initializeAuth(fbApp, { persistence: [mod.indexedDBLocalPersistence, mod.browserLocalPersistence, mod.browserSessionPersistence] });
  } catch (_) {
    auth = mod.getAuth(fbApp); // zaten başlatılmışsa mevcut örneği kullan
  }
  auth.languageCode = 'tr';
  await new Promise((resolve) => {
    let first = true;
    mod.onIdTokenChanged(auth, (user) => {
      current = user;
      if (first) { first = false; ready = true; settle.resolve(); resolve(); }
      notify();
    });
  });
}

export async function getToken(force = false) {
  if (devMode) return devToken;
  if (!current) return null;
  try { return await current.getIdToken(force); } catch { return null; }
}

const actionSettings = () => ({ url: `${location.origin}/?verified=1`, handleCodeInApp: false });

export async function login(identifier, password) {
  await started;
  const id = identifier.trim();
  if (devMode) {
    const r = await api.post('/api/dev/login', { name: id.split('@')[0] }, { auth: false });
    devToken = r.token; localStorage.setItem('pm_dev_token', devToken); notify();
    return;
  }
  if (id.includes('@')) {
    await mod.signInWithEmailAndPassword(auth, id, password);
  } else {
    const r = await api.post('/api/auth/login', { identifier: id, password }, { auth: false });
    await mod.signInWithCustomToken(auth, r.customToken);
  }
}

export async function register({ email, password }) {
  await started;
  if (devMode) { await login(email, password); return; }
  const cred = await mod.createUserWithEmailAndPassword(auth, email, password);
  try { await mod.sendEmailVerification(cred.user, actionSettings()); }
  catch { try { await mod.sendEmailVerification(cred.user); } catch (_) { /* sonra tekrar gönderilebilir */ } }
}

export async function logout() {
  if (devMode) { devToken = null; localStorage.removeItem('pm_dev_token'); notify(); return; }
  if (auth) await mod.signOut(auth);
}

export async function resetPassword(email) {
  await started;
  if (devMode) return;
  try { await mod.sendPasswordResetEmail(auth, email, actionSettings()); }
  catch (error) {
    if (error.code === 'auth/unauthorized-continue-uri' || error.code === 'auth/invalid-continue-uri') await mod.sendPasswordResetEmail(auth, email);
    else if (error.code !== 'auth/user-not-found') throw error; // hesap varlığını sızdırmamak için sessiz geç
  }
}

export async function resendVerification() {
  if (devMode || !current) return;
  try { await mod.sendEmailVerification(current, actionSettings()); }
  catch (error) { if (error.code === 'auth/unauthorized-continue-uri') await mod.sendEmailVerification(current); else throw error; }
}

/** E-posta doğrulandı mı? Firebase'den taze bilgi çeker ve token'ı yeniler. */
export async function refreshVerification() {
  if (devMode) return snapshot().emailVerified;
  if (!current) return false;
  await current.reload();
  await current.getIdToken(true);
  notify();
  return !!current.emailVerified;
}

export async function changePassword(currentPassword, newPassword) {
  if (devMode || !current) return;
  const cred = mod.EmailAuthProvider.credential(current.email, currentPassword);
  await mod.reauthenticateWithCredential(current, cred);
  await mod.updatePassword(current, newPassword);
}

export async function initAnalytics(cfg) {
  if (devMode || !cfg?.firebase?.measurementId) return;
  try {
    const appMod = await import('../../vendor/firebase/firebase-app.js');
    const an = await import('../../vendor/firebase/firebase-analytics.js');
    if (await an.isSupported()) an.getAnalytics(appMod.getApp());
  } catch (_) { /* analitik isteğe bağlıdır */ }
}
