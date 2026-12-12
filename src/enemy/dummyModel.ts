import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// 허수아비 외형: 이음새 없는 점토 인형 한 덩어리
// - 부위마다 둥근 모양(거리 함수)을 부드럽게 녹여 붙이고, 마칭 큐브로 메시 하나를 뽑는다
// - 팔·다리는 몸에만 녹아 붙고 서로는 붙지 않는다
// - 7부위 뼈에 스킨을 입혀 래그돌·자세를 그대로 따른다
// - 시작할 때 한 번만 만든다(크기 1 기준, 종류별로 복사해 키운다)

export const HEAD_R = 0.2; // 머리 구 반지름(크기 1). 얼굴·손자국을 이 구면에 붙인다

// 몸을 만드는 자세(= 뼈를 입히는 기준 자세): 레퍼런스처럼 팔다리를 벌린 자세.
// 팔이 몸통에 붙은 채로 만들면 그 사이가 막으로 메워져, 팔을 벌릴 때 오리 물갈퀴처럼 늘어난다
export const REST_ARM = 0.75; // 팔이 아래에서 바깥으로 벌어진 각(라디안)
export const REST_LEG = 0.2; // 다리 벌어진 각
export const SHOULDER: [number, number, number] = [0.25, 1.4, 0]; // 어깨를 넓게
export const HIP: [number, number, number] = [0.095, 0.9, 0];
export const ARM_LEN = 0.46;
export const LEG_LEN = 0.826; // 서 있을 때(±0.04) 발바닥이 바닥(0)에 닿는 길이

type V3 = [number, number, number];

const sdSphere = (x: number, y: number, z: number, c: V3, r: number) => Math.hypot(x - c[0], y - c[1], z - c[2]) - r;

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

// 부위 번호는 dummy.ts의 PARTS와 같다: 골반, 몸통, 머리, 팔L, 팔R, 다리L, 다리R
export const HEAD_C: V3 = [0, 1.73, 0];
const FLAT = 0.74; // 몸통·골반은 앞뒤로 납작하게(콩 모양)
const limbEnd = (root: V3, side: number, ang: number, len: number): V3 => [root[0] * side + side * Math.sin(ang) * len, root[1] - Math.cos(ang) * len, 0];
const ARM_E = [limbEnd(SHOULDER, 1, REST_ARM, ARM_LEN), limbEnd(SHOULDER, -1, REST_ARM, ARM_LEN)];
const LEG_E = [limbEnd(HIP, 1, REST_LEG, LEG_LEN), limbEnd(HIP, -1, REST_LEG, LEG_LEN)];
function partDist(i: number, x: number, y: number, z: number): number {
  switch (i) {
    case 0: return sdSphere(x, y, z / FLAT, [0, 0.9, 0], 0.15) * FLAT; // 몸통 안에 묻혀 튀어나오지 않는다
    case 1: return smin(
      sdTaper(x, y, z / FLAT, [0, 0.95, 0], [0, 1.27, 0], 0.18, 0.19) * FLAT, // 일자 몸통(허리·골반 굴곡 없음)
      sdCapsule(x, y, z / FLAT, [-0.15, 1.36, 0], [0.15, 1.36, 0], 0.1) * FLAT, // 어깨: 가로로 넓게
      0.06, // 그냥 겹치면 어깨에 접힌 주름이 생기고, 거기서 외곽선이 비집고 나온다
    );
    case 2: return smin(sdSphere(x, y, z, HEAD_C, HEAD_R), sdCapsule(x, y, z, [0, 1.4, 0], [0, 1.56, 0], 0.078), 0.04); // 목
    case 3: return sdTaper(x, y, z, SHOULDER, ARM_E[0], 0.075, 0.062);
    case 4: return sdTaper(x, y, z, [-SHOULDER[0], SHOULDER[1], 0], ARM_E[1], 0.075, 0.062);
    case 5: return sdTaper(x, y, z, HIP, LEG_E[0], 0.085, 0.08); // 굵기가 거의 일정한 다리
    default: return sdTaper(x, y, z, [-HIP[0], HIP[1], 0], LEG_E[1], 0.085, 0.08);
  }
}

const _d = new Float64Array(7);
function bodyDist(x: number, y: number, z: number): number {
  for (let i = 0; i < 7; i++) _d[i] = partDist(i, x, y, z);
  const core = smin(smin(_d[0], _d[1], 0.04), _d[2], 0.07);
  // 팔다리는 몸에 살짝만 녹여 붙인다(크게 녹이면 처진 어깨·엉덩이가 된다). 팔다리끼리는 붙지 않게 하나씩
  return Math.min(smin(core, _d[3], 0.04), smin(core, _d[4], 0.04), smin(core, _d[5], 0.05), smin(core, _d[6], 0.05));
}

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

let cached: THREE.BufferGeometry | null = null;

export function bodyGeometry(): THREE.BufferGeometry {
  if (cached) return cached;
  const RES = 60;
  const L = 2.2; // 격자 한 변(m)
  const CY = 1.0; // 격자 중심 높이
  const mc = new MarchingCubes(RES, new THREE.MeshBasicMaterial(), false, false, 60000);
  mc.isolation = 0;
  const half = RES / 2;
  for (let z = 0; z < RES; z++)
    for (let y = 0; y < RES; y++)
      for (let x = 0; x < RES; x++) {
        const wx = ((x - half) / half) * (L / 2);
        const wy = ((y - half) / half) * (L / 2) + CY;
        const wz = ((z - half) / half) * (L / 2);
        mc.field[RES * RES * z + RES * y + x] = -bodyDist(wx, wy, wz); // 안쪽이 양수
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
    const gx = bodyDist(x + e, y, z) - bodyDist(x - e, y, z);
    const gy = bodyDist(x, y + e, z) - bodyDist(x, y - e, z);
    const gz = bodyDist(x, y, z + e) - bodyDist(x, y, z - e);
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
  for (let v = 0; v < cnt; v++) {
    const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
    let best = 0;
    for (let i = 0; i < 7; i++) {
      _d[i] = partDist(i, x, y, z);
      if (_d[i] < _d[best]) best = i;
    }
    const adj = ADJ[best];
    let sum = 0;
    for (let j = 0; j < 4; j++) {
      const part = adj[j];
      if (part === undefined) continue;
      const w = Math.exp(-(_d[part] - _d[best]) / SIGMA);
      si[v * 4 + j] = part;
      sw[v * 4 + j] = w;
      sum += w;
    }
    // 몸통은 이웃이 4개라 다섯째(팔 하나)가 빠질 수 있다: 가장 가까운 팔을 넷째 자리에 넣는다
    if (best === 1) {
      const arm = _d[3] < _d[4] ? 3 : 4;
      const ids = [1, 0, 2, arm]; // [몸통, 골반, 머리, 가까운 팔]
      sum = 0;
      for (let j = 0; j < 4; j++) {
        const w = Math.exp(-(_d[ids[j]] - _d[best]) / SIGMA);
        si[v * 4 + j] = ids[j];
        sw[v * 4 + j] = w;
        sum += w;
      }
    }
    for (let j = 0; j < 4; j++) sw[v * 4 + j] /= sum;
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  cached = geo;
  return geo;
}

// 뼈대 메시용 외곽선: 법선 방향으로 부풀려 뒷면만 그린다(스킨 적용 뒤에 부풀림)
let outlineMatCache: THREE.MeshBasicMaterial | null = null;
export function skinnedOutlineMat(): THREE.MeshBasicMaterial {
  if (outlineMatCache) return outlineMatCache;
  const m = new THREE.MeshBasicMaterial({ color: 0x15151a, side: THREE.BackSide });
  m.onBeforeCompile = (s) => {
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
  outlineMatCache = m;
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

  // 구면에 붙인 지오메트리. (u, v)는 얼굴 정면(+z) 기준 접평면 좌표. center 방향으로 돌려 놓는다
  build(R: number, center?: THREE.Vector3): THREE.BufferGeometry {
    const out = new Float32Array(this.pos.length);
    const v = new THREE.Vector3();
    const q = new THREE.Quaternion();
    if (center) q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), center.clone().normalize());
    for (let i = 0; i < this.pos.length; i += 3) {
      const lift = 0.0035 + this.pos[i + 2] * 0.0015; // 겹치는 층은 조금씩 더 띄운다
      v.set(this.pos[i], this.pos[i + 1], R).normalize().multiplyScalar(R + lift);
      if (center) v.applyQuaternion(q);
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

const EYE_X = 0.07;
const EYE_Y = 0.03;

function oMouth(p: Patch, rx: number, ry: number, y = -0.085) {
  p.fan(0, y, rx, ry, INK, 0);
  p.fan(0, y - ry * 0.45, rx * 0.55, ry * 0.4, TONGUE, 1);
}

export class Face {
  readonly group = new THREE.Group();
  private sets = new Map<Expr, THREE.Object3D>();
  private spinEyes: THREE.Object3D[] = [];
  private current: Expr = 'idle';

  constructor(k: number) {
    const R = HEAD_R * k;
    const mat = getFaceMat();
    const s = k; // 얼굴 모양 크기
    const mk = (fill: (p: Patch) => void) => {
      const p = new Patch();
      fill(p);
      p.pos = p.pos.map((v, i) => (i % 3 === 2 ? v : v * s));
      return new THREE.Mesh(p.build(R), mat);
    };

    // 평소: 동그란 눈 + 작은 미소
    this.add('idle', mk((p) => {
      for (const sx of [-1, 1]) p.fan(sx * EYE_X, EYE_Y, 0.02, 0.032, INK);
      const pts: [number, number][] = [];
      for (let i = 0; i <= 8; i++) {
        const u = -0.045 + (i / 8) * 0.09;
        pts.push([u, -0.07 - 0.016 * (1 - (u / 0.045) ** 2)]);
      }
      p.stroke(pts, 0.012, INK);
    }));
    // 맞는 순간: > < 질끈 + 벌린 입
    this.add('hit', mk((p) => {
      for (const sx of [-1, 1]) p.stroke([[sx * 0.1, EYE_Y + 0.022], [sx * 0.05, EYE_Y], [sx * 0.1, EYE_Y - 0.022]], 0.013, INK);
      oMouth(p, 0.038, 0.032);
    }));
    // 잡힘: 놀란 눈 + 찡그린 눈썹 + 작게 벌린 입
    this.add('grab', mk((p) => {
      for (const sx of [-1, 1]) {
        p.fan(sx * EYE_X, EYE_Y, 0.025, 0.025, INK);
        p.stroke([[sx * 0.1, EYE_Y + 0.06], [sx * 0.045, EYE_Y + 0.045]], 0.011, INK);
      }
      p.fan(0, -0.085, 0.02, 0.016, INK);
    }));
    // 날아감: X 눈 + 크게 벌린 입과 혀
    this.add('fly', mk((p) => {
      const r = 0.022;
      for (const sx of [-1, 1]) {
        p.stroke([[sx * EYE_X - r, EYE_Y + r], [sx * EYE_X + r, EYE_Y - r]], 0.012, INK);
        p.stroke([[sx * EYE_X - r, EYE_Y - r], [sx * EYE_X + r, EYE_Y + r]], 0.012, INK);
      }
      oMouth(p, 0.032, 0.04, -0.09);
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
      const dir = new THREE.Vector3(sx * EYE_X * s, EYE_Y * s, R).normalize();
      const pivot = new THREE.Object3D();
      pivot.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      const spin = new THREE.Object3D(); // 눈 중심(구의 반지름 방향)을 축으로 돈다 → 구면에서 안 떨어진다
      spin.add(new THREE.Mesh(spiral.build(R), mat));
      pivot.add(spin);
      stun.add(pivot);
      this.spinEyes.push(spin);
    }
    stun.add(mk((p) => {
      const pts: [number, number][] = [];
      for (let i = 0; i <= 16; i++) {
        const u = -0.045 + (i / 16) * 0.09;
        pts.push([u, -0.08 + Math.sin(u * 140) * 0.007]);
      }
      p.stroke(pts, 0.011, INK);
    }));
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

  update(dt: number) {
    if (this.current === 'stun') for (let i = 0; i < 2; i++) this.spinEyes[i].rotation.z += dt * (i ? -9 : 9);
  }
}

// ── 손자국: 볼 구면에 휘어 붙인다 ─────────────
// 평면을 그대로 두면 둥근 머리 밖으로 떠 보인다. 맞을 때마다 꼭짓점을 구면에 다시 맞춘다(할당 없음)
export class CheekPrint {
  readonly pivot = new THREE.Object3D();
  private base: Float32Array;
  private geo: THREE.BufferGeometry;
  private static Z = new THREE.Vector3(0, 0, 1);
  private v = new THREE.Vector3();

  constructor(
    readonly mesh: THREE.Mesh,
    private R: number,
  ) {
    this.geo = new THREE.PlaneGeometry(1, 1, 10, 10);
    mesh.geometry.dispose();
    mesh.geometry = this.geo;
    this.base = (this.geo.getAttribute('position').array as Float32Array).slice();
    mesh.position.set(0, 0, 0);
    mesh.rotation.set(0, 0, 0);
    mesh.scale.set(1, 1, 1);
    mesh.frustumCulled = false;
    this.pivot.add(mesh);
  }

  // dir: 머리 중심에서 볼 쪽 방향, size: 손자국 크기(m), roll: 돌림 각
  place(dir: THREE.Vector3, size: number, roll: number) {
    this.pivot.quaternion.setFromUnitVectors(CheekPrint.Z, this.v.copy(dir).normalize());
    const pos = this.geo.getAttribute('position') as THREE.BufferAttribute;
    const cs = Math.cos(roll), sn = Math.sin(roll);
    const R = this.R;
    for (let i = 0; i < pos.count; i++) {
      const x = this.base[i * 3] * size, y = this.base[i * 3 + 1] * size;
      this.v.set(x * cs - y * sn, x * sn + y * cs, R).normalize().multiplyScalar(R + 0.003);
      pos.setXYZ(i, this.v.x, this.v.y, this.v.z);
    }
    pos.needsUpdate = true;
  }
}
