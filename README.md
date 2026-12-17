# 싸대기 로그라이크 (가제)

뺨 때리는 손맛 하나로 끝까지 가는 1인칭 근접 로그라이크. 웹 브라우저(PC)에서 돌아갑니다.

## 실행

```
npm install
npm run dev     # http://localhost:5173 — 화면을 클릭하면 바로 시작
npm run build   # 타입 검사 + 빌드
```

## 조작

| 입력 | 동작 |
| --- | --- |
| 우클릭 | 싸대기 (연타하면 손등치기) |
| 좌클릭 | 멱살 잡기 / 떼면 던지기 |
| 잡은 채 우클릭 길게 | 차지 싸대기 |
| WASD / Space / Shift | 이동 / 점프 / 대시 |
| F | 제트팩 (Space 위로, Shift 꾹 부스트) |
| `` ` `` | 디버그 튜닝 패널 |

## 기술

TypeScript · Vite · Three.js · Rapier · postprocessing · Web Audio

효과음 출처는 [src/assets/sfx/CREDITS.txt](src/assets/sfx/CREDITS.txt)에 있습니다.
