import * as THREE from 'three';
import { RAPIER, GROUPS, type Physics } from '../physics/world';

// 길 찾기: 바닥을 칸으로 나누고 플레이어까지 걸어갈 거리를 칸마다 적어 둔다. 고블린은 거리가 줄어드는 쪽으로 걷는다.
// 지도 하나를 모두가 같이 쓰므로 마릿수가 늘어도 값이 거의 같다.
// 막힌 칸은 물리 질의로 매 스텝 조금씩 돌아가며 다시 잰다 → 벽에 구멍이 나면 그리로 오고, 메워지면 다시 돌아간다.

const CELL = 0.5; // 칸 크기(m)
const PER_STEP = 120; // 한 스텝에 다시 재는 칸 수(마당 전체 3600칸이면 0.5초에 한 바퀴)
const EVERY = 0.15; // 거리 지도를 다시 만드는 간격(초)
const BLOCK = 255;
const PROP = 5; // 상자·의자가 있는 칸은 이만큼 돌아갈 값어치로 친다(밀거나 부술 수 있으니 막지는 않는다)
const FAR = 1e9;
const SIDES = [[1, 0, 10], [-1, 0, 10], [0, 1, 10], [0, -1, 10], [1, 1, 14], [1, -1, 14], [-1, 1, 14], [-1, -1, 14]] as const;

export class Nav {
  private n: number;
  private cost: Uint8Array;
  private dist: Int32Array; // 플레이어까지(한 칸 = 10)
  private queue: Int32Array;
  private queued: Uint8Array;
  private near: Uint8Array; // 벽 옆 칸이면 2
  private scan = 0;
  private cold = true;
  private t = 0;
  private shape: RAPIER.Cylinder; // 칸이 막혔나 볼 때
  private body: RAPIER.Cylinder; // 곧장 갈 수 있나 쓸어 볼 때
  private wide: RAPIER.Cylinder; // 둘레 벽면을 찾을 때
  private faces = Array.from({ length: 6 }, () => ({ x: 0, z: 0, d: 0 }));
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  private at = { x: 0, y: 0.68, z: 0 };
  private rot = { x: 0, y: 0, z: 0, w: 1 };

  /** half = 싸우는 자리의 반폭, radius = 걷는 몸의 반지름 */
  constructor(private phys: Physics, private half: number, radius: number) {
    this.n = Math.ceil((half * 2) / CELL);
    const N = this.n * this.n;
    this.cost = new Uint8Array(N);
    this.dist = new Int32Array(N).fill(FAR);
    this.queue = new Int32Array(N);
    this.queued = new Uint8Array(N);
    this.near = new Uint8Array(N);
    this.shape = new RAPIER.Cylinder(0.5, radius + 0.04); // 바닥에서 18cm 위부터 본다
    // 몸보다 살짝 가늘게도 쓸어 본다: 벽에 붙어 서 있으면 굵은 쪽은 처음부터 겹쳐 있어 그 벽을 못 본다
    this.body = new RAPIER.Cylinder(0.5, radius - 0.02);
    this.wide = new RAPIER.Cylinder(0.5, radius + 0.25);
  }

  /** 방이 바뀜: 다음 스텝에 전부 다시 잰다 */
  reset() {
    this.cold = true;
  }

  step(dt: number, goal: THREE.Vector3) {
    const N = this.cost.length;
    for (let k = this.cold ? N : PER_STEP; k > 0; k--) {
      this.probe(this.scan);
      this.scan = (this.scan + 1) % N;
    }
    this.t -= dt;
    if (this.t > 0 && !this.cold) return;
    this.cold = false;
    this.t = EVERY;
    this.flood(goal);
  }

  /**
   * from에서 목표로 걸어갈 방향을 out에 담는다.
   * 'direct' = 사이에 막는 것이 없어 곧장 가면 됨(out은 그대로), 'path' = out 쪽으로 돌아가기, null = 길이 없음
   */
  toward(from: THREE.Vector3, goal: THREE.Vector3, out: THREE.Vector3): 'direct' | 'path' | null {
    if (this.open(from.x, from.z, goal.x, goal.z, 0.7)) return 'direct';
    // 서 있는 칸이 막힌 칸(벽에 붙어 있음)이면 바로 옆의 열린 칸부터
    let i = this.index(from.x, from.z);
    if (i < 0 || this.dist[i] >= FAR) {
      let best = FAR;
      i = -1;
      this.around(from, 2, (c, d) => {
        const v = this.dist[c] + d * 20;
        if (v < best && this.sees(from, c)) ((best = v), (i = c));
      });
      if (i < 0) return null;
    }
    // 거리가 줄어드는 쪽으로 몇 칸 따라가 보고, 곧장 갈 수 있는 가장 먼 칸을 향한다(칸마다 꺾지 않게)
    let aim = i;
    for (let k = 0; k < 10; k++) {
      const j = this.down(i);
      if (j < 0) break;
      i = j;
      if (k > 0 && !this.open(from.x, from.z, this.x(i), this.z(i))) break;
      aim = i;
    }
    out.set(this.x(aim) - from.x, 0, this.z(aim) - from.z);
    const l = out.length();
    if (l < 1e-3) return null;
    out.divideScalar(l);
    return 'path';
  }

  /**
   * 몸 둘레 벽면을 재서 w(걸을 쪽)를 벽을 파고들지 않고 면을 따라 흐르게 고친다. 길이는 그대로.
   * 가운데에서 쏜 선 하나로는 벽보다 몇 cm 튀어나온 문틀·모서리 기둥을 못 보고 그 턱에 걸린다.
   */
  slide(p: THREE.Vector3, w: THREE.Vector3) {
    const l = w.length();
    if (l < 1e-3) return;
    this.at.x = p.x;
    this.at.z = p.z;
    let m = 0;
    this.phys.world.intersectionsWithShape(this.at, this.rot, this.wide, (c) => {
      const h = c.contactShape(this.body, this.at, this.rot, 0.3);
      if (!h || Math.abs(h.normal1.y) > 0.5 || m >= this.faces.length) return true;
      const f = this.faces[m++];
      f.x = h.normal1.x;
      f.z = h.normal1.z;
      f.d = h.distance;
      return true;
    }, undefined, GROUPS.wallsOnly);
    for (let pass = 0; pass < 2; pass++)
      for (let i = 0; i < m; i++) {
        const f = this.faces[i];
        // 닿을 듯하면 살짝 떨어지고, 조금 떨어져 있으면 파고드는 만큼만 덜어 낸다
        const least = l * Math.max(-1, 0.25 - f.d * 4);
        const k = w.x * f.x + w.z * f.z;
        if (k >= least) continue;
        w.x += f.x * (least - k);
        w.z += f.z * (least - k);
      }
    if (m && w.lengthSq() > 1e-6) w.setLength(l);
  }

  // ── 칸 ─────────────────────────────────────
  private x(i: number) {
    return ((i % this.n) + 0.5) * CELL - this.half;
  }
  private z(i: number) {
    return (Math.floor(i / this.n) + 0.5) * CELL - this.half;
  }
  private index(x: number, z: number) {
    const a = Math.floor((x + this.half) / CELL), b = Math.floor((z + this.half) / CELL);
    return a < 0 || b < 0 || a >= this.n || b >= this.n ? -1 : b * this.n + a;
  }

  private probe(i: number) {
    const w = this.phys.world;
    this.at.x = this.x(i);
    this.at.z = this.z(i);
    this.cost[i] = w.intersectionWithShape(this.at, this.rot, this.shape, undefined, GROUPS.wallsOnly) ? BLOCK
      : w.intersectionWithShape(this.at, this.rot, this.shape, undefined, GROUPS.obstacles) ? PROP : 1;
  }

  // 둘레 r칸 안의 열린 칸마다 f(칸, 거리 m)
  private around(p: THREE.Vector3, r: number, f: (c: number, d: number) => void) {
    for (let a = -r; a <= r; a++)
      for (let b = -r; b <= r; b++) {
        const c = this.index(p.x + a * CELL, p.z + b * CELL);
        if (c >= 0 && this.cost[c] !== BLOCK) f(c, Math.hypot(this.x(c) - p.x, this.z(c) - p.z));
      }
  }

  // 벽 너머가 아닌가
  private sees(p: THREE.Vector3, c: number) {
    const dx = this.x(c) - p.x, dz = this.z(c) - p.z, l = Math.hypot(dx, dz);
    if (l < 1e-3) return true;
    const r = this.ray;
    r.origin = { x: p.x, y: 0.6, z: p.z };
    r.dir = { x: dx / l, y: 0, z: dz / l };
    return !this.phys.world.castRay(r, l, true, undefined, GROUPS.wallsOnly);
  }

  // 두 점 사이를 몸이 곧장 지나갈 수 있나(몸 두께로 쓸어 본다). tail = 끝에서 빼 줄 거리(플레이어가 벽에 붙어 있을 때)
  private open(x0: number, z0: number, x1: number, z1: number, tail = 0) {
    const l = Math.hypot(x1 - x0, z1 - z0);
    if (l < 1e-3) return true;
    const w = this.phys.world;
    const dir = { x: (x1 - x0) / l, y: 0, z: (z1 - z0) / l };
    this.at.x = x0;
    this.at.z = z0;
    if (l > tail)
      for (const s of [this.body, this.shape])
        if (w.castShape(this.at, this.rot, dir, s, 0, l - tail, false, undefined, GROUPS.wallsOnly)) return false;
    if (!tail) return true;
    const r = this.ray;
    r.origin = { x: x0, y: 0.6, z: z0 };
    r.dir = dir;
    return !w.castRay(r, l, true, undefined, GROUPS.wallsOnly);
  }

  // 이웃 칸으로 갈 수 있나(대각선은 양옆이 다 열려 있어야 모서리에 안 걸린다)
  private pass(i: number, a: number, b: number) {
    const x = i % this.n, z = Math.floor(i / this.n);
    if (x + a < 0 || z + b < 0 || x + a >= this.n || z + b >= this.n) return -1;
    const j = i + a + b * this.n;
    if (this.cost[j] === BLOCK) return -1;
    if (a && b && (this.cost[i + a] === BLOCK || this.cost[i + b * this.n] === BLOCK)) return -1;
    return j;
  }

  private down(i: number) {
    let best = this.dist[i], to = -1;
    for (const [a, b] of SIDES) {
      const j = this.pass(i, a, b);
      if (j >= 0 && this.dist[j] < best) ((best = this.dist[j]), (to = j));
    }
    return to;
  }

  // 플레이어 둘레의 열린 칸에서 시작해 거리를 퍼뜨린다
  private flood(goal: THREE.Vector3) {
    const { dist, queue, queued, cost, near } = this;
    const N = dist.length;
    dist.fill(FAR);
    let head = 0, count = 0;
    const push = (i: number, d: number) => {
      dist[i] = d;
      if (queued[i]) return;
      queued[i] = 1;
      queue[(head + count++) % N] = i;
    };
    // 벽 바로 옆 칸은 값을 두 배로: 모서리를 바짝 돌다 걸리지 않게 한 칸 떨어져 걷는다
    const n = this.n;
    for (let i = 0; i < N; i++) near[i] = cost[i - 1] === BLOCK || cost[i + 1] === BLOCK || cost[i - n] === BLOCK || cost[i + n] === BLOCK ? 2 : 1;
    this.around(goal, 3, (c, d) => {
      if (d < 1.5 && this.sees(goal, c)) push(c, Math.round(d * 20));
    });
    while (count > 0) {
      const i = queue[head];
      head = (head + 1) % N;
      count--;
      queued[i] = 0;
      for (const [a, b, w] of SIDES) {
        const j = this.pass(i, a, b);
        if (j < 0) continue;
        const d = dist[i] + w * cost[j] * near[j];
        if (d < dist[j]) push(j, d);
      }
    }
  }
}
