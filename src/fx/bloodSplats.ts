import * as THREE from 'three';
import { rand } from '../core/pool';
import { tuning } from '../debug/tuning';
import { BLOOD_SHAPE_GLSL, BLOOD_LIFE, BLOOD_EXT, bloodColor, bloodDry, bloodFlow, DRY_END, OLD_BLOOD, RIM_COLOR } from './bloodShape';

// 바닥 핏자국. 그림 텍스처 없이 셰이더에서 모양을 계산한다(가까이서 봐도 가장자리가 또렷하다).
// - 튄 자국: 핏방울마다 하나, 전부 인스턴스 하나(드로우콜 1)
// - 웅덩이: 자국마다 둥글게 번지는 '피의 양'을 작은 그림판에 더해 두고, 합이 문턱을 넘는 곳을 같은 색으로 칠한다(드로우콜 1).
//   하나만 떨어지면 안 넘고, 같은 자리에 쌓이거나 이웃과 가까우면 이어져서 점점 큰 웅덩이가 된다.
//   번지는 거리에 끝이 있어 끝없이 커지지는 않는다
// 마른 정도도 그 그림판에서 양에 따라 섞어 읽는다 → 나이가 다른 자국이 겹쳐도 경계 없이 이어지고, 마른 웅덩이에 새 피가 떨어지면 그 자리가 다시 붉어진다

const MAX = OLD_BLOOD ? 160 : 370; // 예전 모양은 웅덩이가 없어 겹친 자국을 건너뛰지 못하니 적게
const FADE = 1.2; // 사라지는 데 걸리는 시간(초)
const RETIRE = 32; // 자리가 모자라면 이만큼 앞의 오래된 자국부터 미리 서서히 지운다(뚝 꺼지지 않게)
const POOL_PPM = 50; // 웅덩이 그림판 해상도(1m당)
export const FLOOR_RAMP = 0.06; // 벽 가까운 자국의 거리를 담는 폭(m)
const SPREAD = 1.5; // 피가 웅덩이로 번지는 시간(초)

const HEAD = /* glsl */ `
  uniform float uTime;
  varying vec2 vP; // 자국 좌표(반지름 1 기준)
  varying vec4 vSplat;
`;

const vert = /* glsl */ `
  attribute vec4 aSplat; // x: 태어난 시간, y: 씨앗, z: 속도(bloodFlow), w: 반지름(m)
  varying vec2 vP;
  varying vec4 vSplat;
  uniform float uHalf;
  varying vec2 vPool; // 웅덩이 그림판 자리
  void main() {
    vP = position.xy * ${(BLOOD_EXT * 2).toFixed(2)};
    vSplat = aSplat;
    vec4 w = instanceMatrix * vec4(position, 1.0);
    vPool = vec2(w.x, -w.z) / uHalf * 0.5 + 0.5;
  #ifdef POOL
    gl_Position = vec4(w.x / uHalf, -w.z / uHalf, 0.0, 1.0);
  #else
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  #endif
  }
`;

// 예전 모양: 모든 자국의 진한 테두리를 먼저 깔고(RIM) 안쪽 색을 그 위에 덮는다 → 겹친 자국이 한 웅덩이로 이어진다
const oldFrag = /* glsl */ `
  ${HEAD}
  uniform float uGrow;
  uniform vec3 uColor;
  uniform vec3 uDry;
  ${BLOOD_SHAPE_GLSL}
  void main() {
    bSEED = floor(vSplat.y + 0.5);
    bGrow = uGrow;
    float age = uTime - vSplat.x;
    float fade = 1.0 - clamp((age - ${BLOOD_LIFE.toFixed(1)}) / ${FADE.toFixed(1)}, 0.0, 1.0);
    if (fade <= 0.0) discard;
    float d = bShape(vP / fade, age, vSplat.z);
    float fw = min(fwidth(d), 0.04);
  #ifdef RIM
    vec3 col = ${RIM_COLOR};
  #else
    d += 0.03;
    vec3 col = mix(uColor, uDry, bDryness(age));
  #endif
    float alpha = 1.0 - smoothstep(-fw, fw, d);
    if (alpha <= 0.0) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const splatFrag = /* glsl */ `
  ${HEAD}
  uniform float uGrow;
  uniform vec3 uColor;
  uniform vec3 uDry;
  uniform sampler2D uTex;
  varying vec2 vPool;
  ${BLOOD_SHAPE_GLSL}
  void main() {
    // 씨앗은 정수로 반올림: 보간된 값은 화면 점마다 미세하게 달라 모양이 지지직 흔들린다
    bSEED = floor(vSplat.y + 0.5);
    bGrow = uGrow;
    bMinW = 0.0015 / vSplat.w;
    float age = uTime - vSplat.x;
    float fade = 1.0 - clamp((age - ${BLOOD_LIFE.toFixed(1)}) / ${FADE.toFixed(1)}, 0.0, 1.0);
    if (fade <= 0.0) discard;
    // 이미 웅덩이가 덮은 곳은 모양을 계산할 필요가 없다(수백 개가 한곳에 겹쳐도 느려지지 않게)
    vec2 pool = texture2D(uTex, vPool).rg;
    // 방 밖(벽 밑)은 웅덩이를 그리지 않으니 건너뛰면 안 된다(벽이 뚫리면 벽 선에서 반듯하게 잘려 보였음)
    vec2 wall = abs(vPool * 2.0 - 1.0);
    if (pool.r > 0.63 && max(wall.x, wall.y) < 0.997) discard; // 경계는 4cm 겹쳐 실금이 안 비치게
    float d = bShape(vP / fade, age, vSplat.z);
    // 비스듬히 멀리서 보면 폭이 커져 빈 곳까지 옅게 칠해진다(종이 조각처럼 보임) → 상한
    float fw = min(fwidth(d), 0.04);
    float alpha = 1.0 - smoothstep(-fw, fw, d);
    if (alpha <= 0.0) discard;
    float dry = mix(bDryness(age), clamp(pool.g / max(pool.r, 1e-3), 0.0, 1.0), smoothstep(0.0, 0.1, pool.r));
    gl_FragColor = vec4(mix(uColor, uDry, dry), alpha);
  }
`;

// 자국 하나가 주변에 더하는 피의 양. 가운데가 가장 많고 반지름 1.15에서 0. r: 양, g: 양 × 마른 정도
// a: 벽·기둥 받침에 가까운 곳만 자국 모양까지의 거리(벽 모서리에 고인 피 cornerBlood.ts가 읽음). 더하지 않고 최댓값으로 합친다
const MAX_BOX = 10;
const amountFrag = /* glsl */ `
  #define MAX_BOX ${MAX_BOX}
  ${HEAD}
  uniform float uPool;
  uniform float uGrow;
  uniform float uHalf;
  uniform vec3 uPillar[2]; // 기둥 받침: x, z, 반폭
  uniform vec4 uBox[MAX_BOX]; // 방 안에 선 벽: 중심 x, z, 반폭 x, z(안 쓰는 칸은 멀리)
  varying vec2 vPool;
  ${BLOOD_SHAPE_GLSL}
  void main() {
    bSEED = floor(vSplat.y + 0.5);
    float age = uTime - vSplat.x;
    float k = bEaseOut(age / ${SPREAD.toFixed(1)}) * (1.0 - smoothstep(${BLOOD_LIFE.toFixed(1)}, ${(BLOOD_LIFE + FADE).toFixed(1)}, age));
    float n = bNoise(vP * 2.6 + 20.0) * 0.5 + bNoise(vP * 7.0 + 40.0) * 0.5 - 0.5;
    float r = length(vP) * (1.0 + 0.9 * n) / 1.15;
    float m = max(1.0 - r * r, 0.0);
    float a = m * m * k * uPool;
    float edge = 0.0;
    vec2 at = (vPool * 2.0 - 1.0) * uHalf;
    vec2 w = abs(at);
    float near = uHalf - max(w.x, w.y);
    for (int i = 0; i < 2; i++) {
      vec2 q = abs(at - vec2(uPillar[i].x, -uPillar[i].y));
      near = min(near, abs(max(q.x, q.y) - uPillar[i].z));
    }
    for (int i = 0; i < MAX_BOX; i++) {
      vec2 q = abs(at - vec2(uBox[i].x, -uBox[i].y)) - uBox[i].zw;
      near = min(near, abs(max(q.x, q.y)));
    }
    if (near < 0.12) {
      bGrow = uGrow;
      bMinW = 0.01 / vSplat.w;
      float fade = 1.0 - clamp((age - ${BLOOD_LIFE.toFixed(1)}) / ${FADE.toFixed(1)}, 0.0, 1.0);
      if (fade > 0.0) edge = clamp(0.5 - bShape(vP / fade, age, vSplat.z) * vSplat.w * fade / ${FLOOR_RAMP.toFixed(3)}, 0.0, 1.0);
    }
    gl_FragColor = vec4(a, a * bDryness(age), 0.0, edge);
  }
`;

const poolVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const poolFrag = /* glsl */ `
  uniform sampler2D uTex;
  uniform vec3 uColor;
  uniform vec3 uDry;
  varying vec2 vUv;
  void main() {
    vec2 pool = texture2D(uTex, vUv).rg;
    float a = pool.r;
    float fw = clamp(fwidth(a), 0.004, 0.12);
    float alpha = smoothstep(0.5 - fw, 0.5 + fw, a);
    if (alpha <= 0.0) discard;
    gl_FragColor = vec4(mix(uColor, uDry, pool.g / a), alpha);
  }
`;

export class BloodSplats {
  private mesh: THREE.InstancedMesh;
  private pool: THREE.Mesh;
  private attr: THREE.InstancedBufferAttribute;
  private uniforms;
  readonly rt: THREE.WebGLRenderTarget;
  private poolScene = new THREE.Scene();
  private cam = new THREE.Camera();
  private born = new Float32Array(MAX).fill(-1e6);
  private spots = new Float32Array(MAX * 3); // x, z, 닿는 거리
  private next = 0;
  private time = 0;
  private dirty = true;
  private dryT = 0;
  private compiled = false;
  private cc = new THREE.Color();
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  private qFlat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);

  /** half = 웅덩이가 생기는 바닥의 반 길이(m, 방 크기), pillars = 기둥 받침(x, z, 반폭) 둘, boxes = 방 안에 선 벽(중심 x·z, 반폭 x·z) */
  constructor(scene: THREE.Scene, half: number, pillars: THREE.Vector3[], boxes: THREE.Vector4[] = []) {
    if (boxes.length > MAX_BOX) throw new Error('방 안에 선 벽이 너무 많다');
    const geo = new THREE.PlaneGeometry(1, 1);
    this.attr = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aSplat', this.attr);
    const px = Math.ceil(half * 2 * POOL_PPM);
    this.rt = new THREE.WebGLRenderTarget(px, px, {
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType, // 많이 쌓이면 1을 넘는다
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      generateMipmaps: false,
    });
    this.rt.texture.colorSpace = THREE.NoColorSpace;
    this.uniforms = {
      uTime: { value: 0 },
      uGrow: { value: 0.22 },
      uPool: { value: 0.35 },
      uHalf: { value: half },
      uPillar: { value: pillars },
      uBox: { value: Array.from({ length: MAX_BOX }, (_, i) => boxes[i] ?? new THREE.Vector4(1e4, 1e4, 0, 0)) },
      uColor: bloodColor,
      uDry: bloodDry,
      uTex: { value: this.rt.texture },
    };
    const onFloor = {
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    };
    this.mesh = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({ ...onFloor, vertexShader: vert, fragmentShader: OLD_BLOOD ? oldFrag : splatFrag }), MAX);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.pool = new THREE.Mesh(
      new THREE.PlaneGeometry(half * 2, half * 2).rotateX(-Math.PI / 2).translate(0, 0.0065, 0),
      new THREE.ShaderMaterial({ ...onFloor, vertexShader: poolVert, fragmentShader: poolFrag }),
    );
    if (OLD_BLOOD) {
      const rim = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({ ...onFloor, defines: { RIM: '' }, vertexShader: vert, fragmentShader: oldFrag }), MAX);
      rim.instanceMatrix = this.mesh.instanceMatrix;
      rim.frustumCulled = false;
      this.pool = rim;
    }
    this.pool.renderOrder = 1;
    scene.add(this.pool, this.mesh);

    const amount = new THREE.InstancedMesh(
      geo,
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        defines: { POOL: '' },
        vertexShader: vert,
        fragmentShader: amountFrag,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        blendEquationAlpha: THREE.MaxEquation,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneFactor,
      }),
      MAX,
    );
    amount.instanceMatrix = this.mesh.instanceMatrix; // 자리 버퍼를 같이 쓴다
    amount.frustumCulled = false;
    this.poolScene.add(amount);
    this.clear();
  }

  /**
   * 바닥에 핏자국. size = 다 퍼졌을 때 반지름 대략(m), vel = 떨어지던 속도(수평 방향으로 줄기가 쏠린다)
   */
  splat(point: THREE.Vector3, size: number, vel?: THREE.Vector3) {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    const old = (i + RETIRE) % MAX;
    if (this.time - this.born[old] < BLOOD_LIFE) this.setBorn(old, this.time - BLOOD_LIFE);
    let yaw = rand(0, Math.PI * 2);
    let flow = 0;
    if (vel) {
      const hs = Math.hypot(vel.x, vel.z);
      if (hs > 0.3) yaw = Math.atan2(-vel.z, vel.x);
      flow = bloodFlow(hs, vel.y);
    }
    // 높이는 바닥 무늬 판(arena.ts, 5mm)보다 위여야 한다. 아래면 내려다볼 때 무늬 판에 가려 잘린다
    // 바닥에 눕히고(+x가 날아가던 방향), 겹친 자국끼리 깊이가 다투지 않게 살짝씩 높이를 다르게
    this.q.setFromAxisAngle(this.up, yaw).multiply(this.qFlat);
    this.p.set(point.x, 0.007 + (i % 8) * 0.0004, point.z);
    const R = size * 1.2 * tuning.fx.bloodSize;
    this.spots.set([point.x, point.z, R], i * 3);
    this.s.set(R * 2 * BLOOD_EXT, R * 2 * BLOOD_EXT, 1);
    this.m.compose(this.p, this.q, this.s);
    this.mesh.setMatrixAt(i, this.m);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.attr.setXYZW(i, 0, Math.floor(rand(0, 1000)), flow, R);
    this.setBorn(i, this.time);
  }

  /** 살아 있는 자국마다 (x, z, 닿는 거리) */
  each = (cb: (x: number, z: number, reach: number) => void) => {
    for (let i = 0; i < MAX; i++)
      if (this.time - this.born[i] < BLOOD_LIFE + FADE) cb(this.spots[i * 3], this.spots[i * 3 + 1], this.spots[i * 3 + 2]);
  };

  private setBorn(i: number, t: number) {
    this.born[i] = t;
    this.attr.setX(i, t);
    this.attr.needsUpdate = true;
    this.dirty = true;
  }

  update(dt: number, renderer: THREE.WebGLRenderer) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.uniforms.uGrow.value = tuning.fx.bloodGrow;
    if (this.uniforms.uPool.value !== tuning.fx.bloodPool) {
      this.uniforms.uPool.value = tuning.fx.bloodPool;
      this.dirty = true;
    }
    let live = false;
    let drying = false;
    let anim = this.dirty;
    for (let i = 0; i < MAX; i++) {
      const age = this.time - this.born[i];
      if (age > BLOOD_LIFE + FADE + 0.2) continue;
      live = true;
      if (age < SPREAD + 0.1 || age > BLOOD_LIFE - 0.1) anim = true; // 번지는 중·사라지는 중에만 매 프레임 다시 그린다
      else if (age < DRY_END + 0.5) drying = true;
    }
    this.dryT -= dt;
    if (drying && this.dryT <= 0) {
      this.dryT = 0.3; // 마르는 동안은 띄엄띄엄
      anim = true;
    }
    this.mesh.visible = this.pool.visible = live;
    if (OLD_BLOOD) return;
    if (!this.compiled) {
      // 첫 자국 때 셰이더 컴파일로 멈칫하지 않게 미리
      this.compiled = true;
      renderer.setRenderTarget(this.rt);
      renderer.compile(this.poolScene, this.cam);
      renderer.setRenderTarget(null);
    }
    if (!anim) return;
    this.dirty = false;
    const prev = renderer.getRenderTarget();
    const ac = renderer.autoClear;
    renderer.getClearColor(this.cc);
    const ca = renderer.getClearAlpha();
    renderer.setRenderTarget(this.rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.autoClear = false;
    renderer.render(this.poolScene, this.cam);
    renderer.autoClear = ac;
    renderer.setClearColor(this.cc, ca);
    renderer.setRenderTarget(prev);
  }

  clear() {
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX; i++) {
      this.mesh.setMatrixAt(i, zero);
      this.attr.setXYZW(i, -1e6, 0, 0, 1);
    }
    this.born.fill(-1e6);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.attr.needsUpdate = true;
    this.dirty = true;
  }
}
