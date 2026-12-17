import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { Interp } from '../physics/interp';
import { paint } from '../render/toon';
import { parts } from '../render/parts';
import { BloodSlots } from '../fx/surfaceBlood';
import { rand } from '../core/pool';
import { PAL } from '../render/palette';
import { tuning } from '../debug/tuning';
import { level } from './level';

type PropKind = 'crate' | 'chair';

interface PieceDef {
  size: [number, number, number];
  pos: [number, number, number];
}

interface Piece {
  body: RAPIER.RigidBody;
  mesh: THREE.Object3D;
  interp: Interp;
  local: THREE.Vector3;
}

const COLORS: Record<PropKind, number> = { crate: PAL.crate, chair: PAL.chair };

// 상자: 겹치지 않는 판자 6장으로 미리 나눠 둔다
const CRATE_PIECES: PieceDef[] = [
  { size: [0.8, 0.1, 0.8], pos: [0, 0.35, 0] },
  { size: [0.8, 0.1, 0.8], pos: [0, -0.35, 0] },
  { size: [0.1, 0.6, 0.8], pos: [0.35, 0, 0] },
  { size: [0.1, 0.6, 0.8], pos: [-0.35, 0, 0] },
  { size: [0.6, 0.6, 0.1], pos: [0, 0, 0.35] },
  { size: [0.6, 0.6, 0.1], pos: [0, 0, -0.35] },
];

// 의자: 몸체 원점은 바닥 중앙
const CHAIR_PIECES: PieceDef[] = [
  { size: [0.5, 0.08, 0.5], pos: [0, 0.48, 0] },
  { size: [0.5, 0.55, 0.08], pos: [0, 0.8, -0.21] },
  { size: [0.07, 0.44, 0.07], pos: [0.2, 0.22, 0.2] },
  { size: [0.07, 0.44, 0.07], pos: [-0.2, 0.22, 0.2] },
  { size: [0.07, 0.44, 0.07], pos: [0.2, 0.22, -0.2] },
  { size: [0.07, 0.44, 0.07], pos: [-0.2, 0.22, -0.2] },
];

const _up = new THREE.Vector3(0, 1, 0);
const _zero = new THREE.Vector3();
const _chairCenter = new THREE.Vector3(0, 0.45, 0);
const _pq = new THREE.Quaternion();
const _pv = new THREE.Vector3();
const _bq = new THREE.Quaternion();
const _bp = new THREE.Vector3();
const _bn = new THREE.Vector3();
const _bd = new THREE.Vector3();
const _bv = new THREE.Vector3();

const PIECE_LIFE = 3;
const PIECE_FADE = 0.35;

const geoCache = new Map<string, THREE.BoxGeometry>();
function boxGeo(s: [number, number, number], color: number) {
  const key = s.join(',') + color;
  let g = geoCache.get(key);
  if (!g) {
    g = paint(new THREE.BoxGeometry(...s), color) as THREE.BoxGeometry;
    geoCache.set(key, g);
  }
  return g;
}

let crateGeo: THREE.BufferGeometry | null = null;
function getCrateGeo() {
  if (!crateGeo) {
    crateGeo = mergeGeometries([
      paint(new THREE.BoxGeometry(0.8, 0.8, 0.8), COLORS.crate),
      paint(new THREE.BoxGeometry(0.82, 0.14, 0.82), PAL.crateLid),
    ]);
  }
  return crateGeo;
}

let chairGeo: THREE.BufferGeometry | null = null;
function getChairGeo() {
  if (!chairGeo) {
    chairGeo = mergeGeometries(
      CHAIR_PIECES.map((p) => paint(new THREE.BoxGeometry(...p.size).translate(...p.pos), COLORS.chair)),
    );
  }
  return chairGeo;
}

export class Prop {
  readonly body: RAPIER.RigidBody;
  readonly mesh: THREE.Object3D; // 자리표(실제 그리기는 render/parts.ts가 한꺼번에)
  private world: RAPIER.World;
  readonly interp: Interp;
  readonly pieces: Piece[] = [];
  broken = false;
  held = false;
  thrown = false; // 던져져 날아가는 중: 부딪히면 부서진다
  readonly preVel = new THREE.Vector3(); // 물리 스텝 전 속도(부딪힌 순간 속도를 알려고)
  private colliders: RAPIER.Collider[] = [];
  private holdP = new THREE.Vector3();
  private holdQ = new THREE.Quaternion();
  private relQ = new THREE.Quaternion(); // 잡을 때 플레이어 방향 기준 사물 회전(들고 돌아도 같은 면이 보이게)
  private pieceAge = 0;
  private outT = 0; // 맵 밖에 있은 시간
  private popT = -1; // 제자리에 '뿅' 다시 나타날 때 크기 튀기는 시간(<0 이면 끝)
  /** 모양(벽 쓸기·자리 확인용, 가운데 기준) */
  readonly shape: RAPIER.Shape;
  /** 묻은 핏자국(몸체 자기 좌표). 부서지면 조각도 같은 목록을 읽어 피가 조각에 붙은 채 날아간다 */
  readonly blood = new BloodSlots();
  /** 제자리에 다시 나타날 때 — 연기·소리용 */
  onPoof?: (pos: THREE.Vector3) => void;

  constructor(
    readonly id: number,
    readonly kind: PropKind,
    phys: Physics,
    scene: THREE.Scene,
    private home: { pos: THREE.Vector3; yaw: number },
  ) {
    const w = phys.world;
    this.world = w;
    this.shape = kind === 'crate' ? new RAPIER.Cuboid(0.4, 0.4, 0.4) : new RAPIER.Cuboid(0.26, 0.46, 0.26);
    const color = COLORS[kind];
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), home.yaw);

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(home.pos.x, home.pos.y, home.pos.z)
      .setRotation(q)
      .setLinearDamping(0.2)
      .setAngularDamping(0.4)
      .setCanSleep(true);
    this.body = w.createRigidBody(bodyDesc);

    if (kind === 'crate') {
      this.mesh = parts.part(getCrateGeo(), { outline: 0.025, cast: true, receive: true, blood: this.blood });
      const c = w.createCollider(
        RAPIER.ColliderDesc.cuboid(0.4, 0.4, 0.4).setMass(9).setFriction(0.8).setCollisionGroups(GROUPS.prop),
        this.body,
      );
      phys.own(c, { kind: 'prop', id });
      this.colliders.push(c);
    } else {
      this.mesh = parts.part(getChairGeo(), { outline: 0.02, cast: true, receive: true, blood: this.blood });
      const c1 = w.createCollider(
        RAPIER.ColliderDesc.cuboid(0.25, 0.26, 0.25).setTranslation(0, 0.26, 0).setMass(5).setFriction(0.8).setCollisionGroups(GROUPS.prop),
        this.body,
      );
      const c2 = w.createCollider(
        RAPIER.ColliderDesc.cuboid(0.25, 0.28, 0.04).setTranslation(0, 0.8, -0.21).setMass(1).setFriction(0.8).setCollisionGroups(GROUPS.prop),
        this.body,
      );
      phys.own(c1, { kind: 'prop', id });
      phys.own(c2, { kind: 'prop', id });
      this.colliders.push(c1, c2);
    }
    scene.add(this.mesh);
    this.interp = new Interp(this.body, this.mesh);

    const defs = kind === 'crate' ? CRATE_PIECES : CHAIR_PIECES;
    for (let i = 0; i < defs.length; i++) {
      const d = defs[i];
      const pb = w.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(0, -50, 0).setLinearDamping(0.1).setAngularDamping(0.3).setEnabled(false),
      );
      const pc = w.createCollider(
        RAPIER.ColliderDesc.cuboid(d.size[0] / 2, d.size[1] / 2, d.size[2] / 2)
          .setDensity(300)
          .setFriction(0.9)
          .setRestitution(0.2)
          .setCollisionGroups(GROUPS.debris),
        pb,
      );
      phys.own(pc, { kind: 'debris', prop: id, piece: i });
      const local = new THREE.Vector3(...d.pos);
      const pm = parts.part(boxGeo(d.size, color), { outline: 0.018, cast: true, receive: true, blood: this.blood, bloodOff: local });
      pm.visible = false;
      scene.add(pm);
      this.pieces.push({ body: pb, mesh: pm, interp: new Interp(pb, pm), local });
    }
  }

  get position() {
    const t = this.body.translation();
    return new THREE.Vector3(t.x, t.y, t.z);
  }

  // 몸체 원점에서 가운데까지(의자는 원점이 바닥이라 앉는 자리 높이)
  private get centerLocal() {
    return this.kind === 'chair' ? _chairCenter : _zero;
  }

  /** 가운데 위치(조준·손에 들 때 기준) */
  center(out: THREE.Vector3) {
    const t = this.body.translation();
    const r = this.body.rotation();
    return out.copy(this.centerLocal).applyQuaternion(_pq.set(r.x, r.y, r.z, r.w)).add(_pv.set(t.x, t.y, t.z));
  }

  /** 들고 있을 때 손 앞까지 거리(크기에 맞춰) */
  get holdReach() {
    return this.kind === 'crate' ? 0.75 : 0.6;
  }

  // ── 손에 들기 ──────────────────────────────
  grab(playerYaw: number) {
    if (this.broken) return;
    this.held = true;
    this.thrown = false;
    this.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    for (const c of this.colliders) c.setCollisionGroups(GROUPS.propHeld);
    const r = this.body.rotation();
    this.holdQ.set(r.x, r.y, r.z, r.w);
    this.relQ.setFromAxisAngle(_up, -playerYaw).multiply(this.holdQ);
    this.center(this.holdP);
  }

  // 가운데가 target에 오도록 손을 빠르게 따라간다(바로 옮기면 뚝뚝 끊겨 보인다)
  hold(target: THREE.Vector3, playerYaw: number) {
    if (!this.held) return;
    this.holdP.lerp(target, 1 - Math.exp(-25 / 60));
    _pq.setFromAxisAngle(_up, playerYaw).multiply(this.relQ);
    this.holdQ.slerp(_pq, 1 - Math.exp(-18 / 60));
    _pv.copy(this.centerLocal).applyQuaternion(this.holdQ);
    this.body.setNextKinematicTranslation(_pv.subVectors(this.holdP, _pv));
    this.body.setNextKinematicRotation(this.holdQ);
  }

  // 손에서 놓기(던지기). 날아가다 부딪히면 부서진다
  release(vel?: THREE.Vector3) {
    if (!this.held) return;
    this.held = false;
    this.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    for (const c of this.colliders) c.setCollisionGroups(GROUPS.prop);
    if (vel) {
      this.body.setLinvel(vel, true);
      this.body.setAngvel({ x: rand(-6, 6), y: rand(-6, 6), z: rand(-6, 6) }, true);
      this.thrown = true;
      this.preVel.copy(vel);
      for (const c of this.colliders) c.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    }
  }

  private stopThrown() {
    this.thrown = false;
    for (const c of this.colliders) c.setActiveEvents(RAPIER.ActiveEvents.NONE);
  }

  // 부서짐: 통짜 몸체를 끄고 미리 나눈 조각으로 바꿔치기
  shatter(vel: THREE.Vector3) {
    if (this.broken) return;
    if (this.held) this.release();
    if (this.thrown) this.stopThrown();
    this.broken = true;
    this.pieceAge = 0;
    const t = this.body.translation();
    const r = this.body.rotation();
    const center = new THREE.Vector3(t.x, t.y, t.z);
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const centerOffset = this.kind === 'chair' ? new THREE.Vector3(0, 0.45, 0) : new THREE.Vector3();
    this.body.setEnabled(false);
    this.mesh.visible = false;

    for (const p of this.pieces) {
      const world = p.local.clone().applyQuaternion(q).add(center);
      const out = p.local.clone().sub(centerOffset).applyQuaternion(q).normalize();
      p.body.setTranslation(world, true);
      p.body.setRotation(q, true);
      p.body.setEnabled(true);
      p.body.setLinvel(
        {
          x: vel.x * 0.45 + out.x * rand(2, 5),
          y: Math.abs(vel.y) * 0.3 + rand(1.5, 4),
          z: vel.z * 0.45 + out.z * rand(2, 5),
        },
        true,
      );
      p.body.setAngvel({ x: rand(-10, 10), y: rand(-10, 10), z: rand(-10, 10) }, true);
      p.interp.snap();
      p.mesh.visible = true;
      p.mesh.scale.setScalar(1);
    }
  }

  /** 핏방울이 몸체(piece < 0) 또는 조각에 닿음: 월드 좌표를 몸체 자기 좌표로 옮겨 핏자국을 남긴다 */
  addBlood(piece: number, at: THREE.Vector3, normal: THREE.Vector3, vel: THREE.Vector3, size: number) {
    const b = piece < 0 ? this.body : this.pieces[piece]?.body;
    if (!b) return;
    const t = b.translation();
    const r = b.rotation();
    _bq.set(r.x, r.y, r.z, r.w).invert();
    _bp.set(at.x - t.x, at.y - t.y, at.z - t.z).applyQuaternion(_bq);
    if (piece >= 0) _bp.add(this.pieces[piece].local);
    _bn.copy(normal).applyQuaternion(_bq).normalize();
    _bd.set(0, -1, 0).applyQuaternion(_bq);
    _bv.copy(vel).applyQuaternion(_bq);
    this.blood.add(_bp, _bn, _bd, _bv, size);
  }

  push(impulse: THREE.Vector3) {
    if (this.broken) return;
    this.body.applyImpulse(impulse, true);
  }

  reset() {
    this.blood.clear();
    if (this.held) this.release();
    if (this.thrown) this.stopThrown();
    this.broken = false;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.home.yaw);
    this.body.setEnabled(true);
    this.body.setTranslation(this.home.pos, true);
    this.body.setRotation(q, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.interp.snap();
    this.mesh.visible = true;
    this.popT = -1;
    this.mesh.scale.setScalar(1);
    for (const p of this.pieces) {
      p.body.setEnabled(false);
      p.mesh.visible = false;
    }
  }

  // 제자리(가운데)에 사람·허수아비·다른 사물이 있으면 기다린다
  private homeOccupied() {
    _pq.setFromAxisAngle(_up, this.home.yaw);
    _pv.copy(this.centerLocal).applyQuaternion(_pq).add(this.home.pos);
    let hit = false;
    this.world.intersectionsWithShape(_pv, _pq, this.shape, () => {
      hit = true;
      return false;
    }, undefined, GROUPS.occupy);
    return hit;
  }

  step(dt: number) {
    if (this.broken && this.pieceAge > PIECE_LIFE + PIECE_FADE) {
      // 조각이 다 사라진 뒤 잠시 있다가 제자리에 '뿅'
      this.pieceAge += dt;
      if (this.pieceAge < tuning.collide.propRespawn) return;
      if (this.homeOccupied()) {
        this.pieceAge -= 0.5;
        return;
      }
      this.reset();
      this.popT = 0;
      this.mesh.scale.setScalar(0.001);
      this.onPoof?.(this.center(new THREE.Vector3()));
      return;
    }
    if (!this.broken) {
      // 맵 밖으로 나간 사물은 주울 수 없다 → 잠깐 뒤 뿅 사라지고, 부서졌을 때처럼 제자리에 다시
      const t = this.body.translation();
      const out = !this.held && Math.max(Math.abs(t.x), Math.abs(t.z)) > level.half + 0.3;
      this.outT = out ? this.outT + dt : 0;
      if (this.outT > 2) {
        this.outT = 0;
        this.onPoof?.(this.center(new THREE.Vector3()));
        if (this.thrown) this.stopThrown();
        this.broken = true;
        this.pieceAge = PIECE_LIFE + PIECE_FADE + 0.01;
        this.body.setEnabled(false);
        this.mesh.visible = false;
        return;
      }
      this.interp.record();
      if (this.thrown) {
        const v = this.body.linvel();
        this.preVel.set(v.x, v.y, v.z);
        if (this.preVel.lengthSq() < 4) this.stopThrown(); // 느려지면(바닥에 굴러 멈추면) 그대로 둔다
      }
      return;
    }
    this.pieceAge += dt;
    for (const p of this.pieces) {
      if (this.pieceAge > PIECE_LIFE + PIECE_FADE) {
        p.body.setEnabled(false);
        p.mesh.visible = false;
      } else {
        p.interp.record();
      }
    }
  }

  render(alpha: number, dt: number) {
    if (!this.broken) {
      this.interp.apply(alpha);
      // '뿅': 0에서 살짝 넘치게 커졌다가 제 크기로
      if (this.popT >= 0) {
        this.popT += dt;
        const t = Math.min(1, this.popT / 0.3);
        const sc = t < 0.6 ? (t / 0.6) * 1.2 : 1.2 - ((t - 0.6) / 0.4) * 0.2;
        this.mesh.scale.setScalar(Math.max(0.001, sc));
        if (t >= 1) {
          this.popT = -1;
          this.mesh.scale.setScalar(1);
        }
      }
      return;
    }
    const fade = this.pieceAge > PIECE_LIFE ? 1 - (this.pieceAge - PIECE_LIFE) / PIECE_FADE : 1;
    for (const p of this.pieces) {
      if (!p.mesh.visible) continue;
      p.interp.apply(alpha);
      p.mesh.scale.setScalar(Math.max(0.001, fade));
    }
  }
}

export class Props {
  readonly list: Prop[] = [];

  constructor(phys: Physics, scene: THREE.Scene) {
    for (const [x, floor, z, yaw = 0] of level.crates)
      this.list.push(new Prop(this.list.length, 'crate', phys, scene, { pos: new THREE.Vector3(x, 0.4 + floor * 0.8, z), yaw }));
    for (const [x, z, yaw] of level.chairs) this.list.push(new Prop(this.list.length, 'chair', phys, scene, { pos: new THREE.Vector3(x, 0, z), yaw }));
  }

  get(id: number) {
    return this.list[id];
  }

  step(dt: number) {
    for (const p of this.list) p.step(dt);
  }

  render(alpha: number, dt: number) {
    for (const p of this.list) p.render(alpha, dt);
  }

  clearBlood() {
    for (const p of this.list) p.blood.clear();
  }

  reset() {
    for (const p of this.list) p.reset();
  }
}
