import * as THREE from 'three';
import { rand } from '../core/pool';
import { tuning } from '../debug/tuning';
import { BLOOD_SHAPE_GLSL, BLOOD_LIFE, BLOOD_EXT, DRIP_TIME, DRY_END, bloodFlow, OLD_BLOOD, RIM_COLOR, RIM_W } from './bloodShape';

// 벽 핏자국: 벽 면 전부를 한 장의 '피 그림판'(렌더 타깃)에 그려 두고, 벽 셰이더가 조각의 제자리 좌표로 읽어 칠한다.
// → 조각이 깨져 날아가도 피가 그 조각에 붙은 채 같이 날아가고, 조각 경계·면 밖으로는 절대 삐져나가지 않는다.
// 그림판에는 색 대신 '경계까지 거리'(A, 최댓값으로 합침)와 마른 정도(R: 무게 합, G: 무게 × 마른 정도 합)를 담는다.
// 마른 정도를 무게로 섞어 읽으니 나이가 다른 피가 겹쳐도 경계가 부드럽고, 새 피일수록 무거워 위에 얹힌 것처럼 붉게 보인다
// (더 마른 쪽을 고르면 새 피 위로 옛 피 모양이 네모난 계단으로 비쳤음).
// 벽 셰이더가 이 거리로 가장자리를 또렷하게 다시 그리니 그림판 해상도가 낮아도 흐릿하지 않다(글꼴 SDF와 같은 방식).
// 큰 자국은 카툰식으로 주르륵 흘러내린다(끝이 동그란 줄기 1~3개).

const MAX = 150;
const LIFE = BLOOD_LIFE;
export const WB_PPM = 80; // 그림판 해상도(1m당 텍셀)
export const WB_RAMP = 0.03; // 거리를 담는 폭(m): 경계 앞뒤 1.5cm

const vert = /* glsl */ `
  attribute vec4 aA; // x: 태어난 시간, y: 씨앗, z: 속도(bloodFlow), w: 쏠림 각도
  attribute vec4 aB; // x: 반지름(m), y: 흘러내림 최대 길이(m), z: 이 면의 아래 끝(m), w: 위 끝
  attribute vec4 aC; // 중심(그림판 좌표, m), 이 면의 왼쪽·오른쪽 끝
  varying vec2 vP; // 중심 기준 위치(m)
  varying vec4 vA;
  varying vec4 vB;
  varying vec4 vW;
  void main() {
    vA = aA;
    vB = aB;
    // 사각형: 가로·위 ±EXT·R, 아래 EXT·R + 흘러내림
    float R = aB.x;
    vec2 lo = vec2(-${BLOOD_EXT.toFixed(2)} * R, -${BLOOD_EXT.toFixed(2)} * R - aB.y);
    vec2 hi = vec2(${BLOOD_EXT.toFixed(2)} * R, ${BLOOD_EXT.toFixed(2)} * R);
    vP = mix(lo, hi, position.xy + 0.5);
    vec2 w = aC.xy + vP;
    vW = vec4(w, aC.zw);
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 0.0, 1.0);
  }
`;

const frag = /* glsl */ `
  uniform float uTime;
  uniform float uGrow;
  varying vec2 vP;
  varying vec4 vA;
  varying vec4 vB;
  varying vec4 vW;

  ${BLOOD_SHAPE_GLSL}

  void main() {
    // 옆 벽 면으로 넘어가지 않게(바닥 아래로 흘러내린 줄기 등)
    if (vW.y < vB.z || vW.y > vB.w || vW.x < vW.z || vW.x > vW.w) discard;
    bSEED = floor(vA.y + 0.5);
    bGrow = uGrow;
    bMinW = 0.0045 / vB.x; // 그림판 한 칸보다 가늘면 끊겨 보인다
    float age = uTime - vA.x;
    float fade = 1.0 - clamp((age - ${LIFE.toFixed(1)}) / 0.6, 0.0, 1.0);
    float R = vB.x * max(fade, 0.001);
    vec2 p = vP / max(fade, 0.001);
    // 쏠림 방향(+x)으로 돌려 바닥과 같은 모양
    float ca = cos(vA.w), sa = sin(vA.w);
    vec2 pr = vec2(ca * p.x + sa * p.y, -sa * p.x + ca * p.y) / vB.x;
    float d = bShape(pr, age, vA.z) * vB.x; // m
    d = bDrips(p, d, vB.x, vB.y, age) * max(fade, 0.001);
    float dry = bDryness(age);
    float wet = 1.0 - dry;
    float w = smoothstep(0.035, -0.06, d) * (0.1 + wet * wet) * step(0.001, fade);
    gl_FragColor = vec4(w, w * dry, 0.0, clamp(0.5 - d / ${WB_RAMP.toFixed(3)}, 0.0, 1.0));
  }
`;

interface Splat {
  born: number;
}

/** 그림판에서 벽 면 하나가 차지하는 자리(m) */
export interface FaceRect {
  u: number;
  v: number;
  len: number;
  h: number;
}

export class WallBlood {
  readonly rt: THREE.WebGLRenderTarget;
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

  /** 그림판 크기(m) */
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.rt = new THREE.WebGLRenderTarget(Math.ceil(width * WB_PPM), Math.ceil(this.height * WB_PPM), {
      type: THREE.HalfFloatType, // 무게를 더해 1을 넘는다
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
    this.c = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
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
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendEquationAlpha: THREE.MaxEquation,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.mat, MAX);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.scene.add(this.mesh);
    for (let i = 0; i < MAX; i++) this.list.push({ born: -1e6 });
  }

  /**
   * 벽에 핏자국. face = 벽 면, u = 그 면의 시작부터 벽을 따라간 거리(m), y = 높이(m), size = 반지름 대략(m),
   * du·dv = 벽면 위로 날아가던 속도(가로, 세로), into = 벽에 수직으로 부딪힌 속도
   */
  add(face: FaceRect, u: number, y: number, size: number, du: number, dv: number, into: number) {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    const R = size * 1.2 * tuning.fx.bloodSize;
    const hs = Math.hypot(du, dv);
    const ang = hs > 0.3 ? Math.atan2(dv, du) : rand(0, Math.PI * 2);
    // 큰 자국일수록 흘러내린다(작은 방울은 그대로)
    const drip = R > 0.09 ? rand(0.25, 0.75) * Math.min(1, (R - 0.09) / 0.12 + 0.4) : 0;
    this.put(i, face, u, y, { R, drip, ang, flow: bloodFlow(hs, into), seed: Math.floor(rand(0, 1000)) });
  }

  /** i번 자리에 모양까지 정해서 찍는다(R 반지름, drip 흘러내림 길이, ang 쏠림 각도) */
  put(i: number, face: FaceRect, u: number, y: number, s: { R: number; drip: number; ang: number; flow: number; seed: number }) {
    this.a.setXYZW(i, this.time, s.seed, s.flow, s.ang);
    this.b.setXYZW(i, s.R, s.drip, face.v, face.v + face.h);
    this.c.setXYZW(i, face.u + u, face.v + y, face.u, face.u + face.len);
    this.a.needsUpdate = this.b.needsUpdate = this.c.needsUpdate = true;
    this.list[i].born = this.time;
    if (i + 1 > this.mesh.count) this.mesh.count = i + 1;
    this.dirty = true;
  }

  /** i번 자국을 지운다 */
  drop(i: number) {
    if (this.list[i].born < 0) return;
    this.list[i].born = -1e6;
    this.a.setX(i, -1e6);
    this.a.needsUpdate = true;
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
      else if (age < DRY_END + 0.5) drying = true;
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

// 벽 셰이더에 끼우는 조각: 그림판을 읽어 피를 칠한다(vBlood.xy = 그림판 uv, vBlood.z = 피가 묻는 겉면이면 1 이상)
// 바닥 핏자국처럼 조명을 받지 않은 색으로 덮는다(벽 그늘의 차가운 빛을 받으면 검붉게 탁해졌음)
export const WALL_BLOOD_FRAG = /* glsl */ `
  float bInA = 0.0, bDryA = 0.0${OLD_BLOOD ? ', bRimA = 0.0' : ''};
  if (vBlood.z > 0.5) {
    vec4 bl = texture2D(uBloodTex, vBlood.xy);
    bDryA = clamp(bl.g / max(bl.r, 1e-4), 0.0, 1.0);
    float bd = (0.5 - bl.a) * ${WB_RAMP.toFixed(3)};
    float bfw = max(fwidth(bd), 1e-4);
    bInA = 1.0 - smoothstep(-bfw, bfw, bd${OLD_BLOOD ? ` + ${RIM_W.toFixed(4)}` : ''});
    ${OLD_BLOOD ? 'bRimA = 1.0 - smoothstep(-bfw, bfw, bd);' : ''}
  }
`;
export const WALL_BLOOD_OUT = /* glsl */ `
  ${OLD_BLOOD ? `outgoingLight = mix(outgoingLight, ${RIM_COLOR}, bRimA);` : ''}
  outgoingLight = mix(outgoingLight, mix(uBloodColor, uBloodDry, bDryA), bInA);
`;
