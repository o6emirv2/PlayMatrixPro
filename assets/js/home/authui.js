/* Giriş, kayıt, şifre sıfırlama, kullanıcı adı bulma ve kullanıcı adı belirleme sayfası. */
import { h, icon, debounce, withLoading } from '../core/dom.js';
import { api } from '../core/api.js';
import * as auth from '../core/auth.js';
import { state, on } from '../core/store.js';
import { openDrawer, closeDrawer, toast } from '../core/ui.js';
import { setPendingProfile, refreshProfile } from '../core/app.js';

const USERNAME_RE = /^[a-zA-Z0-9_çğıöşüÇĞİÖŞÜ]{3,16}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** Dokunmatik cihazlarda klavye kendiliğinden açılmasın diye otomatik odak yalnızca fare/klavye ile. */
const canAutoFocus = () => matchMedia('(hover: hover) and (pointer: fine)').matches;
const focusLater = (input) => { if (canAutoFocus()) setTimeout(() => input.focus(), 60); };
const linkBtn = (label, onClick) => h('a', { href: '#', class: 'link', on: { click: (e) => { e.preventDefault(); onClick(); } } }, label);

function passwordScore(pw) {
  let s = 0;
  if (pw.length >= 8) s += 1;
  if (pw.length >= 12) s += 1;
  if (/[A-ZÇĞİÖŞÜ]/.test(pw) && /[a-zçğıöşü]/.test(pw)) s += 1;
  if (/\d/.test(pw) && /[^A-Za-z0-9çğıöşüÇĞİÖŞÜ]/.test(pw)) s += 1;
  return Math.max(pw ? 1 : 0, Math.min(4, s));
}

function field({ id, label, type = 'text', placeholder = '', autocomplete = 'off', maxlength = 120, hint = '', value = '', required = true }) {
  const input = h('input', { class: 'input', id, name: id, type, placeholder, autocomplete, maxlength, value, required: required || undefined, spellcheck: 'false', autocapitalize: 'none' });
  const hintEl = h('div', { class: 'field-hint', id: `${id}-hint` }, hint);
  let control = input;
  if (type === 'password') {
    const toggle = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Şifreyi göster' }, icon('eye'));
    toggle.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.replaceChildren(icon(show ? 'eye-off' : 'eye'));
      toggle.setAttribute('aria-label', show ? 'Şifreyi gizle' : 'Şifreyi göster');
    });
    control = h('div', { class: 'input-group' }, input, toggle);
  }
  return { el: h('div', { class: 'field' }, h('label', { class: 'field-label', for: id }, label), control, hintEl), input, hint: hintEl };
}

function errorBox() { return h('div', { class: 'form-error', role: 'alert' }); }
function showError(box, msg) { box.textContent = msg || ''; box.classList.toggle('is-visible', !!msg); }

function loginForm(switchTo) {
  const err = errorBox();
  const id = field({ id: 'loginId', label: 'E-posta veya kullanıcı adı', autocomplete: 'username', placeholder: 'ornek@eposta.com' });
  const pw = field({ id: 'loginPw', label: 'Şifre', type: 'password', autocomplete: 'current-password', placeholder: '••••••••' });
  const submit = h('button', { class: 'btn btn-gold btn-lg btn-block', type: 'submit' }, 'Giriş yap');
  const form = h('form', { class: 'form', novalidate: true }, err, id.el, pw.el,
    h('div', { class: 'form-links' },
      h('button', { class: 'btn btn-ghost btn-xs', type: 'button', on: { click: () => switchTo('forgotName') } }, 'Kullanıcı adımı unuttum'),
      h('button', { class: 'btn btn-ghost btn-xs', type: 'button', on: { click: () => switchTo('forgot') } }, 'Şifremi unuttum')),
    submit,
    h('p', { class: 'form-note' }, 'Hesabın yok mu? ', linkBtn('Ücretsiz kayıt ol', () => switchTo('register'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError(err, '');
    const identifier = id.input.value.trim();
    const password = pw.input.value;
    if (!identifier || !password) return showError(err, 'E-posta/kullanıcı adı ve şifreni yaz.');
    await withLoading(submit, async () => {
      try {
        await auth.login(identifier, password);
        closeDrawer();
        toast({ title: 'Giriş yapıldı', body: 'Masalar seni bekliyor.', tone: 'ok' });
      } catch (error) { showError(err, auth.authMessage(error)); }
    });
  });
  focusLater(id.input);
  return form;
}

function registerForm(switchTo) {
  const cfg = state.config?.rewards || { signup: 1000, emailVerify: 2500 };
  const err = errorBox();
  const un = field({ id: 'regName', label: 'Kullanıcı adı', placeholder: 'ör. masa_kurdu', maxlength: 16, hint: '3–16 karakter: harf, rakam ve alt çizgi.' });
  const em = field({ id: 'regEmail', label: 'E-posta', type: 'email', autocomplete: 'email', placeholder: 'ornek@eposta.com' });
  const pw = field({ id: 'regPw', label: 'Şifre', type: 'password', autocomplete: 'new-password', placeholder: 'En az 8 karakter' });
  const strength = h('div', { class: 'strength', 'aria-hidden': 'true', data: { score: '0' } }, h('span'), h('span'), h('span'), h('span'));
  pw.el.insertBefore(strength, pw.hint);
  const fn = field({ id: 'regFull', label: 'Ad soyad (isteğe bağlı)', autocomplete: 'name', placeholder: 'Yalnızca sen görürsün', maxlength: 60, required: false });
  const terms = h('input', { type: 'checkbox', id: 'regTerms' });
  const submit = h('button', { class: 'btn btn-gold btn-lg btn-block', type: 'submit' }, 'Hesabımı oluştur');
  let nameOk = false;
  const checkName = debounce(async () => {
    const v = un.input.value.trim();
    nameOk = false;
    if (!v) { un.hint.textContent = '3–16 karakter: harf, rakam ve alt çizgi.'; un.hint.className = 'field-hint'; return; }
    if (!USERNAME_RE.test(v)) { un.hint.textContent = 'Yalnızca harf, rakam ve alt çizgi; 3–16 karakter.'; un.hint.className = 'field-hint is-error'; return; }
    try {
      const r = await api.get(`/api/auth/username-available?name=${encodeURIComponent(v)}`, { auth: false });
      nameOk = !!r.available;
      un.hint.textContent = r.available ? 'Bu kullanıcı adı boşta.' : (r.reason || 'Bu kullanıcı adı alınmış.');
      un.hint.className = `field-hint ${r.available ? 'is-ok' : 'is-error'}`;
    } catch (_) { un.hint.textContent = ''; }
  }, 350);
  un.input.addEventListener('input', checkName);
  pw.input.addEventListener('input', () => { strength.dataset.score = String(passwordScore(pw.input.value)); });
  const form = h('form', { class: 'form', novalidate: true },
    h('div', { class: 'reward-banner' }, icon('gift'), h('span', {}, `Kayıtta ${cfg.signup.toLocaleString('tr-TR')} MC, e-postanı doğruladığında ${cfg.emailVerify.toLocaleString('tr-TR')} MC daha.`)),
    err, un.el, em.el, pw.el, fn.el,
    h('label', { class: 'check', for: 'regTerms' }, terms, h('span', {}, h('a', { href: '/legal/kullanim-kosullari.html', target: '_blank', class: 'link' }, 'Kullanım koşullarını'), ' ve ', h('a', { href: '/legal/gizlilik.html', target: '_blank', class: 'link' }, 'gizlilik politikasını'), ' okudum, kabul ediyorum. 18 yaşından büyüğüm veya veli iznim var.')),
    submit,
    h('p', { class: 'form-note' }, 'Zaten hesabın var mı? ', linkBtn('Giriş yap', () => switchTo('login'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError(err, '');
    const username = un.input.value.trim();
    const email = em.input.value.trim();
    const password = pw.input.value;
    if (!USERNAME_RE.test(username)) return showError(err, 'Kullanıcı adı 3–16 karakter olmalı; harf, rakam ve alt çizgi kullanabilirsin.');
    if (!EMAIL_RE.test(email)) return showError(err, 'Geçerli bir e-posta adresi gir.');
    if (password.length < 8) return showError(err, 'Şifre en az 8 karakter olmalı.');
    if (!terms.checked) return showError(err, 'Devam etmek için koşulları kabul etmelisin.');
    await withLoading(submit, async () => {
      try {
        if (!nameOk) {
          const r = await api.get(`/api/auth/username-available?name=${encodeURIComponent(username)}`, { auth: false });
          if (!r.available) return showError(err, r.reason || 'Bu kullanıcı adı alınmış. Başka bir ad dene.');
        }
        setPendingProfile({ username, fullName: fn.input.value.trim() });
        await auth.register({ email, password });
        closeDrawer();
      } catch (error) {
        setPendingProfile(null);
        showError(err, auth.authMessage(error));
      }
    });
  });
  focusLater(un.input);
  return form;
}

function forgotForm(switchTo) {
  const err = errorBox();
  const em = field({ id: 'fgEmail', label: 'E-posta', type: 'email', autocomplete: 'email', placeholder: 'ornek@eposta.com' });
  const submit = h('button', { class: 'btn btn-gold btn-lg btn-block', type: 'submit' }, 'Sıfırlama bağlantısı gönder');
  const done = h('div', { class: 'reward-banner', hidden: true }, icon('mail-check'), h('span', {}, 'Bu adrese kayıtlı bir hesap varsa sıfırlama bağlantısı birkaç dakika içinde gelecek. Gereksiz klasörünü de kontrol et.'));
  const form = h('form', { class: 'form', novalidate: true },
    h('p', { class: 'muted' }, 'Hesabına bağlı e-posta adresini yaz; şifreni yenilemen için bir bağlantı gönderelim.'),
    err, done, em.el, submit,
    h('p', { class: 'form-note' }, 'Kullanıcı adını mı unuttun? ', linkBtn('Kullanıcı adını bul', () => switchTo('forgotName'))),
    h('p', { class: 'form-note' }, linkBtn('Girişe dön', () => switchTo('login'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError(err, '');
    const email = em.input.value.trim();
    if (!EMAIL_RE.test(email)) return showError(err, 'Geçerli bir e-posta adresi gir.');
    await withLoading(submit, async () => {
      try { await auth.resetPassword(email); done.hidden = false; submit.hidden = true; }
      catch (error) { showError(err, auth.authMessage(error)); }
    });
  });
  focusLater(em.input);
  return form;
}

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

function forgotNameForm(switchTo) {
  const err = errorBox();
  const em = field({ id: 'fnEmail', label: 'Hesabının e-posta adresi', type: 'email', autocomplete: 'email', placeholder: 'ornek@eposta.com' });
  const pw = field({ id: 'fnPw', label: 'Şifre', type: 'password', autocomplete: 'current-password', placeholder: '••••••••' });
  const submit = h('button', { class: 'btn btn-gold btn-lg btn-block', type: 'submit' }, 'Kullanıcı adımı göster');
  const reveal = h('div', { class: 'name-reveal', role: 'status', hidden: true });
  const fields = h('div', { class: 'form' }, em.el, pw.el, submit);
  const form = h('form', { class: 'form', novalidate: true },
    h('div', { class: 'info-banner' }, icon('info'), h('span', {}, 'Kullanıcı adın olmadan da e-posta adresin ve şifrenle giriş yapabilirsin. Bilgilerini yazdığında giriş yapar ve kullanıcı adını gösteririz.')),
    err, reveal, fields,
    h('p', { class: 'form-note' }, 'Şifreni de mi unuttun? ', linkBtn('Şifreni sıfırla', () => switchTo('forgot'))),
    h('p', { class: 'form-note' }, linkBtn('Girişe dön', () => switchTo('login'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError(err, '');
    const email = em.input.value.trim();
    const password = pw.input.value;
    if (!EMAIL_RE.test(email)) return showError(err, 'Hesabına bağlı e-posta adresini yaz. Kullanıcı adını bilmediğin için burada e-posta gerekli.');
    if (!password) return showError(err, 'Şifreni yaz. Şifreni de hatırlamıyorsan önce şifreni sıfırla.');
    await withLoading(submit, async () => {
      try {
        await auth.login(email, password);
        const name = await waitForUsername();
        if (state.auth.status === 'needsProfile') return; // kullanıcı adı hiç seçilmemiş: seçim sayfası açılır
        fields.hidden = true;
        reveal.hidden = false;
        if (name) {
          reveal.replaceChildren(icon('badge-check'), h('span', {}, 'Kullanıcı adın'), h('strong', {}, name),
            h('p', {}, 'Giriş yaptın. Bundan sonra bu adla ya da e-postanla giriş yapabilirsin.'),
            h('button', { class: 'btn btn-gold btn-block', type: 'button', on: { click: () => closeDrawer() } }, 'Masalara geç'));
        } else {
          reveal.replaceChildren(icon('circle-check'), h('span', {}, 'Giriş yapıldı'), h('p', {}, 'Kullanıcı adın birazdan sağ üstteki profil menüsünde görünecek.'),
            h('button', { class: 'btn btn-gold btn-block', type: 'button', on: { click: () => closeDrawer() } }, 'Tamam'));
        }
      } catch (error) { showError(err, auth.authMessage(error)); }
    });
  });
  focusLater(em.input);
  return form;
}

/** Firebase hesabı var ama profil yok: kullanıcı adı seçtir. */
export function openUsernameSetup() {
  const err = errorBox();
  const un = field({ id: 'setupName', label: 'Kullanıcı adı', placeholder: 'ör. masa_kurdu', maxlength: 16, hint: 'Diğer oyuncular seni bu adla görür. Sonradan 3 kez değiştirebilirsin.' });
  const submit = h('button', { class: 'btn btn-gold btn-lg btn-block', type: 'submit' }, 'Devam et');
  const form = h('form', { class: 'form', novalidate: true },
    h('div', { class: 'reward-banner' }, icon('gift'), h('span', {}, `Profilini oluşturunca ${(state.config?.rewards?.signup || 1000).toLocaleString('tr-TR')} MC kayıt ödülün hesabına geçer.`)),
    err, un.el, submit,
    h('p', { class: 'form-note' }, linkBtn('Farklı hesapla giriş yap', async () => { await auth.logout(); closeDrawer(); })));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError(err, '');
    const username = un.input.value.trim();
    if (!USERNAME_RE.test(username)) return showError(err, 'Kullanıcı adı 3–16 karakter olmalı; harf, rakam ve alt çizgi kullanabilirsin.');
    await withLoading(submit, async () => {
      try {
        await api.post('/api/me/bootstrap', { username });
        await refreshProfile();
        closeDrawer();
        toast({ title: 'Hoş geldin!', body: 'Kayıt ödülün hesabına eklendi.', tone: 'gold' });
      } catch (error) { showError(err, error.message); }
    });
  });
  openDrawer({ title: 'Kullanıcı adını seç', content: form });
  focusLater(un.input);
}

export function openAuth(mode = 'login') {
  const tabs = h('div', { class: 'tabs auth-tabs', role: 'tablist' });
  const holder = h('div');
  const heroText = h('span');
  const titles = { login: 'Giriş yap', register: 'Hesap oluştur', forgot: 'Şifreni sıfırla', forgotName: 'Kullanıcı adını bul' };
  const subs = {
    login: 'Tekrar hoş geldin. Masalar seni bekliyor.',
    register: 'Ücretsiz hesap aç, kayıt ödülünü hemen al.',
    forgot: 'E-postana bir sıfırlama bağlantısı gönderelim.',
    forgotName: 'E-posta ve şifrenle kullanıcı adını öğren.'
  };
  const hero = h('div', { class: 'auth-hero' }, h('img', { src: '/assets/img/crest-96.webp', alt: '', width: 46, height: 46 }), h('div', {}, h('strong', {}, 'PlayMatrix'), heroText));
  const drawer = openDrawer({ title: titles[mode] || titles.login, content: h('div', { class: 'form' }, hero, tabs, holder), className: 'auth-sheet' });
  const switchTo = (m) => {
    if (!titles[m]) m = 'login';
    drawer.setTitle(titles[m]);
    heroText.textContent = subs[m];
    tabs.hidden = m === 'forgot' || m === 'forgotName';
    tabs.replaceChildren(
      h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(m === 'login'), on: { click: () => switchTo('login') } }, 'Giriş'),
      h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(m === 'register'), on: { click: () => switchTo('register') } }, 'Kayıt ol'));
    holder.replaceChildren(m === 'register' ? registerForm(switchTo) : m === 'forgot' ? forgotForm(switchTo) : m === 'forgotName' ? forgotNameForm(switchTo) : loginForm(switchTo));
  };
  switchTo(mode);
}
