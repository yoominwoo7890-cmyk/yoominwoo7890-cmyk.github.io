#!/usr/bin/env python3
"""
Apps Script용 학생 페이지(Student.html + Common.html + Styles.html)를
GitHub Pages에 올릴 독립 페이지(index.html)로 합칩니다.

  - google.script.run 대신 fetch 로 Apps Script 웹 앱 API(doPost)를 호출합니다.
  - 웹 앱 주소는 같은 폴더의 config.js 에서 읽습니다.

사용법:  python3 build_github_page.py <출력 폴더>
         (출력 폴더에 index.html 을 만들고, config.js 가 없으면 빈 설정 파일도 만듭니다)
"""
import os
import re
import sys

SRC = os.path.dirname(os.path.abspath(__file__))


def read(name):
    with open(os.path.join(SRC, name), encoding='utf-8') as f:
        return f.read()


FETCH_RUN = r'''  /** 서버 호출 (GitHub 페이지용): Apps Script 웹 앱의 학생용 API에 POST */
  const API_ARGS = {
    getStudentView: (studentId, name) => ({ studentId, name }),
    getMySubmissions: (assignmentId, studentId, name) => ({ assignmentId, studentId, name }),
    submitAssignment: payload => payload
  };

  async function run(fn, ...args) {
    const url = String((window.APP_CONFIG && window.APP_CONFIG.API_URL) || '').trim();
    if (!/^https:\/{2}script\.google\.com\/\S+\/exec$/.test(url)) {
      throw new Error('아직 서버 주소가 설정되지 않았습니다. 선생님께 알려 주세요.\n' +
        '(선생님: submit/config.js 의 API_URL 에 웹 앱 주소(…/exec)를 넣어 주세요)');
    }
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // 사전 요청(CORS preflight) 없이 보내기
        body: JSON.stringify({ action: fn, payload: API_ARGS[fn](...args) })
      });
    } catch (e) {
      throw new Error('서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요.\n' +
        '계속되면 선생님께 알려 주세요. (선생님: 웹 앱의 액세스 권한이 "모든 사용자"인지, ' +
        '최신 Code.gs가 새 버전으로 배포됐는지 확인)');
    }
    let json;
    try { json = await res.json(); }
    catch (e) { throw new Error('서버 응답을 읽지 못했습니다. 잠시 후 다시 시도하세요.'); }
    if (!json.ok) throw new Error(json.error || '서버 오류가 발생했습니다.');
    return json.data;
  }
'''

GITHUB_VERSION_MSG = (
    "  const VERSION_MSG = '서버(Apps Script)와 학생 페이지의 버전이 다릅니다. 선생님께 알려 주세요.\\n"
    "(선생님: 최신 Code.gs를 붙여 넣고 [배포 → 배포 관리 → 새 버전]으로 배포하거나, "
    "GitHub의 submit 페이지를 최신으로 올려 주세요)';"
)

CONFIG_JS = """// 과제 제출함 — GitHub 학생 페이지 설정
// Apps Script 편집기 [배포 → 배포 관리]의 "웹 앱 URL"(…/exec 로 끝나는 주소)을
// 아래 따옴표 안에 붙여 넣고 저장(Commit)하세요.
window.APP_CONFIG = {
  API_URL: ''
};
"""


def build():
    styles = read('Styles.html')
    common = read('Common.html')
    student = read('Student.html')

    # 1) Common: google.script.run 호출부를 fetch 버전으로 교체
    common, n = re.subn(
        r'  /\*\* google\.script\.run 을 Promise 로 감싸기 \*/\n  function run\(fn, \.\.\.args\) \{.*?\n  \}\n',
        lambda m: FETCH_RUN, common, flags=re.S)
    assert n == 1, 'Common.html 의 run() 을 찾지 못했습니다'
    common, n = re.subn(r"  const VERSION_MSG = '.*?';", lambda m: GITHUB_VERSION_MSG, common)
    assert n == 1, 'Common.html 의 VERSION_MSG 를 찾지 못했습니다'
    assert 'google.script' not in common

    # 2) Student: 본문과 스크립트 분리
    body_start = student.index('<body data-page="student">')
    inc = "<?!= include('Common'); ?>"
    inc_at = student.index(inc)
    body = student[body_start:inc_at]
    scripts = student[inc_at + len(inc):]
    assert 'google.script' not in body + scripts
    assert '<?' not in body + scripts

    html = (
        '<!DOCTYPE html>\n'
        '<!-- 자동 생성 파일: _assignment-submit/build_github_page.py 로 만듦. 직접 고치지 말고 원본을 고친 뒤 다시 생성하세요. -->\n'
        '<html lang="ko">\n<head>\n'
        '  <meta charset="utf-8">\n'
        '  <meta name="viewport" content="width=device-width, initial-scale=1">\n'
        '  <title>과제 제출함</title>\n'
        + styles +
        '</head>\n'
        + body +
        '<script src="config.js"></script>\n'
        + common
        + scripts
    )
    return html


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else '.'
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, 'index.html'), 'w', encoding='utf-8') as f:
        f.write(build())
    cfg = os.path.join(out, 'config.js')
    if not os.path.exists(cfg):
        with open(cfg, 'w', encoding='utf-8') as f:
            f.write(CONFIG_JS)
    print('생성:', os.path.join(out, 'index.html'))


if __name__ == '__main__':
    main()
