/* Yönetim: sohbet ve şikâyetler, destek talepleri, duyurular. */
import { h, icon, fmtNum, replace } from '../core/dom.js?v=6';
import { api } from '../core/api.js?v=6';
import { toast, avatar } from '../core/ui.js?v=6';
import { A, page, card, grid, table, chip, empty, when, ago, run, action, field, num, toggle, bind, touch, saveBar, paintIf, minute } from './kit.js?v=6';

const userLink = (uid, name) => h('a', { class: 'ad-link', href: `#/users/${encodeURIComponent(uid)}` }, name || uid);
/** Uzun akış kutuları: yenilemede kullanıcının kaydırdığı yer korunur. */
function keepScroll(el, fn) { const top = el.scrollTop; fn(); el.scrollTop = top; }

/* ============================== SOHBET VE ŞİKÂYETLER ============================== */
const SCOPE = { global: 'Genel sohbet', dm: 'Özel mesaj', profile: 'Profil', game: 'Oyun' };
const VERDICT = { dismiss: 'Yoksayıldı', mute: 'Susturuldu', ban: 'Yasaklandı', delete: 'Mesaj silindi' };

export async function renderChat(ctx) {
  const chatBox = h('div', { class: 'ad-stream' }); const reportsBox = h('div'); const count = h('span', { class: 'ad-tab-n', hidden: true });
  let tab = 'open'; let open = []; let closed = null;

  function report(rep) {
    const target = rep.target?.uid;
    const settle = (label, act, { extra = {}, confirm = null, variant = 'btn-line' } = {}) => action(label, { variant, confirm, ok: 'Şikâyet kapatıldı', after: () => { ctx.refreshPending(); return load(); },
      call: () => api.post(`/api/admin/reports/${rep.id}/resolve`, { action: act, target: target || undefined, messageId: rep.messageId || undefined, ...extra }) });
    const done = rep.status === 'resolved';
    return h('li', { class: 'ad-report', data: { tone: done ? 'support' : 'crash' } },
      h('div', { class: 'ad-report-head' }, h('span', { class: 'ad-ico', 'aria-hidden': 'true' }, icon('flag')),
        h('div', {}, h('p', {}, userLink(rep.reporter?.uid, rep.reporter?.username || 'Oyuncu'), ' şikâyet etti: ', userLink(target, rep.target?.username || 'oyuncu')),
          h('small', {}, `${rep.reason || 'Şikâyet'}, ${ago(rep.at)}`)),
        chip(SCOPE[rep.scope] || 'Diğer')),
      rep.text ? h('blockquote', { class: 'ad-quote' }, rep.text) : null,
      done
        ? h('p', { class: 'ad-hint' }, `Karar: ${VERDICT[rep.action] || VERDICT[String(rep.note || '').split(':')[0]] || 'Kapatıldı'}${rep.action && rep.note ? `, ${rep.note}` : ''}. ${when(rep.resolvedAt)}, ${rep.resolvedBy?.email || 'yönetici'}`)
        : h('div', { class: 'ad-row' },
          settle('Yoksay', 'dismiss', { variant: 'btn-ghost' }),
          rep.messageId && rep.scope === 'global' ? settle('Mesajı sil', 'delete') : null,
          target ? settle('1 saat sustur', 'mute', { extra: { minutes: 60 } }) : null,
          target ? settle('24 saat sustur', 'mute', { extra: { minutes: 1440 } }) : null,
          target ? settle('Yasakla', 'ban', { variant: 'btn-danger', confirm: { title: 'Hesabı yasakla', body: `${rep.target?.username || 'Oyuncu'} süresiz yasaklanacak ve oturumları kapatılacak.`, confirmText: 'Yasakla', danger: true } }) : null));
  }
  function paintReports() {
    count.hidden = !open.length; count.textContent = String(open.length);
    const list = tab === 'open' ? open : closed || [];
    paintIf(reportsBox, [tab, list, minute()], () => (list.length ? h('ul', { class: 'ad-stack' }, list.map(report)) : empty(tab === 'open' ? 'Bekleyen şikâyet yok. Yeni gelenler burada anında görünür.' : 'Kapatılmış şikâyet yok.', tab === 'open' ? 'circle-check' : 'history')));
  }
  async function load() {
    const [r, done] = await Promise.all([api.get('/api/admin/chat'), tab === 'resolved' ? api.get('/api/admin/reports?status=resolved') : null]);
    if (!ctx.alive()) return;
    open = r.reports;
    if (done) closed = done.reports;
    paintReports();
    keepScroll(chatBox, () => paintIf(chatBox, [r.messages.slice(0, 80), minute()], () => (r.messages.length
      ? h('ol', { class: 'ad-chat' }, r.messages.slice(0, 80).map((m) => h('li', {}, avatar({ avatar: m.avatar, frame: m.frame, size: 32 }),
        h('div', {}, h('div', { class: 'ad-chat-meta' }, userLink(m.uid, m.username), h('span', {}, ago(m.at))), h('p', {}, m.text)),
        action('', { icon: 'trash-2', title: 'Mesajı sil', call: () => api.del(`/api/admin/chat/${m.id}`), ok: 'Mesaj silindi', after: load }))))
      : empty('Genel sohbette mesaj yok.', 'message-square'))));
  }
  const tabs = h('div', { class: 'ad-tabs', role: 'tablist', 'aria-label': 'Şikâyetler' }, [['open', 'Bekleyen'], ['resolved', 'Kapatılan']].map(([id, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(id === tab), on: { click: async (e) => {
    const btn = e.currentTarget;
    tab = id;
    tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b === btn)));
    if (id === 'resolved' && !closed) replace(reportsBox, h('div', { class: 'ad-loading' }, h('span', { class: 'spinner' })));
    try { await load(); } catch (error) { toast({ title: 'Liste alınamadı', body: error.message, tone: 'error' }); }
  } } }, label, id === 'open' ? count : null)));
  await load();
  const reload = () => load().catch(() => null);
  ctx.every(reload, 10000);
  ctx.onEvent(reload);
  ctx.onRefresh(reload);

  const words = h('textarea', { class: 'input ad-input', rows: '4', placeholder: 'Her satıra bir kelime' });
  words.addEventListener('input', () => { A.draft.chat.bannedWords = words.value.split('\n').map((w) => w.trim()).filter(Boolean); touch('chat'); });
  bind('chat', words, () => { words.value = (A.draft.chat.bannedWords || []).join('\n'); });
  return page('Sohbet ve şikâyetler', 'Şikâyet kuyruğu, genel sohbet akışı ve sohbet kuralları. Hakaret ve bağlantı filtresi her mesajda kendiliğinden uygulanır.',
    h('div', { class: 'ad-split' },
      card('Şikâyetler', reportsBox, { tone: 'crash', icon: 'flag', actions: tabs }),
      card('Genel sohbet', chatBox, { tone: 'promo', icon: 'messages-square', sub: '10 saniyede bir yenilenir', actions: action('Temizle', { icon: 'trash-2', variant: 'btn-ghost', confirm: { title: 'Sohbeti temizle', body: 'Genel sohbetteki tüm mesajlar silinir.', confirmText: 'Temizle', danger: true }, call: () => api.post('/api/admin/chat/clear'), ok: 'Sohbet temizlendi', after: load }) })),
    card('Sohbet kuralları', h('div', { class: 'ad-stack' },
      grid(3,
        field('Genel sohbet', toggle('chat', 'enabled', 'Açık')),
        field('Doğrulama', toggle('chat', 'requireVerified', 'Yazmak için e-posta doğrulaması gerekir')),
        field('Bağlantılar', toggle('chat', 'allowLinks', 'Bağlantı paylaşımına izin ver'))),
      grid(3,
        field('Yavaş mod', num('chat', 'slowModeSec', { min: 0, max: 120, suffix: 'sn' }), 'İki mesaj arası en az süre'),
        field('Mesaj uzunluğu', num('chat', 'maxLength', { min: 40, max: 500, suffix: 'harf' })),
        field('Saklama süresi', num('chat', 'retentionDays', { min: 1, max: 90, suffix: 'gün' }))),
      grid(3,
        field('Özel mesaj', toggle('chat', 'dmFriendsOnly', 'Yalnızca arkadaşlar yazabilir')),
        field('Özel mesaj saklama', num('chat', 'dmRetentionDays', { min: 1, max: 365, suffix: 'gün' }))),
      field('Ek yasaklı kelimeler', words, 'Yerleşik Türkçe küfür filtresine ek olarak uygulanır.', { wide: true }),
      saveBar('chat', { note: 'Sohbet kurallarında kaydedilmemiş değişiklik var' })), { tone: 'social', icon: 'sliders-horizontal' }),
    card('Kayıt güvenliği', h('div', { class: 'ad-stack' },
      grid(3, field('Aynı ağdan en fazla kayıt', num('security', 'maxSignupsPerIp', { min: 1, max: 100, suffix: 'hesap' }), '24 saat içinde aynı IP adresinden açılabilecek hesap sayısı')),
      saveBar('security', { note: 'Kayıt güvenliğinde kaydedilmemiş değişiklik var' })), { tone: 'support', icon: 'shield-check' }));
}

/* ============================== DESTEK ============================== */
const TICKET = { open: ['Yanıt bekliyor', 'warn'], answered: ['Yanıtlandı', 'good'], closed: ['Kapalı', ''] };
const READY = [
  ['Aldık', 'Merhaba, talebini aldık. İnceleyip en kısa sürede buradan döneceğiz.'],
  ['Ayrıntı iste', 'Merhaba, yardımcı olabilmemiz için sorunu yaşadığın oyunu, yaklaşık saatini ve varsa ekranda yazan mesajı paylaşır mısın?'],
  ['Çözüldü', 'Sorunu giderdik, kontrol eder misin? Devam ederse buradan yazman yeterli.'],
  ['Teşekkür', 'Geri bildirimin için teşekkür ederiz. Önerini ekibimize ilettik.']
];

export async function renderSupport(ctx) {
  let status = 'active'; let tickets = []; let current = null;
  const list = h('div', { class: 'ad-inbox-list' }); const pane = h('div', { class: 'ad-inbox-pane' });
  const inbox = h('div', { class: 'ad-inbox' }, h('div', { class: 'ad-card ad-inbox-side' }), pane);

  function paintList() {
    paintIf(list, [tickets.map((t) => [t.id, t.status, t.updatedAt]), current?.id, minute()], () => (tickets.length ? h('ul', {}, tickets.map((t) => {
      const last = t.messages?.[t.messages.length - 1];
      return h('li', {}, h('button', { class: `ad-ticket ${t.id === current?.id ? 'is-on' : ''}`, type: 'button', 'aria-current': t.id === current?.id ? 'true' : null, data: { id: t.id }, on: { click: () => openTicket(t) } },
        h('span', { class: `ad-ticket-dot is-${t.status}`, title: TICKET[t.status]?.[0] || '' }),
        h('span', { class: 'ad-ticket-main' }, h('b', {}, t.subject), h('small', {}, `${t.username || 'Oyuncu'}, ${t.category}`), last ? h('span', { class: 'ad-ticket-last' }, `${last.from === 'admin' ? 'Sen: ' : ''}${last.text}`) : null),
        h('time', {}, ago(t.updatedAt))));
    })) : empty(status === 'active' ? 'Aktif talep yok. Yeni talepler burada anında görünür.' : 'Bu süzgeçte talep yok.', 'inbox')));
  }
  const messages = (t) => h('ol', { class: 'ad-thread' }, (t.messages || []).map((m) => h('li', { class: m.from === 'admin' ? 'is-admin' : '' }, h('p', {}, m.text), h('small', {}, `${m.from === 'admin' ? (m.by || 'Destek') : (t.username || 'Oyuncu')}, ${when(m.at)}`))));

  /** Yanıt ya da durum değişikliğinden sonra: yazışma, liste ve menüdeki bekleyen sayacı birlikte tazelenir. */
  function changed(ticket) { paintTicket({ ...current, ...ticket }, true); load().catch(() => null); ctx.refreshPending(); }

  let thread = null; let head = null; let foot = null; let shownKey = '';
  /** Açık talebi çizer. Aynı talep tazelenince yazılmakta olan yanıt korunur. */
  function paintTicket(t, same) {
    const key = JSON.stringify([t.status, t.messages?.length, t.updatedAt]);
    if (same && key === shownKey) return;
    const wasClosed = current?.status === 'closed';
    shownKey = key; current = t;
    const status2 = (next, label, okText, opts = {}) => action(label, { ...opts, call: () => api.post(`/api/admin/support/${t.id}/status`, { status: next }), ok: okText, after: (r) => changed(r.ticket) });
    if (!same) {
      head = h('div', { class: 'ad-pane-head' }); thread = h('div', { class: 'ad-pane-body', tabindex: '0', role: 'region', 'aria-label': 'Yazışma' }); foot = h('div', { class: 'ad-pane-foot' });
      replace(pane, h('div', { class: 'ad-card ad-pane', data: { tone: 'support' } }, head, thread, foot));
    }
    replace(head,
      h('button', { class: 'icon-btn ad-pane-back', type: 'button', 'aria-label': 'Listeye dön', on: { click: closeTicket } }, icon('arrow-left')),
      h('div', { class: 'ad-pane-title' }, h('h2', {}, t.subject), h('p', {}, userLink(t.uid, t.username), t.email ? `, ${t.email}` : '', `, ${t.category}, ${when(t.createdAt)}`)),
      chip(...(TICKET[t.status] || [t.status])),
      t.status === 'closed' ? status2('open', 'Yeniden aç', 'Talep yeniden açıldı', { icon: 'rotate-ccw' }) : status2('closed', 'Kapat', 'Talep kapatıldı', { icon: 'check' }));
    replace(thread, messages(t));
    thread.scrollTop = thread.scrollHeight;
    if (same && (t.status === 'closed') === wasClosed) return;
    if (t.status === 'closed') { replace(foot, h('p', { class: 'ad-hint' }, 'Talep kapalı. Yanıt yazmak için yeniden aç.')); return; }
    const text = h('textarea', { class: 'input ad-input', rows: '3', maxlength: '2000', placeholder: 'Yanıtını yaz. Oyuncuya bildirim olarak gider.', 'aria-label': 'Yanıt' });
    const send = h('button', { class: 'btn btn-gold', type: 'submit' }, icon('send'), 'Yanıtla');
    const form = h('form', { class: 'ad-stack', on: { submit: async (e) => {
      e.preventDefault();
      if (!text.value.trim()) { toast({ title: 'Önce yanıtını yaz', tone: 'error' }); text.focus(); return; }
      const r = await run(send, () => api.post(`/api/admin/support/${t.id}/reply`, { text: text.value }), 'Yanıt gönderildi');
      if (!r) return;
      text.value = '';
      changed(r.ticket);
    } } },
    h('div', { class: 'ad-presets', role: 'group', 'aria-label': 'Hazır yanıtlar' }, READY.map(([label, body]) => h('button', { type: 'button', title: body, on: { click: () => { text.value = text.value.trim() ? `${text.value.trim()}\n${body}` : body; text.focus(); } } }, label))),
    text, h('div', { class: 'ad-row is-between' }, h('span', { class: 'ad-hint' }, 'Göndermek için Ctrl + Enter'), send));
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });
    replace(foot, form);
  }
  function openTicket(t) {
    if (current?.id !== t.id) { paintTicket(t, false); history.replaceState(null, '', `#/support/${t.id}`); }
    inbox.classList.add('has-open');
    paintList();
  }
  function closeTicket() {
    current = null; shownKey = '';
    inbox.classList.remove('has-open');
    history.replaceState(null, '', '#/support');
    paintNone(); paintList();
  }
  function paintNone() { replace(pane, h('div', { class: 'ad-card ad-pane is-none' }, empty('Soldan bir talep seç; yazışma burada açılır.', 'headset'))); }

  let seq = 0;
  async function load() {
    const mine = ++seq;
    const r = await api.get(`/api/admin/support?status=${status}`);
    if (!ctx.alive() || mine !== seq) return;
    tickets = r.tickets;
    if (current) { const fresh = tickets.find((x) => x.id === current.id); if (fresh) paintTicket(fresh, true); }
    paintList();
  }
  const tabs = h('div', { class: 'ad-tabs is-fill', role: 'tablist', 'aria-label': 'Talep durumu' }, [['active', 'Aktif'], ['open', 'Bekleyen'], ['answered', 'Yanıtlanan'], ['closed', 'Kapalı'], ['all', 'Tümü']].map(([v, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(v === status), on: { click: async (e) => {
    const btn = e.currentTarget;
    status = v;
    tabs.querySelectorAll('button').forEach((x) => x.setAttribute('aria-selected', String(x === btn)));
    try { await load(); } catch (error) { toast({ title: 'Talepler alınamadı', body: error.message, tone: 'error' }); }
  } } }, l)));
  inbox.firstChild.append(tabs, list);
  paintNone();
  await load();
  if (ctx.arg) {
    try { openTicket(tickets.find((x) => x.id === ctx.arg) || (await api.get(`/api/admin/support/${encodeURIComponent(ctx.arg)}`)).ticket); } catch (error) { toast({ title: 'Talep açılamadı', body: error.message, tone: 'error' }); history.replaceState(null, '', '#/support'); }
  }
  const reload = () => load().catch(() => null);
  ctx.every(reload, 15000);
  ctx.onEvent(reload);
  ctx.onRefresh(reload);
  return page('Destek talepleri', 'Oyuncu talepleri ve yazışmalar. Yanıtın oyuncuya bildirim olarak gider.', inbox);
}

/* ============================== DUYURULAR ============================== */
export async function renderBroadcasts(ctx) {
  const listBox = h('div');
  const load = async () => {
    const r = await api.get('/api/admin/broadcasts');
    if (!ctx.alive()) return;
    replace(listBox, table([
      { label: 'Duyuru', render: (b) => h('span', { class: 'ad-two' }, h('b', {}, b.title), h('small', {}, b.body)) },
      { label: 'Bağlantı', render: (b) => (b.link ? h('code', {}, b.link) : '—') },
      { label: 'Tarih', render: (b) => when(b.at) },
      { label: 'Durum', render: (b) => chip(b.active ? 'Yayında' : 'Kaldırıldı', b.active ? 'good' : '') },
      { label: '', render: (b) => action(b.active ? 'Kaldır' : 'Yayınla', { variant: 'btn-ghost', call: () => api.post(`/api/admin/broadcasts/${b.id}/active`, { active: !b.active }), ok: b.active ? 'Duyuru kaldırıldı' : 'Duyuru yeniden yayında', after: load }) }
    ], r.broadcasts, { empty: 'Henüz duyuru yok.', emptyIcon: 'megaphone' }));
  };
  const title = h('input', { class: 'input ad-input', type: 'text', maxlength: '90', placeholder: 'Örn. Hafta sonu turnuvası başladı' });
  const body = h('textarea', { class: 'input ad-input', rows: '3', maxlength: '400', placeholder: 'Oyunculara ne söylemek istiyorsun?' });
  const link = h('select', { class: 'input ad-input' }, [['', 'Bağlantı yok'], ['/', 'Ana sayfa'], ['/games/crash/', 'Crash'], ['/games/chess/', 'Satranç'], ['/games/pisti/', 'Pişti'], ['/#oduller', 'Ödüller'], ['/?panel=wheel', 'Günlük çark'], ['/?panel=weekly', 'Haftalık yarış']].map(([v, l]) => h('option', { value: v }, l)));
  const pTitle = h('b'); const pBody = h('p'); const left = h('span', { class: 'ad-hint' });
  const preview = () => { pTitle.textContent = title.value.trim() || 'Duyuru başlığı'; pBody.textContent = body.value.trim() || 'Mesajın oyuncunun bildirim merkezinde böyle görünür.'; left.textContent = `${fmtNum(400 - body.value.length)} harf kaldı`; };
  title.addEventListener('input', preview); body.addEventListener('input', preview); preview();
  const sendNow = action('Yayınla', { icon: 'megaphone', variant: 'btn-gold', sm: false,
    confirm: () => { if (!title.value.trim() || !body.value.trim()) { toast({ title: 'Başlık ve mesaj zorunlu', tone: 'error' }); (title.value.trim() ? body : title).focus(); return false; } return { title: 'Duyuru yayınlansın mı?', body: `"${title.value.trim()}" tüm oyunculara bildirim olarak gönderilir.`, confirmText: 'Yayınla' }; },
    call: () => api.post('/api/admin/broadcasts', { title: title.value, body: body.value, link: link.value }), ok: 'Duyuru yayınlandı', after: () => { title.value = ''; body.value = ''; link.value = ''; preview(); return load(); } });
  await load();
  ctx.onRefresh(() => load().catch(() => null));
  return page('Duyurular', 'Duyurular tüm oyuncuların bildirim merkezine düşer; çevrimiçi olanlar anında görür. Sitenin üstündeki duyuru çubuğu Ana sayfa bölümünden yönetilir.',
    card('Yeni duyuru', h('div', { class: 'ad-split' },
      h('div', { class: 'ad-stack' }, field('Başlık', title), field('Mesaj', body), field('Tıklanınca açılacak sayfa', link), h('div', { class: 'ad-row is-between' }, left, sendNow)),
      h('div', { class: 'ad-notice-stage' }, h('span', { class: 'ad-label' }, 'Önizleme'), h('div', { class: 'ad-notice' }, h('span', { class: 'ad-ico' }, icon('megaphone')), h('div', {}, pTitle, pBody, h('small', {}, 'şimdi'))))), { tone: 'crash', icon: 'megaphone' }),
    card('Geçmiş duyurular', listBox, { tone: 'support', icon: 'history' }));
}
