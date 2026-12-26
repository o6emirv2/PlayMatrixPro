/*
 * Giriş, kayıt, şifre ve kullanıcı adı kurtarma, kullanıcı adı belirleme: video düzeninde alt sayfalar.
 * Giriş: "Mail / Kullanıcı Adı" sekmeleri, "Devam Et" ile şifre adımı. Kayıt: geri düğmeli "Hesap Oluştur".
 * Alanlar solda limon ikonlu, hatalar alanın altında kırmızı ("Boş bırakılamaz").
 */
import { h, icon, debounce, withLoading, fmtNum } from '../core/dom.js?v=7';
import { api } from '../core/api.js?v=7';
import * as auth from '../core/auth.js?v=7';
import { state, on, setBalance } from '../core/store.js?v=7';
import { openDrawer, openModal, toast } from '../core/ui.js?v=7';
import { setPendingProfile, createProfile } from '../core/app.js?v=7';
import { GAMES } from '../core/gate.js?v=7';

const USERNAME_RE = /^[a-zA-Z0-9_çğıöşüÇĞİÖŞÜ]{3,16}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EMPTY = 'Boş bırakılamaz';
const BAD_NAME = 'Kullanıcı adı 3–16 karakter olmalı: harf, rakam ve alt çizgi';
const BAD_EMAIL = 'Geçerli bir e-posta adresi gir';
const CREDENTIAL_ERRORS = new Set(['auth/invalid-credential', 'auth/invalid-login-credentials', 'auth/wrong-password', 'auth/user-not-found', 'LOGIN_FAILED']);

/** Dokunmatik cihazlarda klavye kendiliğinden açılmasın diye otomatik odak yalnızca fare/klavye ile. */
const canAutoFocus = () => matchMedia('(hover: hover) and (pointer: fine)').matches;
const focusLater = (input) => { if (canAutoFocus()) setTimeout(() => input.focus(), 60); };
const limeLink = (label, onClick) => h('button', { class: 'lime-link', type: 'button', on: { click: onClick } }, label);
const note = (text, label, onClick) => h('p', { class: 'form-note' }, `${text} `, limeLink(label, onClick));

function passwordScore(pw) {
  let s = 0;
  if (pw.length >= 8) s += 1;
  if (pw.length >= 12) s += 1;
  if (/[A-ZÇĞİÖŞÜ]/.test(pw) && /[a-zçğıöşü]/.test(pw)) s += 1;
  if (/\d/.test(pw) && /[^A-Za-z0-9çğıöşüÇĞİÖŞÜ]/.test(pw)) s += 1;
  return Math.max(pw ? 1 : 0, Math.min(4, s));
}

/** Video tipi alan: solda limon ikon, sağda temizle ya da göster düğmesi, altında yardım ve hata satırı. */
function fld({ id, placeholder, type = 'text', ico = '', autocomplete = 'off', maxlength = 120, help = '', clearable = false, inputmode = '', enterkeyhint = '' }) {
  const input = h('input', {
    class: 'fld-input', id, name: id, type, placeholder, autocomplete, maxlength,
    spellcheck: 'false', autocapitalize: 'none', autocorrect: 'off', 'aria-label': placeholder,
    inputmode: inputmode || null, enterkeyhint: enterkeyhint || null, 'aria-describedby': `${id}-help ${id}-err`
  });
  const box = h('div', { class: 'fld' }, ico ? h('span', { class: 'fld-ico', 'aria-hidden': 'true' }, icon(ico)) : null, input);
  const helpEl = h('div', { class: 'fld-help', id: `${id}-help` }, help);
  const errEl = h('div', { class: 'fld-err', id: `${id}-err`, 'aria-live': 'polite' });
  const setError = (msg) => {
    errEl.textContent = msg || '';
    box.classList.toggle('is-invalid', !!msg);
    if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  };
  const setHelp = (text, tone = '') => { helpEl.textContent = text || ''; helpEl.className = `fld-help${tone ? ` is-${tone}` : ''}`; };
  if (type === 'password') {
    const eye = h('button', { class: 'fld-btn', type: 'button', 'aria-label': 'Şifreyi göster', 'aria-pressed': 'false' }, icon('eye-off'));
    eye.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      eye.replaceChildren(icon(show ? 'eye' : 'eye-off'));
      eye.setAttribute('aria-label', show ? 'Şifreyi gizle' : 'Şifreyi göster');
      eye.setAttribute('aria-pressed', String(show));
    });
    box.append(eye);
  } else if (clearable) {
    const x = h('button', { class: 'fld-btn', type: 'button', 'aria-label': 'Temizle', hidden: true }, icon('x'));
    x.addEventListener('click', () => { input.value = ''; x.hidden = true; setError(''); input.focus(); input.dispatchEvent(new Event('input', { bubbles: true })); });
    input.addEventListener('input', () => { x.hidden = !input.value; });
    box.append(x);
  }
  input.addEventListener('input', () => { if (errEl.textContent) setError(''); });
  // Kutunun boş kısmına (ikon dahil) dokununca da yazma alanı odaklansın
  box.addEventListener('mousedown', (e) => { if (e.target !== input && !e.target.closest('button')) { e.preventDefault(); input.focus(); } });
  return { el: h('div', { class: 'fld-wrap' }, box, helpEl, errEl), input, box, setError, setHelp };
}

function alertBox() { return h('div', { class: 'form-error', role: 'alert' }); }
function showAlert(box, msg) { box.textContent = msg || ''; box.classList.toggle('is-visible', !!msg); }
const submitBtn = (label) => h('button', { class: 'btn btn-gold btn-block auth-submit', type: 'submit' }, label);

/** Kullanıcı adı alanına canlı uygunluk denetimi bağlar; son sonucu döndüren fonksiyon verir. */
function watchUsername(field) {
  let ok = false;
  let seq = 0;
  const check = debounce(async () => {
    const v = field.input.value.trim();
    const mine = ++seq;
    ok = false;
    field.setHelp('');
    if (!v) return;
    if (!USERNAME_RE.test(v)) { field.setError(BAD_NAME); return; }
    try {
      const r = await api.get(`/api/auth/username-available?name=${encodeURIComponent(v)}`, { auth: false });
      if (mine !== seq) return;
      ok = !!r.available;
      if (r.available) field.setHelp('Bu kullanıcı adı boşta', 'ok');
      else field.setError(r.reason || 'Bu kullanıcı adı alınmış');
    } catch (_) { /* denetim gönderimde tekrarlanır */ }
  }, 350);
  field.input.addEventListener('input', check);
  return () => ok;
}

/* ---------------- Giriş ---------------- */
const LOGIN_KINDS = {
  mail: { tab: 'Mail', placeholder: 'Mail Adresi', type: 'email', inputmode: 'email', max: 120, help: 'E-posta adresin ve şifrenle giriş yap' },
  name: { tab: 'Kullanıcı Adı', placeholder: 'Kullanıcı Adı', type: 'text', inputmode: 'text', max: 16, help: 'Kullanıcı adın ve şifrenle giriş yap' }
};
const savedKind = () => { try { return localStorage.getItem('pm_login_kind') === 'name' ? 'name' : 'mail'; } catch (_) { return 'mail'; } };

function loginView(go) {
  let kind = savedKind();
  let step = 1;
  const idf = fld({ id: 'loginId', placeholder: 'Mail Adresi', type: 'email', autocomplete: 'username', clearable: true, enterkeyhint: 'next' });
  const pwf = fld({ id: 'loginPw', placeholder: 'Şifre', type: 'password', ico: 'key-f', autocomplete: 'current-password', enterkeyhint: 'go' });
  const tabBtns = Object.fromEntries(Object.entries(LOGIN_KINDS).map(([k, v]) => [k, h('button', { class: 'tab', role: 'tab', type: 'button', id: `loginTab-${k}`, 'aria-controls': 'loginId', on: { click: () => setKind(k) } }, v.tab)]));
  const tabs = h('div', { class: 'tabs auth-tabs', role: 'tablist', 'aria-label': 'Giriş yöntemi' }, Object.values(tabBtns));
  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = kind === 'mail' ? 'name' : 'mail';
    setKind(next); tabBtns[next].focus();
  });
  const pwStep = h('div', { class: 'auth-step', hidden: true }, pwf.el,
    h('div', { class: 'auth-links' }, limeLink('Şifremi unuttum', () => go('forgot')), limeLink('Kullanıcı adımı unuttum', () => go('forgotName'))));
  const alert = alertBox();
  const submit = submitBtn('Devam Et');
  const form = h('form', { class: 'auth-form', novalidate: true, 'aria-label': 'Giriş yap' }, tabs, idf.el, pwStep, alert, submit, note('Üyeliğin yok mu?', 'Kayıt Ol', () => go('register')));

  function setStep(n) {
    step = n;
    pwStep.hidden = n !== 2;
    submit.textContent = n === 2 ? 'Giriş Yap' : 'Devam Et';
  }
  function setKind(k, { keepValue = false } = {}) {
    const v = LOGIN_KINDS[k];
    const changed = k !== kind;
    kind = k;
    for (const [key, b] of Object.entries(tabBtns)) { b.setAttribute('aria-selected', String(key === k)); b.tabIndex = key === k ? 0 : -1; }
    idf.input.type = v.type;
    idf.input.inputMode = v.inputmode;
    idf.input.placeholder = v.placeholder;
    idf.input.maxLength = v.max;
    idf.input.setAttribute('aria-label', v.placeholder);
    idf.setHelp(v.help);
    if (changed && !keepValue) { idf.input.value = ''; idf.input.dispatchEvent(new Event('input')); setStep(1); }
    idf.setError(''); pwf.setError(''); showAlert(alert, '');
    try { localStorage.setItem('pm_login_kind', k); } catch (_) { /* yoksay */ }
  }
  setKind(kind);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showAlert(alert, '');
    let id = idf.input.value.trim();
    if (!id) { idf.setError(EMPTY); idf.input.focus(); return; }
    // Yanlış sekmeye yazılanı nazikçe düzelt: "@" varsa e-posta, yoksa kullanıcı adı
    if (kind === 'name' && id.includes('@')) setKind('mail', { keepValue: true });
    else if (kind === 'mail' && !id.includes('@') && USERNAME_RE.test(id)) setKind('name', { keepValue: true });
    id = idf.input.value.trim();
    if (kind === 'mail' && !EMAIL_RE.test(id)) { idf.setError(BAD_EMAIL); idf.input.focus(); return; }
    if (kind === 'name' && !USERNAME_RE.test(id)) { idf.setError(BAD_NAME); idf.input.focus(); return; }
    if (step === 1) { setStep(2); pwf.input.focus(); return; }
    const password = pwf.input.value;
    if (!password) { pwf.setError(EMPTY); pwf.input.focus(); return; }
    await withLoading(submit, async () => {
      try {
        await auth.login(id, password);
        go.close(); // yalnızca bu sayfayı kapatır: profili eksik hesapta açılan "Kullanıcı Adını Seç" sayfası kalır
        toast({ title: 'Giriş yapıldı', body: document.body.classList.contains('admin-page') ? 'Şimdi yönetici doğrulamasını tamamla.' : go.target ? `${go.target.name} açılıyor…` : 'Masalar seni bekliyor.', tone: 'ok' });
      } catch (error) {
        const msg = auth.authMessage(error);
        if (CREDENTIAL_ERRORS.has(error.code)) { pwf.setError(msg); pwf.input.select(); }
        else showAlert(alert, msg);
      }
    });
  });
  focusLater(idf.input);
  return form;
}

/* ---------------- Kayıt ---------------- */
/** Kayıtta yazılan promosyon kodu, profil oluşunca ("registered") tek sefer kullanılır. */
let pendingPromo = '';
let promoHooked = false;
function redeemAfterSignup(code) {
  pendingPromo = code;
  if (promoHooked) return;
  promoHooked = true;
  on('registered', async () => {
    const c = pendingPromo;
    pendingPromo = '';
    if (!c) return;
    try {
      const r = await api.post('/api/rewards/promo', { code: c });
      setBalance(r.balance);
      toast({ title: `${r.code} kodu kullanıldı`, body: `+${fmtNum(r.amount)} MC`, tone: 'gold' });
    } catch (error) {
      toast({ title: 'Promosyon kodu kullanılamadı', body: `${error.message} Kodu Ödüller bölümünden yeniden deneyebilirsin.`, tone: 'error', timeout: 8000 });
    }
  });
}

function registerView(go) {
  const r = state.config?.rewards || {};
  const em = fld({ id: 'regEmail', placeholder: 'Mail Adresi', type: 'email', ico: 'mail-f', autocomplete: 'email', inputmode: 'email', enterkeyhint: 'next' });
  const un = fld({ id: 'regName', placeholder: 'Kullanıcı Adı', ico: 'user-circle-f', autocomplete: 'username', maxlength: 16, enterkeyhint: 'next' });
  const pw = fld({ id: 'regPw', placeholder: 'Şifre', type: 'password', ico: 'key-f', autocomplete: 'new-password', enterkeyhint: 'done' });
  const strength = h('div', { class: 'strength', 'aria-hidden': 'true', hidden: true, data: { score: '0' } }, h('span'), h('span'), h('span'), h('span'));
  pw.el.insertBefore(strength, pw.el.querySelector('.fld-help'));
  pw.input.addEventListener('input', () => { strength.hidden = !pw.input.value; strength.dataset.score = String(passwordScore(pw.input.value)); });
  const nameOk = watchUsername(un);

  // Videodaki "Bonus Seçiniz" yerine: gerçek para bonusu yok, ücretsiz MC ödülü bilgisi
  const reward = h('div', { class: 'fld fld-info', role: 'note' },
    h('span', { class: 'fld-ico', 'aria-hidden': 'true' }, icon('gift-f')),
    h('span', { class: 'fld-text' }, 'Kayıtta ', h('b', {}, `${fmtNum(r.signup ?? 1000)} MC`), ' + onayda ', h('b', {}, `${fmtNum(r.emailVerify ?? 2500)} MC`)));

  const promo = fld({ id: 'regPromo', placeholder: 'Promosyon Kodu', ico: 'ticket-f', maxlength: 24 });
  promo.input.addEventListener('input', () => { promo.input.value = promo.input.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''); });
  const promoWrap = h('div', { class: 'auth-collapse', id: 'regPromoWrap', hidden: true }, promo.el);
  const promoToggle = h('button', { class: 'auth-toggle', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'regPromoWrap' }, h('span', {}, 'Promosyon Kodu (İsteğe Bağlı)'), icon('chevron-down'));
  promoToggle.addEventListener('click', () => {
    const open = promoWrap.hidden;
    promoWrap.hidden = !open;
    promoToggle.setAttribute('aria-expanded', String(open));
    if (open) promo.input.focus();
  });

  const terms = h('input', { class: 'tick-input', type: 'checkbox', id: 'regTerms', 'aria-describedby': 'regTerms-err' });
  const termsErr = h('div', { class: 'fld-err tick-err', id: 'regTerms-err', 'aria-live': 'polite' });
  const tick = h('label', { class: 'tick', for: 'regTerms' }, terms, h('span', { class: 'tick-box', 'aria-hidden': 'true' }, icon('check')),
    h('span', { class: 'tick-text' },
      h('a', { href: '/legal/gizlilik.html', target: '_blank', rel: 'noopener' }, 'Gizlilik Politikası'), ' ', h('span', { class: 'lime-u' }, 've'), ' ',
      h('a', { href: '/legal/kullanim-kosullari.html', target: '_blank', rel: 'noopener' }, 'Kullanım Koşulları'), ', 18 yaşından büyüğüm. ',
      h('span', { class: 'lime-u' }, 'Katılıyorum')));
  const setTermsError = (msg) => { termsErr.textContent = msg || ''; tick.classList.toggle('is-invalid', !!msg); };
  terms.addEventListener('change', () => { if (terms.checked) setTermsError(''); });

  const alert = alertBox();
  const submit = submitBtn('Kayıt Ol');
  const form = h('form', { class: 'auth-form is-register', novalidate: true, 'aria-label': 'Hesap oluştur' },
    em.el, un.el, pw.el, reward, promoToggle, promoWrap,
    h('div', { class: 'tick-wrap' }, tick, termsErr),
    alert, submit,
    note('Üyeliğin mi var?', 'Giriş yap', () => go('login')));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showAlert(alert, '');
    const email = em.input.value.trim();
    const username = un.input.value.trim();
    const password = pw.input.value;
    const code = promo.input.value.trim();
    const problems = [];
    if (!email) { em.setError(EMPTY); problems.push(em.input); } else if (!EMAIL_RE.test(email)) { em.setError(BAD_EMAIL); problems.push(em.input); }
    if (!username) { un.setError(EMPTY); problems.push(un.input); } else if (!USERNAME_RE.test(username)) { un.setError(BAD_NAME); problems.push(un.input); }
    if (!password) { pw.setError(EMPTY); problems.push(pw.input); } else if (password.length < 8) { pw.setError('Şifre en az 8 karakter olmalı'); problems.push(pw.input); }
    if (code && code.length < 4) { promo.setError('Kodu eksiksiz yaz'); problems.push(promo.input); }
    if (!terms.checked) { setTermsError(EMPTY); problems.push(terms); }
    if (problems.length) { if (problems[0] !== terms) problems[0].focus(); return; }
    await withLoading(submit, async () => {
      try {
        if (!nameOk()) {
          const a = await api.get(`/api/auth/username-available?name=${encodeURIComponent(username)}`, { auth: false });
          if (!a.available) { un.setError(a.reason || 'Bu kullanıcı adı alınmış'); un.input.focus(); return; }
        }
        setPendingProfile({ username });
        redeemAfterSignup(code);
        await auth.register({ email, password });
        go.close();
      } catch (error) {
        setPendingProfile(null);
        pendingPromo = '';
        const msg = auth.authMessage(error);
        if (['auth/email-already-in-use', 'auth/invalid-email', 'auth/missing-email'].includes(error.code)) { em.setError(msg); em.input.focus(); }
        else if (error.code === 'auth/weak-password') { pw.setError(msg); pw.input.focus(); }
        else showAlert(alert, msg);
      }
    });
  });
  focusLater(em.input);
  return form;
}

/* ---------------- Şifremi unuttum ---------------- */
function forgotView(go) {
  const em = fld({ id: 'fgEmail', placeholder: 'Mail Adresi', type: 'email', ico: 'mail-f', autocomplete: 'email', inputmode: 'email', enterkeyhint: 'send', help: 'Şifre yenileme bağlantısı bu adrese gönderilir' });
  const alert = alertBox();
  const submit = submitBtn('Bağlantı Gönder');
  const done = h('div', { class: 'auth-done', role: 'status', hidden: true }, icon('mail-check'), h('strong', {}, 'Bağlantı gönderildi'),
    h('p', {}, 'Bu adrese kayıtlı bir hesap varsa sıfırlama bağlantısı birkaç dakika içinde gelir. Gereksiz klasörünü de kontrol et.'));
  const form = h('form', { class: 'auth-form', novalidate: true, 'aria-label': 'Şifremi unuttum' },
    h('p', { class: 'auth-lead' }, 'Hesabına bağlı e-posta adresini yaz; şifreni yenilemen için bir bağlantı gönderelim.'),
    em.el, alert, submit, done,
    note('Kullanıcı adını mı unuttun?', 'Kullanıcı adını bul', () => go('forgotName')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showAlert(alert, '');
    const email = em.input.value.trim();
    if (!email) { em.setError(EMPTY); em.input.focus(); return; }
    if (!EMAIL_RE.test(email)) { em.setError(BAD_EMAIL); em.input.focus(); return; }
    await withLoading(submit, async () => {
      try { await auth.resetPassword(email); done.hidden = false; submit.hidden = true; }
      catch (error) { showAlert(alert, auth.authMessage(error)); }
    });
  });
  focusLater(em.input);
  return form;
}

/* ---------------- Kullanıcı adımı unuttum ---------------- */
/** Giriş sonrası profil (kullanıcı adı) yüklenene kadar bekler. */
function waitForUsername(timeoutMs = 12000) {
  return new Promise((resolve) => {
    const settled = () => ['ready', 'needsProfile', 'banned', 'guest'].includes(state.auth.status) && (state.auth.status !== 'ready' || !!state.profile);
    if (settled() && state.auth.status !== 'guest') { resolve(state.profile?.username || null); return; }
    let off = () => {};
    const timer = setTimeout(() => { off(); resolve(state.profile?.username || null); }, timeoutMs);
    off = on('auth', () => { if (settled() && state.auth.status !== 'guest') { clearTimeout(timer); off(); resolve(state.profile?.username || null); } });
  });
}

function forgotNameView(go) {
  const em = fld({ id: 'fnEmail', placeholder: 'Mail Adresi', type: 'email', ico: 'mail-f', autocomplete: 'email', inputmode: 'email', enterkeyhint: 'next' });
  const pw = fld({ id: 'fnPw', placeholder: 'Şifre', type: 'password', ico: 'key-f', autocomplete: 'current-password', enterkeyhint: 'go' });
  const alert = alertBox();
  const submit = submitBtn('Kullanıcı Adımı Göster');
  const reveal = h('div', { class: 'auth-done', role: 'status', hidden: true });
  const fields = h('div', { class: 'auth-form' }, em.el, pw.el, alert, submit);
  const form = h('form', { class: 'auth-form', novalidate: true, 'aria-label': 'Kullanıcı adımı unuttum' },
    h('p', { class: 'auth-lead' }, 'E-posta adresin ve şifrenle giriş yaparız, kullanıcı adını hemen gösteririz. Bundan sonra e-postanla da giriş yapabilirsin.'),
    reveal, fields,
    note('Şifreni de mi unuttun?', 'Şifreni sıfırla', () => go('forgot')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showAlert(alert, '');
    const email = em.input.value.trim();
    const password = pw.input.value;
    let bad = false;
    if (!email) { em.setError(EMPTY); bad = true; } else if (!EMAIL_RE.test(email)) { em.setError(BAD_EMAIL); bad = true; }
    if (!password) { pw.setError(EMPTY); bad = true; }
    if (bad) { (em.box.classList.contains('is-invalid') ? em.input : pw.input).focus(); return; }
    await withLoading(submit, async () => {
      try {
        await auth.login(email, password);
        const name = await waitForUsername();
        if (state.auth.status === 'needsProfile') return; // kullanıcı adı hiç seçilmemiş: seçim sayfası açılır
        fields.hidden = true;
        reveal.hidden = false;
        reveal.replaceChildren(icon(name ? 'badge-check' : 'circle-check'), h('span', {}, name ? 'Kullanıcı adın' : 'Giriş yapıldı'),
          name ? h('strong', {}, name) : null,
          h('p', {}, name ? 'Giriş yaptın. Bundan sonra bu adla ya da e-postanla giriş yapabilirsin.' : 'Kullanıcı adın birazdan profil menüsünde görünecek.'),
          h('button', { class: 'btn btn-gold btn-block', type: 'button', on: { click: () => go.close() } }, name ? 'Masalara Geç' : 'Tamam'));
      } catch (error) {
        const msg = auth.authMessage(error);
        if (CREDENTIAL_ERRORS.has(error.code)) pw.setError(msg); else showAlert(alert, msg);
      }
    });
  });
  focusLater(em.input);
  return form;
}

/* ---------------- Kullanıcı adı belirleme (profil yok) ---------------- */
export function openUsernameSetup() {
  const un = fld({ id: 'setupName', placeholder: 'Kullanıcı Adı', ico: 'user-circle-f', autocomplete: 'username', maxlength: 16, enterkeyhint: 'done' });
  un.setHelp('Diğer oyuncular seni bu adla görür');
  const nameOk = watchUsername(un);
  const alert = alertBox();
  const submit = submitBtn('Devam Et');
  const form = h('form', { class: 'auth-form', novalidate: true, 'aria-label': 'Kullanıcı adını seç' },
    h('div', { class: 'fld fld-info', role: 'note' }, h('span', { class: 'fld-ico', 'aria-hidden': 'true' }, icon('gift-f')),
      h('span', { class: 'fld-text' }, 'Profilini oluştur, ', h('b', {}, `${fmtNum(state.config?.rewards?.signup || 1000)} MC`), ' hesabında')),
    un.el, alert, submit,
    note('Başka bir hesapla mı gireceksin?', 'Çıkış yap', async () => { await auth.logout(); drawer.close(); }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showAlert(alert, '');
    const username = un.input.value.trim();
    if (!username) { un.setError(EMPTY); un.input.focus(); return; }
    if (!USERNAME_RE.test(username)) { un.setError(BAD_NAME); un.input.focus(); return; }
    await withLoading(submit, async () => {
      try {
        if (!nameOk()) {
          const a = await api.get(`/api/auth/username-available?name=${encodeURIComponent(username)}`, { auth: false });
          if (!a.available) { un.setError(a.reason || 'Bu kullanıcı adı alınmış'); return; }
        }
        await createProfile({ username }); // "registered" olayı hoş geldin mesajını ve bekleyen promosyon kodunu işler
        drawer.close();
      } catch (error) {
        if (error.code === 'USERNAME_TAKEN') { un.setError(error.message); un.input.focus(); } else showAlert(alert, error.message);
      }
    });
  });
  const drawer = openDrawer({ title: 'Kullanıcı Adını Seç', content: form, className: 'auth-sheet' });
  focusLater(un.input);
}

/* ---------------- Askıya alınmış hesap ---------------- */
export function openBanned() {
  const mail = state.config?.home?.contact?.email || '';
  openModal({
    title: 'Hesabın askıda',
    content: h('div', { class: 'form' },
      h('p', { class: 'muted' }, state.auth.message || 'Hesabın yönetici tarafından askıya alındı.'),
      mail ? h('p', { class: 'muted' }, 'İtiraz için ', h('a', { class: 'lime-link', href: `mailto:${mail}` }, mail), ' adresine yazabilirsin.') : null),
    actions: [
      { label: 'Kapat', variant: 'btn-ghost' },
      { label: 'Çıkış yap', variant: 'btn-danger', onClick: async (close) => { close(); await auth.logout().catch(() => null); } }
    ]
  });
}

/* ---------------- Sayfa yönetimi ---------------- */
const VIEWS = { login: loginView, register: registerView, forgot: forgotView, forgotName: forgotNameView };
const TITLES = { login: 'Giriş Yap', register: 'Hesap Oluştur', forgot: 'Şifremi Unuttum', forgotName: 'Kullanıcı Adımı Unuttum' };

/**
 * onClose(signedIn): sayfa kapandığında oturumun açılıp açılmadığı bilgisiyle çağrılır.
 * target: girişten sonra açılacak oyun; sayfanın üstünde görseliyle gösterilir ve görünümler arasında kalır.
 */
export function openAuth(mode = 'login', { onClose = null, target = null } = {}) {
  const holder = h('div', { class: 'auth' });
  const banner = target ? h('div', { class: 'auth-game', data: { tone: target.game } },
    h('img', { src: GAMES[target.game].art, alt: '', width: '64', height: '64', decoding: 'async' }),
    h('span', {}, h('small', {}, 'Girişten sonra açılacak'), h('strong', {}, target.name)),
    icon('play-f')) : null;
  const drawer = openDrawer({ title: TITLES[mode] || TITLES.login, content: h('div', { class: 'auth-wrap' }, banner, holder), className: 'auth-sheet', onClose: () => onClose?.(!!auth.currentAuth().signedIn) });
  const trail = [];
  let current = null;
  const go = (m, { back = false } = {}) => {
    if (!VIEWS[m]) m = 'login';
    if (!back && current && current !== m) trail.push(current);
    if (m === 'login') trail.length = 0;
    current = m;
    drawer.setTitle(TITLES[m]);
    drawer.setBack?.(m === 'login' ? null : () => go(trail.pop() || 'login', { back: true }));
    holder.replaceChildren(VIEWS[m](go));
    drawer.body.scrollTop = 0;
  };
  go.close = () => drawer.close();
  go.target = target;
  go(mode);
}
