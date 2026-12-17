import * as THREE from 'three';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import type { Input } from '../core/input';
import { tuning } from '../debug/tuning';
import { clamp } from '../core/pool';
import { level } from '../world/level';
import { hillTop } from '../world/field';
import { SUN_DIR, DIST, R as SUN_R } from '../world/sun';

const HALF_HEIGHT = 0.55;
const RADIUS = 0.35;
const EYE = 0.7; // 캡슐 중심에서 눈까지
const LIFT = 0.8; // 멜 때 떠오르는 시간(초)
const SUN_AT = SUN_DIR.clone().multiplyScalar(DIST);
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
  /** 제트팩을 멨나 / 지금 떠서 날고 있나(땅에 서 있으면 메고 있어도 걷는다) */
  jet = false;
  flying = false;
  boost = 0; // 부스트가 올라간 정도(0~1)
  onJet?: (on: boolean) => void;
  /** 날다가 세게 부딪힘: 잃은 속도(m/s)와 자리 */
  onBump?: (lost: number, at: THREE.Vector3) => void;
  private liftT = 9;
  private dashHold = 0;
  private bobT = 0;
  private over = false; // 투명 벽(담장 위)을 무시하는 동안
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
    if (input.consumePressed('jet') && !this.down) this.setJet(!this.jet);
    if (this.jet) {
      this.fly(dt, input, a);
      if (this.flying) return;
    }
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
    this.cc.computeColliderMovement(this.collider, desired, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, this.over ? GROUPS.playerJet : GROUPS.player);
    const m = this.cc.computedMovement();
    this.grounded = this.cc.computedGrounded();
    if (this.grounded && this.vel.y < 0) this.vel.y = -0.5;
    if (!this.grounded && m.y > desired.y + 1e-4 && this.vel.y > 0) this.vel.y = 0; // 천장

    this.moveTo(m);
    // 벗은 뒤 담장 안(또는 완전히 밖)에 내려서면 투명 벽이 다시 막는다
    if (this.over && !this.jet && this.grounded) {
      const q = Math.max(Math.abs(this.currP.x), Math.abs(this.currP.z));
      if (q < level.half - RADIUS || q > level.half + level.rim + RADIUS) this.over = false;
    }
  }

  // 계산된 만큼 옮긴다. 언덕은 충돌체가 없어서 높이로 받친다
  private moveTo(m: { x: number; y: number; z: number }) {
    const t = this.body.translation();
    const next = { x: t.x + m.x, y: t.y + m.y, z: t.z + m.z };
    const lim = tuning.jet.radius + 25, r = Math.hypot(next.x, next.z);
    if (r > lim) ((next.x *= lim / r), (next.z *= lim / r));
    const floor = hillTop(next.x, next.z) + HALF_HEIGHT + RADIUS;
    if (floor > HALF_HEIGHT + RADIUS && next.y < floor) {
      next.y = floor;
      this.grounded = true;
      if (this.vel.y < 0) this.vel.y = 0;
    }
    this.body.setNextKinematicTranslation(next);
    this.prevP.copy(this.currP);
    this.currP.set(next.x, next.y, next.z);
  }

  // ── 제트팩 ─────────────────────────────────
  private setJet(on: boolean) {
    this.jet = on;
    this.boost = 0;
    if (on) {
      this.over = true;
      this.liftT = 0; // 떠오르기(fly에서 부드럽게 밀어 올린다. 떨어지던 중이면 붙잡아 준다)
      this.grounded = false;
      this.flying = true;
    } else this.stopFly();
    this.onJet?.(on);
  }

  private stopFly() {
    this.flying = false;
    this.cc.enableSnapToGround(0.3);
  }

  // 보는 쪽으로 난다. 힘을 준 쪽으로 속도가 늦게 따라붙어 묵직하고, 손을 떼면 미끄러지다 둥실 멈춘다(중력 없음)
  private fly(dt: number, input: Input, a: { x: number; z: number }) {
    const J = tuning.jet;
    const held = input.isHeld('dash') && !this.down;
    const up = input.isHeld('jump') && !this.down;
    this.forward(_f).multiplyScalar(-a.z);
    _f.x += a.x * Math.cos(this.yaw);
    _f.z -= a.x * Math.sin(this.yaw);
    if (up) _f.y += 1;
    if (this.down) _f.set(0, 0, 0);
    // 땅에 서 있으면 걷기. Space, 부스트, 위를 보며 나아가기로 뜬다
    if (this.grounded && !up && !held && _f.y < 0.35 && this.liftT >= LIFT) {
      if (this.flying) this.stopFly();
      this.boost = 0;
      return;
    }
    if (!this.flying || this.cc.snapToGroundEnabled()) this.cc.disableSnapToGround();
    this.flying = true;
    input.consumePressed('jump');
    if (_f.lengthSq() > 1) _f.normalize();

    const dash = input.consumePressed('dash') && this.dashCd <= 0 && !this.down;
    this.dashHold = held ? this.dashHold + dt : 0;
    if (held && _f.lengthSq() < 0.01) this.forward(_f);
    if (dash) {
      this.dashAge = 0;
      this.dashCd = tuning.player.dashCooldown;
      const s = Math.max(J.dash, this.vel.length());
      this.vel.copy(_f.lengthSq() > 0.01 ? _f : this.forward(_g)).setLength(s);
      this.onDash?.();
    }
    const want = held && this.dashHold > 0.15 ? 1 : 0;
    this.boost = clamp(this.boost + (want ? dt / J.boostTime : -dt / 0.5), 0, 1);

    const b = this.boost * (2 - this.boost); // 처음에 확 붙고 끝은 완만
    const speed = (J.cruise + (J.boost - J.cruise) * b) * (this.speedScale + (1 - this.speedScale) * 0.5); // 차지 중에도 너무 느려지지 않게
    const moving = _f.lengthSq() > 0.01;
    const grip = (moving ? J.grip + (J.gripBoost - J.grip) * b : J.coast) * (this.shoveT > 0 || this.dashAge < 0.16 ? 0.25 : 1);
    _g.copy(_f).multiplyScalar(speed);
    this.bobT += dt;
    if (!moving) _g.y += Math.sin(this.bobT * 2.1) * J.bob * 2;
    // 마을에서 너무 멀거나 높으면 바람에 되밀린다
    const t = this.currP, far = Math.hypot(t.x, t.z) - J.radius;
    if (far > 0) {
      const l = Math.hypot(t.x, t.z), k = clamp(far / 20, 0, 1), out = Math.max(0, (_g.x * t.x + _g.z * t.z) / l) + 12 * k;
      _g.x -= (t.x / l) * out * k;
      _g.z -= (t.z / l) * out * k;
    }
    // 멘 직후: 바라는 속도를 위로 부풀렸다 거둔다(속도를 한 번에 주면 시점이 튄다)
    if (this.liftT < LIFT) {
      this.liftT += dt;
      const s = Math.sin(Math.min(1, this.liftT / LIFT) * Math.PI);
      _g.y += J.lift * s * 1.6;
    }
    if (t.y > J.ceiling) _g.y = Math.min(_g.y, (J.ceiling - t.y) * 1.5);
    this.vel.lerp(_g, 1 - Math.exp(-grip * dt));

    const desired = { x: this.vel.x * dt + this.pushBack.x, y: this.vel.y * dt, z: this.vel.z * dt + this.pushBack.z };
    this.pushBack.set(0, 0, 0);
    this.cc.computeColliderMovement(this.collider, desired, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, GROUPS.playerJet);
    const m = this.cc.computedMovement();
    this.grounded = this.cc.computedGrounded();
    // 부딪혀 못 간 만큼 속도를 잃고 살짝 튕긴다
    _f.set(m.x - desired.x, m.y - desired.y, m.z - desired.z).divideScalar(dt);
    const lost = _f.length();
    this.moveTo(m);
    if (lost > 0.5) {
      this.vel.addScaledVector(_f, lost > 10 ? 1.25 : 1);
      if (lost > 10) {
        this.boost *= 0.3;
        this.onBump?.(lost, _g.copy(this.currP).addScaledVector(_f, -0.4 / lost));
      }
    }
    // 태양에 부딪히면 겉면에서 튕긴다
    _g.subVectors(this.currP, SUN_AT);
    const gap = SUN_R + 1.2 - _g.length();
    if (gap > 0) {
      _g.normalize();
      this.currP.addScaledVector(_g, gap);
      this.body.setNextKinematicTranslation(this.currP);
      const v = -this.vel.dot(_g);
      if (v > 0) {
        this.vel.addScaledVector(_g, v * 1.4);
        if (v > 6) this.onBump?.(v, _g.multiplyScalar(-0.6).add(this.currP));
      }
    }
  }

  reset() {
    this.body.setTranslation(START, true);
    this.currP.copy(START);
    this.prevP.copy(START);
    this.vel.set(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0;
    this.down = false;
    this.dashLeft = this.shoveT = this.boost = 0;
    this.jet = this.over = false;
    this.liftT = 9;
    this.stopFly();
  }
}

const _f = new THREE.Vector3(), _g = new THREE.Vector3();
