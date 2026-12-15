import * as THREE from 'three';
import { RAPIER, GROUPS, G, groups, type Physics, type Owner } from '../physics/world';
import { toonVertexMat, regOutline } from '../render/toon';
import { rand } from '../core/pool';
import { PAL } from '../render/palette';
import { tuning } from '../debug/tuning';
import { WALL_BLOOD_FRAG, WALL_BLOOD_OUT } from '../fx/wallBlood';
import { bloodColor, bloodDry } from '../fx/bloodShape';

// 부서지는 벽: 방 벽 4면을 불규칙한 다각형 조각(보로노이)으로 미리 쪼개 둔다(실시간으로 쪼개지 않음).
// - 세게 꽂히면 맞은 자리 둘레를 들쭉날쭉한 반경으로 깨뜨려 매번 모양이 다른 구멍이 난다
// - 아래가 받쳐지지 않은 조각은 중력으로 무너져 내린다(세게 맞을수록 위쪽까지)
// - 몇 초 뒤 조각들이 아래부터 차례로 통통 튀어 돌아와 '뿅' 메워진다
// 그리기: 조각 전부를 한 지오메트리로 합치고, 조각마다 위치·회전을 데이터 텍스처에 담아 셰이더에서 옮긴다
// → 벽 전체가 드로우콜 1 + 외곽선 1 (+ 그림자 1).
// 외곽선: 붙어 있는 조각은 벽면 안에서만(옆으로만) 부풀려 이웃 조각 속에 숨긴다 → 이음매에는 선이 없고
// 구멍 테두리·벽 윗단에만 선이 보인다. 떨어져 나간 조각은 사방으로 부풀려 온전한 외곽선.

export const WALL_COLOR = PAL.wall;
export const BAND_COLOR = PAL.band;
export const WALL_H = 6;
export const WALL_T = 1;
const BAND_H = 1.1;
const CELL = 0.9; // 조각 평균 크기(m)
const BAND_CELL = 1.05;
const RETURN_DUR = 0.42;
const RETURN_STAGGER = 0.05;
const POP_DUR = 0.22;
const TEX_W = 128; // 데이터 텍스처 폭(텍셀). 조각 하나에 2텍셀(위치+크기, 회전)
const MAX_GROUPS = 24;
const OCCUPY_GROUPS = groups(0xffff, G.PLAYER | G.DUMMY | G.RAGDOLL);
const DEBRIS_OWNER: Owner = { kind: 'debris' };
// 막 무너지기 시작한 조각: 벽에서 다 빠져나올 때까지 붙어 있는 벽 조각과는 부딪히지 않는다(이웃 사이에 쐐기처럼 끼지 않게).
// 바닥·기둥과는 그대로 부딪힌다
const GHOST_GROUPS = groups(G.DEBRIS, G.STATIC | G.PROP | G.RAGDOLL | G.DEBRIS);
const GHOST_MAX = 1.5; // 그래도 못 빠져나오면 이 시간 뒤에는 원래대로

// 다각형 변 꼬리표: 0 이상이면 이웃 씨앗 번호, 음수는 경계
const L_FLOOR = -1;
const L_TOP = -2;
const L_END = -3;
const L_BAND = -4;

type CellState = 'intact' | 'doomed' | 'free' | 'return';

export interface Cell {
  id: number;
  wall: number;
  band: boolean;
  cu: number; // 벽을 따라가는 좌표(무게중심)
  cy: number;
  rad: number; // 무게중심에서 가장 먼 꼭짓점까지
  rest: THREE.Vector3; // 제자리(월드, 벽 두께 가운데)
  quat: THREE.Quaternion;
  normal: THREE.Vector3; // 방 안쪽
  below: number[]; // 이 조각을 받치는 이웃
  side: number[];
  above: number[];
  floor: boolean; // 바닥에 닿음
  end: boolean; // 모서리 기둥에 닿음
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  shape: RAPIER.Shape;
  owner: Owner;
  state: CellState;
  group: Group | null;
  wait: number; // doomed: 무너지기까지 남은 시간
  delay: number; // return: 출발 지연
  pop: number; // 메워진 뒤 '뿅' 시간(<0 이면 끝)
  prevP: THREE.Vector3;
  currP: THREE.Vector3;
  prevQ: THREE.Quaternion;
  currQ: THREE.Quaternion;
  fromP: THREE.Vector3;
  fromQ: THREE.Quaternion;
  lastVy: number;
  landCd: number;
  trailT: number;
  bonked: boolean; // 허수아비를 이미 한 번 맞혔나
  ghost: number; // 고정물과 안 부딪히는 남은 시간
}

interface Group {
  active: boolean;
  cells: Cell[];
  brokenAt: number;
  returning: number; // <0 이면 아직
  center: THREE.Vector3;
  normal: THREE.Vector3;
  push: number; // 맞은 방향: +1 = 방 안쪽(normal), -1 = 바깥쪽
  power: number; // 관통 세기 0~1 (무너지는 조각을 얼마나 세게 밀어낼지)
}

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

// ── 보로노이 ─────────────────────────────────
type V2 = [number, number];
interface Poly {
  pts: V2[];
  lab: number[]; // lab[k]: pts[k] → pts[k+1] 변의 꼬리표
}

// 반평면 nx*x + ny*y <= c 쪽만 남긴다. 새로 생기는 변은 label
function clip(poly: Poly, nx: number, ny: number, c: number, label: number): Poly {
  const pts: V2[] = [];
  const lab: number[] = [];
  const n = poly.pts.length;
  for (let k = 0; k < n; k++) {
    const A = poly.pts[k];
    const B = poly.pts[(k + 1) % n];
    const l = poly.lab[k];
    const da = nx * A[0] + ny * A[1] - c;
    const db = nx * B[0] + ny * B[1] - c;
    const inA = da <= 0;
    const inB = db <= 0;
    if (inA) {
      pts.push(A);
      lab.push(l);
    }
    if (inA !== inB) {
      const t = da / (da - db);
      pts.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]);
      lab.push(inA ? label : l);
    }
  }
  return { pts, lab };
}

function centroid(poly: Poly): [number, number, number] {
  let a = 0;
  let cx = 0;
  let cy = 0;
  const n = poly.pts.length;
  for (let k = 0; k < n; k++) {
    const [x0, y0] = poly.pts[k];
    const [x1, y1] = poly.pts[(k + 1) % n];
    const cr = x0 * y1 - x1 * y0;
    a += cr;
    cx += (x0 + x1) * cr;
    cy += (y0 + y1) * cr;
  }
  a *= 0.5;
  return [cx / (6 * a), cy / (6 * a), a];
}

// 언제나 같은 모양이 나오게 고정 씨앗 난수
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 직사각형 영역을 보로노이로 나눈다. bottom/top: 아래·위 변 꼬리표
function voronoi(u0: number, u1: number, y0: number, y1: number, cols: number, rows: number, jitter: number, bottom: number, top: number, R: () => number): Poly[] {
  const du = (u1 - u0) / cols;
  const dy = (y1 - y0) / rows;
  let seeds: V2[] = [];
  for (let i = 0; i < cols; i++)
    for (let j = 0; j < rows; j++)
      seeds.push([u0 + (i + 0.5 + (R() - 0.5) * jitter) * du, y0 + (j + 0.5 + (R() - 0.5) * jitter * (rows > 1 ? 1 : 0.5)) * dy]);
  const reach = Math.max(du, dy) * 3.2;
  const build = () =>
    seeds.map((s, i) => {
      let poly: Poly = {
        pts: [
          [u0, y0],
          [u1, y0],
          [u1, y1],
          [u0, y1],
        ],
        lab: [bottom, L_END, top, L_END],
      };
      for (let j = 0; j < seeds.length; j++) {
        if (j === i) continue;
        const o = seeds[j];
        const nx = o[0] - s[0];
        const ny = o[1] - s[1];
        if (Math.abs(nx) > reach || Math.abs(ny) > reach) continue;
        poly = clip(poly, nx, ny, nx * (s[0] + o[0]) * 0.5 + ny * (s[1] + o[1]) * 0.5, j);
      }
      return poly;
    });
  // 로이드 완화 2번: 너무 가늘거나 작은 조각이 없게
  for (let it = 0; it < 2; it++) {
    seeds = build().map((p) => {
      const [cx, cy] = centroid(p);
      return [cx, cy] as V2;
    });
  }
  return build();
}

export class Walls {
  readonly cells: Cell[] = [];
  private byWall: Cell[][] = [[], [], [], []];
  private tangents: THREE.Vector3[] = [];
  private bases: THREE.Vector3[] = []; // 벽 중심선(두께 가운데)
  private foot: { lo: number; hi: number; cell: number }[][] = [[], [], [], []]; // 벽마다 바닥에 닿는 조각과 그 범위
  private inner: number[] = []; // 조각 로컬 z가 방 안쪽이면 +1, 바깥이면 -1
  readonly half: number;
  // 벽 핏자국 그림판(game이 넣어 줌)과 색. 셰이더가 조각의 제자리 좌표로 읽는다
  readonly bloodU = {
    uBloodTex: { value: null as THREE.Texture | null },
    uBloodColor: bloodColor,
    uBloodDry: bloodDry,
  };
  private groupsPool: Group[] = [];
  private now = 0;
  private data: Float32Array;
  private tex: THREE.DataTexture;
  private texDirty = true;
  private out: Cell[] = [];
  private cost: Int32Array;
  /** 조각이 제자리에 메워질 때(위치, 방 안쪽, 무리의 마지막 조각인가) — 소리·먼지용 */
  onRestore?: (pos: THREE.Vector3, normal: THREE.Vector3, last: boolean) => void;
  /** 빠르게 날아가는 조각 뒤에 연기 꼬리 */
  onTrail?: (pos: THREE.Vector3, speed: number) => void;
  /** 조각이 바닥 등에 쿵 떨어짐(위치, 떨어지던 속도) */
  onLand?: (pos: THREE.Vector3, speed: number) => void;

  constructor(
    private phys: Physics,
    scene: THREE.Scene,
    half: number,
  ) {
    this.half = half;
    const R = rng(7);
    // 벽 4면: [벽 중심선 좌표, 방 안쪽 법선, 벽을 따라가는 방향]
    const defs: [THREE.Vector3, THREE.Vector3, THREE.Vector3][] = [
      [new THREE.Vector3(0, 0, -half - WALL_T / 2), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)],
      [new THREE.Vector3(0, 0, half + WALL_T / 2), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0)],
      [new THREE.Vector3(-half - WALL_T / 2, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)],
      [new THREE.Vector3(half + WALL_T / 2, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1)],
    ];
    const pos: number[] = [];
    const rpos: number[] = [];
    const nrm: number[] = [];
    const col: number[] = [];
    const cid: number[] = [];
    const bl: number[] = []; // 핏자국 그림판 좌표(u, v) + 방 안쪽 면이면 1
    const oPos: number[] = [];
    const oNrm: number[] = [];
    const oCid: number[] = [];
    const oIdx: number[] = [];
    const wallC = new THREE.Color(WALL_COLOR);
    const bandC = new THREE.Color(BAND_COLOR);
    const T2 = WALL_T / 2;

    defs.forEach(([base, normal, tangent], wall) => {
      this.tangents.push(tangent);
      const normal0 = new THREE.Vector3().crossVectors(tangent, UP); // 조각 로컬 z(벽 두께 방향)
      this.bases.push(base.clone());
      const inSign = normal0.dot(normal) > 0 ? 1 : -1;
      this.inner.push(inSign);
      const bloodUv = (w: number[], face: number) => [
        (( w[0] - base.x) * tangent.x + (w[2] - base.z) * tangent.z + half) / (half * 2),
        (wall * WALL_H + w[1]) / (WALL_H * 4),
        face,
      ];
      const quat = new THREE.Quaternion().setFromRotationMatrix(_m.makeBasis(tangent, UP, normal0));
      const span = half * 2;
      const bandPolys = voronoi(-half, half, 0, BAND_H, Math.round(span / BAND_CELL), 1, 0.7, L_FLOOR, L_BAND, R);
      const upPolys = voronoi(-half, half, BAND_H, WALL_H, Math.round(span / CELL), Math.round((WALL_H - BAND_H) / CELL), 0.75, L_BAND, L_TOP, R);
      // 이웃끼리 같은 꼭짓점이 완전히 같은 값이 되게 0.1mm 격자에 맞추고,
      // 띠 경계선에는 반대쪽 조각의 꼭짓점을 끼워 넣는다(T자로 만나면 머리카락만 한 틈이 비친다)
      const snap = (v: number) => Math.round(v * 1e4) / 1e4;
      for (const pl of [...bandPolys, ...upPolys]) for (const pt of pl.pts) {
        pt[0] = snap(pt[0]);
        pt[1] = snap(pt[1]);
      }
      const bandXs = [...new Set([...bandPolys, ...upPolys].flatMap((pl) => pl.pts.filter((pt) => pt[1] === snap(BAND_H)).map((pt) => pt[0])))];
      for (const pl of [...bandPolys, ...upPolys]) {
        const pts: V2[] = [];
        const lab: number[] = [];
        const n = pl.pts.length;
        for (let k = 0; k < n; k++) {
          const A = pl.pts[k];
          const B = pl.pts[(k + 1) % n];
          pts.push(A);
          lab.push(pl.lab[k]);
          if (pl.lab[k] !== L_BAND) continue;
          const lo = Math.min(A[0], B[0]);
          const hi = Math.max(A[0], B[0]);
          const mid = bandXs.filter((x) => x > lo + 1e-4 && x < hi - 1e-4).sort((a, b) => (B[0] > A[0] ? a - b : b - a));
          for (const x of mid) {
            pts.push([x, A[1]]);
            lab.push(L_BAND);
          }
        }
        pl.pts = pts;
        pl.lab = lab;
      }
      const first = this.cells.length;
      const regions: [Poly[], boolean][] = [
        [bandPolys, true],
        [upPolys, false],
      ];
      const regionStart: number[] = [];
      for (const [polys, band] of regions) {
        regionStart.push(this.cells.length);
        for (const poly of polys) {
          const [cu, cy] = centroid(poly);
          const id = this.cells.length;
          const rest = base.clone().addScaledVector(tangent, cu);
          rest.y = cy;
          poly.lab.forEach((l, k) => {
            if (l !== L_FLOOR) return;
            const a = poly.pts[k][0];
            const b = poly.pts[(k + 1) % poly.pts.length][0];
            this.foot[wall].push({ lo: Math.min(a, b), hi: Math.max(a, b), cell: id });
          });
          const local = poly.pts.map(([u, y]) => [u - cu, y - cy] as V2);
          const rad = Math.max(...local.map(([x, y]) => Math.hypot(x, y)));

          // 그리기용 지오메트리: 앞뒤 면 + 옆면(면마다 평평한 법선)
          const c = band ? bandC : wallC;
          const n = local.length;
          // 붙어 있을 때 쓰는 월드 좌표: 조각 중심을 거치지 않고 벽 좌표(u, y)에서 바로 → 이웃과 같은 꼭짓점은 같은 값
          const world = (k: number, z: number) => {
            const [u, y] = poly.pts[k];
            return [base.x + tangent.x * u + normal0.x * z, y, base.z + tangent.z * u + normal0.z * z];
          };
          const tri = (a: number[], b: number[], d: number[], nn: number[], wa: number[], wb: number[], wd: number[]) => {
            pos.push(...a, ...b, ...d);
            rpos.push(...wa, ...wb, ...wd);
            const face = nn[2] * inSign > 0.5 ? 1 : 0; // 방 안쪽 앞면에만 피가 묻는다
            bl.push(...bloodUv(wa, face), ...bloodUv(wb, face), ...bloodUv(wd, face));
            for (let k = 0; k < 3; k++) {
              nrm.push(...nn);
              col.push(c.r, c.g, c.b);
              cid.push(id);
            }
          };
          for (let k = 1; k < n - 1; k++) {
            tri([local[0][0], local[0][1], T2], [local[k][0], local[k][1], T2], [local[k + 1][0], local[k + 1][1], T2], [0, 0, 1], world(0, T2), world(k, T2), world(k + 1, T2));
            tri([local[0][0], local[0][1], -T2], [local[k + 1][0], local[k + 1][1], -T2], [local[k][0], local[k][1], -T2], [0, 0, -1], world(0, -T2), world(k + 1, -T2), world(k, -T2));
          }
          const en: V2[] = [];
          for (let k = 0; k < n; k++) {
            const A = local[k];
            const B = local[(k + 1) % n];
            const l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
            const nx = (B[1] - A[1]) / l;
            const ny = -(B[0] - A[0]) / l;
            en.push([nx, ny]);
            const k2 = (k + 1) % n;
            // 붙어 있을 때 옆면은 앞뒤로 3mm 안쪽: 이웃 앞면과 모서리에서 같은 깊이로 만나면 그 줄에 옆면이 비친다
            const zi = T2 - 0.003;
            tri([A[0], A[1], T2], [A[0], A[1], -T2], [B[0], B[1], -T2], [nx, ny, 0], world(k, zi), world(k, -zi), world(k2, -zi));
            tri([A[0], A[1], T2], [B[0], B[1], -T2], [B[0], B[1], T2], [nx, ny, 0], world(k, zi), world(k2, -zi), world(k2, zi));
          }
          // 외곽선용: 꼭짓점을 합친 고리 2개, 법선 = 맞닿은 면 법선의 평균
          const ob = oPos.length / 3;
          for (const z of [T2, -T2]) {
            for (let k = 0; k < n; k++) {
              const a = en[(k + n - 1) % n];
              const b = en[k];
              _v.set(a[0] + b[0], a[1] + b[1], 0).normalize().multiplyScalar(1.4);
              _v.z = Math.sign(z);
              _v.normalize();
              oPos.push(local[k][0], local[k][1], z);
              oNrm.push(_v.x, _v.y, _v.z);
              oCid.push(id);
            }
          }
          for (let k = 1; k < n - 1; k++) {
            oIdx.push(ob, ob + k, ob + k + 1);
            oIdx.push(ob + n, ob + n + k + 1, ob + n + k);
          }
          for (let k = 0; k < n; k++) {
            const k2 = (k + 1) % n;
            oIdx.push(ob + k, ob + n + k, ob + n + k2);
            oIdx.push(ob + k, ob + n + k2, ob + k2);
          }

          // 물리: 고정 강체 + 볼록 껍질(조각끼리 1.5cm 틈 — 무너질 때 이웃에 끼지 않게)
          const hull = new Float32Array(n * 6);
          local.forEach(([x, y], k) => {
            const l = Math.hypot(x, y) || 1;
            const f = Math.max(0.5, 1 - 0.015 / l);
            hull.set([x * f, y * f, T2, x * f, y * f, -T2], k * 6);
          });
          const body = phys.world.createRigidBody(
            RAPIER.RigidBodyDesc.fixed().setTranslation(rest.x, rest.y, rest.z).setRotation(quat).setLinearDamping(0.15).setAngularDamping(0.4).setCanSleep(true),
          );
          const desc = (RAPIER.ColliderDesc.convexHull(hull) ?? RAPIER.ColliderDesc.cuboid(rad * 0.6, rad * 0.6, T2))
            .setDensity(150)
            .setFriction(0.9)
            .setRestitution(0.15)
            .setCollisionGroups(GROUPS.wall);
          const collider = phys.world.createCollider(desc, body);
          const owner: Owner = { kind: 'wall', id };
          phys.own(collider, owner);

          // 이웃: 같은 영역 안은 보로노이 꼬리표로, 띠 경계는 가로로 겹치는 조각끼리
          const cell: Cell = {
            id,
            wall,
            band,
            cu,
            cy,
            rad,
            rest,
            quat,
            normal,
            below: [],
            side: [],
            above: [],
            floor: poly.lab.includes(L_FLOOR),
            end: poly.lab.includes(L_END),
            body,
            collider,
            shape: collider.shape,
            owner,
            state: 'intact',
            group: null,
            wait: 0,
            delay: 0,
            pop: -1,
            prevP: rest.clone(),
            currP: rest.clone(),
            prevQ: quat.clone(),
            currQ: quat.clone(),
            fromP: new THREE.Vector3(),
            fromQ: new THREE.Quaternion(),
            lastVy: 0,
            landCd: 0,
            trailT: 0,
            bonked: false,
            ghost: 0,
          };
          (cell as Cell & { poly?: Poly }).poly = poly;
          this.cells.push(cell);
          this.byWall[wall].push(cell);
        }
      }
      // 이웃 분류
      const wallCells = this.cells.slice(first);
      for (const cell of wallCells) {
        const poly = (cell as Cell & { poly?: Poly }).poly!;
        const start = cell.band ? regionStart[0] : regionStart[1];
        const n = poly.pts.length;
        for (let k = 0; k < n; k++) {
          const A = poly.pts[k];
          const B = poly.pts[(k + 1) % n];
          const l = poly.lab[k];
          if (Math.hypot(B[0] - A[0], B[1] - A[1]) < 0.05) continue;
          if (l >= 0) {
            const other = start + l;
            const my = (A[1] + B[1]) / 2;
            const steep = Math.abs(B[1] - A[1]) > Math.abs(B[0] - A[0]) * 0.6;
            if (steep) cell.side.push(other);
            else if (my < cell.cy) cell.below.push(other);
            else cell.above.push(other);
          } else if (l === L_BAND) {
            // 띠 경계: 가로로 겹치는 반대쪽 조각들
            const lo = Math.min(A[0], B[0]);
            const hi = Math.max(A[0], B[0]);
            for (const o of wallCells) {
              if (o.band === cell.band) continue;
              const op = (o as Cell & { poly?: Poly }).poly!;
              const xs = op.pts.filter((p) => Math.abs(p[1] - BAND_H) < 1e-6).map((p) => p[0]);
              if (xs.length < 2) continue;
              const olo = Math.min(...xs);
              const ohi = Math.max(...xs);
              if (Math.min(hi, ohi) - Math.max(lo, olo) < 0.05) continue;
              (cell.band ? cell.above : cell.below).push(o.id);
            }
          }
        }
      }
      for (const cell of wallCells) delete (cell as Cell & { poly?: Poly }).poly;
    });

    // 데이터 텍스처: 조각마다 [위치 xyz, 크기(음수 = 붙어 있음, 그림자 안 드리움)], [회전 쿼터니언]
    const rows = Math.ceil((this.cells.length * 2) / TEX_W);
    this.data = new Float32Array(TEX_W * rows * 4);
    this.tex = new THREE.DataTexture(this.data, TEX_W, rows, THREE.RGBAFormat, THREE.FloatType);
    this.tex.minFilter = this.tex.magFilter = THREE.NearestFilter;
    this.tex.generateMipmaps = false;
    for (const c of this.cells) this.write(c, c.rest, c.quat, 1, false);
    this.tex.needsUpdate = true;
    this.cost = new Int32Array(this.cells.length);
    for (let i = 0; i < MAX_GROUPS; i++)
      this.groupsPool.push({ active: false, cells: [], brokenAt: 0, returning: -1, center: new THREE.Vector3(), normal: new THREE.Vector3(), push: -1, power: 0 });

    const glsl = /* glsl */ `
      uniform highp sampler2D cellTex;
      attribute float cell;
      vec4 cellP;
      vec4 cellQ;
      void fetchCell() {
        int i = int(cell + 0.5) * 2;
        ivec2 uv = ivec2(i % ${TEX_W}, i / ${TEX_W});
        cellP = texelFetch(cellTex, uv, 0);
        cellQ = texelFetch(cellTex, uv + ivec2(1, 0), 0);
      }
      vec3 qrot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
    `;
    const tex = this.tex;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('cell', new THREE.Float32BufferAttribute(cid, 1));
    geo.setAttribute('restPos', new THREE.Float32BufferAttribute(rpos, 3));
    geo.setAttribute('blood', new THREE.Float32BufferAttribute(bl, 3));
    const mat = toonVertexMat().clone();
    const bloodU = this.bloodU;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.cellTex = { value: tex };
      Object.assign(sh.uniforms, bloodU);
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec3 vBlood;\nuniform sampler2D uBloodTex;\nuniform vec3 uBloodColor;\nuniform vec3 uBloodDry;',
        )
        .replace('#include <color_fragment>', '#include <color_fragment>\n' + WALL_BLOOD_FRAG)
        .replace('#include <opaque_fragment>', WALL_BLOOD_OUT + '\n#include <opaque_fragment>');
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\n' + glsl + '\nattribute vec3 restPos;\nattribute vec3 blood;\nvarying vec3 vBlood;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvBlood = blood;')
        .replace('#include <beginnormal_vertex>', 'fetchCell();\nvec3 objectNormal = qrot(cellQ, normal);')
        // 제자리에 붙어 있으면(크기 -1) 미리 계산한 월드 좌표 그대로 → 이웃과 틈이 생기지 않는다
        .replace('#include <begin_vertex>', 'vec3 transformed = cellP.w == -1.0 ? restPos : qrot(cellQ, position * abs(cellP.w)) + cellP.xyz;');
    };
    mat.customProgramCacheKey = () => 'wallcells';
    // 그림자: 떨어져 나간 조각만 드리운다(붙어 있는 벽은 예전처럼 그림자 없음)
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depth.onBeforeCompile = (sh) => {
      sh.uniforms.cellTex = { value: tex };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\n' + glsl)
        .replace('#include <begin_vertex>', 'fetchCell();\nvec3 transformed = cellP.w < 0.0 ? vec3(0.0, -1e4, 0.0) : qrot(cellQ, position * cellP.w) + cellP.xyz;');
    };
    depth.customProgramCacheKey = () => 'wallcells-depth';
    // 조각 면에 줄무늬 그림자(여드름)가 져서 그림자 맵에 그릴 때만 깊이를 살짝 뒤로 민다
    depth.polygonOffset = true;
    depth.polygonOffsetFactor = 4;
    depth.polygonOffsetUnits = 10;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.customDepthMaterial = depth;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    scene.add(mesh);

    const ogeo = new THREE.BufferGeometry();
    ogeo.setAttribute('position', new THREE.Float32BufferAttribute(oPos, 3));
    ogeo.setAttribute('normal', new THREE.Float32BufferAttribute(oNrm, 3));
    ogeo.setAttribute('cell', new THREE.Float32BufferAttribute(oCid, 1));
    ogeo.setIndex(oIdx);
    const omat = new THREE.ShaderMaterial({
      uniforms: { cellTex: { value: tex }, thickness: { value: 0.025 }, color: { value: new THREE.Color(0x15151a) } },
      vertexShader:
        glsl +
        /* glsl */ `
        uniform float thickness;
        void main() {
          fetchCell();
          vec3 p = position;
          vec3 n = normal;
          if (cellP.w < 0.0) {
            // 붙어 있는 조각: 벽면 안에서만 옆으로 부풀리고, 앞뒤는 5mm 안으로 넣어 이웃 조각 속에 숨긴다
            n = vec3(n.xy, 0.0);
            float l = length(n);
            n = l > 1e-4 ? n / l : vec3(0.0);
            p.z *= 0.99;
          }
          vec3 wp = qrot(cellQ, p * abs(cellP.w)) + cellP.xyz;
          vec4 mv = viewMatrix * vec4(wp, 1.0);
          vec3 vn = mat3(viewMatrix) * qrot(cellQ, n); // n은 단위 벡터이거나 0
          mv.xyz += vn * thickness * clamp(-mv.z * 0.3, 0.7, 3.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 color;
        void main() { gl_FragColor = vec4(color, 1.0); }
      `,
      side: THREE.BackSide,
    });
    const outline = new THREE.Mesh(ogeo, regOutline(omat));
    outline.frustumCulled = false;
    outline.castShadow = false;
    outline.receiveShadow = false;
    scene.add(outline);
  }

  /**
   * 핏방울이 조각에 닿은 자리 → 벽 핏자국 좌표. 방 안쪽 앞면이 아니면 null.
   * 날아가는 조각이어도 그 조각의 제자리 기준으로 바꿔서 그림판에 찍는다(조각을 따라 같이 움직임)
   */
  bloodHit(id: number, point: THREE.Vector3, normal: THREE.Vector3, vel: THREE.Vector3) {
    const c = this.cells[id];
    if (!c) return null;
    const w = c.wall;
    _q.copy(c.currQ).invert();
    const ln = _v.copy(normal).applyQuaternion(_q);
    if (ln.z * this.inner[w] < 0.7) return null;
    const lp = _p.copy(point).sub(c.currP).applyQuaternion(_q);
    lp.applyQuaternion(c.quat).add(c.rest); // 제자리 월드 좌표
    const t = this.tangents[w];
    const b = this.bases[w];
    const u = (lp.x - b.x) * t.x + (lp.z - b.z) * t.z;
    const y = lp.y;
    if (Math.abs(u) > this.half || y < 0 || y > WALL_H) return null;
    const lv = _v.copy(vel).applyQuaternion(_q); // 조각 로컬: x = 벽 따라, y = 위
    return { wall: w, u, y, du: lv.x, dv: lv.y };
  }

  get(id: number) {
    return this.cells[id];
  }

  /** 이 벽 조각이 지금 벽에 붙어 있나 */
  intact(id: number) {
    const s = this.cells[id].state;
    return s === 'intact' || s === 'doomed';
  }

  /** 벽 wall의 u 자리 맨 아래 조각이 제자리에 완전히 붙어 있나 */
  footSolid = (wall: number, u: number) => {
    for (const f of this.foot[wall]) {
      if (u < f.lo || u > f.hi) continue;
      const c = this.cells[f.cell];
      return c.state === 'intact' && c.pop < 0;
    }
    return false;
  };

  /** 벽을 따라가는 방향(월드) */
  tangent(id: number) {
    return this.tangents[this.cells[id].wall];
  }

  private write(c: Cell, p: THREE.Vector3, q: THREE.Quaternion, scale: number, loose: boolean) {
    const o = c.id * 8;
    const d = this.data;
    d[o] = p.x;
    d[o + 1] = p.y;
    d[o + 2] = p.z;
    d[o + 3] = loose ? scale : -scale;
    d[o + 4] = q.x;
    d[o + 5] = q.y;
    d[o + 6] = q.z;
    d[o + 7] = q.w;
    this.texDirty = true;
  }

  private takeGroup(): Group {
    let g = this.groupsPool.find((x) => !x.active);
    if (!g) {
      // 다 쓰고 있으면 가장 오래된 무리를 바로 제자리에 돌려놓고 쓴다
      g = this.groupsPool.reduce((a, b) => (a.brokenAt < b.brokenAt ? a : b));
      for (const c of g.cells) this.settle(c, false);
    }
    g.active = true;
    g.cells.length = 0;
    g.brokenAt = this.now;
    g.returning = -1;
    return g;
  }

  // 세게 꽂힘: 맞은 자리 둘레를 들쭉날쭉하게 깨뜨리고, 받침을 잃은 위쪽은 무너뜨린다.
  // clear·halfU·halfY: 날아온 몸이 지나갈 자리(벽면 기준 반폭) — 이만큼은 꼭 비운다.
  // 깨지거나 무너질 조각 목록을 돌려준다(그 위 금 지우기용)
  smash(hitId: number, point: THREE.Vector3, vel: THREE.Vector3, strength: number, clear: THREE.Vector3, halfU: number, halfY: number): Cell[] {
    const W = tuning.walls;
    const hit = this.cells[hitId];
    const wall = hit.wall;
    const pu = wall < 2 ? point.x : point.z;
    const py = point.y;
    const qu = wall < 2 ? clear.x : clear.z;
    const qy = clear.y;
    const t = Math.min(1, Math.max(0, (strength - W.breakFrom) / Math.max(0.01, 1 - W.breakFrom)));
    const R = W.breakRadius * (0.85 + 0.4 * t);
    const ph1 = rand(0, Math.PI * 2);
    const ph2 = rand(0, Math.PI * 2);
    const g = this.takeGroup();
    g.center.copy(point);
    g.normal.copy(hit.normal);
    g.push = vel.dot(hit.normal) < 0 ? -1 : 1;
    g.power = t;
    const out = this.out;
    out.length = 0;
    let top = py;
    for (const c of this.byWall[wall]) {
      if (c.state !== 'intact' && c.state !== 'return') continue;
      const du = c.cu - pu;
      const dy = c.cy - py;
      const th = Math.atan2(dy, du);
      const rr = R * (1 + W.holeJag * (0.6 * Math.sin(3 * th + ph1) + 0.4 * Math.sin(5 * th + ph2)));
      const inClear = Math.abs(c.cu - qu) < halfU + c.rad * 0.5 && Math.abs(c.cy - qy) < halfY + c.rad * 0.5;
      if (c !== hit && du * du + dy * dy > rr * rr && !inClear) continue;
      this.burst(c, point, vel, g);
      out.push(c);
      top = Math.max(top, c.cy);
    }

    // 받침 계산: 바닥에서 위로 올라가는 건 공짜, 옆으로 건너거나 매달리면 1씩. archHold를 넘으면 받침 없음
    const cost = this.cost;
    const list = this.byWall[wall];
    const INF = 1 << 20;
    for (const c of list) cost[c.id] = c.state !== 'intact' ? INF : c.floor ? 0 : c.end ? 1 : INF;
    for (let changed = true, it = 0; changed && it < 60; it++) {
      changed = false;
      for (const c of list) {
        if (c.state !== 'intact') continue;
        let best = cost[c.id];
        for (const o of c.below) if (cost[o] < best) best = cost[o];
        for (const o of c.side) if (cost[o] + 1 < best) best = cost[o] + 1;
        for (const o of c.above) if (cost[o] + 1 < best) best = cost[o] + 1;
        if (best < cost[c.id]) {
          cost[c.id] = best;
          changed = true;
        }
      }
    }
    // 세기에 따라 구멍 위 어디까지 무너지나: 약하면 바로 위 조금, 아주 세면 꼭대기까지
    const reach = W.collapseMin + (WALL_H - W.collapseMin) * t * t;
    for (const c of list) {
      if (c.state !== 'intact' || cost[c.id] <= W.archHold) continue;
      if (c.cy - top > reach) continue;
      c.state = 'doomed';
      c.group = g;
      g.cells.push(c);
      // 아래부터 차례로 우르르
      c.wait = Math.max(0, c.cy - py) * W.collapseDelay + rand(0.02, 0.1);
      out.push(c);
    }
    return out;
  }

  // 구멍 자리 조각: 맞은 자리에서 바깥으로 퍼지며 날아가던 방향으로 끌려간다
  private burst(c: Cell, point: THREE.Vector3, vel: THREE.Vector3, g: Group) {
    const k = tuning.walls.pieceSpeed;
    const speed = vel.length();
    _v.copy(c.rest).sub(point);
    _v.y *= 0.5;
    _v.normalize();
    this.loosen(c, g);
    _v.set(
      vel.x * rand(0.3, 0.55) * k + _v.x * rand(1.5, 3.5),
      Math.abs(vel.y) * 0.2 + rand(1, 3.5) + _v.y * 2,
      vel.z * rand(0.3, 0.55) * k + _v.z * rand(1.5, 3.5),
    );
    // 비스듬히 맞으면 속도가 벽을 따라 옆으로 향해 벽 밖으로 못 나가고 이웃 사이에 낀다(더미는 통과했는데 구멍이 막혀 보임).
    // 맞은 방향으로 벽을 빠져나가는 속도를 최소 3m/s 보장하고, 다 빠져나갈 때까지 벽 조각과 안 부딪힌다
    const n = c.normal;
    const along = (_v.x * n.x + _v.z * n.z) * g.push;
    if (along < 3) _v.addScaledVector(n, (3 - along) * g.push);
    c.body.setLinvel(_v, true);
    c.ghost = GHOST_MAX;
    c.collider.setCollisionGroups(GHOST_GROUPS);
    const sp = 4 + speed * 0.3;
    c.body.setAngvel({ x: rand(-sp, sp), y: rand(-sp, sp), z: rand(-sp, sp) }, true);
  }

  // 받침을 잃은 조각: 거의 제자리에서 툭 떨어진다(방 쪽으로 살짝 쏠려서 잘 보이게)
  private drop(c: Cell) {
    const g = c.group!;
    this.loosen(c, g);
    // 그냥 떨어뜨리면 양옆 조각 사이 홈에 갇혀 미끄러져 내려앉기만 한다 → 벽 밖으로 밀고 그쪽으로 고꾸라뜨린다.
    // 대부분 맞은 방향(날아간 쪽)으로, 가끔 반대로. 방 쪽으로 쏟으면 가까이서 쐈을 때 돌무더기가 구멍을 막아 구멍이 안 보인다
    const n = c.normal;
    const t = this.tangents[c.wall];
    // 세게 뚫을수록 날아간 쪽으로 더 세게 튀어 나간다. 구멍에 가까울수록 세고 멀수록(위쪽) 약하게 → 콰앙 터져 나가고 윗부분은 우르르
    const near = Math.max(0, 1 - Math.hypot(c.cu - (c.wall < 2 ? g.center.x : g.center.z), c.cy - g.center.y) / 4);
    const kick = g.power * tuning.walls.collapseKick * (0.35 + 0.65 * near) * rand(0.8, 1.2);
    const out = Math.random() < 0.8 ? g.push * (rand(2, 3.2) + kick) : -g.push * rand(2, 3.2);
    c.ghost = GHOST_MAX;
    c.collider.setCollisionGroups(GHOST_GROUPS);
    const side = rand(-0.5, 0.5);
    _v.set(n.x * out + t.x * side, rand(-0.3, 0.6), n.z * out + t.z * side);
    c.body.setLinvel(_v, true);
    // 윗부분이 밀려 나가는 쪽으로 돈다: ω = 위 × 밀려 나가는 방향
    _p.set(_v.x, 0, _v.z).normalize();
    _p.crossVectors(UP, _p).multiplyScalar(rand(2, 4.5));
    c.body.setAngvel({ x: _p.x + rand(-0.8, 0.8), y: rand(-0.8, 0.8), z: _p.z + rand(-0.8, 0.8) }, true);
  }

  private loosen(c: Cell, g: Group) {
    const from = c.state === 'return' ? this.returnPose(c, _p, _q) : null;
    if (c.group !== g) g.cells.push(c);
    c.group = g;
    c.state = 'free';
    c.bonked = false;
    c.ghost = 0;
    c.trailT = 0;
    c.lastVy = 0;
    c.landCd = 0;
    c.pop = -1;
    c.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    c.collider.setCollisionGroups(GROUPS.debris);
    this.phys.own(c.collider, DEBRIS_OWNER);
    c.currP.copy(from ? _p : c.rest);
    c.prevP.copy(c.currP);
    c.currQ.copy(from ? _q : c.quat);
    c.prevQ.copy(c.currQ);
    if (from) {
      c.body.setTranslation(c.currP, true);
      c.body.setRotation(c.currQ, true);
    }
  }

  // 돌아오는 도중 지금 보이는 자리: 제자리로 통 튀며 날아온다
  private returnPose(c: Cell, p: THREE.Vector3, q: THREE.Quaternion) {
    const g = c.group;
    const t = g ? Math.min(1, Math.max(0, (g.returning - c.delay) / RETURN_DUR)) : 1;
    const e = t * t * (3 - 2 * t);
    p.lerpVectors(c.fromP, c.rest, e);
    p.y += Math.sin(Math.PI * e) * 1.3;
    q.slerpQuaternions(c.fromQ, c.quat, e);
    return p;
  }

  // 제자리에 단단한 벽 판정(고정 강체 + 벽 그룹)
  private solidify(c: Cell) {
    const b = c.body;
    b.setEnabled(true);
    b.setBodyType(RAPIER.RigidBodyType.Fixed, true);
    b.setTranslation(c.rest, true);
    b.setRotation(c.quat, true);
    b.setLinvel({ x: 0, y: 0, z: 0 }, true);
    b.setAngvel({ x: 0, y: 0, z: 0 }, true);
    c.ghost = 0;
    c.collider.setCollisionGroups(GROUPS.wall);
    this.phys.own(c.collider, c.owner);
  }

  // 제자리에 붙인다. pop: '뿅' 튀기기
  private settle(c: Cell, pop: boolean) {
    c.state = 'intact';
    c.group = null;
    c.pop = pop ? 0 : -1;
    this.solidify(c);
    c.currP.copy(c.rest);
    c.currQ.copy(c.quat);
    this.write(c, c.rest, c.quat, 1, false);
  }

  // 돌아올 자리에 사람·허수아비가 있으면 기다린다
  private occupied(g: Group) {
    let hit = false;
    const cb = () => ((hit = true), false);
    for (const c of g.cells) {
      this.phys.world.intersectionsWithShape(c.rest, c.quat, c.shape, cb, undefined, OCCUPY_GROUPS);
      if (hit) return true;
    }
    return false;
  }

  step(dt: number) {
    this.now += dt;
    const S = tuning.smoke;
    for (const c of this.cells) {
      if (c.state === 'doomed') {
        c.wait -= dt;
        if (c.wait <= 0) this.drop(c);
        continue;
      }
      if (c.state !== 'free') continue;
      if (c.ghost > 0) {
        // 벽 두께 밖으로 다 나왔으면(중심이 벽면에서 두께 + 조각 크기만큼) 다시 벽과 부딪힌다
        c.ghost -= dt;
        const t0 = c.body.translation();
        const off = Math.abs((t0.x - c.rest.x) * c.normal.x + (t0.z - c.rest.z) * c.normal.z);
        if (c.ghost <= 0 || off > WALL_T / 2 + c.rad + 0.05) {
          c.ghost = 0;
          c.collider.setCollisionGroups(GROUPS.debris);
        }
      }
      c.prevP.copy(c.currP);
      c.prevQ.copy(c.currQ);
      const t = c.body.translation();
      const r = c.body.rotation();
      c.currP.set(t.x, t.y, t.z);
      c.currQ.set(r.x, r.y, r.z, r.w);
      const lv = c.body.linvel();
      // 떨어지다 갑자기 멈췄으면 쿵
      c.landCd -= dt;
      if (c.lastVy < -4 && lv.y - c.lastVy > 3.5 && c.landCd <= 0) {
        c.landCd = 0.3;
        this.onLand?.(c.currP, -c.lastVy);
      }
      c.lastVy = lv.y;
      if (this.onTrail) {
        c.trailT -= dt;
        const v2 = lv.x * lv.x + lv.y * lv.y + lv.z * lv.z;
        if (c.trailT <= 0 && v2 > S.trailSpeed * S.trailSpeed) {
          c.trailT = S.trailEvery;
          this.onTrail(c.currP, Math.sqrt(v2));
        }
      }
    }
    for (const g of this.groupsPool) {
      if (!g.active) continue;
      if (g.returning < 0) {
        if (this.now - g.brokenAt < tuning.walls.restoreTime) continue;
        if (g.cells.some((c) => c.state === 'doomed')) continue;
        if (this.occupied(g)) {
          g.brokenAt += 0.5;
          continue;
        }
        // 아래 조각부터 하나씩 통통 튀어 제자리로
        g.returning = 0;
        g.cells.sort((a, b) => a.cy - b.cy);
        // 판정은 곧바로 제자리에 단단하게 둔다(날아오는 동안 비워 두면 그 틈으로 허수아비가 구멍 없이 빠져나간다).
        // 돌아오는 도중에 맞으면 날아오던 자리에서 다시 깨진다(smash)
        g.cells.forEach((c, i) => {
          this.solidify(c);
          c.state = 'return';
          c.fromP.copy(c.currP);
          c.fromQ.copy(c.currQ);
          c.delay = i * RETURN_STAGGER;
        });
        continue;
      }
      g.returning += dt;
      let left = 0;
      for (const c of g.cells) {
        if (c.state !== 'return') continue;
        if (g.returning - c.delay < RETURN_DUR) {
          left++;
          continue;
        }
        this.settle(c, true);
        this.onRestore?.(c.rest, c.normal, false);
      }
      if (left === 0) {
        g.active = false;
        this.onRestore?.(g.cells[g.cells.length - 1]?.rest ?? g.center, g.normal, true);
        g.cells.length = 0;
      }
    }
  }

  render(alpha: number, dt: number) {
    for (const c of this.cells) {
      switch (c.state) {
        case 'intact':
          if (c.pop >= 0) {
            // '뿅': 살짝 부풀었다가 제자리
            c.pop += dt;
            const t = Math.min(1, c.pop / POP_DUR);
            this.write(c, c.rest, c.quat, t >= 1 ? 1 : 1 + Math.sin(Math.PI * t) * 0.12 * (1 - t * 0.5), false);
            if (t >= 1) c.pop = -1;
          }
          break;
        case 'doomed':
          // 무너지기 직전 덜덜
          _p.copy(c.rest).addScaledVector(this.tangents[c.wall], rand(-0.02, 0.02));
          _p.y += rand(-0.015, 0.015);
          this.write(c, _p, c.quat, 1, false);
          break;
        case 'free':
          _p.lerpVectors(c.prevP, c.currP, alpha);
          _q.slerpQuaternions(c.prevQ, c.currQ, alpha);
          this.write(c, _p, _q, 1, true);
          break;
        case 'return':
          this.returnPose(c, _p, _q);
          this.write(c, _p, _q, 1, true);
          break;
      }
    }
    if (this.texDirty) {
      this.tex.needsUpdate = true;
      this.texDirty = false;
    }
  }

  reset() {
    for (const g of this.groupsPool) {
      g.active = false;
      g.cells.length = 0;
    }
    for (const c of this.cells) if (c.state !== 'intact' || c.pop >= 0) this.settle(c, false);
  }
}
