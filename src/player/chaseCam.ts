import * as THREE from 'three';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { tuning } from '../debug/tuning';
import { clamp } from '../core/pool';
import { hillTop } from '../world/field';

// 제트팩을 쓰는 동안의 3인칭 카메라. 마우스가 돌리는 시점은 그대로 두고 자리만 눈에서 뒤로 뺀다.
// 그래서 1인칭과 조준 방향이 늘 같고, 때리거나 잡을 때 눈으로 쓱 들어갔다 나올 수 있다
export class ChaseCam {
  /** 0 = 눈(1인칭), 1 = 뒤로 다 빠짐 */
  k = 0;
  /** 눈에서 떨어진 거리(m) */
  dist = 0;
  /** 몸을 그려도 될 만큼 떨어졌나(경계에서 깜빡이지 않게 켜고 끄는 거리가 다르다) */
  clear = false;
  private room = 1; // 벽에 막혀 당겨진 비율
  private roomV = 0;
  private ball = new RAPIER.Ball(0.12);

  constructor(private phys: Physics) {}

  /** pos: 눈 자리를 받아 카메라 자리로 바꾼다. hurry: 때리거나 잡아서 서둘러 들어갈 때 */
  update(dt: number, want: boolean, hurry: boolean, pos: THREE.Vector3, fwd: THREE.Vector3, boost: number) {
    const J = tuning.jet;
    this.k = clamp(this.k + (want ? dt / J.camOut : -dt / (hurry ? J.camHit : J.camIn)), 0, 1);
    this.dist = 0;
    if (this.k <= 0) {
      this.room = 1;
      this.roomV = 0;
      this.clear = false;
      return;
    }
    const e = this.k * this.k * (3 - 2 * this.k);
    _o.copy(fwd).multiplyScalar(-(J.camDist + boost * 1.1) * e);
    _o.y += J.camUp * e;
    // 머리를 뚫고 나오지 않게 오른쪽 어깨 너머로 돌아 나온다
    const l = Math.hypot(fwd.x, fwd.z) || 1, side = Math.sin(e * Math.PI) * 0.7;
    _o.x += (-fwd.z / l) * side;
    _o.z += (fwd.x / l) * side;
    // 바닥에 닿을 땐 당겨지지 않고 바닥을 따라 미끄러진다
    _o.y = Math.max(_o.y, hillTop(pos.x + _o.x, pos.z + _o.z) + 0.3 - pos.y);
    const hit = this.phys.world.castShape(pos, NO_ROT, _o, this.ball, 0, 1, false, RAPIER.QueryFilterFlags.ONLY_FIXED, GROUPS.camera);
    const free = hit ? hit.time_of_impact : 1;
    // 막히면 빠르게, 트이면 천천히. 한 프레임에 확 당기면 1인칭으로 튀는 것처럼 보인다(스치기만 해도 뚝뚝거렸음)
    const w = free < this.room ? 15 : 3.5, n = Math.ceil(dt / 0.009), h = dt / Math.max(1, n);
    for (let i = 0; i < n; i++) {
      this.roomV += (w * w * (free - this.room) - 2 * w * this.roomV) * h;
      this.room = clamp(this.room + this.roomV * h, 0, 1);
    }
    _o.multiplyScalar(this.room);
    this.dist = _o.length();
    this.clear = this.dist > (this.clear ? 0.85 : 1.1);
    pos.add(_o);
    pos.y = Math.max(pos.y, hillTop(pos.x, pos.z) + 0.25);
  }
}

const _o = new THREE.Vector3();
const NO_ROT = { x: 0, y: 0, z: 0, w: 1 };
