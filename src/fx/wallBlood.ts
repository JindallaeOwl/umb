import * as THREE from 'three';
import { rand } from '../core/pool';
import { tuning } from '../debug/tuning';

// 벽 핏자국: 벽 4면을 한 장의 '피 그림판'(렌더 타깃)에 그려 두고, 벽 셰이더가 조각의 제자리 좌표로 읽어 칠한다.
// → 조각이 깨져 날아가도 피가 그 조각에 붙은 채 같이 날아가고, 조각 경계·면 밖으로는 절대 삐져나가지 않는다.
// 그림판에는 색 대신 '경계까지 거리'를 담는다(R: 덩어리·가시·흘러내림, G: 둘레 작은 방울, B: 마른 정도).
// 벽 셰이더가 이 거리로 가장자리를 또렷하게 다시 그리니 그림판 해상도가 낮아도 흐릿하지 않다(글꼴 SDF와 같은 방식).
// 큰 자국은 카툰식으로 주르륵 흘러내린다(끝이 동그란 줄기 1~3개).

const MAX = 96;
const LIFE = 40; // 바닥 핏자국과 같이 이만큼 지나면 오므라들어 사라진다(초)
export const WB_PPM = 80; // 그림판 해상도(1m당 텍셀)
export const WB_RAMP = 0.03; // 거리를 담는 폭(m): 경계 앞뒤 1.5cm
const DRIP_TIME = 2.2; // 흘러내리는 데 걸리는 시간(초)

const vert = /* glsl */ `
  attribute vec4 aA; // x: 태어난 시간, y: 씨앗, z: 쏠림(0~1), w: 쏠림 각도
  attribute vec4 aB; // x: 반지름(m), y: 흘러내림 최대 길이(m), z: 이 벽 줄 아래 끝(m), w: 위 끝
  attribute vec2 aC; // 중심(그림판 좌표, m)
  varying vec2 vP; // 중심 기준 위치(m)
  varying vec4 vA;
  varying vec4 vB;
  varying float vY;
  void main() {
    vA = aA;
    vB = aB;
    // 사각형: 가로 ±1.3R, 위 1.3R, 아래 1.3R + 흘러내림
    float R = aB.x;
    vec2 lo = vec2(-1.3 * R, -1.3 * R - aB.y);
    vec2 hi = vec2(1.3 * R, 1.3 * R);
    vP = mix(lo, hi, position.xy + 0.5);
    vec2 w = aC + vP;
    vY = w.y;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 0.0, 1.0);
  }
`;

const frag = /* glsl */ `
  uniform float uTime;
  uniform float uGrow;
  varying vec2 vP;
  varying vec4 vA;
  varying vec4 vB;
  varying float vY;

  float SEED;
  float h(float n) { return fract(sin(n * 12.9898 + SEED * 78.233) * 43758.5453); }
  float smin(float a, float b, float k) {
    float r = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, r) - k * r * (1.0 - r);
  }
  float taper(vec2 p, vec2 d, float len, float ra, float rb) {
    float t = clamp(dot(p, d) / max(len, 1e-4), 0.0, 1.0);
    return length(p - d * len * t) - mix(ra, rb, t);
  }
  float easeOutBack(float x) { float c = 1.6; x -= 1.0; return 1.0 + (c + 1.0) * x * x * x + c * x * x; }
  float easeOut(float x) { x = clamp(x, 0.0, 1.0); return 1.0 - (1.0 - x) * (1.0 - x) * (1.0 - x); }

  // 바닥 핏자국과 같은 모양(단위: 반지름 1). x: 덩어리·가시, y: 둘레 방울
  vec2 shape(vec2 p, float age, float bias) {
    float g = clamp(age / uGrow, 0.0, 1.0);
    float body = easeOutBack(g) * (1.0 + 0.15 * easeOut(age / 2.0));
    float spikeG = easeOut((age - uGrow * 0.1) / (uGrow * 0.9));
    float kind = h(0.5);
    float spiky = kind < 0.35 ? 0.15 : kind < 0.75 ? 0.75 : 0.45;
    float drag = kind >= 0.75 ? 1.0 : 0.35;
    vec2 q = p;
    float st = 1.0 + bias * drag * 0.9;
    q.x = (q.x - 0.12 * bias * drag) / st;
    q.y *= 1.0 + bias * drag * 0.15;
    float a = atan(q.y, q.x);
    float r0 = (0.3 + 0.08 * h(1.5)) * body * (1.0 + 0.1 * sin(3.0 * a + h(1.0) * 6.28) + 0.06 * sin(5.0 * a + h(2.0) * 6.28) + 0.03 * sin(9.0 * a + h(2.5) * 6.28));
    float d = length(q) - r0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float an = h(fi + 200.0) * 6.2832;
      vec2 c = vec2(cos(an), sin(an)) * r0 * (0.75 + 0.3 * h(fi + 210.0));
      d = smin(d, length(q - c) - r0 * (0.35 + 0.25 * h(fi + 220.0)), 0.08);
    }
    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      if (h(fi + 7.0) > spiky) continue;
      float an = (fi + h(fi + 3.0) * 0.9) / 8.0 * 6.2832;
      vec2 dir = vec2(cos(an), sin(an));
      float fwd = max(dir.x, 0.0), back = max(-dir.x, 0.0);
      float len = (0.28 + 0.45 * h(fi + 20.0)) * (1.0 + bias * fwd * 0.8 - bias * back * 0.5) * spikeG;
      float w = (0.045 + 0.055 * h(fi + 40.0)) * body;
      float sd = taper(p, dir, len, w * 1.2, w * 0.4);
      float bulb = length(p - dir * len) - w * (0.9 + 0.6 * h(fi + 60.0)) * spikeG;
      d = smin(d, smin(sd, bulb, 0.03), 0.09);
    }
    float dd = 1e3;
    float dg = easeOutBack(clamp((age - uGrow * 0.5) / (uGrow * 0.6), 0.0, 1.0));
    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      if (h(fi + 90.0) > 0.35 + spiky * 0.6) continue;
      float an = (h(fi + 80.0) - 0.5) * 6.2832 * (1.0 - 0.5 * bias);
      vec2 dir = vec2(cos(an), sin(an));
      float dist = (0.55 + 0.38 * h(fi + 100.0)) * (1.0 + bias * max(dir.x, 0.0) * 0.4);
      float rr = (0.03 + 0.05 * h(fi + 120.0)) * dg; // 벽은 그림판 해상도 때문에 바닥보다 조금 크게
      dd = min(dd, length(p - dir * dist) - rr);
    }
    return vec2(d, dd);
  }

  void main() {
    // 다른 벽 줄로 넘어가지 않게(바닥 아래로 흘러내린 줄기 등)
    if (vY < vB.z || vY > vB.w) discard;
    SEED = floor(vA.y + 0.5);
    float age = uTime - vA.x;
    float fade = 1.0 - clamp((age - ${LIFE.toFixed(1)}) / 0.6, 0.0, 1.0);
    float R = vB.x * max(fade, 0.001);
    vec2 p = vP / max(fade, 0.001);
    // 쏠림 방향(+x)으로 돌려 바닥과 같은 모양
    float ca = cos(vA.w), sa = sin(vA.w);
    vec2 pr = vec2(ca * p.x + sa * p.y, -sa * p.x + ca * p.y) / vB.x;
    vec2 sh = shape(pr, age, vA.z) * vB.x; // m

    // 흘러내림: 덩어리 아래쪽에서 끝이 동그란 줄기가 천천히 내려온다(카툰식 주르륵)
    float L = vB.y;
    if (L > 0.0) {
      float n = 1.0 + floor(h(300.0) * 2.99);
      for (int i = 0; i < 3; i++) {
        float fi = float(i);
        if (fi >= n) break;
        float x0 = (h(fi + 310.0) - 0.5) * 0.9 * vB.x;
        float w = vB.x * (0.07 + 0.05 * h(fi + 320.0));
        float t = easeOut((age - 0.25 - 0.3 * h(fi + 330.0)) / ${DRIP_TIME.toFixed(1)});
        float len = L * (0.45 + 0.55 * h(fi + 340.0)) * t;
        vec2 top = vec2(x0, -0.15 * vB.x);
        float sd = taper(p - top, vec2(0.0, -1.0), len + 0.15 * vB.x, w, w * 0.8);
        float bulb = length(p - top - vec2(0.0, -len - 0.15 * vB.x)) - w * 1.35 * smoothstep(0.0, 0.15, t);
        sh.x = smin(sh.x, min(sd, bulb), 0.02);
      }
    }
    sh *= max(fade, 0.001);
    float dry = smoothstep(2.0, 14.0, age);
    gl_FragColor = vec4(clamp(0.5 - sh / ${WB_RAMP.toFixed(3)}, 0.0, 1.0), dry * step(min(sh.x, sh.y), 0.0), 1.0);
  }
`;

interface Splat {
  born: number;
  wall: number;
}

export class WallBlood {
  readonly rt: THREE.WebGLRenderTarget;
  readonly width: number; // 그림판 크기(m)
  readonly height: number;
  private scene = new THREE.Scene();
  private cam: THREE.OrthographicCamera;
  private mesh: THREE.InstancedMesh;
  private a: THREE.InstancedBufferAttribute;
  private b: THREE.InstancedBufferAttribute;
  private c: THREE.InstancedBufferAttribute;
  private mat: THREE.ShaderMaterial;
  private list: Splat[] = [];
  private next = 0;
  private time = 0;
  private dirty = true;
  private dryT = 0;
  private compiled = false;

  /** span = 벽 한 면의 길이(m), wallH = 벽 높이(m). 그림판은 벽 4면을 위아래로 쌓는다 */
  constructor(
    readonly span: number,
    readonly wallH: number,
  ) {
    this.width = span;
    this.height = wallH * 4;
    this.rt = new THREE.WebGLRenderTarget(Math.ceil(span * WB_PPM), Math.ceil(this.height * WB_PPM), {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      generateMipmaps: false,
    });
    this.rt.texture.colorSpace = THREE.NoColorSpace;
    this.cam = new THREE.OrthographicCamera(0, this.width, this.height, 0, -1, 1);
    const geo = new THREE.PlaneGeometry(1, 1);
    this.a = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
    this.b = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
    this.c = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 2), 2);
    for (const at of [this.a, this.b, this.c]) at.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aA', this.a);
    geo.setAttribute('aB', this.b);
    geo.setAttribute('aC', this.c);
    // 거리가 짧은(더 안쪽인) 쪽이 남게 최댓값으로 합친다 → 겹친 자국은 한 웅덩이로 이어진다
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uGrow: { value: 0.22 } },
      vertexShader: vert,
      fragmentShader: frag,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.mat, MAX);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.scene.add(this.mesh);
    for (let i = 0; i < MAX; i++) this.list.push({ born: -1e6, wall: -1 });
  }

  /**
   * 벽에 핏자국. wall = 벽 번호, u = 벽을 따라가는 좌표(가운데 0, m), y = 높이(m), size = 반지름 대략(m),
   * du·dv = 벽면 위로 날아가던 속도(가로, 세로)
   */
  add(wall: number, u: number, y: number, size: number, du: number, dv: number) {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    const R = size * 1.2 * tuning.fx.bloodSize;
    const hs = Math.hypot(du, dv);
    const ang = hs > 0.3 ? Math.atan2(dv, du) : rand(0, Math.PI * 2);
    const bias = Math.min(1, hs / 5);
    // 큰 자국일수록 흘러내린다(작은 방울은 그대로)
    const drip = R > 0.09 ? rand(0.25, 0.75) * Math.min(1, (R - 0.09) / 0.12 + 0.4) : 0;
    this.a.setXYZW(i, this.time, Math.floor(rand(0, 1000)), bias, ang);
    this.b.setXYZW(i, R, drip, wall * this.wallH, (wall + 1) * this.wallH);
    this.c.setXY(i, u + this.span / 2, wall * this.wallH + y);
    this.a.needsUpdate = this.b.needsUpdate = this.c.needsUpdate = true;
    this.list[i].born = this.time;
    this.list[i].wall = wall;
    if (i + 1 > this.mesh.count) this.mesh.count = i + 1;
    this.dirty = true;
  }

  // 퍼지는 중·흘러내리는 중·사라지는 중에는 매 프레임, 마르는 동안은 띄엄띄엄 다시 그린다
  update(dt: number, renderer: THREE.WebGLRenderer) {
    this.time += dt;
    let anim = false;
    let drying = false;
    for (let i = 0; i < this.mesh.count; i++) {
      const age = this.time - this.list[i].born;
      if (age < 0.6 + DRIP_TIME || (age > LIFE - 0.1 && age < LIFE + 0.8)) anim = true;
      else if (age < 14.5) drying = true;
    }
    this.dryT -= dt;
    if (drying && this.dryT <= 0) {
      this.dryT = 0.3;
      anim = true;
    }
    if (!this.compiled) {
      // 첫 자국 때 셰이더 컴파일로 멈칫하지 않게 미리
      this.compiled = true;
      renderer.compile(this.scene, this.cam);
    }
    if (!anim && !this.dirty) return;
    this.dirty = false;
    this.mat.uniforms.uTime.value = this.time;
    this.mat.uniforms.uGrow.value = tuning.fx.bloodGrow;
    const prev = renderer.getRenderTarget();
    const ac = renderer.autoClear;
    const cc = renderer.getClearColor(new THREE.Color());
    const ca = renderer.getClearAlpha();
    renderer.setRenderTarget(this.rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.autoClear = false;
    renderer.render(this.scene, this.cam);
    renderer.autoClear = ac;
    renderer.setClearColor(cc, ca);
    renderer.setRenderTarget(prev);
  }

  clear() {
    for (let i = 0; i < MAX; i++) {
      this.list[i].born = -1e6;
      this.a.setX(i, -1e6);
    }
    this.a.needsUpdate = true;
    this.mesh.count = 0;
    this.next = 0;
    this.dirty = true;
  }
}

// 벽 셰이더에 끼우는 조각: 그림판을 읽어 피를 칠한다(vBlood.xy = 그림판 uv, vBlood.z = 방 안쪽 면이면 1)
// 바닥 핏자국처럼 조명을 받지 않은 색으로 덮는다(벽 그늘의 차가운 빛을 받으면 검붉게 탁해졌음)
export const WALL_BLOOD_FRAG = /* glsl */ `
  float bRimA = 0.0, bInA = 0.0;
  vec3 bFresh = uBloodColor;
  if (vBlood.z > 0.5) {
    vec4 bl = texture2D(uBloodTex, vBlood.xy);
    float bd = (0.5 - bl.r) * ${WB_RAMP.toFixed(3)};
    float bdd = (0.5 - bl.g) * ${WB_RAMP.toFixed(3)};
    float bfw = max(fwidth(bd), 1e-4);
    bRimA = 1.0 - smoothstep(-bfw, bfw, bd);
    bInA = 1.0 - smoothstep(-bfw, bfw, min(bd + uBloodRim, bdd));
    bFresh = mix(uBloodColor, uBloodDry, bl.b);
  }
`;
export const WALL_BLOOD_OUT = /* glsl */ `
  outgoingLight = mix(outgoingLight, uBloodRimColor, bRimA);
  outgoingLight = mix(outgoingLight, bFresh, bInA);
`;
