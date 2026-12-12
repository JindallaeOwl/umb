import * as THREE from 'three';
import type { Species } from './dummyModel';

// 인형 옷: 몸 셰이더에서 스킨 전 좌표(몸을 만든 자세)로 칠한다 → 드로우콜 0, 래그돌로 꺾여도 몸에 붙어 있다
// 윗옷(몸통 + 소매), 아래옷(허리 아래 + 바짓가랑이), 벨트(+버클). 단은 톱니처럼 찢어지고, 경계엔 검은 선

export interface Outfit {
  top?: { lo: number; hi: number; sleeve: number; tear: number; color: number }; // 아랫단·목선 높이, 소매 길이
  bottom?: { waist: number; len: number; tear: number; color: number }; // 허리 높이, 바짓가랑이 길이(가랑이에서)
  belt?: { y: number; w: number; color: number; buckle?: number }; // 높이, 반폭
  holes?: [number, number, number, number][]; // 찢어진 구멍(중심 x,y,z, 반지름)
}

const GLSL = /* glsl */ `
uniform float uOutK;
uniform vec4 uOSh;   // 어깨 x,y, 팔 방향
uniform vec4 uOHip;  // 골반 관절 x,y, 다리 방향
uniform vec4 uOTop;  // 아랫단, 목선, 소매 길이, 찢김
uniform vec4 uOBot;  // 허리, 바짓가랑이 길이, 찢김, 켜짐
uniform vec4 uOBelt; // 높이, 반폭, 켜짐, 버클
uniform vec3 uOTopC;
uniform vec3 uOBotC;
uniform vec3 uOBeltC;
uniform vec3 uOBuckC;
uniform vec4 uOHole[3];

// 0~1 들쭉날쭉한 톱니(찢어진 단)
float oZig(float a) {
  float s = abs(fract(a) - 0.5) * 2.0;
  float t = abs(fract(a * 2.37 + 0.31) - 0.5) * 2.0;
  return 0.7 * s + 0.3 * t;
}

vec3 oLayer(vec3 col, vec3 cloth, float d) {
  float w = clamp(fwidth(d), 1e-4, 0.01);
  float inside = smoothstep(-w, w, d);
  float edge = smoothstep(0.009 - w, 0.009 + w, d); // 경계 검은 선(천 안쪽으로)
  return mix(col, mix(vec3(0.008), cloth, edge), inside);
}

vec3 applyOutfit(vec3 col) {
  vec3 p = vBindPos / uOutK;
  float ax = abs(p.x);
  vec2 ra = vec2(ax - uOSh.x, p.y - uOSh.y);
  float armT = dot(ra, uOSh.zw);
  float armP = dot(ra, vec2(-uOSh.w, uOSh.z));
  float armholeD = max(-armT, uOSh.x - 0.02 - ax); // > 0 이면 팔이 아닌 곳
  bool onArm = armholeD < 0.0;
  vec2 rl = vec2(ax - uOHip.x, p.y - uOHip.y);
  float legT = max(dot(rl, uOHip.zw), 0.0);
  float legP = dot(rl, vec2(-uOHip.w, uOHip.z));

  float holeD = 1.0; // > 0 이면 구멍 밖(천)
  for (int i = 0; i < 3; i++) {
    vec4 h = uOHole[i];
    if (h.w <= 0.0) continue;
    vec3 q = p - h.xyz;
    float a = atan(q.y, q.x + q.z) / 6.2832;
    holeD = min(holeD, length(q) - h.w * (0.75 + 0.45 * oZig(a * 7.0)));
  }

  // 아래옷
  if (uOBot.w > 0.5 && !onArm) {
    float d;
    if (p.y < uOHip.y - 0.02) {
      float a = atan(p.z, legP) / 6.2832;
      d = uOBot.y - uOBot.z * oZig(a * 6.0) - legT; // 가랑이 아래는 바짓단만
    } else d = uOBot.x - p.y;
    col = oLayer(col, uOBotC, min(d, holeD));
  }
  // 윗옷
  if (uOTop.y > uOTop.x) {
    float a = atan(p.z, p.x) / 6.2832;
    float hem = uOTop.x - uOTop.w * oZig(a * 9.0);
    float d = min(p.y - hem, uOTop.y - p.y);
    float sa = atan(p.z, armP) / 6.2832;
    d = min(d, max(armholeD, uOTop.z - uOTop.w * 0.6 * oZig(sa * 6.0) - armT));
    col = oLayer(col, uOTopC, min(d, holeD));
  }
  // 벨트 + 버클
  if (uOBelt.z > 0.5 && !onArm) {
    col = oLayer(col, uOBeltC, uOBelt.y - abs(p.y - uOBelt.x));
    if (uOBelt.w > 0.5 && p.z > 0.0) col = oLayer(col, uOBuckC, min(uOBelt.y * 1.05 - abs(p.y - uOBelt.x), uOBelt.y * 1.3 - ax));
  }
  return col;
}
`;

export function patchOutfit(mat: THREE.Material, sp: Species, k: number) {
  const o = sp.outfit;
  const c = (v?: number) => new THREE.Color(v ?? 0);
  const holes = [0, 1, 2].map((i) => {
    const h = o.holes?.[i];
    return h ? new THREE.Vector4(...h) : new THREE.Vector4(0, 0, 0, 0);
  });
  const U = {
    uOutK: { value: k },
    uOSh: { value: new THREE.Vector4(sp.shoulder[0], sp.shoulder[1], Math.sin(sp.restArm), -Math.cos(sp.restArm)) },
    uOHip: { value: new THREE.Vector4(sp.hip[0], sp.hip[1], Math.sin(sp.restLeg), -Math.cos(sp.restLeg)) },
    uOTop: { value: o.top ? new THREE.Vector4(o.top.lo, o.top.hi, o.top.sleeve, o.top.tear) : new THREE.Vector4(0, 0, 0, 0) },
    uOBot: { value: o.bottom ? new THREE.Vector4(o.bottom.waist, o.bottom.len, o.bottom.tear, 1) : new THREE.Vector4() },
    uOBelt: { value: o.belt ? new THREE.Vector4(o.belt.y, o.belt.w, 1, o.belt.buckle !== undefined ? 1 : 0) : new THREE.Vector4() },
    uOTopC: { value: c(o.top?.color) },
    uOBotC: { value: c(o.bottom?.color) },
    uOBeltC: { value: c(o.belt?.color) },
    uOBuckC: { value: c(o.belt?.buckle) },
    uOHole: { value: holes },
  };
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    Object.assign(sh.uniforms, U);
    const i = sh.fragmentShader.indexOf('void main()');
    sh.fragmentShader = sh.fragmentShader.slice(0, i) + GLSL + sh.fragmentShader.slice(i);
    sh.fragmentShader = sh.fragmentShader.replace('applyMarks(diffuseColor.rgb)', 'applyMarks(applyOutfit(diffuseColor.rgb))');
  };
}
