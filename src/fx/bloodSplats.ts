import * as THREE from 'three';
import { rand } from '../core/pool';
import { tuning } from '../debug/tuning';

// 바닥 핏자국: 그림 텍스처 대신 셰이더에서 모양을 계산한다(가까이서 봐도 가장자리가 또렷하다).
// 가운데 덩어리 + 끝이 동그란 가시 여러 개 + 둘레 작은 방울. 반짝임은 없음(분홍 얼룩처럼 보여 뺌). 떨어진 순간 덩어리가 퍼지고 가시가 뻗고 방울이 튄다.
// 떨어질 때 날아가던 방향(+x)으로 가시가 길게 쏠린다. 전부 인스턴스 하나(드로우콜 1)

const MAX = 160;
const LIFE = 40; // 이만큼 지나면 오므라들어 사라진다(초)
export const BLOOD_LIFE = LIFE;

const vert = /* glsl */ `
  attribute vec4 aSplat; // x: 태어난 시간, y: 씨앗, z: 쏠림(0~1), w: 0
  varying vec2 vUv;
  varying vec4 vSplat;
  void main() {
    vUv = position.xy * 2.0; // -1 ~ 1
    vSplat = aSplat;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

// 핏자국 모양(거리 함수). 바닥 핏자국과 벽 핏자국(walls.ts)이 같이 쓴다. 쓰는 쪽에서 uGrow를 선언하고 BL_SEED를 정한 뒤 bl_shape를 부른다
export const BLOOD_GLSL = /* glsl */ `
  float BL_SEED;
  // 씨앗은 정수로 반올림해서 쓴다: 보간된 값은 화면 점마다 아주 미세하게 달라서 그대로 쓰면 모양이 지지직 흔들린다
  float bl_h(float n) { return fract(sin(n * 12.9898 + BL_SEED * 78.233) * 43758.5453); }
  float bl_smin(float a, float b, float k) {
    float r = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, r) - k * r * (1.0 - r);
  }
  float bl_taper(vec2 p, vec2 d, float len, float ra, float rb) {
    float t = clamp(dot(p, d) / max(len, 1e-4), 0.0, 1.0);
    return length(p - d * len * t) - mix(ra, rb, t);
  }
  float bl_easeOutBack(float x) { float c = 1.6; x -= 1.0; return 1.0 + (c + 1.0) * x * x * x + c * x * x; }
  float bl_easeOut(float x) { x = clamp(x, 0.0, 1.0); return 1.0 - (1.0 - x) * (1.0 - x) * (1.0 - x); }

  // 자국 모양(거리, 안쪽이 음수). 종류는 씨앗마다: 동그란 웅덩이 / 튄 자국 / 날아가던 쪽으로 길게 끌린 자국
  // x: 덩어리·가시(테두리 있음), y: 둘레 작은 방울(테두리 없이 채움. 작아서 테두리를 두르면 검붉은 점만 남는다)
  vec2 bl_shape(vec2 p, float age, float bias) {
    float g = clamp(age / uGrow, 0.0, 1.0);
    float body = bl_easeOutBack(g) * (1.0 + 0.15 * bl_easeOut(age / 2.0)); // 퍼진 뒤에도 천천히 조금 더 번진다
    float spikeG = bl_easeOut((age - uGrow * 0.1) / (uGrow * 0.9));
    float kind = bl_h(0.5);
    float spiky = kind < 0.35 ? 0.15 : kind < 0.75 ? 0.75 : 0.45; // 가시 많은 정도
    float drag = kind >= 0.75 ? 1.0 : 0.35; // 끌린 정도

    // 가운데 덩어리: 날아가던 쪽(+x)으로 늘어난 물방울 모양, 둘레는 출렁
    vec2 q = p;
    float st = 1.0 + bias * drag * 0.9;
    q.x = (q.x - 0.12 * bias * drag) / st;
    q.y *= 1.0 + bias * drag * 0.15;
    float a = atan(q.y, q.x);
    float r0 = (0.3 + 0.08 * bl_h(1.5)) * body * (1.0 + 0.1 * sin(3.0 * a + bl_h(1.0) * 6.28) + 0.06 * sin(5.0 * a + bl_h(2.0) * 6.28) + 0.03 * sin(9.0 * a + bl_h(2.5) * 6.28));
    float d = length(q) - r0;
    // 옆에 붙은 작은 혹(웅덩이가 한 덩어리가 아니게)
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float an = bl_h(fi + 200.0) * 6.2832;
      vec2 c = vec2(cos(an), sin(an)) * r0 * (0.75 + 0.3 * bl_h(fi + 210.0));
      d = bl_smin(d, length(q - c) - r0 * (0.35 + 0.25 * bl_h(fi + 220.0)), 0.08);
    }

    // 가시: 날아가던 쪽으로 길게. 끝은 동그란 방울, 굵기·길이 제각각
    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      if (bl_h(fi + 7.0) > spiky) continue;
      float an = (fi + bl_h(fi + 3.0) * 0.9) / 8.0 * 6.2832;
      vec2 dir = vec2(cos(an), sin(an));
      float fwd = max(dir.x, 0.0), back = max(-dir.x, 0.0);
      float len = (0.28 + 0.45 * bl_h(fi + 20.0)) * (1.0 + bias * fwd * 0.8 - bias * back * 0.5) * spikeG;
      float w = (0.045 + 0.055 * bl_h(fi + 40.0)) * body;
      float sd = bl_taper(p, dir, len, w * 1.2, w * 0.4);
      float bulb = length(p - dir * len) - w * (0.9 + 0.6 * bl_h(fi + 60.0)) * spikeG;
      d = bl_smin(d, bl_smin(sd, bulb, 0.03), 0.09);
    }
    // 둘레로 튄 방울: 가시가 다 뻗을 즈음 툭. 날아가던 쪽에 더 많이
    float dd = 1e3;
    float dg = bl_easeOutBack(clamp((age - uGrow * 0.5) / (uGrow * 0.6), 0.0, 1.0));
    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      if (bl_h(fi + 90.0) > 0.35 + spiky * 0.6) continue;
      float an = (bl_h(fi + 80.0) - 0.5) * 6.2832 * (1.0 - 0.5 * bias);
      vec2 dir = vec2(cos(an), sin(an));
      float dist = (0.55 + 0.38 * bl_h(fi + 100.0)) * (1.0 + bias * max(dir.x, 0.0) * 0.4);
      float rr = (0.02 + 0.045 * bl_h(fi + 120.0)) * dg;
      dd = min(dd, length(p - dir * dist) - rr);
    }
    return vec2(d, dd);
  }

`;

const frag = /* glsl */ `
  uniform float uGrow;
  uniform float uTime;
  uniform vec3 uColor;
  uniform vec3 uRim;
  uniform vec3 uDry;
  uniform float uRimW;
  varying vec2 vUv;
  varying vec4 vSplat;

  ${BLOOD_GLSL}
  void main() {
    BL_SEED = floor(vSplat.y + 0.5);
    float age = uTime - vSplat.x;
    float fade = 1.0 - clamp((age - ${LIFE.toFixed(1)}) / 0.6, 0.0, 1.0);
    vec2 p = vUv / max(fade, 0.001);
    vec2 sh = bl_shape(p, age, vSplat.z);
    float d = sh.x;

    // 가장자리 매끈하게 하는 폭. 비스듬히 멀리서 보면 폭이 사각형 전체만큼 커져 빈 곳까지 옅게 칠해진다(종이 조각처럼 보임) → 상한
    float fw = min(fwidth(d), 0.04);
  #ifdef RIM_PASS
    // 1차: 모든 자국의 진한 테두리(모양 전체)를 먼저 깐다
    float alpha = 1.0 - smoothstep(-fw, fw, d);
    if (alpha <= 0.0) discard;
    gl_FragColor = vec4(uRim, alpha);
  #else
    // 2차: 안쪽 색을 그 위에 덮는다. 겹친 자리에선 다른 자국의 안쪽이 테두리를 덮어 한 웅덩이로 이어진다
    float din = min(d + uRimW, sh.y);
    fw = max(fw, min(fwidth(sh.y), 0.04));
    float alpha = 1.0 - smoothstep(-fw, fw, din);
    if (alpha <= 0.0) discard;
    // 젖은 피 → 몇 초에 걸쳐 조금 검붉게 마른다
    vec3 col = mix(uColor, uDry, smoothstep(2.0, 14.0, age));
    gl_FragColor = vec4(col, alpha);
  #endif
  }
`;

export class BloodSplats {
  private mesh: THREE.InstancedMesh;
  private attr: THREE.InstancedBufferAttribute;
  private mat: THREE.ShaderMaterial;
  private rimMat: THREE.ShaderMaterial;
  private fill: THREE.InstancedMesh;
  private next = 0;
  private time = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  private qFlat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);

  constructor(scene: THREE.Scene) {
    const geo = new THREE.PlaneGeometry(1, 1);
    this.attr = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aSplat', this.attr);
    // 두 재질이 같은 값을 쓴다(테두리 먼저, 안쪽 나중)
    const uniforms = {
      uTime: { value: 0 },
      uGrow: { value: 0.16 },
      uColor: { value: new THREE.Color(0xc41f2a) },
      uRim: { value: new THREE.Color(0x7e0d15) },
      uDry: { value: new THREE.Color(0xa01a22) },
      uRimW: { value: 0.03 },
    };
    const make = (rim: boolean) =>
      new THREE.ShaderMaterial({
        uniforms,
        defines: rim ? { RIM_PASS: '' } : {},
        vertexShader: vert,
        fragmentShader: frag,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
      });
    this.rimMat = make(true);
    this.mat = make(false);
    this.mesh = new THREE.InstancedMesh(geo, this.rimMat, MAX);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.fill = new THREE.InstancedMesh(geo, this.mat, MAX);
    this.fill.instanceMatrix = this.mesh.instanceMatrix; // 행렬 버퍼를 같이 쓴다
    this.fill.frustumCulled = false;
    this.fill.renderOrder = 2;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX; i++) {
      this.mesh.setMatrixAt(i, zero);
      this.attr.setXYZW(i, -1e6, 0, 0, 0);
    }
    scene.add(this.mesh, this.fill);
  }

  /**
   * 바닥에 핏자국. size = 다 퍼졌을 때 반지름 대략(m), vel = 떨어지던 속도(수평 방향으로 가시가 쏠린다)
   */
  splat(point: THREE.Vector3, size: number, vel?: THREE.Vector3) {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    let yaw = rand(0, Math.PI * 2);
    let bias = 0;
    if (vel) {
      const hs = Math.hypot(vel.x, vel.z);
      if (hs > 0.3) {
        yaw = Math.atan2(-vel.z, vel.x);
        bias = Math.min(1, hs / 5);
      }
    }
    // 바닥에 눕히고(+x가 날아가던 방향), 겹친 자국끼리 깊이가 다투지 않게 살짝씩 높이를 다르게
    this.q.setFromAxisAngle(this.up, yaw).multiply(this.qFlat);
    this.p.set(point.x, 0.004 + (i % 8) * 0.0004, point.z);
    const R = size * 2.4 * tuning.fx.bloodSize; // 사각형 한 변 = 가시·방울까지 들어가는 크기
    this.s.set(R, R, 1);
    this.m.compose(this.p, this.q, this.s);
    this.mesh.setMatrixAt(i, this.m);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.attr.setXYZW(i, this.time, Math.floor(rand(0, 1000)), bias, 0);
    this.attr.needsUpdate = true;
  }

  update(dt: number) {
    this.time += dt;
    this.mat.uniforms.uTime.value = this.time;
    this.mat.uniforms.uGrow.value = tuning.fx.bloodGrow;
    this.mat.uniforms.uRimW.value = tuning.fx.bloodRim;
  }

  clear() {
    for (let i = 0; i < MAX; i++) this.attr.setXYZW(i, -1e6, 0, 0, 0);
    this.attr.needsUpdate = true;
  }
}
