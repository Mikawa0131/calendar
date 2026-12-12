'use strict';
/* カレンダー本体 — util.js / holidays.js / lunar.js / recur.js / quickadd.js / ics.js を先に読み込むこと */

/* =========================================================
 *  データと状態
 * ========================================================= */
const KEYS = {
  events: 'calendar.events.v1', todos: 'calendar.todos.v1', templates: 'calendar.templates.v1',
  cats: 'calendar.categories.v1', fired: 'calendar.fired.v1', view: 'calendar.view', settings: 'calendar.settings.v1',
};
const DEFAULT_CATS = [
  { id: 'work', name: '仕事', color: '#3b7ddd', visible: true },
  { id: 'private', name: 'プライベート', color: '#2e9e6a', visible: true },
  { id: 'family', name: '家族', color: '#d9822b', visible: true },
  { id: 'important', name: '大事', color: '#d0453b', visible: true },
  { id: 'hobby', name: '趣味', color: '#8e5bd8', visible: true },
  { id: 'other', name: 'その他', color: '#6b7076', visible: true },
];
const DEFAULT_SETTINGS = { weekStart: 0, fontSize: 'normal', colors: 'solid', rokuyo: false, sekki: false };
const VIEWS = ['month', 'week', 'day', 'list', 'year'];
const FONT_SCALE = { small: 0.9, normal: 1, large: 1.15 };
const NO_REPEAT = { repeat: 'none', until: '', interval: 1, byDays: [], monthMode: 'date' };

const state = {
  view: safeGet(KEYS.view, 'month'),
  cursor: new Date(),
  selected: todayKey(),
  miniCursor: null,
  query: '',
  events: safeGet(KEYS.events, []),
  todos: safeGet(KEYS.todos, []),
  templates: safeGet(KEYS.templates, []),
  cats: safeGet(KEYS.cats, null) || DEFAULT_CATS.map((c) => ({ ...c })),
  settings: { ...DEFAULT_SETTINGS, ...safeGet(KEYS.settings, {}) },
  edit: null,
};
if (!VIEWS.includes(state.view)) state.view = 'month';

// 古いデータ (色だけでカテゴリなし・新しい項目なし) を変換
for (const e of state.events) {
  if (!e.category) {
    const c = state.cats.find((c) => c.color.toLowerCase() === String(e.color || '').toLowerCase());
    e.category = c ? c.id : (state.cats.find((c) => c.id === 'other') || state.cats[0]).id;
  }
  e.exdates ||= [];
  e.repeat ||= 'none';
  e.endDate ||= '';
  e.interval ||= 1;
  e.byDays ||= [];
  e.monthMode ||= 'date';
  e.location ||= '';
}

function saveAll() {
  safeSet(KEYS.events, state.events);
  safeSet(KEYS.todos, state.todos);
  safeSet(KEYS.templates, state.templates);
  safeSet(KEYS.cats, state.cats);
}
/* 変更を加えて保存・再描画し、「元に戻す」付きのお知らせを出す */
function mutate(msg, fn, undoable = true) {
  const snap = JSON.stringify({ events: state.events, todos: state.todos, templates: state.templates, cats: state.cats });
  fn();
  saveAll();
  render();
  if (msg) toast(msg, undoable ? () => { Object.assign(state, JSON.parse(snap)); saveAll(); render(); } : null);
}

const catById = (id) => state.cats.find((c) => c.id === id);
const defaultCat = () => state.cats[0]?.id || 'other';
const colorOf = (e) => catById(e.category)?.color || e.color || '#6b7076';
const isRepeating = (e) => e.repeat && e.repeat !== 'none';
const spanOf = (e) => (e.endDate && e.endDate > e.date ? daysBetween(e.date, e.endDate) : 0);
const fmtYMD = (k) => k.replace(/-0?/g, '/');
const mapURL = (q) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
function isMobile() { return window.innerWidth <= 640; }

/* その日を含む回の開始日 (含まなければ null) */
function occStart(ev, k) {
  if (!isRepeating(ev)) return k >= ev.date && k <= (ev.endDate || ev.date) ? ev.date : null;
  const span = spanOf(ev);
  for (let i = 0; i <= span; i++) {
    const s = i ? addDaysKey(k, -i) : k;
    if (startsOn(ev, s)) return s;
  }
  return null;
}
/* 期間 [from, to] に重なる回の開始日一覧 */
function occurrencesIn(ev, from, to) {
  const span = spanOf(ev);
  if (!isRepeating(ev)) return ev.date <= to && addDaysKey(ev.date, span) >= from ? [ev.date] : [];
  const out = [];
  for (let d = fromKey(addDaysKey(from, -span)), end = fromKey(to); d <= end; d = addDays(d, 1)) {
    const k = toKey(d);
    if (startsOn(ev, k)) out.push(k);
  }
  return out;
}
function matches(ev) {
  if (!state.query) return true;
  const q = state.query.toLowerCase();
  return [ev.title, ev.memo, ev.location, catById(ev.category)?.name].some((x) => (x || '').toLowerCase().includes(q));
}
const isVisible = (e) => catById(e.category)?.visible !== false && matches(e);
function sortEvents(a, b) {
  const sa = spanOf(a) > 0, sb = spanOf(b) > 0;
  if (sa !== sb) return sa ? -1 : 1;
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  return (a.start || '').localeCompare(b.start || '') || a.title.localeCompare(b.title);
}
const eventsOn = (k) => state.events.filter((e) => isVisible(e) && occStart(e, k)).sort(sortEvents);
const timeLabel = (e) => (e.allDay ? '終日' : `${e.start}${e.end ? '–' + e.end : ''}`);
function whenLabel(e, occ) {
  const span = spanOf(e);
  if (!span) return timeLabel(e);
  const last = addDaysKey(occ, span);
  return e.allDay ? `${fmtMD(occ)}〜${fmtMD(last)}` : `${fmtMD(occ)} ${e.start}〜${fmtMD(last)} ${e.end}`;
}
function nextOccurrence(ev, fromK) {
  if (!isRepeating(ev)) return ev.date >= fromK ? ev.date : null;
  for (let d = fromKey(fromK > ev.date ? fromK : ev.date), i = 0; i < 800; i++, d = addDays(d, 1)) {
    const k = toKey(d);
    if (ev.until && k > ev.until) return null;
    if (startsOn(ev, k)) return k;
  }
  return null;
}

/* =========================================================
 *  表示の設定
 * ========================================================= */
function applySettings() {
  const s = state.settings;
  setWeekStart(Number(s.weekStart));
  document.body.classList.toggle('fs-small', s.fontSize === 'small');
  document.body.classList.toggle('fs-large', s.fontSize === 'large');
  document.body.classList.toggle('soft-colors', s.colors === 'soft');
}
const fontScale = () => FONT_SCALE[state.settings.fontSize] || 1;
/* 六曜と二十四節気 (設定で表示するときだけ) */
const dayNotes = (k) => ({
  rk: state.settings.rokuyo ? LUNAR.rokuyo(k) : '',
  sk: state.settings.sekki ? LUNAR.sekki(k) : '',
});
function openSettings() {
  const s = state.settings;
  $('#s-weekstart').value = String(s.weekStart);
  $('#s-fontsize').value = s.fontSize;
  $('#s-colors').value = s.colors;
  $('#s-rokuyo').checked = !!s.rokuyo;
  $('#s-sekki').checked = !!s.sekki;
  $('#dlg-settings').showModal();
}
function saveSettings() {
  state.settings = {
    weekStart: Number($('#s-weekstart').value), fontSize: $('#s-fontsize').value, colors: $('#s-colors').value,
    rokuyo: $('#s-rokuyo').checked, sekki: $('#s-sekki').checked,
  };
  safeSet(KEYS.settings, state.settings);
  applySettings();
  render();
}

/* =========================================================
 *  描画
 * ========================================================= */
function viewTitle() {
  const c = state.cursor;
  switch (state.view) {
    case 'month': return `${c.getFullYear()}年 ${c.getMonth() + 1}月`;
    case 'list': return `${c.getFullYear()}年 ${c.getMonth() + 1}月の予定`;
    case 'day': return `${c.getFullYear()}年 ${c.getMonth() + 1}月${c.getDate()}日 (${WEEK[c.getDay()]})`;
    case 'week': {
      const s = startOfWeek(c), e = addDays(s, 6);
      return s.getMonth() === e.getMonth()
        ? `${s.getFullYear()}年 ${s.getMonth() + 1}月 ${s.getDate()}–${e.getDate()}日`
        : `${s.getFullYear()}年 ${s.getMonth() + 1}/${s.getDate()} – ${e.getMonth() + 1}/${e.getDate()}`;
    }
    default: return `${c.getFullYear()}年`;
  }
}
function renderCalendar() {
  ({ month: renderMonth, week: renderWeek, day: renderDay, list: renderList, year: renderYear })[state.view]();
}
function render() {
  $$('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  $('#calendar').dataset.view = state.view;
  $('#title').textContent = viewTitle();
  renderCalendar();
  renderSidebar();
  renderTemplateChips();
}

function dayClasses(d, k) {
  const cls = [];
  if (d.getDay() === 0) cls.push('sun');
  if (d.getDay() === 6) cls.push('sat');
  if (holidayName(k)) cls.push('holiday');
  if (k === todayKey()) cls.push('today');
  return cls;
}
const weekdayHeads = (cls) => weekOrder().map((i) => `<div class="${cls} ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${WEEK[i]}</div>`).join('');

/* 予定の部品: data-date = その回の開始日 / data-day = 表示している日 */
function chipHTML(e, occ, day) {
  const col = colorOf(e);
  const t = e.allDay ? '' : `<span class="t">${e.start}</span>`;
  const tip = `${whenLabel(e, occ)} ${e.title}${e.location ? ' @' + e.location : ''}`;
  return `<div class="chip${e.allDay ? '' : ' timed'}" data-drag="event" data-id="${e.id}" data-date="${occ}" data-day="${day}" style="background:${col};--c:${col}" title="${esc(tip)}">${t}${esc(e.title)}</div>`;
}

/* ---------- 月表示 ---------- */
/* 月表示の大きさ。予定の有無に関係なく全部のマスを同じ大きさの正方形 (くらい) にする。
   縦並びの画面 (スマホ) では横幅いっぱい、PC では1か月が画面に収まる大きさにする */
function monthSize(weeks, min) {
  const cal = $('#calendar');
  const cellW = cal.clientWidth / 7;
  if (window.innerWidth <= 860) return { rowH: Math.max(min, Math.round(cellW)), width: 0 };
  const heads = $('.weekdays', cal)?.offsetHeight || 30;
  const fitH = Math.floor(((cal.clientHeight - heads) / weeks) * 10) / 10;
  const rowH = Math.max(min, Math.min(fitH, Math.round(cellW)));
  // 横が余る画面では、少しだけ横長 (1.1倍) までにして中央に置く
  const width = Math.round(rowH * 1.1 * 7);
  return { rowH, width: width < cal.clientWidth ? width : 0 };
}
function renderMonth() {
  const c = state.cursor;
  const first = new Date(c.getFullYear(), c.getMonth(), 1);
  const start = startOfWeek(first);
  const weeks = Math.ceil((daysBetween(toKey(start), toKey(first)) + daysInMonth(first)) / 7);
  const mobile = isMobile();
  const BAR_H = Math.round((mobile ? 14 : 18) * fontScale()), HEAD_H = mobile ? 26 : 30, FOOT_H = mobile ? 4 : 6;
  const { rowH, width } = monthSize(weeks, HEAD_H + FOOT_H + (mobile ? 2 : 3) * BAR_H);
  const boxed = width ? ' boxed' : '', boxW = width ? `max-width:${width}px;` : '';
  const slots = Math.floor((rowH - HEAD_H - FOOT_H) / BAR_H); // 1日に並べられる段数 (「+N件」も1段)
  const visible = state.events.filter(isVisible);
  const multi = visible.filter((e) => spanOf(e) > 0);

  let html = `<div class="weekdays${boxed}" style="${boxW}">${weekdayHeads('')}</div>`;
  html += `<div class="month${boxed}" style="${boxW}--row-h:${rowH}px;--item-h:${BAR_H - 2}px">`;
  for (let w = 0; w < weeks; w++) {
    const ws = toKey(addDays(start, w * 7)), we = addDaysKey(ws, 6);
    // 複数日の予定を帯にして段 (レーン) を割り当てる
    const segs = [];
    for (const e of multi) {
      for (const occ of occurrencesIn(e, ws, we)) {
        const last = addDaysKey(occ, spanOf(e));
        segs.push({ e, occ, s: Math.max(0, daysBetween(ws, occ)), en: Math.min(6, daysBetween(ws, last)), contL: occ < ws, contR: last > we });
      }
    }
    segs.sort((a, b) => a.s - b.s || (b.en - b.s) - (a.en - a.s));
    const laneEnd = [];
    for (const sg of segs) {
      let lane = laneEnd.findIndex((x) => x < sg.s);
      if (lane < 0) { lane = laneEnd.length; laneEnd.push(-1); }
      laneEnd[lane] = sg.en;
      sg.lane = lane;
    }
    // 全部の日が段数に収まる週は帯を全段使い、収まらない週は「+N件」のために1段空ける
    const fits = [0, 1, 2, 3, 4, 5, 6].every((i) => laneEnd.length + eventsOn(addDaysKey(ws, i)).filter((e) => spanOf(e) === 0).length <= slots);
    const MAX_LANES = fits ? slots : slots - 1;
    const lanes = Math.min(laneEnd.length, MAX_LANES);
    const hiddenSegs = Array(7).fill(0);
    segs.filter((sg) => sg.lane >= MAX_LANES).forEach((sg) => { for (let i = sg.s; i <= sg.en; i++) hiddenSegs[i]++; });

    html += '<div class="week-row">';
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, w * 7 + i), k = toKey(d);
      const cls = ['cell', ...dayClasses(d, k)];
      if (d.getMonth() !== c.getMonth()) cls.push('other');
      if (k === state.selected) cls.push('selected');
      const singles = eventsOn(k).filter((e) => spanOf(e) === 0);
      const free = slots - lanes;
      const room = singles.length + hiddenSegs[i] > free || hiddenSegs[i] ? free - 1 : free;
      const more = Math.max(0, singles.length - room) + hiddenSegs[i];
      const hn = holidayName(k), { rk, sk } = dayNotes(k);
      html += `<div class="${cls.join(' ')}" data-date="${k}">
        <div class="cell-head"><span class="num">${d.getDate()}</span>${hn ? `<span class="hname">${hn}</span>` : ''}${sk ? `<span class="sekki">${sk}</span>` : ''}${rk ? `<span class="rk">${rk}</span>` : ''}</div>
        ${lanes ? `<div style="height:${lanes * BAR_H - 2}px;flex:none"></div>` : ''}
        ${singles.slice(0, room).map((e) => chipHTML(e, k, k)).join('')}
        ${more ? `<div class="more">+${more}件</div>` : ''}
      </div>`;
    }
    for (const sg of segs.filter((x) => x.lane < lanes)) {
      const col = colorOf(sg.e);
      html += `<div class="bar-ev${sg.contL ? ' cont-l' : ''}${sg.contR ? ' cont-r' : ''}" data-drag="event" data-id="${sg.e.id}" data-date="${sg.occ}"
        style="top:${HEAD_H + sg.lane * BAR_H}px;left:calc(${(sg.s / 7) * 100}% + 3px);width:calc(${((sg.en - sg.s + 1) / 7) * 100}% - 6px);height:${BAR_H - 2}px;background:${col};--c:${col}"
        title="${esc(whenLabel(sg.e, sg.occ) + ' ' + sg.e.title)}">${esc(sg.e.title)}</div>`;
    }
    html += '</div>';
  }
  html += '</div>';
  $('#calendar').innerHTML = html;
}

/* ---------- 週表示・日表示 (時間の枠) ---------- */
/* その日の時刻付きの予定。日をまたぐ予定は日ごとに区切る */
function timedItems(k) {
  const out = [];
  for (const e of eventsOn(k)) {
    if (e.allDay) continue;
    const occ = occStart(e, k), span = spanOf(e), off = daysBetween(occ, k);
    const s = off === 0 ? toMin(e.start) : 0;
    let en = off < span ? 24 * 60 : e.end ? toMin(e.end) : s + 60;
    if (span && off === span && en <= 0) continue; // 0:00 ちょうどに終わる
    if (en <= s) en = Math.min(s + 30, 24 * 60);
    const label = !span ? timeLabel(e) : off === 0 ? `${e.start}〜` : off === span ? `〜${e.end}` : '終日';
    out.push({ e, occ, s, en: Math.min(en, 24 * 60), label });
  }
  return out;
}
function layoutDay(items) {
  items.sort((a, b) => a.s - b.s || b.en - a.en);
  for (const it of items) { it.lane = 0; it.lanes = 1; }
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

function renderTimeGrid(days) {
  const single = days.length === 1;
  const tk = todayKey();
  let html = `<div class="week${single ? ' single' : ''}" style="--cols:${days.length}"><div class="wh" style="cursor:default"></div>`;
  for (const d of days) {
    const k = toKey(d), hn = holidayName(k), { rk, sk } = dayNotes(k);
    html += `<div class="wh ${dayClasses(d, k).join(' ')}${k === state.selected ? ' selected' : ''}" data-date="${k}">
      <div class="w">${WEEK[d.getDay()]}${rk ? ` <span class="rk">${rk}</span>` : ''}</div><div class="d">${d.getDate()}</div>${hn || sk ? `<span class="hname${hn ? '' : ' sekki'}">${hn || sk}</span>` : ''}</div>`;
  }
  html += '<div class="allday-label">終日</div>';
  for (const d of days) {
    const k = toKey(d);
    html += `<div class="allday" data-date="${k}">${eventsOn(k).filter((e) => e.allDay).map((e) => chipHTML(e, occStart(e, k), k)).join('')}</div>`;
  }
  html += '<div class="hours">' + [...Array(24)].map((_, h) => `<div class="hour-label">${h === 0 ? '' : h + ':00'}</div>`).join('') + '</div>';
  for (const d of days) {
    const k = toKey(d);
    html += `<div class="day-col${k === tk ? ' today' : ''}" data-date="${k}">`;
    for (const it of layoutDay(timedItems(k))) {
      const top = (it.s / 60) * 48, h = Math.max(((it.en - it.s) / 60) * 48 - 2, 18);
      const w = 100 / it.lanes, col = colorOf(it.e);
      const extra = single
        ? `${it.e.location ? `<div class="ev-sub">📍${esc(it.e.location)}</div>` : ''}${it.e.memo ? `<div class="ev-sub">${esc(it.e.memo.split('\n')[0])}</div>` : ''}`
        : '';
      html += `<div class="ev${it.en - it.s < 45 ? ' short' : ''}" data-drag="event" data-id="${it.e.id}" data-date="${it.occ}" data-day="${k}" style="top:${top}px;height:${h}px;left:calc(${w * it.lane}% + 2px);width:calc(${w}% - 4px);background:${col};--c:${col}">
        <div class="t">${it.label}</div><div class="ev-title">${esc(it.e.title)}</div>${extra}</div>`;
    }
    if (k === tk) {
      const n = new Date();
      html += `<div class="now-line" style="top:${((n.getHours() * 60 + n.getMinutes()) / 60) * 48}px"></div>`;
    }
    html += '</div>';
  }
  html += '</div>';
  const cal = $('#calendar');
  const keepScroll = cal.dataset.scrolled === '1';
  const prev = cal.scrollTop;
  cal.innerHTML = html;
  if (!keepScroll) { cal.scrollTop = 7.5 * 48; cal.dataset.scrolled = '1'; } else cal.scrollTop = prev;
}
function renderWeek() {
  const s = startOfWeek(state.cursor);
  renderTimeGrid([...Array(7)].map((_, i) => addDays(s, i)));
}
function renderDay() {
  const c = state.cursor;
  renderTimeGrid([new Date(c.getFullYear(), c.getMonth(), c.getDate())]);
}

/* ---------- 一覧表示 (月ごと) ---------- */
function agendaItemHTML(e, occ, k) {
  const meta = [
    e.location ? `<a class="map-link" href="${mapURL(e.location)}" target="_blank" rel="noopener">📍${esc(e.location)}</a>` : '',
    isRepeating(e) ? `🔁${esc(repeatLabel(e))}` : '',
    e.memo ? esc(e.memo.split('\n')[0].slice(0, 60)) : '',
  ].filter(Boolean).join(' ・ ');
  return `<li class="ag-item" data-id="${e.id}" data-date="${occ}" data-day="${k}">
    <span class="ag-time">${spanOf(e) ? whenLabel(e, occ) : timeLabel(e)}</span><span class="bar" style="background:${colorOf(e)}"></span>
    <div class="ag-main"><div class="name">${esc(e.title)}</div>${meta ? `<div class="meta">${meta}</div>` : ''}</div></li>`;
}
function renderList() {
  const c = state.cursor, m = c.getMonth(), tk = todayKey();
  const rows = [];
  let total = 0;
  for (let d = new Date(c.getFullYear(), m, 1); d.getMonth() === m; d = addDays(d, 1)) {
    const k = toKey(d), evs = eventsOn(k);
    total += evs.length;
    if (!evs.length && k !== tk) continue;
    const { rk, sk } = dayNotes(k);
    const sub = [holidayName(k), sk, rk].filter(Boolean).join(' ・ ');
    rows.push(`<section class="ag-day${k === tk ? ' today' : ''}${k === state.selected ? ' selected' : ''}">
      <button type="button" class="ag-date ${dayClasses(d, k).join(' ')}" data-goto-day="${k}" title="日表示で開く"><span class="ag-num">${d.getDate()}</span><span class="ag-w">${WEEK[d.getDay()]}</span></button>
      <div class="ag-body">${sub ? `<div class="ag-sub">${sub}</div>` : ''}<ul class="ag-items">${
        evs.length ? evs.map((e) => agendaItemHTML(e, occStart(e, k), k)).join('') : '<li class="empty">今日の予定はありません</li>'}</ul></div>
    </section>`);
  }
  $('#calendar').innerHTML = `<div class="agenda">${total ? rows.join('')
    : `<div class="ag-empty">${state.query ? '該当する予定はありません' : 'この月の予定はありません'}<br><button type="button" class="link" data-add="${state.selected}">＋ 予定を追加</button></div>`}</div>`;
}

/* ---------- 小さな月カレンダー (年表示とサイドバー) ---------- */
function miniMonthHTML(y, m, { header, busy, showOther = false } = {}) {
  const first = new Date(y, m, 1), start = startOfWeek(first);
  const tk = todayKey();
  let h = `<div class="mm">${header ?? `<div class="mm-title">${m + 1}月</div>`}<div class="mm-grid">`;
  h += weekOrder().map((i) => `<span class="mm-w ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${WEEK[i]}</span>`).join('');
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i), k = toKey(d);
    const other = d.getMonth() !== m;
    if (other && !showOther) { h += '<span></span>'; continue; }
    const cls = ['mm-day', ...dayClasses(d, k)];
    if (other) cls.push('other');
    if (k === state.selected) cls.push('selected');
    if (busy && busy.has(k)) cls.push('busy');
    if (k === tk) cls.push('today');
    const hn = holidayName(k);
    h += `<button type="button" class="${cls.join(' ')}" data-mini="${k}" aria-label="${d.getMonth() + 1}月${d.getDate()}日${hn ? ' ' + hn : ''}"${hn ? ` title="${hn}"` : ''}>${d.getDate()}</button>`;
  }
  return h + '</div></div>';
}
function busyDays(from, to) {
  const set = new Set();
  for (const e of state.events) {
    if (!isVisible(e)) continue;
    for (const occ of occurrencesIn(e, from, to)) {
      for (let i = 0; i <= spanOf(e); i++) set.add(addDaysKey(occ, i));
    }
  }
  return set;
}

/* ---------- 年表示 ---------- */
function renderYear() {
  const y = state.cursor.getFullYear();
  const busy = busyDays(`${y}-01-01`, `${y}-12-31`);
  let html = '<div class="year">';
  for (let m = 0; m < 12; m++) html += miniMonthHTML(y, m, { busy });
  $('#calendar').innerHTML = html + '</div>';
}

/* ---------- サイドバー ---------- */
function itemHTML(e, k, showDate) {
  const span = spanOf(e);
  const when = span ? whenLabel(e, k) : `${showDate ? fmtMD(k) + ' ' : ''}${timeLabel(e)}`;
  const rep = isRepeating(e) ? ` ・🔁${esc(repeatLabel(e))}` : '';
  const loc = e.location ? ` ・📍${esc(e.location)}` : '';
  return `<li class="item" data-drag="event" data-id="${e.id}" data-date="${k}"><span class="bar" style="background:${colorOf(e)}"></span>
    <div><div class="name">${esc(e.title)}</div><div class="meta">${when}${rep}${loc}${e.memo ? ' ・' + esc(e.memo.split('\n')[0].slice(0, 40)) : ''}</div></div></li>`;
}

function renderSidebar() {
  // ミニカレンダー
  const mc = state.miniCursor || new Date(state.cursor.getFullYear(), state.cursor.getMonth(), 1);
  const my = mc.getFullYear(), mm = mc.getMonth();
  const mFrom = toKey(addDays(new Date(my, mm, 1), -7)), mTo = toKey(addDays(new Date(my, mm + 1, 0), 7));
  $('#side-mini').innerHTML = miniMonthHTML(my, mm, {
    showOther: true,
    busy: busyDays(mFrom, mTo),
    header: `<div class="mm-head"><button type="button" class="mm-nav" data-mini-nav="-1" aria-label="前の月">‹</button><span>${my}年 ${mm + 1}月</span><button type="button" class="mm-nav" data-mini-nav="1" aria-label="次の月">›</button></div>`,
  });

  // カウントダウン
  const tk = todayKey();
  const cds = state.events.filter((e) => e.countdown && isVisible(e))
    .map((e) => ({ e, k: nextOccurrence(e, tk) })).filter((x) => x.k)
    .map((x) => ({ ...x, n: daysBetween(tk, x.k) })).sort((a, b) => a.n - b.n).slice(0, 5);
  $('#side-countdown').innerHTML = cds.length ? `<section><h3>カウントダウン</h3><ul class="cd-list">${cds.map(({ e, k, n }) =>
    `<li class="cd" data-id="${e.id}" data-date="${k}" style="--c:${colorOf(e)}"><span class="cd-n">${n === 0 ? '今日！' : n === 1 ? '明日' : `あと<b>${n}</b>日`}</span><span class="cd-t">${esc(e.title)}<small>${fmtMD(k)}</small></span></li>`).join('')}</ul></section>` : '';

  // 選んだ日
  const k = state.selected, d = fromKey(k);
  const evs = eventsOn(k);
  const { rk, sk } = dayNotes(k);
  const sub = [holidayName(k), sk, rk].filter(Boolean).join(' ・ ');
  $('#side-day').innerHTML = `<section>
    <div class="day-title">${d.getMonth() + 1}月${d.getDate()}日 (${WEEK[d.getDay()]})</div>
    ${sub ? `<div class="day-sub${holidayName(k) ? '' : ' plain'}">${sub}</div>` : '<div style="height:8px"></div>'}
    <ul class="list">${evs.length ? evs.map((e) => itemHTML(e, occStart(e, k), false)).join('') : '<li class="empty">予定はありません</li>'}</ul>
    <button class="add-link" data-add="${k}">＋ この日に予定を追加</button>
  </section>`;

  renderTodos();

  // 検索結果 または 今後2週間
  let title, rows = [];
  const today = new Date();
  const seen = new Set();
  const push = (e, dk, onlyFirst) => {
    const occ = occStart(e, dk);
    const key = onlyFirst && isRepeating(e) ? e.id : e.id + occ;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push([e, occ]);
  };
  if (state.query) {
    title = `「${esc(state.query)}」の検索結果`;
    for (let i = -365; i <= 365 && rows.length < 50; i++) {
      const dk = toKey(addDays(today, i));
      eventsOn(dk).forEach((e) => push(e, dk, true));
    }
  } else {
    title = '今後の予定 (2週間)';
    for (let i = 0; i < 14; i++) {
      const dk = toKey(addDays(today, i));
      eventsOn(dk).forEach((e) => push(e, dk, false));
    }
  }
  $('#side-upcoming').innerHTML = `<section><h3>${title}</h3><ul class="list">${
    rows.length ? rows.slice(0, 50).map(([e, dk]) => itemHTML(e, dk, true)).join('') : '<li class="empty">該当する予定はありません</li>'
  }</ul></section>`;

  // カテゴリの表示切り替え
  $('#side-cats').innerHTML = `<section><div class="sec-head"><h3>カテゴリ</h3><button class="link" id="btn-cats-manage">編集</button></div>
    <div class="cat-chips">${state.cats.map((c) =>
      `<button type="button" class="cat-chip${c.visible === false ? ' off' : ''}" data-cat-toggle="${c.id}" style="--c:${c.color}" aria-pressed="${c.visible !== false}"><span class="dot"></span>${esc(c.name)}</button>`).join('')}</div>
    <div class="hint">押すと表示 / 非表示を切り替えます</div></section>`;
}

/* ---------- やること (ToDo) ---------- */
function renderTodos() {
  const list = state.todos;
  const done = list.filter((t) => t.done).length;
  $('#todo-list').innerHTML = list.length ? list.map((t) => `<li class="todo${t.done ? ' done' : ''}" data-drag="todo" data-todo="${t.id}">
      <input type="checkbox" data-todo-check="${t.id}" ${t.done ? 'checked' : ''} aria-label="完了" />
      <span class="todo-t">${esc(t.title)}</span>
      <button type="button" class="icon-btn" data-todo-date="${t.id}" title="日付を決めて予定にする" aria-label="日付を決める">📅</button>
      <button type="button" class="icon-btn" data-todo-del="${t.id}" title="削除" aria-label="削除">×</button>
    </li>`).join('') : '<li class="empty">日付が決まっていない用事をメモできます</li>';
  $('#todo-foot').innerHTML = done ? `<button class="link" id="btn-clear-done">完了した ${done} 件を消す</button>` : '';
}

/* =========================================================
 *  一行入力
 * ========================================================= */
const parseQA = (text) => parseQuickAdd(text, { today: new Date(), baseDate: state.selected, categories: state.cats });

function qaPreviewHTML(p) {
  const cat = catById(p.category || defaultCat());
  const when = p.endDate ? `${fmtMD(p.date)}〜${fmtMD(p.endDate)}` : fmtMD(p.date);
  const time = p.allDay ? '終日' : `${p.start}–${p.end}`;
  const rep = p.repeat !== 'none' ? ` ・🔁${esc(repeatLabel(p))}` : '';
  const loc = p.location ? ` 📍${esc(p.location)}` : '';
  return `<span class="dot" style="background:${cat?.color}"></span>${when} ${time}${rep} <b>${esc(p.title)}</b>${loc} <span class="muted">(${esc(cat?.name || '')})</span>`;
}

function eventFromParsed(p) {
  return normalizeRepeat({
    id: uid(), title: p.title, date: p.date, endDate: p.endDate || '', allDay: p.allDay, start: p.start, end: p.end,
    repeat: p.repeat || 'none', interval: p.interval || 1, byDays: p.byDays || [], monthMode: p.monthMode || 'date',
    until: '', remind: '', memo: '', location: p.location || '', category: p.category || defaultCat(), exdates: [], countdown: false,
  });
}
function addEvent(ev, msg) {
  mutate(msg || `「${ev.title}」を ${fmtMD(ev.date)} に追加しました`, () => {
    state.events.push(ev);
    state.selected = ev.date;
    state.cursor = fromKey(ev.date);
    state.miniCursor = null;
  });
}

const qaMounts = [];
function mountQuickAdd(root, { onAfter } = {}) {
  root.innerHTML = `<form class="qa-form">
      <input class="qa-input" placeholder="例: 明日15時 歯医者 #仕事" autocomplete="off" enterkeyhint="done" aria-label="一行で予定を追加" />
      <button class="btn primary" type="submit">追加</button>
    </form>
    <div class="qa-preview"></div>
    <div class="qa-row"><div class="qa-templates"></div><button type="button" class="link qa-detail">詳しく入力…</button></div>`;
  const input = $('.qa-input', root), preview = $('.qa-preview', root);
  const update = () => {
    const p = input.value.trim() ? parseQA(input.value) : null;
    preview.innerHTML = p ? qaPreviewHTML(normalizeRepeat({ ...p }))
      : '<span class="muted">日付・時刻・繰り返し・#カテゴリ・@場所 をまとめて書けます (例: 12/27-12/30 帰省 / 毎月第2火曜 10時 定例)</span>';
  };
  input.addEventListener('input', update);
  $('.qa-form', root).addEventListener('submit', (e) => {
    e.preventDefault();
    const p = parseQA(input.value);
    if (!p) { toast('予定のタイトルを入力してください'); return; }
    addEvent(eventFromParsed(p));
    input.value = '';
    update();
    onAfter?.();
  });
  $('.qa-detail', root).onclick = () => {
    const p = input.value.trim() ? parseQA(input.value) : null;
    onAfter?.();
    openEditor(p ? { prefill: normalizeRepeat({ ...p }), date: p.date } : {});
    input.value = '';
    update();
  };
  root.addEventListener('click', (e) => {
    const del = e.target.closest('[data-tpl-del]');
    if (del) {
      e.stopPropagation();
      const t = state.templates.find((x) => x.id === del.dataset.tplDel);
      mutate(`テンプレート「${t?.title}」を削除しました`, () => { state.templates = state.templates.filter((x) => x !== t); });
      return;
    }
    const tpl = e.target.closest('[data-tpl]');
    if (tpl) {
      const t = state.templates.find((x) => x.id === tpl.dataset.tpl);
      if (!t) return;
      addEvent({ ...eventFromParsed({ ...t, date: state.selected, endDate: '', repeat: 'none' }), memo: t.memo || '', category: t.category });
      onAfter?.();
    }
  });
  update();
  qaMounts.push({ root, input, update });
}
function renderTemplateChips() {
  const html = state.templates.length
    ? state.templates.map((t) => `<button type="button" class="tpl" data-tpl="${t.id}" style="--c:${catById(t.category)?.color || '#888'}" title="選択中の日に追加">
        <span class="dot"></span>${esc(t.title)}${t.allDay ? '' : `<small>${t.start}</small>`}<span class="tpl-x" data-tpl-del="${t.id}" aria-label="テンプレートを削除">×</span></button>`).join('')
    : '<span class="muted small">よく使う予定は編集画面の「テンプレートに保存」で登録できます</span>';
  for (const m of qaMounts) { $('.qa-templates', m.root).innerHTML = html; m.update(); }
}

/* =========================================================
 *  予定の編集ダイアログ
 * ========================================================= */
function fillCategorySelect(sel, value) {
  sel.innerHTML = state.cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  sel.value = value && catById(value) ? value : defaultCat();
}
function fillTemplateSelect() {
  $('#f-template').innerHTML = '<option value="">テンプレートから入力…</option>'
    + state.templates.map((t) => `<option value="${t.id}">${esc(t.title)}${t.allDay ? '' : ` (${t.start}–${t.end})`}</option>`).join('');
}

/* 繰り返しの詳しい設定 */
function renderByDays(days) {
  $('#f-bydays').innerHTML = weekOrder().map((i) =>
    `<button type="button" class="bd${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}" data-day="${i}" aria-pressed="${days.includes(i)}">${WEEK[i]}</button>`).join('');
}
const pressedDays = () => $$('#f-bydays [aria-pressed="true"]').map((b) => Number(b.dataset.day)).sort((a, b) => a - b);
function fillMonthMode(k, mode) {
  const choices = monthModeChoices(k);
  $('#f-monthmode').innerHTML = choices.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  $('#f-monthmode').value = choices.some(([v]) => v === mode) ? mode : mode === 'last' ? 'nth' : 'date';
}
function readRepeat() {
  const repeat = $('#f-repeat').value, date = $('#f-date').value || todayKey();
  const interval = ['daily', 'weekly', 'monthly', 'yearly'].includes(repeat)
    ? Math.min(99, Math.max(1, parseInt($('#f-interval').value, 10) || 1)) : 1;
  let byDays = repeat === 'weekly' ? pressedDays() : [];
  if (byDays.length === 1 && byDays[0] === fromKey(date).getDay()) byDays = [];
  const monthMode = repeat === 'monthly' ? $('#f-monthmode').value || 'date' : 'date';
  return { repeat, interval, byDays, monthMode, date };
}
/* 繰り返しの設定を変えたかどうかを比べるための文字列 */
function repeatSig() {
  const r = readRepeat();
  return JSON.stringify([r.repeat, r.interval, r.repeat === 'weekly' ? pressedDays() : [], r.monthMode, r.repeat === 'none' ? '' : $('#f-until').value]);
}
function updateRepeatHint() {
  const r = readRepeat();
  let hint = r.repeat === 'none' ? '' : `🔁 ${repeatLabel(normalizeRepeat({ ...r }))}`;
  const ss = state.edit?.seriesStart;
  if (hint && ss && ss < r.date) hint += ` (${fmtYMD(ss)} から続いている予定)`;
  $('#f-repeat-hint').textContent = hint;
}
function syncFormVisibility() {
  const r = $('#f-repeat').value;
  $('#time-row').style.display = $('#f-allday').checked ? 'none' : '';
  $('#until-row').style.display = r === 'none' ? 'none' : '';
  $('#repeat-detail').style.display = r === 'none' ? 'none' : '';
  $('#interval-row').style.display = r === 'none' || r === 'weekdays' ? 'none' : '';
  $('#f-interval-unit').textContent = { daily: '日', weekly: '週', monthly: 'か月', yearly: '年' }[r] || '';
  $('#f-bydays').style.display = r === 'weekly' ? '' : 'none';
  $('#monthmode-row').style.display = r === 'monthly' ? '' : 'none';
  $('#f-cat-dot').style.background = catById($('#f-category').value)?.color || '#888';
  const loc = $('#f-location').value.trim();
  $('#f-map').hidden = !loc;
  if (loc) $('#f-map').href = mapURL(loc);
  updateRepeatHint();
}

/* 繰り返し予定は、開いた回 (date) の日付でフォームに出す */
function openEditor({ id = null, date = state.selected, start = null, prefill = null, todoId = null, title = null } = {}) {
  const ev = id ? state.events.find((e) => e.id === id) : null;
  const rep = !!ev && isRepeating(ev);
  const occ = ev ? (rep && date && date >= ev.date ? date : ev.date) : null;
  state.edit = { id: ev ? ev.id : null, occ, todoId, seriesStart: rep ? ev.date : null, sig: '' };
  $('#dlg-title').textContent = title || (ev ? '予定を編集' : '予定を追加');
  $('#btn-delete').style.display = ev ? '' : 'none';
  $('#btn-duplicate').style.display = ev ? '' : 'none';
  fillTemplateSelect();
  const src = ev || prefill || {};
  let st = src.start, en = src.end;
  if (!st) {
    const h = start ?? Math.min(new Date().getHours() + 1, 23);
    st = `${pad(h)}:00`;
    en = h >= 23 ? '23:55' : `${pad(h + 1)}:00`;
  }
  const formDate = ev ? occ : src.date || date;
  const span = src.endDate && src.date && src.endDate > src.date ? daysBetween(src.date, src.endDate) : 0;
  $('#f-title').value = src.title || '';
  $('#f-location').value = src.location || '';
  $('#f-date').value = formDate;
  $('#f-date').dataset.prev = formDate;
  $('#f-enddate').value = span ? addDaysKey(formDate, span) : '';
  $('#f-allday').checked = ev || prefill ? !!src.allDay : false;
  $('#f-start').value = st;
  $('#f-end').value = en || st;
  $('#f-repeat').value = src.repeat || 'none';
  $('#f-interval').value = src.interval || 1;
  renderByDays(src.byDays && src.byDays.length ? src.byDays : [fromKey(src.date || formDate).getDay()]);
  fillMonthMode(formDate, src.monthMode || 'date');
  $('#f-until').value = src.until || '';
  $('#f-remind').value = src.remind ?? '';
  $('#f-memo').value = src.memo || '';
  $('#f-countdown').checked = !!src.countdown;
  fillCategorySelect($('#f-category'), src.category);
  syncFormVisibility();
  state.edit.sig = repeatSig();
  $('#dlg').showModal();
  if (!ev) $('#f-title').focus();
}

function readForm() {
  const allDay = $('#f-allday').checked;
  let start = $('#f-start').value, end = $('#f-end').value;
  const date = $('#f-date').value;
  let endDate = $('#f-enddate').value;
  if (endDate && endDate <= date) endDate = '';
  if (!allDay && !endDate && end && start && end < start) [start, end] = [end, start];
  const r = readRepeat();
  return {
    title: $('#f-title').value.trim(), location: $('#f-location').value.trim(), date, endDate, allDay,
    start: allDay ? '' : start, end: allDay ? '' : end,
    repeat: r.repeat, interval: r.interval, byDays: r.byDays, monthMode: r.monthMode,
    until: r.repeat === 'none' ? '' : $('#f-until').value,
    remind: $('#f-remind').value,
    memo: $('#f-memo').value.trim(),
    category: $('#f-category').value,
    countdown: $('#f-countdown').checked,
  };
}

/* 繰り返し予定の「この回だけ / これ以降 / すべて」を選んでもらう */
function askScope({ title, one = true, following = true }) {
  return new Promise((resolve) => {
    const d = $('#dlg-scope');
    $('#scope-title').textContent = title;
    $('[data-scope="one"]', d).hidden = !one;
    $('[data-scope="following"]', d).hidden = !following;
    $('#scope-msg').textContent = one ? '' : '繰り返しの設定を変えたので「この回だけ」は選べません';
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      d.removeEventListener('click', onClick);
      d.removeEventListener('close', onClose);
      resolve(v);
    };
    const onClick = (e) => {
      const b = e.target.closest('[data-scope]');
      if (!b) return;
      finish(b.dataset.scope || null);
      d.close();
    };
    const onClose = () => { if (!d.open) finish(null); }; // Esc や外側を押して閉じたとき (前回の閉じる知らせが遅れて届いても無視)
    d.addEventListener('click', onClick);
    d.addEventListener('close', onClose);
    d.showModal();
  });
}

async function submitForm() {
  const data = readForm();
  if (!data.title || !data.date) return;
  const { id, todoId, occ } = state.edit;
  const ev = id ? state.events.find((e) => e.id === id) : null;
  let scope = 'all';
  if (ev && isRepeating(ev)) {
    scope = await askScope({ title: 'どの予定を変更しますか？', one: repeatSig() === state.edit.sig, following: occ > ev.date });
    if (!scope) return;
  }
  $('#dlg').close();
  const formDate = data.date;
  const msg = !ev ? `「${data.title}」を追加しました`
    : { one: 'この回の予定を変更しました', following: 'これ以降の予定を変更しました' }[scope] || '予定を更新しました';
  mutate(msg, () => {
    if (!ev) {
      state.events.push(normalizeRepeat({ id: uid(), exdates: [], ...data }));
    } else if (!isRepeating(ev)) {
      Object.assign(ev, normalizeRepeat({ ...ev, ...data }));
    } else if (scope === 'one') {
      // その回を元の繰り返しから除き、単発の予定として作り直す
      ev.exdates = [...(ev.exdates || []), occ];
      state.events.push({ ...ev, ...data, ...NO_REPEAT, id: uid(), exdates: [] });
    } else if (scope === 'following') {
      ev.until = addDaysKey(occ, -1);
      state.events.push(normalizeRepeat({ ...ev, ...data, id: uid(), exdates: (ev.exdates || []).filter((x) => x >= occ) }));
    } else {
      // すべて: フォームの日付は開いた回の日付なので、ずらした分だけ最初の回もずらす
      const shift = daysBetween(occ, data.date);
      const span = data.endDate ? daysBetween(data.date, data.endDate) : 0;
      const n = { ...ev, ...data, date: addDaysKey(ev.date, shift) };
      n.endDate = span ? addDaysKey(n.date, span) : '';
      if (n.repeat === 'weekly' && shift % 7 && n.byDays.length === 1 && n.byDays[0] === fromKey(occ).getDay()) n.byDays = [];
      Object.assign(ev, normalizeRepeat(n));
    }
    if (todoId) state.todos = state.todos.filter((t) => t.id !== todoId);
    state.selected = formDate;
    state.cursor = fromKey(formDate);
    state.miniCursor = null;
  });
}

async function deleteCurrent() {
  const ev = state.events.find((e) => e.id === state.edit.id);
  if (!ev) return;
  const { occ } = state.edit;
  let scope = 'all';
  if (isRepeating(ev)) {
    scope = await askScope({ title: `${fmtMD(occ)} の予定を削除します`, one: true, following: occ > ev.date });
    if (!scope) return;
  }
  $('#dlg').close();
  mutate('予定を削除しました', () => {
    if (scope === 'one') ev.exdates = [...(ev.exdates || []), occ];
    else if (scope === 'following') ev.until = addDaysKey(occ, -1);
    else state.events = state.events.filter((e) => e.id !== ev.id);
  });
}

function duplicateCurrent() {
  const d = readForm();
  $('#dlg').close();
  openEditor({ prefill: d, date: d.date, title: '予定を複製' });
  $('#f-title').focus();
  $('#f-title').select();
}

function saveAsTemplate() {
  const d = readForm();
  if (!d.title) { toast('先にタイトルを入力してください'); return; }
  mutate(`「${d.title}」をテンプレートに保存しました`, () => {
    state.templates.push({ id: uid(), title: d.title, allDay: d.allDay, start: d.start, end: d.end, category: d.category, memo: d.memo, location: d.location });
  });
  fillTemplateSelect();
}
function applyTemplate(id) {
  const t = state.templates.find((x) => x.id === id);
  if (!t) return;
  $('#f-title').value = t.title;
  $('#f-allday').checked = !!t.allDay;
  if (!t.allDay) { $('#f-start').value = t.start; $('#f-end').value = t.end; }
  $('#f-category').value = catById(t.category) ? t.category : defaultCat();
  if (t.memo) $('#f-memo').value = t.memo;
  if (t.location) $('#f-location').value = t.location;
  syncFormVisibility();
}

/* =========================================================
 *  カテゴリの編集
 * ========================================================= */
function catRowHTML(c) {
  return `<div class="cat-row" data-id="${c.id || ''}">
    <input type="color" value="${c.color}" aria-label="色" />
    <input type="text" value="${esc(c.name)}" placeholder="カテゴリ名" aria-label="カテゴリ名" />
    <button type="button" class="icon-btn" data-cat-del aria-label="削除">×</button></div>`;
}
function openCatsDialog() {
  $('#cats-rows').innerHTML = state.cats.map(catRowHTML).join('');
  $('#dlg-cats').showModal();
}
function saveCats() {
  const rows = $$('#cats-rows .cat-row');
  const next = rows.map((r) => {
    const old = catById(r.dataset.id);
    return { id: r.dataset.id || uid(), name: $('input[type=text]', r).value.trim() || '名前なし', color: $('input[type=color]', r).value, visible: old ? old.visible !== false : true };
  });
  if (!next.length) { toast('カテゴリは1つ以上必要です'); return; }
  $('#dlg-cats').close();
  mutate('カテゴリを保存しました', () => {
    const ids = new Set(next.map((c) => c.id));
    for (const e of state.events) if (!ids.has(e.category)) e.category = next[0].id;
    for (const t of state.templates) if (!ids.has(t.category)) t.category = next[0].id;
    state.cats = next;
  });
}

/* =========================================================
 *  ドラッグ&ドロップ (マウス: そのまま / スマホ: 長押し)
 * ========================================================= */
const drag = { cand: null, active: false, ghost: null, src: null, timer: 0, endedAt: 0, target: null };

function dateUnder(x, y) {
  const el = document.elementsFromPoint(x, y).find((n) => n.matches && n.matches('.cell, .allday, .day-col, .wh'));
  return el?.dataset.date || null;
}
function dropTargetAt(x, y) {
  const el = document.elementFromPoint(x, y);
  return el?.closest('.day-col, .cell, .allday, .wh') || null;
}
function startDrag(x, y) {
  const el = drag.cand.el;
  const rect = el.getBoundingClientRect();
  drag.active = true;
  drag.src = {
    el, kind: el.dataset.drag, id: el.dataset.id || el.dataset.todo, occ: el.dataset.date,
    // つかんだ日 (何日も続く帯は、つかんだ位置の日)
    grabDate: el.dataset.day || (el.classList.contains('bar-ev') ? dateUnder(x, y) : null) || el.dataset.date,
    offsetY: y - rect.top,
  };
  const g = el.cloneNode(true);
  g.className = `drag-ghost ${el.className}`;
  g.removeAttribute('data-drag');
  g.style.cssText += `;position:fixed;left:0;top:0;width:${Math.min(rect.width, 220)}px;height:${Math.min(rect.height, 60)}px;`;
  document.body.appendChild(g);
  drag.ghost = g;
  drag.ghostDX = Math.min(x - rect.left, 200);
  el.classList.add('drag-src');
  document.body.classList.add('dragging');
  moveDrag(x, y);
}
function moveDrag(x, y) {
  drag.ghost.style.transform = `translate(${x - drag.ghostDX}px, ${y - drag.src.offsetY}px)`;
  const t = dropTargetAt(x, y);
  if (t !== drag.target) {
    drag.target?.classList.remove('drop');
    t?.classList.add('drop');
    drag.target = t;
  }
}
function endDrag(x, y) {
  const target = dropTargetAt(x, y);
  const src = drag.src;
  cleanupDrag();
  drag.endedAt = Date.now();
  if (target) doDrop(src, target, y);
}
function cleanupDrag() {
  clearTimeout(drag.timer);
  drag.ghost?.remove();
  drag.target?.classList.remove('drop');
  drag.src?.el.classList.remove('drag-src');
  document.body.classList.remove('dragging');
  Object.assign(drag, { cand: null, active: false, ghost: null, src: null, target: null });
}
function minutesAt(col, y, offsetY) {
  const top = col.getBoundingClientRect().top;
  const m = Math.round((((y - offsetY - top) / 48) * 60) / 15) * 15;
  return Math.max(0, Math.min(m, 23 * 60 + 45));
}
/* 予定の1回分 (base) を落とした場所へ動かしたもの */
function movedCopy(base, src, target, y) {
  const n = { ...base };
  const date = target.dataset.date;
  const grab = src.grabDate || base.date;
  const span = spanOf(base);
  if (target.classList.contains('day-col')) {
    if (base.allDay) {
      const m = minutesAt(target, y, 0);
      Object.assign(n, { date, endDate: '', allDay: false, start: fromMin(m), end: fromMin(Math.min(m + 60, 23 * 60 + 55)) });
    } else if (span && grab !== base.date) {
      // 何日も続く予定の2日目以降をつかんだときは、日だけずらす
      const sh = daysBetween(grab, date);
      n.date = addDaysKey(base.date, sh);
      n.endDate = addDaysKey(base.endDate, sh);
    } else {
      const total = Math.max(15, span * 1440 + (base.end ? toMin(base.end) : toMin(base.start) + 60) - toMin(base.start));
      const m = minutesAt(target, y, src.offsetY), endAbs = m + total;
      n.date = date;
      n.start = fromMin(m);
      if (endAbs <= 1440) { n.endDate = ''; n.end = fromMin(Math.min(endAbs, 23 * 60 + 55)); }
      else if (endAbs % 1440 === 0) { n.endDate = addDaysKey(date, endAbs / 1440 - 1); n.end = '23:55'; }
      else { n.endDate = addDaysKey(date, Math.floor(endAbs / 1440)); n.end = fromMin(endAbs % 1440); }
    }
  } else {
    const sh = daysBetween(grab, date);
    n.date = addDaysKey(base.date, sh);
    if (base.endDate) n.endDate = addDaysKey(base.endDate, sh);
    if (target.classList.contains('allday') && !base.allDay) { n.allDay = true; n.start = ''; n.end = ''; }
  }
  return n;
}
function doDrop(src, target, y) {
  const date = target.dataset.date;
  if (!date) return;
  if (src.kind === 'todo') {
    const isCol = target.classList.contains('day-col');
    const t = state.todos.find((x) => x.id === src.id);
    if (!t) return;
    const ev = eventFromParsed({ title: t.title, date, allDay: !isCol, start: '', end: '', repeat: 'none' });
    if (isCol) { const m = minutesAt(target, y, 0); ev.start = fromMin(m); ev.end = fromMin(Math.min(m + 60, 23 * 60 + 55)); }
    mutate(`「${t.title}」を ${fmtMD(date)} の予定にしました`, () => {
      state.events.push(ev);
      state.todos = state.todos.filter((x) => x !== t);
      state.selected = date;
    });
    return;
  }
  const ev = state.events.find((e) => e.id === src.id);
  if (!ev) return;
  const occ = isRepeating(ev) ? src.occ || ev.date : ev.date;
  const span = spanOf(ev);
  const base = { ...ev, date: occ, endDate: span ? addDaysKey(occ, span) : '' };
  const moved = movedCopy(base, src, target, y);
  const same = ['date', 'endDate', 'allDay', 'start', 'end'].every((f) => (moved[f] || '') === (base[f] || ''));
  if (same) return; // 元の場所に戻しただけ
  if (isRepeating(ev)) {
    // 繰り返しの予定は、その回だけを動かす
    mutate(`「${ev.title}」のこの回だけを移動しました`, () => {
      ev.exdates = [...(ev.exdates || []), occ];
      state.events.push({ ...moved, ...NO_REPEAT, id: uid(), exdates: [] });
      state.selected = moved.date;
    });
  } else {
    mutate('予定を移動しました', () => {
      Object.assign(ev, moved);
      state.selected = ev.date;
    });
  }
}

document.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  const el = e.target.closest('[data-drag]');
  if (!el || e.target.closest('input, button, a')) return;
  drag.cand = { el, x: e.clientX, y: e.clientY };
});
document.addEventListener('mousemove', (e) => {
  if (!drag.cand) return;
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.cand.x, e.clientY - drag.cand.y) < 6) return;
    startDrag(e.clientX, e.clientY);
  }
  e.preventDefault();
  moveDrag(e.clientX, e.clientY);
});
document.addEventListener('mouseup', (e) => {
  if (drag.active) endDrag(e.clientX, e.clientY);
  drag.cand = null;
});
document.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 1) return;
  const el = e.target.closest('[data-drag]');
  if (!el || e.target.closest('input, button, a')) return;
  const t = e.touches[0];
  drag.cand = { el, x: t.clientX, y: t.clientY };
  drag.timer = setTimeout(() => {
    if (!drag.cand) return;
    startDrag(drag.cand.x, drag.cand.y);
    if (navigator.vibrate) navigator.vibrate(15);
  }, 380);
}, { passive: true });
document.addEventListener('touchmove', (e) => {
  if (!drag.cand) return;
  const t = e.touches[0];
  if (drag.active) { e.preventDefault(); moveDrag(t.clientX, t.clientY); return; }
  if (Math.hypot(t.clientX - drag.cand.x, t.clientY - drag.cand.y) > 8) { clearTimeout(drag.timer); drag.cand = null; }
}, { passive: false });
document.addEventListener('touchend', (e) => {
  clearTimeout(drag.timer);
  if (drag.active) {
    const t = e.changedTouches[0];
    e.preventDefault();
    endDrag(t.clientX, t.clientY);
  }
  drag.cand = null;
});
document.addEventListener('touchcancel', cleanupDrag);
document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-drag]') && e.pointerType !== 'mouse') e.preventDefault(); });
// ドラッグ直後のクリックは無視する
document.addEventListener('click', (e) => {
  if (Date.now() - drag.endedAt < 350) { e.stopPropagation(); e.preventDefault(); }
}, true);

/* =========================================================
 *  お知らせ (トースト)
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
  if (state.view === 'month' || state.view === 'list') state.cursor = new Date(c.getFullYear(), c.getMonth() + dir, 1);
  else if (state.view === 'week') state.cursor = addDays(c, dir * 7);
  else if (state.view === 'day') { state.cursor = addDays(c, dir); state.selected = toKey(state.cursor); }
  else state.cursor = new Date(c.getFullYear() + dir, c.getMonth(), 1);
  state.miniCursor = null;
  render();
  if (state.view !== 'week' && state.view !== 'day') $('#calendar').scrollTop = 0;
}
function goToday() {
  state.cursor = new Date();
  state.selected = todayKey();
  state.miniCursor = null;
  $('#calendar').dataset.scrolled = '';
  render();
}
function setView(v) {
  state.view = v;
  safeSet(KEYS.view, v);
  state.cursor = fromKey(state.selected);
  state.miniCursor = null;
  $('#calendar').dataset.scrolled = '';
  render();
  if (v !== 'week' && v !== 'day') $('#calendar').scrollTop = 0;
}

/* =========================================================
 *  画面の操作
 * ========================================================= */
$('#btn-prev').onclick = () => move(-1);
$('#btn-next').onclick = () => move(1);
$('#btn-today').onclick = goToday;
$('#btn-new').onclick = () => openEditor();
$('#fab').onclick = () => {
  $('#dlg-quick').showModal();
  setTimeout(() => qaMounts[1]?.input.focus(), 50);
};
$$('.seg-btn').forEach((b) => (b.onclick = () => setView(b.dataset.view)));
$('#search').addEventListener('input', (e) => { state.query = e.target.value.trim(); render(); });

// スワイプで前後に移動 (スマホ)
let touch = null;
$('#calendar').addEventListener('touchstart', (e) => {
  if (e.touches.length === 1) touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
}, { passive: true });
$('#calendar').addEventListener('touchend', (e) => {
  if (!touch || drag.active) { touch = null; return; }
  const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
  const quick = Date.now() - touch.t < 600;
  touch = null;
  if (quick && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1);
}, { passive: true });

$('#calendar').addEventListener('click', (e) => {
  if (e.target.closest('a')) return; // 地図のリンク
  const add = e.target.closest('[data-add]');
  if (add) { openEditor({ date: add.dataset.add }); return; }
  const gotoDay = e.target.closest('[data-goto-day]');
  if (gotoDay) { state.selected = gotoDay.dataset.gotoDay; setView('day'); return; }
  const mini = e.target.closest('[data-mini]');
  if (mini) { state.selected = mini.dataset.mini; setView('month'); return; }
  const evEl = e.target.closest('[data-id]');
  if (evEl) { state.selected = evEl.dataset.day || evEl.dataset.date; openEditor({ id: evEl.dataset.id, date: evEl.dataset.date }); return; }
  const col = e.target.closest('.day-col');
  if (col) {
    const hour = Math.floor((e.clientY - col.getBoundingClientRect().top) / 48);
    state.selected = col.dataset.date;
    openEditor({ date: col.dataset.date, start: Math.max(0, Math.min(23, hour)) });
    return;
  }
  const cell = e.target.closest('[data-date]');
  if (cell) {
    const already = state.selected === cell.dataset.date;
    state.selected = cell.dataset.date;
    const d = fromKey(cell.dataset.date);
    if (state.view === 'month' && d.getMonth() !== state.cursor.getMonth()) state.cursor = new Date(d.getFullYear(), d.getMonth(), 1);
    state.miniCursor = null;
    render();
    // スマホでは選択中の日をもう一度タップすると追加
    if (already && isMobile() && state.view === 'month') $('#fab').click();
  }
});
$('#calendar').addEventListener('dblclick', (e) => {
  if (isMobile() || e.target.closest('[data-id]') || e.target.closest('.day-col')) return;
  const cell = e.target.closest('.cell, .allday');
  if (cell) {
    openEditor({ date: cell.dataset.date });
    if (cell.classList.contains('allday')) { $('#f-allday').checked = true; syncFormVisibility(); }
  }
});

$('.sidebar').addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest('a')) return;
  const add = t.closest('[data-add]');
  if (add) return openEditor({ date: add.dataset.add });
  const nav = t.closest('[data-mini-nav]');
  if (nav) {
    const mc = state.miniCursor || new Date(state.cursor.getFullYear(), state.cursor.getMonth(), 1);
    state.miniCursor = new Date(mc.getFullYear(), mc.getMonth() + Number(nav.dataset.miniNav), 1);
    return renderSidebar();
  }
  const mini = t.closest('[data-mini]');
  if (mini) {
    state.selected = mini.dataset.mini;
    state.cursor = fromKey(mini.dataset.mini);
    state.miniCursor = null;
    return render();
  }
  const cat = t.closest('[data-cat-toggle]');
  if (cat) {
    const c = catById(cat.dataset.catToggle);
    c.visible = c.visible === false;
    saveAll();
    return render();
  }
  if (t.closest('#btn-cats-manage')) return openCatsDialog();
  if (t.closest('#btn-clear-done')) return mutate('完了したやることを消しました', () => { state.todos = state.todos.filter((x) => !x.done); });
  const check = t.closest('[data-todo-check]');
  if (check) {
    const td = state.todos.find((x) => x.id === check.dataset.todoCheck);
    td.done = check.checked;
    saveAll();
    return renderTodos();
  }
  const tdDate = t.closest('[data-todo-date]');
  if (tdDate) {
    const td = state.todos.find((x) => x.id === tdDate.dataset.todoDate);
    return openEditor({ prefill: { title: td.title, allDay: true }, todoId: td.id });
  }
  const tdDel = t.closest('[data-todo-del]');
  if (tdDel) return mutate('やることを削除しました', () => { state.todos = state.todos.filter((x) => x.id !== tdDel.dataset.todoDel); });
  const item = t.closest('.item, .cd');
  if (item) {
    state.selected = item.dataset.date;
    state.cursor = fromKey(item.dataset.date);
    state.miniCursor = null;
    render();
    openEditor({ id: item.dataset.id, date: item.dataset.date });
  }
});
$('#todo-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const title = $('#todo-input').value.trim();
  if (!title) return;
  $('#todo-input').value = '';
  mutate(null, () => state.todos.push({ id: uid(), title, done: false }));
});

// 編集ダイアログ
$('#form').addEventListener('submit', (e) => { e.preventDefault(); submitForm(); });
$('#btn-cancel').onclick = () => $('#dlg').close();
$('#btn-delete').onclick = deleteCurrent;
$('#btn-duplicate').onclick = duplicateCurrent;
$('#f-allday').onchange = syncFormVisibility;
$('#f-repeat').onchange = syncFormVisibility;
$('#f-category').onchange = syncFormVisibility;
$('#f-location').addEventListener('input', syncFormVisibility);
$('#f-interval').addEventListener('input', updateRepeatHint);
$('#f-monthmode').onchange = updateRepeatHint;
$('#f-bydays').addEventListener('click', (e) => {
  const b = e.target.closest('.bd');
  if (!b) return;
  b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
  updateRepeatHint();
});
$('#f-template').onchange = (e) => { applyTemplate(e.target.value); e.target.value = ''; };
$('#btn-save-template').onclick = saveAsTemplate;
$('#f-date').onchange = () => {
  const k = $('#f-date').value, prev = $('#f-date').dataset.prev;
  if (!k) return;
  if ($('#f-enddate').value && $('#f-enddate').value <= k) $('#f-enddate').value = '';
  // 新しい予定では、選んでいた曜日も日付と一緒に動かす
  if (!state.edit.seriesStart && prev) {
    const p = pressedDays();
    if (p.length === 1 && p[0] === fromKey(prev).getDay()) renderByDays([fromKey(k).getDay()]);
  }
  fillMonthMode(k, $('#f-monthmode').value);
  $('#f-date').dataset.prev = k;
  updateRepeatHint();
};

// カテゴリ編集ダイアログ
$('#btn-cat-add').onclick = () => {
  const used = new Set($$('#cats-rows input[type=color]').map((i) => i.value));
  const color = ['#13a3b5', '#d64f9a', '#8a6d3b', '#3bb54a', '#5b6bd8'].find((c) => !used.has(c)) || '#888888';
  $('#cats-rows').insertAdjacentHTML('beforeend', catRowHTML({ name: '', color }));
  $('#cats-rows .cat-row:last-child input[type=text]').focus();
};
$('#cats-rows').addEventListener('click', (e) => { if (e.target.closest('[data-cat-del]')) e.target.closest('.cat-row').remove(); });
$('#btn-cats-save').onclick = saveCats;
$('#btn-cats-cancel').onclick = () => $('#dlg-cats').close();

// 表示の設定 (変えたらすぐ反映)
$('#dlg-settings').addEventListener('change', saveSettings);

// 一行入力 (PCはサイドバー、スマホは＋ボタンのシート)
mountQuickAdd($('#qa-side'));
mountQuickAdd($('#qa-sheet'), { onAfter: () => $('#dlg-quick').close() });
$('#btn-quick-close').onclick = () => $('#dlg-quick').close();
// ダイアログの外側 (暗い部分) を押して離したときだけ閉じる。中の余白や、入力欄から外へのドラッグでは閉じない
$$('dialog').forEach((d) => {
  const outside = (e) => {
    const r = d.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let downOutside = false;
  d.addEventListener('pointerdown', (e) => { downOutside = e.target === d && outside(e); });
  d.addEventListener('click', (e) => {
    if (downOutside && e.target === d && outside(e)) d.close();
    downOutside = false;
  });
});

/* ---------- メニュー ---------- */
$('#btn-menu').onclick = (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; };
document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) $('#menu').hidden = true; });
$('#btn-export').onclick = () => {
  const data = { app: 'calendar', version: 3, events: state.events, todos: state.todos, templates: state.templates, categories: state.cats, settings: state.settings };
  download(`calendar-${todayKey()}.json`, JSON.stringify(data, null, 2), 'application/json');
  $('#menu').hidden = true;
};
$('#btn-export-ics').onclick = () => {
  download(`calendar-${todayKey()}.ics`, toICS(state.events, state.cats), 'text/calendar');
  $('#menu').hidden = true;
  toast('.ics ファイルを書き出しました (Googleカレンダーなどで読み込めます)');
};
$('#file-import').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  $('#menu').hidden = true;
  if (!file) return;
  try {
    const text = await file.text();
    const ids = new Set(state.events.map((x) => x.id));
    if (/\.ics$/i.test(file.name) || text.trimStart().startsWith('BEGIN:VCALENDAR')) {
      const evs = parseICS(text).filter((x) => !ids.has(x.id));
      mutate(`${evs.length}件の予定を読み込みました`, () => {
        for (const ev of evs) {
          const cat = ev.categoryName && state.cats.find((c) => c.name === ev.categoryName);
          delete ev.categoryName;
          ev.category = cat ? cat.id : (catById('other') || state.cats[0]).id;
          state.events.push(ev);
        }
      });
    } else {
      const data = JSON.parse(text);
      const evs = (Array.isArray(data) ? data : data.events || []).filter((x) => x && x.title && x.date && !ids.has(x.id));
      mutate(`${evs.length}件の予定を読み込みました`, () => {
        if (!Array.isArray(data)) {
          for (const c of data.categories || []) if (!catById(c.id)) state.cats.push(c);
          const tIds = new Set(state.todos.map((x) => x.id));
          state.todos.push(...(data.todos || []).filter((x) => !tIds.has(x.id)));
          const pIds = new Set(state.templates.map((x) => x.id));
          state.templates.push(...(data.templates || []).filter((x) => !pIds.has(x.id)));
        }
        for (const x of evs) {
          const c = catById(x.category) || state.cats.find((c) => c.color === x.color) || catById('other') || state.cats[0];
          state.events.push({ id: x.id || uid(), exdates: [], endDate: '', location: '', ...NO_REPEAT, ...x, category: c.id });
        }
      });
    }
    renderTemplateChips();
  } catch (err) {
    toast('読み込みに失敗しました: ' + err.message);
  }
};
$('#btn-settings').onclick = () => { $('#menu').hidden = true; openSettings(); };
$('#btn-help').onclick = () => { $('#menu').hidden = true; $('#dlg-help').showModal(); };
$('#btn-notify').onclick = async () => {
  $('#menu').hidden = true;
  if (!('Notification' in window)) return toast('このブラウザは通知に対応していません');
  const p = await Notification.requestPermission();
  toast(p === 'granted' ? '通知を有効にしました' : '通知は許可されませんでした (画面内で通知します)');
};
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
$('#btn-install').onclick = async () => {
  $('#menu').hidden = true;
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) return toast('すでにアプリとして開いています');
  if (installPrompt) { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; return; }
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  toast(ios ? 'Safariの共有ボタン → 「ホーム画面に追加」を選んでください' : 'ブラウザのメニュー → 「ホーム画面に追加」または「アプリをインストール」を選んでください');
};

/* ---------- キーボード ---------- */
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
  else if (k === 'd') setView('day');
  else if (k === 'l') setView('list');
  else if (k === 'y') setView('year');
  else if (k === 'n') { e.preventDefault(); openEditor(); }
  else if (k === 'q') { e.preventDefault(); if (isMobile()) $('#fab').click(); else qaMounts[0].input.focus(); }
  else if (k === '/') { e.preventDefault(); $('#search').focus(); }
});

/* =========================================================
 *  リマインダー (ページを開いている間だけ動作)
 * ========================================================= */
function checkReminders() {
  const now = new Date();
  const fired = safeGet(KEYS.fired, {});
  for (const off of [0, 1]) {
    const day = addDays(now, off), k = toKey(day);
    for (const e of state.events) {
      if (e.remind === '' || e.remind == null || !startsOn(e, k)) continue;
      const startMin = e.allDay ? 9 * 60 : toMin(e.start);
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, startMin - Number(e.remind));
      const tag = `${e.id}@${k}`;
      if (fired[tag] || now < at || now - at > 10 * 60 * 1000) continue;
      fired[tag] = 1;
      const body = `${fmtMD(k)} ${timeLabel(e)}${e.location ? ' @' + e.location : ''}`;
      if ('Notification' in window && Notification.permission === 'granted') new Notification(e.title, { body, icon: 'icons/icon-192.png' });
      else toast(`🔔 ${e.title} (${body})`);
    }
  }
  safeSet(KEYS.fired, fired);
}

/* =========================================================
 *  起動
 * ========================================================= */
if (!state.events.length && safeGet('calendar.seeded', false) === false) {
  state.events.push({
    id: uid(), title: 'カレンダーへようこそ！クリックで編集できます', date: todayKey(), endDate: '', allDay: true, start: '', end: '',
    ...NO_REPEAT, remind: '', location: '', memo: '予定はブラウザに自動保存されます。ドラッグ (スマホは長押し) で別の日へ移動できます。',
    category: 'private', exdates: [], countdown: false,
  });
  safeSet('calendar.seeded', true);
  saveAll();
}
applySettings();
renderTemplateChips();
render();
checkReminders();
setInterval(checkReminders, 30 * 1000);
setInterval(() => {
  if ((state.view === 'week' || state.view === 'day') && !drag.active) renderCalendar();
}, 60 * 1000);

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !document.querySelector('dialog[open]')) render(); });
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 150); });
