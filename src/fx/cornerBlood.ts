import * as THREE from 'three';
import { tuning } from '../debug/tuning';
import { WB_RAMP, WallBlood, type FaceRect } from './wallBlood';
import { faceDepth, type WallFrame } from '../world/wallShared';
import { SB_MAX, type BloodSlots } from './surfaceBlood';
import { FLOOR_RAMP } from './bloodSplats';
import { bloodColor, bloodDry } from './bloodShape';

// 벽과 바닥이 만나는 모서리에 고인 피: 벽 피와 바닥 피가 이어진 자리에서만 구석을 둥글게 메운다.
// 모서리를 1m 안팎 칸으로 나누고, 근처에 바닥 피가 있는 칸만 인스턴스로 그린다(없으면 드로우콜 0).
// 벽(양쪽 면)과 기둥 받침 두 개가 같은 방식을 쓴다(읽는 그림판만 다름).
// 얼마나 둥글게 메울지는 꼭짓점 셰이더가 벽 피 그림판과 바닥 피 그림판을 읽어 정한다(둘 다 피가 있는 곳만, 끝으로 갈수록 가늘게).
// 윤곽은 벽 피가 내려온 자리와 바닥 피가 올라온 자리를 이어서 만든다(일자로 채우면 벽과 바닥에서 동떨어져 보였음).
// 오목한 가운데로 갈수록 은은하게 어두워지고 양 끝 색은 벽·바닥 피와 똑같다. 밝은 반짝임은 분홍 얼룩처럼 보여 쓰지 않는다

const SEG = 1; // 칸 길이(m)
const COLS = 20;
const ROWS = 4;
const GATES = 20; // 칸마다 벽 조각이 붙어 있는지 적어 두는 수

/** 세로 면과 바닥이 만나는 모서리 하나. 세로 면 그림판에서 자리 s·높이 y는 (u0 + s·du, v0 + y·dv) */
export interface Edge {
  start: THREE.Vector2; // 시작점(x, z)
  n: THREE.Vector2; // 면이 바라보는 쪽
  t: THREE.Vector2; // 모서리를 따라가는 쪽
  len: number;
  u0: number;
  v0: number;
  /** s 자리의 면이 제자리에 있나(없으면 언제나) */
  solid?: (s: number) => boolean;
}

const vert = /* glsl */ `
  attribute vec4 aLine; // 칸 시작점 x·z, 모서리 시작부터의 거리, 칸 길이
  attribute vec4 aDir; // 면 방향 x·z, 따라가는 방향 x·z
  attribute vec4 aUv; // 모서리 시작의 그림판 좌표 u·v, 모서리 길이, 칸 번호
  uniform sampler2D uWall;
  uniform sampler2D uFloor;
  uniform sampler2D uGate;
  uniform vec2 uDuv;
  uniform float uSegs;
  uniform float uHalf;
  uniform float uSize;
  uniform float uTaper; // 모서리 양 끝에서 가늘어지는 길이(볼록한 기둥 귀퉁이에서 잘린 단면이 안 보이게)
  varying float vT; // 0 벽 쪽 ~ 1 바닥 쪽
  varying float vK; // 메운 정도 0~1
  varying vec2 vWallUv;
  varying vec2 vFloorUv;

  vec2 wallUv(float s, float y) { return aUv.xy + vec2(s, y) * uDuv; }
  vec2 floorUv(vec3 p) { return vec2(p.x, -p.z) / uHalf * 0.5 + 0.5; }

  void main() {
    vec3 n = vec3(aDir.x, 0.0, aDir.y);
    vec3 t = vec3(aDir.z, 0.0, aDir.w);
    float along = position.x * aLine.w;
    float s = aLine.z + along;
    vec3 foot = vec3(aLine.x, 0.0, aLine.y) + t * along;
    vT = position.y;

    // 벽 쪽·바닥 쪽에 피가 얼마나 있나. 양옆까지 섞어 끝이 서서히 가늘어지게
    float a = 0.0, b = 0.0;
    for (int i = -3; i <= 3; i++) {
      float ss = clamp(s + float(i) * 0.022, 0.005, aUv.z - 0.005);
      float wd = (0.5 - max(texture2D(uWall, wallUv(ss, 0.02)).a, texture2D(uWall, wallUv(ss, 0.07)).a)) * ${WB_RAMP.toFixed(3)};
      vec4 f = texture2D(uFloor, floorUv(foot + t * (ss - s) + n * 0.03));
      float fd = (0.5 - f.a) * ${FLOOR_RAMP.toFixed(3)};
      a += smoothstep(0.004, -0.008, wd);
      b += max(smoothstep(0.004, -0.012, fd), smoothstep(0.48, 0.56, f.r));
    }
    a /= 7.0;
    b /= 7.0;
    float gate = texture2D(uGate, vec2(position.x, (aUv.w + 0.5) / uSegs)).r;
    if (uTaper > 0.0) gate *= smoothstep(0.0, uTaper, s) * smoothstep(0.0, uTaper, aUv.z - s);
    vK = sqrt(smoothstep(0.1, 0.8, min(a, b))) * gate;

    float r = uSize * vK;
    float th = vT * 1.5707963;
    float off = r * (1.0 - cos(th));
    float y = r * (1.0 - sin(th));
    vWallUv = wallUv(clamp(s, 0.005, aUv.z - 0.005), max(y, 0.02));
    vFloorUv = floorUv(foot + n * max(off, 0.03));
    // 벽·바닥 피(높이 1cm까지)보다 살짝 앞에
    vec3 p = foot + n * (off + 0.002) + vec3(0.0, y + 0.0105, 0.0);
    gl_Position = vK > 0.02 ? projectionMatrix * viewMatrix * vec4(p, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

const frag = /* glsl */ `
  uniform sampler2D uWall;
  uniform sampler2D uFloor;
  uniform vec3 uColor;
  uniform vec3 uDry;
  uniform float uShade;
  varying float vT;
  varying float vK;
  varying vec2 vWallUv;
  varying vec2 vFloorUv;
  void main() {
    vec4 f = texture2D(uFloor, vFloorUv);
    vec4 w = texture2D(uWall, vWallUv);
    // 윤곽: 벽 피는 아래로 내려올수록, 바닥 피는 위로 올라갈수록 움츠러든다
    float wd = (0.5 - w.a) * ${WB_RAMP.toFixed(3)} + 0.02 * smoothstep(0.4, 1.0, vT);
    float fd = (0.5 - f.a) * ${FLOOR_RAMP.toFixed(3)};
    fd = min(fd, (0.5 - f.r) * 0.12) + 0.034 * smoothstep(0.7, 0.1, vT);
    float d = min(wd, fd);
    float fw = clamp(fwidth(d), 1e-4, 0.01);
    float alpha = 1.0 - smoothstep(-fw, fw, d);
    if (alpha <= 0.0) discard;
    // 마른 정도: 양 끝에서 벽·바닥 피와 똑같고 사이는 부드럽게. 벽 피가 없는 틈에서는 바닥 쪽 값만
    float onWall = (1.0 - smoothstep(0.0, 1.0, vT)) * smoothstep(0.0, 0.05, w.r);
    float dry = mix(clamp(f.g / max(f.r, 1e-3), 0.0, 1.0), clamp(w.g / max(w.r, 1e-4), 0.0, 1.0), onWall);
    vec3 c = mix(uColor, uDry, dry);
    float dip = sin(vT * 3.14159265);
    c *= 1.0 - uShade * dip * dip * vK;
    gl_FragColor = vec4(c, alpha);
  }
`;

interface Seg {
  edge: Edge;
  s0: number;
  len: number;
}

export class CornerBlood {
  private mesh: THREE.InstancedMesh;
  private line: THREE.InstancedBufferAttribute;
  private dir: THREE.InstancedBufferAttribute;
  private uv: THREE.InstancedBufferAttribute;
  private uniforms;
  private gate: THREE.DataTexture;
  private gateData: Uint8Array;
  private segs: Seg[] = [];
  private edges: { e: Edge; first: number; n: number }[] = []; // 모서리와 그 칸 번호 범위
  private on: Uint8Array;

  /**
   * duv = 세로 면 그림판에서 1m가 차지하는 크기(가로, 세로), half = 바닥 그림판의 반 길이(m),
   * taper = 모서리 양 끝에서 가늘어지는 길이(m)
   */
  constructor(scene: THREE.Scene, edges: Edge[], wallTex: THREE.Texture, duv: THREE.Vector2, floorTex: THREE.Texture, half: number, taper = 0) {
    for (const edge of edges) {
      const n = Math.max(1, Math.round(edge.len / SEG));
      this.edges.push({ e: edge, first: this.segs.length, n });
      for (let i = 0; i < n; i++) this.segs.push({ edge, s0: (edge.len * i) / n, len: edge.len / n });
    }
    const N = this.segs.length;
    this.on = new Uint8Array(N);
    this.gateData = new Uint8Array(N * GATES).fill(255);
    this.gate = new THREE.DataTexture(this.gateData, GATES, N, THREE.RedFormat);
    this.gate.unpackAlignment = 1;
    this.gate.needsUpdate = true;
    this.uniforms = {
      uWall: { value: wallTex },
      uFloor: { value: floorTex },
      uGate: { value: this.gate },
      uDuv: { value: duv },
      uSegs: { value: N },
      uHalf: { value: half },
      uTaper: { value: taper },
      uSize: { value: 0.09 },
      uShade: { value: 0.05 },
      uColor: bloodColor,
      uDry: bloodDry,
    };
    const geo = new THREE.PlaneGeometry(1, 1, COLS, ROWS).translate(0.5, 0.5, 0);
    const attr = (name: string) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(N * 4), 4);
      a.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    };
    this.line = attr('aLine');
    this.dir = attr('aDir');
    this.uv = attr('aUv');
    const mat = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: vert, fragmentShader: frag, side: THREE.DoubleSide, transparent: true, depthWrite: false });
    this.mesh = new THREE.InstancedMesh(geo, mat, N);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.renderOrder = 3; // 바닥 피 위에
    scene.add(this.mesh);
  }

  /** each = 살아 있는 바닥 자국을 (x, z, 닿는 거리)로 알려 준다 */
  update(each: (cb: (x: number, z: number, reach: number) => void) => void) {
    const segs = this.segs;
    this.on.fill(0);
    each((x, z, r) => {
      // 모서리마다 먼저 거르고(대부분의 자국은 멀다) 걸치는 칸만 켠다
      for (const { e, first, n } of this.edges) {
        const dx = x - e.start.x;
        const dz = z - e.start.y;
        if (Math.abs(dx * e.n.x + dz * e.n.y) > r) continue;
        const s = dx * e.t.x + dz * e.t.y;
        const a = Math.max(0, Math.floor(((s - r) / e.len) * n));
        const b = Math.min(n - 1, Math.floor(((s + r) / e.len) * n));
        for (let i = a; i <= b; i++) this.on[first + i] = 1;
      }
    });
    let k = 0;
    let gateDirty = false;
    for (let i = 0; i < segs.length; i++) {
      if (!this.on[i]) continue;
      const { edge: e, s0, len } = segs[i];
      this.line.setXYZW(k, e.start.x + e.t.x * s0, e.start.y + e.t.y * s0, s0, len);
      this.dir.setXYZW(k, e.n.x, e.n.y, e.t.x, e.t.y);
      this.uv.setXYZW(k, e.u0, e.v0, e.len, i);
      k++;
      if (!e.solid) continue;
      for (let g = 0; g < GATES; g++) {
        const v = e.solid(s0 + ((g + 0.5) / GATES) * len) ? 255 : 0;
        if (this.gateData[i * GATES + g] === v) continue;
        this.gateData[i * GATES + g] = v;
        gateDirty = true;
      }
    }
    if (gateDirty) this.gate.needsUpdate = true;
    this.mesh.count = k;
    this.mesh.visible = k > 0 && tuning.fx.bloodCorner > 0;
    if (k > 0) this.line.needsUpdate = this.dir.needsUpdate = this.uv.needsUpdate = true;
    this.uniforms.uSize.value = tuning.fx.bloodCorner;
    this.uniforms.uShade.value = tuning.fx.bloodCornerShade;
  }
}

/** 벽마다 피가 묻는 면의 아래 모서리. solid(벽 번호, u, 앞 1·뒤 -1) */
export function wallEdges(frames: readonly WallFrame[], width: number, height: number, solid: (wall: number, u: number, side: number) => boolean): Edge[] {
  return frames.flatMap((f, w) =>
    [1, -1].flatMap((side): Edge[] => {
      const r = side > 0 ? f.front : f.back;
      if (!r) return [];
      const at = f.base.clone().addScaledVector(f.normal, faceDepth(f, side)).addScaledVector(f.tangent, -f.half);
      return [{
        start: new THREE.Vector2(at.x, at.z),
        n: new THREE.Vector2(f.normal.x, f.normal.z).multiplyScalar(side),
        t: new THREE.Vector2(f.tangent.x, f.tangent.z),
        len: f.def.len, u0: r.u / width, v0: r.v / height,
        solid: (s) => solid(w, s - f.half, side),
      }];
    }),
  );
}

const FACE_GAP = 0.9; // 그림판에서 받침 면 사이를 띄우는 거리(m). 옆면으로 번져 보이지 않게

/**
 * 기둥 받침과 바닥이 만나는 모서리. 기둥 피는 물체 셰이더가 바로 칠해 그림판이 없으니,
 * 받침 옆면에 묻은 자국만 같은 모양으로 작은 그림판에 한 번 더 찍어 모서리가 읽게 한다
 */
export class PillarCorners {
  private sheet: WallBlood;
  private corner: CornerBlood;
  private pitch: number;
  private rows: FaceRect[];

  constructor(
    scene: THREE.Scene,
    private bases: THREE.Vector3[], // x, z, 반폭
    private baseH: number,
    floorTex: THREE.Texture,
    half: number,
  ) {
    const w = bases[0].z * 2;
    this.pitch = w + FACE_GAP;
    const span = this.pitch * 4;
    this.sheet = new WallBlood(span, baseH * bases.length);
    this.rows = bases.map((_, p) => ({ u: 0, v: p * baseH, len: span, h: baseH }));
    const edges: Edge[] = [];
    bases.forEach((b, p) => {
      for (let f = 0; f < 4; f++) {
        const n = faceN(f);
        const t = new THREE.Vector2(n.y, -n.x); // 위쪽 × 면 방향(surfaceBlood의 가로축과 같게)
        const start = new THREE.Vector2(b.x, b.y).addScaledVector(n, b.z).addScaledVector(t, -b.z);
        edges.push({ start, n, t, len: w, u0: (f * this.pitch + FACE_GAP / 2) / span, v0: p / bases.length });
      }
    });
    this.corner = new CornerBlood(scene, edges, this.sheet.rt.texture, new THREE.Vector2(1 / span, 1 / (baseH * bases.length)), floorTex, half, 0.07);
  }

  /** 기둥 p에 묻은 자국(s = BloodSlots.add가 돌려준 값)을 그림판에도 */
  add(p: number, at: THREE.Vector3, n: THREE.Vector3, s: ReturnType<BloodSlots['add']>) {
    const i = p * SB_MAX + s.i;
    const b = this.bases[p];
    const dx = at.x - b.x;
    const dz = at.z - b.y;
    // 받침 옆면이 아니면 그 번호의 옛 자국만 지운다
    if (Math.abs(n.y) > 0.5 || at.y > this.baseH || Math.abs(dx * n.x + dz * n.z - b.z) > 0.03) return this.sheet.drop(i);
    let f = 0;
    for (let k = 1; k < 4; k++) if (faceN(k).x * n.x + faceN(k).y * n.z > faceN(f).x * n.x + faceN(f).y * n.z) f = k;
    const u = dx * faceN(f).y - dz * faceN(f).x + b.z; // 면 시작부터
    this.sheet.put(i, this.rows[p], f * this.pitch + FACE_GAP / 2 + u, at.y, s);
  }

  update(dt: number, renderer: THREE.WebGLRenderer, each: Parameters<CornerBlood['update']>[0]) {
    this.sheet.update(dt, renderer);
    this.corner.update(each);
  }

  clear() {
    this.sheet.clear();
  }
}

const FACES = [new THREE.Vector2(1, 0), new THREE.Vector2(-1, 0), new THREE.Vector2(0, 1), new THREE.Vector2(0, -1)];
const faceN = (f: number) => FACES[f];
