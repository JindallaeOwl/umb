import * as THREE from 'three';
import { damp } from '../core/pool';
import { tuning } from '../debug/tuning';

// 트라우마 방식 카메라 흔들림 + FOV 킥. 히트스톱 중에도 실제 시간으로 움직인다.
export class CameraFX {
  private trauma = 0;
  private fovKick = 0;
  private t = 0;
  chargeNarrow = 0;
  /** 나는 속도로 넓어지는 시야(도) */
  speedFov = 0;
  /** 쓰러진 정도(0 서 있음 ~ 1 옆으로 누움): game.ts가 카메라에 얹는다 */
  fall = 0;
  // 맞아서 움찔: 앞뒤(x)·좌우(z) 꺾임 스프링
  private flX = 0;
  private flZ = 0;
  private flVX = 0;
  private flVZ = 0;

  /** 맞은 쪽으로 화면이 짧게 꺾였다 돌아온다. x + = 뒤로 젖혀짐, z + = 왼쪽으로 기울어짐 */
  flinch(x: number, z: number) {
    const k = tuning.health.camKick;
    this.flVX += x * k;
    this.flVZ += z * k;
  }
  readonly offset = new THREE.Vector3();
  readonly rot = new THREE.Euler();

  addTrauma(v: number) {
    if (!tuning.fx.shake) return;
    this.trauma = Math.min(1, this.trauma + v);
  }

  kick(deg: number) {
    if (!tuning.fx.fovKick) return;
    this.fovKick = Math.max(this.fovKick, deg);
  }

  update(realDt: number) {
    this.t += realDt;
    this.trauma = Math.max(0, this.trauma - realDt * 1.7);
    this.fovKick = damp(this.fovKick, 0, 9, realDt);
    const s = this.trauma * this.trauma * tuning.fx.shakeMax;
    const t = this.t * 38;
    const n = (a: number, b: number, c: number) => Math.sin(t * a + c) * 0.6 + Math.sin(t * b + c * 2.3) * 0.4;
    this.offset.set(n(1.1, 2.3, 0.3) * 0.12 * s, n(1.3, 2.9, 1.7) * 0.12 * s, 0);
    const dt = Math.min(realDt, 1 / 30);
    this.flVX += (-this.flX * 220 - this.flVX * 19) * dt;
    this.flX += this.flVX * dt;
    this.flVZ += (-this.flZ * 220 - this.flVZ * 19) * dt;
    this.flZ += this.flVZ * dt;
    this.rot.set(n(0.9, 2.1, 4.1) * 0.05 * s + this.flX, n(1.2, 1.9, 2.6) * 0.05 * s, n(1.0, 2.6, 5.3) * 0.08 * s + this.flZ);
  }

  fovOffset() {
    return this.fovKick + this.speedFov - this.chargeNarrow * 7;
  }
}
