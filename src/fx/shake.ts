import * as THREE from 'three';
import { damp } from '../core/pool';
import { tuning } from '../debug/tuning';

// 트라우마 방식 카메라 흔들림 + FOV 킥. 히트스톱 중에도 실제 시간으로 움직인다.
export class CameraFX {
  private trauma = 0;
  private fovKick = 0;
  private t = 0;
  chargeNarrow = 0;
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
    this.rot.set(n(0.9, 2.1, 4.1) * 0.05 * s, n(1.2, 1.9, 2.6) * 0.05 * s, n(1.0, 2.6, 5.3) * 0.08 * s);
  }

  fovOffset() {
    return this.fovKick - this.chargeNarrow * 7;
  }
}
