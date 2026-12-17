import * as THREE from 'three';
import { tuning } from '../debug/tuning';
import { settings } from '../core/settings';

// 핏자국 모양(바닥·벽·기둥·사물·인형 공용)과 흘러내림. 테두리 없이 한 가지 색으로 칠하고, 마르면서 검붉어진다.
// 쓰기 전에 bSEED(씨앗, 정수), bGrow(퍼지는 시간), bMinW(가장 가는 선의 반굵기, 반지름 1 기준)를 정한다.

// 피 묘사를 '약하게'로 골랐으면 카툰식 예전 모양(둥근 덩어리·진한 테두리·웅덩이 없음) 셰이더만 만든다.
// 시작할 때 한 번 정해지고, 바꾸면 페이지를 새로 연다(game.ts의 closeMenu). 피가 묻고 흐르고 사라지는 나머지는 두 모양이 같이 쓴다
export const OLD_BLOOD = settings.blood === 'weak';
if (OLD_BLOOD) Object.assign(tuning.fx, { bloodColor: '#c41f2a', bloodDry: '#a01a22', bloodCorner: 0, bloodAmount: 0.6 });
const glslColor = (hex: number) => `vec3(${new THREE.Color(hex).toArray().map((v) => v.toFixed(5)).join(', ')})`;
export const RIM_COLOR = glslColor(0x7e0d15); // 예전 모양의 진한 테두리 색
export const RIM_W = 0.006; // 그 굵기(m)

export const DRIP_TIME = 2.2; // 흘러내리는 데 걸리는 시간(초)
export const BLOOD_LIFE = 40; // 이만큼 지나면 오므라들어 사라진다(초)
export const BLOOD_EXT = 1.3; // 가장 멀리 튄 점까지의 거리(반지름 1 기준). 그리는 사각형 크기

/** 피 색(바닥·벽·사물·인형 모두 같은 값을 쓴다) */
export const bloodColor = { value: new THREE.Color(0xb3141f) };
/** 마른 피 색 */
export const bloodDry = { value: new THREE.Color(0x7a0e16) };
export const DRY_END = OLD_BLOOD ? 14 : 16; // 다 마르는 때(초)

/**
 * 부딪힌 속도를 모양 값 하나로 묶는다. along = 면을 따라가는 속도, into = 면에 수직인 속도(m/s)
 * - 비스듬할수록(쏠림) 날아가던 쪽으로 길쭉하고, 똑바로 떨어지면 둥글다
 * - 빠를수록(세기) 줄기와 점이 많고 길다. 느리면 매끈한 방울 자국
 */
export function bloodFlow(along: number, into: number) {
  if (OLD_BLOOD) return Math.round(Math.min(1, along / 5) * 60) * 64; // 예전 모양은 쏠림만 쓴다
  const speed = Math.hypot(along, into);
  const lean = (along / Math.max(speed, 1e-3)) * Math.min(1, speed / 3);
  const force = Math.min(1, Math.max(0, (speed - 2.5) / 7.5));
  return Math.round(lean * 60) * 64 + Math.round(force * 60);
}

const NEW_SHAPE = /* glsl */ `
  // 피가 튄 모양까지의 거리(안쪽이 음수). 단위: 반지름 1. flow = bloodFlow()로 묶은 속도
  // 울퉁불퉁한 덩어리 + 굵고 짧은 줄기(끝이 방울로 맺힘) + 둘레에 튄 방울 + 한쪽에 몰린 잔 파편. 길고 뾰족한 선은 과하다(사용자 지적)
  // 줄기·점은 둘레를 칸으로 나눠 가까운 세 칸만 계산한다 → 수십 개여도 싸다
  float bShape(vec2 p, float age, float flow) {
    float fl = floor(flow + 0.5);
    float bias = floor(fl / 64.0) / 60.0;
    float force = mod(fl, 64.0) / 60.0;
    force = clamp(force + (bH(0.5) - 0.5) * 0.35, 0.0, 1.0); // 같은 속도라도 조금씩 다르게

    float g = clamp(age / bGrow, 0.0, 1.0);
    float body = bEaseOutBack(g) * (1.0 + 0.15 * bEaseOut(age / 2.0)); // 퍼진 뒤에도 천천히 조금 더 번진다
    float spikeG = bEaseOut((age - bGrow * 0.1) / (bGrow * 0.9));

    // 덩어리: 비스듬히 부딪힐수록 날아가던 쪽(+x)으로 길쭉해지며 앞이 좁아진다. 세게 부딪힐수록 둘레가 거칠다
    vec2 q = p;
    q.x = (q.x - 0.16 * bias) / (1.0 + bias * 0.85);
    q.y *= 1.0 + bias * (0.1 + 0.7 * max(q.x, 0.0));
    float r0 = (0.28 + 0.09 * bH(1.5)) * body;
    float n = bNoise(q * 5.0 + 20.0) * 0.7 + bNoise(q * 13.0 + 40.0) * 0.3 - 0.5;
    float d = length(q) - r0 * (1.0 + (0.45 + 0.45 * force) * n);
    // 옆으로 불룩 나온 혹
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float an = bH(fi + 200.0) * 6.2832;
      float far = 0.7 + (0.2 + 0.4 * force) * bH(fi + 210.0);
      vec2 c = vec2(cos(an), sin(an)) * r0 * far;
      d = bSmin(d, length(q - c) - r0 * (0.62 - 0.32 * far + 0.15 * bH(fi + 220.0)), 0.07);
    }

    float turn = atan(p.y, p.x) / 6.2832 + 0.5;
    // 줄기: 굵고 짧게. 끝은 대부분 동그랗게 맺히고 일부만 뾰족하다
    const float N = 20.0;
    float cell = floor(turn * N);
    for (int i = -1; i <= 1; i++) {
      float c = mod(cell + float(i) + N, N);
      float an = ((c + 0.5 + (bH(c + 3.0) - 0.5) * 0.8) / N - 0.5) * 6.2832;
      vec2 dir = vec2(cos(an), sin(an));
      float fwd = 1.0 + bias * 0.9 * dir.x;
      if (bH(c + 30.0) > (0.12 + 0.75 * force) * fwd) continue;
      float hl = bH(c + 60.0);
      // 길쭉해진 덩어리의 그 방향 가장자리
      float edge = r0 * (1.0 + bias * (dir.x > 0.0 ? 1.0 * dir.x * dir.x : 0.2 * dir.x * dir.x));
      float len = min(edge + (0.04 + (0.07 + 0.17 * force) * hl) * fwd, 1.05) * spikeG;
      float w = 0.012 + 0.02 * bH(c + 90.0);
      float s0 = r0 * 0.75;
      float L = max(len - s0, 1e-3);
      float t = clamp((dot(p, dir) - s0) / L, 0.0, 1.0);
      float knob = bH(c + 120.0); // 끝 모양
      float tip = knob < 0.65 ? 0.8 : 0.35;
      float sd = length(p - dir * (s0 + L * t)) - max(w * (tip + 2.2 * (1.0 - t) * (1.0 - t)), bMinW) * spikeG;
      if (knob < 0.65) sd = bSmin(sd, length(p - dir * len) - w * (1.2 + 1.3 * bH(c + 180.0)) * spikeG, 0.015);
      d = bSmin(d, sd, 0.035);
      // 끝에서 떨어져 나간 방울
      if (bH(c + 210.0) < 0.4) {
        float rb = max(w * (0.6 + 0.9 * bH(c + 240.0)), bMinW);
        float gap = rb + w * 2.0 + 0.05 * bH(c + 150.0);
        d = min(d, bTaper(p - dir * (len + gap), dir, 0.05 * hl * fwd, rb * 0.5, rb) + (1.0 - spikeG) * 0.1);
      }
    }
    // 둘레에 튄 방울: 작은 것이 대부분, 가끔 굵은 것. 비스듬하면 날아간 쪽에 몰리고 조금 길쭉
    float dg = bEaseOut((age - bGrow * 0.4) / (bGrow * 0.6));
    if (dg > 0.0) {
      const float M = 13.0;
      cell = floor(turn * M);
      for (int k = 0; k < 2; k++) {
        for (int i = -1; i <= 1; i++) {
          float c = mod(cell + float(i) + M, M) + float(k) * 40.0 + 400.0;
          float an = ((mod(c - 400.0, 40.0) + 0.5 + (bH(c) - 0.5) * 0.9) / M - 0.5) * 6.2832;
          vec2 dir = vec2(cos(an), sin(an));
          float fwd = 1.0 + bias * 0.9 * dir.x;
          if (bH(c + 100.0) > (0.15 + 0.5 * force) * fwd) continue;
          float far = bH(c + 200.0);
          float dist = min(0.44 + (k == 0 ? 0.2 : 0.3 + 0.35 * force) * far * fwd + 0.25 * bias * max(dir.x, 0.0), 1.15);
          float h4 = bH(c + 300.0);
          h4 *= h4 * h4;
          float rr = max(0.009 + (0.04 + 0.03 * force) * h4, bMinW);
          float el = min(rr * (0.8 * bH(c + 350.0) + 3.0 * bias * (0.4 + far)), 0.1); // 꼬리
          d = min(d, bTaper(p - dir * (dist + el), -dir, el, rr, rr * 0.3) + (1.0 - dg) * 0.06);
        }
      }
      // 한쪽에 몰린 잔 파편(노이즈의 봉우리만 남김). 벽 그림판은 칸이 굵어 못 그린다
      if (bMinW < 0.012 && force > 0.25) {
        float an = bias > 0.3 ? (bH(500.0) - 0.5) * 1.2 : bH(500.0) * 6.2832;
        float r = length(p);
        float side = dot(p, vec2(cos(an), sin(an))) / max(r, 1e-3); // 그 방향이면 1
        float thr = 0.66 + 0.5 * smoothstep(0.9, 0.45, side) + 0.35 * smoothstep(0.5, 0.95, r) + (1.0 - dg) * 0.5 + (1.0 - force) * 0.12;
        // 조건으로 끊지 않고 거리만 멀어지게 한다(끊으면 경계에 희미한 점선 원이 생겼음)
        d = min(d, (thr - bNoise(p * 24.0 + 60.0)) * 0.035 + max(thr - 0.95, 0.0) * 0.6);
      }
    }
    return d;
  }
`;

const OLD_SHAPE = /* glsl */ `
  // 예전 모양: 둥근 덩어리 + 끝이 동그란 굵은 가시 + 둘레 방울. 종류는 씨앗마다(웅덩이 / 튄 자국 / 끌린 자국)
  float bShape(vec2 p, float age, float flow) {
    float bias = floor(floor(flow + 0.5) / 64.0) / 60.0;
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
    // 작은 방울은 테두리 없이: 안쪽으로 갈수록 거리를 크게 부풀려 테두리 폭이 거의 0이 되게 한다
    return min(d, dd < 0.0 ? dd * 8.0 : dd);
  }
`;

export const BLOOD_SHAPE_GLSL = /* glsl */ `
  float bSEED;
  float bGrow;
  float bMinW;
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

  float bNoise(vec2 p) {
    vec2 i = floor(p), f = p - i;
    f = f * f * (3.0 - 2.0 * f);
    float k = i.x + i.y * 57.0;
    return mix(mix(bH(k), bH(k + 1.0), f.x), mix(bH(k + 57.0), bH(k + 58.0), f.x), f.y);
  }

  // 마른 정도(0 젖음 ~ 1 마름)
  float bDryness(float age) { return smoothstep(2.0, ${DRY_END.toFixed(1)}, age); }

  ${OLD_BLOOD ? OLD_SHAPE : NEW_SHAPE}
  // 흘러내림: 덩어리 아래쪽(-y)에서 가는 줄기가 천천히 내려온다. 살짝 구불거리며 가늘어지고 끝에만 조금 맺힌다. p·R·L 단위 m
  float bDrips(vec2 p, float d, float R, float L, float age) {
    if (L <= 0.0) return d;
    float n = 1.0 + floor(bH(300.0) * 2.99);
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      if (fi >= n) break;
      float x0 = (bH(fi + 310.0) - 0.5) * 0.9 * R;
      float w = ${OLD_BLOOD ? 'R * (0.07 + 0.05 * bH(fi + 320.0))' : 'max(R * (0.022 + 0.045 * bH(fi + 320.0)), bMinW * R)'};
      float t = bEaseOut((age - 0.25 - 0.3 * bH(fi + 330.0)) / ${DRIP_TIME.toFixed(1)});
      float len = L * (0.45 + 0.55 * bH(fi + 340.0)) * t;
      vec2 top = vec2(x0${OLD_BLOOD ? '' : ' + (bNoise(vec2(p.y / R * 1.3, fi * 9.0 + 70.0)) - 0.5) * w * 1.6'}, -0.15 * R);
      float sd = bTaper(p - top, vec2(0.0, -1.0), len + 0.15 * R, ${OLD_BLOOD ? 'w, w * 0.8' : 'w * 1.5, w * 0.7'});
      float bulb = length(p - top - vec2(0.0, -len - 0.15 * R)) - w * ${OLD_BLOOD ? '1.35' : '1.15'} * smoothstep(0.0, 0.15, t);
      d = bSmin(d, min(sd, bulb), 0.02);
    }
    return d;
  }
`;
