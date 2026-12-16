import * as THREE from 'three';
import { RAPIER, GROUPS, G, groups, type Physics, type Owner } from '../physics/world';
import { rand } from '../core/pool';
import { tuning } from '../debug/tuning';
import { WALL_H, BAND_H, TEX_W, PLANK_W, SURF, NO_SHADOW, clip, centroid, wallMeshes, fit, type Poly, type V2, type BloodU, type WallFrame } from './wallShared';
import type { WallSpec } from './wallKinds';
import type { FaceRect } from '../fx/wallBlood';
import { PAL } from '../render/palette';

// 맞은 순간에 쪼개지는 벽. 평소엔 판 한 장이고, 뚫릴 때 맞은 점을 중심으로 그 자리에서 쪼갠다.
// - 쪼개기: 벽은 두께가 일정한 판이라 평면 도형(보로노이)만 나눈다. 씨앗을 맞은 자리에 촘촘히, 바깥으로 갈수록 성기게 뿌려
//   가운데는 잘게 터지고 바깥은 크게 깨진다. 작은 조각은 두께 방향으로도 나눈다(안 그러면 1m짜리 막대가 된다)
// - 작은 조각은 직접 계산(중력 + 바닥 튕김), 큰 조각만 물리 강체
// - 구멍 둘레에 남은 벽은 조각 사이를 쐐기처럼 벌려 맞은 자리에서 뻗는 금이 보인다(외곽선이 틈을 검게 채운다)
// - 몇 초 뒤 조각이 돌아와 메워지면 다시 판 한 장으로 합친다

export const LIVE_ID = 1_000_000; // 여기에 벽 번호를 더한 것이 주인 번호(미리 쪼갠 벽 조각 번호와 안 겹치게)
const DEBRIS: Owner = { kind: 'debris' };
const GHOST = groups(G.DEBRIS, G.STATIC | G.PROP | G.RAGDOLL | G.DEBRIS); // 빠져나오는 동안 벽과는 안 부딪힌다
const OCCUPY = groups(0xffff, G.PLAYER | G.DUMMY | G.RAGDOLL);
const MAX_PIECES = 1100; // 그릴 수 있는 판 + 조각 수
const MAX_LOOSE = 420;
const GRAV = 20;
const BIG = 0.42; // 이보다 크면 물리 강체
const HOLD_MIN = 0.42; // 둘레 중 이만큼은 다른 판과 맞닿아야 붙어 있는다
const RETURN_DUR = 0.42;
const HEAL = 0.16; // 금이 아무는 시간(초)
const RETURN_SPREAD = 1.1; // 첫 조각과 마지막 조각이 출발하는 시간 차(초)

// 변 꼬리표(0 이상은 이웃 씨앗)
const L_FLOOR = -1;
const L_TOP = -2;
const L_END = -3;
const L_OLD = -5; // 예전에 쪼개진 자리
const L_SEAM = -6; // 널빤지 사이

/** 금 때문에 옮겨 둔 꼭짓점 하나. 바로 옆 조각이 돌아와 붙을 때 같이 아문다 */
interface Crack {
  k: number;
  e: number; // 금의 옆면이 되는 변
  dx: number;
  dy: number;
  hole: Hole;
  shut: number; // 다 아무는 때(구멍의 back 기준)
}

/** 붙어 있는 판 하나 */
interface Plate {
  poly: Poly; // 벽 좌표(u, y)
  draw: V2[]; // 그릴 때의 꼭짓점(금이 벌어진 만큼 안으로)
  col: RAPIER.Collider | null;
  cracks: Crack[]; // 벌려 둔 꼭짓점
  fill: Hole | null; // 조각이 돌아오는 중인 자리(판정만 있고 그리지는 않음)
}

type PState = 'doomed' | 'free' | 'return' | 'home';

/** 떨어져 나간 조각 하나 */
export interface LoosePiece {
  state: PState;
  poly: Poly;
  pts: V2[]; // 무게중심 기준
  z0: number;
  z1: number;
  rad: number;
  rest: THREE.Vector3;
  body: RAPIER.RigidBody | null;
  currP: THREE.Vector3;
  prevP: THREE.Vector3;
  currQ: THREE.Quaternion;
  prevQ: THREE.Quaternion;
  fromP: THREE.Vector3;
  fromQ: THREE.Quaternion;
  v: THREE.Vector3;
  w: THREE.Vector3;
  wait: number;
  blast: boolean; // 떨어질 때 때린 쪽으로 세게 밀려난다(위쪽 무너짐)
  delay: number;
  ghost: number;
  resting: boolean;
  landed: boolean;
  bonked: boolean;
  trail: number; // <0 = 꼬리 없음
  lastVy: number;
  landCd: number;
  hole: Hole;
}

interface Hole {
  at: number; // 깨진 시각
  back: number; // 돌아오기 시작한 뒤 시간(<0 아직)
  cells: Poly[]; // 빠진 자리(평면)
  pieces: LoosePiece[];
  pu: number;
  py: number;
  push: number;
  power: number;
}

/** 몸을 이루는 캡슐 하나(월드) */
export interface BodyCap {
  a: THREE.Vector3;
  b: THREE.Vector3;
  r: number;
}
interface Flat {
  a: V2;
  b: V2;
  r: number;
}

type Box = [number, number, number, number]; // u 최소·최대, y 최소·최대

interface Seed {
  x: number;
  y: number;
  size: number; // 이 자리 조각 크기
  above: boolean; // 세게 뚫을 때 위쪽이 무너지는 자리
  out?: boolean; // 나무: 몸이 지나가는 자리(정해져 있음)
}

const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _n = new THREE.Vector3();
const _m = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);

export class LiveWall {
  readonly pieces: LoosePiece[] = [];
  private plates: Plate[] = [];
  private intact = 1; // 멀쩡할 때의 판 수
  private holes: Hole[] = [];
  private body: RAPIER.RigidBody;
  private quat: THREE.Quaternion;
  private base: THREE.Vector3;
  readonly normal: THREE.Vector3; // 앞면이 보는 쪽
  readonly tangent: THREE.Vector3;
  private zAxis: THREE.Vector3;
  private inSign: number;
  private half: number; // 길이 절반
  private H: number; // 높이
  private end: number; // 양 끝 변의 꼬리표(기둥에 붙었나, 그냥 끝인가)
  private pw: number; // 널빤지 폭
  private meshes: THREE.Object3D[];
  private now = 0;
  private data: Float32Array;
  private tex: THREE.DataTexture;
  private geo = new THREE.BufferGeometry();
  private ogeo = new THREE.BufferGeometry();
  private arr: Record<'pos' | 'rest' | 'nrm' | 'col' | 'cid' | 'bl' | 'sf' | 'op' | 'on' | 'oc', Float32Array>;
  private oidx: Uint32Array;
  private dirty = false;
  private healing = false; // 금이 아무는 중(판만 다시 쓴다)
  private plateV = [0, 0, 0]; // 판이 차지한 꼭짓점·외곽선 꼭짓점·번호 수
  private nPlates = 0; // 지금 그려 둔 판 수(조각 번호는 그 뒤)
  private shown: LoosePiece[] = [];
  private wood: boolean; // 나무: 널빤지로 되어 있고 결을 따라 길쭉하게 쪼개진다
  private T: number; // 두께
  private T2: number;
  private big: number; // 이보다 크면 물리 강체
  private owner: Owner;
  private cWall: THREE.Color;
  private cBand: THREE.Color;
  private cCore: THREE.Color; // 깨진 속살
  private tones: THREE.Color[] = [];
  // 금 안쪽 벽면. 검은색을 외곽선에 맡기면 멀수록 굵어지는 선이 좁은 틈을 넘어 이웃 속에 묻혀, 거리에 따라 금 길이가 달라 보인다
  private cCrack = new THREE.Color(0x15151a);
  /** 마지막으로 쪼개는 데 걸린 시간(ms)과 조각 수 */
  readonly cost = { cut: 0, build: 0, loose: 0, bodies: 0 };
  onRestore?: (pos: THREE.Vector3, normal: THREE.Vector3, last: boolean) => void;
  onTrail?: (pos: THREE.Vector3, speed: number) => void;
  onLand?: (pos: THREE.Vector3, speed: number) => void;

  constructor(
    private phys: Physics,
    scene: THREE.Scene,
    wall: number, // 몇 번째 벽인가
    private frame: WallFrame,
    private sheet: { w: number; h: number }, // 핏자국 그림판 크기(m)
    bloodU: BloodU,
    readonly spec: WallSpec,
  ) {
    this.wood = spec.kind === 'wood';
    ({ base: this.base, normal: this.normal, tangent: this.tangent, zAxis: this.zAxis, inSign: this.inSign, half: this.half, h: this.H } = frame);
    this.end = frame.def.posts ? L_END : L_TOP;
    this.pw = fit(frame.def.len, PLANK_W);
    this.T = spec.thick;
    this.T2 = spec.thick / 2;
    this.big = this.wood ? 0.62 : BIG;
    this.owner = { kind: 'wall', id: LIVE_ID + wall };
    this.cWall = new THREE.Color(spec.color);
    this.cBand = new THREE.Color(spec.band);
    this.cCore = this.wood ? new THREE.Color(PAL.woodCore) : new THREE.Color(spec.color).lerp(new THREE.Color(0xfbf1de), 0.6);
    // 널빤지는 한 장씩 색이 조금 다르다
    for (let i = 0; i < 64; i++) this.tones.push(this.cWall.clone().multiplyScalar([1, 0.9, 1.06, 0.95][(i * 7 + (i >> 2)) % 4]));
    this.quat = new THREE.Quaternion().setFromRotationMatrix(_m.makeBasis(this.tangent, UP, this.zAxis));
    this.body = phys.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(this.base.x, 0, this.base.z).setRotation(this.quat));

    const rows = Math.ceil((MAX_PIECES * 2) / TEX_W);
    this.data = new Float32Array(TEX_W * rows * 4);
    this.tex = new THREE.DataTexture(this.data, TEX_W, rows, THREE.RGBAFormat, THREE.FloatType);
    const V = MAX_PIECES * 66, O = MAX_PIECES * 14;
    this.arr = {
      pos: new Float32Array(V * 3), rest: new Float32Array(V * 3), nrm: new Float32Array(V * 3), col: new Float32Array(V * 3), cid: new Float32Array(V), bl: new Float32Array(V * 3), sf: new Float32Array(V * 3),
      op: new Float32Array(O * 3), on: new Float32Array(O * 3), oc: new Float32Array(O),
    };
    this.oidx = new Uint32Array(MAX_PIECES * 84);
    const A = this.arr;
    const at = (g: THREE.BufferGeometry, n: string, a: Float32Array, s: number) => g.setAttribute(n, new THREE.BufferAttribute(a, s).setUsage(THREE.DynamicDrawUsage));
    at(this.geo, 'position', A.pos, 3);
    at(this.geo, 'restPos', A.rest, 3);
    at(this.geo, 'normal', A.nrm, 3);
    at(this.geo, 'color', A.col, 3);
    at(this.geo, 'cell', A.cid, 1);
    at(this.geo, 'blood', A.bl, 3);
    at(this.geo, 'surf', A.sf, 3);
    at(this.ogeo, 'position', A.op, 3);
    at(this.ogeo, 'normal', A.on, 3);
    at(this.ogeo, 'cell', A.oc, 1);
    this.ogeo.setIndex(new THREE.BufferAttribute(this.oidx, 1).setUsage(THREE.DynamicDrawUsage));
    this.meshes = wallMeshes(scene, this.tex, this.geo, this.ogeo, bloodU);
    this.whole();
    this.build();
  }

  // ── 판 ─────────────────────────────────────
  private rect(): Poly {
    const h = this.half;
    return { pts: [[-h, 0], [h, 0], [h, this.H], [-h, this.H]], lab: [L_FLOOR, this.end, L_TOP, this.end] };
  }

  // 판 한 장으로(처음·다 메워졌을 때)
  private whole() {
    for (const p of this.plates) this.drop(p);
    this.plates = [];
    if (this.wood) {
      const W = this.pw, n = Math.round((this.half * 2) / W);
      for (let i = 0; i < n; i++) {
        const a = -this.half + i * W, b = i === n - 1 ? this.half : a + W;
        this.addPlate({ pts: [[a, 0], [b, 0], [b, this.H], [a, this.H]], lab: [L_FLOOR, i === n - 1 ? this.end : L_SEAM, L_TOP, i ? L_SEAM : this.end] });
      }
    } else this.addPlate(this.rect());
    this.intact = this.plates.length;
    this.dirty = true;
  }

  // 널빤지면 그 널의 색
  private tone(u: number) {
    return this.wood ? this.tones[Math.max(0, Math.floor((u + this.half) / this.pw)) % this.tones.length] : this.cWall;
  }

  private addPlate(poly: Poly, fill: Hole | null = null) {
    const p: Plate = { poly, draw: poly.pts, col: null, cracks: [], fill };
    if (Math.abs(centroid(poly)[2]) > 0.003) {
      const hull = new Float32Array(poly.pts.length * 6);
      poly.pts.forEach(([u, y], k) => hull.set([u, y, this.T2, u, y, -this.T2], k * 6));
      const d = RAPIER.ColliderDesc.convexHull(hull);
      if (d) {
        p.col = this.phys.world.createCollider(d.setFriction(0.9).setRestitution(0.15).setCollisionGroups(GROUPS.wall), this.body);
        this.phys.own(p.col, this.owner);
      }
    }
    this.plates.push(p);
    return p;
  }

  private drop(p: Plate) {
    if (!p.col) return;
    this.phys.disown(p.col);
    this.phys.world.removeCollider(p.col, false);
    p.col = null;
  }

  // ── 쪼개기 ──────────────────────────────────
  /** 맞은 자리 둘레에 씨앗을 뿌린다: 가운데 촘촘, 바깥은 성기게. E까지는 깨질 자리, 그 밖은 남는 벽 */
  private seeds(pu: number, py: number, E: number, R: number, tall: boolean): Seed[] {
    const W = tuning.walls;
    let out: Seed[] = [{ x: pu + rand(-0.05, 0.05), y: py + rand(-0.05, 0.05), size: W.liveFine, above: false }];
    const sizeAt = (r: number) => W.liveFine + (W.liveCoarse - W.liveFine) * Math.pow(Math.min(1, r / E), 1.3);
    const ring = (r: number, n: number, jitA: number, jitR: number, size: number) => {
      const a0 = rand(0, 7);
      for (let i = 0; i < n; i++) {
        const a = a0 + ((i + rand(-jitA, jitA)) / n) * Math.PI * 2;
        const q = r + rand(-jitR, jitR);
        out.push({ x: pu + Math.cos(a) * q, y: py + Math.sin(a) * q, size, above: false });
      }
    };
    let r = sizeAt(0) * 0.9;
    while (r < E + 0.2) {
      const s = sizeAt(r);
      ring(r, Math.max(5, Math.round((Math.PI * 2 * r) / (s * 1.05))), 0.32, 0.3 * s, s);
      r += s * 0.95;
    }
    ring(E + 0.75, 11, 0.3, 0.12, 1);
    ring(E + 2.4, 8, 0.3, 0.4, 1);
    // 아주 세면 구멍 위쪽도 무너진다
    if (tall) {
      out = out.filter((s) => s.y <= py + E || Math.abs(s.x - pu) >= R * 1.1);
      const top = this.H - py - E;
      for (let y = 0; y < top; y += 0.5) {
        const w = R * (0.95 - 0.45 * (y / top)) * rand(0.8, 1.15);
        for (let x = -w + rand(0, 0.3); x <= w; x += rand(0.38, 0.75)) out.push({ x: pu + x, y: py + E + y + rand(-0.22, 0.22), size: 0.5, above: true });
      }
    }
    return out.filter((s) => Math.abs(s.x) < this.half && s.y > 0 && s.y < this.H);
  }

  // 나무: 날아온 몸의 실루엣(머리·몸통·벌린 팔다리)대로 뚫린다. 널이 세로로 부러지므로 폭이 제각각인 세로줄마다 몸에 가려지는 높이 구간을 찾아,
  // 그 끝 바로 안팎에 씨앗을 하나씩 둔다 → 부러진 끝이 들쭉날쭉하게 남는다. 거리를 잴 때 높이를 줄여 칸이 위아래로 길쭉하다(aspect)
  private woodSeeds(sil: Flat[], [x0, x1, y0, y1]: Box): Seed[] {
    const s = tuning.walls.woodFine, jag = tuning.walls.woodJag;
    const out: Seed[] = [];
    const add = (x: number, y: number, size: number, gone = false) => {
      if (Math.abs(x) < this.half && y > 0 && y < this.H) out.push({ x, y, size, above: false, out: gone });
    };
    const hit = (x: number, y: number) => sil.some((c) => segDist(x, y, c) < c.r + 0.04);
    // 부러진 끝: 대개 조금, 가끔 길게 찢어진다
    const tear = () => (Math.random() < 0.22 ? rand(0.5, 1.4) : rand(0, 0.45)) * jag;
    const STEP = 0.04;
    let w = 0;
    for (let x = x0 - 0.02; x < x1 + 0.02; x += w) {
      w = s * rand(0.5, 1.15);
      const cx = x + w / 2;
      const runs: V2[] = [];
      for (let y = Math.max(0.01, y0); y <= y1; y += STEP) {
        if (!hit(cx, y)) continue;
        const last = runs[runs.length - 1];
        if (last && y - last[1] < 0.16) last[1] = y;
        else runs.push([y, y]);
      }
      const cut = runs.filter((r) => r[1] - r[0] > 0.06).map(([a, b]) => [a - tear(), b + tear()] as V2);
      for (let k = 1; k < cut.length; k++) if (cut[k][0] - cut[k - 1][1] < 0.1) (cut[k - 1][1] = cut[k][1], cut.splice(k--, 1));
      if (!cut.length) {
        // 몸에 안 닿는 줄(팔과 다리 사이 등)은 그대로 남는다
        for (let y = y0; y < y1 + 0.4; y += rand(0.5, 0.9)) add(cx, y, s);
        continue;
      }
      cut.forEach(([a, b], k) => {
        const dIn = Math.min(0.2, (b - a) * 0.3);
        const lo = k ? Math.min(0.22, (a - cut[k - 1][1]) * 0.4) : 0.22;
        const hi = k < cut.length - 1 ? Math.min(0.22, (cut[k + 1][0] - b) * 0.4) : 0.22;
        // 안팎 씨앗은 부러지는 높이에서 같은 거리여야 딱 그 높이에서 갈린다
        const di = Math.min(dIn, lo), da = Math.min(dIn, hi);
        add(cx, a + di, s, true);
        add(cx, a - di, s);
        add(cx, b - da, s, true);
        add(cx, b + da, s);
        for (let y = a + di + 0.35; y < b - da - 0.25; y += rand(0.35, 0.6)) add(cx + rand(-0.03, 0.03), y, s, true);
      });
      add(cx + rand(-0.04, 0.04), cut[cut.length - 1][1] + rand(0.7, 1.3), 0.4);
      add(cx + rand(-0.04, 0.04), cut[0][0] - rand(0.7, 1.3), 0.4);
    }
    // 양옆에 남는 널: 가까운 줄은 잘게, 멀수록 길게
    for (const [x, sg] of [[x0, -1], [x1, 1]] as const) {
      for (let y = y0 - 0.3; y < y1 + 0.6; y += rand(0.5, 1)) add(x + sg * rand(0.06, 0.14), y, s);
      for (const d of [0.55, 1.5]) for (let y = 0.8; y < this.H; y += 2.4) add(x + sg * d + rand(-0.1, 0.1), y + rand(-0.6, 0.6), 0.6);
    }
    return out;
  }

  // 몸의 캡슐들을 날아가는 방향으로 벽면에 비춘다
  private project(body: readonly BodyCap[], vel: THREE.Vector3): Flat[] {
    const n = this.normal, t = this.tangent;
    const vn = vel.dot(n) || 1;
    const ku = Math.max(-1, Math.min(1, vel.dot(t) / vn)), ky = Math.max(-1, Math.min(1, vel.y / vn)); // 너무 비스듬하면 길게 늘어지니 막는다
    const flat = (p: THREE.Vector3): V2 => {
      const x = p.x - this.base.x, z = p.z - this.base.z;
      const d = x * n.x + z * n.z;
      return [x * t.x + z * t.z - d * ku, p.y - d * ky];
    };
    return body.map((c) => ({ a: flat(c.a), b: flat(c.b), r: c.r }));
  }

  // 두 씨앗 사이를 가르는 반평면. 나무는 높이 거리를 줄여 잰다
  private cut(c: Poly, s: Seed, o: Seed, label: number) {
    const a = this.aspect;
    const nx = o.x - s.x, ny = (o.y - s.y) * a;
    return clip(c, nx, ny, (nx * (s.x + o.x) + ny * (s.y + o.y)) * 0.5, label);
  }

  private get aspect() {
    return this.wood ? 1 / tuning.walls.woodGrain ** 2 : 1;
  }

  smash(point: THREE.Vector3, vel: THREE.Vector3, strength: number, clear: THREE.Vector3, halfU: number, halfY: number, body?: readonly BodyCap[]): LoosePiece[] {
    const t0 = performance.now();
    const W = tuning.walls;
    const toU = (p: THREE.Vector3) => (p.x - this.base.x) * this.tangent.x + (p.z - this.base.z) * this.tangent.z;
    const qu = toU(clear), qy = clear.y;
    // 나무는 맞은 점이 아니라 몸 실루엣을 중심으로 뚫린다
    let sil: Flat[] = [], sb: Box = [0, 0, 0, 0];
    if (this.wood) {
      const h = Math.max(0, halfY - halfU);
      sil = body ? this.project(body, vel) : [{ a: [qu, qy - h], b: [qu, qy + h], r: halfU }];
      sb = [1e9, -1e9, 1e9, -1e9];
      for (const c of sil)
        for (const p of [c.a, c.b]) sb = [Math.min(sb[0], p[0] - c.r), Math.max(sb[1], p[0] + c.r), Math.min(sb[2], p[1] - c.r), Math.max(sb[3], p[1] + c.r)];
    }
    const pu = Math.max(-this.half + 0.1, Math.min(this.half - 0.1, this.wood ? (sb[0] + sb[1]) / 2 : toU(point)));
    const py = Math.max(0.15, Math.min(this.H - 0.15, this.wood ? (sb[2] + sb[3]) / 2 : point.y));
    const t = Math.min(1, Math.max(0, (strength - this.spec.breakFrom) / Math.max(0.01, 1 - this.spec.breakFrom)));
    const R = W.breakRadius * (0.8 + 0.35 * t);
    // 몸이 지나갈 자리까지는 촘촘한 조각이어야 한다(바깥 큰 판이 통째로 빠지지 않게)
    const E = this.wood ? Math.hypot(sb[1] - sb[0], sb[3] - sb[2]) / 2 : Math.max(R * (1 + W.holeJag * 0.6), Math.hypot(Math.abs(qu - pu) + halfU, Math.abs(qy - py) + halfY));
    const tall = !this.wood && t > W.liveCollapse;

    // 조각이 너무 많으면 오래된 구멍부터 바로 메운다
    while (this.holes.length && (this.pieces.length > MAX_LOOSE - 150 || this.plates.length > 420)) this.finish(this.holes[0]);
    // 메워지는 중인 자리를 또 맞으면 그 구멍은 다 메운 셈 치고 다시 깬다
    for (const h of [...this.holes]) if (h.back >= 0 && Math.hypot(h.pu - pu, h.py - py) < E + 3.5) this.finish(h);

    const seeds = this.wood ? this.woodSeeds(sil, sb) : this.seeds(pu, py, E, R, tall);
    const nbr = this.neighbors(seeds);
    const hole: Hole = { at: this.now, back: -1, cells: [], pieces: [], pu, py, push: vel.dot(this.normal) < 0 ? -1 : 1, power: t };
    this.holes.push(hole);
    const ph1 = rand(0, 7), ph2 = rand(0, 7);
    // 씨앗마다: 0 남음, 1 바로 터짐, 2 조금 뒤 떨어짐
    const fate = seeds.map((s) => {
      if (this.wood) return s.out ? 1 : 0;
      const dx = s.x - pu, dy = s.y - py, d = Math.hypot(dx, dy), th = Math.atan2(dy, dx);
      const rr = R * (1 + W.holeJag * (0.6 * Math.sin(3 * th + ph1) + 0.4 * Math.sin(5 * th + ph2)));
      if (d < rr) return 1;
      if (s.above) return 2;
      if (dy < 0 && Math.abs(dx) < R * 0.55) return 1; // 아래는 바닥까지 트여 걸어 지나갈 수 있게
      // 구멍 바로 위에 걸린 몇 조각만 늦게 후두둑
      if (dy > 0.3 && d < rr + 0.55 && Math.random() < 0.4) return 2;
      return 0;
    });

    const keep: Plate[] = [];
    const frags: [Poly, number][] = [];
    const fresh: [Poly, number][] = [];
    for (const pl of this.plates) {
      if (pl.fill || !touches(pl.poly, pu, py, E + 1.4, tall ? R : 0)) {
        keep.push(pl);
        continue;
      }
      this.drop(pl);
      const src: Poly = { pts: pl.poly.pts, lab: pl.poly.lab.map((l) => (l >= 0 ? L_OLD : l)) };
      const pb = bounds(src);
      seeds.forEach((s, i) => {
        const sb = nbr[i].box;
        if (sb[0] > pb[1] || sb[1] < pb[0] || sb[2] > pb[3] || sb[3] < pb[2]) return;
        let c = src;
        for (const j of nbr[i].list) {
          c = this.cut(c, s, seeds[j], j);
          if (c.pts.length < 3) return;
        }
        c = tidy(c);
        if (c.pts.length < 3 || Math.abs(centroid(c)[2]) < 1e-4) return;
        if (!this.wood && !fate[i] && overlapsRect(c, qu - halfU, qu + halfU, qy - halfY, qy + halfY)) fate[i] = 1;
        frags.push([c, i]);
      });
    }
    // 씨앗 하나가 널빤지 여러 장에 걸치기도 하니, 운명이 다 정해진 뒤에 나눈다
    for (const [c, i] of frags) {
      if (!fate[i]) {
        fresh.push([c, i]);
        continue;
      }
      hole.cells.push(c);
      this.split(c, seeds[i], fate[i], hole);
    }
    this.plates = keep;
    // 이웃과 조금만 맞닿아 대롱대롱 걸린 조각은 같이 떨어진다
    const zone: Box = [pu - E - 5, pu + E + 5, -1, this.H + 1]; // 먼 판은 볼 것 없다
    const around = keep.map((k) => ({ p: k.poly, b: bounds(k.poly) })).filter((k) => k.b[1] > zone[0] && k.b[0] < zone[1]);
    const near = fresh.map((f) => ({ p: f[0], b: bounds(f[0]) }));
    for (let round = 0; round < 4; round++) {
      const all = [...near, ...around];
      const weak = new Set(fresh.filter(([c]) => held(c, all) < (this.wood ? 0.2 : HOLD_MIN)).map((f) => f[1]));
      if (!weak.size) break;
      for (let k = fresh.length - 1; k >= 0; k--) {
        const [c, i] = fresh[k];
        if (!weak.has(i)) continue;
        fate[i] = 2;
        fresh.splice(k, 1);
        near.splice(k, 1);
        hole.cells.push(c);
        this.split(c, seeds[i], 2, hole);
      }
    }
    for (const [f] of fresh) this.openCracks(this.addPlate(f), fate, hole);
    this.islands(hole);
    for (const p of hole.pieces) if (p.state === 'free') this.burst(p, vel);
    this.cost.cut = performance.now() - t0;

    const t1 = performance.now();
    this.build();
    this.cost.build = performance.now() - t1;
    this.cost.loose = hole.pieces.length;
    this.cost.bodies = hole.pieces.reduce((n, p) => n + (p.body ? 1 : 0), 0);
    return hole.pieces;
  }

  // 보로노이 이웃: 씨앗마다 실제로 맞닿는 씨앗만 추린다
  private neighbors(seeds: Seed[]): { list: number[]; box: Box }[] {
    const box = this.rect();
    const a = this.aspect;
    return seeds.map((s, i) => {
      const order = seeds.map((o, j) => [(o.x - s.x) ** 2 + (o.y - s.y) ** 2 * a, j] as const).filter((e) => e[1] !== i).sort((a, b) => a[0] - b[0]);
      let c = box;
      for (const [d2, j] of order) {
        let far = 0;
        for (const p of c.pts) far = Math.max(far, (p[0] - s.x) ** 2 + (p[1] - s.y) ** 2 * a);
        if (d2 > far * 4) break; // 이보다 먼 씨앗은 닿을 수 없다
        c = this.cut(c, s, seeds[j], j);
      }
      return { list: [...new Set(c.lab.filter((l) => l >= 0))], box: bounds(c) };
    });
  }

  // 두께 방향으로도 나눠 조각을 만든다
  private split(poly: Poly, s: Seed, fate: number, hole: Hole) {
    const [cu, cy, a] = centroid(poly);
    if (Math.abs(a) < 0.004) return; // 부스러기
    // 큰 판이 통째로 떨어지면 쌓인 블록 같다 → 더 쪼갠다
    if (Math.abs(a) > 0.42) {
      const th = this.wood ? rand(-0.15, 0.15) : rand(0, Math.PI), nx = Math.cos(th), ny = Math.sin(th), d = nx * cu + ny * cy + rand(-0.08, 0.08);
      for (const k of [1, -1]) {
        const half = tidy(clip(poly, nx * k, ny * k, d * k, L_OLD));
        if (half.pts.length > 2) this.split(half, s, fate, hole);
      }
      return;
    }
    const size = Math.sqrt(Math.abs(a));
    const layers = this.wood ? (Math.random() < 0.6 ? 2 : 1) : Math.max(1, Math.min(3, Math.round((this.T / (Math.max(size, s.size * 0.7) * 1.25)) * rand(0.85, 1.15))));
    const T2 = this.T2;
    const cuts = [-T2];
    for (let i = 1; i < layers; i++) cuts.push(-T2 + (i + rand(-0.22, 0.22)) * (this.T / layers));
    cuts.push(T2);
    for (let i = 0; i < layers; i++) {
      const z0 = cuts[i], z1 = cuts[i + 1];
      const pts = poly.pts.map(([u, y]) => [u - cu, y - cy] as V2);
      const rest = this.world(cu, cy, (z0 + z1) / 2, new THREE.Vector3());
      const p: LoosePiece = {
        state: fate === 1 ? 'free' : 'doomed', poly, pts, z0, z1, rest,
        rad: Math.hypot(Math.max(...pts.map(([x, y]) => Math.hypot(x, y))), (z1 - z0) / 2),
        body: null,
        currP: rest.clone(), prevP: rest.clone(), currQ: this.quat.clone(), prevQ: this.quat.clone(), fromP: rest.clone(), fromQ: this.quat.clone(),
        v: new THREE.Vector3(), w: new THREE.Vector3(),
        wait: s.above ? Math.max(0, cy - hole.py) * 0.035 + rand(0, 0.12) : rand(0.12, 0.55),
        blast: s.above,
        delay: 0, ghost: 0, resting: false, landed: false, bonked: false, trail: -1, lastVy: 0, landCd: 0, hole,
      };
      hole.pieces.push(p);
      this.pieces.push(p);
    }
  }

  // 남은 판에서 구멍과 만나는 꼭짓점을 구멍 변을 따라 조금 물린다 → 판과 판 사이가 구멍에서 바깥으로 가늘어지는 금이 된다
  private openCracks(p: Plate, fate: number[], hole: Hole) {
    const w = tuning.walls.liveCrack;
    const { pts, lab } = p.poly;
    const n = pts.length;
    const gone = (l: number) => l >= 0 && fate[l] > 0;
    p.draw = pts.map((pt, k) => {
      const a = lab[(k + n - 1) % n], b = lab[k]; // 이 꼭짓점으로 들어오는 변, 나가는 변
      if (gone(a) === gone(b) || a < 0 || b < 0) return pt;
      const o = gone(a) ? pts[(k + n - 1) % n] : pts[(k + 1) % n];
      const l = Math.hypot(o[0] - pt[0], o[1] - pt[1]);
      const m = Math.min(w * rand(0.5, 1.4), l * 0.35);
      const dx = ((o[0] - pt[0]) / l) * m, dy = ((o[1] - pt[1]) / l) * m;
      p.cracks.push({ k, e: gone(a) ? k : (k + n - 1) % n, dx, dy, hole, shut: 0 });
      return [pt[0] + dx, pt[1] + dy];
    });
  }

  // 금마다 바로 옆 조각이 도착하는 때를 찾아 둔다
  private timeCracks(h: Hole) {
    for (const p of this.plates)
      for (const c of p.cracks) {
        if (c.hole !== h) continue;
        const [x, y] = p.poly.pts[c.k];
        let near = 1e9;
        c.shut = 0;
        for (const q of h.pieces) {
          const d = Math.min(...q.poly.pts.map(([u, v]) => Math.hypot(u - x, v - y)));
          if (d > near + 0.02) continue;
          if (d < near - 0.02) c.shut = 0;
          near = Math.min(near, d);
          c.shut = Math.max(c.shut, q.delay + RETURN_DUR); // 맞닿은 조각이 여럿이면 마지막 것
        }
      }
  }

  // 조각이 붙는 순간에 맞춰 금을 닫는다
  private heal(h: Hole) {
    for (const p of this.plates)
      for (const c of p.cracks) {
        if (c.hole !== h) continue;
        const t = Math.min(1, Math.max(0, 1 - (c.shut - h.back) / HEAL));
        if (t <= 0 || h.back > c.shut + 0.05) continue; // 아직이거나 이미 닫힘
        const open = 1 - t * t * (3 - 2 * t);
        const o = p.poly.pts[c.k];
        p.draw[c.k] = [o[0] + c.dx * open, o[1] + c.dy * open];
        this.healing = true;
      }
  }

  // 바닥이나 모서리 기둥까지 이어지지 않은 판은 떨어진다
  private islands(hole: Hole) {
    const P = this.plates.filter((p) => !p.fill);
    const box = P.map(({ poly }) => {
      const us = poly.pts.map((q) => q[0]), ys = poly.pts.map((q) => q[1]);
      return [Math.min(...us), Math.max(...us), Math.min(...ys), Math.max(...ys)];
    });
    const seen = P.map((_, i) => box[i][2] < 0.01 || (this.frame.def.posts && (box[i][0] < -this.half + 0.01 || box[i][1] > this.half - 0.01)));
    const queue = seen.flatMap((s, i) => (s ? [i] : []));
    const e = 0.012;
    while (queue.length) {
      const i = queue.pop()!;
      for (let j = 0; j < P.length; j++) {
        if (seen[j] || box[i][0] > box[j][1] + e || box[j][0] > box[i][1] + e || box[i][2] > box[j][3] + e || box[j][2] > box[i][3] + e) continue;
        if (!adjacent(P[i].poly, P[j].poly, e) && !adjacent(P[j].poly, P[i].poly, e)) continue;
        seen[j] = true;
        queue.push(j);
      }
    }
    P.forEach((p, i) => {
      if (seen[i]) return;
      this.drop(p);
      this.plates.splice(this.plates.indexOf(p), 1);
      hole.cells.push(p.poly);
      this.split(p.poly, { x: 0, y: 0, size: 0.8, above: false }, 2, hole);
    });
  }

  // ── 날리기 ──────────────────────────────────
  // 맞은 자리일수록 빠르게, 때린 방향으로 부채꼴로 터져 나간다
  private burst(p: LoosePiece, vel: THREE.Vector3) {
    const h = p.hole;
    const [cu, cy] = centroid(p.poly);
    const du = cu - h.pu, dy = cy - h.py;
    const d = Math.hypot(du, dy);
    const near = Math.max(0, 1 - d / 2.2);
    const out = this.inSign * h.push; // 조각 로컬 z로 본 나가는 쪽
    const lead = 0.5 + ((p.z0 + p.z1) / 2) * out; // 나가는 면에 가까울수록 1
    const k = tuning.walls.pieceSpeed;
    let go = (3.5 + 10 * near * (0.55 + 0.45 * h.power) + 3 * lead) * rand(0.75, 1.25) * k;
    // 맞은 쪽 겉면의 작은 조각 일부는 거꾸로 튄다
    if (lead < 0.35 && p.rad < 0.4 && Math.random() < 0.3) go = -rand(1.5, 4.5);
    const sp = (2.2 + 2.5 * near) * rand(0.6, 1.3) * k;
    const inv = 1 / Math.max(0.35, d);
    _v.copy(this.normal).multiplyScalar(h.push * go).addScaledVector(this.tangent, du * inv * sp + vel.dot(this.tangent) * rand(0.1, 0.35));
    _v.y = dy * inv * sp * 0.8 + rand(0.5, 3.5) + Math.max(-4, Math.min(8, vel.y * 0.2));
    const spin = p.rad > this.big ? 5 : 13;
    _n.set(rand(-spin, spin), rand(-spin, spin), rand(-spin, spin));
    // 히트스톱으로 멈춘 동안에도 깨진 게 보이게: 처음부터 살짝 밀리고 틀어져 있다
    const nudge = (0.03 + 0.12 * near) * rand(0.5, 1.3) * Math.sign(go);
    p.currP.addScaledVector(this.normal, h.push * nudge);
    p.currQ.premultiply(_q.setFromAxisAngle(_p.copy(_n).normalize(), rand(0.03, 0.12)));
    this.release(p, _v, _n);
  }

  private release(p: LoosePiece, v: THREE.Vector3, w: THREE.Vector3) {
    p.state = 'free';
    p.prevP.copy(p.currP);
    p.prevQ.copy(p.currQ);
    p.v.copy(v);
    p.w.copy(w);
    p.trail = p.rad > 0.25 && Math.random() < 0.35 ? 0 : -1;
    if (p.rad <= this.big) return;
    const b = this.phys.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(p.currP.x, p.currP.y, p.currP.z).setRotation(p.currQ).setLinvel(v.x, v.y, v.z).setAngvel(w).setLinearDamping(0.15).setAngularDamping(0.5),
    );
    const he = (p.z1 - p.z0) / 2;
    const hull = new Float32Array(p.pts.length * 6);
    p.pts.forEach(([x, y], k) => hull.set([x * 0.97, y * 0.97, he, x * 0.97, y * 0.97, -he], k * 6));
    const d = RAPIER.ColliderDesc.convexHull(hull) ?? RAPIER.ColliderDesc.ball(p.rad * 0.6);
    const c = this.phys.world.createCollider(d.setDensity(150).setFriction(0.9).setRestitution(0.15).setCollisionGroups(GHOST), b);
    this.phys.own(c, DEBRIS);
    p.body = b;
    p.ghost = 1.5;
  }

  private unbody(p: LoosePiece) {
    if (!p.body) return;
    this.phys.disown(p.body.collider(0));
    this.phys.world.removeRigidBody(p.body);
    p.body = null;
  }

  // ── 스텝 ───────────────────────────────────
  step(dt: number) {
    this.now += dt;
    if (!this.holes.length) return;
    const S = tuning.smoke;
    for (const p of this.pieces) {
      if (p.state === 'doomed') {
        p.wait -= dt;
        if (p.wait > 0) continue;
        // 받침을 잃고 떨어짐: 때린 쪽으로 살짝 기울며 툭
        const far = Math.max(0, p.rest.y - p.hole.py) / this.H;
        const g = p.hole.push * (p.blast ? rand(4, 11) * (1.1 - far) : rand(0.8, 2.4) * (1 + p.hole.power));
        _v.copy(this.normal).multiplyScalar(g).addScaledVector(this.tangent, p.blast ? rand(-2.5, 2.5) : rand(-0.6, 0.6));
        _v.y = p.blast ? rand(-1, 3.5) : rand(-0.5, 0.3);
        _n.crossVectors(UP, _p.copy(this.normal).multiplyScalar(Math.sign(g))).multiplyScalar(rand(1.5, 4) * (p.blast ? 1.8 : 1));
        this.release(p, _v, _n);
        continue;
      }
      if (p.state !== 'free') continue;
      p.prevP.copy(p.currP);
      p.prevQ.copy(p.currQ);
      if (p.resting) continue;
      if (p.body) this.stepBody(p, dt);
      else this.stepLight(p, dt);
      if (p.trail >= 0 && this.onTrail) {
        p.trail = Math.max(0, p.trail - dt);
        const v2 = p.v.lengthSq();
        if (p.trail === 0 && v2 > S.trailSpeed * S.trailSpeed) {
          p.trail = S.trailEvery;
          this.onTrail(p.currP, Math.sqrt(v2));
        }
      }
    }
    for (const h of [...this.holes]) this.stepHole(h, dt);
  }

  private stepBody(p: LoosePiece, dt: number) {
    const b = p.body!;
    const t = b.translation(), r = b.rotation(), v = b.linvel();
    p.currP.set(t.x, t.y, t.z);
    p.currQ.set(r.x, r.y, r.z, r.w);
    p.v.set(v.x, v.y, v.z);
    if (p.ghost > 0) {
      p.ghost -= dt;
      const off = Math.abs((t.x - this.base.x) * this.normal.x + (t.z - this.base.z) * this.normal.z);
      if (p.ghost <= 0 || off > this.T2 + p.rad + 0.05) {
        p.ghost = 0;
        b.collider(0).setCollisionGroups(GROUPS.debris);
      }
    }
    p.landCd -= dt;
    if (p.lastVy < -4 && v.y - p.lastVy > 3.5 && p.landCd <= 0) {
      p.landCd = 0.3;
      this.onLand?.(p.currP, -p.lastVy);
    }
    p.lastVy = v.y;
  }

  // 작은 조각: 중력으로 날다가 바닥에서 튀고, 가까운 면으로 눕는다
  private stepLight(p: LoosePiece, dt: number) {
    p.v.y -= GRAV * dt;
    p.currP.addScaledVector(p.v, dt);
    const w = p.w.length();
    if (w > 1e-3) p.currQ.premultiply(_q.setFromAxisAngle(_n.copy(p.w).divideScalar(w), w * dt)).normalize();
    if (p.landed && p.v.lengthSq() < 4) this.layFlat(p, dt);
    const low = this.lowest(p);
    if (p.currP.y + low >= 0) return;
    p.currP.y = -low;
    if (p.v.y >= 0) return;
    if (!p.landed && -p.v.y > 5 && Math.random() < 0.12) this.onLand?.(p.currP, -p.v.y * 0.6);
    p.landed = true;
    p.v.y = p.v.y < -1.6 ? -p.v.y * rand(0.2, 0.36) : 0;
    p.v.x *= 0.62;
    p.v.z *= 0.62;
    p.w.multiplyScalar(0.55);
    if (p.v.lengthSq() < 0.02 && this.layFlat(p, 0) > 0.999) p.resting = true;
  }

  // 아래로 가장 많이 향한 면을 바닥에 붙인다. 돌려주는 값 1 = 다 누웠다
  private layFlat(p: LoosePiece, dt: number) {
    let best = 2, face = 0;
    const deep = p.z1 - p.z0;
    const n = p.pts.length;
    const test = (x: number, y: number, z: number, wide: number) => {
      _v.set(x, y, z).applyQuaternion(p.currQ);
      if (_v.y - wide >= best - face) return;
      best = _v.y;
      face = wide;
      _n.copy(_v);
    };
    // 넓은 면일수록 쉽게 눕는다
    let cap = 0, big = 0;
    for (let k = 0; k < n; k++) {
      const A = p.pts[k], B = p.pts[(k + 1) % n];
      cap += (A[0] * B[1] - B[0] * A[1]) / 2;
      big = Math.max(big, Math.hypot(B[0] - A[0], B[1] - A[1]) * deep);
    }
    big = Math.max(big, cap);
    const flat = (0.7 * cap) / big;
    test(0, 0, 1, flat);
    test(0, 0, -1, flat);
    for (let k = 0; k < n; k++) {
      const A = p.pts[k], B = p.pts[(k + 1) % n];
      const l = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (l > 0.06) test((B[1] - A[1]) / l, -(B[0] - A[0]) / l, 0, (0.7 * l * deep) / big);
    }
    if (dt > 0) {
      _q.setFromUnitVectors(_n, DOWN);
      p.currQ.premultiply(_q2.identity().slerp(_q, 1 - Math.exp(-14 * dt))).normalize();
      p.w.multiplyScalar(Math.exp(-10 * dt));
    }
    return -best;
  }

  // 가장 낮은 꼭짓점 높이(중심 기준)
  private lowest(p: LoosePiece) {
    const q = p.currQ;
    const rx = 2 * (q.x * q.y + q.w * q.z), ry = 1 - 2 * (q.x * q.x + q.z * q.z), rz = 2 * (q.y * q.z - q.w * q.x);
    let low = 1e9;
    for (const [x, y] of p.pts) low = Math.min(low, x * rx + y * ry);
    return low - (Math.abs(rz) * (p.z1 - p.z0)) / 2;
  }

  private stepHole(h: Hole, dt: number) {
    if (h.back < 0) {
      if (this.now - h.at < tuning.walls.restoreTime || h.pieces.some((p) => p.state === 'doomed')) return;
      if (this.occupied(h)) {
        h.at += 0.5;
        return;
      }
      // 판정은 바로 단단하게, 조각은 아래부터 차례로 돌아온다
      h.back = 0;
      for (const c of h.cells) this.addPlate(c, h);
      h.pieces.sort((a, b) => a.rest.y - b.rest.y);
      h.pieces.forEach((p, i) => {
        this.unbody(p);
        p.state = 'return';
        p.fromP.copy(p.currP);
        p.fromQ.copy(p.currQ);
        p.delay = (i / h.pieces.length) * RETURN_SPREAD;
      });
      this.timeCracks(h);
      return;
    }
    h.back += dt;
    this.heal(h);
    let left = 0;
    for (const p of h.pieces) {
      if (p.state !== 'return') continue;
      if (h.back - p.delay < RETURN_DUR) {
        left++;
        continue;
      }
      p.state = 'home';
      this.onRestore?.(p.rest, this.normal, false);
    }
    if (left) return;
    const last = h.pieces[h.pieces.length - 1];
    this.finish(h);
    if (last) this.onRestore?.(last.rest, this.normal, true);
  }

  // 구멍 하나를 바로 다 메운다(그리기는 다음 build에서)
  private finish(h: Hole) {
    for (const p of h.pieces) {
      this.unbody(p);
      this.pieces.splice(this.pieces.indexOf(p), 1);
    }
    if (h.back < 0) for (const c of h.cells) this.addPlate(c);
    else for (const p of this.plates) if (p.fill === h) p.fill = null;
    // 덜 아문 금은 여기서 다 닫는다
    for (const p of this.plates) {
      for (const c of p.cracks) if (c.hole === h) p.draw[c.k] = p.poly.pts[c.k];
      p.cracks = p.cracks.filter((c) => c.hole !== h);
    }
    this.holes.splice(this.holes.indexOf(h), 1);
    this.dirty = true;
    if (!this.holes.length) this.whole(); // 구멍이 하나도 없으면 다시 판 한 장
  }

  // 돌아올 자리에 사람·허수아비가 있으면 기다린다
  private occupied(h: Hole) {
    let hit = false;
    for (const c of h.cells) {
      const [cu, cy] = centroid(c);
      const r = Math.max(...c.pts.map(([u, y]) => Math.hypot(u - cu, y - cy))) * 0.8;
      this.phys.world.intersectionsWithShape(this.world(cu, cy, 0, _p), this.quat, new RAPIER.Cuboid(r, r, this.T2), () => ((hit = true), false), undefined, OCCUPY);
      if (hit) return true;
    }
    return false;
  }

  // ── 질의 ───────────────────────────────────
  /** 벽 아래 u 자리가 멀쩡히 붙어 있나(모서리에 고인 피용) */
  footSolid(u: number) {
    if (!this.holes.length) return true;
    for (const p of this.plates) {
      if (p.fill) continue;
      const xs = p.poly.pts.filter((q) => q[1] < 0.01).map((q) => q[0]);
      if (xs.length > 1 && u >= Math.min(...xs) && u <= Math.max(...xs)) return true;
    }
    return false;
  }

  bloodHit(point: THREE.Vector3, normal: THREE.Vector3, vel: THREE.Vector3) {
    const s = normal.dot(this.normal);
    const face = s > 0.7 ? this.frame.front : s < -0.7 ? this.frame.back : null;
    if (!face) return null;
    const u = (point.x - this.base.x) * this.tangent.x + (point.z - this.base.z) * this.tangent.z + this.half;
    if (u < 0 || u > face.len || point.y < 0 || point.y > this.H) return null;
    return { face, u, y: point.y, du: vel.dot(this.tangent), dv: vel.y };
  }

  /** 치우거나 다시 세운다(멀쩡할 때만) */
  show(on: boolean) {
    this.body.setEnabled(on);
    for (const m of this.meshes) m.visible = on;
  }

  reset() {
    for (const p of this.pieces) this.unbody(p);
    this.pieces.length = 0;
    this.holes.length = 0;
    if (this.plates.length !== this.intact) this.whole();
    this.dirty = true;
  }

  // ── 그리기 ──────────────────────────────────
  private world(u: number, y: number, z: number, out: THREE.Vector3) {
    return out.copy(this.base).addScaledVector(this.tangent, u).addScaledVector(this.zAxis, z).setY(y);
  }

  private write(id: number, p: THREE.Vector3, q: THREE.Quaternion, w: number) {
    this.data.set([p.x, p.y, p.z, w, q.x, q.y, q.z, q.w], id * 8);
  }

  /** 판과 조각의 지오메트리를 다시 쓴다(깨질 때·메워질 때만) */
  private build(platesOnly = false): void {
    if (!platesOnly) this.dirty = false;
    this.healing = false;
    const A = this.arr;
    let v = 0, o = 0, x = 0;
    const base = this.base, tg = this.tangent, zx = this.zAxis, T2 = this.T2;
    const { front: fr, back, def } = this.frame;
    const su = PLANK_W / this.pw, sy = WALL_H / this.H; // 널빤지 무늬를 실제 널 폭·벽 높이에 맞춘다
    const pattern = this.wood ? SURF.wood : SURF.none;
    // zr = 붙어 있을 때의 깊이(옆면은 3mm 안쪽: 이웃 앞면과 같은 깊이로 만나면 그 줄이 비친다)
    const vert = (u: number, y: number, z: number, zr: number, cu: number, cy: number, cz: number, nx: number, ny: number, nz: number, c: THREE.Color, id: number, face: FaceRect | null) => {
      const k = v * 3;
      A.pos[k] = u - cu; A.pos[k + 1] = y - cy; A.pos[k + 2] = z - cz;
      A.rest[k] = base.x + tg.x * u + zx.x * zr; A.rest[k + 1] = y; A.rest[k + 2] = base.z + tg.z * u + zx.z * zr;
      A.nrm[k] = nx; A.nrm[k + 1] = ny; A.nrm[k + 2] = nz;
      A.col[k] = c.r; A.col[k + 1] = c.g; A.col[k + 2] = c.b;
      A.cid[v] = id;
      if (face) (A.bl[k] = (face.u + u + this.half) / this.sheet.w, A.bl[k + 1] = (face.v + y) / this.sheet.h);
      A.bl[k + 2] = face ? (def.shadow ? 2 : 1) : !def.shadow ? 0 : shell ? -1 : -2;
      A.sf[k] = (u + this.half) * su; A.sf[k + 1] = y * sy; A.sf[k + 2] = skinOn ? pattern : SURF.none;
      v++;
    };
    let skinOn = false;
    let shell = false; // 벽의 바깥 면인가(멀쩡할 때 그림자를 드리우는 면)
    const outer = (z: number) => Math.abs(Math.abs(z) - T2) < 1e-6;
    const prism = (id: number, pts: V2[], lab: number[], z0: number, z1: number, cu: number, cy: number, plate: Plate | null) => {
      const n = pts.length;
      if (v + n * 18 > A.cid.length || o + n * 2 > A.oc.length || x + n * 12 > this.oidx.length) return;
      const cz = (z0 + z1) / 2;
      const en: V2[] = pts.map((a, k) => {
        const b = pts[(k + 1) % n];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
      });
      const vn: V2[] = pts.map((_, k) => {
        const a = en[(k + n - 1) % n], b = en[k];
        const l = Math.hypot(a[0] + b[0], a[1] + b[1]) || 1;
        return [(a[0] + b[0]) / l, (a[1] + b[1]) / l];
      });
      // 앞뒤 면. 붙은 판끼리는 1.5mm 겹쳐 T자로 만나는 곳의 머리카락 같은 틈을 막는다(같은 면·같은 색이라 안 보인다)
      const g = plate ? 0.0015 : 0;
      const front: Poly = { pts: pts.map(([u, y], k) => [u + vn[k][0] * g, y + vn[k][1] * g]), lab };
      for (const z of [z1, z0]) {
        const s = z === z1 ? 1 : -1;
        const skin = outer(z);
        skinOn = shell = skin;
        const face = !skin ? null : s === this.inSign ? fr : back; // 겉면에만 피가 묻는다
        // 겉면은 띠 경계에서 색이 갈린다
        const parts: [Poly, THREE.Color][] = !skin ? [[front, this.cCore]] : this.wood ? [[front, this.tone(cu || centroid(front)[0])]] : [[clip(front, 0, -1, -BAND_H, 0), this.cWall], [clip(front, 0, 1, BAND_H, 0), this.cBand]];
        for (const [pl, c] of parts)
          for (let k = 1; k < pl.pts.length - 1; k++)
            for (const j of s > 0 ? [0, k, k + 1] : [0, k + 1, k]) vert(pl.pts[j][0], pl.pts[j][1], z, z, cu, cy, cz, 0, 0, s, c, id, face);
      }
      skinOn = false;
      const hi = outer(z1) ? z1 - 0.003 : z1, lo = outer(z0) ? z0 + 0.003 : z0;
      for (let k = 0; k < n; k++) {
        const a = pts[k], b = pts[(k + 1) % n];
        shell = lab[k] === L_TOP || lab[k] === L_END;
        const c = plate?.cracks.some((q) => q.e === k) ? this.cCrack : lab[k] === L_TOP || lab[k] === L_SEAM ? this.tone(cu || pts[0][0]) : this.cCore;
        const side = (q: V2, top: boolean) => vert(q[0], q[1], top ? z1 : z0, top ? hi : lo, cu, cy, cz, en[k][0], en[k][1], 0, c, id, null);
        side(a, true); side(a, false); side(b, false);
        side(a, true); side(b, false); side(b, true);
      }
      const ob = o;
      const L = Math.hypot(1.4, 1);
      for (const z of [z1, z0])
        for (let k = 0; k < n; k++) {
          const i = o * 3;
          A.op[i] = pts[k][0] - cu; A.op[i + 1] = pts[k][1] - cy; A.op[i + 2] = z - cz;
          A.on[i] = (vn[k][0] * 1.4) / L; A.on[i + 1] = (vn[k][1] * 1.4) / L; A.on[i + 2] = (z === z1 ? 1 : -1) / L;
          A.oc[o++] = id;
        }
      const tri = (a: number, b: number, c: number) => {
        this.oidx[x++] = ob + a; this.oidx[x++] = ob + b; this.oidx[x++] = ob + c;
      };
      for (let k = 1; k < n - 1; k++) {
        tri(0, k, k + 1);
        tri(n, n + k + 1, n + k);
      }
      for (let k = 0; k < n; k++) {
        const k2 = (k + 1) % n;
        tri(k, n + k, n + k2);
        tri(k, n + k2, k2);
      }
    };
    const solid = this.plates.filter((p) => !p.fill);
    if (!platesOnly) {
      this.nPlates = solid.length;
      this.shown = this.pieces.slice(0, MAX_PIECES - solid.length);
    }
    solid.forEach((p, i) => {
      prism(i, p.draw, p.poly.lab, -T2, T2, 0, 0, p);
      this.write(i, this.world(0, 0, 0, _p), this.quat, -1);
    });
    if (platesOnly) {
      // 띠 경계를 넘어 꼭짓점 수가 바뀌었으면 처음부터 다시 쓴다
      if (v !== this.plateV[0] || o !== this.plateV[1] || x !== this.plateV[2]) return this.build();
    } else this.plateV = [v, o, x];
    if (!platesOnly) this.shown.forEach((p, i) => {
      const [cu, cy] = centroid(p.poly);
      prism(this.nPlates + i, p.poly.pts, p.poly.lab, p.z0, p.z1, cu, cy, null);
    });
    const send = (a: THREE.BufferAttribute, n: number) => {
      a.clearUpdateRanges();
      a.addUpdateRange(0, n);
      a.needsUpdate = true;
    };
    for (const k in this.geo.attributes) send(this.geo.attributes[k] as THREE.BufferAttribute, v * this.geo.attributes[k].itemSize);
    for (const k in this.ogeo.attributes) send(this.ogeo.attributes[k] as THREE.BufferAttribute, o * this.ogeo.attributes[k].itemSize);
    send(this.ogeo.index!, x);
    if (platesOnly) return;
    this.geo.setDrawRange(0, v);
    this.ogeo.setDrawRange(0, x);
    this.tex.needsUpdate = true;
  }

  render(alpha: number) {
    if (this.dirty) this.build();
    else if (this.healing) this.build(true);
    if (!this.shown.length) return;
    this.shown.forEach((p, i) => {
      const id = this.nPlates + i;
      if (p.state === 'home') this.write(id, p.rest, this.quat, -1);
      else if (p.state === 'doomed') {
        // 곧 떨어질 조각은 덜덜
        const s = p.wait < 0.15 ? 0.012 : 0;
        _p.copy(p.rest).addScaledVector(this.tangent, rand(-s, s));
        _p.y += rand(-s, s);
        this.write(id, _p, this.quat, s ? -0.9999 : -1);
      } else if (p.state === 'return') {
        const t = Math.min(1, Math.max(0, (p.hole.back - p.delay) / RETURN_DUR));
        const e = t * t * (3 - 2 * t);
        _p.lerpVectors(p.fromP, p.rest, e);
        _p.y += Math.sin(Math.PI * e) * 1.3;
        this.write(id, _p, _q.slerpQuaternions(p.fromQ, this.quat, e), _p.distanceToSquared(p.rest) < 0.36 ? NO_SHADOW : 1);
      } else {
        _p.lerpVectors(p.prevP, p.currP, alpha);
        this.write(id, _p, _q.slerpQuaternions(p.prevQ, p.currQ, alpha), _p.distanceToSquared(p.rest) < 0.36 ? NO_SHADOW : 1);
      }
    });
    this.tex.needsUpdate = true;
  }
}

// ── 평면 도형 ─────────────────────────────────
// 둘레 중 다른 판·바닥·기둥과 맞닿은 비율
function held(c: Poly, every: { p: Poly; b: Box }[]) {
  const b = bounds(c), e = 0.012;
  const all = every.filter((o) => o.p !== c && o.b[0] < b[1] + e && o.b[1] > b[0] - e && o.b[2] < b[3] + e && o.b[3] > b[2] - e);
  let sum = 0, on = 0;
  const n = c.pts.length;
  for (let k = 0; k < n; k++) {
    const a = c.pts[k], d = c.pts[(k + 1) % n];
    const l = Math.hypot(d[0] - a[0], d[1] - a[1]);
    if (c.lab[k] === L_TOP) continue;
    sum += l;
    const x = (a[0] + d[0]) / 2, y = (a[1] + d[1]) / 2;
    if (c.lab[k] === L_FLOOR || c.lab[k] === L_END) on += l * 2; // 바닥에 선 조각은 잘 버틴다
    else if (all.some((o) => inside(o.p, x, y, e))) on += l;
  }
  return on / (sum || 1);
}

// 아주 짧은 변을 없앤다(한 점에 겹친 꼭짓점이 있으면 법선이 튄다)
function tidy(p: Poly): Poly {
  const pts: V2[] = [], lab: number[] = [];
  const n = p.pts.length;
  for (let k = 0; k < n; k++) {
    const a = p.pts[k], b = p.pts[(k + 1) % n];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-5) continue;
    pts.push(a);
    lab.push(p.lab[k]);
  }
  return { pts, lab };
}

function bounds(p: Poly): Box {
  let a = 1e9, b = -1e9, c = 1e9, d = -1e9;
  for (const [x, y] of p.pts) {
    if (x < a) a = x;
    if (x > b) b = x;
    if (y < c) c = y;
    if (y > d) d = y;
  }
  return [a, b, c, d];
}

// 원(과 그 위쪽 기둥)에 걸치나
function touches(p: Poly, x: number, y: number, r: number, above: number) {
  if (inside(p, x, y, 0)) return true;
  const n = p.pts.length;
  for (let k = 0; k < n; k++) {
    const a = p.pts[k], b = p.pts[(k + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y) < r) return true;
  }
  return above > 0 && overlapsRect(p, x - above, x + above, y, 99);
}

function segDist(x: number, y: number, { a, b }: Flat) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t);
}

// 점이 다각형 안(또는 e만큼 바로 옆)인가
function inside(p: Poly, x: number, y: number, e: number) {
  const n = p.pts.length;
  for (let k = 0; k < n; k++) {
    const a = p.pts[k], b = p.pts[(k + 1) % n];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    if (((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / l < -e) return false;
  }
  return true;
}

function overlapsRect(p: Poly, x0: number, x1: number, y0: number, y1: number) {
  let c = clip(p, 1, 0, x1, 0);
  for (const [nx, ny, d] of [[-1, 0, -x0], [0, 1, y1], [0, -1, -y0]] as const) {
    if (c.pts.length < 3) return false;
    c = clip(c, nx, ny, d, 0);
  }
  return c.pts.length >= 3 && Math.abs(centroid(c)[2]) > 0.002;
}

// a의 변이 b와 맞닿나(변 위 점 몇 개가 b 안이거나 바로 옆)
function adjacent(a: Poly, b: Poly, e: number) {
  const n = a.pts.length;
  for (let k = 0; k < n; k++) {
    const p = a.pts[k], q = a.pts[(k + 1) % n];
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.06) continue;
    for (const t of [0.2, 0.5, 0.8]) if (inside(b, p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, e)) return true;
  }
  return false;
}
