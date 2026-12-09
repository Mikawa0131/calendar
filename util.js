'use strict';
/* 共通の小さな道具 (日付・文字列・保存) */

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const pad = (n) => String(n).padStart(2, '0');
const toKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addDaysKey = (k, n) => toKey(addDays(fromKey(k), n));
const daysBetween = (a, b) => Math.round((fromKey(b) - fromKey(a)) / 86400000);
// 週の始まり (0 = 日曜, 1 = 月曜) — 設定で切り替える
let WEEK_START = 0;
const setWeekStart = (n) => { WEEK_START = n === 1 ? 1 : 0; };
const startOfWeek = (d) => addDays(d, -((d.getDay() - WEEK_START + 7) % 7));
const weekOrder = () => [0, 1, 2, 3, 4, 5, 6].map((i) => (i + WEEK_START) % 7);
const todayKey = () => toKey(new Date());
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const toMin = (t) => { if (!t) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fromMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtMD = (k) => { const d = fromKey(k); return `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`; };

function safeGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function safeSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* 保存できない環境でも動作は続ける */ }
}
function download(filename, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
