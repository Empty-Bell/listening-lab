# 리스닝 랩 변환기 (Windows)

오디오 파일, 회의 녹화 영상, 유튜브 링크를 **오디오(`.webm`, Opus 48kbps 모노) + 자막(`.srt`, 화자 구분)** 으로 바꿉니다.
결과는 `%USERPROFILE%\ListeningLab\inbox` 에 생기고, 웹앱의 "가져오기"에서 이 두 파일을 고르면 됩니다.

## 쓰는 법

- 파일: `리스닝랩_변환.bat` 위로 오디오·영상 파일을 끌어다 놓기 (여러 개 가능)
- 유튜브: `리스닝랩_변환.bat` 을 더블클릭하고 링크 붙여넣기 → 빈 줄에서 엔터
- 원본 옆에 같은 이름의 `.srt` 가 이미 있으면(예: Vibe 창에서 직접 만든 자막) 전사를 건너뛰고 그 자막을 씁니다.

## 필요한 것 (모두 무료)

| 도구 | 어디서 | 비고 |
| --- | --- | --- |
| Vibe | 이미 설치됨 | 함께 설치된 `vibe-server.exe` 와 `ffmpeg.exe` 를 씁니다. 모델(Parakeet 등), VAD, 화자 구분 모델은 Vibe 창에서 한 번 내려받아 두세요 |
| yt-dlp, Deno | 첫 유튜브 변환 때 자동으로 `ListeningLab\tools` 에 내려받음 | yt-dlp 는 매번 최신판으로 올립니다 |
| curl | Windows 10/11 기본 포함 | |

## 설정 바꾸기 (선택)

`%USERPROFILE%\ListeningLab\config.json` 을 만들면 자동 탐색 대신 이 값을 씁니다.

```json
{ "vibe": "C:\\...\\vibe.exe", "ffmpeg": "C:\\...\\ffmpeg.exe", "model": "C:\\...\\parakeet.gguf",
  "vad": "C:\\...\\ggml-silero-v6.2.0.bin", "diarize": "C:\\...\\nemotron-3-diarization-Q8_0.gguf",
  "language": "en", "bitrate": "48k" }
```

유튜브 다운로드는 개인 학습용으로만 쓰고 재배포하지 않습니다.
