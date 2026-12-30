// 서버 대신 이 브라우저(localStorage)에 저장한다. 구글 드라이브에 연결하면 sync.js 가 드라이브와 맞춘다.
// 페이지 코드는 local('/api/...') 를 fetch 처럼 부른다.
// 맞추기용: 항목마다 u(마지막으로 바꾼 시각 ms), 지운 항목은 gone[id] = 지운 시각, 태그는 tagAt / tagGone.
const KEY = 'helloMe.v1';
const MOOD_LIST = ['😫', '😞', '😐', '🙂', '😄']; // 값 1~5 (화면엔 숫자 안 보임)
const TAG_LIST = ['할 일 함', '할 일 못 함']; // 기본 태그. 그 밖의 태그는 사용자가 만든다 (db.tags)
function cleanTag(t) {
  const x = String(t || '').trim().replace(/[|,]/g, ' ').replace(/\s+/g, ' ');
  return x.length >= 1 && x.length <= 20 ? x : '';
}
const TODO_ST = { open: '⬜', done: '✅', notDone: '❌' };
const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
const D_MS = 86400e3;

function loadDb() {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (j && Array.isArray(j.entries) && Array.isArray(j.todos)) return { ...emptyDb(), ...j };
  } catch {}
  return emptyDb();
}
function emptyDb() { return { entries: [], todos: [], events: [], tags: [], gone: {}, tagAt: {}, tagGone: {} }; }
let db = loadDb();
// changed = 사용자가 바꾼 것 (드라이브에서 받아 온 것은 false)
function saveDb(changed = true) { localStorage.setItem(KEY, JSON.stringify(db)); if (changed) window.onDbChanged?.(); }
const stamp = () => Date.now();
// 브라우저가 공간이 부족할 때 마음대로 지우지 않게 부탁 (지원하는 브라우저만)
navigator.storage?.persist?.();

const kstNow = () => new Date(Date.now() + 9 * 3600e3).toISOString();
const today = () => kstNow().slice(0, 10);
const nowHM = () => kstNow().slice(11, 16);
const plusDays = (ymd, n) => new Date(Date.parse(ymd) + n * D_MS).toISOString().slice(0, 10);
const dayOf = (ymd) => DAY_NAMES[new Date(ymd + 'T00:00:00Z').getUTCDay()];
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
const cleanText = (t, nl = '<br>') => String(t || '').trim().replace(/\|/g, '/').replace(/\r?\n/g, nl);

function checkDate(date) {
  date = date || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new Error('날짜 오류');
  return date;
}

function validate({ date, time, mood, tags = [], text }) {
  const okTags = [...new Set((Array.isArray(tags) ? tags : []).map(cleanTag).filter(Boolean))];
  if (mood && !MOOD_LIST.includes(mood)) throw new Error('감정 값 오류');
  if (okTags.includes('할 일 함') && okTags.includes('할 일 못 함')) throw new Error('할 일 함과 할 일 못 함은 같이 고를 수 없어요');
  if (!mood && !okTags.length) throw new Error('감정이나 태그를 선택');
  date = checkDate(date);
  time = time || (date === today() ? nowHM() : '--:--');
  if (!/^(\d{2}:\d{2}|--:--)$/.test(time)) throw new Error('시간 오류');
  const value = MOOD_LIST.indexOf(mood) + 1;
  return { date, day: dayOf(date), time, mood: mood || '', value: value || null, tags: okTags, text: cleanText(text) };
}

const byTime = (a, b) => (a.date + a.time).localeCompare(b.date + b.time);
const entriesOut = () => [...db.entries].sort(byTime).map((e) => ({ ...e, raw: e.id }));
const todosOut = () => [...db.todos].sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')) || a.seq - b.seq).map((t) => ({ ...t, day: dayOf(t.date), raw: t.id }));

// ── 통계 (로컬판 lib.js 와 같은 계산) ──
function nearestMood(avg) {
  return MOOD_LIST.reduce((a, b, i) => (Math.abs(i + 1 - avg) <= Math.abs(MOOD_LIST.indexOf(a) + 1 - avg) ? b : a));
}
function stats(list) {
  const moods = list.filter((x) => x.value);
  const avg = moods.length ? moods.reduce((s, x) => s + x.value, 0) / moods.length : null;
  const tag = (k) => list.filter((x) => x.tags.includes(k));
  const dist = Object.fromEntries([...MOOD_LIST].reverse().map((m) => [m, moods.filter((x) => x.mood === m).length]));
  return {
    days: new Set(list.map((x) => x.date)).size, count: list.length, moodCount: moods.length,
    moodAvg: avg === null ? null : Math.round(avg * 100) / 100, moodNearest: avg === null ? null : nearestMood(avg), dist,
    done: tag('할 일 함').length, notDone: tag('할 일 못 함').length,
  };
}
function todoStats(list) {
  const n = (s) => list.filter((x) => x.status === s).length;
  return { total: list.length, done: n('done'), notDone: n('notDone'), open: n('open') };
}
// 주 단위 (월~일): 지난주에 실제로 한 만큼이 이번 주 목표
function weekStats(from) {
  const to = plusDays(from, 6);
  const inR = (xs) => xs.filter((x) => x.date >= from && x.date <= to);
  return { from, to, ...stats(inR(db.entries)), todo: todoStats(inR(db.todos)) };
}
function weeks() {
  const t = today(), cur = mondayOf(t);
  return {
    thisWeek: { ...weekStats(cur), day: Math.round((Date.parse(t) - Date.parse(cur)) / D_MS) + 1 },
    lastWeek: weekStats(plusDays(cur, -7)),
  };
}
function mondayOf(ymd) { const d = new Date(ymd + 'T00:00:00Z').getUTCDay(); return plusDays(ymd, -((d + 6) % 7)); }
function todoWeeks() {
  const t = today(), map = new Map([[mondayOf(t), []]]);
  for (const x of db.todos) { const w = mondayOf(x.date); if (!map.has(w)) map.set(w, []); map.get(w).push(x); }
  return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]))
    .map(([from, list]) => ({ from, to: plusDays(from, 6), current: from === mondayOf(t), ...todoStats(list) }));
}

// 일정: 시작(날짜·시간) ~ 종료(날짜·시간) + 제목. 시간은 비워도 된다. 예전 일정(종료 없음)은 종료 = 시작 날짜.
function checkEvent({ date, time, endDate, endTime, status, title }) {
  const t = cleanText(title, ' ');
  if (!t) throw new Error('일정 제목을 적어 줘');
  for (const x of [time, endTime]) if (x && !/^\d{2}:\d{2}$/.test(x)) throw new Error('시간 오류');
  date = checkDate(date);
  endDate = endDate ? checkDate(endDate) : date;
  // 종료 시간이 없으면 날짜만 비교한다 (14:00 시작, 종료 시간 없음 = 그날 끝까지)
  if (time && endTime ? endDate + endTime < date + time : endDate < date) throw new Error('종료가 시작보다 앞이에요');
  if (status && !['open', 'done'].includes(status)) throw new Error('상태 오류');
  return { date, time: time || '', endDate, endTime: endTime || '', status: status || 'open', title: t };
}
const eventsOut = () => db.events.map((e) => ({ endDate: e.date, endTime: '', status: 'open', ...e })).sort((a, b) => (a.date + (a.time || '00:00')).localeCompare(b.date + (b.time || '00:00')) || (a.time ? 1 : 0) - (b.time ? 1 : 0));

// ── 바꾸기 ──
function findIn(arr, id) { const i = arr.findIndex((x) => x.id === id); if (i < 0) throw new Error('찾을 수 없음 (새로고침)'); return i; }

function handle(method, url, body) {
  if (url === '/api/entries') {
    if (method === 'GET') return entriesOut();
    if (method === 'POST') { db.entries.push({ id: newId(), ...validate(body), u: stamp() }); }
    else if (method === 'PUT') { const i = findIn(db.entries, body.id); db.entries[i] = { id: body.id, ...validate(body), u: stamp() }; }
    else if (method === 'DELETE') { db.entries.splice(findIn(db.entries, body.id), 1); db.gone[body.id] = stamp(); }
    saveDb(); return { saved: true, pushed: true };
  }
  if (url === '/api/weeks') return weeks();
  if (url === '/api/tags') {
    if (method !== 'GET') {
      const t = cleanTag(body.tag);
      if (!t) throw new Error('태그는 1~20자');
      if (method === 'POST') {
        if (TAG_LIST.includes(t) || db.tags.includes(t)) throw new Error('이미 있는 태그');
        db.tags.push(t); db.tagAt[t] = stamp();
      } else { db.tags = db.tags.filter((x) => x !== t); db.tagGone[t] = stamp(); }
      saveDb();
    }
    return { base: TAG_LIST, mine: db.tags };
  }
  if (url === '/api/todos/carry') {
    const to = checkDate(body.to);
    let moved = 0;
    for (const t of db.todos) if (t.status === 'open' && t.date < to) { t.date = to; t.seq = Date.now() + moved++; t.u = stamp(); }
    saveDb(); return { saved: true, moved };
  }
  if (url === '/api/todos') {
    if (method === 'GET') return { todos: todosOut(), weeks: todoWeeks() };
    if (method === 'POST') {
      const text = cleanText(body.text, ' ');
      if (!text) throw new Error('할 일을 적어 줘');
      db.todos.push({ id: newId(), seq: Date.now(), date: checkDate(body.date), time: '', status: 'open', text, at: '', u: stamp() });
    } else if (method === 'PUT') {
      const t = db.todos[findIn(db.todos, body.id)];
      if (body.status !== undefined) {
        if (!TODO_ST[body.status]) throw new Error('상태 오류');
        if (body.status !== t.status) t.at = body.status === 'open' ? '' : nowHM();
        t.status = body.status;
      }
      if (body.text !== undefined) { const x = cleanText(body.text, ' '); if (!x) throw new Error('할 일을 적어 줘'); t.text = x; }
      if (body.date !== undefined) { t.date = checkDate(body.date); t.seq = Date.now(); }
      if (body.time !== undefined) {
        if (body.time && !/^\d{2}:\d{2}$/.test(body.time)) throw new Error('시간 오류');
        t.time = body.time;
      }
      t.u = stamp();
    } else if (method === 'DELETE') { db.todos.splice(findIn(db.todos, body.id), 1); db.gone[body.id] = stamp(); }
    saveDb(); return { saved: true };
  }
  if (url === '/api/events') {
    if (method === 'GET') return eventsOut();
    if (method === 'POST') db.events.push({ id: newId(), ...checkEvent(body), u: stamp() });
    else if (method === 'PUT') { const i = findIn(db.events, body.id); db.events[i] = { id: body.id, ...checkEvent(body), u: stamp() }; }
    else if (method === 'DELETE') { db.events.splice(findIn(db.events, body.id), 1); db.gone[body.id] = stamp(); }
    saveDb(); return { saved: true };
  }
  throw new Error('not found');
}

// fetch 와 같은 모양으로 답한다
function local(url, opts = {}) {
  const method = opts.method || 'GET';
  let ok = true, data;
  try { data = handle(method, url, opts.body ? JSON.parse(opts.body) : {}); }
  catch (e) { ok = false; data = { error: e.message }; }
  return Promise.resolve({ ok, json: async () => JSON.parse(JSON.stringify(data)) });
}

// ── 내보내기·불러오기·전부 지우기 ──
function exportJson() {
  const blob = new Blob([JSON.stringify({ app: 'hello-me', version: 1, ...db }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `hello-me-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
// 같은 id 는 건너뛰고 합친다 (두 기기 기록을 합칠 수 있게)
function importJson(text) {
  const j = JSON.parse(text);
  if (!j || !Array.isArray(j.entries) || !Array.isArray(j.todos)) throw new Error('Hello, Me 파일이 아니에요');
  const okId = (id) => typeof id === 'string' && /^[\w.-]{1,64}$/.test(id) && !have.has(id) && !!have.add(id);
  const have = new Set([...db.entries, ...db.todos, ...db.events].map((x) => x.id));
  const before = new Map(db.todos.map((x) => [x.id, x]));
  let n = 0;
  const u = stamp();
  // 이미 있는 할 일: 파일 쪽 u 가 더 늦으면 날짜·글·체크를 바꾼다 (앱에서 이미 체크한 것은 건드리지 않는다). 다른 도구가 날짜를 옮길 때 쓴다.
  for (const t of j.todos) {
    const x = before.get(t.id);
    if (!x || x.status !== 'open' || !(Number(t.u) > (x.u || 0))) continue;
    try { const d = checkDate(t.date), tx = cleanText(t.text, ' '); const st = TODO_ST[t.status] ? t.status : x.status; if (tx && (x.date !== d || x.text !== tx || x.status !== st)) { x.date = d; x.text = tx; if (x.status !== st) { x.status = st; x.at = /^\d\d:\d\d$/.test(t.at) ? t.at : ''; } x.u = u; n++; } } catch {}
  }
  // 지운 할 일: gone = { id: 지운 시각 } 이 그 할 일의 u 보다 늦으면 지운다
  for (const [id, at] of Object.entries(j.gone && typeof j.gone === 'object' ? j.gone : {})) {
    const x = before.get(id);
    if (x && x.status === 'open' && Number(at) > (x.u || 0)) { db.todos.splice(db.todos.indexOf(x), 1); db.gone[id] = u; n++; }
  }
  for (const e of j.entries) if (okId(e.id)) { try { db.entries.push({ id: e.id, ...validate({ ...e, text: String(e.text || '').replace(/<br>/g, '\n') }), u }); n++; } catch {} }
  for (const t of j.todos) if (okId(t.id) && TODO_ST[t.status]) { db.todos.push({ id: t.id, seq: Number(t.seq) || Date.now(), date: checkDate(t.date), status: t.status, time: /^\d\d:\d\d$/.test(t.time) ? t.time : '', text: cleanText(t.text, ' '), at: /^\d\d:\d\d$/.test(t.at) ? t.at : '', u }); n++; }
  for (const v of j.events || []) if (okId(v.id)) { try { db.events.push({ id: v.id, ...checkEvent(v), u }); n++; } catch {} }
  for (const t of Array.isArray(j.tags) ? j.tags : []) { const x = cleanTag(t); if (x && !TAG_LIST.includes(x) && !db.tags.includes(x)) { db.tags.push(x); db.tagAt[x] = u; } }
  saveDb();
  return n;
}
// 이 브라우저만 비운다 (드라이브에 연결돼 있으면 다음에 맞출 때 드라이브 기록을 다시 받아 온다)
function wipeAll() { db = emptyDb(); saveDb(false); }

// ── 드라이브 기록과 합치기 ──
// 같은 id 는 u 가 더 늦은 쪽, 지운 기록(gone)이 그 항목보다 늦으면 지운다. 결과는 양쪽 어디서 합쳐도 같다.
function mergeDb(a, b) {
  const out = emptyDb();
  const maxMap = (x = {}, y = {}) => { const m = { ...x }; for (const [k, v] of Object.entries(y)) if (!(m[k] >= v)) m[k] = v; return m; };
  out.gone = maxMap(a.gone, b.gone);
  for (const kind of ['entries', 'todos', 'events']) {
    const m = new Map();
    for (const x of [...(a[kind] || []), ...(b[kind] || [])]) { const o = m.get(x.id); if (!o || (x.u || 0) > (o.u || 0)) m.set(x.id, x); }
    out[kind] = [...m.values()].filter((x) => !(out.gone[x.id] >= (x.u || 0)));
  }
  out.tagAt = maxMap(a.tagAt, b.tagAt);
  out.tagGone = maxMap(a.tagGone, b.tagGone);
  const tags = [...new Set([...(a.tags || []), ...(b.tags || [])])];
  out.tags = tags.filter((t) => !(out.tagGone[t] >= (out.tagAt[t] || 0)));
  return out;
}
function replaceDb(next) { db = { ...emptyDb(), ...next }; saveDb(false); }
