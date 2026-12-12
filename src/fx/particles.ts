import * as THREE from 'three';
import { toonMat } from '../render/toon';
import { rand } from '../core/pool';

export type ParticleKind = 'tooth' | 'spit' | 'blood' | 'dust' | 'chip' | 'star' | 'rubble';

interface KindDef {
  geo: THREE.BufferGeometry;
  color: number;
  max: number;
  gravity: number;
  drag: number;
  bounce: number; // <0 이면 바닥에 닿을 때 사라짐
  grow: number; // 수명 동안 크기 변화(먼지는 커지며 사라짐)
}

const DEFS: Record<ParticleKind, KindDef> = {
  tooth: { geo: new THREE.BoxGeometry(0.05, 0.065, 0.04), color: 0xfffbef, max: 60, gravity: 18, drag: 0.5, bounce: 0.45, grow: 0 },
  spit: { geo: new THREE.IcosahedronGeometry(0.025, 0), color: 0xbfe6ff, max: 160, gravity: 14, drag: 1.2, bounce: -1, grow: -0.6 },
  blood: { geo: new THREE.IcosahedronGeometry(0.022, 0), color: 0xd8262e, max: 160, gravity: 16, drag: 0.8, bounce: -1, grow: -0.2 },
  dust: { geo: new THREE.IcosahedronGeometry(0.18, 1), color: 0xf3ead8, max: 120, gravity: -0.6, drag: 3.5, bounce: 0.1, grow: 1.6 },
  chip: { geo: new THREE.BoxGeometry(0.09, 0.03, 0.05), color: 0xd9a05b, max: 140, gravity: 18, drag: 0.6, bounce: 0.3, grow: 0 },
  rubble: { geo: new THREE.BoxGeometry(0.2, 0.15, 0.17), color: 0x5f8f9c, max: 90, gravity: 18, drag: 0.4, bounce: 0.25, grow: 0 },
  star: { geo: new THREE.OctahedronGeometry(0.06, 0), color: 0xffe14d, max: 40, gravity: 0, drag: 2.5, bounce: 0, grow: -1 },
};

class Group {
  readonly mesh: THREE.InstancedMesh;
  private pos: Float32Array;
  private vel: Float32Array;
  private rot: Float32Array;
  private spin: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private size: Float32Array;
  private next = 0;
  private alive = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    readonly def: KindDef,
    private onLand?: (p: THREE.Vector3) => void,
  ) {
    const n = def.max;
    this.mesh = new THREE.InstancedMesh(def.geo, toonMat(def.color), n);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.rot = new Float32Array(n * 3);
    this.spin = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n);
    this.size = new Float32Array(n);
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < n; i++) this.mesh.setMatrixAt(i, this.m);
    this.mesh.count = n;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  spawn(p: THREE.Vector3, v: THREE.Vector3, life: number, size = 1) {
    const i = this.next;
    this.next = (this.next + 1) % this.def.max;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.vel.set([v.x, v.y, v.z], i * 3);
    this.rot.set([rand(0, 6), rand(0, 6), rand(0, 6)], i * 3);
    this.spin.set([rand(-15, 15), rand(-15, 15), rand(-15, 15)], i * 3);
    this.life[i] = life;
    this.maxLife[i] = life;
    this.size[i] = size;
    this.alive = this.def.max;
    this.mesh.visible = true;
  }

  update(dt: number) {
    if (this.alive === 0) return;
    const d = this.def;
    let any = false;
    const drag = Math.exp(-d.drag * dt);
    for (let i = 0; i < d.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = i * 3;
      if (this.life[i] <= 0) {
        this.m.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.m);
        continue;
      }
      any = true;
      this.vel[k + 1] -= d.gravity * dt;
      this.vel[k] *= drag;
      this.vel[k + 1] *= drag;
      this.vel[k + 2] *= drag;
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] += this.vel[k + 1] * dt;
      this.pos[k + 2] += this.vel[k + 2] * dt;
      if (this.pos[k + 1] < 0.02 && this.vel[k + 1] < 0) {
        if (d.bounce < 0) {
          this.p.set(this.pos[k], 0, this.pos[k + 2]);
          this.onLand?.(this.p);
          this.life[i] = 0;
          this.m.makeScale(0, 0, 0);
          this.mesh.setMatrixAt(i, this.m);
          continue;
        }
        this.pos[k + 1] = 0.02;
        this.vel[k + 1] *= -d.bounce;
        this.vel[k] *= 0.6;
        this.vel[k + 2] *= 0.6;
        this.spin[k] *= 0.5;
        this.spin[k + 2] *= 0.5;
      }
      this.rot[k] += this.spin[k] * dt;
      this.rot[k + 1] += this.spin[k + 1] * dt;
      this.rot[k + 2] += this.spin[k + 2] * dt;
      const t = 1 - this.life[i] / this.maxLife[i];
      let sc = this.size[i] * Math.max(0.001, 1 + d.grow * t);
      if (d.grow > 0) sc *= 1 - t * t; // 먼지는 커지다 사라짐
      this.e.set(this.rot[k], this.rot[k + 1], this.rot[k + 2]);
      this.q.setFromEuler(this.e);
      this.p.set(this.pos[k], this.pos[k + 1], this.pos[k + 2]);
      this.s.setScalar(sc);
      this.m.compose(this.p, this.q, this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (!any) {
      this.alive = 0;
      this.mesh.visible = false;
    }
  }

  clear() {
    this.life.fill(0);
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < this.def.max; i++) this.mesh.setMatrixAt(i, this.m);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.alive = 0;
    this.mesh.visible = false;
  }
}

export class Particles {
  private groups: Record<ParticleKind, Group>;
  private v = new THREE.Vector3();

  constructor(scene: THREE.Scene, onBloodLand: (p: THREE.Vector3) => void) {
    this.groups = {
      tooth: new Group(scene, DEFS.tooth),
      spit: new Group(scene, DEFS.spit),
      blood: new Group(scene, DEFS.blood, onBloodLand),
      dust: new Group(scene, DEFS.dust),
      chip: new Group(scene, DEFS.chip),
      star: new Group(scene, DEFS.star),
      rubble: new Group(scene, DEFS.rubble),
    };
  }

  // dir 방향 원뿔로 퍼뜨린다
  burst(kind: ParticleKind, at: THREE.Vector3, dir: THREE.Vector3, count: number, speed: [number, number], spread: number, life: [number, number], size: [number, number] = [1, 1]) {
    const g = this.groups[kind];
    for (let i = 0; i < count; i++) {
      this.v
        .set(rand(-1, 1), rand(-1, 1), rand(-1, 1))
        .multiplyScalar(spread)
        .add(dir)
        .normalize()
        .multiplyScalar(rand(speed[0], speed[1]));
      g.spawn(at, this.v, rand(life[0], life[1]), rand(size[0], size[1]));
    }
  }

  // 바닥에 퍼지는 먼지 고리
  dustRing(at: THREE.Vector3, count: number, speed: number) {
    const g = this.groups.dust;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      this.v.set(Math.cos(a) * speed, rand(0.3, 1.2), Math.sin(a) * speed);
      g.spawn(at, this.v, rand(0.35, 0.6), rand(0.6, 1.1));
    }
  }

  update(dt: number) {
    for (const g of Object.values(this.groups)) g.update(dt);
  }

  clear() {
    for (const g of Object.values(this.groups)) g.clear();
  }
}
