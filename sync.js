// 구글 드라이브와 연결. 기록은 그 사람 구글 드라이브의 앱 전용 폴더(appDataFolder)에 hello-me.json 하나로 둔다.
// 이 폴더는 이 앱만 읽고 쓸 수 있고, 드라이브 화면에는 보이지 않는다.
// 흐름: 「드라이브와 연결」 → 구글 로그인(토큰) → 드라이브 파일 받기 → mergeDb → 합친 결과를 이 브라우저와 드라이브에 저장.
// 연결된 뒤에는 기록을 바꿀 때마다 잠시 뒤 다시 연결한다. 토큰은 1시간 뒤 끝나서, 그때는 위쪽 안내의 버튼을 다시 누른다.
const GOOGLE_CLIENT_ID = '1035354821803-arjmn1b4jat05jtn8i5ag2dglkn36ja8.apps.googleusercontent.com'; // Google Cloud 에서 만든 웹 클라이언트 ID
const GD_SCOPE = 'https://www.googleapis.com/auth/drive.appdata openid email';
const GD_FILE = 'hello-me.json';
const GD_KEY = 'helloMe.gd';
const GD_TOKEN = 'helloMe.gdToken'; // 탭을 닫으면 사라짐 (sessionStorage)

const gd = {
  st: JSON.parse(localStorage.getItem(GD_KEY) || '{}'), // { on, email, fileId, last, dirty }
  token: JSON.parse(sessionStorage.getItem(GD_TOKEN) || 'null'), // { v, exp }
  busy: false,
  syncedThisTab: false,
  timer: null,
};
const gdSave = () => localStorage.setItem(GD_KEY, JSON.stringify(gd.st));
const gdHasToken = () => gd.token && gd.token.exp > Date.now() + 60e3;

function gdLoadLib() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = ok; s.onerror = () => bad(new Error('구글 로그인을 불러오지 못했어요'));
    document.head.appendChild(s);
  });
}
// 버튼을 누른 그 순간(같은 호출 안)에 로그인 창을 열어야 한다. 아이폰 사파리는 await 한 번만 끼어도 팝업을 막는다.
// 그래서 구글 로그인 라이브러리는 미리 불러 두고(연결돼 있으면 페이지 열 때, 아니면 메뉴를 열 때), 여기서는 기다리지 않는다.
function gdGetToken() {
  if (gdHasToken()) return Promise.resolve(gd.token.v);
  if (!window.google?.accounts?.oauth2) {
    gdLoadLib().catch(() => {});
    return Promise.reject(new Error('구글 로그인을 준비하고 있어요. 잠시 뒤 다시 눌러 주세요'));
  }
  return new Promise((ok, bad) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: GD_SCOPE,
      login_hint: gd.st.email || undefined,
      callback: (r) => {
        if (r.error) return bad(new Error(r.error === 'access_denied' ? '구글 연결을 취소했어요' : r.error));
        if (!google.accounts.oauth2.hasGrantedAllScopes(r, 'https://www.googleapis.com/auth/drive.appdata')) return bad(new Error('드라이브 권한을 허용해야 동기화할 수 있어요'));
        gd.token = { v: r.access_token, exp: Date.now() + (Number(r.expires_in) || 3600) * 1000 };
        sessionStorage.setItem(GD_TOKEN, JSON.stringify(gd.token));
        ok(gd.token.v);
      },
      error_callback: (e) => bad(new Error(e.type === 'popup_closed' ? '구글 로그인 창이 닫혔어요' : e.type === 'popup_failed_to_open' ? '로그인 창이 막혔어요. 사파리 설정에서 팝업 차단을 확인해 주세요' : '구글 로그인 창을 열지 못했어요')),
    });
    client.requestAccessToken({ prompt: gd.st.on ? '' : 'consent' });
  });
}
if (GOOGLE_CLIENT_ID && gd.st.on) gdLoadLib().catch(() => {});

async function gdFetch(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${gd.token.v}`, ...(opts.headers || {}) } });
  if (r.status === 401) { gd.token = null; sessionStorage.removeItem(GD_TOKEN); throw new Error('구글 로그인이 끝났어요. 다시 동기화해 주세요'); }
  if (!r.ok) {
    // 구글이 알려 준 이유를 같이 보여 준다
    let reason = '', text = '';
    try { const j = await r.json(); reason = j.error?.errors?.[0]?.reason || j.error?.status || ''; text = j.error?.message || ''; } catch {}
    if (/accessNotConfigured|SERVICE_DISABLED/.test(reason + text)) throw new Error(`Google Cloud 에서 Google Drive API 를 사용 설정해 주세요 (${r.status})`);
    if (/insufficientPermissions|PERMISSION_DENIED|scope/i.test(reason + text)) throw new Error(`드라이브 권한이 없어요. 연결할 때 드라이브 항목을 체크해 주세요 (${r.status})`);
    throw new Error(`드라이브 오류 (${r.status}${reason ? ' ' + reason : ''})${text ? ': ' + text.slice(0, 120) : ''}`);
  }
  return r;
}
async function gdFindFile() {
  const q = encodeURIComponent(`name='${GD_FILE}'`);
  const j = await (await gdFetch(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id)&pageSize=10`)).json();
  return j.files?.[0]?.id || null;
}
async function gdUpload(data) {
  const body = JSON.stringify({ app: 'hello-me', version: 1, ...data });
  if (gd.st.fileId) {
    try {
      await gdFetch(`https://www.googleapis.com/upload/drive/v3/files/${gd.st.fileId}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
      return;
    } catch (e) { if (!/\(404/.test(e.message)) throw e; gd.st.fileId = null; }
  }
  const b = 'hello-me-' + Math.random().toString(36).slice(2);
  const meta = JSON.stringify({ name: GD_FILE, parents: ['appDataFolder'], mimeType: 'application/json' });
  const multi = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
  const j = await (await gdFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body: multi })).json();
  gd.st.fileId = j.id;
}

// 연결: 받기 → 합치기 → 올리기
async function gdSync({ interactive = false } = {}) {
  if (gd.busy) return;
  if (!gdHasToken() && !interactive) { gdShow(); return; }
  const tokenP = gdGetToken(); // 기다리기 전에 바로 부른다 (위 설명)
  gd.busy = true; gdShow('동기화 중…');
  try {
    await tokenP;
    if (!gd.st.email) {
      try { gd.st.email = (await (await gdFetch('https://www.googleapis.com/oauth2/v3/userinfo')).json()).email || ''; } catch {}
    }
    if (!gd.st.fileId) gd.st.fileId = await gdFindFile();
    let remote = null;
    if (gd.st.fileId) {
      try { remote = await (await gdFetch(`https://www.googleapis.com/drive/v3/files/${gd.st.fileId}?alt=media`)).json(); }
      catch (e) { if (!/\(404/.test(e.message)) throw e; gd.st.fileId = null; }
    }
    const merged = remote ? mergeDb(db, remote) : db;
    const changedHere = JSON.stringify(merged) !== JSON.stringify(db);
    replaceDb(merged);
    await gdUpload(merged);
    Object.assign(gd.st, { on: true, last: Date.now(), dirty: false });
    gdSave();
    gd.syncedThisTab = true;
    if (changedHere) await window.helloRefresh?.();
    gdShow();
  } catch (e) {
    gdShow(null, e.message);
  } finally { gd.busy = false; }
}

// 기록을 바꾸면 (store.js saveDb 가 부름) 3초 뒤 연결한다
window.onDbChanged = () => {
  if (!gd.st.on) return;
  gd.st.dirty = true; gdSave();
  clearTimeout(gd.timer);
  gd.timer = setTimeout(() => gdSync(), 3000);
  gdShow();
};
// 다른 기기에서 쓴 것을 받으려고, 화면으로 돌아오면 (토큰이 있을 때만) 다시 연결한다
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && gd.st.on && gdHasToken()) gdSync(); });

function gdDisconnect() {
  if (gd.token) { try { google.accounts.oauth2.revoke(gd.token.v, () => {}); } catch {} }
  gd.token = null; sessionStorage.removeItem(GD_TOKEN);
  gd.st = {}; gdSave();
  gdShow();
}

// 화면: 위쪽 안내 줄(#syncBar)과 메뉴의 구글 드라이브 칸(#gdState …)
function gdShow(busyText, err) {
  const $ = (id) => document.getElementById(id);
  if (!$('gdState')) return;
  $('gdCard').hidden = !GOOGLE_CLIENT_ID; // 클라이언트 ID 를 넣기 전에는 메뉴에 안 보임
  const on = !!gd.st.on;
  const when = gd.st.last ? new Date(gd.st.last).toLocaleString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  $('gdLast').hidden = !(on && when);
  $('gdLast').textContent = `마지막 동기화 ${when}`;
  $('gdState').textContent = on ? `연결됨${gd.st.email ? ` · ${gd.st.email}` : ''}`
    : '구글 계정으로 연결하면 PC와 휴대폰에서 같은 기록을 볼 수 있어요.';
  $('gdConnect').hidden = on || !GOOGLE_CLIENT_ID;
  $('gdSyncBtn').hidden = $('gdOff').hidden = !on;
  $('gdMsg').textContent = busyText || (err ? '실패: ' + err : '');
  $('gdMsg').hidden = !$('gdMsg').textContent; // 빈 줄이 아래 여백을 만들지 않게
  // 위쪽 안내: 연결돼 있는데 이 탭에서 아직 동기화 안 했거나, 동기화 못 한 변경이 있고 토큰이 없을 때
  const need = on && !gd.busy && (!gd.syncedThisTab || (gd.st.dirty && !gdHasToken()) || err);
  $('syncBar').hidden = !(need || (on && busyText));
  $('syncText').textContent = busyText || (err ? `동기화하지 못했어요: ${err}` : gd.st.dirty ? '드라이브에 아직 안 올라간 기록이 있어요' : '구글 드라이브와 동기화할까요?');
  $('syncGo').hidden = !!busyText;
}
