'use strict';
/** Türkiye saati (UTC+3, 2016'dan beri yaz saati uygulaması yok) için gün/hafta anahtarları. */
const OFFSET_MS = 3 * 3600 * 1000;
const DAY_MS = 86400000;

const local = (ts = Date.now()) => new Date(ts + OFFSET_MS);
const pad = (n) => String(n).padStart(2, '0');

function dayKey(ts = Date.now()) {
  const d = local(ts);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function isoWeek(ts = Date.now()) {
  const l = local(ts);
  const d = new Date(Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / DAY_MS + 1) / 7);
  return { year: d.getUTCFullYear(), week };
}

function weekKey(ts = Date.now()) {
  const { year, week } = isoWeek(ts);
  return `${year}-W${pad(week)}`;
}

/** İçinde bulunulan haftanın Pazartesi 00:00 (TSİ) anının UTC zaman damgası. */
function weekStart(ts = Date.now()) {
  const l = local(ts);
  const midnightLocal = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate());
  const dayIndex = (l.getUTCDay() + 6) % 7; // Pazartesi = 0
  return midnightLocal - dayIndex * DAY_MS - OFFSET_MS;
}

function nextDayReset(ts = Date.now()) {
  const l = local(ts);
  return Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()) + DAY_MS - OFFSET_MS;
}

function nextWeekReset(ts = Date.now()) { return weekStart(ts) + 7 * DAY_MS; }
function previousWeekKey(ts = Date.now()) { return weekKey(weekStart(ts) - 1000); }

module.exports = { dayKey, weekKey, weekStart, nextDayReset, nextWeekReset, previousWeekKey, DAY_MS };
