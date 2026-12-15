import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { paint } from '../render/toon';
import { parts as batch } from '../render/parts';
import { tuning } from '../debug/tuning';
import { clamp, rand } from '../core/pool';
import type { Dummy } from './dummy';

// 고블린의 칼: 짧고 두툼한 카툰 칼. 손끝(팔 뼈 아래쪽)에 붙고, 날아갈 때 손을 떠나 바닥에 떨어진다(플레이어는 못 줍는다)
let geo: THREE.BufferGeometry | null = null;
function knifeGeometry() {
  if (geo) return geo;
  // 칼날: 배가 불룩한 짧은 날(+y가 칼끝, 나중에 뒤집는다)
  const s = new THREE.Shape();
  s.moveTo(-0.032, 0);
  s.lineTo(-0.036, 0.2);
  s.quadraticCurveTo(-0.03, 0.29, 0.012, 0.33);
  s.quadraticCurveTo(0.075, 0.24, 0.058, 0.12);
  s.quadraticCurveTo(0.05, 0.05, 0.04, 0);
  s.closePath();
  const blade = new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.009, bevelSize: 0.007, bevelSegments: 1, curveSegments: 5 });
  blade.translate(0, 0.02, -0.006);
  const guard = new THREE.CapsuleGeometry(0.02, 0.1, 3, 8).rotateZ(Math.PI / 2).translate(0.004, 0.005, 0);
  const grip = new THREE.CylinderGeometry(0.02, 0.024, 0.13, 8).translate(0, -0.065, 0);
  const pommel = new THREE.SphereGeometry(0.03, 8, 6).translate(0, -0.14, 0);
  const parts = ([[blade, 0xdfe8ee], [guard, 0xe0a93a], [grip, 0x7a3f24], [pommel, 0xe0a93a]] as const).map(([g, c]) => {
    const n = g.index ? g.toNonIndexed() : g;
    n.deleteAttribute('uv');
    return paint(n, c);
  });
  geo = mergeGeometries(parts)!;
  geo.rotateZ(Math.PI); // 날이 팔 방향(-y)
  geo.rotateY(Math.PI / 2); // 날 면이 옆을 보게
  return geo;
}

const LIE = 6; // 떨어진 칼이 남아 있는 시간(초)
const VANISH = 0.16; // 뿅 사라지는 시간(초)
const GRAV = 18;
const LOW = 0.035; // 누운 칼의 높이(m)
const _Y = new THREE.Vector3(0, 1, 0);
const _Z = new THREE.Vector3(0, 0, 1);
const _u = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _y = new THREE.Quaternion();
const _l = new THREE.Quaternion();

export class Knife {
  held = true;
  readonly pivot = new THREE.Object3D(); // 손에 붙는 자리(돌리면 칼 각도)
  private mesh: THREE.Object3D;
  private v = new THREE.Vector3();
  private spin = new THREE.Vector3();
  private phase: 'spin' | 'hop' | 'lie' = 'spin'; // 빙글 → 마지막으로 튀며 눕기 → 바닥
  private t = 0; // 지금 단계가 시작된 뒤 시간
  private hopT = 0.3;
  private q0 = new THREE.Quaternion();
  private q1 = new THREE.Quaternion();
  private yawQ = new THREE.Quaternion();
  private layQ = new THREE.Quaternion();
  private side = 1;
  private poofed = false;
  /** 바닥에 떨어진 칼이 사라지는 순간 */
  onPoof?: (at: THREE.Vector3) => void;
  private age = -1; // 떨어진 뒤 시간(<0 이면 손에 있거나 치워 둠)

  constructor(d: Dummy, private scene: THREE.Scene) {
    this.mesh = batch.part(knifeGeometry(), { outline: 0.012, cast: false, receive: false });
    this.pivot.position.set(0, -(d.sp.armLen / 2) * d.k, 0);
    d.handBone.add(this.pivot);
    this.attach();
  }

  attach() {
    if (this.age >= 0 && !this.poofed) this.poof(); // 아직 바닥에 있는데 주인이 다시 등장
    this.held = true;
    this.age = -1;
    this.pivot.add(this.mesh);
    this.mesh.position.set(0, -0.03, 0);
    this.mesh.quaternion.identity();
    this.mesh.scale.setScalar(tuning.goblin.knifeSize);
    this.mesh.visible = true;
  }

  hide() {
    this.mesh.visible = false;
    this.age = -1;
  }

  tip(out: THREE.Vector3) {
    return this.mesh.localToWorld(out.set(0, -0.34, 0));
  }

  /** 손에서 놓침: 튕겨 올라 빙글 돌다 바닥에 떨어진다 */
  drop(vel: THREE.Vector3) {
    if (!this.held) return;
    this.held = false;
    this.phase = 'spin';
    this.poofed = false;
    this.age = 0;
    this.scene.attach(this.mesh);
    this.mesh.scale.setScalar(tuning.goblin.knifeSize);
    this.v.set(vel.x * 0.15 + rand(-1, 1), rand(3.5, 5), vel.z * 0.15 + rand(-1, 1));
    this.spin.set(rand(8, 16), rand(-5, 5), rand(-6, 6));
  }

  step(dt: number) {
    if (this.age < 0) return;
    this.age += dt;
    const m = this.mesh;
    if (this.phase === 'lie') {
      // 미끄러지다 멈추며, 칼끝이 달그락 들썩이고 잦아든다
      this.t += dt;
      const f = Math.exp(-9 * dt);
      this.v.x *= f;
      this.v.z *= f;
      m.position.x += this.v.x * dt;
      m.position.z += this.v.z * dt;
      const a = 0.3 * Math.exp(-9 * this.t) * Math.abs(Math.sin(this.t * 24));
      m.quaternion.setFromAxisAngle(_Z, this.side * a).premultiply(this.yawQ).multiply(this.layQ);
      m.position.y = LOW + Math.sin(a) * 0.17; // 손잡이 끝이 바닥에 닿은 채 칼끝만 들린다
    } else {
      this.v.y -= GRAV * dt;
      m.position.addScaledVector(this.v, dt);
      if (this.phase === 'spin') {
        m.rotateX(this.spin.x * dt);
        m.rotateY(this.spin.y * dt);
      } else {
        // 마지막으로 튀는 동안 돌면서 눕는다: 닿는 순간엔 이미 누워 있다
        this.t += dt;
        const u = clamp(this.t / this.hopT, 0, 1);
        m.quaternion.slerpQuaternions(this.q0, this.q1, 1 - (1 - u) * (1 - u));
      }
      // 칼끝이나 손잡이가 먼저 닿는 높이(서 있으면 높고 누우면 낮다)
      const uy = _u.set(0, 1, 0).applyQuaternion(m.quaternion).y;
      const low = this.phase === 'hop' ? LOW : Math.max(0.34 * uy, -0.17 * uy) + LOW;
      if (m.position.y < low && this.v.y < 0) {
        m.position.y = low;
        if (this.phase === 'hop') {
          this.phase = 'lie';
          this.t = 0;
        } else {
          this.v.set(this.v.x * 0.6, Math.max(2, -this.v.y * 0.36), this.v.z * 0.6);
          this.spin.multiplyScalar(0.7);
          if (this.v.y < 3.2) this.lastHop();
        }
      }
    }
    // 뿅: 살짝 부풀었다 흰 연기 속으로 쏙
    const left = LIE - this.age;
    if (left <= 0) this.hide();
    else if (left < VANISH) {
      if (!this.poofed) this.poof();
      const u = 1 - left / VANISH;
      m.scale.setScalar(tuning.goblin.knifeSize * Math.max(0.001, u < 0.35 ? 1 + u * 0.7 : 1.245 * (1 - (u - 0.35) / 0.65)));
    }
  }

  // 마지막 튀기: 지금 향한 쪽 그대로, 덜 도는 면으로 눕게 정한다
  private lastHop() {
    const m = this.mesh;
    this.phase = 'hop';
    this.t = 0;
    const h = Math.max(0, m.position.y - LOW);
    this.hopT = (this.v.y + Math.sqrt(this.v.y * this.v.y + 2 * GRAV * h)) / GRAV;
    this.q0.copy(m.quaternion);
    _u.set(0, 1, 0).applyQuaternion(m.quaternion);
    let best = -1;
    for (const side of [1, -1]) {
      _y.setFromAxisAngle(_Y, Math.atan2(side * _u.z, -side * _u.x));
      _l.setFromAxisAngle(_Z, (side * Math.PI) / 2);
      _q.multiplyQuaternions(_y, _l);
      const d = Math.abs(_q.dot(this.q0));
      if (d <= best) continue;
      best = d;
      this.side = side;
      this.yawQ.copy(_y);
      this.layQ.copy(_l);
      this.q1.copy(_q);
    }
  }

  private poof() {
    this.poofed = true;
    this.onPoof?.(this.mesh.localToWorld(_u.set(0, -0.09, 0))); // 칼 한가운데
  }
}
