# 녹음 받아쓰기

녹음파일을 올리면 대화를 말한 사람별로 나눠 글로 바꿔 주는 웹앱입니다. 녹음은 브라우저 안에서만 처리되고 전송되지 않습니다.

- 파일: M4A, MP3, WAV, OGG, AMR, 3GP 등
- 바로 녹음: 마이크로 녹음하고 끝내면 바로 받아씁니다. 마지막 녹음 하나를 브라우저(IndexedDB)에 보관합니다.
- 저장: PDF, TXT, SRT
- 인식 방식: 정확하게(Whisper small, 약 210MB), 빠르게(Whisper base, 약 95MB). 첫 실행 때 내려받아 브라우저에 보관합니다.
- `index.html` 화면, `worker.js` 음성 인식과 목소리 구분, `m/` 모델과 라이브러리. 모델은 gzip으로 압축해 `.wasm` 조각에 담았습니다.
- 로컬 실행: 이 폴더에서 `python3 -m http.server` 후 `http://localhost:8000`
- Transformers.js 4.3.2는 저장소에 넣지 않고 jsDelivr에서 불러옵니다.
- 라이선스: `licenses.txt`
