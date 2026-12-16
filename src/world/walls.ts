import * as THREE from 'three';
import { RAPIER, GROUPS, G, groups, type Physics, type Owner } from '../physics/world';
import { rand } from '../core/pool';
import { tuning } from '../debug/tuning';
import { bloodColor, bloodDry } from '../fx/bloodShape';
import { WALL_COLOR, BAND_COLOR, WALL_H, WALL_T, BAND_H, TEX_W, clip, centroid, wallMeshes, wallFrames, fit, BRICK_W, BRICK_H, SURF, NO_SHADOW, type Poly, type V2, type WallFrame } from './wallShared';
import { LiveWall, LIVE_ID, type BodyCap } from './liveWall';
import { WALL_KINDS, type WallDef, type WallSpec } from './wallKinds';
import type { FaceRect } from '../fx/wallBlood';

export { WALL_COLOR, BAND_COLOR, WALL_H, WALL_T };

// 부서지는 벽: 벽마다 자리·방향·길이·높이·재질을 정해 주면(WallDef) 아무 데나 서고 앞뒤 어느 쪽에서 맞아도 부서진다.
// 여기서는 미리 쪼개 두는 재질을 맡는다: 벽을 불규칙한 다각형 조각(보로노이)으로 미리 쪼개 둔다(실시간으로 쪼개지 않음).
// - 세게 꽂히면 맞은 자리 둘레를 들쭉날쭉한 반경으로 깨뜨려 매번 모양이 다른 구멍이 난다
// - 아래가 받쳐지지 않은 조각은 중력으로 무너져 내린다(세게 맞을수록 위쪽까지)
// - 몇 초 뒤 조각들이 아래부터 차례로 통통 튀어 돌아와 '뿅' 메워진다
// 그리기: 조각 전부를 한 지오메트리로 합치고, 조각마다 위치·회전을 데이터 텍스처에 담아 셰이더에서 옮긴다
// → 벽 전체가 드로우콜 1 + 외곽선 1 (+ 그림자 1).
// 외곽선: 붙어 있는 조각은 벽면 안에서만(옆으로만) 부풀려 이웃 조각 속에 숨긴다 → 이음매에는 선이 없고
// 구멍 테두리·벽 윗단에만 선이 보인다. 떨어져 나간 조각은 사방으로 부풀려 온전한 외곽선.

const CELL = 0.9; // 조각 평균 크기(m)
const BAND_CELL = 1.05;
const RETURN_DUR = 0.42;
const RETURN_STAGGER = 0.05;
const RETURN_ALL = 2; // 조각이 많아도(벽돌) 출발이 이 시간 안에 다 끝나게
const POP_DUR = 0.22;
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
  skin: number; // 겉면이 있는 쪽: 1 앞면, 2 뒷면, 3 둘 다(두 겹 벽돌은 겹마다 한쪽)
  cu: number; // 벽을 따라가는 좌표(무게중심)
  cy: number;
  rad: number; // 무게중심에서 가장 먼 꼭짓점까지
  rest: THREE.Vector3; // 제자리(월드, 벽 두께 가운데)
  quat: THREE.Quaternion;
  normal: THREE.Vector3; // 앞면이 보는 쪽
  below: number[]; // 이 조각을 받치는 이웃
  side: number[];
  above: number[];
  floor: boolean; // 바닥에 닿음
  end: boolean; // 안 부서지는 기둥에 닿음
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
  pu: number; // 맞은 자리(벽을 따라가는 좌표)
  normal: THREE.Vector3;
  push: number; // 맞은 방향: +1 = 앞면 쪽(normal), -1 = 뒷면 쪽
  power: number; // 관통 세기 0~1 (무너지는 조각을 얼마나 세게 밀어낼지)
}

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

// ── 보로노이 ─────────────────────────────────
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
  /** 벽마다 자리와 방향 */
  readonly frames: WallFrame[];
  /** 핏자국 그림판 크기(m) */
  readonly sheet: { w: number; h: number };
  /** 벽마다 재질 */
  readonly specs: WallSpec[];
  /** 맞은 순간에 쪼개지는 벽(재질에 따라). 미리 쪼갠 벽 자리는 null */
  readonly lives: (LiveWall | null)[];
  readonly cells: Cell[] = [];
  private byWall: Cell[][];
  private hidden: boolean[]; // 치워 둔 벽
  private foot: { lo: number; hi: number; cell: number; skin: number }[][]; // 벽마다 바닥에 닿는 조각과 그 범위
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
  /** 조각이 제자리에 메워질 때(위치, 앞면 쪽, 무리의 마지막 조각인가) — 소리·먼지용 */
  onRestore?: (pos: THREE.Vector3, normal: THREE.Vector3, last: boolean) => void;
  /** 빠르게 날아가는 조각 뒤에 연기 꼬리 */
  onTrail?: (pos: THREE.Vector3, speed: number) => void;
  /** 조각이 바닥 등에 쿵 떨어짐(위치, 떨어지던 속도) */
  onLand?: (pos: THREE.Vector3, speed: number, wall: number) => void;

  constructor(
    private phys: Physics,
    scene: THREE.Scene,
    walls: readonly WallDef[],
  ) {
    const { frames, width, height } = wallFrames(walls);
    this.frames = frames;
    this.sheet = { w: width, h: height };
    this.specs = walls.map((w) => WALL_KINDS[w.kind]);
    this.lives = walls.map(() => null);
    this.byWall = walls.map(() => []);
    this.foot = walls.map(() => []);
    this.hidden = walls.map(() => false);
    const R = rng(7);
    const pos: number[] = [];
    const rpos: number[] = [];
    const nrm: number[] = [];
    const col: number[] = [];
    const cid: number[] = [];
    const sf: number[] = []; // 겉면 무늬(벽을 따라 u, 높이, 종류)
    const bl: number[] = []; // 핏자국 그림판 좌표(u, v) + 피가 묻는 면이면 1(그림자 드리우는 벽은 2, 안 묻는 면은 -1)
    const oPos: number[] = [];
    const oNrm: number[] = [];
    const oCid: number[] = [];
    const oIdx: number[] = [];
    const wallC = new THREE.Color(WALL_COLOR);
    const bandC = new THREE.Color(BAND_COLOR);
    const T2 = WALL_T / 2;

    frames.forEach((F, wall) => {
      const { base, normal, tangent, zAxis: normal0, inSign, half, h: H, def } = F;
      const spec = this.specs[wall];
      if (spec.live) return; // liveWall.ts가 맡는다
      const brick = spec.kind === 'brick';
      // 벽돌 무늬가 실제 벽돌 크기에 맞게
      const su = brick ? BRICK_W / fit(def.len, BRICK_W) : 1, sy = brick ? BRICK_H / fit(H, BRICK_H) : 1;
      const along = (w: number[]) => (w[0] - base.x) * tangent.x + (w[2] - base.z) * tangent.z + half; // 벽 시작부터
      const bloodUv = (w: number[], r: FaceRect | null, shell: boolean) =>
        r ? [(r.u + along(w)) / width, (r.v + w[1]) / height, def.shadow ? 2 : 1] : [0, 0, !def.shadow ? 0 : shell ? -1 : -2];
      const quat = new THREE.Quaternion().setFromRotationMatrix(_m.makeBasis(tangent, UP, normal0));
      const span = half * 2;
      // 조각 하나: 그리기용 지오메트리 + 물리. 두께는 벽 가운데 기준 z0~z1
      const addCell = (poly: Poly, band: boolean, z0: number, z1: number, c: THREE.Color, surf: number): Cell => {
        const [cu, cy] = centroid(poly);
        const id = this.cells.length;
        const zc = (z0 + z1) / 2, hz = (z1 - z0) / 2;
        const skin = (Math.max(z1 * inSign, z0 * inSign) > T2 - 1e-6 ? 1 : 0) | (Math.min(z1 * inSign, z0 * inSign) < -T2 + 1e-6 ? 2 : 0);
        const rest = base.clone().addScaledVector(tangent, cu).addScaledVector(normal0, zc);
        rest.y = cy;
        poly.lab.forEach((l, k) => {
          if (l !== L_FLOOR) return;
          const a = poly.pts[k][0];
          const b = poly.pts[(k + 1) % poly.pts.length][0];
          this.foot[wall].push({ lo: Math.min(a, b), hi: Math.max(a, b), cell: id, skin });
        });
        const local = poly.pts.map(([u, y]) => [u - cu, y - cy] as V2);
        const rad = Math.max(...local.map(([x, y]) => Math.hypot(x, y)));

        // 그리기용 지오메트리: 앞뒤 면 + 옆면(면마다 평평한 법선)
        const n = local.length;
        // 붙어 있을 때 쓰는 월드 좌표: 조각 중심을 거치지 않고 벽 좌표(u, y)에서 바로 → 이웃과 같은 꼭짓점은 같은 값
        const world = (k: number, z: number) => {
          const [u, y] = poly.pts[k];
          return [base.x + tangent.x * u + normal0.x * z, y, base.z + tangent.z * u + normal0.z * z];
        };
        const tri = (a: number[], b: number[], d: number[], nn: number[], wa: number[], wb: number[], wd: number[], rim = false) => {
          pos.push(...a, ...b, ...d);
          rpos.push(...wa, ...wb, ...wd);
          const s = nn[2] * inSign; // 앞면 쪽이면 +
          const face = s > 0.5 && skin & 1 ? F.front : s < -0.5 && skin & 2 ? F.back : null; // 겉면에만 피가 묻는다
          const outer = Math.abs(nn[2]) > 0.5 && Math.abs(nn[2] > 0 ? z1 : z0) > T2 - 1e-6;
          for (const w of [wa, wb, wd]) sf.push(along(w) * su, w[1] * sy, outer ? surf : SURF.none);
          for (const w of [wa, wb, wd]) bl.push(...bloodUv(w, face, outer || rim));
          for (let k = 0; k < 3; k++) {
            nrm.push(...nn);
            col.push(c.r, c.g, c.b);
            cid.push(id);
          }
        };
        for (let k = 1; k < n - 1; k++) {
          tri([local[0][0], local[0][1], hz], [local[k][0], local[k][1], hz], [local[k + 1][0], local[k + 1][1], hz], [0, 0, 1], world(0, z1), world(k, z1), world(k + 1, z1));
          tri([local[0][0], local[0][1], -hz], [local[k + 1][0], local[k + 1][1], -hz], [local[k][0], local[k][1], -hz], [0, 0, -1], world(0, z0), world(k + 1, z0), world(k, z0));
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
          const hi = z1 - 0.003, lo = z0 + 0.003;
          const rim = poly.lab[k] === L_TOP || poly.lab[k] === L_END; // 벽 윗단·끝
          tri([A[0], A[1], hz], [A[0], A[1], -hz], [B[0], B[1], -hz], [nx, ny, 0], world(k, hi), world(k, lo), world(k2, lo), rim);
          tri([A[0], A[1], hz], [B[0], B[1], -hz], [B[0], B[1], hz], [nx, ny, 0], world(k, hi), world(k2, lo), world(k2, hi), rim);
        }
        // 외곽선용: 꼭짓점을 합친 고리 2개, 법선 = 맞닿은 면 법선의 평균
        const ob = oPos.length / 3;
        for (const z of [hz, -hz]) {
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
          hull.set([x * f, y * f, hz, x * f, y * f, -hz], k * 6);
        });
        const body = phys.world.createRigidBody(
          RAPIER.RigidBodyDesc.fixed().setTranslation(rest.x, rest.y, rest.z).setRotation(quat).setLinearDamping(0.15).setAngularDamping(0.4).setCanSleep(true),
        );
        const desc = (RAPIER.ColliderDesc.convexHull(hull) ?? RAPIER.ColliderDesc.cuboid(rad * 0.6, rad * 0.6, z1))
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
          skin,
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
          end: def.posts && poly.lab.includes(L_END),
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
        return cell;
      };
      if (brick) {
        this.makeBricks(F, R, (poly, z0, z1, c, surf) => addCell(poly, false, z0, z1, c, surf));
        return;
      }
      const bandPolys = voronoi(-half, half, 0, BAND_H, Math.round(span / BAND_CELL), 1, 0.7, L_FLOOR, L_BAND, R);
      const upPolys = voronoi(-half, half, BAND_H, H, Math.round(span / CELL), Math.round((H - BAND_H) / CELL), 0.75, L_BAND, L_TOP, R);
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
          addCell(poly, band, -T2, T2, band ? bandC : wallC, SURF.none);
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
    const rows = Math.max(1, Math.ceil((this.cells.length * 2) / TEX_W));
    this.data = new Float32Array(TEX_W * rows * 4);
    this.tex = new THREE.DataTexture(this.data, TEX_W, rows, THREE.RGBAFormat, THREE.FloatType);
    this.tex.minFilter = this.tex.magFilter = THREE.NearestFilter;
    this.tex.generateMipmaps = false;
    for (const c of this.cells) this.write(c, c.rest, c.quat, 1, false);
    this.tex.needsUpdate = true;
    this.cost = new Int32Array(this.cells.length);
    for (let i = 0; i < MAX_GROUPS; i++)
      this.groupsPool.push({ active: false, cells: [], brokenAt: 0, returning: -1, center: new THREE.Vector3(), pu: 0, normal: new THREE.Vector3(), push: -1, power: 0 });

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('cell', new THREE.Float32BufferAttribute(cid, 1));
    geo.setAttribute('restPos', new THREE.Float32BufferAttribute(rpos, 3));
    geo.setAttribute('blood', new THREE.Float32BufferAttribute(bl, 3));
    geo.setAttribute('surf', new THREE.Float32BufferAttribute(sf, 3));
    const ogeo = new THREE.BufferGeometry();
    ogeo.setAttribute('position', new THREE.Float32BufferAttribute(oPos, 3));
    ogeo.setAttribute('normal', new THREE.Float32BufferAttribute(oNrm, 3));
    ogeo.setAttribute('cell', new THREE.Float32BufferAttribute(oCid, 1));
    ogeo.setIndex(oIdx);
    if (this.cells.length) wallMeshes(scene, this.tex, geo, ogeo, this.bloodU);
    frames.forEach((F, w) => {
      if (!this.specs[w].live) return;
      const l = (this.lives[w] = new LiveWall(phys, scene, w, F, this.sheet, this.bloodU, this.specs[w]));
      l.onRestore = (...a) => this.onRestore?.(...a);
      l.onTrail = (...a) => this.onTrail?.(...a);
      l.onLand = (...a) => this.onLand?.(...a, w);
    });
  }

  // 엇갈려 쌓은 벽돌 두 겹. 겹마다 반 장씩 어긋나게 쌓아 뚫린 자리 단면에서도 벽돌로 보인다
  private makeBricks({ half, inSign, h: H, def }: WallFrame, R: () => number, add: (poly: Poly, z0: number, z1: number, c: THREE.Color, surf: number) => Cell) {
    const bw = fit(def.len, BRICK_W), bh = fit(H, BRICK_H);
    const rows = Math.round(H / bh);
    const base = new THREE.Color(this.specs.find((x) => x.kind === 'brick')!.color);
    const hsl = { h: 0, s: 0, l: 0 };
    base.getHSL(hsl);
    // 벽돌 색 세 가지(한 장씩 다르게)
    const tones = [[0, 1, 1], [-0.008, 1.05, 0.9], [0.012, 0.95, 1.1]].map(([h, sa, l]) => new THREE.Color().setHSL(hsl.h + h, Math.min(1, hsl.s * sa), Math.min(1, hsl.l * l)));
    const snap = (v: number) => Math.round(v * 1e4) / 1e4;
    for (const layer of [0, 1]) {
      const inner = (layer === 0 ? 1 : -1) * inSign > 0; // z가 0보다 큰 겹인가
      const z0 = inner ? 0 : -WALL_T / 2, z1 = inner ? WALL_T / 2 : 0;
      const grid: { lo: number; hi: number; c: Cell }[][] = [];
      for (let r = 0; r < rows; r++) {
        const line: { lo: number; hi: number; c: Cell }[] = [];
        const shift = (r + layer) % 2 ? bw / 2 : 0;
        for (let k = 0; -half - shift + k * bw < half - 1e-3; k++) {
          const lo = snap(Math.max(-half, -half - shift + k * bw)), hi = snap(Math.min(half, -half - shift + (k + 1) * bw));
          const y0 = snap(r * bh), y1 = snap((r + 1) * bh);
          const poly: Poly = {
            pts: [[lo, y0], [hi, y0], [hi, y1], [lo, y1]],
            lab: [r === 0 ? L_FLOOR : 0, hi > half - 1e-3 ? L_END : 0, r === rows - 1 ? L_TOP : 0, lo < -half + 1e-3 ? L_END : 0],
          };
          line.push({ lo, hi, c: add(poly, z0, z1, tones[Math.floor(R() * 2.999)], layer ? SURF.brickB : SURF.brickA) });
        }
        // 받침: 아래 줄에서 겹치는 벽돌, 옆은 양옆
        line.forEach((b, k) => {
          if (k) (b.c.side.push(line[k - 1].c.id), line[k - 1].c.side.push(b.c.id));
          for (const d of grid[r - 1] ?? []) if (Math.min(b.hi, d.hi) - Math.max(b.lo, d.lo) > 0.05) (b.c.below.push(d.c.id), d.c.above.push(b.c.id));
        });
        grid.push(line);
      }
    }
  }

  /** 주인 번호 → 몇 번째 벽인가 */
  wallOf(id: number) {
    return id >= LIVE_ID ? id - LIVE_ID : this.cells[id].wall;
  }

  spec(id: number): WallSpec {
    return this.specs[this.wallOf(id)];
  }

  private liveOf(id: number) {
    return id >= LIVE_ID ? this.lives[id - LIVE_ID] : null;
  }

  /**
   * 핏방울이 조각에 닿은 자리 → 벽 핏자국 좌표(그림판의 어느 면, 그 면의 시작부터 거리, 높이). 피가 안 묻는 면이면 null.
   * 날아가는 조각이어도 그 조각의 제자리 기준으로 바꿔서 그림판에 찍는다(조각을 따라 같이 움직임)
   */
  bloodHit(id: number, point: THREE.Vector3, normal: THREE.Vector3, vel: THREE.Vector3) {
    const l = this.liveOf(id);
    if (l) return l.bloodHit(point, normal, vel);
    const c = this.cells[id];
    if (!c) return null;
    const w = c.wall, F = this.frames[w];
    _q.copy(c.currQ).invert();
    const ln = _v.copy(normal).applyQuaternion(_q);
    const s = ln.z * F.inSign;
    if (Math.abs(s) < 0.7) return null;
    const face = s > 0 ? (c.skin & 1 ? F.front : null) : c.skin & 2 ? F.back : null;
    if (!face) return null;
    const lp = _p.copy(point).sub(c.currP).applyQuaternion(_q);
    lp.applyQuaternion(c.quat).add(c.rest); // 제자리 월드 좌표
    const u = this.toU(w, lp) + F.half;
    const y = lp.y;
    if (u < 0 || u > face.len || y < 0 || y > F.h) return null;
    const lv = _v.copy(vel).applyQuaternion(_q); // 조각 로컬: x = 벽 따라, y = 위
    return { face, u, y, du: lv.x, dv: lv.y };
  }

  /** 벽 w를 따라가는 좌표(가운데 0) */
  private toU(w: number, p: THREE.Vector3) {
    const { base: b, tangent: t } = this.frames[w];
    return (p.x - b.x) * t.x + (p.z - b.z) * t.z;
  }

  get(id: number) {
    return this.cells[id];
  }

  /** 이 벽 조각이 지금 벽에 붙어 있나 */
  intact(id: number) {
    const s = this.cells[id].state;
    return s === 'intact' || s === 'doomed';
  }

  /** 벽 wall의 u 자리 맨 아래 조각이 제자리에 완전히 붙어 있나. side: 앞면 1, 뒷면 -1 */
  footSolid = (wall: number, u: number, side = 1) => {
    if (this.hidden[wall]) return false;
    const l = this.lives[wall];
    if (l) return l.footSolid(u);
    for (const f of this.foot[wall]) {
      if (u < f.lo || u > f.hi || !(f.skin & (side > 0 ? 1 : 2))) continue;
      const c = this.cells[f.cell];
      return c.state === 'intact' && c.pop < 0;
    }
    return false;
  };

  /** 벽을 따라가는 방향(월드) */
  tangent(id: number) {
    return this.frames[this.wallOf(id)].tangent;
  }

  /** 벽 하나를 치우거나 다시 세운다(부서진 채로 부르지 말 것 — reset 다음에) */
  show(wall: number, on: boolean) {
    if (this.hidden[wall] === !on) return;
    this.hidden[wall] = !on;
    this.lives[wall]?.show(on);
    for (const c of this.byWall[wall]) {
      c.body.setEnabled(on);
      this.write(c, c.rest, c.quat, on ? 1 : 0, !on);
    }
  }

  // 아직 벽 속이거나 바로 앞인가(그림자를 안 드리움)
  private near(c: Cell, p: THREE.Vector3) {
    return Math.abs((p.x - c.rest.x) * c.normal.x + (p.z - c.rest.z) * c.normal.z) < 0.6 && Math.abs(p.y - c.rest.y) < 0.6;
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
  smash(hitId: number, point: THREE.Vector3, vel: THREE.Vector3, strength: number, clear: THREE.Vector3, halfU: number, halfY: number, body?: readonly BodyCap[]): { rest: THREE.Vector3; rad: number }[] {
    const live = this.liveOf(hitId);
    if (live) return live.smash(point, vel, strength, clear, halfU, halfY, body);
    const W = tuning.walls;
    const spec = this.spec(hitId), from = spec.breakFrom, brick = spec.kind === 'brick';
    const hit = this.cells[hitId];
    const wall = hit.wall;
    const pu = this.toU(wall, point);
    const py = point.y;
    const qu = this.toU(wall, clear);
    const H = this.frames[wall].h;
    const qy = clear.y;
    const t = Math.min(1, Math.max(0, (strength - from) / Math.max(0.01, 1 - from)));
    const R = W.breakRadius * (0.85 + 0.4 * t);
    const ph1 = rand(0, Math.PI * 2);
    const ph2 = rand(0, Math.PI * 2);
    const g = this.takeGroup();
    g.center.copy(point);
    g.pu = pu;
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
      const way = brick && dy < 0 && Math.abs(du) < BRICK_W / 2 + 0.42; // 벽돌: 바닥까지 트여 걸어 지나갈 수 있게
      if (c !== hit && du * du + dy * dy > rr * rr && !inClear && !way) continue;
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
    const reach = W.collapseMin + (H - W.collapseMin) * t * t;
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
    const brick = this.specs[c.wall].kind === 'brick';
    _v.copy(c.rest).sub(point);
    _v.y *= 0.5;
    _v.normalize();
    this.loosen(c, g);
    // 벽돌은 한 장씩 제각각 튀어야 줄지어 밀려나지 않는다
    const go = brick ? rand(0.14, 0.62) : rand(0.3, 0.55);
    _v.set(
      vel.x * go * k + _v.x * rand(1.5, 3.5),
      Math.abs(vel.y) * 0.2 + rand(1, 3.5) + _v.y * 2,
      vel.z * go * k + _v.z * rand(1.5, 3.5),
    );
    // 비스듬히 맞으면 속도가 벽을 따라 옆으로 향해 벽 밖으로 못 나가고 이웃 사이에 낀다(더미는 통과했는데 구멍이 막혀 보임).
    // 맞은 방향으로 벽을 빠져나가는 속도를 최소 3m/s 보장하고, 다 빠져나갈 때까지 벽 조각과 안 부딪힌다
    const n = c.normal;
    const along = (_v.x * n.x + _v.z * n.z) * g.push;
    if (along < 3) _v.addScaledVector(n, (3 - along) * g.push);
    c.body.setLinvel(_v, true);
    c.ghost = GHOST_MAX;
    c.collider.setCollisionGroups(GHOST_GROUPS);
    const sp = (4 + speed * 0.3) * (brick ? 1.3 : 1);
    c.body.setAngvel({ x: rand(-sp, sp), y: rand(-sp, sp), z: rand(-sp, sp) }, true);
  }

  // 받침을 잃은 조각: 거의 제자리에서 툭 떨어진다
  private drop(c: Cell) {
    const g = c.group!;
    this.loosen(c, g);
    // 그냥 떨어뜨리면 양옆 조각 사이 홈에 갇혀 미끄러져 내려앉기만 한다 → 벽 밖으로 밀고 그쪽으로 고꾸라뜨린다.
    // 대부분 맞은 방향(날아간 쪽)으로, 가끔 반대로. 방 쪽으로 쏟으면 가까이서 쐈을 때 돌무더기가 구멍을 막아 구멍이 안 보인다
    const n = c.normal;
    const t = this.frames[c.wall].tangent;
    // 세게 뚫을수록 날아간 쪽으로 더 세게 튀어 나간다. 구멍에 가까울수록 세고 멀수록(위쪽) 약하게 → 콰앙 터져 나가고 윗부분은 우르르
    const near = Math.max(0, 1 - Math.hypot(c.cu - g.pu, c.cy - g.center.y) / 4);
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
    for (const l of this.lives) l?.step(dt);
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
        this.onLand?.(c.currP, -c.lastVy, c.wall);
      }
      c.lastVy = lv.y;
      if (this.onTrail && (c.id % 3 === 0 || this.specs[c.wall].kind !== 'brick')) {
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
          c.delay = i * Math.min(RETURN_STAGGER, RETURN_ALL / g.cells.length);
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
    for (const l of this.lives) l?.render(alpha);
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
          _p.copy(c.rest).addScaledVector(this.frames[c.wall].tangent, rand(-0.02, 0.02));
          _p.y += rand(-0.015, 0.015);
          this.write(c, _p, c.quat, 1, false);
          break;
        case 'free':
          _p.lerpVectors(c.prevP, c.currP, alpha);
          _q.slerpQuaternions(c.prevQ, c.currQ, alpha);
          this.write(c, _p, _q, this.near(c, _p) ? NO_SHADOW : 1, true);
          break;
        case 'return':
          this.returnPose(c, _p, _q);
          this.write(c, _p, _q, this.near(c, _p) ? NO_SHADOW : 1, true);
          break;
      }
    }
    if (this.texDirty) {
      this.tex.needsUpdate = true;
      this.texDirty = false;
    }
  }

  reset() {
    for (const l of this.lives) l?.reset();
    for (const g of this.groupsPool) {
      g.active = false;
      g.cells.length = 0;
    }
    for (const c of this.cells) if (c.state !== 'intact' || c.pop >= 0) this.settle(c, false);
  }
}
