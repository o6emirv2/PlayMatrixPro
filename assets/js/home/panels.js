/* Bildirimler, destek talepleri, oyuncu kartı ve haftalık yarış ayrıntısı. */
import { h, icon, fmtNum, timeAgo, dateTime, withLoading, countdown } from '../core/dom.js?v=4';
import { api } from '../core/api.js?v=4';
import { state, setUnread, on } from '../core/store.js?v=4';
import { openDrawer, openModal, toast, toastError, avatar } from '../core/ui.js?v=4';

const TYPE_ICON = { reward: 'gift', social: 'users', invite: 'swords', support: 'headset', system: 'megaphone', level: 'crown', game: 'gamepad-2' };

/* ---------------- Bildirimler ---------------- */
export function openNotifications() {
  const list = h('div', {}, h('div', { class: 'skel', style: { height: '64px' } }));
  const readAll = h('button', { class: 'btn btn-ghost btn-xs', type: 'button' }, 'Tümünü okundu say');
  const clearAll = h('button', { class: 'btn btn-ghost btn-xs', type: 'button' }, 'Temizle');
  const load = async () => {
    try {
      const r = await api.get('/api/me/notifications');
      setUnread({ notifications: r.unread });
      if (!r.items.length) { list.replaceChildren(h('div', { class: 'empty' }, icon('inbox'), h('strong', {}, 'Bildirim yok'), h('span', {}, 'Ödüller, arkadaşlık istekleri ve destek yanıtları burada görünür.'))); return; }
      list.replaceChildren(...r.items.map((n) => {
        const el = h('button', { class: `notif-item ${n.read ? '' : 'is-unread'}`, type: 'button' },
          h('span', { class: 'notif-ico' }, icon(TYPE_ICON[n.type] || 'bell')),
          h('span', {}, h('div', { class: 'notif-title' }, n.title), n.body ? h('div', { class: 'notif-body' }, n.body) : null, h('div', { class: 'notif-time' }, timeAgo(n.at))));
        el.addEventListener('click', async () => {
          if (!n.read) { api.post('/api/me/notifications/read', { id: n.id }).catch(() => null); el.classList.remove('is-unread'); n.read = true; setUnread({ notifications: Math.max(0, state.unread.notifications - 1) }); }
          if (n.link) { drawer.close(); if (n.link.startsWith('/?')) { history.pushState(null, '', n.link); window.dispatchEvent(new Event('pm:route')); } else location.href = n.link; }
        });
        return el;
      }));
    } catch (error) { list.replaceChildren(h('div', { class: 'empty' }, icon('circle-alert'), h('span', {}, error.message))); }
  };
  readAll.addEventListener('click', () => withLoading(readAll, async () => { await api.post('/api/me/notifications/read-all').catch(toastError); await load(); }));
  clearAll.addEventListener('click', () => withLoading(clearAll, async () => { await api.post('/api/me/notifications/clear').catch(toastError); await load(); }));
  const drawer = openDrawer({ title: 'Bildirimler', headExtra: h('div', { style: { display: 'flex', gap: '4px' } }, readAll, clearAll), content: list });
  const off = on('notify', () => load());
  const prev = drawer.close; drawer.close = () => { off(); prev(); };
  load();
}

/* ---------------- Destek ---------------- */
const STATUS = { open: ['Açık', 'chip-gold'], answered: ['Yanıtlandı', 'chip-mint'], closed: ['Kapalı', ''] };

export function openSupport(ticketId = '') {
  const body = h('div', { class: 'form' });
  const drawer = openDrawer({ title: 'Destek', content: body });
  let categories = ['Hesap', 'Bakiye ve ödüller', 'Oyunlar', 'Sohbet ve şikâyet', 'Teknik sorun', 'Diğer'];

  const showList = async () => {
    drawer.setTitle('Destek');
    body.replaceChildren(h('div', { class: 'skel', style: { height: '70px' } }));
    try {
      const [meta, r] = await Promise.all([api.get('/api/support/meta').catch(() => null), api.get('/api/support/tickets')]);
      if (meta?.categories) categories = meta.categories;
      const newBtn = h('button', { class: 'btn btn-gold btn-block', type: 'button', on: { click: showNew } }, icon('plus'), 'Yeni talep oluştur');
      const items = r.items.map((t) => h('button', { class: 'ticket-item', type: 'button', on: { click: () => showTicket(t.id, r.items) } },
        h('div', { class: 'ticket-top' }, h('span', { class: 'ticket-subject' }, t.subject), h('span', { class: `chip ${STATUS[t.status]?.[1] || ''}` }, STATUS[t.status]?.[0] || t.status)),
        h('span', { class: 'faint', style: { 'font-size': '13px' } }, `${t.category} · ${timeAgo(t.updatedAt)}${t.unreadForUser ? ' · yeni yanıt' : ''}`)));
      body.replaceChildren(
        h('p', { class: 'muted' }, 'Sorununu yaz, ekip en kısa sürede yanıtlasın. Yanıt geldiğinde bildirim alırsın.'),
        newBtn,
        items.length ? h('div', { class: 'form' }, ...items) : h('div', { class: 'empty' }, icon('headset'), h('span', {}, 'Henüz bir talebin yok.')));
    } catch (error) { body.replaceChildren(h('div', { class: 'empty' }, icon('circle-alert'), h('span', {}, error.message))); }
  };

  function showNew() {
    drawer.setTitle('Yeni talep');
    const subject = h('input', { class: 'input', id: 'tSubject', maxlength: 90, placeholder: 'Kısaca konu' });
    const cat = h('select', { class: 'select', id: 'tCat' }, ...categories.map((c) => h('option', { value: c }, c)));
    const msg = h('textarea', { class: 'textarea', id: 'tMsg', maxlength: 2000, placeholder: 'Ne oldu? Hangi oyunda, ne zaman? Ne kadar ayrıntı, o kadar hızlı çözüm.' });
    const err = h('div', { class: 'form-error', role: 'alert' });
    const send = h('button', { class: 'btn btn-gold btn-block', type: 'submit' }, 'Talebi gönder');
    const form = h('form', { class: 'form' }, err,
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'tSubject' }, 'Konu'), subject),
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'tCat' }, 'Kategori'), cat),
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'tMsg' }, 'Mesaj'), msg),
      send,
      h('button', { class: 'btn btn-ghost btn-block', type: 'button', on: { click: showList } }, 'Vazgeç'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      withLoading(send, async () => {
        try { const r = await api.post('/api/support/tickets', { subject: subject.value, category: cat.value, message: msg.value }); toast({ title: 'Talebin alındı', body: 'Yanıt geldiğinde bildirim alacaksın.', tone: 'ok' }); showTicket(r.ticket.id, [r.ticket]); }
        catch (error) { err.textContent = error.message; err.classList.add('is-visible'); }
      });
    });
    body.replaceChildren(form);
    subject.focus();
  }

  async function showTicket(id, cache = []) {
    let t = cache.find((x) => x.id === id);
    if (!t) { try { const r = await api.get('/api/support/tickets'); t = r.items.find((x) => x.id === id); } catch (_) { /* yoksay */ } }
    if (!t) { showList(); return; }
    drawer.setTitle(t.subject);
    if (t.unreadForUser) api.post(`/api/support/tickets/${t.id}/seen`).catch(() => null);
    const thread = h('div', { class: 'thread' }, ...t.messages.map((m) => h('div', { class: `bubble ${m.from === 'admin' ? 'bubble-admin' : 'bubble-user'}` }, m.text, h('div', { class: 'bubble-meta' }, `${m.from === 'admin' ? 'PlayMatrix destek' : 'Sen'}, ${dateTime(m.at)}`))));
    const reply = h('textarea', { class: 'textarea', maxlength: 2000, placeholder: 'Yanıtını yaz…', style: { 'min-height': '90px' } });
    const send = h('button', { class: 'btn btn-gold', type: 'button' }, 'Gönder');
    const close = h('button', { class: 'btn btn-ghost', type: 'button' }, 'Talebi kapat');
    send.addEventListener('click', () => withLoading(send, async () => {
      try { const r = await api.post(`/api/support/tickets/${t.id}/reply`, { text: reply.value }); showTicket(t.id, [r.ticket]); }
      catch (error) { toastError(error); }
    }));
    close.addEventListener('click', () => withLoading(close, async () => {
      try { await api.post(`/api/support/tickets/${t.id}/close`); toast({ title: 'Talep kapatıldı', tone: 'ok' }); showList(); }
      catch (error) { toastError(error); }
    }));
    body.replaceChildren(
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', style: { 'justify-self': 'start' }, on: { click: showList } }, icon('arrow-left'), 'Taleplerim'),
      h('div', { style: { display: 'flex', gap: '8px', 'align-items': 'center' } }, h('span', { class: `chip ${STATUS[t.status]?.[1] || ''}` }, STATUS[t.status]?.[0]), h('span', { class: 'faint', style: { 'font-size': '13px' } }, t.category)),
      thread,
      t.status === 'closed' ? h('p', { class: 'faint' }, 'Bu talep kapatıldı. Yeni bir sorun için yeni talep oluştur.') : h('div', { class: 'form' }, reply, h('div', { style: { display: 'flex', gap: '8px', 'justify-content': 'space-between' } }, close, send)));
  }

  if (ticketId) showTicket(ticketId); else showList();
}

/* ---------------- Oyuncu kartı ---------------- */
export async function openPlayerCard(uid, { onMessage, onAddFriend } = {}) {
  const box = h('div', { class: 'player-card' }, h('div', { class: 'skel', style: { height: '90px' } }));
  const modal = openModal({ title: 'Oyuncu', content: box });
  try {
    const r = await api.get(`/api/public/player/${encodeURIComponent(uid)}`, { auth: false });
    const p = r.player;
    const me = state.profile;
    const isMe = me && me.uid === p.uid;
    const s = p.stats || {};
    const cell = (label, value) => h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value));
    const actions = [];
    if (me && !isMe) {
      if (onAddFriend) actions.push(h('button', { class: 'btn btn-gold', type: 'button', on: { click: async (e) => { await withLoading(e.currentTarget, () => onAddFriend(p)); } } }, icon('user-plus'), 'Arkadaş ekle'));
      if (onMessage) actions.push(h('button', { class: 'btn btn-line', type: 'button', on: { click: () => { modal.close(); onMessage(p); } } }, icon('message-circle'), 'Mesaj'));
    }
    box.replaceChildren(
      h('div', { class: 'player-card-head' }, avatar({ avatar: p.avatar, frame: p.frame, size: 84, online: p.online }),
        h('div', {}, h('div', { class: 'profile-name' }, p.username), h('div', { class: 'profile-sub' }, `Seviye ${p.level} (${p.tier})`), h('div', { class: 'profile-sub' }, p.online ? (p.activityLabel || 'Çevrimiçi') : 'Çevrimdışı'))),
      h('div', { class: 'stat-grid' }, cell('Oyun', fmtNum(s.played)), cell('Galibiyet', fmtNum(s.wins)), cell('Crash en iyi', s.crash?.best ? `${String(s.crash.best.toFixed(2)).replace('.', ',')}x` : '—')),
      p.createdAt ? h('p', { class: 'faint', style: { 'font-size': '13px' } }, `Üyelik: ${new Date(p.createdAt).toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' })}`) : null,
      actions.length ? h('div', { style: { display: 'flex', gap: '8px', 'flex-wrap': 'wrap' } }, ...actions) : null);
  } catch (error) { box.replaceChildren(h('div', { class: 'empty' }, icon('user-x'), h('span', {}, error.message))); }
}

/* ---------------- Haftalık yarış ---------------- */
export async function openWeekly() {
  const box = h('div', { class: 'form' }, h('div', { class: 'skel', style: { height: '200px' } }));
  openModal({ title: 'Haftalık aktiflik', content: box, wide: true });
  try {
    const r = await api.get('/api/rewards');
    const w = r.weekly;
    const rows = w.top.map((row) => h('div', { class: `board-row ${row.uid === state.profile?.uid ? 'is-me' : ''}` },
      h('span', { class: `rank ${row.rank <= 3 ? `rank-${row.rank}` : ''}` }, row.rank),
      avatar({ avatar: row.avatar, frame: row.frame, size: 40 }),
      h('span', { class: 'board-name' }, h('strong', {}, row.username), h('span', {}, `${row.games} oyun`)),
      h('span', { class: 'board-value' }, fmtNum(row.wagered), h('small', {}, 'MC'))));
    box.replaceChildren(
      h('p', { class: 'muted' }, `Ödüller Pazartesi 00:00'da (TSİ) otomatik dağıtılır. Kalan süre: ${countdown(w.resetsAt - Date.now())}. Ödül için en az ${fmtNum(w.minWager)} MC harcamış olmak gerekir.`),
      h('div', { class: 'stat-grid' }, ...w.prizes.map((amt, i) => h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, `${i + 1}. sıra`), h('div', { class: 'stat-value' }, `${fmtNum(amt)} MC`)))),
      w.me ? h('div', { class: 'reward-banner' }, icon('chart-line'), h('span', {}, `Bu hafta ${w.me.rank}. sıradasın: ${fmtNum(w.me.wagered)} MC harcadın, ${w.me.games} oyun oynadın.`)) : h('div', { class: 'reward-banner' }, icon('chart-line'), h('span', {}, 'Bu hafta henüz sıralamada değilsin. Herhangi bir masada oynadığın her bahis sayılır.')),
      rows.length ? h('div', { class: 'board' }, ...rows) : h('div', { class: 'empty' }, icon('trophy'), h('span', {}, 'Bu hafta henüz kimse oynamadı. İlk sen ol!')),
      w.lastWeek?.winners?.length ? h('div', { class: 'form' }, h('div', { class: 'subhead' }, `Geçen hafta (${w.lastWeek.weekKey})`), ...w.lastWeek.winners.map((x) => h('div', { class: 'row-item' }, h('span', { class: `rank rank-${x.rank}` }, x.rank), h('span', {}, x.username), h('span', { class: 'delta-plus' }, `+${fmtNum(x.amount)} MC`)))) : null);
  } catch (error) { box.replaceChildren(h('div', { class: 'empty' }, icon('circle-alert'), h('span', {}, error.message))); }
}
