/* Giriş, kayıt, şifre sıfırlama ve kullanıcı adı belirleme çekmecesi. */
import { h, icon, debounce, withLoading } from '../core/dom.js';
import { api } from '../core/api.js';
import * as auth from '../core/auth.js';
import { state } from '../core/store.js';
import { openDrawer, closeDrawer, toast } from '../core/ui.js';
import { setPendingProfile, refreshProfile } from '../core/app.js';

const USERNAME_RE = /^[a-zA-Z0-9_çğıöşüÇĞİÖŞÜ]{3,16}$/;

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
    h('div', { style: { display: 'flex', 'justify-content': 'flex-end', 'margin-top': '-6px' } }, h('button', { class: 'btn btn-ghost btn-xs', type: 'button', on: { click: () => switchTo('forgot') } }, 'Şifremi unuttum')),
    submit,
    h('p', { class: 'form-note' }, 'Hesabın yok mu? ', h('a', { href: '#', class: 'link', on: { click: (e) => { e.preventDefault(); switchTo('register'); } } }, 'Ücretsiz kayıt ol')));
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
  setTimeout(() => id.input.focus(), 50);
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
    h('p', { class: 'form-note' }, 'Zaten hesabın var mı? ', h('a', { href: '#', class: 'link', on: { click: (e) => { e.preventDefault(); switchTo('login'); } } }, 'Giriş yap')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError(err, '');
    const username = un.input.value.trim();
    const email = em.input.value.trim();
    const password = pw.input.value;
    if (!USERNAME_RE.test(username)) return showError(err, 'Kullanıcı adı 3–16 karakter olmalı; harf, rakam ve alt çizgi kullanabilirsin.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return showError(err, 'Geçerli bir e-posta adresi gir.');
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
  setTimeout(() => un.input.focus(), 50);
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
    h('p', { class: 'form-note' }, h('a', { href: '#', class: 'link', on: { click: (e) => { e.preventDefault(); switchTo('login'); } } }, 'Girişe dön')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError(err, '');
    const email = em.input.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return showError(err, 'Geçerli bir e-posta adresi gir.');
    await withLoading(submit, async () => {
      try { await auth.resetPassword(email); done.hidden = false; submit.hidden = true; }
      catch (error) { showError(err, auth.authMessage(error)); }
    });
  });
  setTimeout(() => em.input.focus(), 50);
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
    h('p', { class: 'form-note' }, h('a', { href: '#', class: 'link', on: { click: async (e) => { e.preventDefault(); await auth.logout(); closeDrawer(); } } }, 'Farklı hesapla giriş yap')));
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
  setTimeout(() => un.input.focus(), 60);
}

export function openAuth(mode = 'login') {
  const tabs = h('div', { class: 'tabs auth-tabs', role: 'tablist' });
  const holder = h('div');
  const titles = { login: 'Tekrar hoş geldin', register: 'Hesap oluştur', forgot: 'Şifreni sıfırla' };
  const drawer = openDrawer({ title: titles[mode], content: h('div', { class: 'form' }, tabs, holder) });
  const switchTo = (m) => {
    drawer.setTitle(titles[m]);
    tabs.hidden = m === 'forgot';
    tabs.replaceChildren(
      h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(m === 'login'), on: { click: () => switchTo('login') } }, 'Giriş'),
      h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(m === 'register'), on: { click: () => switchTo('register') } }, 'Kayıt ol'));
    holder.replaceChildren(m === 'register' ? registerForm(switchTo) : m === 'forgot' ? forgotForm(switchTo) : loginForm(switchTo));
  };
  switchTo(mode);
}
