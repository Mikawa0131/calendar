'use strict';
/*
 * 一行入力の解析
 *   「明日15時 歯医者」「12/27-12/30 帰省」「毎週月曜 9:00-10:00 朝会 #仕事」
 *   「毎月第2火曜 定例」「隔週金曜 ゴミ出し」「毎週月水金 ジム」「歯医者 @駅前クリニック」
 * のような文章から、日付・時刻・繰り返し・カテゴリ・タイトルを取り出す。
 */

const QA_SEP = '\\s*(?:~|-|から)\\s*';
const QA_MARK = '(午前|午後|朝|夜|夕方|昼|am|pm|AM|PM)?\\s*';
// 時刻: 15:00 / 15時 / 15時30分 / 3時半
const QA_TIME = `${QA_MARK}(\\d{1,2})(?::(\\d{2})|時(?:(\\d{1,2})分|(半))?)`;

function qaNormalize(s) {
  return s
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[：]/g, ':')
    .replace(/[／]/g, '/')
    .replace(/[＃]/g, '#')
    .replace(/[＠]/g, '@')
    .replace(/[（]/g, '(').replace(/[）]/g, ')')
    .replace(/[〜～−–—]/g, '~')
    .replace(/　/g, ' ');
}

function qaHour(mark, h, m) {
  mark = (mark || '').toLowerCase();
  if ((mark === '午後' || mark === '夜' || mark === '夕方' || mark === 'pm') && h < 12) h += 12;
  else if (mark === '昼' && h < 6) h += 12;
  else if ((mark === '午前' || mark === 'am') && h === 12) h = 0;
  else if (!mark && h >= 1 && h <= 5) h += 12; // 「3時」は普通 15時のこと
  return Math.min(h, 23) * 60 + Math.min(m, 59);
}

function parseQuickAdd(input, opts) {
  const today = opts.today || new Date();
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const tk = toKey(t0);
  let s = ` ${qaNormalize(input)} `;
  const r = { date: '', endDate: '', allDay: null, start: '', end: '', repeat: 'none', interval: 1, byDays: [], monthMode: 'date', location: '', category: null };

  const take = (re, fn) => {
    const m = s.match(re);
    if (!m) return false;
    if (fn(m) === false) return false;
    s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
    return true;
  };
  // 月/日 (年なし) の年を推測: 1か月以上過去なら来年とみなす
  const mdKey = (y, mo, d) => {
    let dt = new Date(y || t0.getFullYear(), mo - 1, d);
    if (!y && daysBetween(toKey(dt), tk) > 30) dt = new Date(dt.getFullYear() + 1, mo - 1, d);
    return toKey(dt);
  };
  const nextWeekday = (idx) => toKey(addDays(t0, (idx - t0.getDay() + 7) % 7));
  const nextMonthDay = (d) => {
    let dt = new Date(t0.getFullYear(), t0.getMonth(), d);
    if (dt < t0) dt = new Date(t0.getFullYear(), t0.getMonth() + 1, d);
    return toKey(dt);
  };

  // その日以降で条件に合う最初の日
  const firstFrom = (test) => { let d = t0; for (let i = 0; i < 400 && !test(d); i++) d = addDays(d, 1); return toKey(d); };
  const WD = '[日月火水木金土]';

  // 場所 @駅前クリニック
  take(/(?:^|\s)@(\S+)/, (m) => { r.location = m[1]; });
  // カテゴリ #仕事
  take(/#(\S+)/, (m) => {
    const name = m[1].toLowerCase();
    const c = (opts.categories || []).find((c) => c.name.toLowerCase() === name)
      || (opts.categories || []).find((c) => c.name.toLowerCase().startsWith(name));
    if (!c) return false;
    r.category = c.id;
  });
  take(/終日/, () => { r.allDay = true; });

  // 繰り返し
  take(new RegExp(`毎月の?第([1-5])(${WD})曜日?`), (m) => {
    const n = Number(m[1]), w = WEEK.indexOf(m[2]);
    Object.assign(r, { repeat: 'monthly', monthMode: 'nth', date: firstFrom((d) => d.getDay() === w && Math.ceil(d.getDate() / 7) === n) });
  });
  take(new RegExp(`毎月の?最終(${WD})曜日?`), (m) => {
    const w = WEEK.indexOf(m[1]);
    Object.assign(r, { repeat: 'monthly', monthMode: 'last', date: firstFrom((d) => d.getDay() === w && d.getDate() + 7 > new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()) });
  });
  take(/毎月の?末日?/, () => { Object.assign(r, { repeat: 'monthly', monthMode: 'eom', date: toKey(new Date(t0.getFullYear(), t0.getMonth() + 1, 0)) }); });
  take(/隔週/, () => { Object.assign(r, { repeat: 'weekly', interval: 2 }); });
  take(/隔月/, () => { Object.assign(r, { repeat: 'monthly', interval: 2 }); });
  take(/(\d{1,2})\s*(日|週間?|か月|ヶ月|ケ月|カ月|年)(?:ごと|毎)/, (m) => {
    r.repeat = m[2] === '日' ? 'daily' : m[2] === '年' ? 'yearly' : m[2].startsWith('週') ? 'weekly' : 'monthly';
    r.interval = Math.max(1, Number(m[1]));
  });
  take(/毎日/, () => { r.repeat = 'daily'; });
  take(/毎?平日/, () => { r.repeat = 'weekdays'; });
  // 毎週月曜 / 毎週月水金 / 毎週 月・水・金曜  (「毎週 水泳」の「水」は曜日にしない)
  take(new RegExp(`毎週の?\\s*(?:(${WD})曜日?|((?:${WD}[・、,]?){1,6}${WD})(?:曜日?)?(?=\\s|の|に))`), (m) => {
    const days = [...new Set([...(m[1] || m[2]).replace(/[・、,]/g, '')].map((c) => WEEK.indexOf(c)))];
    if (r.repeat !== 'weekly') { r.repeat = 'weekly'; r.interval = 1; }
    r.byDays = days.length > 1 ? days.sort((a, b) => a - b) : [];
    r.date = firstFrom((d) => days.includes(d.getDay()));
  });
  take(/毎月の?(\d{1,2})日/, (m) => { r.repeat = 'monthly'; r.date = nextMonthDay(Number(m[1])); });
  take(/毎年の?(\d{1,2})[/月](\d{1,2})日?/, (m) => {
    r.repeat = 'yearly';
    let dt = new Date(t0.getFullYear(), m[1] - 1, m[2]);
    if (dt < t0) dt = new Date(t0.getFullYear() + 1, m[1] - 1, m[2]);
    r.date = toKey(dt);
  });
  take(/毎週/, () => { r.repeat = 'weekly'; });
  take(/毎月/, () => { r.repeat = 'monthly'; });
  take(/毎年/, () => { r.repeat = 'yearly'; });

  // 相対的な日付
  if (!r.date) {
    const rel = [
      [/明後日|あさって/, 2], [/明日|あした|あす/, 1], [/今日|きょう/, 0],
    ];
    for (const [re, n] of rel) if (take(re, () => { r.date = toKey(addDays(t0, n)); })) break;
  }
  if (!r.date) take(/(\d{1,3})日後/, (m) => { r.date = toKey(addDays(t0, Number(m[1]))); });
  if (!r.date) take(/(\d{1,2})週間後/, (m) => { r.date = toKey(addDays(t0, Number(m[1]) * 7)); });
  if (!r.date) take(/(来月|今月)の?(\d{1,2})日/, (m) => {
    r.date = toKey(new Date(t0.getFullYear(), t0.getMonth() + (m[1] === '来月' ? 1 : 0), Number(m[2])));
  });
  if (!r.date) take(/(再来週|来週|今週)?の?([日月火水木金土])曜日?/, (m) => {
    const idx = WEEK.indexOf(m[2]);
    if (!m[1]) { r.date = nextWeekday(idx); return; }
    const monday = addDays(t0, -((t0.getDay() + 6) % 7));
    const weeks = { 今週: 0, 来週: 1, 再来週: 2 }[m[1]];
    r.date = toKey(addDays(monday, weeks * 7 + ((idx + 6) % 7)));
  });

  // 日付の範囲: 12/27-12/30, 12/27~30, 2026/12/27から12/30まで
  if (!r.date) take(new RegExp(`(?:(\\d{4})[/年])?(\\d{1,2})[/月](\\d{1,2})日?(?:\\([^)]*\\))?${QA_SEP}(?:(\\d{1,2})[/月])?(\\d{1,2})日?(?:\\([^)]*\\))?(?![\\d:時分])(?:まで)?`), (m) => {
    const y = m[1] ? Number(m[1]) : 0;
    r.date = mdKey(y, Number(m[2]), Number(m[3]));
    const sd = fromKey(r.date);
    let ed = new Date(sd.getFullYear(), m[4] ? m[4] - 1 : sd.getMonth(), Number(m[5]));
    if (ed < sd) ed = m[4] ? new Date(ed.getFullYear() + 1, ed.getMonth(), ed.getDate()) : new Date(sd.getFullYear(), sd.getMonth() + 1, Number(m[5]));
    r.endDate = toKey(ed);
  });
  // 27日~30日
  if (!r.date) take(new RegExp(`(\\d{1,2})日${QA_SEP}(\\d{1,2})日(?:まで)?`), (m) => {
    r.date = nextMonthDay(Number(m[1]));
    const sd = fromKey(r.date);
    let ed = new Date(sd.getFullYear(), sd.getMonth(), Number(m[2]));
    if (ed < sd) ed = new Date(sd.getFullYear(), sd.getMonth() + 1, Number(m[2]));
    r.endDate = toKey(ed);
  });
  // 1つの日付: 2026-12-27 / 2026/12/27 / 12/27 / 12月27日
  if (!r.date) take(/(\d{4})[/\-年.](\d{1,2})[/\-月.](\d{1,2})日?(?:\([^)]*\))?/, (m) => { r.date = toKey(new Date(m[1], m[2] - 1, m[3])); });
  if (!r.date) take(/(\d{1,2})[/月](\d{1,2})日?(?:\([^)]*\))?/, (m) => { r.date = mdKey(0, Number(m[1]), Number(m[2])); });
  if (!r.date) take(/(?<![\d/月])(\d{1,2})日(?![間後])/, (m) => { r.date = nextMonthDay(Number(m[1])); });

  // 時刻の範囲: 15:00-16:30 / 15時から17時 / 15-17時
  const timeRange = new RegExp(`${QA_MARK}(\\d{1,2})(?::(\\d{2})|時(?:(\\d{1,2})分|(半))?)?${QA_SEP}${QA_TIME}(?:まで)?`);
  const single = new RegExp(QA_TIME);
  const toMinutes = (mark, h, mm, mm2, half) => qaHour(mark, Number(h), Number(mm || mm2 || 0) + (half ? 30 : 0));
  const gotRange = take(timeRange, (m) => {
    let a = toMinutes(m[1], m[2], m[3], m[4], m[5]);
    let b = toMinutes(m[6] || m[1], m[7], m[8], m[9], m[10]);
    if (b <= a && b + 720 < 1440) b += 720;
    if (b <= a) b = Math.min(a + 60, 23 * 60 + 55);
    r.start = fromMin(a); r.end = fromMin(b);
  });
  if (!gotRange) take(single, (m) => {
    const a = toMinutes(m[1], m[2], m[3], m[4], m[5]);
    r.start = fromMin(a);
    r.end = fromMin(Math.min(a + 60, 23 * 60 + 55));
  });

  const title = s
    .replace(/(^|\s)(に|の|で|から|まで|は|を|、|,)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[、,・\-~]+|[、,・\-~]+$/g, '')
    .trim();
  if (!title) return null;

  r.title = title;
  if (!r.date) r.date = opts.baseDate || tk;
  if (r.allDay === null) r.allDay = !r.start;
  if (r.allDay) { r.start = ''; r.end = ''; }
  return r;
}
