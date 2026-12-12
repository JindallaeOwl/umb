import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { Interp } from '../physics/interp';
import { toonMesh, toonVertexMat, paint } from '../render/toon';
import { rand } from '../core/pool';

type PropKind = 'crate' | 'chair';

interface PieceDef {
  size: [number, number, number];
  pos: [number, number, number];
}

interface Piece {
  body: RAPIER.RigidBody;
  mesh: THREE.Mesh;
  interp: Interp;
  local: THREE.Vector3;
}

const COLORS: Record<PropKind, number> = { crate: 0xd9a05b, chair: 0x9a6340 };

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

const PIECE_LIFE = 3;
const PIECE_FADE = 0.35;

const geoCache = new Map<string, THREE.BoxGeometry>();
function boxGeo(s: [number, number, number]) {
  const key = s.join(',');
  let g = geoCache.get(key);
  if (!g) {
    g = new THREE.BoxGeometry(...s);
    geoCache.set(key, g);
  }
  return g;
}

let crateGeo: THREE.BufferGeometry | null = null;
function getCrateGeo() {
  if (!crateGeo) {
    crateGeo = mergeGeometries([
      paint(new THREE.BoxGeometry(0.8, 0.8, 0.8), COLORS.crate),
      paint(new THREE.BoxGeometry(0.82, 0.14, 0.82), 0xa86f35),
    ]);
  }
  return crateGeo;
}

let chairGeo: THREE.BufferGeometry | null = null;
function getChairGeo() {
  if (!chairGeo) {
    chairGeo = mergeGeometries(
      CHAIR_PIECES.map((p) => new THREE.BoxGeometry(...p.size).translate(...p.pos)),
    );
  }
  return chairGeo;
}

export class Prop {
  readonly body: RAPIER.RigidBody;
  readonly mesh: THREE.Mesh;
  readonly interp: Interp;
  readonly pieces: Piece[] = [];
  broken = false;
  private pieceAge = 0;

  constructor(
    readonly id: number,
    readonly kind: PropKind,
    phys: Physics,
    scene: THREE.Scene,
    private home: { pos: THREE.Vector3; yaw: number },
  ) {
    const w = phys.world;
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
      this.mesh = toonMesh(getCrateGeo(), color, { outline: 0.025, mat: toonVertexMat() });
      const c = w.createCollider(
        RAPIER.ColliderDesc.cuboid(0.4, 0.4, 0.4).setMass(9).setFriction(0.8).setCollisionGroups(GROUPS.prop),
        this.body,
      );
      phys.own(c, { kind: 'prop', id });
    } else {
      this.mesh = toonMesh(getChairGeo(), color, { outline: 0.02 });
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
    }
    scene.add(this.mesh);
    this.interp = new Interp(this.body, this.mesh);

    const defs = kind === 'crate' ? CRATE_PIECES : CHAIR_PIECES;
    for (const d of defs) {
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
      phys.own(pc, { kind: 'debris' });
      const pm = toonMesh(boxGeo(d.size), color, { outline: 0.018 });
      pm.visible = false;
      scene.add(pm);
      this.pieces.push({ body: pb, mesh: pm, interp: new Interp(pb, pm), local: new THREE.Vector3(...d.pos) });
    }
  }

  get position() {
    const t = this.body.translation();
    return new THREE.Vector3(t.x, t.y, t.z);
  }

  // 부서짐: 통짜 몸체를 끄고 미리 나눈 조각으로 바꿔치기
  shatter(vel: THREE.Vector3) {
    if (this.broken) return;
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

  push(impulse: THREE.Vector3) {
    if (this.broken) return;
    this.body.applyImpulse(impulse, true);
  }

  reset() {
    this.broken = false;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.home.yaw);
    this.body.setEnabled(true);
    this.body.setTranslation(this.home.pos, true);
    this.body.setRotation(q, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.interp.snap();
    this.mesh.visible = true;
    for (const p of this.pieces) {
      p.body.setEnabled(false);
      p.mesh.visible = false;
    }
  }

  step(dt: number) {
    if (!this.broken) {
      this.interp.record();
      return;
    }
    if (this.pieceAge > PIECE_LIFE + PIECE_FADE) return;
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

  render(alpha: number) {
    if (!this.broken) {
      this.interp.apply(alpha);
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
    const crate = (x: number, y: number, z: number, yaw = 0) =>
      this.list.push(new Prop(this.list.length, 'crate', phys, scene, { pos: new THREE.Vector3(x, 0.4 + y * 0.8, z), yaw }));
    const chair = (x: number, z: number, yaw = 0) =>
      this.list.push(new Prop(this.list.length, 'chair', phys, scene, { pos: new THREE.Vector3(x, 0, z), yaw }));

    // 상자 더미 3곳
    crate(-8, 0, -8);
    crate(-7.1, 0, -8);
    crate(-7.55, 1, -8);
    crate(8, 0, -9, 0.3);
    crate(8.9, 0, -8.7, 0.1);
    crate(8.45, 1, -8.85, 0.2);
    crate(-9.5, 0, 3);
    crate(-9.5, 1, 3, 0.4);
    // 낱개 상자
    crate(2.5, 0, -8, 0.5);
    crate(-2.8, 0, -9.5, 0.2);
    crate(9.5, 0, 4, 0.7);
    // 의자
    chair(-3.5, -4.5, 0.4);
    chair(3.8, -3.8, -0.6);
    chair(0.5, -7, 2.8);
    chair(7, 1.5, 1.2);
  }

  get(id: number) {
    return this.list[id];
  }

  step(dt: number) {
    for (const p of this.list) p.step(dt);
  }

  render(alpha: number) {
    for (const p of this.list) p.render(alpha);
  }

  reset() {
    for (const p of this.list) p.reset();
  }
}
