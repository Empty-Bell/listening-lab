# Listening Lab

회의 녹화·유튜브·오디오로 영어 듣기를 공부하는 웹앱(GitHub Pages, PC + 안드로이드 PWA).

- 앱: https://empty-bell.github.io/listening-lab/ — 오디오·영상 + srt 가져오기, Gemini 무료 API 한글 해석(한도 시 다음 모델, Claude 복사·붙여넣기 예비), 문장 카드·반복·A-B·❓ 설명.
- `tools/converter/` — M1 PC 변환기: 오디오·영상·유튜브 → Opus 오디오 + 화자 구분 srt (Vibe, ffmpeg, yt-dlp).
- `m0/` — M0 검증 페이지: 폰 백그라운드 재생, 이어폰 버튼(Media Session), 문장 경계 정확도, Google Drive(`drive.file`) 공유 확인.

API 키나 회의 데이터는 이 저장소에 올리지 않습니다. 키는 각 기기 브라우저에만 저장됩니다.
