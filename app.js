'use strict';
/* カレンダー本体 — util.js / holidays.js / quickadd.js / ics.js を先に読み込むこと */

/* =========================================================
 *  データと状態
 * ========================================================= */
const KEYS = {
  events: 'calendar.events.v1', todos: 'calendar.todos.v1', templates: 'calendar.templates.v1',
  cats: 'calendar.categories.v1', fired: 'calendar.fired.v1', view: 'calendar.view',
};
const DEFAULT_CATS = [
  { id: 'work', name: '仕事', color: '#3b7ddd', visible: true },
  { id: 'private', name: 'プライベート', color: '#2e9e6a', visible: true },
  { id: 'family', name: '家族', color: '#d9822b', visible: true },
  { id: 'important', name: '大事', color: '#d0453b', visible: true },
  { id: 'hobby', name: '趣味', color: '#8e5bd8', visible: true },
  { id: 'other', name: 'その他', color: '#6b7076', visible: true },
];
const REPEAT_LABEL = { daily: '毎日', weekdays: '平日', weekly: '毎週', monthly: '毎月', yearly: '毎年' };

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
  edit: null,
};
if (!['month', 'week', 'year'].includes(state.view)) state.view = 'month';

// 古いデータ (色だけでカテゴリなし) を変換
for (const e of state.events) {
  if (!e.category) {
    const c = state.cats.find((c) => c.color.toLowerCase() === String(e.color || '').toLowerCase());
    e.category = c ? c.id : (state.cats.find((c) => c.id === 'other') || state.cats[0]).id;
  }
  e.exdates ||= [];
  e.repeat ||= 'none';
  e.endDate ||= '';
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

/* その日に「始まる」か (繰り返し対応) */
function startsOn(ev, k) {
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
  return [ev.title, ev.memo, catById(ev.category)?.name].some((x) => (x || '').toLowerCase().includes(q));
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
 *  描画
 * ========================================================= */
function render() {
  $$('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  $('#calendar').dataset.view = state.view;
  const c = state.cursor;
  if (state.view === 'month') {
    $('#title').textContent = `${c.getFullYear()}年 ${c.getMonth() + 1}月`;
    renderMonth();
  } else if (state.view === 'week') {
    const s = startOfWeek(c), e = addDays(s, 6);
    $('#title').textContent = s.getMonth() === e.getMonth()
      ? `${s.getFullYear()}年 ${s.getMonth() + 1}月 ${s.getDate()}–${e.getDate()}日`
      : `${s.getFullYear()}年 ${s.getMonth() + 1}/${s.getDate()} – ${e.getMonth() + 1}/${e.getDate()}`;
    renderWeek();
  } else {
    $('#title').textContent = `${c.getFullYear()}年`;
    renderYear();
  }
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
const dragAttr = (e) => (isRepeating(e) ? '' : 'data-drag="event"');

function chipHTML(e, k) {
  const timed = e.allDay ? '' : ' timed';
  const t = e.allDay ? '' : `<span class="t">${e.start}</span>`;
  return `<div class="chip${timed}" ${dragAttr(e)} data-id="${e.id}" data-date="${k}" style="background:${colorOf(e)};--c:${colorOf(e)}" title="${esc(timeLabel(e) + ' ' + e.title)}">${t}${esc(e.title)}</div>`;
}

/* ---------- 月表示 ---------- */
function renderMonth() {
  const c = state.cursor;
  const first = new Date(c.getFullYear(), c.getMonth(), 1);
  const start = startOfWeek(first);
  const weeks = Math.ceil((first.getDay() + new Date(c.getFullYear(), c.getMonth() + 1, 0).getDate()) / 7);
  const mobile = window.innerWidth < 640;
  const maxItems = mobile ? 3 : 4;
  const BAR_H = mobile ? 14 : 18, HEAD_H = mobile ? 26 : 30, MAX_LANES = 3;
  const visible = state.events.filter(isVisible);
  const multi = visible.filter((e) => spanOf(e) > 0);

  let html = '<div class="weekdays">' + WEEK.map((w, i) => `<div class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</div>`).join('') + '</div>';
  html += `<div class="month" style="--weeks:${weeks}">`;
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
      const room = Math.max(0, maxItems - lanes);
      const more = Math.max(0, singles.length - room) + hiddenSegs[i];
      const hn = holidayName(k);
      html += `<div class="${cls.join(' ')}" data-date="${k}">
        <div class="cell-head"><span class="num">${d.getDate()}</span>${hn ? `<span class="hname">${hn}</span>` : ''}</div>
        ${lanes ? `<div style="height:${lanes * BAR_H}px;flex:none"></div>` : ''}
        ${singles.slice(0, room).map((e) => chipHTML(e, k)).join('')}
        ${more ? `<div class="more">+${more}件</div>` : ''}
      </div>`;
    }
    for (const sg of segs.filter((x) => x.lane < MAX_LANES)) {
      const col = colorOf(sg.e);
      html += `<div class="bar-ev${sg.contL ? ' cont-l' : ''}${sg.contR ? ' cont-r' : ''}" ${dragAttr(sg.e)} data-id="${sg.e.id}" data-date="${sg.occ}"
        style="top:${HEAD_H + sg.lane * BAR_H}px;left:calc(${(sg.s / 7) * 100}% + 3px);width:calc(${((sg.en - sg.s + 1) / 7) * 100}% - 6px);height:${BAR_H - 2}px;background:${col}"
        title="${esc(whenLabel(sg.e, sg.occ) + ' ' + sg.e.title)}">${esc(sg.e.title)}</div>`;
    }
    html += '</div>';
  }
  html += '</div>';
  $('#calendar').innerHTML = html;
}

/* ---------- 週表示 ---------- */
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
  const tk = todayKey();
  let html = '<div class="week"><div class="wh" style="cursor:default"></div>';
  for (const d of days) {
    const k = toKey(d), hn = holidayName(k);
    html += `<div class="wh ${dayClasses(d, k).join(' ')}${k === state.selected ? ' selected' : ''}" data-date="${k}"><div class="w">${WEEK[d.getDay()]}</div><div class="d">${d.getDate()}</div>${hn ? `<span class="hname">${hn}</span>` : ''}</div>`;
  }
  html += '<div class="allday-label">終日</div>';
  for (const d of days) {
    const k = toKey(d);
    html += `<div class="allday" data-date="${k}">${eventsOn(k).filter((e) => e.allDay || spanOf(e) > 0).map((e) => chipHTML(e, k)).join('')}</div>`;
  }
  html += '<div class="hours">' + [...Array(24)].map((_, h) => `<div class="hour-label">${h === 0 ? '' : h + ':00'}</div>`).join('') + '</div>';
  for (const d of days) {
    const k = toKey(d);
    const items = layoutDay(eventsOn(k).filter((e) => !e.allDay && spanOf(e) === 0));
    html += `<div class="day-col${k === tk ? ' today' : ''}" data-date="${k}">`;
    for (const it of items) {
      const top = (it.s / 60) * 48, h = Math.max(((it.en - it.s) / 60) * 48 - 2, 18);
      const w = 100 / it.lanes;
      html += `<div class="ev" ${dragAttr(it.e)} data-id="${it.e.id}" data-date="${k}" style="top:${top}px;height:${h}px;left:calc(${w * it.lane}% + 2px);width:calc(${w}% - 4px);background:${colorOf(it.e)}">
        <div class="t">${timeLabel(it.e)}</div><div>${esc(it.e.title)}</div></div>`;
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

/* ---------- 小さな月カレンダー (年表示とサイドバー) ---------- */
function miniMonthHTML(y, m, { header, busy, showOther = false } = {}) {
  const first = new Date(y, m, 1), start = startOfWeek(first);
  const tk = todayKey();
  let h = `<div class="mm">${header ?? `<div class="mm-title">${m + 1}月</div>`}<div class="mm-grid">`;
  h += WEEK.map((w, i) => `<span class="mm-w ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</span>`).join('');
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i), k = toKey(d);
    const other = d.getMonth() !== m;
    if (other && !showOther) { h += '<span></span>'; continue; }
    const cls = ['mm-day', ...dayClasses(d, k)];
    if (other) cls.push('other');
    if (k === state.selected) cls.push('selected');
    if (busy && busy.has(k)) cls.push('busy');
    if (k === tk) cls.push('today');
    h += `<button type="button" class="${cls.join(' ')}" data-mini="${k}" aria-label="${d.getMonth() + 1}月${d.getDate()}日${holidayName(k) ? ' ' + holidayName(k) : ''}"${holidayName(k) ? ` title="${holidayName(k)}"` : ''}>${d.getDate()}</button>`;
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
  const rep = isRepeating(e) ? ` ・🔁${REPEAT_LABEL[e.repeat]}` : '';
  return `<li class="item" ${dragAttr(e)} data-id="${e.id}" data-date="${k}"><span class="bar" style="background:${colorOf(e)}"></span>
    <div><div class="name">${esc(e.title)}</div><div class="meta">${when}${rep}${e.memo ? ' ・' + esc(e.memo.split('\n')[0].slice(0, 40)) : ''}</div></div></li>`;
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
  const hn = holidayName(k);
  $('#side-day').innerHTML = `<section>
    <div class="day-title">${d.getMonth() + 1}月${d.getDate()}日 (${WEEK[d.getDay()]})</div>
    ${hn ? `<div class="day-sub">${hn}</div>` : '<div style="height:8px"></div>'}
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
  const rep = p.repeat !== 'none' ? ` ・🔁${REPEAT_LABEL[p.repeat]}` : '';
  return `<span class="dot" style="background:${cat?.color}"></span>${when} ${time}${rep} <b>${esc(p.title)}</b> <span class="muted">(${esc(cat?.name || '')})</span>`;
}

function eventFromParsed(p) {
  return {
    id: uid(), title: p.title, date: p.date, endDate: p.endDate || '', allDay: p.allDay, start: p.start, end: p.end,
    repeat: p.repeat, until: '', remind: '', memo: '', category: p.category || defaultCat(), exdates: [], countdown: false,
  };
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
    preview.innerHTML = p ? qaPreviewHTML(p)
      : '<span class="muted">日付・時刻・繰り返し・#カテゴリ をまとめて書けます (例: 12/27-12/30 帰省 / 毎週月曜 9時 朝会)</span>';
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
    openEditor(p ? { prefill: p, date: p.date } : {});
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
function syncFormVisibility() {
  $('#time-row').style.display = $('#f-allday').checked ? 'none' : '';
  $('#until-row').style.display = $('#f-repeat').value === 'none' ? 'none' : '';
  $('#f-cat-dot').style.background = catById($('#f-category').value)?.color || '#888';
}

function openEditor({ id = null, date = state.selected, start = null, prefill = null, todoId = null } = {}) {
  const ev = id ? state.events.find((e) => e.id === id) : null;
  state.edit = { id, date, todoId };
  $('#dlg-title').textContent = ev ? '予定を編集' : '予定を追加';
  $('#btn-delete').style.display = ev ? '' : 'none';
  fillTemplateSelect();
  const src = ev || prefill || {};
  let st = src.start, en = src.end;
  if (!st) {
    const h = start ?? Math.min(new Date().getHours() + 1, 23);
    st = `${pad(h)}:00`;
    en = h >= 23 ? '23:55' : `${pad(h + 1)}:00`;
  }
  $('#f-title').value = src.title || '';
  $('#f-date').value = src.date || date;
  $('#f-enddate').value = src.endDate || '';
  $('#f-allday').checked = ev || prefill ? !!src.allDay : false;
  $('#f-start').value = st;
  $('#f-end').value = en || st;
  $('#f-repeat').value = src.repeat || 'none';
  $('#f-until').value = src.until || '';
  $('#f-remind').value = src.remind ?? '';
  $('#f-memo').value = src.memo || '';
  $('#f-countdown').checked = !!src.countdown;
  fillCategorySelect($('#f-category'), src.category);
  syncFormVisibility();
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
  return {
    title: $('#f-title').value.trim(), date, endDate, allDay,
    start: allDay ? '' : start, end: allDay ? '' : end,
    repeat: $('#f-repeat').value,
    until: $('#f-repeat').value === 'none' ? '' : $('#f-until').value,
    remind: $('#f-remind').value,
    memo: $('#f-memo').value.trim(),
    category: $('#f-category').value,
    countdown: $('#f-countdown').checked,
  };
}

function submitForm() {
  const data = readForm();
  if (!data.title || !data.date) return;
  const { id, todoId } = state.edit;
  $('#dlg').close();
  mutate(id ? '予定を更新しました' : `「${data.title}」を追加しました`, () => {
    if (id) Object.assign(state.events.find((e) => e.id === id), data);
    else state.events.push({ id: uid(), exdates: [], ...data });
    if (todoId) state.todos = state.todos.filter((t) => t.id !== todoId);
    state.selected = data.date;
    state.cursor = fromKey(data.date);
    state.miniCursor = null;
  });
}

function deleteCurrent() {
  const ev = state.events.find((e) => e.id === state.edit.id);
  if (!ev) return;
  let onlyThis = false;
  if (isRepeating(ev)) {
    onlyThis = confirm(`繰り返しの予定です。\n\nOK → ${fmtMD(state.edit.date)} の分だけ削除\nキャンセル → すべての繰り返しを削除`);
  }
  $('#dlg').close();
  mutate('予定を削除しました', () => {
    if (onlyThis) ev.exdates = [...(ev.exdates || []), state.edit.date];
    else state.events = state.events.filter((e) => e.id !== ev.id);
  });
}

function saveAsTemplate() {
  const d = readForm();
  if (!d.title) { toast('先にタイトルを入力してください'); return; }
  mutate(`「${d.title}」をテンプレートに保存しました`, () => {
    state.templates.push({ id: uid(), title: d.title, allDay: d.allDay, start: d.start, end: d.end, category: d.category, memo: d.memo });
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
    el, kind: el.dataset.drag, id: el.dataset.id || el.dataset.todo,
    grabDate: el.classList.contains('bar-ev') ? dateUnder(x, y) || el.dataset.date : el.dataset.date,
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
function doDrop(src, target, y) {
  const date = target.dataset.date;
  if (!date) return;
  const isCol = target.classList.contains('day-col');
  if (src.kind === 'todo') {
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
  if (!ev || isRepeating(ev)) return;
  mutate('予定を移動しました', () => {
    if (isCol) {
      const dur = !ev.allDay && ev.start && ev.end ? Math.max(15, toMin(ev.end) - toMin(ev.start)) : 60;
      const m = minutesAt(target, y, ev.allDay ? 0 : src.offsetY);
      const shift = daysBetween(ev.date, date);
      ev.date = date;
      if (ev.endDate) ev.endDate = addDaysKey(ev.endDate, shift);
      ev.allDay = false;
      ev.start = fromMin(m);
      ev.end = fromMin(Math.min(m + dur, 23 * 60 + 55));
    } else {
      const shift = daysBetween(src.grabDate || ev.date, date);
      ev.date = addDaysKey(ev.date, shift);
      if (ev.endDate) ev.endDate = addDaysKey(ev.endDate, shift);
      if (target.classList.contains('allday') && !ev.allDay) { ev.allDay = true; ev.start = ''; ev.end = ''; }
    }
    state.selected = ev.date;
  });
}

document.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  const el = e.target.closest('[data-drag]');
  if (!el || e.target.closest('input, button')) return;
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
  if (!el || e.target.closest('input, button')) return;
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
  if (state.view === 'month') state.cursor = new Date(c.getFullYear(), c.getMonth() + dir, 1);
  else if (state.view === 'week') state.cursor = addDays(c, dir * 7);
  else state.cursor = new Date(c.getFullYear() + dir, c.getMonth(), 1);
  state.miniCursor = null;
  render();
  if (state.view !== 'week') $('#calendar').scrollTop = 0;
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
  if (v !== 'week') $('#calendar').scrollTop = 0;
}
const isMobile = () => window.innerWidth <= 640;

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
  const mini = e.target.closest('[data-mini]');
  if (mini) { state.selected = mini.dataset.mini; setView('month'); return; }
  const evEl = e.target.closest('[data-id]');
  if (evEl) { state.selected = evEl.dataset.date; openEditor({ id: evEl.dataset.id, date: evEl.dataset.date }); return; }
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
$('#f-allday').onchange = syncFormVisibility;
$('#f-repeat').onchange = syncFormVisibility;
$('#f-category').onchange = syncFormVisibility;
$('#f-template').onchange = (e) => { applyTemplate(e.target.value); e.target.value = ''; };
$('#btn-save-template').onclick = saveAsTemplate;
$('#f-date').onchange = () => { if ($('#f-enddate').value && $('#f-enddate').value <= $('#f-date').value) $('#f-enddate').value = ''; };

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

// 一行入力 (PCはサイドバー、スマホは＋ボタンのシート)
mountQuickAdd($('#qa-side'));
mountQuickAdd($('#qa-sheet'), { onAfter: () => $('#dlg-quick').close() });
$('#btn-quick-close').onclick = () => $('#dlg-quick').close();
// ダイアログの外側をタップしたら閉じる
$$('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

/* ---------- メニュー ---------- */
$('#btn-menu').onclick = (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; };
document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) $('#menu').hidden = true; });
$('#btn-export').onclick = () => {
  const data = { app: 'calendar', version: 2, events: state.events, todos: state.todos, templates: state.templates, categories: state.cats };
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
          state.events.push({ id: x.id || uid(), exdates: [], repeat: 'none', endDate: '', ...x, category: c.id });
        }
      });
    }
    renderTemplateChips();
  } catch (err) {
    toast('読み込みに失敗しました: ' + err.message);
  }
};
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
      const body = `${fmtMD(k)} ${timeLabel(e)}`;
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
    repeat: 'none', until: '', remind: '', memo: '予定はブラウザに自動保存されます。ドラッグ (スマホは長押し) で別の日へ移動できます。',
    category: 'private', exdates: [], countdown: false,
  });
  safeSet('calendar.seeded', true);
  saveAll();
}
renderTemplateChips();
render();
checkReminders();
setInterval(checkReminders, 30 * 1000);
setInterval(() => { if (state.view === 'week' && !drag.active) renderWeek(); }, 60 * 1000);

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !document.querySelector('dialog[open]')) render(); });
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 150); });
