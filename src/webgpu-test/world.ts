// @ts-nocheck — 시험용: 게임 클래스의 private 멤버까지 직접 다룬다
import * as THREE from 'three';
import { Physics, RAPIER, G, groups } from '../physics/world';
import { buildArena, ARENA_HALF, pillarBlood } from '../world/arena';
import { Walls, WALL_H, WALL_T } from '../world/walls';
import { Props } from '../world/props';
import { Dummy, DUMMY_TYPES } from '../enemy/dummy';
import { Hands } from '../player/hands';
import { Particles } from '../fx/particles';
import { SmokeFx } from '../fx/smokefx';
import { WallBlood } from '../fx/wallBlood';
import { updateSurfaceBlood } from '../fx/surfaceBlood';
import { tuning } from '../debug/tuning';

// 비교용 장면: 게임의 실제 벽·인형·손·연기 코드를 그대로 쓴다.
// 난수 씨앗과 시간(1/60초 고정)이 같아서, WebGL 쪽과 WebGPU 쪽이 프레임 단위로 같은 장면이 된다

const DT = 1 / 60;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const STILL = { x: 0, y: 0 };

// 시뮬레이션 동안만 고정 난수를 쓴다(그리는 중에는 three가 렌더러마다 난수를 다르게 쓴다)
const native = Math.random;
let seed = 1;
const seeded = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
function withSeed(f) {
  Math.random = seeded;
  try {
    return f();
  } finally {
    Math.random = native;
  }
}

export const SHOTS = [
  {
    name: '인형',
    frames: 240,
    cam: [V(0, 1.3, 2.7), V(0, 0.85, 0)],
    at(w, f) {
      if (f !== 1) return;
      w.place(0, -1.4, 0);
      w.place(1, 0, -0.3);
      w.place(2, 1.4, 0);
      w.hit(0, 0.05, 1.5, 0.9, 1);
      w.hit(0, -0.1, 1.05, 0.5, -1);
      w.hit(1, 0.1, 1.45, 0.9, 1);
      for (let i = 0; i < 4; i++) w.hit(1, -0.15, 0.85, 1, 1);
      w.hit(2, 0, 0.95, 0.9, 1);
      for (const [i, x, y] of [[0, 0.1, 1.15], [0, -0.1, 0.5], [1, 0.25, 1], [1, -0.3, 0.7], [2, 0.05, 0.6], [2, -0.1, 0.35]]) w.bleedOn(i, x, y);
    },
  },
  {
    name: '쓰러짐',
    frames: 200,
    cam: [V(0, 1.6, 2.6), V(0, 0.5, -1)],
    at(w, f) {
      if (f === 1) {
        w.place(0, -1.4, 0);
        w.place(1, 0, -0.6);
        w.place(2, 1.4, 0);
        for (const i of [0, 1, 2]) w.hit(i, 0, 0.8, 1, 1), w.bleedOn(i, 0.1, 0.6);
      }
      if (f === 20) [V(1.5, 3, -2), V(-1, 3, -3), V(-2, 4, -2)].forEach((v, i) => w.dummies[i].launch(v));
    },
  },
  {
    name: '벽 관통',
    frames: 330,
    cam: [V(2.6, 1.7, -5.6), V(-0.4, 2, -13)],
    at(w, f) {
      const d = w.dummies[0];
      if (f === 1) {
        w.place(0, 0, -7);
        w.place(1, 6, 4);
        w.place(2, 8, 4);
        for (let k = 0; k < 3; k++) w.particles.burst('blood', V(-1 + k * 0.6, 1.8, -11.4), V(0, 0.1, -1), 6, [5, 8], 0.4, [1.5, 2], [0.8, 1.8]);
      }
      if (f === 40) d.launch(V(0, 2.5, -34));
      if (f > 40 && !w.broke && d.center.z < -11.9) {
        w.broke = true;
        const v = V(0, 1, -34), at = d.center.clone().setZ(-ARENA_HALF), n = V(0, 0, 1), dir = V(0, 0, -1);
        const cells = w.walls.cells.filter((c) => c.wall === 0);
        const hit = cells.reduce((a, b) => (a.rest.distanceTo(at) < b.rest.distanceTo(at) ? a : b));
        w.walls.smash(hit.id, at, v, 0.95, d.center, 0.6, 1);
        d.setFlightVelocity(v.multiplyScalar(0.7));
        w.particles.burst('rubble', at, dir, 17, [3, 9], 0.9, [1.2, 2], [0.8, 1.6], true);
        w.particles.burst('grit', at, dir, 44, [3, 12], 1.1, [2.5, 4.5], [0.6, 1.5]);
        w.smokeFx.lastT = -1e9; // 건너뛰며 재생해도 두 번째 연기가 무시되지 않게
        w.smokeFx.breach(at, n, dir, WALL_T);
        w.shock(at, 1);
      }
    },
  },
  {
    name: '묻은 피',
    frames: 240,
    cam: [V(1.4, 1.5, -8.6), V(1.2, 1.1, -13)],
    at(w, f) {
      if (f === 1) w.place(0, 6, 5), w.place(1, 0, 6), w.place(2, 8, 5);
      if (f === 5 || f === 45) {
        for (let k = 0; k < 4; k++) w.particles.burst('blood', V(-0.6 + k * 0.5, 1.9, -11.2), V(0, 0.1, -1), 7, [4, 7], 0.45, [1.5, 2], [0.7, 1.9]);
        w.particles.burst('blood', V(2.5, 0.9, -6.6), V(0, 0, -1), 14, [4, 7], 0.3, [1.5, 2], [0.7, 1.7]);
        w.particles.burst('blood', V(3.9, 1.6, -5.2), V(1, 0.1, 0), 10, [4, 7], 0.3, [1.5, 2], [0.7, 1.7]);
      }
      if (f === 150) w.props.list.find((p) => Math.hypot(p.position.x - 2.5, p.position.z + 8) < 0.4)?.shatter(V(0, 1, -2));
    },
  },
  {
    name: '싸대기',
    frames: 100,
    cam: [V(0, 1.6, 2), V(0, 1.4, -2)],
    at(w, f) {
      if (f === 1) w.place(0, 0, 0.4), w.place(1, -2.4, -2), w.place(2, 2.4, -2);
      if (f === 20) w.hands.slap(false, tuning.slap.swingTime, tuning.slap.hitDelay / tuning.slap.swingTime);
      if (f === 25) {
        w.hit(0, 0, 1.45, 1, 1);
        w.dummies[0].react(0.9, V(-1, 0, 0));
        w.hands.impact(0.9);
        w.shock(w.dummies[0].headWorld(V(0, 0, 0)), 1);
        w.post.speedLines(1);
        w.post.flash(0.1);
        w.particles.burst('spit', w.dummies[0].mouthWorld(V(0, 0, 0)), V(-1, 0.3, 0.3), 12, [3, 8], 0.3, [0.45, 0.8], [0.8, 1.7]);
        w.particles.burst('star', w.dummies[0].headWorld(V(0, 0, 0)), V(0, 1, 0), 9, [2, 5], 1, [0.3, 0.5], [1, 1.6]);
      }
    },
  },
  {
    name: '쥬스 손',
    frames: 200,
    cam: [V(0, 1.6, 6), V(0, 1.4, -2)],
    at(w, f) {
      if (f === 1) {
        w.place(0, -1.4, 2);
        w.place(1, 0, 1);
        w.place(2, 1.4, 2);
        w.hands.superGlow = 1;
        w.post.aura = 1;
      }
      if (f % 51 === 10) w.hands.beat(), w.post.beat();
    },
  },
];

export class TestWorld {
  shot = -1;
  frame = 0;
  private now = 0;
  private blooddt = 0;

  /** gfx: scene·handScene·camera·handCamera·post를 가진 것(게임의 Graphics 또는 WebGPU 쪽 흉내) */
  constructor(private gfx) {
    this.post = gfx.post;
  }

  async init() {
    this.phys = new Physics();
    await this.phys.init();
    seed = 7;
    withSeed(() => {
      const scene = this.gfx.scene;
      buildArena(scene, this.phys);
      this.walls = new Walls(this.phys, scene, ARENA_HALF);
      this.props = new Props(this.phys, scene);
      this.dummies = [DUMMY_TYPES.human, DUMMY_TYPES.orc, DUMMY_TYPES.goblin].map((t, i) => new Dummy(i, t, this.phys, scene, V((i - 1) * 2, 0, 0)));
      this.hands = new Hands(this.gfx.handScene);
      this.wallBlood = new WallBlood(ARENA_HALF * 2, WALL_H);
      this.walls.bloodU.uBloodTex.value = this.wallBlood.rt.texture;
      this.particles = new Particles(scene, () => {}, (p, v, dt, size) => this.bloodHit(p, v, dt, size));
      this.smokeFx = new SmokeFx(this.particles, { frozen: false });
      this.walls.onTrail = (p) => this.particles.trailPuff(p, 1.3);
      this.walls.onLand = (pos, speed) => {
        const s = Math.min(1, speed / 16);
        const at = pos.clone().setY(Math.max(0.15, pos.y - 0.4));
        this.particles.burst('smoke', at, V(0, 1, 0), 2 + Math.floor(s * 3), [0.8, 2.2], 1, [0.3, 0.5], [0.5, 0.9 + s * 0.4]);
        this.particles.burst('grit', at, V(0, 1, 0), 3 + Math.floor(s * 8), [1.5, 4.5], 1, [1.8, 3], [0.6, 1.3]);
      };
    });
  }

  // ── 장면 도우미 ──
  place(i, x, z) {
    const d = this.dummies[i];
    d.home.set(x, 0, z);
    d.yaw = d.homeYaw = 0; // 카메라(+z) 쪽
    d.reset();
    d.visualQ.identity();
  }
  private aim(i, x, y) {
    const d = this.dummies[i];
    d.render(1, 0);
    d.root.updateMatrixWorld(true);
    return d.locate(V(d.home.x + x, y, d.home.z + 3), V(0, 0, -1), 5);
  }
  hit(i, x, y, strength, mirror) {
    const h = this.aim(i, x, y);
    if (h) this.dummies[i].mark(h, strength, mirror, 1);
  }
  bleedOn(i, x, y) {
    const h = this.aim(i, x, y);
    if (h) this.dummies[i].addBlood(h, 3, 0.13);
  }
  shock(at, strength) {
    const s = at.clone().project(this.gfx.camera);
    this.post.shock(new THREE.Vector2(s.x * 0.5 + 0.5, s.y * 0.5 + 0.5), strength);
  }
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  private bloodHit(p, v, dt, size) {
    const sp = v.length();
    if (sp < 1e-3) return false;
    this.ray.origin = { x: p.x, y: p.y, z: p.z };
    this.ray.dir = { x: v.x / sp, y: v.y / sp, z: v.z / sp };
    const h = this.phys.world.castRayAndGetNormal(this.ray, sp * dt + 0.01, true, undefined, groups(0xffff, G.WALL | G.DEBRIS | G.STATIC | G.PROP | G.DECOR));
    const o = h && this.phys.ownerOf(h.collider.handle);
    if (!o) return false;
    const at = p.clone().addScaledVector(v, h.timeOfImpact / sp);
    const n = V(h.normal.x, h.normal.y, h.normal.z);
    if (n.lengthSq() < 0.5) return false;
    const R = 0.07 + 0.11 * size;
    if (o.kind === 'wall') {
      const b = this.walls.bloodHit(o.id, at, n, v);
      if (b) this.wallBlood.add(b.wall, b.u, b.y, R, b.du, b.dv, v.dot(n));
    } else if (o.kind === 'static' && o.pillar) pillarBlood.add(at, n, V(0, -1, 0), v, R);
    else if (o.kind === 'prop') this.props.get(o.id).addBlood(-1, at, n, v, R);
    else if (o.kind === 'debris' && o.prop !== undefined) this.props.get(o.prop).addBlood(o.piece, at, n, v, R);
    else return false;
    return true;
  }

  // ── 진행 ──
  private reset(shot) {
    this.shot = shot;
    this.frame = 0;
    this.now = 0;
    this.broke = false;
    seed = 1000 + shot;
    this.props.reset();
    this.walls.reset();
    for (const d of this.dummies) d.reset();
    this.particles.clear();
    this.smokeFx.clear();
    this.wallBlood.clear();
    pillarBlood.clear();
    this.hands.superGlow = 0;
    const p = this.post;
    Object.assign(p, { aura: 0, lines: 0, shockT: 1, flashT: 0, flashFrames: 0, time: 0, beatAge: 9 });
    const [pos, look] = SHOTS[shot].cam;
    const c = this.gfx.camera;
    c.position.copy(pos);
    c.rotation.order = 'YXZ';
    c.lookAt(look);
    c.updateMatrixWorld();
    for (let i = 0; i < 90; i++) this.hands.update(DT, DT, 0, true, STILL, V(0, 0, 0), V(0, 0, 0), 0); // 앞 장면의 손 출렁임 가라앉히기
  }

  private step() {
    this.frame++;
    this.now += DT;
    SHOTS[this.shot].at(this, this.frame);
    for (const d of this.dummies) d.preStep();
    this.phys.step();
    this.phys.events.drainCollisionEvents(() => {});
    const limp = this.dummies.filter((d) => d.limp).length;
    for (const d of this.dummies) d.postStep(DT, this.now, limp);
    this.props.step(DT);
    this.walls.step(DT);
    this.hands.update(DT, DT, 0, true, STILL, V(0, 0, 0), V(0, 0, 0), 0);
    for (const d of this.dummies) {
      d.viewer = this.gfx.camera.position;
      d.render(1, DT);
    }
    this.props.render(1, DT);
    this.walls.render(1, DT);
    this.smokeFx.update(DT);
    updateSurfaceBlood(DT);
    this.particles.update(DT);
    this.post.update(DT, this.gfx.camera.aspect);
    this.blooddt += DT;
  }

  /** 장면 shot의 frame번째 프레임까지 진행 */
  goto(shot, frame) {
    withSeed(() => {
      if (shot !== this.shot || frame < this.frame) this.reset(shot);
      while (this.frame < frame) this.step();
    });
  }

  /** 벽 피 그림판은 렌더러가 있어야 그린다(draw 직전) */
  paintBoard(renderer) {
    this.wallBlood.update(this.blooddt, renderer);
    this.blooddt = 0;
  }
}
