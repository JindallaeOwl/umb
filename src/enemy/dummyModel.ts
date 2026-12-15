import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Outfit } from './outfit';
import { vivid } from '../render/palette';
import { regOutline } from '../render/toon';

// 연습용 몬스터 봉제 인형 외형: 이음새 없는 한 덩어리 몸 + 머리에 꿰매 붙인 조각(귀·뿔)
// - 부위마다 둥근 모양(거리 함수)을 부드럽게 녹여 붙이고, 마칭 큐브로 메시 하나를 뽑는다
// - 팔·다리는 몸에만 녹아 붙고 서로는 붙지 않는다
// - 7부위 뼈에 스킨을 입혀 래그돌·자세를 그대로 따른다
// - 종족(고블린·인간·오크)마다 치수가 다르다. 시작할 때 종족마다 한 번만 만든다(크기 1 기준, 종류별로 복사해 키운다)
// - 바느질 자국·덧댄 천은 몸 셰이더에서 칠한다(plush.ts)

export type V3 = [number, number, number];

// 얼굴: 눈·입 자리(머리 정면 접평면 좌표, 머리 반지름 0.2 기준)와 생김새
export interface FaceStyle {
  eyeX: number;
  eyeY: number;
  mouthY: number;
  kind: 'plain' | 'goblin' | 'orc';
}

export interface Species {
  name: 'goblin' | 'human' | 'orc';
  color: number; // 몸 천 색
  patchColor: number; // 덧댄 천 색
  // 골반(구)
  pelvisC: V3;
  pelvisR: number;
  // 몸통: 아래(y0, r0) → 위(y1, r1) 굵기, 어깨 가로 캡슐(±shX, shY, shR), 앞뒤 납작함
  torso: { y0: number; y1: number; r0: number; r1: number; shX: number; shY: number; shR: number; flat: number };
  // 머리(구) + 목(캡슐)
  headC: V3;
  headR: number;
  neck: { y0: number; y1: number; r: number };
  chin?: { drop: number; r: number }; // 머리 아래로 늘어진 턱(길쭉한 머리)
  headScale?: V3; // 머리를 축별로 늘림(넓적한 머리)
  headBumps?: { c: V3; r: V3 }[]; // 얼굴 굴곡(눈썹뼈·코·광대·아랫입술): 머리 중심 기준 타원체
  face: FaceStyle;
  // 팔: 어깨 관절, 길이, 굵기(뿌리→끝), 벙어리장갑 같은 손(구)
  shoulder: V3;
  armLen: number;
  armR: [number, number];
  handR: number;
  // 다리: 골반 관절, 길이(서 있을 때 발바닥이 바닥에 닿게), 굵기
  hip: V3;
  legLen: number;
  legR: [number, number];
  foot?: { r: number; fwd: number }; // 발(납작한 타원, 바닥에 닿음)
  // 몸을 만드는 자세(= 뼈를 입히는 기준 자세): 팔다리를 벌린 자세.
  // 팔이 몸통에 붙은 채로 만들면 그 사이가 막으로 메워져, 팔을 벌릴 때 오리 물갈퀴처럼 늘어난다
  restArm: number;
  restLeg: number;
  idleArm: number; // 평소 서 있을 때 팔 벌림(배가 나온 몸이면 더 벌려야 몸통에 안 파묻힌다)
  // 몸 전체를 감싸는 캡슐(서 있을 때·날아갈 때 물리): 반지름, 원통 반높이, 중심 높이
  capR: number;
  capHalf: number;
  centerY: number;
  collarY: number; // 멱살 잡는 높이
  patch: { at: V3; n: V3; r: number }; // 덧댄 천(몸 표면 근처 한 점, 바깥 방향, 반지름)
  outfit: Outfit; // 옷(outfit.ts)
}

// 키 작고 넙데데한 카툰 고블린: 짧은 다리, 둥글고 넓은 몸, 큰 머리, 긴 뾰족 귀와 코
export const GOBLIN: Species = {
  name: 'goblin',
  color: 0x6fae55,
  patchColor: 0xa8743f,
  pelvisC: [0, 0.52, 0],
  pelvisR: 0.2,
  torso: { y0: 0.56, y1: 0.78, r0: 0.29, r1: 0.26, shX: 0.19, shY: 0.86, shR: 0.12, flat: 0.82 },
  // 위가 넓고 아래로 길쭉하게 늘어진 머리(턱)
  headC: [0, 1.25, 0],
  headR: 0.23,
  neck: { y0: 0.86, y1: 1.0, r: 0.1 },
  chin: { drop: 0.21, r: 0.155 },
  face: { eyeX: 0.088, eyeY: 0.06, mouthY: -0.235, kind: 'goblin' },
  shoulder: [0.3, 0.88, 0],
  armLen: 0.38,
  armR: [0.088, 0.075],
  handR: 0.095,
  hip: [0.13, 0.5, 0],
  legLen: 0.385,
  legR: [0.125, 0.115],
  restArm: 0.75,
  restLeg: 0.22,
  idleArm: 0.42,
  capR: 0.34,
  capHalf: 0.405,
  centerY: 0.745,
  collarY: 0.95,
  patch: { at: [0.12, 0.66, 0.23], n: [0.45, 0.05, 0.89], r: 0.075 },
  // 찢어진 가죽 조끼(소매 없음) + 너덜너덜한 반바지 + 끈 벨트
  outfit: {
    top: { lo: 0.47, hi: 0.93, sleeve: 0, tear: 0.07, color: 0x8a5a33 },
    bottom: { waist: 0.56, len: 0.14, tear: 0.06, color: 0x6b4426 },
    belt: { y: 0.57, w: 0.022, color: 0x4a3520 },
    holes: [[0.1, 0.69, 0.22, 0.05], [-0.17, 0.8, 0.17, 0.035]],
  },
};

// 그냥 인간: 예전 허수아비 치수 그대로(일자 몸통·넓은 어깨·굵은 목·일자 다리. 허리 잘록·처진 어깨 금지)
export const HUMAN: Species = {
  name: 'human',
  color: 0xe6d3b0,
  patchColor: 0x5b7fb0,
  pelvisC: [0, 0.9, 0],
  pelvisR: 0.15,
  torso: { y0: 0.95, y1: 1.27, r0: 0.18, r1: 0.19, shX: 0.15, shY: 1.36, shR: 0.1, flat: 0.74 },
  headC: [0, 1.73, 0],
  headR: 0.2,
  neck: { y0: 1.4, y1: 1.56, r: 0.078 },
  face: { eyeX: 0.07, eyeY: 0.03, mouthY: -0.085, kind: 'plain' },
  shoulder: [0.25, 1.4, 0],
  armLen: 0.46,
  armR: [0.075, 0.062],
  handR: 0.07,
  hip: [0.095, 0.9, 0],
  legLen: 0.826,
  legR: [0.085, 0.08],
  restArm: 0.75,
  restLeg: 0.2,
  idleArm: 0.12,
  capR: 0.3,
  capHalf: 0.65,
  centerY: 0.95,
  collarY: 1.6,
  patch: { at: [-0.1, 1.15, 0.12], n: [-0.4, 0.05, 0.92], r: 0.06 },
  // 반소매 셔츠(벨트 밑으로 넣어 입음) + 긴 바지 + 버클 벨트
  outfit: {
    top: { lo: 0.99, hi: 1.5, sleeve: 0.2, tear: 0, color: 0x5b7fb0 },
    bottom: { waist: 1.0, len: 0.62, tear: 0, color: 0x7a5c3e },
    belt: { y: 1.0, w: 0.03, color: 0x3b2a20, buckle: 0xd9b44a },
  },
};

// 큰 오크: 뚱뚱한 배, 짧고 굵은 다리와 큰 발, 목 없이 어깨에 박힌 넓적하고 턱살 늘어진 머리, 솟은 귀, 굽은 뿔
export const ORC: Species = {
  name: 'orc',
  color: 0x9cb846,
  patchColor: 0x8c3b34,
  pelvisC: [0, 0.95, 0.1], // 앞으로 불룩한 배
  pelvisR: 0.46,
  torso: { y0: 0.85, y1: 1.35, r0: 0.44, r1: 0.38, shX: 0.3, shY: 1.45, shR: 0.18, flat: 0.85 },
  headC: [0, 1.82, 0],
  headR: 0.23,
  headScale: [1.35, 0.95, 1.05], // 옆으로 넓적한 머리
  chin: { drop: 0.1, r: 0.16 }, // 늘어진 턱살
  // 툭 튀어나와 눈을 덮는 눈썹뼈, 뭉툭한 코, 불룩한 광대(팔자 주름), 두툼한 아랫입술
  headBumps: [
    { c: [0, 0.075, 0.165], r: [0.15, 0.035, 0.05] },
    { c: [0, -0.035, 0.19], r: [0.05, 0.036, 0.042] },
    { c: [0.085, -0.06, 0.155], r: [0.06, 0.045, 0.05] },
    { c: [-0.085, -0.06, 0.155], r: [0.06, 0.045, 0.05] },
    { c: [0, -0.165, 0.13], r: [0.11, 0.04, 0.055] },
  ],
  neck: { y0: 1.45, y1: 1.66, r: 0.13 }, // 짧다. 머리가 몸에 녹아 붙지 않게 너무 굵지 않게
  face: { eyeX: 0.078, eyeY: 0.025, mouthY: -0.125, kind: 'orc' },
  shoulder: [0.5, 1.5, 0],
  armLen: 0.6,
  armR: [0.145, 0.125],
  handR: 0.15,
  hip: [0.21, 0.6, 0],
  legLen: 0.5,
  legR: [0.17, 0.16],
  foot: { r: 0.17, fwd: 0.07 },
  restArm: 0.75,
  restLeg: 0.18,
  idleArm: 0.38,
  capR: 0.48,
  capHalf: 0.545,
  centerY: 1.025,
  collarY: 1.62,
  patch: { at: [0.2, 1.62, 0.12], n: [0.6, 0.55, 0.58], r: 0.07 },
  // 배 밑에 두른 찢어진 허리 천(다리는 맨살)
  outfit: {
    bottom: { waist: 0.66, len: 0.14, tear: 0.09, color: 0x6b4a30 },
    holes: [[0.24, 0.47, 0.16, 0.04]],
  },
};

// 파스텔 배경에서 도드라지게 캐릭터 몸·옷 색을 선명하게(palette.ts)
for (const sp of [GOBLIN, HUMAN, ORC]) {
  sp.color = vivid(sp.color);
  const o = sp.outfit;
  if (o.top) o.top.color = vivid(o.top.color);
  if (o.bottom) o.bottom.color = vivid(o.bottom.color);
  if (o.belt) o.belt.color = vivid(o.belt.color);
}

const sdSphere = (x: number, y: number, z: number, c: V3, r: number) => Math.hypot(x - c[0], y - c[1], z - c[2]) - r;
// 타원체(근사)
const sdEll = (x: number, y: number, z: number, c: V3, rx: number, ry: number, rz: number) =>
  (Math.hypot((x - c[0]) / rx, (y - c[1]) / ry, (z - c[2]) / rz) - 1) * Math.min(rx, ry, rz);

function sdCapsule(x: number, y: number, z: number, a: V3, b: V3, r: number) {
  const px = x - a[0], py = y - a[1], pz = z - a[2];
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const h = Math.max(0, Math.min(1, (px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz)));
  return Math.hypot(px - bx * h, py - by * h, pz - bz * h) - r;
}

// 끝으로 갈수록 가늘어지는 캡슐(a 쪽 반지름 ra, b 쪽 rb)
function sdTaper(x: number, y: number, z: number, a: V3, b: V3, ra: number, rb: number) {
  const px = x - a[0], py = y - a[1], pz = z - a[2];
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const h = Math.max(0, Math.min(1, (px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz)));
  return Math.hypot(px - bx * h, py - by * h, pz - bz * h) - (ra + (rb - ra) * h);
}

function smin(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

export const limbEnd = (root: V3, side: number, ang: number, len: number): V3 => [root[0] * side + side * Math.sin(ang) * len, root[1] - Math.cos(ang) * len, 0];

// 서로 붙어 움직여도 되는 부위(관절로 이어진 것)끼리만 스킨이 섞인다
const ADJ = [
  [0, 1, 5, 6],
  [1, 0, 2, 3, 4],
  [2, 1],
  [3, 1],
  [4, 1],
  [5, 0],
  [6, 0],
];

/** 종족 하나의 몸 모양(거리 함수)과 메시. 부위 번호는 dummy.ts와 같다: 골반, 몸통, 머리, 팔L, 팔R, 다리L, 다리R */
export class BodyShape {
  private armE: V3[];
  private legE: V3[];
  private d = new Float64Array(7);
  private geo: THREE.BufferGeometry | null = null;

  constructor(readonly sp: Species) {
    this.armE = [limbEnd(sp.shoulder, 1, sp.restArm, sp.armLen), limbEnd(sp.shoulder, -1, sp.restArm, sp.armLen)];
    this.legE = [limbEnd(sp.hip, 1, sp.restLeg, sp.legLen), limbEnd(sp.hip, -1, sp.restLeg, sp.legLen)];
  }

  partDist(i: number, x: number, y: number, z: number): number {
    const sp = this.sp, T = sp.torso, F = T.flat;
    switch (i) {
      case 0: return sdSphere(x, y, z / F, sp.pelvisC, sp.pelvisR) * F; // 몸통 안에 묻혀 튀어나오지 않는다
      case 1: return smin(
        sdTaper(x, y, z / F, [0, T.y0, 0], [0, T.y1, 0], T.r0, T.r1) * F,
        sdCapsule(x, y, z / F, [-T.shX, T.shY, 0], [T.shX, T.shY, 0], T.shR) * F, // 어깨: 가로로 넓게
        0.06, // 그냥 겹치면 어깨에 접힌 주름이 생기고, 거기서 외곽선이 비집고 나온다
      );
      case 2: {
        const [hx, hy, hz] = sp.headScale ?? [1, 1, 1];
        const R = sp.headR;
        let h = sdEll(x, y, z, sp.headC, R * hx, R * hy, R * hz);
        if (sp.chin) {
          const c = sp.chin.r;
          h = smin(h, sdEll(x, y, z, [0, sp.headC[1] - sp.chin.drop, 0.02], c * hx, c, c * hz), 0.14);
        }
        if (sp.headBumps)
          for (const b of sp.headBumps)
            h = smin(h, sdEll(x, y, z, [sp.headC[0] + b.c[0], sp.headC[1] + b.c[1], sp.headC[2] + b.c[2]], b.r[0], b.r[1], b.r[2]), 0.04);
        return smin(h, sdCapsule(x, y, z, [0, sp.neck.y0, 0], [0, sp.neck.y1, 0], sp.neck.r), 0.04);
      }
      case 3:
      case 4: {
        const s = i === 3 ? 1 : -1;
        const e = this.armE[i - 3];
        const root: V3 = [sp.shoulder[0] * s, sp.shoulder[1], 0];
        return smin(sdTaper(x, y, z, root, e, sp.armR[0], sp.armR[1]), sdSphere(x, y, z, e, sp.handR), 0.04); // 벙어리장갑 같은 손
      }
      default: {
        const s = i === 5 ? 1 : -1;
        const e = this.legE[i - 5];
        const leg = sdTaper(x, y, z, [sp.hip[0] * s, sp.hip[1], 0], e, sp.legR[0], sp.legR[1]);
        if (!sp.foot) return leg;
        const f = sp.foot;
        return smin(leg, sdEll(x, y, z, [e[0], f.r * 0.62, f.fwd], f.r, f.r * 0.62, f.r * 1.35), 0.06); // 납작하고 큰 발
      }
    }
  }

  /** 머리 중심에서 dir 방향으로 몸 표면까지 거리(크기 1). 얼굴을 표면에 붙일 때 쓴다 */
  headRadius(dir: THREE.Vector3): number {
    const c = this.sp.headC;
    let lo = 0, hi = 0.7;
    for (let i = 0; i < 28; i++) {
      const t = (lo + hi) / 2;
      if (this.bodyDist(c[0] + dir.x * t, c[1] + dir.y * t, c[2] + dir.z * t) < 0) lo = t;
      else hi = t;
    }
    return (lo + hi) / 2;
  }

  bodyDist(x: number, y: number, z: number): number {
    const d = this.d;
    for (let i = 0; i < 7; i++) d[i] = this.partDist(i, x, y, z);
    const core = smin(smin(d[0], d[1], 0.04), d[2], 0.07);
    // 팔다리는 몸에 살짝만 녹여 붙인다(크게 녹이면 처진 어깨·엉덩이가 된다). 팔다리끼리는 붙지 않게 하나씩
    return Math.min(smin(core, d[3], 0.04), smin(core, d[4], 0.04), smin(core, d[5], 0.05), smin(core, d[6], 0.05));
  }

  geometry(): THREE.BufferGeometry {
    if (this.geo) return this.geo;
    const sp = this.sp;
    const top = sp.headC[1] + sp.headR;
    const L = Math.max(top, 2 * (sp.shoulder[0] + Math.sin(sp.restArm) * sp.armLen + sp.handR)) + 0.3; // 격자 한 변(m)
    const CY = top / 2; // 격자 중심 높이
    const RES = Math.round(60 * Math.max(0.8, L / 2.2)); // 작은 몸은 성기게(칸 크기는 인간과 같다. 고블린은 여럿 나온다)
    const mc = new MarchingCubes(RES, new THREE.MeshBasicMaterial(), false, false, 80000);
    mc.isolation = 0;
    const half = RES / 2;
    for (let z = 0; z < RES; z++)
      for (let y = 0; y < RES; y++)
        for (let x = 0; x < RES; x++) {
          const wx = ((x - half) / half) * (L / 2);
          const wy = ((y - half) / half) * (L / 2) + CY;
          const wz = ((z - half) / half) * (L / 2);
          mc.field[RES * RES * z + RES * y + x] = -this.bodyDist(wx, wy, wz); // 안쪽이 양수
        }
    mc.update();
    const n = mc.count;
    const pos = new Float32Array(n * 3);
    const nor = new Float32Array(n * 3);
    const e = 0.004;
    for (let i = 0; i < n; i++) {
      const x = mc.positionArray[i * 3] * (L / 2);
      const y = mc.positionArray[i * 3 + 1] * (L / 2) + CY;
      const z = mc.positionArray[i * 3 + 2] * (L / 2);
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
      // 법선은 거리 함수의 기울기로 (매끈하고, 같은 위치면 항상 같은 값이라 외곽선이 갈라지지 않는다)
      const gx = this.bodyDist(x + e, y, z) - this.bodyDist(x - e, y, z);
      const gy = this.bodyDist(x, y + e, z) - this.bodyDist(x, y - e, z);
      const gz = this.bodyDist(x, y, z + e) - this.bodyDist(x, y, z - e);
      const gl = Math.hypot(gx, gy, gz) || 1;
      nor[i * 3] = gx / gl;
      nor[i * 3 + 1] = gy / gl;
      nor[i * 3 + 2] = gz / gl;
    }
    mc.geometry.dispose();
    let geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo = mergeVertices(geo, 1e-5);

    // 스킨: 가장 가까운 부위 + 이웃 부위만, 거리 차이에 따라 부드럽게 섞는다
    const p = geo.getAttribute('position');
    const cnt = p.count;
    const si = new Uint16Array(cnt * 4);
    const sw = new Float32Array(cnt * 4);
    const SIGMA = 0.012;
    const d = this.d;
    for (let v = 0; v < cnt; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      let best = 0;
      for (let i = 0; i < 7; i++) {
        d[i] = this.partDist(i, x, y, z);
        if (d[i] < d[best]) best = i;
      }
      const adj = ADJ[best];
      let sum = 0;
      for (let j = 0; j < 4; j++) {
        const part = adj[j];
        if (part === undefined) continue;
        const w = Math.exp(-(d[part] - d[best]) / SIGMA);
        si[v * 4 + j] = part;
        sw[v * 4 + j] = w;
        sum += w;
      }
      // 몸통은 이웃이 4개라 다섯째(팔 하나)가 빠질 수 있다: 가장 가까운 팔을 넷째 자리에 넣는다
      if (best === 1) {
        const arm = d[3] < d[4] ? 3 : 4;
        const ids = [1, 0, 2, arm]; // [몸통, 골반, 머리, 가까운 팔]
        sum = 0;
        for (let j = 0; j < 4; j++) {
          const w = Math.exp(-(d[ids[j]] - d[best]) / SIGMA);
          si[v * 4 + j] = ids[j];
          sw[v * 4 + j] = w;
          sum += w;
        }
      }
      for (let j = 0; j < 4; j++) sw[v * 4 + j] /= sum;
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    this.geo = geo;
    return geo;
  }
}

const shapes = new Map<string, BodyShape>();
export function bodyShape(sp: Species): BodyShape {
  let s = shapes.get(sp.name);
  if (!s) shapes.set(sp.name, (s = new BodyShape(sp)));
  return s;
}

// ── 머리에 꿰매 붙인 조각 ─────────────────────
// 머리 뼈(머리 중심) 기준 좌표. 색은 정점 색, 한 메시로 합친다(외곽선 1개)
function cone(r: number, h: number, base: THREE.Vector3, dir: THREE.Vector3, color: number, flatZ = 1, seg = 10): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(r, h, seg, 1);
  g.scale(1, 1, flatZ);
  g.translate(0, h / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize()));
  g.translate(base.x, base.y, base.z);
  return paintGeo(g, color);
}

function paintGeo(g: THREE.BufferGeometry, color: number) {
  const c = new THREE.Color(color);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  if (g.index) g = g.toNonIndexed(); // 매끈한 법선은 그대로(봉제 인형이라 각지지 않게)
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') g.deleteAttribute(k);
  return g;
}

const darker = (c: number, k: number) => new THREE.Color(c).multiplyScalar(k).getHex();

// 끝으로 갈수록 가늘어지는 굽은 관(뿔)
function hornGeo(pts: THREE.Vector3[], r0: number, r1: number, color: number): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(pts);
  const N = 24, M = 10;
  const fr = curve.computeFrenetFrames(N, false);
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    curve.getPointAt(u, p);
    const r = r0 + (r1 - r0) * Math.pow(u, 1.3);
    for (let j = 0; j <= M; j++) {
      const a = (j / M) * Math.PI * 2;
      n.copy(fr.normals[i]).multiplyScalar(Math.cos(a)).addScaledVector(fr.binormals[i], Math.sin(a));
      pos.push(p.x + n.x * r, p.y + n.y * r, p.z + n.z * r);
      nor.push(n.x, n.y, n.z);
    }
  }
  for (let i = 0; i < N; i++)
    for (let j = 0; j < M; j++) {
      const a = i * (M + 1) + j, b = a + M + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  // 끝은 뾰족하게 닫는다
  const tip = pos.length / 3;
  curve.getPointAt(1, p);
  const t = curve.getTangentAt(1).multiplyScalar(r1 * 1.5);
  pos.push(p.x + t.x, p.y + t.y, p.z + t.z);
  nor.push(t.x, t.y, t.z);
  for (let j = 0; j < M; j++) idx.push(N * (M + 1) + j, N * (M + 1) + j + 1, tip);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return paintGeo(g, color);
}

/** 종족별 머리 장식(인간은 없음 → null). 크기 1 기준, 머리 중심 기준 좌표 */
export function headExtras(sp: Species): THREE.BufferGeometry | null {
  const R = sp.headR;
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const parts: THREE.BufferGeometry[] = [];
  if (sp.name === 'goblin') {
    // 머리 위쪽 옆에서 비스듬히 솟은 작고 뾰족한 귀(납작)
    for (const s of [-1, 1]) parts.push(cone(0.05, 0.15, v(s * R * 0.9, 0.05, -0.02), v(s * 0.85, 0.75, -0.1), darker(sp.color, 0.93), 0.45, 12));
  } else if (sp.name === 'orc') {
    for (const s of [-1, 1]) {
      // 정수리에서 위·바깥으로 뻗다 안으로 말리는 뿔
      const pts = [v(s * 0.05, 0.14, -0.03), v(s * 0.11, 0.26, -0.07), v(s * 0.2, 0.34, -0.09), v(s * 0.3, 0.38, -0.06), v(s * 0.36, 0.45, -0.01), v(s * 0.34, 0.53, 0.04)];
      parts.push(hornGeo(pts, 0.078, 0.016, 0x77706a));
      // 머리 옆에서 위로 쭉 솟은 뾰족 귀
      parts.push(cone(0.07, 0.27, v(s * R * 1.25, 0.02, -0.02), v(s * 0.5, 1, -0.05), darker(sp.color, 0.92), 0.45, 12));
    }
  }
  if (!parts.length) return null;
  return mergeGeometries(parts);
}

// 뼈대 메시용 외곽선: 법선 방향으로 부풀려 뒷면만 그린다(스킨 적용 뒤에 부풀림)
// 허수아비마다 따로 만든다: 맞은 자리가 부어오르면 외곽선도 같이 부풀어야 해서 자국 값을 받는다
export function skinnedOutlineMat(patch?: (sh: { uniforms: Record<string, THREE.IUniform>; vertexShader: string }) => void): THREE.MeshBasicMaterial {
  const m = regOutline(new THREE.MeshBasicMaterial({ color: 0x15151a, side: THREE.BackSide }));
  m.onBeforeCompile = (s) => {
    patch?.(s);
    s.vertexShader = s.vertexShader.replace(
      '#include <skinning_vertex>',
      `#include <skinning_vertex>
      {
        float dd = -(modelViewMatrix * vec4(transformed, 1.0)).z;
        transformed += normalize(objectNormal) * 0.02 * clamp(dd * 0.3, 0.7, 1.6);
      }`,
    ).replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      // 화면 위치는 그대로, 깊이만 카메라에서 조금 멀리: 목 아래·겨드랑이 같은 오목한 곳에서
      // 부풀린 껍질이 앞쪽 표면을 뚫고 나와 선으로 보이는 것을 막는다(실루엣 외곽선은 그대로 보인다)
      gl_Position = projectionMatrix * vec4(mvPosition.xyz + normalize(mvPosition.xyz) * 0.06, 1.0);`,
    );
  };
  m.customProgramCacheKey = () => 'dummy-outline';
  return m;
}

// ── 얼굴 ───────────────────────────────────
// 표정은 모양(지오메트리)으로 만들고 머리 구면에 딱 붙인다. 표정 하나 = 메시 하나, 하나만 보인다

export type Expr = 'idle' | 'hit' | 'stun' | 'grab' | 'fly';

const INK = new THREE.Color(0x17171c);
const TONGUE = new THREE.Color(0xe8606a);

class Patch {
  pos: number[] = [];
  col: number[] = [];

  private tri(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, c: THREE.Color, layer: number) {
    this.pos.push(ax, ay, layer, bx, by, layer, cx, cy, layer);
    for (let i = 0; i < 3; i++) this.col.push(c.r, c.g, c.b);
  }

  // 타원 (rot 회전)
  fan(cx: number, cy: number, rx: number, ry: number, c: THREE.Color, layer = 0, seg = 20, rot = 0) {
    const cs = Math.cos(rot), sn = Math.sin(rot);
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const x0 = Math.cos(a0) * rx, y0 = Math.sin(a0) * ry, x1 = Math.cos(a1) * rx, y1 = Math.sin(a1) * ry;
      this.tri(cx, cy, cx + x0 * cs - y0 * sn, cy + x0 * sn + y0 * cs, cx + x1 * cs - y1 * sn, cy + x1 * sn + y1 * cs, c, layer);
    }
  }

  // 굵은 선 (끝은 둥글게). 구면에 붙일 때 가운데가 파묻히지 않게 잘게 나눈다
  stroke(pts: [number, number][], w: number, c: THREE.Color, layer = 0) {
    const fine: [number, number][] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.008));
      for (let k = 0; k < n; k++) fine.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
    fine.push(pts[pts.length - 1]);
    const h = w / 2;
    for (let i = 0; i < fine.length - 1; i++) {
      const [ax, ay] = fine[i], [bx, by] = fine[i + 1];
      const l = Math.hypot(bx - ax, by - ay) || 1;
      const nx = (-(by - ay) / l) * h, ny = ((bx - ax) / l) * h;
      this.tri(ax + nx, ay + ny, ax - nx, ay - ny, bx + nx, by + ny, c, layer);
      this.tri(ax - nx, ay - ny, bx - nx, by - ny, bx + nx, by + ny, c, layer);
    }
    this.fan(fine[0][0], fine[0][1], h, h, c, layer, 10);
    const e = fine[fine.length - 1];
    this.fan(e[0], e[1], h, h, c, layer, 10);
  }

  // 머리 표면에 붙인 지오메트리. (u, v)는 얼굴 정면(+z) 기준 접평면 좌표. center 방향으로 돌려 놓는다
  // surf(방향) = 머리 중심에서 그 방향 표면까지 거리. 없으면 반지름 R 구
  build(R: number, center?: THREE.Vector3, surf?: (d: THREE.Vector3) => number): THREE.BufferGeometry {
    const out = new Float32Array(this.pos.length);
    const v = new THREE.Vector3();
    const q = new THREE.Quaternion();
    if (center) q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), center.clone().normalize());
    for (let i = 0; i < this.pos.length; i += 3) {
      const lift = 0.0035 + this.pos[i + 2] * 0.0015; // 겹치는 층은 조금씩 더 띄운다
      v.set(this.pos[i], this.pos[i + 1], R).normalize();
      if (center) v.applyQuaternion(q);
      v.multiplyScalar((surf ? surf(v) : R) + lift);
      out[i] = v.x;
      out[i + 1] = v.y;
      out[i + 2] = v.z;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(out, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}

let faceMat: THREE.MeshBasicMaterial | null = null;
function getFaceMat() {
  if (!faceMat) faceMat = new THREE.MeshBasicMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1 });
  return faceMat;
}

const IRIS = new THREE.Color(0x4f86c6);
const GOLD = new THREE.Color(0xf0c93a);
const TOOTH = new THREE.Color(0xf4efdc);

function oMouth(p: Patch, rx: number, ry: number, y: number) {
  p.fan(0, y, rx, ry, INK, 0);
  p.fan(0, y - ry * 0.45, rx * 0.55, ry * 0.4, TONGUE, 1);
}

// 고블린 코: 눈 사이에서 입 위까지 길게 내려오는 U자 선(왼쪽이 길고 오른쪽은 짧게)
function goblinNose(p: Patch, ey: number, my: number) {
  const nt = ey - 0.03, nb = my + 0.032, h = nt - nb;
  p.stroke([[-0.022, nt], [-0.031, nt - h * 0.45], [-0.028, nb + 0.016], [-0.01, nb], [0.012, nb + 0.005], [0.022, nb + 0.022]], 0.009, INK);
  p.stroke([[0.03, nt + 0.004], [0.036, nt - h * 0.4]], 0.009, INK);
}

export class Face {
  readonly group = new THREE.Group();
  readonly mouth = new THREE.Vector3(); // 입 자리(머리 뼈 기준)
  private sets = new Map<Expr, THREE.Object3D>();
  private spinEyes: THREE.Object3D[] = [];
  private lookers: { mesh: THREE.Object3D; mx: number; my: number }[] = [];
  private current: Expr = 'idle';

  /** R: 머리 구 반지름(월드), s: 얼굴 모양 크기 배율, surf: 실제 머리 표면(없으면 구) */
  constructor(R: number, s: number, st: FaceStyle, surf?: (d: THREE.Vector3) => number) {
    const mat = getFaceMat();
    const EX = st.eyeX, EY = st.eyeY, MY = st.mouthY;
    const gob = st.kind === 'goblin';
    const geo = (fill: (p: Patch) => void, nose: boolean) => {
      const p = new Patch();
      fill(p);
      if (nose && gob) goblinNose(p, EY, MY);
      p.pos = p.pos.map((v, i) => (i % 3 === 2 ? v : v * s));
      return p.build(R, undefined, surf);
    };
    // pupils: 플레이어를 눈으로 따라가는 부분(눈동자). mx·my = 움직일 수 있는 최대 각(라디안, 머리 중심 기준)
    const mk = (fill: (p: Patch) => void, pupils?: (p: Patch) => void, mx = 0, my = 0): THREE.Object3D => {
      const base = new THREE.Mesh(geo(fill, true), mat);
      if (!pupils) return base;
      const g = new THREE.Group();
      const pm = new THREE.Mesh(geo(pupils, false), mat);
      g.add(base, pm);
      this.lookers.push({ mesh: pm, mx, my });
      return g;
    };
    this.mouth.set(0, MY * s, R).normalize();
    this.mouth.multiplyScalar(surf ? surf(this.mouth) : R);

    // 평소
    this.add('idle', mk((p) => {
      if (st.kind === 'goblin') {
        // 비스듬한 아몬드 눈(검은 테두리 + 파란 눈동자 + 점) + 한쪽이 올라간 비죽 웃음
        for (const sx of [-1, 1]) {
          const rot = sx * 0.12;
          p.fan(sx * EX, EY, 0.054, 0.031, INK, 0, 24, rot);
          p.fan(sx * EX, EY, 0.044, 0.022, IRIS, 1, 24, rot);
        }
        const pts: [number, number][] = [];
        for (let i = 0; i <= 12; i++) {
          const u = -0.085 + (i / 12) * 0.165;
          pts.push([u, MY - 0.026 * (1 - ((u + 0.005) / 0.085) ** 2) + u * 0.14]);
        }
        p.stroke(pts, 0.011, INK);
      } else if (st.kind === 'orc') {
        // 미간으로 몰린 굵은 눈썹 + 가늘게 뜬 노란 눈 + 펑퍼짐한 코 + 팔자 주름 + 이빨 드러낸 넓은 입
        for (const sx of [-1, 1]) {
          p.stroke([[sx * (EX + 0.06), EY + 0.05], [sx * (EX + 0.01), EY + 0.035], [sx * 0.022, EY + 0.005]], 0.024, INK);
          const rot = sx * -0.18;
          p.fan(sx * EX, EY - 0.008, 0.033, 0.014, INK, 0, 22, rot);
          p.fan(sx * EX, EY - 0.008, 0.024, 0.008, GOLD, 1, 22, rot);
          p.stroke([[sx * 0.05, -0.03], [sx * 0.085, -0.07], [sx * 0.1, MY + 0.01]], 0.009, INK);
          p.fan(sx * 0.018, -0.052, 0.009, 0.006, INK, 0, 10);
        }
        p.stroke([[0, EY + 0.03], [0.003, EY + 0.065]], 0.007, INK); // 미간 주름
        // 이마 주름
        for (const [y, w] of [[EY + 0.11, 0.07], [EY + 0.14, 0.055]] as const) {
          const pts: [number, number][] = [];
          for (let i = 0; i <= 10; i++) {
            const u = -w + (i / 10) * 2 * w;
            pts.push([u, y - 0.012 * Math.cos((u / w) * Math.PI * 0.5) + Math.sin(u * 60) * 0.003]);
          }
          p.stroke(pts, 0.007, INK);
        }
        p.stroke([[-0.04, -0.02], [-0.042, -0.045], [-0.022, -0.06], [0, -0.054], [0.022, -0.06], [0.042, -0.045], [0.04, -0.02]], 0.01, INK);
        // 가늘고 넓은 입 + 윗니가 촘촘히(네모)
        const mw = 0.14, mh = 0.024;
        p.fan(0, MY, mw, mh, INK, 0, 32);
        for (let t = -5; t <= 5; t++) {
          const x = t * 0.022;
          const e = 1 - (x / mw) ** 2;
          p.fan(x, MY + mh * 0.2 * e, 0.0115, 0.0115 * Math.min(1, e * 1.3), TOOTH, 1, 4, Math.PI / 4);
        }
        for (const sx of [-1, 1]) p.stroke([[sx * mw * 0.92, MY + 0.004], [sx * (mw + 0.02), MY - 0.024]], 0.012, INK);
      } else {
        // 동그란 눈 + 작은 미소
        const pts: [number, number][] = [];
        for (let i = 0; i <= 8; i++) {
          const u = -0.045 + (i / 8) * 0.09;
          pts.push([u, MY + 0.015 - 0.016 * (1 - (u / 0.045) ** 2)]);
        }
        p.stroke(pts, 0.012, INK);
      }
    }, (p) => {
      // 눈동자(인간은 까만 눈 전체)
      for (const sx of [-1, 1]) {
        if (st.kind === 'goblin') p.fan(sx * EX + 0.004, EY - 0.002, 0.011, 0.013, INK, 3, 12);
        else if (st.kind === 'orc') p.fan(sx * (EX - 0.004), EY - 0.008, 0.006, 0.007, INK, 3, 10);
        else p.fan(sx * EX, EY, 0.02, 0.032, INK);
      }
    }, ...(st.kind === 'goblin' ? [0.12, 0.035] : st.kind === 'orc' ? [0.08, 0.01] : [0.1, 0.06])));
    // 맞는 순간: > < 질끈 + 벌린 입
    this.add('hit', mk((p) => {
      for (const sx of [-1, 1]) p.stroke([[sx * (EX + 0.03), EY + 0.022], [sx * (EX - 0.02), EY], [sx * (EX + 0.03), EY - 0.022]], 0.013, INK);
      oMouth(p, 0.038, 0.032, MY);
    }));
    // 잡힘: 놀란 눈 + 찡그린 눈썹 + 작게 벌린 입
    this.add('grab', mk((p) => {
      for (const sx of [-1, 1]) {
        p.stroke([[sx * (EX + 0.03), EY + 0.06], [sx * (EX - 0.025), EY + 0.045]], 0.011, INK);
      }
      p.fan(0, MY, 0.02, 0.016, INK);
    }, (p) => {
      for (const sx of [-1, 1]) p.fan(sx * EX, EY, 0.025, 0.025, INK);
    }, 0.1, 0.06));
    // 날아감: X 눈 + 크게 벌린 입과 혀
    this.add('fly', mk((p) => {
      const r = 0.022;
      for (const sx of [-1, 1]) {
        p.stroke([[sx * EX - r, EY + r], [sx * EX + r, EY - r]], 0.012, INK);
        p.stroke([[sx * EX - r, EY - r], [sx * EX + r, EY + r]], 0.012, INK);
      }
      oMouth(p, 0.032, 0.04, MY - 0.005);
    }));
    // 얼얼: 빙글빙글 도는 눈 + 꼬불꼬불 입
    const stun = new THREE.Group();
    const spiral = new Patch();
    const sp: [number, number][] = [];
    for (let i = 0; i <= 60; i++) {
      const t = i / 60;
      const a = t * Math.PI * 2 * 2.3;
      const r = (0.004 + t * 0.03) * s;
      sp.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    spiral.stroke(sp, 0.009 * s, INK);
    for (const sx of [-1, 1]) {
      const dir = new THREE.Vector3(sx * EX * s, EY * s, R).normalize();
      const pivot = new THREE.Object3D();
      pivot.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      // 표면에 붙인 뒤 눈 축 기준 좌표로 되돌린다 → 눈 중심(머리 중심에서 나온 축)을 축으로 돈다
      const g = spiral.build(R, dir, surf);
      g.applyQuaternion(pivot.quaternion.clone().invert());
      const spin = new THREE.Object3D();
      spin.add(new THREE.Mesh(g, mat));
      pivot.add(spin);
      stun.add(pivot);
      this.spinEyes.push(spin);
    }
    const stunMouth = mk((p) => {
      const pts: [number, number][] = [];
      for (let i = 0; i <= 16; i++) {
        const u = -0.045 + (i / 16) * 0.09;
        pts.push([u, MY + 0.005 + Math.sin(u * 140) * 0.007]);
      }
      p.stroke(pts, 0.011, INK);
    });
    stun.add(stunMouth);
    this.add('stun', stun);
    this.set('idle');
  }

  private add(e: Expr, o: THREE.Object3D) {
    o.visible = false;
    this.group.add(o);
    this.sets.set(e, o);
  }

  set(e: Expr) {
    if (e === this.current && this.sets.get(e)!.visible) return;
    this.sets.get(this.current)!.visible = false;
    this.sets.get(e)!.visible = true;
    this.current = e;
  }

  /** 눈으로 따라보기: x·y는 -1~1(오른쪽·위가 +) */
  look(x: number, y: number) {
    for (const l of this.lookers) l.mesh.rotation.set(-y * l.my, x * l.mx, 0);
  }

  update(dt: number) {
    if (this.current === 'stun') for (let i = 0; i < 2; i++) this.spinEyes[i].rotation.z += dt * (i ? -9 : 9);
  }
}
