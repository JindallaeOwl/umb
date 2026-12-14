import * as THREE from 'three';
import { rand } from '../core/pool';
import { tuning } from '../debug/tuning';
import { BLOOD_SHAPE_GLSL, BLOOD_LIFE } from './bloodShape';

// 기둥·상자·의자에 묻는 피: 물체 자기 좌표에 핏자국 목록을 두고, 물체 셰이더가 직접 모양을 계산해 칠한다(드로우콜 0).
// 자기 좌표라 물체가 굴러가도, 부서져 조각이 날아가도 피가 붙은 채 따라가고, 맞은 면 밖으로는 안 나간다.
// 세로 면에 묻은 큰 자국은 묻은 순간의 아래쪽으로 주르륵 흘러내린다.

export const SB_MAX = 12; // 물체 하나에 남는 핏자국 수(넘치면 오래된 것부터 덮어씀)
const PER = 4; // 핏자국 하나에 vec4 4개

/** 모든 표면 피 재질이 같이 쓰는 값 */
export const sbShared = {
  uSbTime: { value: 0 },
  uSbGrow: { value: 0.22 },
  uSbColor: { value: new THREE.Color(0xc41f2a) },
  uSbRimColor: { value: new THREE.Color(0x7e0d15) },
  uSbDry: { value: new THREE.Color(0xa01a22) },
  uSbRim: { value: 0.006 },
};

const _ex = new THREE.Vector3();
const _ey = new THREE.Vector3();
const _t = new THREE.Vector3();

/** 물체 하나(조각들까지)의 핏자국 목록. 좌표는 물체 자기 좌표 */
export class BloodSlots {
  readonly data = Array.from({ length: SB_MAX * PER }, () => new THREE.Vector4());
  readonly count = { value: 0 };
  private next = 0;

  /**
   * pos·n·down·vel은 모두 물체 자기 좌표. down = 중력 방향, vel = 핏방울 속도, size = 반지름 대략(m)
   */
  add(pos: THREE.Vector3, n: THREE.Vector3, down: THREE.Vector3, vel: THREE.Vector3, size: number) {
    const i = this.next;
    this.next = (this.next + 1) % SB_MAX;
    this.count.value = Math.min(SB_MAX, this.count.value + 1);
    // 면 위의 '위쪽'(ey): 중력의 반대를 면에 눕힌 것. 수평면이면 아무 방향
    _t.copy(down).addScaledVector(n, -n.dot(down));
    const vertical = _t.length();
    if (vertical > 0.3) _ey.copy(_t).multiplyScalar(-1 / vertical);
    else {
      _ey.set(1, 0, 0).addScaledVector(n, -n.x);
      if (_ey.lengthSq() < 0.1) _ey.set(0, 0, 1).addScaledVector(n, -n.z);
      _ey.normalize();
    }
    _ex.crossVectors(_ey, n);
    const du = vel.dot(_ex);
    const dv = vel.dot(_ey);
    const hs = Math.hypot(du, dv);
    const R = size * 1.2 * tuning.fx.bloodSize;
    const ang = hs > 0.3 ? Math.atan2(dv, du) : rand(0, Math.PI * 2);
    // 세로 면의 큰 자국만 흘러내린다
    const drip = vertical > 0.7 && R > 0.09 ? rand(0.2, 0.55) * Math.min(1, (R - 0.09) / 0.12 + 0.4) : 0;
    const d = this.data;
    d[i * PER].set(pos.x, pos.y, pos.z, R);
    d[i * PER + 1].set(n.x, n.y, n.z, sbShared.uSbTime.value);
    d[i * PER + 2].set(_ey.x, _ey.y, _ey.z, Math.floor(rand(0, 1000)));
    d[i * PER + 3].set(Math.min(1, hs / 5), ang, drip, 0);
  }

  clear() {
    this.count.value = 0;
    this.next = 0;
  }
}

const VERT_HEAD = /* glsl */ `
  uniform vec3 uSbOff;
  varying vec3 vSbP;
  varying vec3 vSbN;
`;
const VERT_BODY = /* glsl */ `
  vSbP = position + uSbOff;
  vSbN = normal;
`;
const FRAG_UNIFORMS = /* glsl */ `
  uniform vec4 uSb[${SB_MAX * PER}];
  uniform int uSbN;
  uniform float uSbTime;
  uniform float uSbGrow;
  uniform vec3 uSbColor;
  uniform vec3 uSbRimColor;
  uniform vec3 uSbDry;
  uniform float uSbRim;
  ${BLOOD_SHAPE_GLSL}
`;
const FRAG_HEAD = FRAG_UNIFORMS + /* glsl */ `
  varying vec3 vSbP;
  varying vec3 vSbN;
`;

/**
 * 핏자국을 칠하는 조각. pos·nrm = 핏자국 목록과 같은 좌표의 위치·법선 식.
 * curved = 곡면(인형 몸): 같은 평면 대신 법선이 비슷하고 표면 가까운 곳에 접평면으로 펴서 칠한다
 */
function fragBody(pos: string, nrm: string, curved: boolean) {
  const reject = curved
    ? 'dot(sn, s1.xyz) < 0.3 || abs(dot(q, s1.xyz)) > 0.6 * s0.w'
    : 'dot(sn, s1.xyz) < 0.9 || abs(dot(q, s1.xyz)) > 0.025';
  return /* glsl */ `
  float sbRimA = 0.0, sbInA = 0.0;
  vec3 sbFresh = uSbColor;
  if (uSbN > 0) {
    bGrow = uSbGrow;
    float bd = 1e3, bdd = 1e3, bdry = 0.0;
    vec3 sn = normalize(${nrm});
    for (int i = 0; i < ${SB_MAX}; i++) {
      if (i >= uSbN) break;
      vec4 s0 = uSb[i * ${PER}];
      vec4 s1 = uSb[i * ${PER} + 1];
      vec3 q = ${pos} - s0.xyz;
      // 맞은 면에만
      if (${reject}) continue;
      float age = uSbTime - s1.w;
      float fade = 1.0 - clamp((age - ${BLOOD_LIFE.toFixed(1)}) / 0.6, 0.0, 1.0);
      if (fade <= 0.0) continue;
      vec4 s2 = uSb[i * ${PER} + 2];
      vec4 s3 = uSb[i * ${PER} + 3];
      float R = s0.w;
      vec3 ey = s2.xyz;
      vec3 ex = cross(ey, s1.xyz);
      vec2 p = vec2(dot(q, ex), dot(q, ey)) / max(fade, 0.001);
      if (abs(p.x) > 1.3 * R || p.y > 1.3 * R || p.y < -1.3 * R - s3.z) continue;
      bSEED = floor(s2.w + 0.5);
      float ca = cos(s3.y), sa = sin(s3.y);
      vec2 pr = vec2(ca * p.x + sa * p.y, -sa * p.x + ca * p.y) / R;
      vec2 sh = bShape(pr, age, s3.x) * R;
      sh.x = bDrips(p, sh.x, R, s3.z, age);
      sh *= max(fade, 0.001);
      if (min(sh.x, sh.y) < min(bd, bdd)) bdry = smoothstep(2.0, 14.0, age);
      bd = min(bd, sh.x);
      bdd = min(bdd, sh.y);
    }
    // 비스듬히 멀리서 보면 폭이 커져 번지므로 상한
    float bfw = min(max(fwidth(bd), 1e-4), 0.01);
    sbRimA = 1.0 - smoothstep(-bfw, bfw, bd);
    sbInA = 1.0 - smoothstep(-bfw, bfw, min(bd + uSbRim, bdd));
    sbFresh = mix(uSbColor, uSbDry, bdry);
  }
`;
}
const FRAG_BODY = fragBody('vSbP', 'vSbN', false);
// 바닥·벽 피처럼 조명을 받지 않은 색으로 덮는다
const FRAG_OUT = /* glsl */ `
  outgoingLight = mix(outgoingLight, uSbRimColor, sbRimA);
  outgoingLight = mix(outgoingLight, sbFresh, sbInA);
`;

/** 이미 위치·법선 varying이 있는 셰이더(인형 몸)에 끼울 조각들 */
export function curvedBloodGLSL(pos: string, nrm: string) {
  return { head: FRAG_UNIFORMS, body: fragBody(pos, nrm, true), out: FRAG_OUT };
}

/** 셰이더 uniforms에 넣을 값 */
export function bloodUniforms(slots: BloodSlots) {
  return { uSb: { value: slots.data }, uSbN: slots.count, ...sbShared };
}

/**
 * base 재질을 복제해 핏자국을 칠하게 한다(물체마다 하나, 프로그램은 공유).
 * offset = 이 메시 좌표 → 물체 자기 좌표(조각 메시는 조각 가운데 기준이라)
 */
export function bloodMat(base: THREE.MeshToonMaterial, slots: BloodSlots, offset?: THREE.Vector3) {
  const m = base.clone();
  const u = { ...bloodUniforms(slots), uSbOff: { value: offset ? offset.clone() : new THREE.Vector3() } };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_HEAD)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VERT_BODY);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FRAG_HEAD)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + FRAG_BODY)
      .replace('#include <opaque_fragment>', FRAG_OUT + '\n#include <opaque_fragment>');
  };
  m.customProgramCacheKey = () => 'surfaceBlood';
  return m;
}

/** 매 프레임 시간을 넘긴다 */
export function updateSurfaceBlood(dt: number) {
  sbShared.uSbTime.value += dt;
  sbShared.uSbGrow.value = tuning.fx.bloodGrow;
}
