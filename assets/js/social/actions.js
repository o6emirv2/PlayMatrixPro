/* Oyuncular arası ortak akışlar: arkadaşlık, engelleme, bildirme ve oyun daveti. Oyuncu kartı ile Sosyal Merkez birlikte kullanır. */
import { h, icon, fmtNum } from '../core/dom.js?v=6';
import { api } from '../core/api.js?v=6';
import { state, emit } from '../core/store.js?v=6';
import { toast, toastError, confirmDialog, openModal } from '../core/ui.js?v=6';

export const isBlocked = (uid) => (state.profile?.blocked || []).includes(uid);
function setBlocked(uid, on) {
  if (!state.profile) return;
  const rest = (state.profile.blocked || []).filter((x) => x !== uid);
  state.profile.blocked = on ? [...rest, uid] : rest;
  emit('blocked:changed', { uid, on });
}

/** Sunucudaki ilişki durumu: self | none | outgoing | incoming | friend, engel ve mesaj izni. */
export async function relationOf(uid) {
  const { relation, blocked, canMessage } = await api.get(`/api/social/relation/${encodeURIComponent(uid)}`);
  return { relation, blocked, canMessage };
}

/** İstek gönderir ya da gelen isteği kabul eder; yeni ilişki durumunu döndürür (hata olursa null). */
export async function addFriend(p) {
  try {
    const r = await api.post('/api/social/friends/request', { uid: p.uid });
    const text = { accepted: `${p.username} ile artık arkadaşsınız`, already: 'Zaten arkadaşsınız', pending: 'İsteğin zaten gönderilmiş', sent: 'Arkadaşlık isteği gönderildi' }[r.outcome] || 'Arkadaşlık isteği gönderildi';
    toast({ title: text, tone: 'ok' });
    return r.outcome === 'accepted' || r.outcome === 'already' ? 'friend' : 'outgoing';
  } catch (error) { toastError(error, 'İstek gönderilemedi'); return null; }
}

export async function respondRequest(p, accept) {
  try {
    await api.post('/api/social/friends/respond', { uid: p.uid, accept });
    toast({ title: accept ? `${p.username} ile artık arkadaşsınız` : 'İstek reddedildi', tone: 'ok' });
    return true;
  } catch (error) { toastError(error); return false; }
}

export async function removeFriend(p) {
  if (!(await confirmDialog({ title: `${p.username} arkadaşlıktan çıkarılsın mı?`, body: 'Tekrar eklemek için yeni istek göndermen gerekir.', confirmText: 'Çıkar', danger: true }))) return false;
  try { await api.post('/api/social/friends/remove', { uid: p.uid }); toast({ title: 'Arkadaşlıktan çıkarıldı', tone: 'ok' }); return true; } catch (error) { toastError(error); return false; }
}

export async function blockUser(p) {
  if (!(await confirmDialog({ title: `${p.username} engellensin mi?`, body: 'Sana mesaj ve istek gönderemez, genel sohbetteki mesajlarını görmezsin. Arkadaşsanız arkadaşlığınız da kaldırılır.', confirmText: 'Engelle', danger: true }))) return false;
  try { await api.post('/api/social/block', { uid: p.uid }); setBlocked(p.uid, true); toast({ title: `${p.username} engellendi`, tone: 'ok' }); return true; } catch (error) { toastError(error); return false; }
}

export async function unblockUser(p) {
  try { await api.post('/api/social/unblock', { uid: p.uid }); setBlocked(p.uid, false); toast({ title: `${p.username} için engel kaldırıldı`, tone: 'ok' }); return true; } catch (error) { toastError(error); return false; }
}

const REASONS = ['Hakaret veya küfür', 'Spam / reklam', 'Dolandırıcılık girişimi', 'Kişisel bilgi paylaşımı', 'Diğer'];
export function reportFlow({ targetUid, username, scope = 'profile', messageId = '', text = '' }) {
  let reason = REASONS[0];
  let busy = false;
  const group = h('div', { class: 'form', role: 'radiogroup', 'aria-label': 'Bildirim nedeni' }, REASONS.map((r, i) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'reportReason', value: r, checked: i === 0, on: { change: () => { reason = r; } } }), h('span', {}, r))));
  openModal({
    title: `${username} bildirilsin mi?`,
    content: h('div', { class: 'form' }, text ? h('blockquote', { class: 'report-quote' }, text) : null, group),
    actions: [
      { label: 'Vazgeç', variant: 'btn-ghost' },
      { label: 'Bildir', variant: 'btn-danger', onClick: async (close) => {
        if (busy) return;
        busy = true;
        try { await api.post('/api/social/report', { targetUid, scope, messageId, text, reason }); close(); toast({ title: 'Bildirimin alındı', body: 'Moderasyon ekibi inceleyecek.', tone: 'ok' }); }
        catch (error) { toastError(error); } finally { busy = false; }
      } }
    ]
  });
}

const GAMES = [['chess', 'chess-knight', 'Satranç'], ['pisti', 'suit-spade', 'Pişti']];
/** Özel masa açıp arkadaşı davet eder. Bakımdaki oyunlar seçilemez. */
export function inviteFlow(peer) {
  const cfg = state.config?.games || {};
  const open = GAMES.filter(([id]) => cfg[id]?.enabled !== false && !state.config?.maintenance?.games?.[id]);
  if (!open.length) { toast({ title: 'Masalar şu an bakımda', body: 'Satranç ve Pişti yeniden açılınca davet gönderebilirsin.', tone: 'info' }); return; }
  if (state.inGame) { toast({ title: 'Önce oyununu bitir', body: 'Süren oyunun bitince arkadaşını davet edebilirsin.', tone: 'info' }); return; }
  let game = open[0][0];
  const limits = () => cfg[game] || { minBet: 500, maxBet: 5000 };
  const bet = h('input', { class: 'input', type: 'number', inputmode: 'numeric', id: 'invBet' });
  const hint = h('div', { class: 'field-hint', id: 'invHint' });
  const list = h('div', { class: 'invite-games', role: 'group', 'aria-label': 'Oyun' });
  const paint = () => {
    const g = limits();
    bet.min = g.minBet; bet.max = g.maxBet; bet.value = g.minBet;
    hint.className = 'field-hint';
    hint.textContent = `Bahis ${fmtNum(g.minBet)} – ${fmtNum(g.maxBet)} MC arası olmalı. Bakiyen ${fmtNum(state.profile?.balance)} MC.`;
    list.replaceChildren(...open.map(([id, ic, name]) => h('button', { class: `invite-game is-${id}`, type: 'button', 'aria-pressed': String(game === id), on: { click: () => { game = id; paint(); } } }, icon(ic), name)));
  };
  paint();
  const submit = (close) => {
    const g = limits();
    const value = Math.trunc(Number(bet.value));
    const poor = value > (state.profile?.balance || 0);
    if (!Number.isFinite(value) || value < g.minBet || value > g.maxBet || poor) {
      hint.className = 'field-hint is-error';
      if (poor) hint.textContent = `Bakiyen yetersiz: ${fmtNum(state.profile?.balance)} MC.`;
      bet.focus();
      return;
    }
    close();
    location.href = `/games/${game}/?create=private&bet=${value}&invite=${encodeURIComponent(peer.uid)}`;
  };
  const modal = openModal({
    title: `${peer.username} kullanıcısını davet et`,
    content: h('div', { class: 'form' }, list, h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'invBet' }, 'Bahis (MC)'), bet, hint), h('p', { class: 'faint small' }, 'Özel masa açılır ve arkadaşına davet gider. Katılınca oyun başlar; katılmazsa bahsin iade edilir.')),
    actions: [{ label: 'Vazgeç', variant: 'btn-ghost' }, { label: 'Masayı aç ve davet et', variant: 'btn-gold', onClick: submit }]
  });
  bet.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(modal.close); } });
}
