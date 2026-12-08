'use strict';
/* 日本の祝日 (祝日法の規則から計算) */

const holidayCache = new Map();

function nthMonday(y, m, n) {
  const first = new Date(y, m, 1).getDay();
  return 1 + ((8 - first) % 7) + (n - 1) * 7;
}

function holidaysOf(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const h = new Map();
  const set = (m, d, name) => h.set(toKey(new Date(y, m - 1, d)), name);
  const shunbun = Math.floor(20.8431 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  const shubun = Math.floor(23.2488 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  set(1, 1, '元日');
  set(1, nthMonday(y, 0, 2), '成人の日');
  set(2, 11, '建国記念の日');
  if (y >= 2020) set(2, 23, '天皇誕生日');
  set(3, shunbun, '春分の日');
  set(4, 29, '昭和の日');
  set(5, 3, '憲法記念日');
  set(5, 4, 'みどりの日');
  set(5, 5, 'こどもの日');
  set(7, nthMonday(y, 6, 3), '海の日');
  set(8, 11, '山の日');
  set(9, nthMonday(y, 8, 3), '敬老の日');
  set(9, shubun, '秋分の日');
  set(10, nthMonday(y, 9, 2), 'スポーツの日');
  set(11, 3, '文化の日');
  set(11, 23, '勤労感謝の日');

  // 国民の休日 (祝日に挟まれた平日)
  for (const k of [...h.keys()]) {
    const next = addDays(fromKey(k), 1);
    const after = addDays(fromKey(k), 2);
    if (!h.has(toKey(next)) && h.has(toKey(after)) && next.getDay() !== 0) h.set(toKey(next), '国民の休日');
  }
  // 振替休日 (日曜の祝日の後の最初の平日)
  for (const k of [...h.keys()].sort()) {
    const d = fromKey(k);
    if (d.getDay() === 0) {
      let n = addDays(d, 1);
      while (h.has(toKey(n))) n = addDays(n, 1);
      h.set(toKey(n), '振替休日');
    }
  }
  holidayCache.set(y, h);
  return h;
}

const holidayName = (k) => holidaysOf(Number(k.slice(0, 4))).get(k);
