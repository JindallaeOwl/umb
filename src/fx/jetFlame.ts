import * as THREE from 'three';
import { clamp, damp, rand } from '../core/pool';
import { hillTop } from '../world/field';
import { tuning } from '../debug/tuning';
import type { Jetpack } from '../player/jetpack';
import type { Player } from '../player/controller';
import type { Particles } from './particles';

// 제트 불줄기(사용자 결정: 푸른 제트 엔진 불꽃). 곧고 긴 푸른 원뿔 안에 하얀 마름모가 줄지어 선다.
// 판이 아니라 입체라 바로 뒤에서 봐도 사라지지 않는다. 분사통 넷을 인스턴스로 그려 드로우콜 1
const CELLS = 5; // 마름모 개수
const MOUTH = 0.068; // 노즐 안쪽 반지름(m)

export class JetFlame {
  private mesh: THREE.InstancedMesh;
  private uni = { uTime: { value: 0 }, uPower: { value: 0 }, uBoost: { value: 0 }, uGround: { value: new THREE.Vector4() } };
  private at = [0, 1, 2, 3].map(() => ({ p: new THREE.Vector3(), d: new THREE.Vector3() })); // 노즐 끝 자리와 내뿜는 쪽
  private lit = 0; // 불이 붙은 정도
  private burst = 0; // 켜질 때·부스트할 때 확 뻗었다 잦아드는 양
  private boosting = false;
  private len = [0, 0, 0, 0];
  private puffT = 0;
  /** 부스트가 터지는 순간 */
  onBoost?: () => void;

  constructor(scene: THREE.Scene, private jet: Jetpack, private particles: Particles) {
    const geo = flameGeometry();
    geo.setAttribute('seed', new THREE.InstancedBufferAttribute(new Float32Array([0, 1.7, 3.1, 4.6]), 1));
    this.mesh = new THREE.InstancedMesh(geo, flameMaterial(this.uni), jet.nozzles.length);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  ignite() {
    this.burst = 1;
  }

  /** show: 몸이 보이나(1인칭에서는 불줄기도 숨긴다) */
  update(dt: number, P: Player, show: boolean) {
    const J = tuning.jet, on = P.flying ? 1 : 0;
    const push = P.boost > 0.04 && P.boost >= this.was;
    this.was = P.boost;
    if (push && !this.boosting) {
      this.burst = 1;
      this.onBoost?.();
    }
    this.boosting = P.flying && (push || P.boost > 0.5);
    this.lit = damp(this.lit, on, on ? 14 : 9, dt);
    this.burst = damp(this.burst, 0, 5, dt);
    this.uni.uTime.value += dt;
    this.uni.uPower.value = this.lit;
    this.uni.uBoost.value = P.boost;
    this.mesh.visible = show && this.lit > 0.02 && J.flame > 0;
    if (!this.mesh.visible) return;
    const go = clamp(P.vel.length() / J.cruise, 0, 1);
    const want = (0.62 + 0.4 * go + 1.45 * P.boost * (2 - P.boost) + this.burst * 0.55) * this.lit * J.flame;
    const fat = (0.85 + 0.35 * P.boost + this.burst * 0.35) * Math.min(1, this.lit * 1.3);
    this.jet.nozzles.forEach((b, i) => {
      // 넷이 따로 조금씩 출렁인다
      this.len[i] = damp(this.len[i], want * (1 + Math.sin(this.uni.uTime.value * (31 + i * 5) + i * 2) * 0.07), 22, dt);
      b.updateWorldMatrix(true, false);
      b.matrixWorld.decompose(_p, _q, _s);
      _p.add(_d.set(0, -0.085 * _s.y, 0).applyQuaternion(_q));
      const N = this.at[i], g = Math.max(0, hillTop(_p.x, _p.z));
      N.p.copy(_p);
      N.d.copy(_d).normalize();
      this.uni.uGround.value.setComponent(i, g + 0.04); // 여기서 꺾여 바닥을 따라 퍼진다(셰이더)
      const r = MOUTH * (_s.x / 1.57) * fat;
      this.mesh.setMatrixAt(i, _m.compose(_p, _q, _s.set(r, Math.max(0.001, this.len[i]), r)));
    });
    this.mesh.instanceMatrix.needsUpdate = true;
    if (P.flying && dt > 0) this.smoke(dt, P);
  }
  private was = 0;

  // 연기는 땅 가까이에서만(사용자 결정). 불줄기가 때린 자리에서 바깥으로 쓸려 나가며 위로 말리고, 그 자리에 남는다.
  // 몸을 따라다니게 하면 불꽃과 따로 노는 것처럼 어색했음(사용자 지적)
  private smoke(dt: number, P: Player) {
    const J = tuning.jet, v = P.vel, sp = v.length();
    // 머문 시간 + 지나간 거리만큼 뿜어, 빨라도 띠가 끊기지 않는다
    const flat = Math.hypot(v.x, v.z), go = clamp(flat / 7, 0, 1), fast = clamp(flat / 40, 0, 1);
    this.puffT += J.smoke * (dt * (24 + 150 * this.burst * this.burst) + Math.min(sp * dt, 1) * 1.3);
    const n = Math.min(8, Math.floor(this.puffT));
    this.puffT -= n;
    for (let k = 0; k < n; k++) {
      const i = (this.turn = (this.turn + 1) % 4), N = this.at[i], past = Math.random() * dt; // 이번 프레임에 지나온 길에 고루
      _p.copy(N.p).addScaledVector(v, -past);
      const ground = Math.max(0, hillTop(_p.x, _p.z)), h = _p.y - ground, near = clamp(1 - h / J.smokeBelow, 0, 1);
      if (near <= 0) continue;
      // 불줄기가 바닥에 닿는 점. 누워서 빠르게 날 땐 닿지 않으니 바로 밑 바닥이 바람에 쓸린다
      const run = Math.min(h / Math.max(0.12, -N.d.y), 0.4 + h * 0.8) * (1 - 0.85 * go);
      // 멈춰 있으면 사방으로, 나아가면 물살처럼 제 쪽 옆으로 갈라진다
      const side = i < 2 ? 1 : -1, a = rand(0, Math.PI * 2), sx = flat > 0.1 ? (-v.z / flat) * side : 0, sz = flat > 0.1 ? (v.x / flat) * side : 0;
      let ox = Math.cos(a) * (1 - go * 0.75) + sx * go, oz = Math.sin(a) * (1 - go * 0.75) + sz * go;
      const l = Math.hypot(ox, oz) || 1;
      ox /= l;
      oz /= l;
      const out = rand(0.05, 0.25) + go * 0.2, ahead = go * rand(0.1, 0.5);
      _p.x += N.d.x * run + ox * out + (flat > 0.1 ? (v.x / flat) * ahead : 0);
      _p.z += N.d.z * run + oz * out + (flat > 0.1 ? (v.z / flat) * ahead : 0);
      _p.y = Math.max(0, hillTop(_p.x, _p.z)) + 0.1;
      // 뿜어진 바람은 처음엔 몸의 속도를 갖고 있다가 금세 멎는다 → 옆으로 벌어지며 그 자리에 남는다
      const push = rand(2.8, 5.6) * (0.35 + 0.65 * near) * (1 + this.burst * 0.9 + fast * 0.8), keep = rand(0.84, 0.95);
      PUFF.drag = 3.4 - 1.3 * go;
      PUFF.curlAxis.set(-oz, 0, ox); // 밖으로 나가다 위로 말린다
      PUFF.curlRate = go > 0.5 ? 0 : rand(1.4, 2.8);
      _d.set(ox * push + v.x * keep, rand(0.2, 0.7) + go * rand(0.8, 2.4), oz * push + v.z * keep);
      this.particles.smoke(_p, _d, rand(0.5, 0.95) * (0.75 + 0.25 * near), rand(0.7, 1.35) * (0.4 + 0.6 * near) * (1 + go * 0.15 + fast * 0.35 + this.burst * 0.5), PUFF);
    }
  }
  private turn = 0;
}

const PUFF = { low: true, drag: 3.4, pop: 0.14, curlAxis: new THREE.Vector3(), curlRate: 0 };

// 겉 원뿔 하나 + 속 마름모 줄. 반지름 1, 길이 1(-y로 뻗는다). core: 0 겉, 1 마름모
function flameGeometry() {
  const pos: number[] = [], core: number[] = [], nor: number[] = [], idx: number[] = [];
  const ring = (pts: [number, number][], seg: number, c: number) => {
    const base = pos.length / 3;
    pts.forEach(([r, y]) => {
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        pos.push(Math.sin(a) * r, -y, Math.cos(a) * r);
        nor.push(Math.sin(a), 0, Math.cos(a));
        core.push(c);
      }
    });
    for (let k = 0; k < pts.length - 1; k++)
      for (let i = 0; i < seg; i++) {
        const a = base + k * (seg + 1) + i, b = a + seg + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
  };
  ring([[0.86, 0], [1.02, 0.05], [1.08, 0.14], [1.0, 0.3], [0.82, 0.5], [0.58, 0.7], [0.3, 0.87], [0, 1]], 14, 0);
  // 마름모: 뒤로 갈수록 작고 촘촘하다
  const pts: [number, number][] = [];
  let y = 0;
  for (let k = 0; k < CELLS; k++) {
    const l = 0.2 * 0.84 ** k, r = 0.62 * 0.8 ** k;
    pts.push([k ? 0.1 : r * 0.9, y], [r, y + l * 0.42], [0.1 * 0.8 ** k, y + l * 0.96]);
    y += l;
  }
  pts.push([0, y + 0.03]);
  ring(pts, 8, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('core', new THREE.Float32BufferAttribute(core, 1));
  g.setIndex(idx);
  return g;
}

function flameMaterial(uniforms: Record<string, THREE.IUniform>) {
  return new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute float core, seed;
      uniform float uTime, uBoost;
      uniform vec4 uGround;
      varying float vCore, vT;
      varying vec3 vN, vV;
      void main() {
        vec3 p = position;
        float t = -p.y;
        // 물결이 노즐에서 끝으로 흘러간다
        float w = sin(t * 17.0 - uTime * 46.0 + seed * 3.0) * 0.07 + sin(t * 31.0 - uTime * 71.0 + seed) * 0.04;
        p.xz *= 1.0 + w * smoothstep(0.0, 0.3, t) * (1.0 - 0.6 * core);
        p.x += sin(t * 5.0 - uTime * 23.0 + seed * 2.0) * 0.16 * t * t;
        vec4 wp = instanceMatrix * vec4(p, 1.0);
        // 땅에 닿은 만큼은 바닥을 따라 동그랗게 퍼진다
        float ground = gl_InstanceID == 0 ? uGround.x : gl_InstanceID == 1 ? uGround.y : gl_InstanceID == 2 ? uGround.z : uGround.w;
        float over = max(0.0, ground - wp.y);
        if (over > 0.0) {
          vec2 side = normalize((mat3(instanceMatrix) * vec3(normal.x, 0.0, normal.z)).xz + 1e-5);
          float lick = 0.8 + 0.3 * sin(atan(side.y, side.x) * 5.0 + uTime * 19.0 + seed * 2.0);
          wp.xz += side * over * (core > 0.5 ? 0.35 : 0.75 * lick);
          wp.y = ground + 0.05 * exp(-over * 6.0) + (core > 0.5 ? 0.02 : 0.0);
        }
        vec4 mv = modelViewMatrix * wp;
        vN = normalize(normalMatrix * mat3(instanceMatrix) * vec3(normal.x, 0.0, normal.z));
        vV = normalize(-mv.xyz);
        vCore = core;
        vT = t;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uPower, uBoost;
      varying float vCore, vT;
      varying vec3 vN, vV;
      void main() {
        float f = abs(dot(normalize(vN), normalize(vV)));
        vec3 c; float a;
        if (vCore > 0.5) {
          c = mix(vec3(0.3, 0.82, 1.0), vec3(1.0), smoothstep(0.5, 0.58, f));
          a = 1.0 - smoothstep(0.62, 0.8, vT) * 0.6;
        } else {
          // 평면 색 두 단: 가장자리는 짙은 파랑, 가운데는 밝은 하늘색
          c = mix(vec3(0.02, 0.12, 0.9), vec3(0.04, 0.4, 1.0), smoothstep(0.5, 0.56, f));
          a = mix(0.9, 0.62, smoothstep(0.5, 0.56, f)) * (1.0 - smoothstep(0.55, 1.0, vT) * 0.75);
        }
        gl_FragColor = vec4(c, a * uPower);
      }`,
  });
}

const _p = new THREE.Vector3(), _d = new THREE.Vector3(), _s = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
