'use strict';
/* iCalendar (.ics) の書き出しと読み込み — Googleカレンダー・iPhoneカレンダーなどとやり取りするため (recur.js の後に読み込む) */

const ICS_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function icsEscape(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
function icsUnescape(s) {
  return s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
}
// 1行75バイトごとに折り返す (RFC 5545)
function icsFold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '', bytes = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}
const icsDate = (k) => k.replace(/-/g, '');
const icsDateTime = (k, t) => `${icsDate(k)}T${t.replace(':', '')}00`;

/* このアプリの繰り返し → RRULE */
function toRRule(e) {
  const s = fromKey(e.date), n = Number(e.interval) > 1 ? `;INTERVAL=${Number(e.interval)}` : '';
  switch (e.repeat) {
    case 'daily': return `FREQ=DAILY${n}`;
    case 'weekdays': return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
    case 'weekly': return `FREQ=WEEKLY${n};BYDAY=${daysOf(e).map((i) => ICS_DAYS[i]).join(',')}`;
    case 'monthly': {
      const day = ICS_DAYS[s.getDay()];
      return `FREQ=MONTHLY${n}${{ nth: `;BYDAY=${nthOfMonth(s)}${day}`, last: `;BYDAY=-1${day}`, eom: ';BYMONTHDAY=-1' }[e.monthMode] || ''}`;
    }
    case 'yearly': return `FREQ=YEARLY${n}`;
    default: return '';
  }
}

function toICS(events, categories) {
  const now = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//calendar-app//JA', 'CALSCALE:GREGORIAN', 'X-WR-TIMEZONE:Asia/Tokyo'];
  for (const e of events) {
    const last = e.endDate && e.endDate > e.date ? e.endDate : e.date;
    lines.push('BEGIN:VEVENT', `UID:${e.id}@calendar-app`, `DTSTAMP:${now}`, `SUMMARY:${icsEscape(e.title)}`);
    if (e.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${icsDate(e.date)}`, `DTEND;VALUE=DATE:${icsDate(addDaysKey(last, 1))}`);
    } else {
      const end = e.end || fromMin(Math.min(toMin(e.start) + 60, 23 * 60 + 55));
      lines.push(`DTSTART:${icsDateTime(e.date, e.start)}`, `DTEND:${icsDateTime(last, end)}`);
    }
    const rule = toRRule(e);
    // 終了日は、時刻付きの予定なら日時で書く (RFC 5545)
    if (rule) lines.push(`RRULE:${rule}${e.until ? `;UNTIL=${e.allDay ? icsDate(e.until) : icsDateTime(e.until, '23:59')}` : ''}`);
    if (rule && e.exdates && e.exdates.length) {
      lines.push(e.allDay
        ? `EXDATE;VALUE=DATE:${e.exdates.map(icsDate).join(',')}`
        : `EXDATE:${e.exdates.map((k) => icsDateTime(k, e.start)).join(',')}`);
    }
    if (e.location) lines.push(`LOCATION:${icsEscape(e.location)}`);
    if (e.memo) lines.push(`DESCRIPTION:${icsEscape(e.memo)}`);
    const cat = categories.find((c) => c.id === e.category);
    if (cat) lines.push(`CATEGORIES:${icsEscape(cat.name)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

const ICS_JA_DAYS = { SU: '日', MO: '月', TU: '火', WE: '水', TH: '木', FR: '金', SA: '土' };
/* このアプリで表せない繰り返しを、メモに残すための説明文にする */
function rruleLabel(rr) {
  const unit = { DAILY: '日', WEEKLY: '週', MONTHLY: '月', YEARLY: '年' }[rr.FREQ] || '';
  const n = Number(rr.INTERVAL || 1);
  let s = n > 1 ? `${n}${unit === '月' ? 'か月' : unit}ごと` : `毎${unit}`;
  const days = (rr.BYDAY || '').split(',').filter(Boolean).map((d) => {
    const m = d.match(/^([+-]?\d+)?([A-Z]{2})$/);
    if (!m || !ICS_JA_DAYS[m[2]]) return d;
    const w = ICS_JA_DAYS[m[2]] + '曜', k = Number(m[1] || 0);
    return !k ? w : k === -1 ? `最終${w}` : k < 0 ? `最後から${-k}番目の${w}` : `第${k}${w}`;
  });
  if (days.length) s += ' ' + days.join('・');
  if (rr.BYMONTHDAY) s += ` ${Number(rr.BYMONTHDAY) === -1 ? '月末' : rr.BYMONTHDAY + '日'}`;
  if (rr.BYMONTH) s += ` (${rr.BYMONTH}月)`;
  return s;
}

/* RRULE → このアプリの繰り返し。表せないものは null */
function fromRRule(rr, startKey) {
  const freq = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' }[rr.FREQ];
  if (!freq) return null;
  const s = fromKey(startKey);
  const interval = Math.max(1, Number(rr.INTERVAL || 1));
  const codes = (rr.BYDAY || '').split(',').filter(Boolean).map((c) => c.match(/^([+-]?\d+)?([A-Z]{2})$/));
  if (codes.some((m) => !m || !ICS_DAYS.includes(m[2]))) return null;
  const plainDays = codes.filter((m) => !m[1]).map((m) => ICS_DAYS.indexOf(m[2]));
  const r = { repeat: freq, interval, byDays: [], monthMode: 'date' };
  // 開始日を、条件に合う最初の日へ進める
  const first = (test) => { let d = s; for (let i = 0; i < 400 && !test(d); i++) d = addDays(d, 1); return toKey(d); };

  if (freq === 'daily') return codes.length || rr.BYMONTHDAY || rr.BYMONTH ? null : r;
  if (freq === 'weekly') {
    if (plainDays.length !== codes.length || rr.BYMONTHDAY || rr.BYMONTH) return null;
    const five = plainDays.length === 5 && [1, 2, 3, 4, 5].every((d) => plainDays.includes(d));
    if (five && interval === 1) return { ...r, repeat: 'weekdays', interval: 1 };
    r.byDays = plainDays.length ? [...new Set(plainDays)].sort((a, b) => a - b) : [];
    return r;
  }
  if (rr.BYMONTH && Number(rr.BYMONTH) !== s.getMonth() + 1) return null;
  if (freq === 'yearly') return codes.length || rr.BYMONTHDAY ? null : r;
  // 毎月
  if (rr.BYMONTHDAY) {
    if (codes.length) return null;
    if (Number(rr.BYMONTHDAY) === -1) return { ...r, monthMode: 'eom', date: first((d) => d.getDate() === daysInMonth(d)) };
    return Number(rr.BYMONTHDAY) === s.getDate() ? r : null;
  }
  if (!codes.length) return r;
  // BYDAY=2TU または BYDAY=TU;BYSETPOS=2
  if (codes.length !== 1) return null;
  const w = ICS_DAYS.indexOf(codes[0][2]);
  const nth = Number(codes[0][1] || rr.BYSETPOS || 0);
  if (nth === -1) return { ...r, monthMode: 'last', date: first((d) => d.getDay() === w && isLastWeekday(d)) };
  if (nth >= 1 && nth <= 5) return { ...r, monthMode: 'nth', date: first((d) => d.getDay() === w && nthOfMonth(d) === nth) };
  return null;
}

/* "20261227" / "20261227T150000" / "20261227T060000Z" → { key, time, allDay } */
function icsParseDate(value, params) {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  if (!m[4] || /VALUE=DATE(?!-)/.test(params)) return { key: `${m[1]}-${m[2]}-${m[3]}`, time: '', allDay: true };
  let d = new Date(m[1], m[2] - 1, m[3], m[4], m[5]);
  if (m[7]) d = new Date(Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5]));
  return { key: toKey(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}`, allDay: false };
}

function parseICS(text) {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const raw = [];
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') { if (cur) raw.push(cur); cur = null; continue; }
    if (!cur) continue;
    // 名前;パラメータ:値  (引用符の中のコロンは区切りではない)
    let q = false, i = 0;
    for (; i < line.length; i++) { if (line[i] === '"') q = !q; else if (line[i] === ':' && !q) break; }
    const head = line.slice(0, i), value = line.slice(i + 1);
    const [name, ...ps] = head.split(';');
    const key = name.toUpperCase();
    const entry = { value, params: ps.join(';') };
    if (key === 'EXDATE') (cur.EXDATE ||= []).push(entry);
    else cur[key] = entry;
  }

  const events = [];
  const masters = new Map();
  const overrides = [];
  for (const v of raw) {
    if (!v.DTSTART || (v.STATUS && v.STATUS.value === 'CANCELLED')) continue;
    const s = icsParseDate(v.DTSTART.value, v.DTSTART.params);
    if (!s) continue;
    let endKey = s.key, endTime = '';
    if (v.DTEND) {
      const e = icsParseDate(v.DTEND.value, v.DTEND.params);
      if (e) {
        endKey = s.allDay ? addDaysKey(e.key, -1) : e.key;
        endTime = e.time;
        if (!s.allDay && e.time === '00:00' && e.key > s.key) { endKey = addDaysKey(e.key, -1); endTime = '23:55'; }
      }
    }
    if (endKey < s.key) endKey = s.key;
    const ev = {
      id: 'ics-' + (v.UID ? v.UID.value : uid()).replace(/[^\w@.-]/g, '').slice(0, 80) + (v['RECURRENCE-ID'] ? '-' + v['RECURRENCE-ID'].value : ''),
      title: v.SUMMARY ? icsUnescape(v.SUMMARY.value) : '(無題)',
      date: s.key,
      endDate: endKey > s.key ? endKey : '',
      allDay: s.allDay,
      start: s.allDay ? '' : s.time,
      end: s.allDay ? '' : (endTime || fromMin(Math.min(toMin(s.time) + 60, 23 * 60 + 55))),
      repeat: 'none', interval: 1, byDays: [], monthMode: 'date', until: '', remind: '',
      location: v.LOCATION ? icsUnescape(v.LOCATION.value).trim() : '',
      memo: v.DESCRIPTION ? icsUnescape(v.DESCRIPTION.value).trim() : '',
      exdates: [],
      categoryName: v.CATEGORIES ? icsUnescape(v.CATEGORIES.value).split(',')[0] : '',
    };

    if (v.RRULE) {
      const rr = Object.fromEntries(v.RRULE.value.split(';').map((p) => p.split('=')));
      const rep = fromRRule(rr, ev.date);
      if (!rep) {
        ev.memo = (ev.memo + `\n(元の繰り返し: ${rruleLabel(rr)} — このアプリでは1回だけ表示)`).trim();
      } else {
        const span = ev.endDate ? daysBetween(ev.date, ev.endDate) : 0;
        Object.assign(ev, rep);
        if (span) ev.endDate = addDaysKey(ev.date, span);
        normalizeRepeat(ev);
        for (const ex of v.EXDATE || []) {
          for (const val of ex.value.split(',')) { const d = icsParseDate(val, ex.params); if (d) ev.exdates.push(d.key); }
        }
        if (rr.UNTIL) { const u = icsParseDate(rr.UNTIL, ''); if (u) ev.until = u.key; }
        else if (rr.COUNT) ev.until = untilFromCount(ev, Number(rr.COUNT));
        if (ev.until && ev.until < ev.date) continue; // 1回もない
      }
    }
    if (v['RECURRENCE-ID']) {
      const rid = icsParseDate(v['RECURRENCE-ID'].value, v['RECURRENCE-ID'].params);
      overrides.push({ uid: v.UID && v.UID.value, date: rid && rid.key });
    } else if (v.UID) masters.set(v.UID.value, ev);
    events.push(ev);
  }
  // 1回だけ変更された予定は、元の繰り返しからその日を除く
  for (const o of overrides) {
    const m = masters.get(o.uid);
    if (m && o.date) m.exdates.push(o.date);
  }
  return events;
}
