import * as THREE from 'three';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { toonMesh, toonMat } from '../render/toon';
import { createHandprint } from '../fx/decals';
import { tuning } from '../debug/tuning';
import { clamp, damp, rand } from '../core/pool';
import { ARENA_HALF } from '../world/arena';

export type DummyState = 'idle' | 'stunned' | 'grabbed' | 'flying' | 'ragdoll' | 'recovering';

export interface DummyType {
  scale: number;
  color: number;
  mass: number;
  stunMax: number;
  launchMul: number;
}

export const DUMMY_TYPES = {
  normal: { scale: 1, color: 0xe9dcc0, mass: 70, stunMax: 3, launchMul: 1 },
  big: { scale: 1.25, color: 0xc9a47a, mass: 120, stunMax: 5, launchMul: 0.65 },
  light: { scale: 0.85, color: 0xf3c7a0, mass: 45, stunMax: 2, launchMul: 1.35 },
} satisfies Record<string, DummyType>;

interface PartDef {
  shape: 'box' | 'capsule';
  size: number[]; // box: [w,h,d], capsule: [radius, halfHeight]
  pivot: [number, number, number]; // 관절 위치(서 있는 자세, 발 기준)
  offset: [number, number, number]; // 관절에서 부위 중심까지
  parent: number; // 계층/관절 부모 (-1 = 없음)
}

const PELVIS = 0;
const TORSO = 1;
const HEAD = 2;
const ARM_L = 3;
const ARM_R = 4;
const LEG_L = 5;
const LEG_R = 6;

// 허수아비는 +z 방향을 바라본다
const PARTS: PartDef[] = [
  { shape: 'box', size: [0.38, 0.24, 0.24], pivot: [0, 0.95, 0], offset: [0, 0, 0], parent: -1 },
  { shape: 'box', size: [0.46, 0.52, 0.28], pivot: [0, 1.07, 0], offset: [0, 0.26, 0], parent: PELVIS },
  { shape: 'box', size: [0.36, 0.36, 0.34], pivot: [0, 1.6, 0], offset: [0, 0.2, 0], parent: TORSO },
  { shape: 'capsule', size: [0.085, 0.22], pivot: [0.31, 1.52, 0], offset: [0, -0.3, 0], parent: TORSO },
  { shape: 'capsule', size: [0.085, 0.22], pivot: [-0.31, 1.52, 0], offset: [0, -0.3, 0], parent: TORSO },
  { shape: 'capsule', size: [0.1, 0.28], pivot: [0.11, 0.86, 0], offset: [0, -0.4, 0], parent: PELVIS },
  { shape: 'capsule', size: [0.1, 0.28], pivot: [-0.11, 0.86, 0], offset: [0, -0.4, 0], parent: PELVIS },
];

const CENTER_Y = 0.95; // 캡슐 중심 높이(발 기준)

interface Part {
  def: PartDef;
  pivot: THREE.Object3D; // 관절
  mesh: THREE.Object3D; // 부위 본체
  body: RAPIER.RigidBody; // 래그돌용 강체 (평소엔 꺼져 있음)
  prevP: THREE.Vector3;
  currP: THREE.Vector3;
  prevQ: THREE.Quaternion;
  currQ: THREE.Quaternion;
  blendFromP: THREE.Vector3;
  blendFromQ: THREE.Quaternion;
}

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _s = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);

export class Dummy {
  readonly root = new THREE.Object3D(); // 캡슐 중심
  readonly bodyOffset = new THREE.Object3D();
  readonly capsule: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  readonly parts: Part[] = [];
  readonly k: number;
  state: DummyState = 'idle';
  stun = 0;
  ragdollStart = 0;

  private stateTime = 0;
  private sinceHit = 99;
  // 멱살 잡힘: 멀쩡하면 버둥대다 빠져나가고, 얼얼하면 오래 잡혀 있다
  private gripLeft = 0; // 빠져나가기까지 남은 시간
  private gripMax = 1;
  private dazedGrab = false;
  private regrabCooldown = 0;
  escapeReady = false;
  private prevC = new THREE.Vector3();
  private currC = new THREE.Vector3();
  private yaw = 0;
  private visualQ = new THREE.Quaternion();
  private spin = 0;
  private headYaw = 0;
  private headYawVel = 0;
  private tilt = 0;
  private tiltVel = 0;
  private squash = 0;
  private handprint: THREE.Mesh;
  private handprintAge = 99;
  private stars: THREE.Group;
  private holdTarget = new THREE.Vector3();
  readonly preVel = new THREE.Vector3();
  private spawnPop = -1; // 제자리에 '뿅' 다시 설 때 크기 튀기는 시간 (<0 이면 끝)
  /** 사라지거나(appear=false) 다시 나타날 때(appear=true) — 먼지·소리용 */
  onPoof?: (pos: THREE.Vector3, appear: boolean) => void;
  private time = rand(0, 10);

  constructor(
    readonly id: number,
    readonly type: DummyType,
    phys: Physics,
    scene: THREE.Scene,
    private home: THREE.Vector3,
  ) {
    const k = (this.k = type.scale);
    const w = phys.world;

    this.capsule = w.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(home.x, CENTER_Y * k, home.z)
        .lockRotations()
        .setLinearDamping(5)
        .setCcdEnabled(true),
    );
    this.collider = w.createCollider(
      RAPIER.ColliderDesc.capsule(0.65 * k, 0.3 * k)
        .setMass(type.mass)
        .setFriction(0.4)
        .setRestitution(0.3)
        .setCollisionGroups(GROUPS.dummy)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
      this.capsule,
    );
    phys.own(this.collider, { kind: 'dummy', id });

    // 모양: 관절 계층으로 쌓는다
    this.bodyOffset.position.y = -CENTER_Y * k;
    this.root.add(this.bodyOffset);
    scene.add(this.root);

    PARTS.forEach((def, i) => {
      const pivot = new THREE.Object3D();
      const parentDef = def.parent >= 0 ? PARTS[def.parent] : null;
      pivot.position.set(...def.pivot).sub(parentDef ? new THREE.Vector3(...parentDef.pivot) : new THREE.Vector3()).multiplyScalar(k);
      const parentObj = def.parent >= 0 ? this.parts[def.parent].pivot : this.bodyOffset;
      parentObj.add(pivot);

      const geo =
        def.shape === 'box'
          ? new THREE.BoxGeometry(def.size[0] * k, def.size[1] * k, def.size[2] * k)
          : new THREE.CapsuleGeometry(def.size[0] * k, def.size[1] * 2 * k, 3, 8);
      const color = i === HEAD ? type.color : i === TORSO || i === PELVIS ? shade(type.color, 0.92) : shade(type.color, 0.85);
      const mesh = new THREE.Group();
      mesh.add(toonMesh(geo, color, { outline: 0.02 }));
      mesh.position.set(...def.offset).multiplyScalar(k);
      pivot.add(mesh);

      // 래그돌 강체: 처음엔 꺼 둔다
      const body = w.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setEnabled(false).setLinearDamping(0.3).setAngularDamping(1.2).setCcdEnabled(i === TORSO));
      const cd =
        def.shape === 'box'
          ? RAPIER.ColliderDesc.cuboid((def.size[0] / 2) * k, (def.size[1] / 2) * k, (def.size[2] / 2) * k)
          : RAPIER.ColliderDesc.capsule(def.size[1] * k, def.size[0] * k);
      const c = w.createCollider(cd.setDensity(400).setFriction(0.8).setRestitution(0.15).setCollisionGroups(GROUPS.ragdoll), body);
      phys.own(c, { kind: 'ragdoll', id, part: i });

      this.parts.push({
        def,
        pivot,
        mesh,
        body,
        prevP: new THREE.Vector3(),
        currP: new THREE.Vector3(),
        prevQ: new THREE.Quaternion(),
        currQ: new THREE.Quaternion(),
        blendFromP: new THREE.Vector3(),
        blendFromQ: new THREE.Quaternion(),
      });
    });

    // 관절 (구형 관절, 자식 관절 위치를 기준으로)
    PARTS.forEach((def, i) => {
      if (def.parent < 0) return;
      const anchorW = new THREE.Vector3(...def.pivot);
      const childC = new THREE.Vector3(...def.pivot).add(new THREE.Vector3(...def.offset));
      const pd = PARTS[def.parent];
      const parentC = new THREE.Vector3(...pd.pivot).add(new THREE.Vector3(...pd.offset));
      const a1 = anchorW.clone().sub(parentC).multiplyScalar(k);
      const a2 = anchorW.clone().sub(childC).multiplyScalar(k);
      w.createImpulseJoint(RAPIER.JointData.spherical(a1, a2), this.parts[def.parent].body, this.parts[i].body, true);
    });

    this.buildFace();
    this.handprint = createHandprint();
    this.parts[HEAD].mesh.add(this.handprint);
    this.stars = this.buildStars();
    this.parts[HEAD].mesh.add(this.stars);

    this.yaw = Math.atan2(-home.x, 8 - home.z);
    this.syncCapsule(true);
  }

  private buildFace() {
    const k = this.k;
    const head = this.parts[HEAD].mesh;
    const face = mergeGeometries([
      new THREE.BoxGeometry(0.05 * k, 0.08 * k, 0.02 * k).translate(-0.08 * k, 0.03 * k, 0.171 * k),
      new THREE.BoxGeometry(0.05 * k, 0.08 * k, 0.02 * k).translate(0.08 * k, 0.03 * k, 0.171 * k),
      new THREE.BoxGeometry(0.12 * k, 0.025 * k, 0.02 * k).translate(0, -0.09 * k, 0.171 * k),
    ]);
    head.add(new THREE.Mesh(face, toonMat(0x17171c)));
  }

  private buildStars() {
    const g = new THREE.Group();
    const geo = new THREE.OctahedronGeometry(0.05 * this.k, 0);
    for (let i = 0; i < 3; i++) {
      const m = toonMesh(geo, 0xffe14d, { outline: 0.012, cast: false });
      const a = (i / 3) * Math.PI * 2;
      m.position.set(Math.cos(a) * 0.26 * this.k, 0.28 * this.k, Math.sin(a) * 0.26 * this.k);
      g.add(m);
    }
    g.visible = false;
    return g;
  }

  get center() {
    const t = this.capsule.translation();
    return _v2.set(t.x, t.y, t.z);
  }

  // 얼굴(머리) 위치: 래그돌 중이면 머리 강체 위치
  headWorld(out: THREE.Vector3) {
    return this.parts[HEAD].mesh.getWorldPosition(out);
  }

  get canGrab() {
    return this.standing && this.regrabCooldown <= 0;
  }

  // 버둥대는 세기 0~1 (빠져나가기 직전일수록 세다)
  get struggle() {
    if (this.state !== 'grabbed') return 0;
    if (this.dazedGrab) return 0.12;
    return 0.35 + 0.65 * (1 - this.gripLeft / this.gripMax);
  }

  get standing() {
    return this.state === 'idle' || this.state === 'stunned';
  }

  get flying() {
    return this.state === 'flying';
  }

  get velocity() {
    const v = this.capsule.linvel();
    return new THREE.Vector3(v.x, v.y, v.z);
  }

  private setState(s: DummyState) {
    this.state = s;
    this.stateTime = 0;
  }

  // ── 맞았을 때 반응 ───────────────────────────
  // swingDir: 손이 지나가는 방향(월드). 얼굴이 그쪽으로 돌아간다.
  react(strength: number, swingDir: THREE.Vector3) {
    this.sinceHit = 0;
    if (tuning.fx.reaction) {
      const face = _v.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
      const sign = Math.sign(face.clone().cross(swingDir).y) || 1;
      this.headYawVel += sign * (12 + strength * 30);
      this.tiltVel += sign * (3 + strength * 8);
      this.squash = 0.6 + strength * 0.6;
    }

    if (tuning.fx.decals) {
      // 손이 들어온 쪽 볼(얼굴 정면)에 손자국
      const local = swingDir.clone().applyAxisAngle(UP, -this.yaw);
      const side = local.x > 0 ? -1 : 1;
      const hp = this.handprint;
      const k = this.k;
      hp.position.set(side * 0.095 * k, -0.07 * k, 0.172 * k);
      hp.rotation.set(0, 0, side * 0.35 + rand(-0.25, 0.25));
      hp.scale.setScalar((0.17 + strength * 0.07) * k);
      hp.visible = true;
      (hp.material as THREE.MeshBasicMaterial).opacity = 0.95;
      this.handprintAge = 0;
    }
  }

  addStun(amount: number) {
    if (this.state !== 'idle') {
      if (this.state === 'stunned') this.stateTime = Math.min(this.stateTime, 0.5); // 때리면 얼얼 연장
      return;
    }
    this.stun += amount;
    if (this.stun >= this.type.stunMax) {
      this.stun = this.type.stunMax;
      this.setState('stunned');
      this.stars.visible = true;
    }
  }

  knock(vel: THREE.Vector3) {
    if (!this.standing) return;
    this.capsule.setLinvel({ x: vel.x, y: Math.max(0, vel.y), z: vel.z }, true);
  }

  // 멱살 잡기
  grab() {
    const d = tuning.dummy;
    this.dazedGrab = this.state === 'stunned';
    this.gripMax = this.dazedGrab ? d.grabHoldDazed : d.grabHoldFresh;
    this.gripLeft = this.gripMax;
    this.escapeReady = false;
    this.setState('grabbed');
    this.stars.visible = this.dazedGrab;
    this.capsule.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    this.collider.setCollisionGroups(GROUPS.dummyHeld);
  }

  hold(target: THREE.Vector3, faceYaw: number) {
    this.holdTarget.copy(target);
    this.yaw = faceYaw;
  }

  release() {
    this.capsule.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    this.collider.setCollisionGroups(GROUPS.dummy);
    this.escapeReady = false;
  }

  // 잡힌 채로 맞음: 조금 더 붙잡아 두고, 얼얼해질 만큼 맞으면 오래 잡혀 있게 된다
  heldHit() {
    if (this.state !== 'grabbed' || this.dazedGrab) return;
    const d = tuning.dummy;
    this.stun += 1;
    if (this.stun >= this.type.stunMax) {
      this.stun = this.type.stunMax;
      this.dazedGrab = true;
      this.gripMax = this.gripLeft = d.grabHoldDazed;
      this.stars.visible = true;
    } else {
      this.gripLeft = Math.min(this.gripMax, this.gripLeft + d.grabHitExtend);
    }
  }

  // 뿌리치고 빠져나간다: 잡은 사람 반대쪽으로 튕겨 나간다
  breakFree(away: THREE.Vector3) {
    this.release();
    this.setState('idle');
    this.stars.visible = false;
    this.regrabCooldown = 0.5;
    this.capsule.setLinvel({ x: away.x * 3.2, y: 1.6, z: away.z * 3.2 }, true);
    this.tiltVel += (Math.random() < 0.5 ? -1 : 1) * 4;
  }

  // 날려 보내기
  launch(vel: THREE.Vector3) {
    if (this.state === 'grabbed') this.release();
    if (this.state === 'ragdoll' || this.state === 'recovering') return;
    this.stars.visible = false;
    this.stun = 0;
    this.setState('flying');
    this.capsule.setGravityScale(tuning.dummy.flightGravityScale, true);
    this.capsule.setLinearDamping(tuning.dummy.flightDamping);
    const v = vel.clone().multiplyScalar(this.type.launchMul);
    this.capsule.setLinvel(v, true);
    this.preVel.copy(v);
  }

  // 비행 중 속도를 직접 깎는다(사물을 부술 때)
  setFlightVelocity(v: THREE.Vector3) {
    this.capsule.setLinvel(v, true);
  }

  // ── 래그돌 ────────────────────────────────
  toRagdoll(now: number) {
    if (this.state === 'grabbed') this.release();
    this.setState('ragdoll');
    this.ragdollStart = now;
    this.stars.visible = false;
    const v = this.capsule.linvel();
    this.root.updateMatrixWorld(true);
    for (const p of this.parts) {
      p.mesh.getWorldPosition(_v);
      p.mesh.getWorldQuaternion(_q);
      p.body.setTranslation(_v, true);
      p.body.setRotation(_q, true);
      p.body.setLinvel({ x: v.x * rand(0.85, 1.05), y: v.y, z: v.z * rand(0.85, 1.05) }, true);
      const sp = Math.min(12, Math.hypot(v.x, v.z) * 0.4);
      p.body.setAngvel({ x: rand(-sp, sp), y: rand(-sp, sp), z: rand(-sp, sp) }, true);
      p.body.setEnabled(true);
      p.currP.copy(_v);
      p.prevP.copy(_v);
      p.currQ.copy(_q);
      p.prevQ.copy(_q);
      p.mesh.matrixAutoUpdate = false;
    }
    this.capsule.setEnabled(false);
  }

  // 래그돌 부위 하나를 때림 (바닥에 쓰러진 허수아비 저글링)
  hitPart(part: number, impulse: THREE.Vector3, now: number) {
    if (this.state !== 'ragdoll') return;
    const b = this.parts[part].body;
    b.applyImpulse(impulse, true);
    this.ragdollStart = Math.max(this.ragdollStart, now - tuning.dummy.ragdollTime * 0.5);
  }

  private respawn(at: { x: number; y: number; z: number }) {
    this.onPoof?.(new THREE.Vector3(at.x, at.y, at.z), false);
    this.reset();
    this.spawnPop = 0;
    this.onPoof?.(new THREE.Vector3(this.home.x, CENTER_Y * this.k, this.home.z), true);
  }

  private recover() {
    const pelvis = this.parts[PELVIS].body.translation();
    const lim = ARENA_HALF - 0.6;
    const cx = clamp(pelvis.x, -lim, lim);
    const cz = clamp(pelvis.z, -lim, lim);
    this.capsule.setEnabled(true);
    this.capsule.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    this.capsule.setTranslation({ x: cx, y: CENTER_Y * this.k + 0.02, z: cz }, true);
    this.capsule.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.capsule.setGravityScale(1, true);
    this.capsule.setLinearDamping(5);
    this.collider.setCollisionGroups(GROUPS.dummy);

    for (const p of this.parts) {
      p.blendFromP.copy(p.currP);
      p.blendFromQ.copy(p.currQ);
      p.body.setEnabled(false);
    }
    this.syncCapsule(true);
    this.root.position.copy(this.currC);
    this.root.quaternion.setFromAxisAngle(UP, this.yaw);
    this.visualQ.copy(this.root.quaternion);
    this.resetPose();
    this.root.updateMatrixWorld(true);
    this.setState('recovering');
  }

  private resetPose() {
    for (const p of this.parts) {
      p.pivot.quaternion.identity();
      p.mesh.position.set(...p.def.offset).multiplyScalar(this.k);
      p.mesh.quaternion.identity();
    }
    this.parts[HEAD].mesh.scale.set(1, 1, 1);
  }

  reset() {
    if (this.state === 'grabbed') this.release();
    for (const p of this.parts) {
      p.body.setEnabled(false);
      p.mesh.matrixAutoUpdate = true;
    }
    this.capsule.setEnabled(true);
    this.capsule.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    this.capsule.setTranslation({ x: this.home.x, y: CENTER_Y * this.k, z: this.home.z }, true);
    this.capsule.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.capsule.setGravityScale(1, true);
    this.capsule.setLinearDamping(5);
    this.collider.setCollisionGroups(GROUPS.dummy);
    this.stun = 0;
    this.stars.visible = false;
    this.handprint.visible = false;
    this.headYaw = this.headYawVel = this.tilt = this.tiltVel = 0;
    this.resetPose();
    this.spawnPop = -1;
    this.root.scale.setScalar(1);
    this.syncCapsule(true);
    this.setState('idle');
  }

  private syncCapsule(snap = false) {
    const t = this.capsule.translation();
    if (!snap) this.prevC.copy(this.currC);
    this.currC.set(t.x, t.y, t.z);
    if (snap) this.prevC.copy(this.currC);
  }

  // ── 고정 스텝 ──────────────────────────────
  preStep() {
    if (this.state === 'grabbed') this.capsule.setNextKinematicTranslation(this.holdTarget);
    if (this.state === 'flying') {
      const v = this.capsule.linvel();
      this.preVel.set(v.x, v.y, v.z);
    }
  }

  postStep(dt: number, now: number, playerPos: THREE.Vector3, ragdollCount: number) {
    this.stateTime += dt;
    this.sinceHit += dt;
    const d = tuning.dummy;

    this.regrabCooldown = Math.max(0, this.regrabCooldown - dt);
    switch (this.state) {
      case 'grabbed':
        // 얼얼하게 잡힌 채로 시간이 다 되면 정신 차리고 버둥대기 시작
        this.gripLeft -= dt;
        if (this.gripLeft <= 0) {
          if (this.dazedGrab) {
            this.dazedGrab = false;
            this.stun = 0;
            this.stars.visible = false;
            this.gripMax = this.gripLeft = d.grabHoldFresh;
          } else this.escapeReady = true;
        }
        break;
      case 'idle':
        if (this.sinceHit > d.stunDecayDelay) this.stun = Math.max(0, this.stun - dt);
        break;
      case 'stunned':
        if (this.stateTime > d.stunTime) {
          this.stun = 0;
          this.stars.visible = false;
          this.setState('idle');
        }
        break;
      case 'flying': {
        const v = this.capsule.linvel();
        const speed = Math.hypot(v.x, v.y, v.z);
        const t = this.capsule.translation();
        // 바닥을 스치듯 빠르게 날아가는 중이면 아직 래그돌로 바꾸지 않는다(벽에 꽂히는 판정을 놓치지 않게)
        const nearGround = t.y < CENTER_Y * this.k + 0.08 && v.y <= 0.5 && Math.hypot(v.x, v.z) < 10;
        if ((this.stateTime > 0.25 && speed < d.ragdollSpeed) || (this.stateTime > 0.3 && nearGround) || this.stateTime > 3.5) {
          this.toRagdoll(now);
        }
        break;
      }
      case 'ragdoll': {
        const pv = this.parts[PELVIS].body.linvel();
        const still = Math.hypot(pv.x, pv.y, pv.z) < 0.6;
        const overCap = ragdollCount > d.maxRagdolls;
        // 벽을 뚫고 마당으로 나갔으면 잠깐 누워 있다가 '뿅' 사라지고 제자리에 다시 선다
        const pp = this.parts[PELVIS].body.translation();
        if (Math.abs(pp.x) > ARENA_HALF || Math.abs(pp.z) > ARENA_HALF) {
          const wait = tuning.walls.respawnDelay;
          if ((now - this.ragdollStart > wait && still) || now - this.ragdollStart > wait + 2.5 || overCap) this.respawn(pp);
          break;
        }
        if ((now - this.ragdollStart > d.ragdollTime && still) || now - this.ragdollStart > d.ragdollTime + 2 || overCap) this.recover();
        break;
      }
      case 'recovering':
        if (this.stateTime > d.recoverTime) {
          for (const p of this.parts) p.mesh.matrixAutoUpdate = true;
          this.resetPose();
          this.setState('idle');
        }
        break;
    }

    if (this.state === 'ragdoll') {
      for (const p of this.parts) {
        p.prevP.copy(p.currP);
        p.prevQ.copy(p.currQ);
        const t = p.body.translation();
        const r = p.body.rotation();
        p.currP.set(t.x, t.y, t.z);
        p.currQ.set(r.x, r.y, r.z, r.w);
      }
    } else if (this.state !== 'recovering') {
      this.syncCapsule();
    }

    // 서 있을 때는 플레이어 쪽으로 천천히 몸을 돌린다
    if (this.standing) {
      const target = Math.atan2(playerPos.x - this.currC.x, playerPos.z - this.currC.z);
      let diff = target - this.yaw;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      this.yaw += diff * Math.min(1, dt * (this.state === 'stunned' ? 0.8 : 2.5));
    }
  }

  // ── 렌더 ─────────────────────────────────
  render(alpha: number, dt: number) {
    this.time += dt;
    const k = this.k;
    const head = this.parts[HEAD];

    // 손자국 서서히 사라짐
    if (this.handprint.visible) {
      this.handprintAge += dt;
      const mat = this.handprint.material as THREE.MeshBasicMaterial;
      mat.opacity = this.handprintAge < 5 ? 0.95 : Math.max(0, 0.95 - (this.handprintAge - 5));
      if (mat.opacity <= 0) this.handprint.visible = false;
    }
    if (this.stars.visible) this.stars.rotation.y += dt * 5;

    if (this.state === 'ragdoll') {
      for (const p of this.parts) {
        _v.lerpVectors(p.prevP, p.currP, alpha);
        _q.slerpQuaternions(p.prevQ, p.currQ, alpha);
        this.setMeshWorld(p, _v, _q);
      }
      return;
    }

    if (this.state === 'recovering') {
      const t = clamp(this.stateTime / tuning.dummy.recoverTime, 0, 1);
      const e = t * t * (3 - 2 * t);
      for (const p of this.parts) {
        p.mesh.matrixAutoUpdate = true;
        p.mesh.position.set(...p.def.offset).multiplyScalar(k);
        p.mesh.quaternion.identity();
        p.mesh.updateMatrixWorld(true);
        p.mesh.getWorldPosition(_v2);
        p.mesh.getWorldQuaternion(_q);
        _v.lerpVectors(p.blendFromP, _v2, e);
        const q2 = p.blendFromQ.clone().slerp(_q, e);
        this.setMeshWorld(p, _v, q2);
      }
      return;
    }

    this.root.position.lerpVectors(this.prevC, this.currC, alpha);
    // '뿅': 0에서 살짝 넘치게 커졌다가 제 크기로
    if (this.spawnPop >= 0) {
      this.spawnPop += dt;
      const t = Math.min(1, this.spawnPop / 0.32);
      const sc = t < 0.6 ? (t / 0.6) * 1.18 : 1.18 - ((t - 0.6) / 0.4) * 0.18;
      this.root.scale.setScalar(Math.max(0.001, sc));
      if (t >= 1) {
        this.spawnPop = -1;
        this.root.scale.setScalar(1);
      }
    }

    // 머리·몸통 스프링
    this.headYawVel += (-this.headYaw * 160 - this.headYawVel * 9) * dt;
    this.headYaw += this.headYawVel * dt;
    this.tiltVel += (-this.tilt * 90 - this.tiltVel * 7) * dt;
    this.tilt += this.tiltVel * dt;
    this.squash = damp(this.squash, 0, 14, dt);

    const target = _q.setFromAxisAngle(UP, this.yaw);
    const pose = { armUp: 0, armOut: 0.08, legSwing: 0, torsoPitch: 0, headPitch: 0 };

    if (this.state === 'flying') {
      // 날아가는 방향의 반대를 보고, 뒤로 젖혀진 채 빙글 돈다
      const v = this.capsule.linvel();
      const hs = Math.hypot(v.x, v.z);
      const back = Math.atan2(-v.x, -v.z);
      this.spin += dt * Math.min(14, hs * 0.35);
      const lean = clamp(hs / 18, 0, 1) * 1.25;
      target.setFromAxisAngle(UP, back);
      target.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -lean));
      target.multiply(new THREE.Quaternion().setFromAxisAngle(UP, this.spin * 0.3));
      pose.armUp = 2.6 + Math.sin(this.time * 25) * 0.25;
      pose.armOut = 0.5;
      pose.legSwing = Math.sin(this.time * 20) * 0.5;
      pose.headPitch = -0.4;
      this.visualQ.slerp(target, 1 - Math.exp(-18 * dt));
    } else if (this.state === 'grabbed') {
      // 버둥댈수록 팔다리를 더 빠르고 크게 휘젓고 몸을 비튼다
      const st = this.struggle;
      const f = 0.6 + st * 1.2;
      pose.armUp = 0.25 + Math.sin(this.time * 14 * f) * (0.1 + st * 0.5);
      pose.armOut = 1.1 + Math.sin(this.time * 17 * f) * (0.15 + st * 0.6);
      pose.legSwing = Math.sin(this.time * 9 * f) * (0.15 + st * 0.6);
      pose.headPitch = this.dazedGrab ? 0.3 : -0.25;
      this.tilt += Math.sin(this.time * 21 * f) * dt * st * 6;
      this.visualQ.slerp(target, 1 - Math.exp(-25 * dt));
    } else {
      if (this.state === 'stunned') {
        pose.headPitch = 0.3 + Math.sin(this.time * 3) * 0.1;
        pose.torsoPitch = 0.12;
        pose.armOut = 0.2;
        this.tilt += Math.sin(this.time * 2.5) * dt * 0.4;
      } else {
        pose.armOut = 0.08 + Math.sin(this.time * 1.5) * 0.03;
      }
      this.visualQ.slerp(target, 1 - Math.exp(-14 * dt));
    }
    this.root.quaternion.copy(this.visualQ);

    const P = this.parts;
    P[TORSO].pivot.rotation.set(pose.torsoPitch, 0, this.tilt * 0.35);
    P[HEAD].pivot.rotation.set(pose.headPitch, this.headYaw * 0.9, this.headYaw * 0.15);
    P[ARM_L].pivot.rotation.set(-pose.armUp, 0, pose.armOut);
    P[ARM_R].pivot.rotation.set(-pose.armUp * (this.state === 'flying' ? 0.85 : 1), 0, -pose.armOut);
    P[LEG_L].pivot.rotation.set(pose.legSwing, 0, 0.04);
    P[LEG_R].pivot.rotation.set(-pose.legSwing, 0, -0.04);
    const sq = this.squash;
    head.mesh.scale.set(1 + sq * 0.25, 1 - sq * 0.2, 1 + sq * 0.15);
  }

  private setMeshWorld(p: Part, pos: THREE.Vector3, quat: THREE.Quaternion) {
    p.mesh.matrixAutoUpdate = false;
    const parent = p.mesh.parent!;
    parent.updateWorldMatrix(true, false);
    _m.compose(pos, quat, _s);
    _m2.copy(parent.matrixWorld).invert();
    p.mesh.matrix.multiplyMatrices(_m2, _m);
  }
}

function shade(color: number, f: number) {
  const c = new THREE.Color(color);
  c.multiplyScalar(f);
  return c.getHex();
}
