import * as THREE from 'three';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import type { Input } from '../core/input';
import { tuning } from '../debug/tuning';
import { clamp } from '../core/pool';
import { level } from '../world/level';

const HALF_HEIGHT = 0.55;
const RADIUS = 0.35;
const EYE = 0.7; // 캡슐 중심에서 눈까지
const START = new THREE.Vector3(level.start[0], HALF_HEIGHT + RADIUS + 0.02, level.start[1]);

export class Player {
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  private cc: RAPIER.KinematicCharacterController;
  yaw = 0;
  pitch = 0;
  readonly vel = new THREE.Vector3();
  grounded = false;
  speedScale = 1;
  /** 잡은 것이 벽에 막혔을 때 다음 스텝에 몸을 뒤로 미는 양(m). 들고 벽으로 걸어가면 든 것이 먼저 닿아 더 못 간다 */
  readonly pushBack = new THREE.Vector3();
  /** 대시를 시작할 때 */
  onDash?: () => void;
  /** 쓰러져 있는 동안: 조작을 받지 않는다 */
  down = false;
  private dashAge = 9;
  private shoveT = 0;
  private dashLeft = 0;
  private dashCd = 0;
  private dashDir = new THREE.Vector3();
  private prevP = new THREE.Vector3();
  private currP = new THREE.Vector3();

  constructor(phys: Physics) {
    const w = phys.world;
    this.body = w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(START.x, START.y, START.z));
    this.collider = w.createCollider(RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS).setCollisionGroups(GROUPS.player), this.body);
    phys.own(this.collider, { kind: 'player' });
    this.cc = w.createCharacterController(0.02);
    this.cc.enableAutostep(0.35, 0.2, false);
    this.cc.enableSnapToGround(0.3);
    this.cc.setApplyImpulsesToDynamicBodies(true);
    this.cc.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    this.currP.copy(START);
    this.prevP.copy(START);
  }

  look(dx: number, dy: number) {
    const s = tuning.player.mouseSensitivity;
    this.yaw -= dx * s;
    this.pitch = clamp(this.pitch - dy * s, -1.45, 1.45);
  }

  forward(out: THREE.Vector3) {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }

  flatForward(out: THREE.Vector3) {
    return out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  // 화면 기준 왼쪽
  left(out: THREE.Vector3) {
    return out.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));
  }

  eye(out: THREE.Vector3, alpha = 1) {
    return out.lerpVectors(this.prevP, this.currP, alpha).setY(out.y + EYE);
  }

  get position() {
    return this.currP;
  }

  get horizontalSpeed() {
    return Math.hypot(this.vel.x, this.vel.z);
  }

  /** 대시 무적 시간 안인가 */
  get dodging() {
    return this.dashAge < tuning.health.dashSafe;
  }

  /** 맞아서 밀려남: 잠깐 조작이 덜 먹는다 */
  shove(v: THREE.Vector3) {
    this.vel.x = v.x;
    this.vel.z = v.z;
    if (v.y > 0) this.vel.y = Math.max(this.vel.y, v.y);
    this.dashLeft = 0;
    this.shoveT = 0.25;
  }

  fixedUpdate(dt: number, input: Input) {
    const p = tuning.player;
    const a = input.axis();
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    // 입력을 시점 방향으로 돌린다
    const wish = new THREE.Vector3(a.x * cos + a.z * sin, 0, -a.x * sin + a.z * cos);
    if (this.down) wish.set(0, 0, 0);
    if (wish.lengthSq() > 1) wish.normalize();

    this.dashCd -= dt;
    this.dashAge += dt;
    this.shoveT -= dt;
    if (input.consumePressed('dash') && this.dashCd <= 0 && !this.down) {
      this.dashAge = 0;
      this.dashDir.copy(wish.lengthSq() > 0.01 ? wish : this.flatForward(new THREE.Vector3())).normalize();
      this.dashLeft = p.dashTime;
      this.dashCd = p.dashCooldown;
      this.onDash?.();
    }

    if (this.dashLeft > 0) {
      this.dashLeft -= dt;
      this.vel.x = this.dashDir.x * p.dashSpeed;
      this.vel.z = this.dashDir.z * p.dashSpeed;
    } else {
      const target = wish.multiplyScalar(p.speed * this.speedScale);
      const accel = (this.grounded ? p.accel : p.airAccel) * (this.shoveT > 0 ? 0.3 : 1) * dt;
      const dx = target.x - this.vel.x;
      const dz = target.z - this.vel.z;
      const len = Math.hypot(dx, dz);
      const k = len > accel ? accel / len : 1;
      this.vel.x += dx * k;
      this.vel.z += dz * k;
    }

    if (this.grounded && input.consumePressed('jump') && !this.down) this.vel.y = p.jumpSpeed;
    this.vel.y -= p.gravity * dt;

    const desired = { x: this.vel.x * dt + this.pushBack.x, y: this.vel.y * dt, z: this.vel.z * dt + this.pushBack.z };
    this.pushBack.set(0, 0, 0);
    this.cc.computeColliderMovement(this.collider, desired, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, GROUPS.player);
    const m = this.cc.computedMovement();
    this.grounded = this.cc.computedGrounded();
    if (this.grounded && this.vel.y < 0) this.vel.y = -0.5;
    if (!this.grounded && m.y > desired.y + 1e-4 && this.vel.y > 0) this.vel.y = 0; // 천장

    const t = this.body.translation();
    const next = { x: t.x + m.x, y: t.y + m.y, z: t.z + m.z };
    this.body.setNextKinematicTranslation(next);
    this.prevP.copy(this.currP);
    this.currP.set(next.x, next.y, next.z);
  }

  reset() {
    this.body.setTranslation(START, true);
    this.currP.copy(START);
    this.prevP.copy(START);
    this.vel.set(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0;
    this.down = false;
    this.dashLeft = this.shoveT = 0;
  }
}
