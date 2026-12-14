// 핏자국 모양(바닥 핏자국과 같은 모양 + 카툰식 흘러내림). 벽 그림판과 기둥·사물 셰이더가 같이 쓴다.
// 쓰기 전에 bSEED(씨앗, 정수)와 bGrow(퍼지는 시간)를 정한다.

export const DRIP_TIME = 2.2; // 흘러내리는 데 걸리는 시간(초)
export const BLOOD_LIFE = 40; // 이만큼 지나면 오므라들어 사라진다(초)

export const BLOOD_SHAPE_GLSL = /* glsl */ `
  float bSEED;
  float bGrow;
  float bH(float n) { return fract(sin(n * 12.9898 + bSEED * 78.233) * 43758.5453); }
  float bSmin(float a, float b, float k) {
    float r = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, r) - k * r * (1.0 - r);
  }
  float bTaper(vec2 p, vec2 d, float len, float ra, float rb) {
    float t = clamp(dot(p, d) / max(len, 1e-4), 0.0, 1.0);
    return length(p - d * len * t) - mix(ra, rb, t);
  }
  float bEaseOutBack(float x) { float c = 1.6; x -= 1.0; return 1.0 + (c + 1.0) * x * x * x + c * x * x; }
  float bEaseOut(float x) { x = clamp(x, 0.0, 1.0); return 1.0 - (1.0 - x) * (1.0 - x) * (1.0 - x); }

  // 바닥 핏자국과 같은 모양(단위: 반지름 1). x: 덩어리·가시, y: 둘레 방울
  vec2 bShape(vec2 p, float age, float bias) {
    float g = clamp(age / bGrow, 0.0, 1.0);
    float body = bEaseOutBack(g) * (1.0 + 0.15 * bEaseOut(age / 2.0));
    float spikeG = bEaseOut((age - bGrow * 0.1) / (bGrow * 0.9));
    float kind = bH(0.5);
    float spiky = kind < 0.35 ? 0.15 : kind < 0.75 ? 0.75 : 0.45;
    float drag = kind >= 0.75 ? 1.0 : 0.35;
    vec2 q = p;
    float st = 1.0 + bias * drag * 0.9;
    q.x = (q.x - 0.12 * bias * drag) / st;
    q.y *= 1.0 + bias * drag * 0.15;
    float a = atan(q.y, q.x);
    float r0 = (0.3 + 0.08 * bH(1.5)) * body * (1.0 + 0.1 * sin(3.0 * a + bH(1.0) * 6.28) + 0.06 * sin(5.0 * a + bH(2.0) * 6.28) + 0.03 * sin(9.0 * a + bH(2.5) * 6.28));
    float d = length(q) - r0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float an = bH(fi + 200.0) * 6.2832;
      vec2 c = vec2(cos(an), sin(an)) * r0 * (0.75 + 0.3 * bH(fi + 210.0));
      d = bSmin(d, length(q - c) - r0 * (0.35 + 0.25 * bH(fi + 220.0)), 0.08);
    }
    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      if (bH(fi + 7.0) > spiky) continue;
      float an = (fi + bH(fi + 3.0) * 0.9) / 8.0 * 6.2832;
      vec2 dir = vec2(cos(an), sin(an));
      float fwd = max(dir.x, 0.0), back = max(-dir.x, 0.0);
      float len = (0.28 + 0.45 * bH(fi + 20.0)) * (1.0 + bias * fwd * 0.8 - bias * back * 0.5) * spikeG;
      float w = (0.045 + 0.055 * bH(fi + 40.0)) * body;
      float sd = bTaper(p, dir, len, w * 1.2, w * 0.4);
      float bulb = length(p - dir * len) - w * (0.9 + 0.6 * bH(fi + 60.0)) * spikeG;
      d = bSmin(d, bSmin(sd, bulb, 0.03), 0.09);
    }
    float dd = 1e3;
    float dg = bEaseOutBack(clamp((age - bGrow * 0.5) / (bGrow * 0.6), 0.0, 1.0));
    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      if (bH(fi + 90.0) > 0.35 + spiky * 0.6) continue;
      float an = (bH(fi + 80.0) - 0.5) * 6.2832 * (1.0 - 0.5 * bias);
      vec2 dir = vec2(cos(an), sin(an));
      float dist = (0.55 + 0.38 * bH(fi + 100.0)) * (1.0 + bias * max(dir.x, 0.0) * 0.4);
      float rr = (0.03 + 0.05 * bH(fi + 120.0)) * dg; // 바닥보다 조금 크게(벽 그림판 해상도)
      dd = min(dd, length(p - dir * dist) - rr);
    }
    return vec2(d, dd);
  }

  // 흘러내림: 덩어리 아래쪽(-y)에서 끝이 동그란 줄기가 천천히 내려온다(카툰식 주르륵). p·R·L 단위 m
  float bDrips(vec2 p, float d, float R, float L, float age) {
    if (L <= 0.0) return d;
    float n = 1.0 + floor(bH(300.0) * 2.99);
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      if (fi >= n) break;
      float x0 = (bH(fi + 310.0) - 0.5) * 0.9 * R;
      float w = R * (0.07 + 0.05 * bH(fi + 320.0));
      float t = bEaseOut((age - 0.25 - 0.3 * bH(fi + 330.0)) / ${DRIP_TIME.toFixed(1)});
      float len = L * (0.45 + 0.55 * bH(fi + 340.0)) * t;
      vec2 top = vec2(x0, -0.15 * R);
      float sd = bTaper(p - top, vec2(0.0, -1.0), len + 0.15 * R, w, w * 0.8);
      float bulb = length(p - top - vec2(0.0, -len - 0.15 * R)) - w * 1.35 * smoothstep(0.0, 0.15, t);
      d = bSmin(d, min(sd, bulb), 0.02);
    }
    return d;
  }
`;
