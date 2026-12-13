import * as THREE from 'three';
import { rand } from '../core/pool';
import { waveMat } from './waveMat';

// 태양에 필살로 날아온 인형이 '퐁당' 빠졌을 때의 핵폭발(분출 + 버섯구름)
// - 분출 축 = 표면 법선 + 날아온 방향의 접선 성분(비스듬히 꽂으면 진행 방향으로 기울어 튐, 스치면 거의 옆으로)
// - 줄기: 축을 따라 솟는 불덩이 기둥 / 갓: 꼭대기에서 바깥으로 말려 구르는 고리 + 지붕 / 파편: 축 둘레로 튀는 작은 불덩이
// - 바닥: 태양 표면(구면)을 따라 납작하게 깔리며 퍼지는 연기(날아온 쪽으로 더 멀리). 줄기 밑동도 표면에 붙어 있다
// - 식으면서 노랑 → 주황 → 빨강 → 짙은 연기
// + 퐁당(crown): 맞은 자리 둘레로 태양색 방울이 왕관처럼 튀었다 다시 떨어짐
// + 충격파 고리: 태양 표면을 감싸며 퍼지는 고리 + 분출 줄기 중간에서 퍼지는 공중 고리(응결 고리)
// 태양이 큰 설정이라 폭발은 태양보다 작게(줄기 높이 ≈ 태양 반지름, 사용자 지시). 전부 인스턴스 구 하나 → 드로우콜 1

const YELLOW = new THREE.Color(0xfff27a);
const ORANGE = new THREE.Color(0xff9a1f);
const RED = new THREE.Color(0xe8451c);
const SMOKE = new THREE.Color(0x7a4a3a);

// 불 재질: 보는 쪽을 향한 가운데가 가장 뜨겁고(노랑) 가장자리로 갈수록 주황 → 빨강 → 연기(4단 카툰). aHeat가 낮을수록(식을수록) 어둡게
// 방울: 태양과 같은 3단 색(보는 쪽을 향할수록 밝게)
function dropMat() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uLit: { value: new THREE.Color(0xffd83d) },
      uMid: { value: new THREE.Color(0xffb726) },
      uDark: { value: new THREE.Color(0xf39a1c) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV;
      void main() {
        vec4 p = instanceMatrix * vec4(position, 1.0);
        vec4 mv = modelViewMatrix * p;
        vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uLit, uMid, uDark;
      varying vec3 vN; varying vec3 vV;
      void main() {
        float f = abs(dot(normalize(vN), normalize(vV)));
        vec3 c = f > 0.6 ? uLit : f > 0.3 ? uMid : uDark;
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

interface Drop {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  size: number;
  t: number;
  life: number;
  sink: number; // 태양에 다시 닿은 뒤 지난 시간(-1이면 아직)
}
interface WaveRing {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  t: number;
  life: number;
}
const DROPS = 16;

function fireMat() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uY: { value: YELLOW },
      uO: { value: ORANGE },
      uR: { value: RED },
      uS: { value: SMOKE },
    },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV;
      attribute float aHeat;
      varying float vHeat;
      void main() {
        vec4 p = vec4(position, 1.0);
        vec3 n = normal;
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
          n = mat3(instanceMatrix) * n;
        #endif
        vHeat = aHeat;
        vec4 mv = modelViewMatrix * p;
        vN = normalize(normalMatrix * n);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uY, uO, uR, uS;
      varying vec3 vN; varying vec3 vV;
      varying float vHeat;
      void main() {
        float f = (0.35 + 0.65 * abs(dot(normalize(vN), normalize(vV)))) * vHeat;
        vec3 c = f > 0.72 ? uY : f > 0.45 ? uO : f > 0.24 ? uR : uS;
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

const enum Kind {
  Stem,
  Cap,
  Dome,
  Ejecta,
  Base,
}
interface Puff {
  kind: Kind;
  a: number; // 줄기: 높이 비율 / 갓·지붕: 둘레 각도
  b: number; // 갓: 구르는 위상 / 지붕: 가운데서 떨어진 비율
  size: number;
  delay: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
}

const STEM = 12, CAP = 18, DOME = 6, EJECTA = 22, BASE = 18;
const N = STEM + CAP + DOME + EJECTA + BASE;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _a = new THREE.Vector3();
const _p = new THREE.Vector3();
const _tan = new THREE.Vector3();
const _d = new THREE.Vector3();
const _fl = new THREE.Vector3();
const _y = new THREE.Vector3(0, 1, 0);
const _z = new THREE.Vector3(0, 0, 1);

export class SunBlast {
  private puffs: Puff[] = [];
  private mesh: THREE.InstancedMesh;
  private heat: THREE.InstancedBufferAttribute;
  private t = 99;
  private k = 1;
  // 분출 축 좌표계: 원점(맞은 자리) + 축 + 수직 두 축
  private o = new THREE.Vector3();
  private ax = new THREE.Vector3();
  private u = new THREE.Vector3();
  private v = new THREE.Vector3();
  // 바닥 연기용: 태양 중심·반지름, 맞은 자리 법선, 표면 접선 두 축, 기운 쪽(접선)
  private c = new THREE.Vector3();
  private R = 1;
  private n = new THREE.Vector3();
  private t1 = new THREE.Vector3();
  private t2 = new THREE.Vector3();
  private lean = new THREE.Vector3();

  private drops: Drop[] = [];
  private dropMesh: THREE.InstancedMesh;
  private dropT = 99;
  private shell: WaveRing; // 태양 표면을 감싸며 퍼지는 고리
  private air: WaveRing; // 공중 응결 고리

  constructor(scene: THREE.Scene) {
    this.dropMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), dropMat(), DROPS);
    this.dropMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dropMesh.frustumCulled = false;
    this.dropMesh.visible = false;
    scene.add(this.dropMesh);
    for (let i = 0; i < DROPS; i++) this.drops.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), size: 1, t: 9, life: 1, sink: -1 });
    const ring = (tube: number): WaveRing => {
      const mat = waveMat();
      const mesh = new THREE.Mesh(new THREE.TorusGeometry(1, tube, 10, 72), mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 5;
      scene.add(mesh);
      return { mesh, mat, t: 99, life: 1 };
    };
    this.shell = ring(0.035);
    this.air = ring(0.03);

    const g = new THREE.IcosahedronGeometry(1, 2);
    this.heat = new THREE.InstancedBufferAttribute(new Float32Array(N).fill(1), 1);
    this.heat.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aHeat', this.heat);
    this.mesh = new THREE.InstancedMesh(g, fireMat(), N);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
    const add = (kind: Kind, n: number) => {
      for (let i = 0; i < n; i++) this.puffs.push({ kind, a: 0, b: 0, size: 1, delay: 0, life: 1, pos: new THREE.Vector3(), vel: new THREE.Vector3() });
    };
    add(Kind.Stem, STEM);
    add(Kind.Cap, CAP);
    add(Kind.Dome, DOME);
    add(Kind.Ejecta, EJECTA);
    add(Kind.Base, BASE);
  }

  // 퐁당: 맞은 자리 둘레로 태양색 방울이 왕관처럼 튀어 오른다(태양 쪽으로 다시 끌려 떨어짐)
  crown(center: THREE.Vector3, at: THREE.Vector3, R: number) {
    this.c.copy(center);
    this.R = R;
    const n = _a.subVectors(at, center).normalize();
    this.t1.crossVectors(n, Math.abs(n.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : _y).normalize();
    this.t2.crossVectors(n, this.t1);
    for (let i = 0; i < DROPS; i++) {
      const d = this.drops[i];
      const ang = (i / DROPS) * Math.PI * 2 + rand(-0.15, 0.15);
      _d.copy(this.t1).multiplyScalar(Math.cos(ang)).addScaledVector(this.t2, Math.sin(ang));
      d.pos.copy(at).addScaledVector(_d, rand(0.4, 0.7)).addScaledVector(n, 0.1);
      d.vel.copy(n).multiplyScalar(rand(5.5, 8.5)).addScaledVector(_d, rand(2.2, 3.6));
      d.size = rand(0.22, 0.38);
      d.t = -rand(0, 0.04);
      d.life = 1.6;
      d.sink = -1;
    }
    this.dropT = 0;
    this.dropMesh.visible = true;
  }

  // center: 태양 중심, at: 맞은 표면 자리, R: 태양 반지름, inDir: 날아온 방향(단위), k: 크기 배율, lean: 날아온 방향으로 기우는 정도
  fire(center: THREE.Vector3, at: THREE.Vector3, R: number, inDir: THREE.Vector3, k = 1, lean = 1.2) {
    const n = _a.subVectors(at, center).normalize();
    // 날아온 방향의 접선 성분(표면을 따라 미끄러지는 쪽)만큼 분출이 기운다
    const tan = _tan.copy(inDir).addScaledVector(n, -inDir.dot(n));
    this.ax.copy(n).addScaledVector(tan, lean).normalize();
    this.u.crossVectors(this.ax, Math.abs(this.ax.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
    this.v.crossVectors(this.ax, this.u);
    this.o.copy(at).addScaledVector(n, -R * 0.03); // 밑동은 표면에 살짝 묻히게(떠 보이지 않게)
    this.c.copy(center);
    this.R = R;
    this.n.copy(n);
    this.t1.crossVectors(n, Math.abs(n.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : _y).normalize();
    this.t2.crossVectors(n, this.t1);
    const tl = tan.length();
    if (tl > 1e-4) this.lean.copy(tan).divideScalar(tl);
    else this.lean.set(0, 0, 0);
    this.k = k;
    this.t = 0;
    this.shell.t = 0;
    this.shell.life = 1.1;
    this.air.t = 0;
    this.air.life = 0.8;
    let i = 0;
    for (const p of this.puffs) {
      switch (p.kind) {
        case Kind.Stem: {
          const f = i / (STEM - 1);
          p.a = f;
          p.size = (2.6 - f * 0.9) * rand(0.85, 1.15);
          p.delay = f * 0.22;
          p.life = rand(2.3, 2.8);
          p.b = rand(0, Math.PI * 2);
          break;
        }
        case Kind.Cap: {
          const j = i - STEM;
          p.a = (j / CAP) * Math.PI * 2 + rand(-0.12, 0.12);
          p.b = rand(-0.6, 0.6);
          p.size = rand(2.3, 3.1);
          p.delay = rand(0.12, 0.22);
          p.life = rand(2.5, 3.1);
          break;
        }
        case Kind.Dome: {
          p.a = rand(0, Math.PI * 2);
          p.b = rand(0.2, 0.9);
          p.size = rand(3, 4.2);
          p.delay = rand(0.1, 0.2);
          p.life = rand(2.4, 3);
          break;
        }
        case Kind.Ejecta: {
          // 축 둘레 원뿔로, 기운 쪽(날아온 방향)으로 더 쏠려 멀리
          _p.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
          p.vel.copy(this.ax).multiplyScalar(1.1).addScaledVector(_p, 0.8).addScaledVector(tan, 0.6).normalize().multiplyScalar(rand(14, 34) * k);
          p.pos.copy(this.o);
          p.size = rand(0.8, 1.7);
          p.delay = rand(0, 0.08);
          p.life = rand(0.7, 1.2);
          break;
        }
        case Kind.Base: {
          const j = i - STEM - CAP - DOME - EJECTA;
          p.a = (j / BASE) * Math.PI * 2 + rand(-0.15, 0.15);
          p.b = rand(0.75, 1.1); // 퍼지는 거리 비율
          p.size = rand(1.6, 2.4);
          p.delay = rand(0.02, 0.12);
          p.life = rand(2.6, 3.3);
          break;
        }
      }
      i++;
    }
    this.mesh.visible = true;
  }

  update(dt: number) {
    this.updateDrops(dt);
    this.updateRings(dt);
    if (this.t > 4) return;
    this.t += dt;
    const k = this.k, t = this.t;
    // 줄기 높이·갓 크기(빠르게 솟고 천천히 멈춤)
    const H = 22 * k * (1 - Math.exp(-t * 3.2));
    const ringR = k * (2.5 + 6 * (1 - Math.exp(-t * 1.8)));
    const tube = ringR * 0.38;
    const roll = t * 2.6; // 갓 고리가 바깥으로 말려 구른다
    const grow = ringR / (8.5 * k);
    let alive = false;
    for (let i = 0; i < N; i++) {
      const p = this.puffs[i];
      const lt = t - p.delay;
      let sc = 0, heat = 1;
      let flat: THREE.Vector3 | null = null;
      _p.copy(this.o);
      if (lt > 0 && lt < p.life) {
        alive = true;
        const e = lt / p.life;
        // 뿅 부풀고(살짝 넘침) 끝에서 오므라듦
        const env = lt < 0.12 ? (lt / 0.12) * 1.15 : lt < 0.25 ? 1.15 - ((lt - 0.12) / 0.13) * 0.15 : e > 0.75 ? 1 - ((e - 0.75) / 0.25) ** 1.5 : 1;
        switch (p.kind) {
          case Kind.Stem: {
            _p.addScaledVector(this.ax, H * p.a * 0.92)
              .addScaledVector(this.u, Math.sin(t * 3 + p.b) * 0.5 * k)
              .addScaledVector(this.v, Math.cos(t * 2.3 + p.b) * 0.5 * k);
            sc = p.size * k * env * (1 + lt * 0.15);
            heat = 1.45 - lt * 0.5 - p.a * 0.15;
            break;
          }
          case Kind.Cap: {
            const ph = p.b + roll;
            const rr = ringR + tube * Math.cos(ph);
            _p.addScaledVector(this.ax, H + tube * Math.sin(ph))
              .addScaledVector(this.u, Math.cos(p.a) * rr)
              .addScaledVector(this.v, Math.sin(p.a) * rr);
            sc = p.size * k * env * (0.7 + 0.5 * grow);
            heat = 1.5 - lt * 0.45 - (Math.cos(ph) > 0 ? 0.15 : 0); // 바깥 테두리가 먼저 식는다
            break;
          }
          case Kind.Dome: {
            const r = ringR * 0.45 * p.b;
            _p.addScaledVector(this.ax, H + tube * 0.9)
              .addScaledVector(this.u, Math.cos(p.a) * r)
              .addScaledVector(this.v, Math.sin(p.a) * r);
            sc = p.size * k * env * (0.8 + 0.4 * grow);
            heat = 1.55 - lt * 0.42;
            break;
          }
          case Kind.Ejecta: {
            p.vel.multiplyScalar(Math.exp(-dt * 2.2));
            p.pos.addScaledVector(p.vel, dt);
            _p.copy(p.pos);
            sc = p.size * k * env;
            heat = 1.4 - e * 1.1;
            break;
          }
          case Kind.Base: {
            // 구면을 따라 바깥으로 퍼진다(날아온 쪽으로 더 멀리). 납작하게 깔림
            _d.copy(this.t1).multiplyScalar(Math.cos(p.a)).addScaledVector(this.t2, Math.sin(p.a));
            const reach = 9 * k * p.b * (1 + 0.6 * _d.dot(this.lean)) * (1 - Math.exp(-lt * 2.4));
            const ang = reach / this.R;
            flat = _fl.copy(this.n).multiplyScalar(Math.cos(ang)).addScaledVector(_d, Math.sin(ang)).normalize();
            sc = p.size * k * env * (0.6 + 0.6 * (1 - Math.exp(-lt * 2)));
            _p.copy(this.c).addScaledVector(flat, this.R + sc * 0.3);
            heat = 1.15 - lt * 0.6;
            break;
          }
        }
      }
      if (flat) {
        // 표면 법선 쪽으로 납작한 타원
        _q.setFromUnitVectors(_y, flat);
        _m.compose(_p, _q, _s.set(Math.max(0.0001, sc), Math.max(0.0001, sc * 0.45), Math.max(0.0001, sc)));
      } else {
        _q.identity();
        _m.compose(_p, _q, _s.setScalar(Math.max(0.0001, sc)));
      }
      this.mesh.setMatrixAt(i, _m);
      this.heat.setX(i, Math.max(0.15, heat));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.heat.needsUpdate = true;
    if (!alive && t > 0.5) {
      this.mesh.visible = false;
      this.t = 99;
    }
  }

  private updateDrops(dt: number) {
    if (this.dropT > 3) return;
    this.dropT += dt;
    let alive = false;
    for (let i = 0; i < DROPS; i++) {
      const d = this.drops[i];
      d.t += dt;
      let sc = 0;
      if (d.t > 0 && d.t < d.life) {
        // 태양 중심 쪽으로 끌림(물방울이 다시 떨어지듯)
        _d.subVectors(this.c, d.pos).normalize();
        d.vel.addScaledVector(_d, 16 * dt);
        d.pos.addScaledVector(d.vel, dt);
        // 표면에 다시 닿으면 그대로 가라앉으며 0.1초 동안 오므라들어 쏙(뚝 꺼지면 어색함)
        if (d.sink < 0 && d.t > 0.15 && d.pos.distanceTo(this.c) < this.R) d.sink = 0;
        if (d.sink >= 0) d.sink += dt;
        if (d.sink > 0.1) d.t = d.life;
        else {
          alive = true;
          sc = d.size * Math.min(1, d.t / 0.06) * (d.sink >= 0 ? 1 - d.sink / 0.1 : 1);
        }
      }
      // 날아가는 쪽으로 늘어난 물방울
      const sp = d.vel.length();
      if (sc > 0 && sp > 0.01) _q.setFromUnitVectors(_y, _fl.copy(d.vel).divideScalar(sp));
      else _q.identity();
      const st = 1 + Math.min(1.2, sp * 0.12);
      _m.compose(d.pos, _q, _s.set(Math.max(0.0001, sc / Math.sqrt(st)), Math.max(0.0001, sc * st), Math.max(0.0001, sc / Math.sqrt(st))));
      this.dropMesh.setMatrixAt(i, _m);
    }
    this.dropMesh.instanceMatrix.needsUpdate = true;
    if (!alive && this.dropT > 0.2) ((this.dropMesh.visible = false), (this.dropT = 99));
  }

  // 충격파 고리: 표면 고리는 맞은 자리에서 구를 감싸며 위도선처럼 퍼지고, 공중 고리는 줄기 중간에서 수평으로 확 퍼진다
  private updateRings(dt: number) {
    for (const r of [this.shell, this.air]) {
      if (r.t >= r.life) {
        r.mesh.visible = false;
        continue;
      }
      r.t += dt;
      const e = Math.min(1, r.t / r.life);
      r.mesh.visible = e < 1;
      r.mat.uniforms.uOpacity.value = (1 - e) ** 1.5 * 0.85;
      const ease = 1 - (1 - e) ** 2.2;
      if (r === this.shell) {
        const th = 0.12 + ease * 1.25; // 맞은 자리에서 잰 각도(라디안)
        r.mesh.position.copy(this.c).addScaledVector(this.n, this.R * 1.02 * Math.cos(th));
        r.mesh.quaternion.setFromUnitVectors(_z, this.n);
        r.mesh.scale.setScalar(this.R * 1.02 * Math.sin(th));
      } else {
        r.mesh.position.copy(this.o).addScaledVector(this.ax, 22 * this.k * 0.45 * (1 - Math.exp(-r.t * 3.2)));
        r.mesh.quaternion.setFromUnitVectors(_z, this.ax);
        r.mesh.scale.setScalar(Math.max(0.01, this.k * (3 + 15 * ease)));
      }
    }
  }

  reset() {
    this.t = 99;
    this.mesh.visible = false;
    this.dropT = 99;
    this.dropMesh.visible = false;
    for (const r of [this.shell, this.air]) ((r.t = 99), (r.mesh.visible = false));
  }
}
