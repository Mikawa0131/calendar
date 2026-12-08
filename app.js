'use strict';

/* =========================================================
 *  保存とユーティリティ
 * ========================================================= */
const STORAGE_KEY = 'calendar.events.v1';
const FIRED_KEY = 'calendar.fired.v1';
const COLORS = ['#3b7ddd', '#2e9e6a', '#d9822b', '#d0453b', '#8e5bd8', '#d64f9a', '#13a3b5', '#6b7076'];
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

const $ = (s) => document.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const toKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const toMin = (t) => { if (!t) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function safeGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function safeSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* 保存できない環境でも動作は続ける */ }
}

/* =========================================================
 *  日本の祝日 (祝日法の規則から計算)
 * ========================================================= */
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

/* =========================================================
 *  状態
 * ========================================================= */
const state = {
  view: safeGet('calendar.view', 'month'),
  cursor: new Date(),
  selected: toKey(new Date()),
  query: '',
  events: safeGet(STORAGE_KEY, []),
  editingId: null,
  editingDate: null,
  color: COLORS[0],
};
const save = () => safeSet(STORAGE_KEY, state.events);

/* 予定がその日に発生するか (繰り返し対応) */
function occursOn(ev, k) {
  if (k < ev.date) return false;
  if (ev.until && k > ev.until) return false;
  if (ev.exdates && ev.exdates.includes(k)) return false;
  const d = fromKey(k), s = fromKey(ev.date);
  switch (ev.repeat) {
    case 'daily': return true;
    case 'weekdays': return d.getDay() >= 1 && d.getDay() <= 5;
    case 'weekly': return d.getDay() === s.getDay();
    case 'monthly': return d.getDate() === s.getDate();
    case 'yearly': return d.getDate() === s.getDate() && d.getMonth() === s.getMonth();
    default: return k === ev.date;
  }
}
function matches(ev) {
  if (!state.query) return true;
  const q = state.query.toLowerCase();
  return ev.title.toLowerCase().includes(q) || (ev.memo || '').toLowerCase().includes(q);
}
function sortEvents(a, b) {
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  return (a.start || '').localeCompare(b.start || '') || a.title.localeCompare(b.title);
}
function eventsOn(k) {
  return state.events.filter((e) => occursOn(e, k) && matches(e)).sort(sortEvents);
}
const timeLabel = (e) => (e.allDay ? '終日' : `${e.start}${e.end ? '–' + e.end : ''}`);

/* =========================================================
 *  描画
 * ========================================================= */
function render() {
  document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  $('#calendar').dataset.view = state.view;
  const c = state.cursor;
  if (state.view === 'month') {
    $('#title').textContent = `${c.getFullYear()}年 ${c.getMonth() + 1}月`;
    renderMonth();
  } else {
    const s = startOfWeek(c), e = addDays(s, 6);
    $('#title').textContent = s.getMonth() === e.getMonth()
      ? `${s.getFullYear()}年 ${s.getMonth() + 1}月 ${s.getDate()}–${e.getDate()}日`
      : `${s.getFullYear()}年 ${s.getMonth() + 1}/${s.getDate()} – ${e.getMonth() + 1}/${e.getDate()}`;
    renderWeek();
  }
  renderSidebar();
}

const startOfWeek = (d) => addDays(d, -d.getDay());

function dayClasses(d, k) {
  const cls = [];
  if (d.getDay() === 0) cls.push('sun');
  if (d.getDay() === 6) cls.push('sat');
  if (holidayName(k)) cls.push('holiday');
  if (k === toKey(new Date())) cls.push('today');
  return cls;
}

function chipHTML(e, k) {
  const draggable = e.repeat === 'none' || !e.repeat ? 'draggable="true"' : '';
  const timed = e.allDay ? '' : ' timed';
  const t = e.allDay ? '' : `<span class="t">${e.start}</span>`;
  return `<div class="chip${timed}" ${draggable} data-id="${e.id}" data-date="${k}" style="background:${e.color};--c:${e.color}" title="${esc(timeLabel(e) + ' ' + e.title)}">${t}${esc(e.title)}</div>`;
}

function renderMonth() {
  const c = state.cursor;
  const first = new Date(c.getFullYear(), c.getMonth(), 1);
  const start = startOfWeek(first);
  const weeks = Math.ceil((first.getDay() + new Date(c.getFullYear(), c.getMonth() + 1, 0).getDate()) / 7);
  const maxChips = window.innerWidth < 640 ? 3 : window.innerWidth < 860 ? 2 : 3;

  let html = '<div class="weekdays">' + WEEK.map((w, i) => `<div class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</div>`).join('') + '</div>';
  html += `<div class="month" style="--weeks:${weeks}">`;
  for (let i = 0; i < weeks * 7; i++) {
    const d = addDays(start, i), k = toKey(d);
    const cls = ['cell', ...dayClasses(d, k)];
    if (d.getMonth() !== c.getMonth()) cls.push('other');
    if (k === state.selected) cls.push('selected');
    const evs = eventsOn(k);
    const hn = holidayName(k);
    html += `<div class="${cls.join(' ')}" data-date="${k}">
      <div class="cell-head"><span class="num">${d.getDate()}</span>${hn ? `<span class="hname">${hn}</span>` : ''}</div>
      ${evs.slice(0, maxChips).map((e) => chipHTML(e, k)).join('')}
      ${evs.length > maxChips ? `<div class="more">+${evs.length - maxChips}件</div>` : ''}
    </div>`;
  }
  html += '</div>';
  $('#calendar').innerHTML = html;
}

/* 重なる予定を横に並べるためのレーン割り当て */
function layoutDay(evs) {
  const items = evs.map((e) => {
    const s = toMin(e.start);
    let en = e.end ? toMin(e.end) : s + 60;
    if (en <= s) en = Math.min(s + 30, 24 * 60);
    return { e, s, en, lane: 0, lanes: 1 };
  }).sort((a, b) => a.s - b.s || b.en - a.en);
  let cluster = [], clusterEnd = -1;
  const flush = () => { const n = Math.max(...cluster.map((x) => x.lane)) + 1; cluster.forEach((x) => (x.lanes = n)); };
  for (const it of items) {
    if (it.s >= clusterEnd && cluster.length) { flush(); cluster = []; }
    const used = new Set(cluster.filter((x) => x.en > it.s).map((x) => x.lane));
    while (used.has(it.lane)) it.lane++;
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.en);
  }
  if (cluster.length) flush();
  return items;
}

function renderWeek() {
  const s = startOfWeek(state.cursor);
  const days = [...Array(7)].map((_, i) => addDays(s, i));
  const todayK = toKey(new Date());
  let html = '<div class="week"><div class="wh" style="cursor:default"></div>';
  for (const d of days) {
    const k = toKey(d), hn = holidayName(k);
    html += `<div class="wh ${dayClasses(d, k).join(' ')}" data-date="${k}"><div class="w">${WEEK[d.getDay()]}</div><div class="d">${d.getDate()}</div>${hn ? `<span class="hname">${hn}</span>` : ''}</div>`;
  }
  html += '<div class="allday-label">終日</div>';
  for (const d of days) {
    const k = toKey(d);
    html += `<div class="allday" data-date="${k}">${eventsOn(k).filter((e) => e.allDay).map((e) => chipHTML(e, k)).join('')}</div>`;
  }
  html += '<div class="hours">' + [...Array(24)].map((_, h) => `<div class="hour-label">${h === 0 ? '' : h + ':00'}</div>`).join('') + '</div>';
  for (const d of days) {
    const k = toKey(d);
    const items = layoutDay(eventsOn(k).filter((e) => !e.allDay));
    html += `<div class="day-col${k === todayK ? ' today' : ''}" data-date="${k}">`;
    for (const it of items) {
      const top = (it.s / 60) * 48, h = Math.max(((it.en - it.s) / 60) * 48 - 2, 18);
      const w = 100 / it.lanes;
      html += `<div class="ev" data-id="${it.e.id}" data-date="${k}" style="top:${top}px;height:${h}px;left:calc(${w * it.lane}% + 2px);width:calc(${w}% - 4px);background:${it.e.color}">
        <div class="t">${timeLabel(it.e)}</div><div>${esc(it.e.title)}</div></div>`;
    }
    if (k === todayK) {
      const n = new Date();
      html += `<div class="now-line" style="top:${((n.getHours() * 60 + n.getMinutes()) / 60) * 48}px"></div>`;
    }
    html += '</div>';
  }
  html += '</div>';
  const cal = $('#calendar');
  const keepScroll = cal.dataset.scrolled === '1';
  cal.innerHTML = html;
  if (!keepScroll) { cal.scrollTop = 7.5 * 48; cal.dataset.scrolled = '1'; }
}

function itemHTML(e, k, showDate) {
  const d = fromKey(k);
  const dateTxt = showDate ? `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]}) ` : '';
  const rep = e.repeat && e.repeat !== 'none' ? ' ・🔁' : '';
  return `<li class="item" data-id="${e.id}" data-date="${k}"><span class="bar" style="background:${e.color}"></span>
    <div><div class="name">${esc(e.title)}</div><div class="meta">${dateTxt}${timeLabel(e)}${rep}${e.memo ? ' ・' + esc(e.memo.split('\n')[0].slice(0, 40)) : ''}</div></div></li>`;
}

function renderSidebar() {
  const k = state.selected, d = fromKey(k);
  const evs = eventsOn(k);
  const hn = holidayName(k);
  $('#side-day').innerHTML = `<section>
    <div class="day-title">${d.getMonth() + 1}月${d.getDate()}日 (${WEEK[d.getDay()]})</div>
    ${hn ? `<div class="day-sub">${hn}</div>` : '<div style="height:8px"></div>'}
    <ul class="list">${evs.length ? evs.map((e) => itemHTML(e, k, false)).join('') : '<li class="empty">予定はありません</li>'}</ul>
    <button class="add-link" data-add="${k}">＋ この日に予定を追加</button>
  </section>`;

  // 検索中は検索結果、それ以外は今後14日間
  let title, rows = [];
  const today = new Date();
  if (state.query) {
    title = `「${esc(state.query)}」の検索結果`;
    for (let i = -365; i <= 365 && rows.length < 50; i++) {
      const dk = toKey(addDays(today, i));
      for (const e of eventsOn(dk)) { rows.push([e, dk]); if (e.repeat && e.repeat !== 'none') break; }
    }
    // 繰り返しは最初の1件だけ表示
    const seen = new Set();
    rows = rows.filter(([e]) => (e.repeat && e.repeat !== 'none' ? !seen.has(e.id) && seen.add(e.id) : true));
  } else {
    title = '今後の予定 (2週間)';
    for (let i = 0; i < 14; i++) {
      const dk = toKey(addDays(today, i));
      eventsOn(dk).forEach((e) => rows.push([e, dk]));
    }
  }
  $('#side-upcoming').innerHTML = `<section><h3>${title}</h3><ul class="list">${
    rows.length ? rows.slice(0, 50).map(([e, dk]) => itemHTML(e, dk, true)).join('') : '<li class="empty">該当する予定はありません</li>'
  }</ul></section>`;
}

/* =========================================================
 *  予定の編集ダイアログ
 * ========================================================= */
function renderColors() {
  $('#f-colors').innerHTML = COLORS.map((c) =>
    `<button type="button" class="swatch${c === state.color ? ' on' : ''}" data-color="${c}" style="background:${c}" aria-label="色 ${c}"></button>`).join('');
}
function syncFormVisibility() {
  $('#time-row').style.display = $('#f-allday').checked ? 'none' : '';
  $('#until-row').style.display = $('#f-repeat').value === 'none' ? 'none' : '';
}

function openEditor({ id = null, date = state.selected, start = null } = {}) {
  const ev = id ? state.events.find((e) => e.id === id) : null;
  state.editingId = id;
  state.editingDate = date;
  $('#dlg-title').textContent = ev ? '予定を編集' : '予定を追加';
  $('#btn-delete').style.display = ev ? '' : 'none';
  if (ev) {
    $('#f-title').value = ev.title;
    $('#f-date').value = ev.date;
    $('#f-allday').checked = !!ev.allDay;
    $('#f-start').value = ev.start || '09:00';
    $('#f-end').value = ev.end || '10:00';
    $('#f-repeat').value = ev.repeat || 'none';
    $('#f-until').value = ev.until || '';
    $('#f-remind').value = ev.remind ?? '';
    $('#f-memo').value = ev.memo || '';
    state.color = ev.color;
  } else {
    const h = start ?? Math.min(new Date().getHours() + 1, 23);
    $('#f-title').value = '';
    $('#f-date').value = date;
    $('#f-allday').checked = false;
    $('#f-start').value = `${pad(h)}:00`;
    $('#f-end').value = h >= 23 ? '23:55' : `${pad(h + 1)}:00`;
    $('#f-repeat').value = 'none';
    $('#f-until').value = '';
    $('#f-remind').value = '';
    $('#f-memo').value = '';
    state.color = COLORS[0];
  }
  renderColors();
  syncFormVisibility();
  $('#dlg').showModal();
  $('#f-title').focus();
}

function submitForm() {
  const title = $('#f-title').value.trim();
  if (!title) return;
  const allDay = $('#f-allday').checked;
  let start = $('#f-start').value, end = $('#f-end').value;
  if (!allDay && end && start && end < start) [start, end] = [end, start];
  const data = {
    title,
    date: $('#f-date').value,
    allDay,
    start: allDay ? '' : start,
    end: allDay ? '' : end,
    repeat: $('#f-repeat').value,
    until: $('#f-repeat').value === 'none' ? '' : $('#f-until').value,
    remind: $('#f-remind').value,
    memo: $('#f-memo').value.trim(),
    color: state.color,
  };
  if (state.editingId) {
    const ev = state.events.find((e) => e.id === state.editingId);
    Object.assign(ev, data);
  } else {
    state.events.push({ id: uid(), exdates: [], ...data });
  }
  save();
  state.selected = data.date;
  $('#dlg').close();
  render();
  toast(state.editingId ? '予定を更新しました' : '予定を追加しました');
}

function deleteCurrent() {
  const ev = state.events.find((e) => e.id === state.editingId);
  if (!ev) return;
  const snapshot = JSON.parse(JSON.stringify(state.events));
  const repeating = ev.repeat && ev.repeat !== 'none';
  if (repeating) {
    const onlyThis = confirm(`繰り返しの予定です。\n\nOK → ${state.editingDate} の分だけ削除\nキャンセル → すべての繰り返しを削除`);
    if (onlyThis) { ev.exdates = [...(ev.exdates || []), state.editingDate]; }
    else state.events = state.events.filter((e) => e.id !== ev.id);
  } else {
    state.events = state.events.filter((e) => e.id !== ev.id);
  }
  save();
  $('#dlg').close();
  render();
  toast('予定を削除しました', () => { state.events = snapshot; save(); render(); });
}

/* =========================================================
 *  トースト
 * ========================================================= */
let toastTimer;
function toast(msg, undo) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button>元に戻す</button>' : ''}`;
  t.hidden = false;
  if (undo) t.querySelector('button').onclick = () => { undo(); t.hidden = true; };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 5000);
}

/* =========================================================
 *  ナビゲーション
 * ========================================================= */
function move(dir) {
  const c = state.cursor;
  state.cursor = state.view === 'month'
    ? new Date(c.getFullYear(), c.getMonth() + dir, 1)
    : addDays(c, dir * 7);
  render();
}
function goToday() {
  state.cursor = new Date();
  state.selected = toKey(new Date());
  $('#calendar').dataset.scrolled = '';
  render();
}
function setView(v) {
  state.view = v;
  safeSet('calendar.view', v);
  state.cursor = fromKey(state.selected);
  $('#calendar').dataset.scrolled = '';
  render();
}

/* =========================================================
 *  イベント処理
 * ========================================================= */
$('#btn-prev').onclick = () => move(-1);
$('#btn-next').onclick = () => move(1);
$('#btn-today').onclick = goToday;
$('#btn-new').onclick = () => openEditor();
$('#fab').onclick = () => openEditor();

// スワイプで前後に移動 (スマホ)
let touch = null;
$('#calendar').addEventListener('touchstart', (e) => {
  if (e.touches.length === 1) touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
}, { passive: true });
$('#calendar').addEventListener('touchend', (e) => {
  if (!touch) return;
  const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
  const quick = Date.now() - touch.t < 600;
  touch = null;
  if (quick && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1);
}, { passive: true });
document.querySelectorAll('.seg-btn').forEach((b) => (b.onclick = () => setView(b.dataset.view)));
$('#search').addEventListener('input', (e) => { state.query = e.target.value.trim(); render(); });

$('#calendar').addEventListener('click', (e) => {
  const evEl = e.target.closest('[data-id]');
  if (evEl) { state.selected = evEl.dataset.date; openEditor({ id: evEl.dataset.id, date: evEl.dataset.date }); return; }
  const col = e.target.closest('.day-col');
  if (col) {
    const rect = col.getBoundingClientRect();
    const hour = Math.floor((e.clientY - rect.top) / 48);
    state.selected = col.dataset.date;
    openEditor({ date: col.dataset.date, start: Math.max(0, Math.min(23, hour)) });
    return;
  }
  const cell = e.target.closest('[data-date]');
  if (cell) {
    state.selected = cell.dataset.date;
    const d = fromKey(cell.dataset.date);
    if (state.view === 'month' && d.getMonth() !== state.cursor.getMonth()) state.cursor = new Date(d.getFullYear(), d.getMonth(), 1);
    render();
  }
});
$('#calendar').addEventListener('dblclick', (e) => {
  if (e.target.closest('[data-id]') || e.target.closest('.day-col')) return;
  const cell = e.target.closest('.cell, .allday');
  if (cell) {
    openEditor({ date: cell.dataset.date });
    if (cell.classList.contains('allday')) { $('#f-allday').checked = true; syncFormVisibility(); }
  }
});

// ドラッグ&ドロップで日付を移動
$('#calendar').addEventListener('dragstart', (e) => {
  const chip = e.target.closest('.chip');
  if (chip) e.dataTransfer.setData('text/plain', chip.dataset.id);
});
$('#calendar').addEventListener('dragover', (e) => {
  const cell = e.target.closest('.cell, .allday');
  if (!cell) return;
  e.preventDefault();
  document.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop'));
  cell.classList.add('drop');
});
$('#calendar').addEventListener('drop', (e) => {
  const cell = e.target.closest('.cell, .allday');
  const id = e.dataTransfer.getData('text/plain');
  const ev = state.events.find((x) => x.id === id);
  if (!cell || !ev) return;
  e.preventDefault();
  const before = ev.date;
  ev.date = cell.dataset.date;
  state.selected = ev.date;
  save();
  render();
  toast('予定を移動しました', () => { ev.date = before; save(); render(); });
});
$('#calendar').addEventListener('dragend', () => document.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop')));

document.querySelector('.sidebar').addEventListener('click', (e) => {
  const add = e.target.closest('[data-add]');
  if (add) return openEditor({ date: add.dataset.add });
  const item = e.target.closest('.item');
  if (item) {
    state.selected = item.dataset.date;
    state.cursor = fromKey(item.dataset.date);
    render();
    openEditor({ id: item.dataset.id, date: item.dataset.date });
  }
});

$('#form').addEventListener('submit', (e) => { e.preventDefault(); submitForm(); });
$('#btn-cancel').onclick = () => $('#dlg').close();
$('#btn-delete').onclick = deleteCurrent;
$('#f-allday').onchange = syncFormVisibility;
$('#f-repeat').onchange = syncFormVisibility;
$('#f-colors').addEventListener('click', (e) => {
  const sw = e.target.closest('.swatch');
  if (sw) { state.color = sw.dataset.color; renderColors(); }
});

// メニュー
$('#btn-menu').onclick = (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; };
document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) $('#menu').hidden = true; });
$('#btn-export').onclick = () => {
  const blob = new Blob([JSON.stringify(state.events, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `calendar-${toKey(new Date())}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  $('#menu').hidden = true;
};
$('#file-import').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data)) throw new Error('形式が正しくありません');
    const ids = new Set(state.events.map((x) => x.id));
    const added = data.filter((x) => x && x.title && x.date && !ids.has(x.id)).map((x) => ({ id: x.id || uid(), exdates: [], color: COLORS[0], repeat: 'none', ...x }));
    state.events.push(...added);
    save();
    render();
    toast(`${added.length}件の予定を読み込みました`);
  } catch (err) {
    toast('読み込みに失敗しました: ' + err.message);
  }
  e.target.value = '';
  $('#menu').hidden = true;
};
// ホーム画面に追加 (PWA)
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
$('#btn-install').onclick = async () => {
  $('#menu').hidden = true;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone) return toast('すでにアプリとして開いています');
  if (installPrompt) {
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    return;
  }
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  toast(ios ? 'Safariの共有ボタン → 「ホーム画面に追加」を選んでください' : 'ブラウザのメニュー → 「ホーム画面に追加」または「アプリをインストール」を選んでください');
};
$('#btn-help').onclick =() => { $('#menu').hidden = true; $('#dlg-help').showModal(); };
$('#btn-notify').onclick = async () => {
  $('#menu').hidden = true;
  if (!('Notification' in window)) return toast('このブラウザは通知に対応していません');
  const p = await Notification.requestPermission();
  toast(p === 'granted' ? '通知を有効にしました' : '通知は許可されませんでした (画面内で通知します)');
};

// キーボードショートカット
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (e.target.matches('input, textarea, select')) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'arrowleft') move(-1);
  else if (k === 'arrowright') move(1);
  else if (k === 't') goToday();
  else if (k === 'm') setView('month');
  else if (k === 'w') setView('week');
  else if (k === 'n') { e.preventDefault(); openEditor(); }
  else if (k === '/') { e.preventDefault(); $('#search').focus(); }
  else return;
});

/* =========================================================
 *  リマインダー (ページを開いている間だけ動作)
 * ========================================================= */
function checkReminders() {
  const now = new Date();
  const fired = safeGet(FIRED_KEY, {});
  for (const off of [0, 1]) {
    const day = addDays(now, off), k = toKey(day);
    for (const e of state.events) {
      if (e.remind === '' || e.remind == null || !occursOn(e, k)) continue;
      const startMin = e.allDay ? 9 * 60 : toMin(e.start);
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, startMin - Number(e.remind));
      const tag = `${e.id}@${k}`;
      if (fired[tag] || now < at || now - at > 10 * 60 * 1000) continue;
      fired[tag] = 1;
      const body = `${k} ${timeLabel(e)}`;
      if ('Notification' in window && Notification.permission === 'granted') new Notification(e.title, { body });
      else toast(`🔔 ${e.title} (${body})`);
    }
  }
  safeSet(FIRED_KEY, fired);
}

/* =========================================================
 *  起動
 * ========================================================= */
if (!state.events.length && safeGet('calendar.seeded', false) === false) {
  // 初回だけ使い方のサンプルを入れる
  const t = toKey(new Date());
  state.events.push(
    { id: uid(), title: 'カレンダーへようこそ！クリックで編集できます', date: t, allDay: true, start: '', end: '', repeat: 'none', until: '', remind: '', memo: '予定はブラウザに自動保存されます。ドラッグで別の日へ移動もできます。', color: COLORS[1], exdates: [] },
  );
  safeSet('calendar.seeded', true);
  save();
}
render();
checkReminders();
setInterval(checkReminders, 30 * 1000);
setInterval(() => { if (state.view === 'week') renderWeek(); }, 60 * 1000);
// オフラインでも開けるようにする (https か localhost のときだけ有効)
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
// アプリに戻ってきたら「今日」の表示を更新
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 150); });
