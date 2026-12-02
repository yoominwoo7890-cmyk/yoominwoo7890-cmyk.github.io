/**
 * ============================================================
 *  과제 제출 웹 앱 — 서버 코드 (Code.gs)
 * ------------------------------------------------------------
 *  학생 페이지 : GitHub Pages 학생 페이지 (submit/index.html → 이 웹 앱의 API 호출)
 *               또는 [웹 앱 주소] (Apps Script 안의 학생 페이지)
 *  교사 페이지 : [웹 앱 주소]?page=teacher
 *
 *  - 과제 하나에 '제출 항목'을 여러 개 둘 수 있습니다.
 *    (항목마다 파일 / 링크 / 글 중 하나)
 *  - 파일 제출       → 구글 드라이브 (과제 폴더 / 항목 폴더)
 *  - 링크 / 글 제출  → 스프레드시트 '제출현황' 시트
 *  - 과제 설정       → 스프레드시트 '과제설정' 시트
 *
 *  처음 사용할 때: 편집기에서 setup 함수를 한 번 실행(권한 승인)한 뒤
 *  [배포 > 새 배포 > 웹 앱]으로 배포하세요.
 * ============================================================
 */

/** 코드 버전: Common.html 의 APP_VERSION 과 같아야 합니다 (파일이 섞였는지 확인용) */
const APP_VERSION = '5';

const CONFIG = {
  APP_TITLE: '과제 제출함',
  SPREADSHEET_NAME: '과제 제출함 데이터',
  ROOT_FOLDER_NAME: '과제 제출함 (제출 파일)',
  SHEET_ASSIGN: '과제설정',
  SHEET_SUBMIT: '제출현황',
  DEFAULT_MAX_MB: 10,   // 파일당 기본 최대 용량
  MAX_MB_LIMIT: 25,     // 교사가 설정할 수 있는 최대 용량 (Apps Script 전송 한도 고려)
  MAX_ITEMS: 10,        // 과제당 제출 항목 최대 개수
  MAX_TEXT_LENGTH: 40000
};

const SCHEMA_VERSION = '3';

const ASSIGN_HEADERS = ['과제ID', '제목', '설명', '제출항목(JSON)', '제출항목 요약',
  '마감일시', '공개', '드라이브폴더ID', '생성일시', '수정일시', '마감후제출허용'];
const SUBMIT_HEADERS = ['제출일시', '과제ID', '과제명', '항목ID', '항목명', '학번', '이름',
  '제출유형', '제출내용(링크/글)', '파일명', '파일URL', '지각여부'];

// 과제설정 시트 열 번호
const A_COL = { ITEMS: 4, SUMMARY: 5, DEADLINE: 6, OPEN: 7, FOLDER: 8, CREATED: 9, UPDATED: 10, LATE: 11 };
const LATE_MARK = '지각';

const TYPE_LABEL = { file: '파일', link: '링크', text: '글' };

/* =========================== 웹 앱 진입점 =========================== */

function doGet(e) {
  // GitHub 학생 페이지가 연결 확인용으로 부름: …/exec?api=ping
  if (e && e.parameter && e.parameter.api === 'ping') {
    return jsonOut_({ ok: true, appVersion: APP_VERSION });
  }
  const isTeacher = !!(e && e.parameter && e.parameter.page === 'teacher');
  const fileName = isTeacher ? 'Teacher' : 'Student';

  // 편집기의 파일 내용이 서로 바뀌었거나 예전 파일이면, 엉뚱한 페이지 대신 안내를 보여 줌
  const problem = checkPageFile_(fileName, isTeacher ? 'teacher' : 'student');
  if (problem) {
    return HtmlService.createHtmlOutput(
      '<div style="font-family:system-ui,\'Malgun Gothic\',sans-serif;max-width:640px;margin:48px auto;padding:24px;' +
      'border:1px solid #f5c2c2;border-radius:12px;background:#fdecec;color:#b91c1c;line-height:1.6">' +
      '<h2 style="margin-top:0">페이지 파일 설정 오류</h2><p>' + problem + '</p></div>')
      .setTitle(CONFIG.APP_TITLE)
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }

  const tpl = HtmlService.createTemplateFromFile(fileName);
  return tpl.evaluate()
    .setTitle(isTeacher ? CONFIG.APP_TITLE + ' · 교사' : CONFIG.APP_TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ===================== GitHub 학생 페이지용 API ===================== */
/*
 * GitHub Pages의 학생 페이지가 fetch(POST)로 호출합니다.
 *   요청 본문(text/plain): {"action": "getStudentView", "payload": {...}}
 *   응답(JSON):            {"ok": true, "data": ..., "appVersion": "5"}  또는  {"ok": false, "error": "..."}
 * 학생 기능만 열어 둡니다. (과제 만들기·삭제 같은 교사 기능은 API로 열지 않음)
 * 웹 앱 배포의 '액세스 권한이 있는 사용자'가 [모든 사용자]여야 GitHub 페이지에서 호출할 수 있습니다.
 */
const STUDENT_API = {
  getStudentView: p => getStudentView(p.studentId, p.name),
  getMySubmissions: p => getMySubmissions(p.assignmentId, p.studentId, p.name),
  submitAssignment: p => submitAssignment(p)
};

function doPost(e) {
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const fn = STUDENT_API[req.action];
    if (!fn) throw new Error('알 수 없는 요청입니다.');
    return jsonOut_({ ok: true, data: fn(req.payload || {}), appVersion: APP_VERSION });
  } catch (err) {
    // 오류도 항상 JSON으로 돌려줘야 GitHub 페이지가 내용을 읽을 수 있음
    return jsonOut_({ ok: false, error: String((err && err.message) || err), appVersion: APP_VERSION });
  }
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** 페이지 파일이 올바른지 확인. 문제가 있으면 안내 문구(HTML), 없으면 '' */
function checkPageFile_(fileName, expected) {
  let raw;
  try {
    raw = HtmlService.createHtmlOutputFromFile(fileName).getContent();
  } catch (err) {
    return '편집기에 <b>' + fileName + '</b> 파일이 없습니다. HTML 파일을 만들고 이름을 정확히 <b>' + fileName +
      '</b>(대소문자 포함)로 지정한 뒤 ' + fileName + '.html 내용을 붙여 넣어 주세요.';
  }
  if (raw.indexOf('data-page="' + expected + '"') > -1) return '';
  const other = expected === 'student' ? 'teacher' : 'student';
  const otherName = expected === 'student' ? 'Teacher' : 'Student';
  if (raw.indexOf('data-page="' + other + '"') > -1) {
    return '편집기의 <b>' + fileName + '</b> 파일에 <b>' + otherName + '.html</b> 내용이 들어 있습니다. ' +
      fileName + ' 파일에는 ' + fileName + '.html 내용을, ' + otherName + ' 파일에는 ' + otherName +
      '.html 내용을 붙여 넣은 뒤 [배포 → 배포 관리 → 새 버전]으로 다시 배포해 주세요.';
  }
  return '편집기의 <b>' + fileName + '</b> 파일이 예전 버전입니다. 최신 ' + fileName +
    '.html 내용을 붙여 넣은 뒤 [배포 → 배포 관리 → 새 버전]으로 다시 배포해 주세요.';
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/** 처음 한 번 편집기에서 실행하세요: 권한 승인 + 시트/폴더 생성 */
function setup() {
  const ss = getSpreadsheet_();
  const folder = getRootFolder_();
  Logger.log('스프레드시트: ' + ss.getUrl());
  Logger.log('드라이브 폴더: ' + folder.getUrl());
  Logger.log('배포 후 교사 페이지 = [웹 앱 주소]?page=teacher');
}

/* =========================== 교사용 API =========================== */

function getTeacherData() {
  const byAssign = {};
  readSubmissions_().forEach(s => (byAssign[s.assignmentId] = byAssign[s.assignmentId] || []).push(s));

  const assignments = readAssignments_()
    .sort((a, b) => b.createdTs - a.createdTs)
    .map(a => {
      const rows = byAssign[a.id] || [];
      const st = studentStats_(a, rows);
      return Object.assign(toPublic_(a), {
        open: a.open,
        count: rows.length,
        studentCount: st.students,
        completeCount: st.complete,
        lateCount: st.late
      });
    });

  // getUrl()은 테스트용 /dev 주소나 실제 배포와 다른 주소를 돌려줄 때가 있어,
  // 교사가 저장한 주소(배포 관리의 웹 앱 URL)가 있으면 그것을 우선 사용합니다.
  const saved = PropertiesService.getScriptProperties().getProperty('STUDENT_URL') || '';
  let auto = '';
  try { auto = ScriptApp.getService().getUrl() || ''; } catch (err) { auto = ''; }
  return {
    assignments: assignments,
    sheetUrl: getSpreadsheet_().getUrl(),
    folderUrl: getRootFolder_().getUrl(),
    studentUrl: saved || auto,
    studentUrlSaved: !!saved,
    appVersion: APP_VERSION
  };
}

/**
 * 학생 페이지 주소 저장 (빈 값이면 저장한 주소를 지우고 자동 주소 사용)
 * GitHub 학생 페이지(https://….github.io/submit/) 또는 웹 앱 주소(…/exec)
 */
function setStudentUrl(url) {
  const props = PropertiesService.getScriptProperties();
  const u = String(url || '').trim().replace(/#.*$/, '');
  if (!u) {
    props.deleteProperty('STUDENT_URL');
    return '';
  }
  if (!/^https:\/\/[^\s]+$/.test(u)) {
    throw new Error('https:// 로 시작하는 주소를 입력하세요.\n예) https://아이디.github.io/submit/');
  }
  if (/script\.google\.com\/.*\/dev(\?|$)/.test(u)) {
    throw new Error('/dev 로 끝나는 테스트 주소는 학생이 열 수 없습니다.\n[배포 → 배포 관리]의 웹 앱 URL(…/exec)이나 GitHub 학생 페이지 주소를 넣어 주세요.');
  }
  props.setProperty('STUDENT_URL', u);
  return u;
}

/**
 * data = { id?, title, description, deadline, open, allowLate,
 *          items: [{ id?, label, type, allowed, maxMb, required }] }
 */
function saveAssignment(data) {
  data = data || {};
  const title = str_(data.title, 100);
  if (!title) throw new Error('과제 제목을 입력하세요.');
  const description = String(data.description == null ? '' : data.description).trim().slice(0, 5000);
  const items = normalizeItems_(data.items);
  const deadline = parseLocalDateTime_(data.deadline);
  const open = data.open !== false;
  const allowLate = data.allowLate === true;
  const hasFile = items.some(i => i.type === 'file');
  const now = new Date();
  const sh = getSheet_(CONFIG.SHEET_ASSIGN);

  const root = hasFile ? getRootFolder_() : null;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    if (data.id) {
      const a = findAssignment_(data.id);
      if (!a) throw new Error('수정할 과제를 찾을 수 없습니다. 새로고침 후 다시 시도하세요.');

      // 기존 항목의 드라이브 폴더 유지 (+ 항목 이름이 바뀌면 폴더 이름도 변경)
      const old = {};
      a.items.forEach(i => { old[i.id] = i; });
      items.forEach(i => {
        const o = old[i.id];
        if (!o || !o.folderId) return;
        i.folderId = o.folderId;
        if (o.label !== i.label && o.folderId !== a.folderId) {
          try { DriveApp.getFolderById(o.folderId).setName(sanitizeFileName_(i.label)); } catch (err) { /* 무시 */ }
        }
      });

      sh.getRange(a.row, 2, 1, 6).setValues([[
        cell_(title), cell_(description), JSON.stringify(items), itemSummary_(items), deadline || '', open
      ]]);
      sh.getRange(a.row, A_COL.UPDATED, 1, 2).setValues([[now, allowLate]]);
      if (a.folderId && a.title !== title) {
        try { DriveApp.getFolderById(a.folderId).setName(folderName_(title, a.id)); } catch (err) { /* 무시 */ }
      }
      return { id: a.id };
    }

    const id = 'A' + Utilities.formatDate(now, tz_(), 'yyMMddHHmmss') +
      Utilities.getUuid().replace(/-/g, '').slice(0, 3);
    const folderId = root ? root.createFolder(folderName_(title, id)).getId() : '';
    sh.appendRow([id, cell_(title), cell_(description), JSON.stringify(items), itemSummary_(items),
      deadline || '', open, folderId, now, now, allowLate]);
    return { id: id };
  } finally {
    lock.releaseLock();
  }
}

function setAssignmentOpen(id, open) {
  const sh = getSheet_(CONFIG.SHEET_ASSIGN);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const a = findAssignment_(id);
    if (!a) throw new Error('과제를 찾을 수 없습니다. 새로고침해 보세요.');
    sh.getRange(a.row, A_COL.OPEN).setValue(!!open);
    sh.getRange(a.row, A_COL.UPDATED).setValue(new Date());
    return true;
  } finally {
    lock.releaseLock();
  }
}

/** 과제 설정만 삭제합니다. 제출 기록(시트)과 제출 파일(드라이브)은 그대로 남습니다. */
function deleteAssignment(id) {
  // 잠금을 잡기 전에 시트를 먼저 열어 둡니다.
  // (잠금 안에서 처음 시트를 열면, 시트 준비 과정이 같은 잠금을 다시 기다리다 멈출 수 있음)
  const sh = getSheet_(CONFIG.SHEET_ASSIGN);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const a = findAssignment_(id);
    if (!a) throw new Error('이미 삭제되었거나 찾을 수 없는 과제입니다. 새로고침해 보세요.');
    try {
      sh.deleteRow(a.row);
    } catch (err) {
      // 시트에 남은 행이 이 행뿐이면 행 삭제가 막히므로 내용만 지웁니다.
      sh.getRange(a.row, 1, 1, ASSIGN_HEADERS.length).clearContent();
    }
    return true;
  } finally {
    lock.releaseLock();
  }
}

function getSubmissions(assignmentId) {
  const a = findAssignment_(assignmentId);
  if (!a) throw new Error('과제를 찾을 수 없습니다.');
  const folder = openFolder_(a.folderId);
  const rows = readSubmissions_()
    .filter(s => s.assignmentId === a.id)
    .map(s => ({
      time: s.time, ts: s.ts, itemId: s.itemId, itemLabel: s.itemLabel,
      studentId: s.studentId, name: s.name,
      type: s.type, content: s.content, fileName: s.fileName, fileUrl: s.fileUrl, late: s.late
    }));
  return { assignment: toPublic_(a), folderUrl: folder ? folder.getUrl() : '', rows: rows };
}

/* =========================== 학생용 API =========================== */

function getStudentView(studentId, name) {
  const st = validateStudent_(studentId, name);
  const mineAll = readSubmissions_().filter(s => s.studentId === st.id && s.name === st.name);

  const assignments = readAssignments_()
    .filter(a => a.open)
    .sort((x, y) => {
      const dx = x.deadlineTs || Infinity, dy = y.deadlineTs || Infinity;
      return dx - dy || y.createdTs - x.createdTs;
    })
    .map(a => Object.assign(toPublic_(a), { mine: mineFor_(mineAll, a.id) }));

  return { student: st, assignments: assignments, appVersion: APP_VERSION };
}

function getMySubmissions(assignmentId, studentId, name) {
  const st = validateStudent_(studentId, name);
  const mineAll = readSubmissions_().filter(s => s.studentId === st.id && s.name === st.name);
  return mineFor_(mineAll, String(assignmentId || '').trim());
}

/**
 * 항목 하나를 제출합니다. 파일은 한 번 호출에 1개씩 올립니다.
 * (여러 항목/여러 파일은 학생 화면에서 동시에 여러 번 호출합니다.)
 * payload = { assignmentId, itemId, studentId, name, content?, file?: { name, mimeType, data(base64) } }
 */
function submitAssignment(payload) {
  payload = payload || {};
  const st = validateStudent_(payload.studentId, payload.name);
  const a = findAssignment_(payload.assignmentId);
  if (!a || !a.open) throw new Error('지금은 제출할 수 없는 과제입니다. 새로고침해 보세요.');
  if (a.closed) throw new Error('마감 시간이 지나 제출할 수 없습니다.');
  const late = a.pastDue;   // 마감 후 제출 허용 과제에서 마감이 지났으면 지각으로 기록
  const item = a.items.filter(i => i.id === String(payload.itemId || ''))[0];
  if (!item) throw new Error('제출 항목이 바뀌었습니다. 새로고침 후 다시 제출하세요.');

  const now = new Date();
  const base = [now, a.id, cell_(a.title), item.id, cell_(item.label), text_(st.id), cell_(st.name), TYPE_LABEL[item.type]];
  let record;

  if (item.type === 'file') {
    const f = payload.file;
    if (!f || !f.data) throw new Error('파일이 비어 있거나 선택되지 않았습니다.');
    const fileName = sanitizeFileName_(f.name);
    const ext = fileName.indexOf('.') > -1 ? fileName.split('.').pop().toLowerCase() : '';
    const allowed = item.allowed ? item.allowed.split(',') : [];
    if (allowed.length && allowed.indexOf(ext) === -1) {
      throw new Error('허용되지 않는 파일 형식입니다. (허용: ' + allowed.join(', ') + ')');
    }
    const bytes = Utilities.base64Decode(f.data);
    if (bytes.length > item.maxMb * 1024 * 1024) {
      throw new Error('파일 용량이 너무 큽니다. (최대 ' + item.maxMb + 'MB)');
    }
    const folder = getItemFolder_(a, item);
    const stamp = Utilities.formatDate(now, tz_(), 'MMdd_HHmmss');
    const blob = Utilities.newBlob(bytes, f.mimeType || 'application/octet-stream',
      st.id + '_' + st.name + '_' + stamp + '_' + fileName);
    const file = folder.createFile(blob);
    file.setDescription(a.title + ' / ' + item.label + ' / ' + st.id + ' ' + st.name + ' / ' +
      fmt_(now, 'yyyy-MM-dd HH:mm:ss'));
    record = base.concat(['', cell_(fileName), file.getUrl(), late ? LATE_MARK : '']);

  } else if (item.type === 'link') {
    const url = str_(payload.content, 2000);
    const m = url.match(/^https?:\/\/([^\/?#:\s]+)[^\s]*$/i);
    if (!m) throw new Error('올바른 링크를 입력하세요. (http:// 또는 https://로 시작)');
    const host = m[1].toLowerCase();
    const domains = item.allowed ? item.allowed.split(',') : [];
    if (domains.length && !domains.some(d => host === d || host.slice(-(d.length + 1)) === '.' + d)) {
      throw new Error('허용된 사이트의 링크만 제출할 수 있습니다. (허용: ' + domains.join(', ') + ')');
    }
    record = base.concat([cell_(url), '', '', late ? LATE_MARK : '']);

  } else {
    const body = String(payload.content == null ? '' : payload.content).replace(/\r\n/g, '\n').trim();
    if (!body) throw new Error('내용을 입력하세요.');
    if (body.length > CONFIG.MAX_TEXT_LENGTH) {
      throw new Error('글이 너무 깁니다. (최대 ' + CONFIG.MAX_TEXT_LENGTH.toLocaleString() + '자)');
    }
    record = base.concat([cell_(body), '', '', late ? LATE_MARK : '']);
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    getSheet_(CONFIG.SHEET_SUBMIT).appendRow(record);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return { ok: true, late: late, time: fmt_(now, 'yyyy-MM-dd HH:mm:ss') };
}

/* =========================== 데이터 읽기 =========================== */

function readAssignments_() {
  const sh = getSheet_(CONFIG.SHEET_ASSIGN);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const now = Date.now();
  return sh.getRange(2, 1, last - 1, ASSIGN_HEADERS.length).getValues()
    .map((r, i) => {
      const deadline = toDate_(r[A_COL.DEADLINE - 1]);
      const created = toDate_(r[A_COL.CREATED - 1]);
      const open = r[A_COL.OPEN - 1];
      const late = r[A_COL.LATE - 1];
      const allowLate = late === true || String(late).toUpperCase() === 'TRUE';
      const pastDue = !!(deadline && deadline.getTime() < now);
      return {
        row: i + 2,
        id: String(r[0]).trim(),
        title: String(r[1]),
        description: String(r[2]),
        items: parseItems_(r[A_COL.ITEMS - 1]),
        deadline: deadline ? fmt_(deadline, "yyyy-MM-dd'T'HH:mm") : '',
        deadlineTs: deadline ? deadline.getTime() : 0,
        pastDue: pastDue,                  // 마감 시각이 지났는지
        allowLate: allowLate,              // 마감 후 제출 허용
        closed: pastDue && !allowLate,     // 제출이 막혔는지
        open: open === true || String(open).toUpperCase() === 'TRUE',
        folderId: String(r[A_COL.FOLDER - 1]).trim(),
        createdTs: created ? created.getTime() : 0
      };
    })
    .filter(a => a.id);
}

function readSubmissions_() {
  const sh = getSheet_(CONFIG.SHEET_SUBMIT);
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, SUBMIT_HEADERS.length).getValues()
    .filter(r => r[1] !== '')
    .map(r => {
      const d = toDate_(r[0]);
      return {
        time: d ? fmt_(d, 'yyyy-MM-dd HH:mm:ss') : String(r[0]),
        ts: d ? d.getTime() : 0,
        assignmentId: String(r[1]).trim(),
        title: String(r[2]),
        itemId: String(r[3]).trim(),
        itemLabel: String(r[4]),
        studentId: String(r[5]).trim(),
        name: String(r[6]).trim(),
        type: String(r[7]),
        content: String(r[8]),
        fileName: String(r[9]),
        fileUrl: String(r[10]),
        late: String(r[11]).trim() === LATE_MARK
      };
    });
}

function findAssignment_(id) {
  id = String(id || '').trim();
  if (!id) return null;
  return readAssignments_().filter(a => a.id === id)[0] || null;
}

function parseItems_(raw) {
  let arr;
  try { arr = JSON.parse(String(raw || '[]')); } catch (err) { arr = []; }
  if (!Array.isArray(arr)) arr = [];
  return arr.map((it, idx) => {
    it = it || {};
    return {
      id: String(it.id || ('i' + (idx + 1))),
      label: String(it.label || ('항목 ' + (idx + 1))),
      type: TYPE_LABEL[it.type] ? it.type : 'file',
      allowed: String(it.allowed || ''),
      maxMb: Number(it.maxMb) || CONFIG.DEFAULT_MAX_MB,
      required: it.required !== false,
      folderId: String(it.folderId || '')
    };
  });
}

function normalizeItems_(raw) {
  if (!Array.isArray(raw) || !raw.length) throw new Error('제출 항목을 하나 이상 추가하세요.');
  if (raw.length > CONFIG.MAX_ITEMS) throw new Error('제출 항목은 최대 ' + CONFIG.MAX_ITEMS + '개까지 만들 수 있습니다.');
  const used = {};
  return raw.map((it, idx) => {
    it = it || {};
    const type = TYPE_LABEL[it.type] ? it.type : 'file';
    let id = /^[A-Za-z0-9_-]{1,20}$/.test(String(it.id || '')) ? String(it.id) : newItemId_();
    while (used[id]) id = newItemId_();
    used[id] = true;
    return {
      id: id,
      label: str_(it.label, 50) || ('항목 ' + (idx + 1)),
      type: type,
      allowed: normalizeAllowed_(it.allowed, type),
      maxMb: type === 'file'
        ? Math.min(Math.max(Math.round(Number(it.maxMb)) || CONFIG.DEFAULT_MAX_MB, 1), CONFIG.MAX_MB_LIMIT)
        : CONFIG.DEFAULT_MAX_MB,
      required: it.required !== false,
      folderId: ''   // 서버에서만 관리
    };
  });
}

function newItemId_() { return 'i' + Utilities.getUuid().replace(/-/g, '').slice(0, 6); }

function itemSummary_(items) {
  return items.map((i, n) => (n + 1) + '. ' + i.label + ' [' + TYPE_LABEL[i.type] +
    (i.allowed ? ': ' + i.allowed : '') + (i.required ? '' : ', 선택') + ']').join('\n');
}

/** 화면에 보낼 과제 정보 (Date 객체·폴더ID 제외) */
function toPublic_(a) {
  return {
    id: a.id, title: a.title, description: a.description,
    deadline: a.deadline, closed: a.closed, pastDue: a.pastDue, allowLate: a.allowLate,
    items: a.items.map(i => ({
      id: i.id, label: i.label, type: i.type, allowed: i.allowed, maxMb: i.maxMb, required: i.required
    }))
  };
}

function mineFor_(mineAll, assignmentId) {
  return mineAll
    .filter(s => s.assignmentId === assignmentId)
    .sort((x, y) => y.ts - x.ts)
    .map(s => ({
      itemId: s.itemId, itemLabel: s.itemLabel, time: s.time, late: s.late,
      type: s.type, content: s.content, fileName: s.fileName
    }));
}

/** 제출 학생 수 / 필수 항목을 모두 낸 학생 수 / 지각 제출이 있는 학생 수 */
function studentStats_(a, rows) {
  const req = a.items.filter(i => i.required).map(i => i.id);
  const per = {};
  const late = {};
  rows.forEach(r => {
    const k = r.studentId + '|' + r.name;
    (per[k] = per[k] || {})[r.itemId] = true;
    if (r.late) late[k] = true;
  });
  const keys = Object.keys(per);
  return {
    students: keys.length,
    complete: keys.filter(k => req.every(id => per[k][id])).length,
    late: Object.keys(late).length
  };
}

/* =========================== 시트 · 드라이브 =========================== */

let SS_CACHE_ = null;

function getSpreadsheet_() {
  if (SS_CACHE_) return SS_CACHE_;
  const props = PropertiesService.getScriptProperties();
  let ss = openSpreadsheet_(props.getProperty('SPREADSHEET_ID'));
  if (!ss) {
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      ss = openSpreadsheet_(props.getProperty('SPREADSHEET_ID'));
      if (!ss) {
        let active = null;
        try { active = SpreadsheetApp.getActiveSpreadsheet(); } catch (err) { active = null; }
        ss = active || SpreadsheetApp.create(CONFIG.SPREADSHEET_NAME);
        props.setProperty('SPREADSHEET_ID', ss.getId());
        const fresh = !ss.getSheetByName(CONFIG.SHEET_ASSIGN) && !ss.getSheetByName(CONFIG.SHEET_SUBMIT);
        ensureSheet_(ss, CONFIG.SHEET_ASSIGN, ASSIGN_HEADERS);
        ensureSheet_(ss, CONFIG.SHEET_SUBMIT, SUBMIT_HEADERS);
        if (fresh) props.setProperty('SCHEMA_VERSION', SCHEMA_VERSION);
        ss.getSheets().forEach(s => {
          const n = s.getName();
          if (n !== CONFIG.SHEET_ASSIGN && n !== CONFIG.SHEET_SUBMIT && s.getLastRow() === 0 && ss.getSheets().length > 2) {
            ss.deleteSheet(s);
          }
        });
      }
    } finally {
      lock.releaseLock();
    }
  }
  migrateIfNeeded_(ss);
  SS_CACHE_ = ss;
  return ss;
}

/**
 * 이전 버전으로 만든 시트를 새 구조로 바꿉니다. 버전마다 한 번만 실행됩니다.
 *  v1 → v2: 과제당 제출 방식 1개 → 제출 항목 여러 개
 *  v2 → v3: 마감 후 제출(지각) 열 추가
 */
function migrateIfNeeded_(ss) {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('SCHEMA_VERSION') === SCHEMA_VERSION) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    if (props.getProperty('SCHEMA_VERSION') === SCHEMA_VERSION) return;

    const ash = ss.getSheetByName(CONFIG.SHEET_ASSIGN);
    if (ash && ash.getLastColumn() >= 4 && ash.getRange(1, 4).getValue() === '제출유형') {
      const last = ash.getLastRow();
      const old = last >= 2 ? ash.getRange(2, 1, last - 1, 11).getValues() : [];
      const rows = old.filter(r => r[0] !== '').map(r => {
        const type = TYPE_LABEL[r[3]] ? r[3] : 'file';
        const items = [{
          id: 'i1', label: '제출물', type: type, allowed: String(r[4] || ''),
          maxMb: Number(r[5]) || CONFIG.DEFAULT_MAX_MB, required: true, folderId: String(r[8] || '')
        }];
        return [r[0], cell_(r[1]), cell_(r[2]), JSON.stringify(items), itemSummary_(items),
          r[6], r[7], r[8], r[9], r[10], false];
      });
      ash.clear();
      writeHeader_(ash, ASSIGN_HEADERS);
      if (rows.length) ash.getRange(2, 1, rows.length, ASSIGN_HEADERS.length).setValues(rows);
    }

    const ssh = ss.getSheetByName(CONFIG.SHEET_SUBMIT);
    if (ssh && ssh.getLastColumn() >= 4 && ssh.getRange(1, 4).getValue() === '학번') {
      ssh.insertColumnsAfter(3, 2);
      writeHeader_(ssh, SUBMIT_HEADERS);
      const last = ssh.getLastRow();
      if (last >= 2) {
        const fill = [];
        for (let i = 0; i < last - 1; i++) fill.push(['i1', '제출물']);
        ssh.getRange(2, 4, last - 1, 2).setValues(fill);
      }
    }

    // v2 → v3: '마감후제출허용', '지각여부' 열 제목 추가 (맨 끝 열이라 기존 데이터는 그대로)
    if (ash && ash.getRange(1, ASSIGN_HEADERS.length).getValue() !== ASSIGN_HEADERS[ASSIGN_HEADERS.length - 1]) {
      writeHeader_(ash, ASSIGN_HEADERS);
    }
    if (ssh && ssh.getRange(1, SUBMIT_HEADERS.length).getValue() !== SUBMIT_HEADERS[SUBMIT_HEADERS.length - 1]) {
      writeHeader_(ssh, SUBMIT_HEADERS);
    }
    props.setProperty('SCHEMA_VERSION', SCHEMA_VERSION);
  } finally {
    lock.releaseLock();
  }
}

function openSpreadsheet_(id) {
  if (!id) return null;
  try { return SpreadsheetApp.openById(id); } catch (err) { return null; }
}

function getSheet_(name) {
  const ss = getSpreadsheet_();
  return ss.getSheetByName(name) ||
    ensureSheet_(ss, name, name === CONFIG.SHEET_ASSIGN ? ASSIGN_HEADERS : SUBMIT_HEADERS);
}

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    writeHeader_(sh, headers);
    sh.setFrozenRows(1);
  }
  return sh;
}

function writeHeader_(sh, headers) {
  sh.getRange(1, 1, 1, headers.length).setValues([headers])
    .setFontWeight('bold').setBackground('#eef2ff');
}

function getRootFolder_() {
  const props = PropertiesService.getScriptProperties();
  const folder = openFolder_(props.getProperty('ROOT_FOLDER_ID'));
  if (folder) return folder;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    let f = openFolder_(props.getProperty('ROOT_FOLDER_ID'));
    if (!f) {
      f = DriveApp.createFolder(CONFIG.ROOT_FOLDER_NAME);
      props.setProperty('ROOT_FOLDER_ID', f.getId());
    }
    return f;
  } finally {
    lock.releaseLock();
  }
}

/** 과제 폴더: 제출 파일 / 과제명 (과제ID) */
function getAssignmentFolder_(a) {
  const existing = openFolder_(a.folderId);
  if (existing) return existing;
  const root = getRootFolder_();   // 잠금을 잡기 전에 루트 폴더 확보
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const fresh = findAssignment_(a.id);
    const again = fresh && openFolder_(fresh.folderId);
    if (again) return again;
    const folder = root.createFolder(folderName_(a.title, a.id));
    if (fresh) getSheet_(CONFIG.SHEET_ASSIGN).getRange(fresh.row, A_COL.FOLDER).setValue(folder.getId());
    return folder;
  } finally {
    lock.releaseLock();
  }
}

/** 항목 폴더: 과제 폴더 / 항목명 */
function getItemFolder_(a, item) {
  const existing = openFolder_(item.folderId);
  if (existing) return existing;
  const parent = getAssignmentFolder_(a);   // 잠금을 잡기 전에 과제 폴더 확보
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const fresh = findAssignment_(a.id);
    if (!fresh) return parent;
    const fi = fresh.items.filter(i => i.id === item.id)[0];
    if (!fi) return parent;
    const again = openFolder_(fi.folderId);
    if (again) return again;
    const folder = parent.createFolder(sanitizeFileName_(fi.label));
    fi.folderId = folder.getId();
    getSheet_(CONFIG.SHEET_ASSIGN).getRange(fresh.row, A_COL.ITEMS).setValue(JSON.stringify(fresh.items));
    return folder;
  } finally {
    lock.releaseLock();
  }
}

function openFolder_(id) {
  if (!id) return null;
  try {
    const f = DriveApp.getFolderById(id);
    return f.isTrashed() ? null : f;
  } catch (err) {
    return null;
  }
}

function folderName_(title, id) {
  return sanitizeFileName_(title) + ' (' + id + ')';
}

/* =========================== 유틸리티 =========================== */

function validateStudent_(studentId, name) {
  const id = str_(studentId, 30);
  const nm = str_(name, 30);
  if (!/^[0-9A-Za-z\-]{1,20}$/.test(id)) throw new Error('학번을 올바르게 입력하세요. (숫자/영문, 20자 이내)');
  if (!nm) throw new Error('이름을 입력하세요.');
  if (/[<>]/.test(nm)) throw new Error('이름에 사용할 수 없는 문자가 있습니다.');
  return { id: id, name: nm };
}

/** 파일: 확장자 목록 / 링크: 허용 도메인 목록 / 글: 없음 → "a,b,c" 형태로 저장 */
function normalizeAllowed_(raw, type) {
  if (type === 'text') return '';
  const list = (Array.isArray(raw) ? raw.join(',') : String(raw || ''))
    .split(/[,\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
  const out = [];
  list.forEach(s => {
    let v;
    if (type === 'file') {
      v = s.replace(/^\*?\./, '');
      if (!/^[a-z0-9]{1,10}$/.test(v)) return;
    } else {
      v = s.replace(/^[a-z]+:\/\//, '').replace(/[\/?#:].*$/, '').replace(/^www\./, '');
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(v)) return;
    }
    if (out.indexOf(v) === -1) out.push(v);
  });
  return out.join(',');
}

function parseLocalDateTime_(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
}

function toDate_(v) {
  if (v instanceof Date && !isNaN(v)) return v;
  if (v === '' || v == null) return null;
  const d = new Date(v);
  return isNaN(d) ? null : d;
}

function tz_() { return Session.getScriptTimeZone() || 'Asia/Seoul'; }
function fmt_(d, pattern) { return Utilities.formatDate(d, tz_(), pattern); }

function str_(v, max) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 1000);
}

/** =, +, -, @ 로 시작하는 값이 수식으로 해석되지 않도록 막음 */
function cell_(v) {
  const s = String(v == null ? '' : v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

/** 숫자처럼 보여도 텍스트로 저장 (학번 앞자리 0 보존) */
function text_(v) { return "'" + String(v); }

function sanitizeFileName_(name) {
  const s = String(name || '파일').replace(/[\\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return (s || '파일').slice(0, 150);
}
