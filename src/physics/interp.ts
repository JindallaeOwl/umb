import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';

// 물리(60Hz)와 화면(가변 주사율) 사이를 보간한다
export class Interp {
  readonly prevP = new THREE.Vector3();
  readonly currP = new THREE.Vector3();
  readonly prevQ = new THREE.Quaternion();
  readonly currQ = new THREE.Quaternion();

  constructor(
    public body: RAPIER.RigidBody,
    public obj: THREE.Object3D,
  ) {
    this.snap();
  }

  record() {
    this.prevP.copy(this.currP);
    this.prevQ.copy(this.currQ);
    const t = this.body.translation();
    const r = this.body.rotation();
    this.currP.set(t.x, t.y, t.z);
    this.currQ.set(r.x, r.y, r.z, r.w);
  }

  snap() {
    const t = this.body.translation();
    const r = this.body.rotation();
    this.currP.set(t.x, t.y, t.z);
    this.currQ.set(r.x, r.y, r.z, r.w);
    this.prevP.copy(this.currP);
    this.prevQ.copy(this.currQ);
  }

  apply(alpha: number) {
    this.obj.position.lerpVectors(this.prevP, this.currP, alpha);
    this.obj.quaternion.slerpQuaternions(this.prevQ, this.currQ, alpha);
  }
}
