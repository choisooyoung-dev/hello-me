// 서버 대신 이 브라우저(localStorage)에 저장한다. 기록은 이 기기·이 브라우저 밖으로 나가지 않는다.
// 페이지 코드는 local('/api/...') 를 fetch 처럼 부른다.
const KEY = 'helloMe.v1';
const MOOD_LIST = ['😫', '😞', '😐', '🙂', '😄']; // 값 1~5 (화면엔 숫자 안 보임)
const TAG_LIST = ['기상', '취침', '할 일 함', '할 일 못 함', '10초 룰'];
const TODO_ST = { open: '⬜', done: '✅', notDone: '❌' };
const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
const D_MS = 86400e3;

function loadDb() {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (j && Array.isArray(j.entries) && Array.isArray(j.todos)) return { events: [], ...j };
  } catch {}
  return { entries: [], todos: [], events: [] };
}
let db = loadDb();
function saveDb() { localStorage.setItem(KEY, JSON.stringify(db)); }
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
  const okTags = TAG_LIST.filter((t) => tags.includes(t));
  if (mood && !MOOD_LIST.includes(mood)) throw new Error('감정 값 오류');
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
function minutes(t) { if (!/^\d\d:\d\d$/.test(t)) return null; const [h, m] = t.split(':').map(Number); return h * 60 + m; }
function hhmm(min) { min = ((Math.round(min) % 1440) + 1440) % 1440; return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`; }
function avgT(list, night) {
  const xs = list.map((x) => minutes(x.time)).filter((v) => v !== null).map((v) => (night && v < 720 ? v + 1440 : v));
  return xs.length ? hhmm(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
}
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
    wake: avgT(tag('기상'), false), sleep: avgT(tag('취침'), true),
    done: tag('할 일 함').length, notDone: tag('할 일 못 함').length, tenSec: tag('10초 룰').length,
  };
}
function todoStats(list) {
  const n = (s) => list.filter((x) => x.status === s).length;
  return { total: list.length, done: n('done'), notDone: n('notDone'), open: n('open') };
}
// 1회차 시작 = 처음 기록한 날 (그 뒤에 지난 날짜를 넣어도 밀리지 않게 저장해 둔다)
function startDay() {
  if (!db.start && db.entries.length) { db.start = today(); saveDb(); }
  return db.start || null;
}
function rounds() {
  const start = startDay();
  if (!start) return { start: null, rounds: [] };
  const es = db.entries, ts = db.todos, t = today(), out = [];
  for (let n = 1; ; n++) {
    const from = plusDays(start, (n - 1) * 14);
    if (from > t) break;
    const mid = plusDays(from, 7), to = plusDays(from, 13);
    const inR = (a, b) => es.filter((x) => x.date >= a && x.date <= b);
    const todoR = (a, b) => todoStats(ts.filter((x) => x.date >= a && x.date <= b));
    out.push({
      n, from, to, reportDay: plusDays(from, 14), finished: t > to,
      day: Math.min(Math.round((Date.parse(t) - Date.parse(from)) / D_MS) + 1, 14),
      observe: { from, to: plusDays(from, 6), ...stats(inR(from, plusDays(from, 6))), todo: todoR(from, plusDays(from, 6)) },
      act: { from: mid, to, ...stats(inR(mid, to)), todo: todoR(mid, to) },
    });
  }
  return { start, rounds: out };
}
function mondayOf(ymd) { const d = new Date(ymd + 'T00:00:00Z').getUTCDay(); return plusDays(ymd, -((d + 6) % 7)); }
function todoWeeks() {
  const t = today(), map = new Map([[mondayOf(t), []]]);
  for (const x of db.todos) { const w = mondayOf(x.date); if (!map.has(w)) map.set(w, []); map.get(w).push(x); }
  return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]))
    .map(([from, list]) => ({ from, to: plusDays(from, 6), current: from === mondayOf(t), ...todoStats(list) }));
}

// 일정: 날짜 + (시간) + 제목. 시간을 비우면 하루 종일.
function checkEvent({ date, time, title }) {
  const t = cleanText(title, ' ');
  if (!t) throw new Error('일정 제목을 적어 줘');
  if (time && !/^\d{2}:\d{2}$/.test(time)) throw new Error('시간 오류');
  return { date: checkDate(date), time: time || '', title: t };
}
const eventsOut = () => [...db.events].sort((a, b) => (a.date + (a.time || '00:00')).localeCompare(b.date + (b.time || '00:00')) || (a.time ? 1 : 0) - (b.time ? 1 : 0));

// ── 바꾸기 ──
function findIn(arr, id) { const i = arr.findIndex((x) => x.id === id); if (i < 0) throw new Error('찾을 수 없음 (새로고침)'); return i; }

function handle(method, url, body) {
  if (url === '/api/entries') {
    if (method === 'GET') return entriesOut();
    if (method === 'POST') { db.entries.push({ id: newId(), ...validate(body) }); }
    else if (method === 'PUT') { const i = findIn(db.entries, body.id); db.entries[i] = { id: body.id, ...validate(body) }; }
    else if (method === 'DELETE') { db.entries.splice(findIn(db.entries, body.id), 1); }
    startDay(); saveDb(); return { saved: true, pushed: true };
  }
  if (url === '/api/rounds') return rounds();
  if (url === '/api/todos') {
    if (method === 'GET') return { todos: todosOut(), weeks: todoWeeks() };
    if (method === 'POST') {
      const text = cleanText(body.text, ' ');
      if (!text) throw new Error('할 일을 적어 줘');
      db.todos.push({ id: newId(), seq: Date.now(), date: checkDate(body.date), time: '', status: 'open', text, at: '' });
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
    } else if (method === 'DELETE') { db.todos.splice(findIn(db.todos, body.id), 1); }
    saveDb(); return { saved: true };
  }
  if (url === '/api/events') {
    if (method === 'GET') return eventsOut();
    if (method === 'POST') db.events.push({ id: newId(), ...checkEvent(body) });
    else if (method === 'PUT') { const i = findIn(db.events, body.id); db.events[i] = { id: body.id, ...checkEvent(body) }; }
    else if (method === 'DELETE') db.events.splice(findIn(db.events, body.id), 1);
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
  let n = 0;
  for (const e of j.entries) if (okId(e.id)) { try { db.entries.push({ id: e.id, ...validate({ ...e, text: String(e.text || '').replace(/<br>/g, '\n') }) }); n++; } catch {} }
  for (const t of j.todos) if (okId(t.id) && TODO_ST[t.status]) { db.todos.push({ id: t.id, seq: Number(t.seq) || Date.now(), date: checkDate(t.date), status: t.status, time: /^\d\d:\d\d$/.test(t.time) ? t.time : '', text: cleanText(t.text, ' '), at: /^\d\d:\d\d$/.test(t.at) ? t.at : '' }); n++; }
  for (const v of j.events || []) if (okId(v.id)) { try { db.events.push({ id: v.id, ...checkEvent(v) }); n++; } catch {} }
  if (j.start && (!db.start || j.start < db.start)) db.start = checkDate(j.start);
  saveDb();
  return n;
}
function wipeAll() { db = { entries: [], todos: [], events: [] }; saveDb(); }
