'use strict';
/* iCalendar (.ics) の書き出しと読み込み — Googleカレンダー・iPhoneカレンダーなどとやり取りするため */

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
    const rule = {
      daily: 'FREQ=DAILY', weekly: `FREQ=WEEKLY;BYDAY=${ICS_DAYS[fromKey(e.date).getDay()]}`,
      weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', monthly: 'FREQ=MONTHLY', yearly: 'FREQ=YEARLY',
    }[e.repeat];
    if (rule) lines.push(`RRULE:${rule}${e.until ? `;UNTIL=${icsDate(e.until)}` : ''}`);
    if (rule && e.exdates && e.exdates.length) {
      lines.push(e.allDay
        ? `EXDATE;VALUE=DATE:${e.exdates.map(icsDate).join(',')}`
        : `EXDATE:${e.exdates.map((k) => icsDateTime(k, e.start)).join(',')}`);
    }
    if (e.memo) lines.push(`DESCRIPTION:${icsEscape(e.memo)}`);
    const cat = categories.find((c) => c.id === e.category);
    if (cat) lines.push(`CATEGORIES:${icsEscape(cat.name)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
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
    const memo = [v.LOCATION && icsUnescape(v.LOCATION.value), v.DESCRIPTION && icsUnescape(v.DESCRIPTION.value)]
      .filter(Boolean).join('\n').trim();
    const ev = {
      id: 'ics-' + (v.UID ? v.UID.value : uid()).replace(/[^\w@.-]/g, '').slice(0, 80) + (v['RECURRENCE-ID'] ? '-' + v['RECURRENCE-ID'].value : ''),
      title: v.SUMMARY ? icsUnescape(v.SUMMARY.value) : '(無題)',
      date: s.key,
      endDate: endKey > s.key ? endKey : '',
      allDay: s.allDay,
      start: s.allDay ? '' : s.time,
      end: s.allDay ? '' : (endTime || fromMin(Math.min(toMin(s.time) + 60, 23 * 60 + 55))),
      repeat: 'none', until: '', remind: '', memo, exdates: [],
      categoryName: v.CATEGORIES ? icsUnescape(v.CATEGORIES.value).split(',')[0] : '',
    };

    if (v.RRULE) {
      const rr = Object.fromEntries(v.RRULE.value.split(';').map((p) => p.split('=')));
      const interval = Number(rr.INTERVAL || 1);
      const byday = (rr.BYDAY || '').split(',').filter(Boolean);
      if (interval > 1) {
        ev.memo = (ev.memo + `\n(元の繰り返し: ${interval}${{ DAILY: '日', WEEKLY: '週', MONTHLY: 'か月', YEARLY: '年' }[rr.FREQ] || ''}ごと — このアプリでは1回だけ表示)`).trim();
      } else if (rr.FREQ === 'DAILY') ev.repeat = 'daily';
      else if (rr.FREQ === 'WEEKLY') ev.repeat = byday.length === 5 && ['MO', 'TU', 'WE', 'TH', 'FR'].every((d) => byday.includes(d)) ? 'weekdays' : 'weekly';
      else if (rr.FREQ === 'MONTHLY') ev.repeat = 'monthly';
      else if (rr.FREQ === 'YEARLY') ev.repeat = 'yearly';
      if (ev.repeat !== 'none') {
        if (rr.UNTIL) { const u = icsParseDate(rr.UNTIL, ''); if (u) ev.until = u.key; }
        else if (rr.COUNT) {
          const n = Number(rr.COUNT) - 1, d = fromKey(ev.date);
          ev.until = toKey({
            daily: addDays(d, n), weekdays: addDays(d, Math.ceil(n * 7 / 5)), weekly: addDays(d, n * 7),
            monthly: new Date(d.getFullYear(), d.getMonth() + n, d.getDate()), yearly: new Date(d.getFullYear() + n, d.getMonth(), d.getDate()),
          }[ev.repeat]);
        }
        for (const ex of v.EXDATE || []) {
          for (const val of ex.value.split(',')) { const d = icsParseDate(val, ex.params); if (d) ev.exdates.push(d.key); }
        }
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
