/* Bildirimler, destek talepleri, oyuncu kartı ve haftalık yarış ayrıntısı. */
import { h, icon, fmtNum, fmtMult, timeAgo, dateTime, withLoading, countdown, sleep } from '../core/dom.js?v=6';
import { api } from '../core/api.js?v=6';
import { state, setUnread, on } from '../core/store.js?v=6';
import { openDrawer, openModal, toast, toastError, avatar, errorState } from '../core/ui.js?v=6';
import { openSocialCenter } from '../core/app.js?v=6';
import { relationOf, addFriend, respondRequest, removeFriend, blockUser, unblockUser, reportFlow, inviteFlow } from '../social/actions.js?v=6';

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
      readAll.hidden = !r.unread;
      clearAll.hidden = !r.items.length;
      if (!r.items.length) { list.replaceChildren(h('div', { class: 'empty' }, icon('inbox'), h('strong', {}, 'Bildirim yok'), h('span', {}, 'Ödüller, arkadaşlık istekleri ve destek yanıtları burada görünür.'))); return; }
      list.replaceChildren(...r.items.map((n) => {
        const el = h('button', { class: `notif-item ${n.read ? '' : 'is-unread'}`, type: 'button' },
          h('span', { class: 'notif-ico' }, icon(TYPE_ICON[n.type] || 'bell')),
          h('span', {}, h('div', { class: 'notif-title' }, n.title), n.body ? h('div', { class: 'notif-body' }, n.body) : null, h('div', { class: 'notif-time' }, timeAgo(n.at))));
        n.el = el;
        el.addEventListener('click', async () => {
          if (!n.read) {
            // Duyurular sunucuda topluca okunmuş sayılır; ekranda da hepsi birlikte işaretlenir
            const seen = n.scope === 'broadcast' ? r.items.filter((x) => x.scope === 'broadcast' && !x.read) : [n];
            for (const x of seen) { x.read = true; x.el?.classList.remove('is-unread'); }
            setUnread({ notifications: Math.max(0, state.unread.notifications - seen.length) });
            const done = api.post('/api/me/notifications/read', { id: n.id }).catch(() => null);
            if (n.link) await Promise.race([done, sleep(800)]); // sayfa değişmeden okundu bilgisi gitsin
          }
          if (n.link) { drawer.close(); if (n.link.startsWith('/?')) { history.pushState(null, '', n.link); window.dispatchEvent(new Event('pm:route')); } else location.href = n.link; }
        });
        return el;
      }));
    } catch (error) { list.replaceChildren(errorState(error, load)); }
  };
  readAll.addEventListener('click', () => withLoading(readAll, async () => { await api.post('/api/me/notifications/read-all').catch(toastError); await load(); }));
  clearAll.addEventListener('click', () => withLoading(clearAll, async () => { await api.post('/api/me/notifications/clear').catch(toastError); await load(); }));
  readAll.hidden = true; clearAll.hidden = true;
  const offs = [on('notify', () => load()), on('auth', () => { if (state.auth.status !== 'ready') drawer.close(); })];
  const drawer = openDrawer({ title: 'Bildirimler', headExtra: h('div', { style: { display: 'flex', gap: '4px' } }, readAll, clearAll), content: list, onClose: () => offs.forEach((off) => off()) });
  load();
}

/* ---------------- Destek ---------------- */
const STATUS = { open: ['Açık', 'chip-gold'], answered: ['Yanıtlandı', 'chip-mint'], closed: ['Kapalı', ''] };

export function openSupport(ticketId = '') {
  const body = h('div', { class: 'form' });
  let screen = { name: 'list', id: '' }; // canlı yanıt gelince hangi görünümün tazeleneceği
  const offs = [
    on('notify', (n) => { if (n?.type !== 'support') return; if (screen.name === 'ticket') showTicket(screen.id, [], true); else if (screen.name === 'list') showList(); }),
    on('auth', () => { if (state.auth.status !== 'ready') drawer.close(); })
  ];
  const drawer = openDrawer({ title: 'Destek', content: body, onClose: () => offs.forEach((off) => off()) });
  let categories = ['Hesap', 'Bakiye ve ödüller', 'Oyunlar', 'Sohbet ve şikâyet', 'Teknik sorun', 'Diğer'];

  const showList = async () => {
    screen = { name: 'list', id: '' };
    drawer.setBack(null);
    drawer.setTitle('Destek');
    body.replaceChildren(h('div', { class: 'skel', style: { height: '70px' } }));
    try {
      const [meta, r] = await Promise.all([api.get('/api/support/meta').catch(() => null), api.get('/api/support/tickets')]);
      if (screen.name !== 'list') return;
      if (meta?.categories) categories = meta.categories;
      setUnread({ support: r.items.filter((t) => t.unreadForUser).length });
      const newBtn = h('button', { class: 'btn btn-gold btn-block', type: 'button', on: { click: showNew } }, icon('plus'), 'Yeni talep oluştur');
      const items = r.items.map((t) => h('button', { class: 'ticket-item', type: 'button', on: { click: () => showTicket(t.id, r.items) } },
        h('div', { class: 'ticket-top' }, h('span', { class: 'ticket-subject' }, t.subject), h('span', { class: `chip ${STATUS[t.status]?.[1] || ''}` }, STATUS[t.status]?.[0] || t.status)),
        h('span', { class: 'faint', style: { 'font-size': '13px' } }, `${t.category} · ${timeAgo(t.updatedAt)}${t.unreadForUser ? ' · yeni yanıt' : ''}`)));
      body.replaceChildren(
        h('p', { class: 'muted' }, 'Sorununu yaz, ekip en kısa sürede yanıtlasın. Yanıt geldiğinde bildirim alırsın.'),
        newBtn,
        items.length ? h('div', { class: 'form' }, ...items) : h('div', { class: 'empty' }, icon('headset'), h('span', {}, 'Henüz bir talebin yok.')));
    } catch (error) { if (screen.name === 'list') body.replaceChildren(errorState(error, showList)); }
  };

  function showNew() {
    screen = { name: 'new', id: '' };
    drawer.setBack(showList);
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

  /** keepDraft: açık görüşmeye canlı yanıt geldiğinde yazılmakta olan metin ve odak korunur. */
  async function showTicket(id, cache = [], keepDraft = false) {
    screen = { name: 'ticket', id };
    drawer.setBack(showList);
    let t = cache.find((x) => x.id === id);
    if (!t) {
      try { const r = await api.get('/api/support/tickets'); t = r.items.find((x) => x.id === id); }
      catch (error) { if (!keepDraft && screen.id === id) body.replaceChildren(errorState(error, () => showTicket(id))); return; }
    }
    if (screen.name !== 'ticket' || screen.id !== id) return;
    if (!t) { showList(); return; }
    drawer.setTitle(t.subject);
    if (t.unreadForUser) { t.unreadForUser = false; api.post(`/api/support/tickets/${t.id}/seen`).catch(() => null); setUnread({ support: Math.max(0, (state.unread.support || 0) - 1) }); }
    const old = keepDraft ? body.querySelector('textarea') : null;
    const draft = old?.value || '';
    const hadFocus = !!old && document.activeElement === old;
    const thread = h('div', { class: 'thread' }, ...t.messages.map((m) => h('div', { class: `bubble ${m.from === 'admin' ? 'bubble-admin' : 'bubble-user'}` }, m.text, h('div', { class: 'bubble-meta' }, `${m.from === 'admin' ? 'PlayMatrix destek' : 'Sen'}, ${dateTime(m.at)}`))));
    const reply = h('textarea', { class: 'textarea', maxlength: 2000, placeholder: 'Yanıtını yaz…', style: { 'min-height': '90px' } });
    const send = h('button', { class: 'btn btn-gold', type: 'button' }, 'Gönder');
    const close = h('button', { class: 'btn btn-ghost', type: 'button' }, 'Talebi kapat');
    reply.value = draft;
    send.addEventListener('click', () => {
      if (!reply.value.trim()) { reply.focus(); return; }
      withLoading(send, async () => {
        try { const r = await api.post(`/api/support/tickets/${t.id}/reply`, { text: reply.value }); reply.value = ''; showTicket(t.id, [r.ticket]); }
        catch (error) { toastError(error); }
      });
    });
    close.addEventListener('click', () => withLoading(close, async () => {
      try { await api.post(`/api/support/tickets/${t.id}/close`); toast({ title: 'Talep kapatıldı', tone: 'ok' }); showList(); }
      catch (error) { toastError(error); }
    }));
    body.replaceChildren(
      h('div', { style: { display: 'flex', gap: '8px', 'align-items': 'center' } }, h('span', { class: `chip ${STATUS[t.status]?.[1] || ''}` }, STATUS[t.status]?.[0]), h('span', { class: 'faint', style: { 'font-size': '13px' } }, t.category)),
      thread,
      t.status === 'closed' ? h('p', { class: 'faint' }, 'Bu talep kapatıldı. Yeni bir sorun için yeni talep oluştur.') : h('div', { class: 'form' }, reply, h('div', { style: { display: 'flex', gap: '8px', 'justify-content': 'space-between' } }, close, send)));
    if (hadFocus) { reply.focus(); reply.setSelectionRange(draft.length, draft.length); }
    thread.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }

  if (ticketId) showTicket(ticketId); else showList();
}

/* ---------------- Oyuncu kartı ---------------- */
/** Oyuncu kartı: istatistikler ve ilişkiye göre düğmeler (ekle, kabul et, mesaj, davet, engelle, bildir). */
export async function openPlayerCard(uid, { onMessage = (p) => openSocialCenter('dm', { uid: p.uid }) } = {}) {
  const box = h('div', { class: 'player-card' }, h('div', { class: 'player-hero' }, h('span', { class: 'skel player-skel-av' }), h('span', { class: 'skel player-skel-name' })), h('div', { class: 'skel', style: { height: '66px' } }));
  const modal = openModal({ title: 'Oyuncu', content: box, className: 'dialog-player' });
  const load = async () => {
    try {
      const signedIn = !!state.profile && state.profile.uid !== uid;
      const [{ player }, rel] = await Promise.all([api.get(`/api/public/player/${encodeURIComponent(uid)}`, { auth: false }), signedIn ? relationOf(uid).catch(() => null) : null]);
      paintPlayer(box, player, rel, { modal, onMessage, reload: load });
    } catch (error) { box.replaceChildren(errorState(error, error.status === 404 ? null : load, 'user-x')); }
  };
  await load();
}

function paintPlayer(box, p, rel, { modal, onMessage, reload }) {
  const s = p.stats || {};
  const cell = (label, value) => h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value));
  const rate = s.played ? Math.round((s.wins / s.played) * 100) : 0;
  const game = (ic, name, g, extra) => h('div', { class: 'player-game' }, icon(ic), h('span', {}, name), h('b', {}, g?.played ? extra : 'Oynamadı'));
  const main = []; const minor = [];
  const button = (cls, ic, label, fn, props = {}) => h('button', { class: `btn ${cls}`, type: 'button', ...props, on: { click: (e) => withLoading(e.currentTarget, fn) } }, icon(ic), label);
  if (rel && rel.relation !== 'self') {
    const again = async (job) => { if (await job) await reload(); };
    const leave = (fn) => () => { modal.close(); fn(p); };
    if (rel.blocked) main.push(button('btn-gold', 'undo-2', 'Engeli kaldır', () => again(unblockUser(p))));
    else {
      if (rel.canMessage) main.push(button('btn-gold', 'message-circle', 'Mesaj gönder', leave(onMessage)));
      if (rel.relation === 'friend') main.push(button('btn-line', 'swords', 'Davet et', leave(inviteFlow)));
      if (rel.relation === 'incoming') main.push(button(rel.canMessage ? 'btn-line' : 'btn-gold', 'user-check', 'İsteği kabul et', () => again(respondRequest(p, true))));
      if (rel.relation === 'none') main.push(button(rel.canMessage ? 'btn-line' : 'btn-gold', 'user-plus', 'Arkadaş ekle', () => again(addFriend(p))));
      if (rel.relation === 'outgoing') main.push(h('button', { class: 'btn btn-line', type: 'button', disabled: true }, icon('hourglass'), 'İstek gönderildi'));
      if (rel.relation === 'friend') minor.push(button('btn-ghost btn-sm', 'user-x', 'Arkadaşlıktan çıkar', () => again(removeFriend(p))));
      minor.push(button('btn-ghost btn-sm', 'ban', 'Engelle', () => again(blockUser(p))));
    }
    minor.push(button('btn-ghost btn-sm', 'flag', 'Bildir', async () => reportFlow({ targetUid: p.uid, username: p.username })));
  }
  box.replaceChildren(
    h('div', { class: `player-hero is-${p.tierKey || 'base'}` }, avatar({ avatar: p.avatar, frame: p.frame, size: 96, online: !!p.online }),
      h('div', { class: 'profile-name' }, p.username),
      h('div', { class: 'player-chips' }, h('span', { class: 'chip chip-gold' }, `Seviye ${p.level}`), h('span', { class: 'chip' }, p.tier), h('span', { class: `chip ${p.online ? 'chip-mint' : ''}`.trim() }, p.online ? (p.activityLabel || 'Çevrimiçi') : 'Çevrimdışı')),
      p.createdAt ? h('div', { class: 'player-since' }, `${new Date(p.createdAt).toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' })} tarihinden beri üye`) : null),
    h('div', { class: 'stat-grid' }, cell('Oyun', fmtNum(s.played)), cell('Galibiyet', fmtNum(s.wins)), cell('Kazanma', s.played ? `%${rate}` : '—')),
    h('div', { class: 'player-games' },
      game('rocket', 'Crash', s.crash, `En iyi ${s.crash?.best ? fmtMult(s.crash.best) : '—'}`),
      game('chess-knight', 'Satranç', s.chess, `${fmtNum(s.chess?.wins)} galibiyet`),
      game('suit-spade', 'Pişti', s.pisti, `${fmtNum(s.pisti?.wins)} galibiyet`)),
    main.length ? h('div', { class: 'player-actions' }, main) : '',
    minor.length ? h('div', { class: 'player-actions is-minor' }, minor) : '');
}

/* ---------------- Haftalık yarış ---------------- */
/** Haftalık yarış verisi: oyuncuda kişisel sıra ve geçen hafta da gelir, misafirde herkese açık tablo kullanılır. */
async function weeklyData() {
  if (state.auth.status === 'ready') return (await api.get('/api/rewards')).weekly;
  const r = await api.get('/api/public/leaderboard?tab=weekly', { auth: false });
  const cfg = state.config?.rewards?.weekly || {};
  return { enabled: cfg.enabled !== false, prizes: cfg.prizes || [], minWager: cfg.minWager || 0, resetsAt: r.resetsAt, top: r.items.slice(0, 10), me: null, lastWeek: null, guest: true };
}

export async function openWeekly() {
  const box = h('div', { class: 'form' }, h('div', { class: 'skel', style: { height: '200px' } }));
  openModal({ title: 'Haftalık aktiflik', content: box, wide: true });
  await paintWeekly(box);
}

async function paintWeekly(box) {
  try {
    const w = await weeklyData();
    if (!w.enabled) { box.replaceChildren(h('div', { class: 'empty' }, icon('trophy'), h('strong', {}, 'Haftalık yarış şu an kapalı'), h('span', {}, 'Yeniden açıldığında burada görünür.'))); return; }
    const rows = w.top.map((row) => h('div', { class: `board-row ${row.uid === state.profile?.uid ? 'is-me' : ''}` },
      h('span', { class: `rank ${row.rank <= 3 ? `rank-${row.rank}` : ''}` }, row.rank),
      avatar({ avatar: row.avatar, frame: row.frame, size: 40 }),
      h('span', { class: 'board-name' }, h('strong', {}, row.username), h('span', {}, `${row.games} oyun`)),
      h('span', { class: 'board-value' }, fmtNum(row.wagered), h('small', {}, 'MC'))));
    box.replaceChildren(
      h('p', { class: 'muted' }, `Ödüller Pazartesi 00:00'da (TSİ) otomatik dağıtılır. Kalan süre: ${countdown(w.resetsAt - Date.now())}. Ödül için en az ${fmtNum(w.minWager)} MC harcamış olmak gerekir.`),
      h('div', { class: 'stat-grid' }, ...w.prizes.map((amt, i) => h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, `${i + 1}. sıra`), h('div', { class: 'stat-value' }, `${fmtNum(amt)} MC`)))),
      w.me ? h('div', { class: 'reward-banner' }, icon('chart-line'), h('span', {}, `Bu hafta ${w.me.rank}. sıradasın: ${fmtNum(w.me.wagered)} MC harcadın, ${w.me.games} oyun oynadın.`)) : h('div', { class: 'reward-banner' }, icon('chart-line'), h('span', {}, w.guest ? 'Yarışa katılmak için giriş yap ya da ücretsiz kayıt ol. Oynadığın her bahis sayılır.' : 'Bu hafta henüz sıralamada değilsin. Herhangi bir masada oynadığın her bahis sayılır.')),
      rows.length ? h('div', { class: 'board' }, ...rows) : h('div', { class: 'empty' }, icon('trophy'), h('span', {}, 'Bu hafta henüz kimse oynamadı. İlk sen ol!')),
      w.lastWeek?.winners?.length ? h('div', { class: 'form' }, h('div', { class: 'subhead' }, `Geçen hafta (${w.lastWeek.weekKey})`), ...w.lastWeek.winners.map((x) => h('div', { class: 'row-item' }, h('span', { class: `rank rank-${x.rank}` }, x.rank), h('span', {}, x.username), h('span', { class: 'delta-plus' }, `+${fmtNum(x.amount)} MC`)))) : null);
  } catch (error) { box.replaceChildren(errorState(error, () => paintWeekly(box))); }
}
