'use strict';
/*
 * 繰り返し予定の計算 (util.js の後に読み込む)
 *   repeat    : none / daily / weekdays / weekly / monthly / yearly
 *   interval  : 何日・何週・何か月・何年ごとか (1 = 毎回)
 *   byDays    : 毎週のときの曜日 (0=日〜6=土)。空なら開始日の曜日
 *   monthMode : 毎月のときの決め方 date=同じ日 / nth=第N○曜 / last=最終○曜 / eom=月末
 */

const daysInMonth = (d) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
const nthOfMonth = (d) => Math.ceil(d.getDate() / 7);
const isLastWeekday = (d) => d.getDate() + 7 > daysInMonth(d);
const dayNo = (d) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
// 「2週間ごと」の数え方は設定に関係なく月曜始まりで固定する
const weekNo = (d) => Math.floor((dayNo(d) + 3) / 7);
const intervalOf = (ev) => Math.max(1, Math.floor(Number(ev.interval)) || 1);
const daysOf = (ev) => (ev.byDays && ev.byDays.length ? ev.byDays : [fromKey(ev.date).getDay()]);

/* 開始日 s の繰り返しで、日 d が回に当たるか (除外日・終了日は見ない) */
function repeatMatches(ev, d, s) {
  const n = intervalOf(ev);
  switch (ev.repeat) {
    case 'daily': return (dayNo(d) - dayNo(s)) % n === 0;
    case 'weekdays': return d.getDay() >= 1 && d.getDay() <= 5;
    case 'weekly': return daysOf(ev).includes(d.getDay()) && (weekNo(d) - weekNo(s)) % n === 0;
    case 'monthly': {
      if (((d.getFullYear() - s.getFullYear()) * 12 + d.getMonth() - s.getMonth()) % n) return false;
      switch (ev.monthMode) {
        case 'nth': return d.getDay() === s.getDay() && nthOfMonth(d) === nthOfMonth(s);
        case 'last': return d.getDay() === s.getDay() && isLastWeekday(d);
        case 'eom': return d.getDate() === daysInMonth(d);
        default: return d.getDate() === s.getDate();
      }
    }
    case 'yearly':
      return (d.getFullYear() - s.getFullYear()) % n === 0 && d.getMonth() === s.getMonth() && d.getDate() === s.getDate();
    default: return dayNo(d) === dayNo(s);
  }
}

/* その日に「始まる」か (繰り返し対応) */
function startsOn(ev, k) {
  if (k < ev.date) return false;
  if (ev.until && k > ev.until) return false;
  if (ev.exdates && ev.exdates.includes(k)) return false;
  return repeatMatches(ev, fromKey(k), fromKey(ev.date));
}

/* 開始日を、実際の最初の回に合わせる (例: 毎週 水・金 なのに開始日が月曜) */
function normalizeRepeat(ev) {
  if (!ev.repeat || ev.repeat === 'none') {
    return Object.assign(ev, { repeat: 'none', until: '', interval: 1, byDays: [], monthMode: 'date' });
  }
  ev.interval = intervalOf(ev);
  ev.byDays = ev.repeat === 'weekly' ? [...new Set(ev.byDays || [])].sort((a, b) => a - b) : [];
  ev.monthMode = ev.repeat === 'monthly' ? ev.monthMode || 'date' : 'date';
  const span = ev.endDate && ev.endDate > ev.date ? daysBetween(ev.date, ev.endDate) : 0;
  let d = fromKey(ev.date);
  if (ev.repeat === 'weekly' && ev.byDays.length) {
    for (let i = 0; i < 7 && !ev.byDays.includes(d.getDay()); i++) d = addDays(d, 1);
  } else if (ev.repeat === 'monthly' && ev.monthMode === 'eom') {
    d = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  }
  ev.date = toKey(d);
  if (span) ev.endDate = addDaysKey(ev.date, span);
  return ev;
}

/* 「毎週 月・水・金」のような説明 */
function repeatLabel(ev) {
  const n = intervalOf(ev), s = fromKey(ev.date);
  const every = (unit, word) => (n > 1 ? `${n}${unit}ごと` : word);
  switch (ev.repeat) {
    case 'daily': return every('日', '毎日');
    case 'weekdays': return '平日';
    case 'weekly': {
      const days = daysOf(ev).slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((i) => WEEK[i]);
      return `${every('週', '毎週')} ${days.join('・')}曜`;
    }
    case 'monthly': {
      const w = WEEK[s.getDay()];
      const how = { nth: `第${nthOfMonth(s)}${w}曜`, last: `最終${w}曜`, eom: '月末' }[ev.monthMode] || `${s.getDate()}日`;
      return `${every('か月', '毎月')} ${how}`;
    }
    case 'yearly': return `${every('年', '毎年')} ${s.getMonth() + 1}/${s.getDate()}`;
    default: return '';
  }
}

/* 毎月の決め方の選択肢 (開始日から作る) */
function monthModeChoices(k) {
  const d = fromKey(k), w = WEEK[d.getDay()];
  const list = [['date', `${d.getDate()}日`], ['nth', `第${nthOfMonth(d)}${w}曜日`]];
  if (isLastWeekday(d)) list.push(['last', `最終${w}曜日`]);
  list.push(['eom', '月末']);
  return list;
}

/* 回数指定 (n回) から最後の回の日付を求める */
function untilFromCount(ev, count) {
  const s = fromKey(ev.date);
  let left = count;
  for (let d = s, i = 0; i < 366 * 30; i++, d = addDays(d, 1)) {
    if (repeatMatches(ev, d, s) && --left <= 0) return toKey(d);
  }
  return '';
}
