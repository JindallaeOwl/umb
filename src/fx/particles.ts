import * as THREE from 'three';
import { puffyStar } from '../render/shapes';
import { toonMat, regOutline } from '../render/toon';
import { rand } from '../core/pool';
import { smokeGeometry, smokeMaterial, syncSmokeUniforms } from './smoke';
import { PAL } from '../render/palette';
import { tuning } from '../debug/tuning';

export type ParticleKind = 'tooth' | 'spit' | 'blood' | 'smoke' | 'chip' | 'star' | 'rubble' | 'grit';

interface KindDef {
  geo: THREE.BufferGeometry;
  color: number;
  max: number;
  gravity: number;
  drag: number;
  bounce: number; // <0 이면 바닥에 닿을 때 사라짐
  grow: number; // 수명 동안 크기 변화
  spin?: number; // 회전 속도 배율 (기본 1)
  smoke?: boolean; // 카툰 연기: 뿅 부풀고 침식 디졸브로 사라짐
  trail?: boolean; // 빠르게 날 때 연기 꼬리를 남긴다
  drop?: { emissive: number; outline: number; stretch: number }; // 물방울: 날아가는 방향으로 늘어나고 외곽선·반짝이
  vary?: number; // 조각마다 가로·세로·두께 비율을 ±이만큼 다르게(한 모양으로 납작·길쭉·뭉툭한 돌덩이)
  tint?: [number, number]; // 조각마다 밝기를 이 범위에서 다르게
  floorR?: number; // 모양 반지름: 바닥에 이만큼 띄워 반쯤 파묻히지 않게
  fadeOut?: number; // 마지막 이 초 동안 부드럽게 오므라들어 사라진다(뚝 꺼지지 않게)
}

// ── 돌덩이 ─────────────────────────────────
// 다면체의 꼭짓점을 제각각 안팎으로 밀어 깎인 돌처럼. 면마다 평평한 법선(툰 명암이 면 단위로 갈린다).
// 같은 자리 꼭짓점은 같은 만큼 밀어야 면이 갈라지지 않는다
function rockGeometry(r: number, base: 'dodeca' | 'octa', seed: number): THREE.BufferGeometry {
  const g = base === 'dodeca' ? new THREE.DodecahedronGeometry(1, 0) : new THREE.OctahedronGeometry(1, 0);
  const pos = g.getAttribute('position');
  const jit = new Map<string, number>();
  let st = seed;
  const R = () => (st = (st * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
    let j = jit.get(key);
    if (j === undefined) {
      j = 0.72 + R() * 0.45;
      jit.set(key, j);
    }
    pos.setXYZ(i, x * j * r, y * j * r, z * j * r);
  }
  g.computeVertexNormals();
  return g;
}

// ── 카툰 물방울 ─────────────────────────────
// 앞(+y)은 동그랗고 뒤로 뾰족하게 빠지는 눈물방울. 날아가는 방향으로 돌려 세우고 빠를수록 길게 늘인다
function dropGeometry(r: number): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  const TAIL = 7, HEAD = 6;
  for (let i = 0; i < TAIL; i++) {
    const u = 1 - i / TAIL; // 꼬리 끝(1) → 몸통(0)
    pts.push(new THREE.Vector2(r * Math.pow(Math.cos((u * Math.PI) / 2), 1.3), -u * 1.9 * r));
  }
  for (let i = 0; i <= HEAD; i++) {
    const a = (i / HEAD) * (Math.PI / 2);
    pts.push(new THREE.Vector2(Math.max(r * Math.cos(a), 1e-4), r * Math.sin(a)));
  }
  return new THREE.LatheGeometry(pts, 10);
}

// 툰 명암 + 왼쪽 위에 또렷한 흰 반짝이 하나(화면 기준이라 어느 각도에서 봐도 같은 자리)
function dropMat(color: number, emissive: number): THREE.MeshToonMaterial {
  const m = toonMat(color).clone();
  m.emissive.setHex(emissive);
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <opaque_fragment>',
      `{
        float hl = dot(normal, normalize(vec3(-0.45, 0.6, 0.66)));
        outgoingLight = mix(outgoingLight, vec3(1.0), smoothstep(0.86, 0.88, hl));
      }
      #include <opaque_fragment>`,
    );
  };
  m.customProgramCacheKey = () => 'drop';
  return m;
}

// 물방울 외곽선: 방울 크기에 맞춰 같이 줄고 늘어나도록 인스턴스 행렬 전에 부풀린다
function dropOutlineMat(thick: number): THREE.ShaderMaterial {
  return regOutline(new THREE.ShaderMaterial({
    uniforms: { thick: { value: thick } },
    vertexShader: /* glsl */ `
      uniform float thick;
      void main() {
        vec4 p = instanceMatrix * vec4(position + normal * thick, 1.0);
        gl_Position = projectionMatrix * modelViewMatrix * p;
      }
    `,
    fragmentShader: /* glsl */ `void main() { gl_FragColor = vec4(0.082, 0.082, 0.102, 1.0); }`,
    side: THREE.BackSide,
  }));
}

const DEFS: Record<ParticleKind, KindDef> = {
  tooth: { geo: new THREE.BoxGeometry(0.05, 0.065, 0.04), color: 0xfffbef, max: 60, gravity: 18, drag: 0.5, bounce: 0.45, grow: 0 },
  spit: { geo: dropGeometry(0.02), color: 0xd4f0ff, max: 160, gravity: 14, drag: 1.4, bounce: -1, grow: -0.45, drop: { emissive: 0x2c4a60, outline: 0.0055, stretch: 0.22 } },
  blood: { geo: dropGeometry(0.019), color: 0xd8262e, max: 160, gravity: 16, drag: 0.8, bounce: -1, grow: -0.2, drop: { emissive: 0x3a0508, outline: 0.0055, stretch: 0.2 } },
  smoke: { geo: smokeGeometry(), color: 0xf3ead8, max: 256, gravity: -0.6, drag: 3.5, bounce: 0.1, grow: 0.5, spin: 0.12, smoke: true },
  chip: { geo: new THREE.BoxGeometry(0.09, 0.03, 0.05), color: PAL.crate, max: 140, gravity: 18, drag: 0.6, bounce: 0.3, grow: 0, tint: [0.85, 1.1] },
  rubble: { geo: rockGeometry(0.11, 'dodeca', 11), color: PAL.wall, max: 140, gravity: 18, drag: 0.4, bounce: 0.25, grow: 0, trail: true, vary: 0.45, tint: [0.78, 1.1], floorR: 0.11, fadeOut: 0.6 },
  // 아주 작은 부스러기(3~6cm): 돌 조각 사이 크기를 메운다. 꼬리 없음
  grit: { geo: rockGeometry(0.035, 'octa', 5), color: PAL.grit, max: 300, gravity: 20, drag: 0.5, bounce: 0.3, grow: 0, vary: 0.45, tint: [0.7, 1.15], floorR: 0.035, fadeOut: 0.9 },
  star: { geo: puffyStar(0.065), color: 0xffe14d, max: 40, gravity: 0, drag: 2.5, bounce: 0, grow: -1 },
};

// 파티클 하나에만 따로 주는 값. 호출하는 쪽이 객체 하나를 돌려 쓴다(매번 새로 만들지 않음)
export interface SpawnOpts {
  pop?: number; // 부푸는 데 걸리는 비율(수명 대비). 없으면 tuning.smoke.popTime
  drag?: number; // 감속. 없으면 종류 기본값
  curlAxis?: THREE.Vector3; // 이 축으로 속도 방향을 돌린다(말려 들어가는 소용돌이)
  curlRate?: number; // 초당 회전(라디안)
  bright?: number; // 밝기 배율 (1 = 기본색)
  low?: boolean; // 낮은 우선순위(꼬리 등): 자리가 모자라면 먼저 밀려난다
}

const NO_HUE = [1, 1, 1] as const;
const _white = new THREE.Color(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);

class Group {
  readonly mesh: THREE.InstancedMesh;
  private pos: Float32Array;
  private vel: Float32Array;
  private rot: Float32Array;
  private spin: Float32Array;
  private life: Float32Array;
  private tag: Int32Array;
  private maxLife: Float32Array;
  private size: Float32Array;
  private popT: Float32Array;
  private dragK: Float32Array;
  private trailT: Float32Array; // <0 이면 꼬리 없음
  /** 다음에 뿌리는 것에 연기 꼬리를 달까(burst가 정한다) */
  trailNext = true;
  /** 다음에 낳는 입자에 붙일 꼬리표(피: 피를 흘린 인형 비트) */
  tagNext = 0;
  hueNext: readonly [number, number, number] = NO_HUE; // 새로 나는 조각의 색(기본 색에 곱함)
  private hue: Float32Array;
  private curl: Float32Array; // 축 xyz + 속도
  private v0: Float32Array; // 처음 속력 (소용돌이는 빠를 때만 돈다)
  private low: Uint8Array;
  private bright: Float32Array; // 조각마다 밝기
  private seed: Float32Array; // 연기 노이즈 씨앗
  private aspect: Float32Array | null = null;
  live = 0; // 지금 살아 있는 개수
  private dis: THREE.InstancedBufferAttribute | null = null;
  private seedAt: THREE.InstancedBufferAttribute | null = null;
  private next = 0;
  private alive = 0;
  private high = 0; // 살아 있는 것 중 가장 큰 번호 + 1 (훑는 범위. 그리는 건 살아 있는 것만 앞으로 모아서)
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();
  private c = new THREE.Color();
  private dv = new THREE.Vector3();
  private outline: THREE.InstancedMesh | null = null;
  onTrail?: (p: THREE.Vector3, speed: number) => void;
  /** 이번 걸음에 무언가(벽 등)에 닿았나: true면 그 자리에 자국을 남기고 사라진다 */
  /** age = 태어난 뒤 지난 시간(초), tag = 낳을 때 붙인 꼬리표 */
  onHit?: (p: THREE.Vector3, vel: THREE.Vector3, dt: number, size: number, age: number, tag: number) => boolean;

  constructor(
    scene: THREE.Scene,
    readonly def: KindDef,
    private onLand?: (p: THREE.Vector3, vel: THREE.Vector3, size: number) => void,
  ) {
    const n = def.max;
    this.bright = new Float32Array(n).fill(1);
    this.seed = new Float32Array(n);
    const mat = def.smoke ? smokeMaterial(def.color) : def.drop ? dropMat(def.color, def.drop.emissive) : toonMat(def.color);
    this.mesh = new THREE.InstancedMesh(def.geo, mat, n);
    if (def.drop) {
      const o = new THREE.InstancedMesh(def.geo, dropOutlineMat(def.drop.outline), n);
      o.instanceMatrix = this.mesh.instanceMatrix; // 행렬 버퍼를 같이 쓴다
      o.frustumCulled = false;
      o.count = 0;
      this.mesh.add(o);
      this.outline = o;
    }
    if (def.smoke) {
      this.dis = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
      this.dis.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < n; i++) this.seed[i] = Math.random() * 10;
      this.seedAt = new THREE.InstancedBufferAttribute(this.seed.slice(), 1);
      this.seedAt.setUsage(THREE.DynamicDrawUsage);
      def.geo.setAttribute('aDis', this.dis);
      def.geo.setAttribute('aSeed', this.seedAt);
      for (let i = 0; i < n; i++) this.mesh.setColorAt(i, _white);
      this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    }
    if (def.tint) {
      for (let i = 0; i < n; i++) this.mesh.setColorAt(i, _white);
      this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    }
    if (def.vary) this.aspect = new Float32Array(n * 3).fill(1);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pos = new Float32Array(n * 3);
    this.trailT = new Float32Array(n);
    this.vel = new Float32Array(n * 3);
    this.rot = new Float32Array(n * 3);
    this.spin = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    this.tag = new Int32Array(n);
    this.hue = new Float32Array(n * 3).fill(1);
    this.maxLife = new Float32Array(n);
    this.size = new Float32Array(n);
    this.popT = new Float32Array(n);
    this.dragK = new Float32Array(n);
    this.curl = new Float32Array(n * 4);
    this.v0 = new Float32Array(n);
    this.low = new Uint8Array(n);
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < n; i++) this.mesh.setMatrixAt(i, this.m);
    this.mesh.count = 0;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  // 빈 자리부터 쓴다. 다 차 있으면 낮은 우선순위(꼬리)부터, 그것도 없으면 다음 차례를 덮어쓴다
  private take(): number {
    const n = this.def.max;
    for (let k = 0; k < n; k++) {
      const i = (this.next + k) % n;
      if (this.life[i] <= 0) {
        this.next = (i + 1) % n;
        return i;
      }
    }
    for (let k = 0; k < n; k++) {
      const i = (this.next + k) % n;
      if (this.low[i]) {
        this.next = (i + 1) % n;
        return i;
      }
    }
    const i = this.next;
    this.next = (i + 1) % n;
    return i;
  }

  spawn(p: THREE.Vector3, v: THREE.Vector3, life: number, size = 1, o?: SpawnOpts) {
    const i = this.take();
    const k = i * 3;
    this.pos[k] = p.x;
    this.pos[k + 1] = p.y;
    this.pos[k + 2] = p.z;
    this.vel[k] = v.x;
    this.vel[k + 1] = v.y;
    this.vel[k + 2] = v.z;
    this.rot[k] = rand(0, 6);
    this.rot[k + 1] = rand(0, 6);
    this.rot[k + 2] = rand(0, 6);
    const sp = 15 * (this.def.spin ?? 1);
    this.spin[k] = rand(-sp, sp);
    this.spin[k + 1] = rand(-sp, sp);
    this.spin[k + 2] = rand(-sp, sp);
    this.life[i] = life;
    this.maxLife[i] = life;
    this.size[i] = size;
    this.popT[i] = o?.pop ?? -1;
    this.dragK[i] = o?.drag ?? this.def.drag;
    const ax = o?.curlAxis;
    this.curl[i * 4 + 3] = ax ? (o!.curlRate ?? 0) : 0;
    if (ax) {
      this.curl[i * 4] = ax.x;
      this.curl[i * 4 + 1] = ax.y;
      this.curl[i * 4 + 2] = ax.z;
    }
    this.v0[i] = Math.max(0.01, v.length());
    this.trailT[i] = this.trailNext ? 0 : -1;
    this.tag[i] = this.tagNext;
    this.low[i] = o?.low ? 1 : 0;
    if (this.aspect) {
      const v = this.def.vary!;
      this.aspect[k] = 1 + rand(-v, v);
      this.aspect[k + 1] = 1 + rand(-v, v);
      this.aspect[k + 2] = 1 + rand(-v, v);
    }
    if (this.mesh.instanceColor) {
      const t = this.def.tint;
      this.hue.set(this.hueNext, k);
      this.bright[i] = o?.bright ?? (t ? rand(t[0], t[1]) : 1);
    }
    if (i + 1 > this.high) this.high = i + 1;
    this.alive = 1;
    this.live++;
    this.mesh.visible = true;
  }

  update(dt: number) {
    if (this.alive === 0) return;
    const d = this.def;
    let high = 0;
    let live = 0;
    const baseDrag = Math.exp(-d.drag * dt);
    const S = tuning.smoke;
    for (let i = 0; i < this.high; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = i * 3;
      if (this.life[i] <= 0) {
        continue;
      }
      const drag = this.dragK[i] === d.drag ? baseDrag : Math.exp(-this.dragK[i] * dt);
      this.vel[k + 1] -= d.gravity * dt;
      this.vel[k] *= drag;
      this.vel[k + 1] *= drag;
      this.vel[k + 2] *= drag;
      // 소용돌이: 속도 방향을 축 둘레로 돌린다(로드리게스 회전)
      const cr = this.curl[i * 4 + 3];
      if (cr !== 0 && dt > 0) {
        const ax = this.curl[i * 4], ay = this.curl[i * 4 + 1], az = this.curl[i * 4 + 2];
        const vx = this.vel[k], vy = this.vel[k + 1], vz = this.vel[k + 2];
        // 속도에 비례해 돈다 → 감속하면 말림도 멈춘다(총 회전 ≈ 회전 속도 / 감속). 안 그러면 중심으로 되감긴다
        const th = cr * dt * Math.min(1, Math.sqrt(vx * vx + vy * vy + vz * vz) / this.v0[i]);
        const cs = Math.cos(th), sn = Math.sin(th);
        const dot = (ax * vx + ay * vy + az * vz) * (1 - cs);
        this.vel[k] = vx * cs + (ay * vz - az * vy) * sn + ax * dot;
        this.vel[k + 1] = vy * cs + (az * vx - ax * vz) * sn + ay * dot;
        this.vel[k + 2] = vz * cs + (ax * vy - ay * vx) * sn + az * dot;
      }
      if (this.onHit) {
        this.p.set(this.pos[k], this.pos[k + 1], this.pos[k + 2]);
        this.dv.set(this.vel[k], this.vel[k + 1], this.vel[k + 2]);
        if (this.onHit(this.p, this.dv, dt, this.size[i], this.maxLife[i] - this.life[i], this.tag[i])) {
          this.life[i] = 0;
          continue;
        }
      }
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] += this.vel[k + 1] * dt;
      this.pos[k + 2] += this.vel[k + 2] * dt;
      // 연기는 몸통이 바닥에 반쯤 파묻히지 않게 조금 띄운다
      const floor = this.dis ? 0.15 * this.size[i] : d.floorR ? d.floorR * this.size[i] * 0.75 : 0.02;
      if (this.pos[k + 1] < floor && this.vel[k + 1] < 0) {
        if (d.bounce < 0) {
          this.p.set(this.pos[k], 0, this.pos[k + 2]);
          this.dv.set(this.vel[k], this.vel[k + 1], this.vel[k + 2]);
          this.onLand?.(this.p, this.dv, this.size[i]);
          this.life[i] = 0;
          continue;
        }
        this.pos[k + 1] = floor;
        this.vel[k + 1] *= -d.bounce;
        this.vel[k] *= 0.6;
        this.vel[k + 2] *= 0.6;
        this.spin[k] *= 0.5;
        this.spin[k + 2] *= 0.5;
      }
      if (d.trail && this.onTrail && dt > 0 && this.trailT[i] >= 0) {
        this.trailT[i] -= dt;
        const v2 = this.vel[k] ** 2 + this.vel[k + 1] ** 2 + this.vel[k + 2] ** 2;
        if (this.trailT[i] <= 0 && v2 > S.trailSpeed * S.trailSpeed) {
          this.trailT[i] = S.trailEvery;
          this.p.set(this.pos[k], this.pos[k + 1], this.pos[k + 2]);
          this.onTrail(this.p, Math.sqrt(v2));
        }
      }
      this.rot[k] += this.spin[k] * dt;
      this.rot[k + 1] += this.spin[k + 1] * dt;
      this.rot[k + 2] += this.spin[k + 2] * dt;
      const t = 1 - this.life[i] / this.maxLife[i];
      let sc = this.size[i] * Math.max(0.001, 1 + d.grow * t);
      if (d.fadeOut && this.life[i] < d.fadeOut) {
        const u = this.life[i] / d.fadeOut; // 1 → 0
        sc *= u * u * (3 - 2 * u);
      }
      if (this.dis) {
        // 뿅 하고 순식간에 부풀었다가(살짝 넘쳤다 돌아옴) 천천히 더 퍼지며 깎여 나간다
        const pt = this.popT[i] < 0 ? S.popTime : this.popT[i];
        const u = pt <= 0 ? 1 : Math.min(t / pt, 1);
        const pop = 1 + 2.70158 * Math.pow(u - 1, 3) + 1.70158 * Math.pow(u - 1, 2);
        sc *= 0.3 + 0.7 * pop;
        const ds = Math.min(S.dissolveStart, 0.99);
        const dv = t <= ds ? 0 : Math.pow((t - ds) / (1 - ds), S.dissolveCurve);
        this.dis.setX(live, dv * 1.02);
        this.seedAt!.setX(live, this.seed[i]);
        sc *= 1 - S.dissolveShrink * dv; // 깎이면서 살짝 오므라들어 가는 조각이 남지 않게
      }
      this.p.set(this.pos[k], this.pos[k + 1], this.pos[k + 2]);
      if (d.drop) {
        // 날아가는 방향으로 세우고, 빠를수록 길쭉하게(부피는 대충 유지)
        const vx = this.vel[k], vy = this.vel[k + 1], vz = this.vel[k + 2];
        const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
        if (sp > 1e-3) this.q.setFromUnitVectors(_up, this.dv.set(vx / sp, vy / sp, vz / sp));
        const el = 1 + Math.min(sp * d.drop.stretch, 1.6);
        const th = sc / Math.sqrt(el);
        this.s.set(th, sc * el, th);
      } else {
        this.e.set(this.rot[k], this.rot[k + 1], this.rot[k + 2]);
        this.q.setFromEuler(this.e);
        if (this.aspect) this.s.set(sc * this.aspect[k], sc * this.aspect[k + 1], sc * this.aspect[k + 2]);
        else this.s.setScalar(sc);
      }
      this.m.compose(this.p, this.q, this.s);
      // 빈 칸을 건너뛰고 앞에서부터 채운다: 오래 사는 것 하나가 뒤쪽 칸에 있어도 빈 칸까지 그리지 않게
      this.mesh.setMatrixAt(live, this.m);
      if (this.mesh.instanceColor) {
        const b = this.bright[i];
        this.mesh.setColorAt(live, this.c.setRGB(b * this.hue[k], b * this.hue[k + 1], b * this.hue[k + 2]));
      }
      live++;
      high = i + 1;
    }
    this.high = high;
    this.live = live;
    this.mesh.count = live;
    if (this.outline) this.outline.count = live;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    if (this.dis) this.dis.needsUpdate = this.seedAt!.needsUpdate = true;
    if (high === 0) {
      this.alive = 0;
      this.mesh.visible = false;
    }
  }

  /**
   * 지나간 궤적 둘레를 뻥 뚫는다: 선(a에서 d 방향, 뒤로 back·앞으로 fwd) 반경 r 안의 덩어리를 바깥으로 밀어내고
   * 남은 수명을 fade초 안팎으로 줄인다. 진행 비율은 그대로 두고 속도만 당겨 디졸브가 튀지 않게 깎인다.
   * push는 밀려나는 거리(m): 덩어리마다 감속이 달라서 속도 = 거리 × 감속
   */
  punch(a: THREE.Vector3, d: THREE.Vector3, back: number, fwd: number, r: number, push: number, fade: number) {
    for (let i = 0; i < this.high; i++) {
      if (this.life[i] <= 0) continue;
      const k = i * 3;
      const rx = this.pos[k] - a.x, ry = this.pos[k + 1] - a.y, rz = this.pos[k + 2] - a.z;
      const t = rx * d.x + ry * d.y + rz * d.z;
      if (t < -back || t > fwd) continue;
      let px = rx - d.x * t, py = ry - d.y * t, pz = rz - d.z * t;
      const dist = Math.hypot(px, py, pz);
      if (dist > r) continue;
      if (dist < 1e-3) {
        // 정확히 선 위: 아무 옆 방향으로
        px = d.y;
        py = -d.x;
        pz = 0;
        if (Math.hypot(px, py) < 0.1) (px = 0), (py = d.z), (pz = -d.y);
      }
      const l = Math.hypot(px, py, pz);
      const w = 1 - dist / r;
      const sp = push * (0.4 + 0.6 * w) * this.dragK[i];
      this.vel[k] += (px / l) * sp;
      this.vel[k + 1] += (py / l) * sp;
      this.vel[k + 2] += (pz / l) * sp;
      const tt = 1 - this.life[i] / this.maxLife[i];
      const nl = fade * (0.6 + 0.8 * (1 - w)) * rand(0.8, 1.2);
      if (nl < this.life[i] && tt < 0.98) {
        this.maxLife[i] = nl / (1 - tt);
        this.life[i] = nl;
      }
    }
  }

  clear() {
    this.life.fill(0);
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < this.def.max; i++) this.mesh.setMatrixAt(i, this.m);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.alive = 0;
    this.high = 0;
    this.live = 0;
    this.mesh.count = 0;
    if (this.outline) this.outline.count = 0;
    this.mesh.visible = false;
  }
}

export class Particles {
  private groups: Record<ParticleKind, Group>;
  private v = new THREE.Vector3();
  private trailOpts: SpawnOpts = { pop: 0.12, drag: 5, low: true };

  constructor(
    scene: THREE.Scene,
    onBloodLand: (p: THREE.Vector3, vel: THREE.Vector3, size: number) => void,
    onBloodHit?: (p: THREE.Vector3, vel: THREE.Vector3, dt: number, size: number, age: number, tag: number) => boolean,
  ) {
    this.groups = {
      tooth: new Group(scene, DEFS.tooth),
      spit: new Group(scene, DEFS.spit),
      blood: new Group(scene, DEFS.blood, onBloodLand),
      smoke: new Group(scene, DEFS.smoke),
      chip: new Group(scene, DEFS.chip),
      star: new Group(scene, DEFS.star),
      rubble: new Group(scene, DEFS.rubble),
      grit: new Group(scene, DEFS.grit),
    };
    this.groups.rubble.onTrail = (p) => this.trailPuff(p, 1);
    this.groups.blood.onHit = onBloodHit;
  }

  /** 이 뒤에 낳는 입자에 붙일 꼬리표(다시 0으로 돌려 둘 것) */
  setTag(kind: ParticleKind, tag: number) {
    this.groups[kind].tagNext = tag;
  }

  // dir 방향 원뿔로 퍼뜨린다
  // trail: 꼬리가 있는 종류(돌 조각)에 연기 꼬리를 달까. 관통 때만 단다(벽꿍 중·착지 때는 없음)
  /** 이제부터 나는 조각의 색(벽 재질 색). null이면 원래 색으로 */
  setColor(kind: ParticleKind, color: number | null) {
    const g = this.groups[kind];
    if (color === null) return void (g.hueNext = NO_HUE);
    const a = new THREE.Color(color), b = new THREE.Color(g.def.color);
    g.hueNext = [a.r / Math.max(0.02, b.r), a.g / Math.max(0.02, b.g), a.b / Math.max(0.02, b.b)];
  }

  burst(kind: ParticleKind, at: THREE.Vector3, dir: THREE.Vector3, count: number, speed: [number, number], spread: number, life: [number, number], size: [number, number] = [1, 1], trail = false) {
    const g = this.groups[kind];
    g.trailNext = trail;
    for (let i = 0; i < count; i++) {
      this.v
        .set(rand(-1, 1), rand(-1, 1), rand(-1, 1))
        .multiplyScalar(spread)
        .add(dir)
        .normalize()
        .multiplyScalar(rand(speed[0], speed[1]));
      g.spawn(at, this.v, rand(life[0], life[1]), rand(size[0], size[1]));
    }
  }

  // 연기 한 덩어리 (속도·감속·소용돌이를 따로 준다)
  smoke(at: THREE.Vector3, vel: THREE.Vector3, life: number, size: number, o?: SpawnOpts) {
    this.groups.smoke.spawn(at, vel, life, size, o);
  }

  // 궤적 둘레 연기를 뻥 뚫는다(Group.punch)
  punchSmoke(a: THREE.Vector3, d: THREE.Vector3, back: number, fwd: number, r: number, push: number, fade: number) {
    this.groups.smoke.punch(a, d, back, fwd, r, push, fade);
  }

  // 날아가는 파편 뒤에 남는 작은 연기
  trailPuff(at: THREE.Vector3, scale: number) {
    const S = tuning.smoke;
    if (S.trailSize <= 0) return;
    // 큰 연기(고리·제트) 자리를 뺏지 않도록, 풀이 어느 정도 차면 꼬리는 건너뛴다
    const g = this.groups.smoke;
    if (g.live > g.def.max * 0.6) return;
    this.v.set(rand(-0.3, 0.3), rand(0, 0.4), rand(-0.3, 0.3));
    this.groups.smoke.spawn(at, this.v, rand(0.3, 0.5), rand(0.35, 0.6) * S.trailSize * scale, this.trailOpts);
  }

  // 바닥에 퍼지는 연기 고리
  smokeRing(at: THREE.Vector3, count: number, speed: number) {
    const g = this.groups.smoke;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      this.v.set(Math.cos(a) * speed, rand(0.3, 1.2), Math.sin(a) * speed);
      g.spawn(at, this.v, rand(0.35, 0.6), rand(0.6, 1.1));
    }
  }

  update(dt: number) {
    syncSmokeUniforms();
    for (const g of Object.values(this.groups)) g.update(dt);
  }

  clearBlood() {
    this.groups.blood.clear();
  }

  clear() {
    for (const g of Object.values(this.groups)) g.clear();
  }
}
