'use strict';
/*
 * 六曜と二十四節気 (util.js の後に読み込む)
 * 旧暦は天文計算 (太陽の位置と新月の時刻) で求める。日本時間で日付を決める。
 * 計算の誤差は数分程度なので、新月や節気が真夜中ちょうど付近のときに限り 1 日ずれることがある。
 */
const LUNAR = (() => {
  const RAD = Math.PI / 180;
  const sin = (deg) => Math.sin(deg * RAD);
  const norm = (x) => ((x % 360) + 360) % 360;
  const SYNODIC = 29.530588861;

  // 'YYYY-MM-DD' ⇔ ユリウス通日の日番号
  const keyToJdn = (k) => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000 + 2440588; };
  const jdnToKey = (n) => {
    const t = new Date((n - 2440588) * 86400000);
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  };
  // 力学時と世界時の差 (秒 → 日)
  const deltaT = (jd) => { const t = (jd - 2451545) / 365.25; return (62.92 + 0.32217 * t + 0.005589 * t * t) / 86400; };
  const jstDay = (jde) => Math.floor(jde - deltaT(jde) + 9 / 24 + 0.5);
  const dayStartJde = (n) => n - 0.5 - 9 / 24 + deltaT(n);

  // 太陽の視黄経 (度)
  function sunLon(jde) {
    const T = (jde - 2451545) / 36525;
    const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
    const M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
    const C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * sin(M) + (0.019993 - 0.000101 * T) * sin(2 * M) + 0.000289 * sin(3 * M);
    return norm(L0 + C - 0.00569 - 0.00478 * sin(125.04 - 1934.136 * T));
  }
  // 太陽が黄経 target になる時刻 (approx の近く)
  function termJde(target, approx) {
    let j = approx;
    for (let i = 0; i < 10; i++) {
      let d = norm(target - sunLon(j));
      if (d > 180) d -= 360;
      j += d / 0.98564736;
      if (Math.abs(d) < 1e-7) break;
    }
    return j;
  }
  // jde より後で、最初に黄経が step の倍数になる時刻
  function nextTerm(jde, step) {
    const lon = sunLon(jde);
    const target = norm((Math.floor(lon / step) + 1) * step);
    return termJde(target, jde + norm(target - lon) / 0.98564736);
  }

  // k 番目の新月の時刻 (Meeus『天体計算』49章)
  function newMoon(k) {
    const T = k / 1236.85, T2 = T * T, T3 = T2 * T, T4 = T3 * T;
    let jde = 2451550.09766 + SYNODIC * k + 0.00015437 * T2 - 0.00000015 * T3 + 0.00000000073 * T4;
    const E = 1 - 0.002516 * T - 0.0000074 * T2;
    const M = 2.5534 + 29.1053567 * k - 0.0000014 * T2 - 0.00000011 * T3;
    const Mp = 201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T4;
    const F = 160.7108 + 390.67050284 * k - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T4;
    const Om = 124.7746 - 1.56375588 * k + 0.0020672 * T2 + 0.00000215 * T3;
    jde += -0.4072 * sin(Mp) + 0.17241 * E * sin(M) + 0.01608 * sin(2 * Mp) + 0.01039 * sin(2 * F)
      + 0.00739 * E * sin(Mp - M) - 0.00514 * E * sin(Mp + M) + 0.00208 * E * E * sin(2 * M)
      - 0.00111 * sin(Mp - 2 * F) - 0.00057 * sin(Mp + 2 * F) + 0.00056 * E * sin(2 * Mp + M)
      - 0.00042 * sin(3 * Mp) + 0.00042 * E * sin(M + 2 * F) + 0.00038 * E * sin(M - 2 * F)
      - 0.00024 * E * sin(2 * Mp - M) - 0.00017 * sin(Om) - 0.00007 * sin(Mp + 2 * M)
      + 0.00004 * sin(2 * Mp - 2 * F) + 0.00004 * sin(3 * M) + 0.00003 * sin(Mp + M - 2 * F)
      + 0.00003 * sin(2 * Mp + 2 * F) - 0.00003 * sin(Mp + M + 2 * F) + 0.00003 * sin(Mp - M + 2 * F)
      - 0.00002 * sin(Mp - M - 2 * F) - 0.00002 * sin(3 * Mp + M) + 0.00002 * sin(4 * Mp);
    const A = [
      [299.77 + 0.107408 * k - 0.009173 * T2, 0.000325], [251.88 + 0.016321 * k, 0.000165],
      [251.83 + 26.651886 * k, 0.000164], [349.42 + 36.412478 * k, 0.000126], [84.66 + 18.206239 * k, 0.00011],
      [141.74 + 53.303771 * k, 0.000062], [207.14 + 2.453732 * k, 0.00006], [154.84 + 7.30686 * k, 0.000056],
      [34.52 + 27.261239 * k, 0.000047], [207.19 + 0.121824 * k, 0.000042], [291.34 + 1.844379 * k, 0.00004],
      [161.72 + 24.198154 * k, 0.000037], [239.56 + 25.513099 * k, 0.000035], [331.55 + 3.592518 * k, 0.000023],
    ];
    for (const [a, c] of A) jde += c * sin(a);
    return jde;
  }
  const nmCache = new Map();
  const nmDay = (k) => { if (!nmCache.has(k)) nmCache.set(k, jstDay(newMoon(k))); return nmCache.get(k); };
  function newMoonOnOrBefore(n) {
    let k = Math.floor((n - 2451550.1) / SYNODIC) + 2;
    while (nmDay(k) > n) k--;
    return k;
  }
  // 冬至の日 (日番号)
  const winterSolstice = (y) => jstDay(termJde(270, keyToJdn(`${y}-12-21`)));
  // 期間 [start, end) に中気 (黄経が 30 度の倍数になる日) があるか
  const hasPrincipalTerm = (start, end) => jstDay(nextTerm(dayStartJde(start) - 1e-6, 30)) < end;

  // 冬至を含む月 (11月) から次の11月の前までの月の並び。13か月ある年は最初の「中気のない月」が閏月
  const suiCache = new Map();
  function sui(y) {
    if (suiCache.has(y)) return suiCache.get(y);
    const k1 = newMoonOnOrBefore(winterSolstice(y - 1)), k2 = newMoonOnOrBefore(winterSolstice(y));
    let leapDone = k2 - k1 !== 13;
    let num = 11;
    const months = [];
    for (let k = k1; k < k2; k++) {
      const start = nmDay(k);
      let leap = false;
      if (k !== k1) {
        if (!leapDone && !hasPrincipalTerm(start, nmDay(k + 1))) { leap = true; leapDone = true; } else num = (num % 12) + 1;
      }
      months.push({ start, num, leap });
    }
    const r = { months, end: nmDay(k2) };
    suiCache.set(y, r);
    return r;
  }

  /* 旧暦の日付 { month, day, leap } */
  function lunarDate(k) {
    const n = keyToJdn(k);
    let s = sui(Number(k.slice(0, 4)));
    if (n >= s.end) s = sui(Number(k.slice(0, 4)) + 1);
    let m = s.months[0];
    for (const x of s.months) if (x.start <= n) m = x;
    return { month: m.num, day: n - m.start + 1, leap: m.leap };
  }

  const ROKUYO = ['大安', '赤口', '先勝', '友引', '先負', '仏滅'];
  const rkCache = new Map();
  function rokuyo(k) {
    if (!rkCache.has(k)) { const l = lunarDate(k); rkCache.set(k, ROKUYO[(l.month + l.day) % 6]); }
    return rkCache.get(k);
  }

  const SEKKI = ['小寒', '大寒', '立春', '雨水', '啓蟄', '春分', '清明', '穀雨', '立夏', '小満', '芒種', '夏至',
    '小暑', '大暑', '立秋', '処暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'];
  const skCache = new Map();
  function sekkiOfYear(y) {
    if (skCache.has(y)) return skCache.get(y);
    const map = new Map();
    const base = keyToJdn(`${y}-01-05`);
    SEKKI.forEach((name, i) => map.set(jdnToKey(jstDay(termJde(norm(285 + 15 * i), base + i * 15.22))), name));
    skCache.set(y, map);
    return map;
  }
  const sekki = (k) => sekkiOfYear(Number(k.slice(0, 4))).get(k) || '';

  return { rokuyo, sekki, lunarDate };
})();
