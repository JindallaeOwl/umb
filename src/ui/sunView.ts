import * as THREE from 'three';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { clamp } from '../core/pool';
import { tuning } from '../debug/tuning';

// 일시정지 동안 카메라가 원래 눈 자리에서 태양 앞까지 쭉 날아간다. 태양은 화면 왼쪽에 크게, 오른쪽은 글자 자리
// 무겁게 떠나 확 빨려 가고, 살짝 지나쳤다가 쫀득하게 달라붙는다. 돌아올 땐 지나치지 않고 원래 시점에 딱 맞는다
export class SunView {
  /** 0 = 원래 시점, 1 = 태양 앞(튕길 땐 조금 넘는다) */
  k = 0;
  private v = 0;
  private aim = 0; // 스프링이 따라가는 목표. 천천히 움직이기 시작해야 첫 순간이 무겁다
  private lift = 0;

  constructor(private phys: Physics) {}

  /** 열 때 한 번: 벽에 가리면 얼마나 떠올라야 태양이 보이는지 */
  start(eye: THREE.Vector3, sun: THREE.Vector3) {
    if (this.k > 0.01) return;
    this.lift = 0;
    for (; this.lift < 16; this.lift += 1) {
      _p.copy(eye);
      _p.y += this.lift;
      _d.subVectors(sun, _p);
      const len = Math.min(45, _d.length());
      _d.normalize();
      if (!this.phys.world.castRay(new RAPIER.Ray(_p, _d), len, true, undefined, GROUPS.camera)) break;
    }
    if (this.lift > 0) this.lift += 0.8; // 벽 윗단을 스치지 않게
  }

  update(dt: number, open: boolean) {
    const T = tuning.menu;
    this.aim = clamp(this.aim + (open ? dt / T.heavy : -dt / 0.26), 0, 1);
    const goal = this.aim * this.aim * (3 - 2 * this.aim);
    const w = open ? T.snap : 17, z = open ? T.damp : 1;
    const n = Math.ceil(dt / 0.006), h = dt / Math.max(1, n);
    for (let i = 0; i < n; i++) {
      this.v += (w * w * (goal - this.k) - 2 * z * w * this.v) * h;
      this.k += this.v * h;
    }
    if (!open && this.aim === 0 && this.k < 0.003) this.k = this.v = 0;
    if (!open) this.k = Math.max(0, this.k);
  }

  /** 카메라 자리·방향·시야를 k만큼 태양 쪽으로 섞는다. fov는 원래 시야 */
  apply(cam: THREE.PerspectiveCamera, sun: THREE.Vector3, fov: number) {
    const T = tuning.menu, k = this.k;
    const yaw = cam.rotation.y, pitch = cam.rotation.x, roll = cam.rotation.z;
    _eye.copy(cam.position);
    _d.subVectors(_eye, sun);
    const d0 = Math.max(_d.length(), 1);
    _d.normalize(); // 태양 → 눈
    // 떠오른 다음에 나아간다
    const go = this.lift > 0 ? Math.max(0, (k - 0.1) / 0.9) : k;
    // 거리는 비율로 줄여야 커지는 속도가 고르게 느껴진다
    cam.position.copy(sun).addScaledVector(_d, d0 * Math.pow(T.dist / d0, go));
    cam.position.y += this.lift * Math.min(1, Math.max(0, k) / 0.1) * Math.max(0, 1 - go);

    // 태양이 왼쪽에 오도록 오른쪽을 본다. 고개를 조금 기울여 비스듬한 화면
    const end = T.fov, half = Math.tan((end * Math.PI) / 360);
    const side = Math.atan(half * cam.aspect * T.side);
    _m.lookAt(_o.set(0, 0, 0), _t.copy(_d).negate(), UP);
    _q.setFromRotationMatrix(_m);
    _q.multiply(_r.setFromAxisAngle(Y, -side)).multiply(_r.setFromAxisAngle(X, Math.atan(half * T.down)));
    _q.multiply(_r.setFromAxisAngle(Z, (T.tilt * Math.PI) / 180));
    _e.setFromQuaternion(_q, 'YXZ');
    let dy = (_e.y - yaw) % (Math.PI * 2);
    if (dy > Math.PI) dy -= Math.PI * 2;
    if (dy < -Math.PI) dy += Math.PI * 2;
    // 많이 돌 때 지나치는 각도까지 커지지 않게
    const over = Math.max(0, k - 1), kr = Math.min(k, 1);
    const by = dy * kr + clamp(dy * over, -0.07, 0.07), bp = (_e.x - pitch) * kr + clamp((_e.x - pitch) * over, -0.05, 0.05);
    cam.rotation.set(pitch + bp, yaw + by, roll + (_e.z - roll) * k, 'YXZ');
    cam.fov = fov + (end - fov) * k;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0), Y = UP, Z = new THREE.Vector3(0, 0, 1);
const _p = new THREE.Vector3(), _d = new THREE.Vector3(), _eye = new THREE.Vector3(), _t = new THREE.Vector3(), _o = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _r = new THREE.Quaternion(), _e = new THREE.Euler();
