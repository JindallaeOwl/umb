import * as THREE from 'three';
import { Loop, type FrameInfo } from './core/loop';
import { Input } from './core/input';
import { clamp } from './core/pool';
import { Graphics } from './render/renderer';
import { Physics, type Owner } from './physics/world';
import { buildArena } from './world/arena';
import { Props } from './world/props';
import { Dummy, DUMMY_TYPES } from './enemy/dummy';
import { Player } from './player/controller';
import { Hands } from './player/hands';
import { SlapSystem } from './player/slap';
import { CameraFX } from './fx/shake';
import { Particles } from './fx/particles';
import { Decals } from './fx/decals';
import { Sfx } from './fx/audio';
import { Impact } from './fx/impact';
import { tuning } from './debug/tuning';
import { createPanel, type Stats } from './debug/panel';

const _n = new THREE.Vector3();
const _pt = new THREE.Vector3();

export class Game {
  private gfx: Graphics;
  private phys = new Physics();
  private input: Input;
  private loop: Loop;
  private player!: Player;
  private hands!: Hands;
  private slap!: SlapSystem;
  private dummies: Dummy[] = [];
  private props!: Props;
  private cam = new CameraFX();
  private particles!: Particles;
  private decals!: Decals;
  private sfx = new Sfx();
  private impact!: Impact;
  private now = 0;
  private lastMouse = { x: 0, y: 0 };
  private crosshair = document.querySelector<HTMLDivElement>('#crosshair')!;
  private crossPop = 0;
  private stats: Stats = { fps: 0, drawCalls: 0, triangles: 0, bodies: 0, pixelRatio: 1 };
  private statT = 0;
  private statFrames = 0;
  private lastFov = 0;

  constructor(container: HTMLElement) {
    this.gfx = new Graphics(container);
    this.input = new Input(container);
    container.addEventListener('pointerdown', () => this.sfx.resume());
    this.loop = new Loop({ step: (dt) => this.step(dt), render: (f) => this.render(f) });
  }

  async start() {
    await this.phys.init();
    const scene = this.gfx.scene;

    buildArena(scene, this.phys);
    this.props = new Props(this.phys, scene);
    this.dummies = [
      new Dummy(0, DUMMY_TYPES.normal, this.phys, scene, new THREE.Vector3(-3, 0, 0)),
      new Dummy(1, DUMMY_TYPES.big, this.phys, scene, new THREE.Vector3(0, 0, -2)),
      new Dummy(2, DUMMY_TYPES.light, this.phys, scene, new THREE.Vector3(3, 0, 0)),
    ];
    this.player = new Player(this.phys);
    this.hands = new Hands(this.gfx.handScene);
    this.decals = new Decals(scene);
    this.particles = new Particles(scene, (p) => {
      if (tuning.fx.decals && Math.random() < 0.5) this.decals.splat(p, 0.12 + Math.random() * 0.18);
    });
    this.impact = new Impact(this.loop, this.gfx, this.cam, this.particles, this.sfx);
    this.slap = new SlapSystem({
      input: this.input,
      player: this.player,
      hands: this.hands,
      dummies: this.dummies,
      props: this.props,
      phys: this.phys,
      impact: this.impact,
      sfx: this.sfx,
      post: this.gfx.post,
      cam: this.cam,
      onHit: (s) => {
        this.crossPop = Math.max(this.crossPop, 0.4 + s);
        this.hands.impact(s);
      },
    });

    const panel = createPanel(this.stats, () => this.reset());
    this.input.onLock.push(() => this.sfx.resume());
    this.input.onKey.push((code) => {
      if (code === 'Backquote') panel.toggle();
    });

    this.gfx.renderer.info.autoReset = false;
    // 개발 모드에서만 자동 테스트용으로 노출
    if (import.meta.env.DEV) (window as unknown as { __game: Game }).__game = this;
    this.loop.start();
  }

  private reset() {
    this.slap.reset();
    this.player.reset();
    this.props.reset();
    for (const d of this.dummies) d.reset();
    this.particles.clear();
    this.decals.clear();
  }

  // ── 고정 스텝 ───────────────────────────────
  private step(dt: number) {
    this.now += dt;
    if (this.input.consumePressed('reset')) this.reset();

    this.player.fixedUpdate(dt, this.input);
    this.slap.fixedUpdate(dt, this.now);
    for (const d of this.dummies) d.preStep();

    this.phys.step();
    this.phys.events.drainCollisionEvents((h1, h2, started) => {
      if (started) this.onCollision(h1, h2);
    });

    const ragdolls = this.dummies.filter((d) => d.state === 'ragdoll').length;
    for (const d of this.dummies) d.postStep(dt, this.now, this.player.position, ragdolls);
    this.props.step(dt);
  }

  private onCollision(h1: number, h2: number) {
    const o1 = this.phys.ownerOf(h1);
    const o2 = this.phys.ownerOf(h2);
    if (!o1 || !o2) return;
    if (o1.kind === 'dummy' && this.dummies[o1.id].flying) this.onFlightHit(this.dummies[o1.id], o2, h2);
    else if (o2.kind === 'dummy' && this.dummies[o2.id].flying) this.onFlightHit(this.dummies[o2.id], o1, h1);
  }

  // 날아가는 허수아비가 무언가에 부딪힘
  private onFlightHit(d: Dummy, other: Owner, otherHandle: number) {
    const c = tuning.collide;
    const v = d.preVel.clone();
    const speed = v.length();
    const dir = v.clone().normalize();

    if (other.kind === 'prop') {
      const prop = this.props.get(other.id);
      if (prop.broken || speed < c.breakSpeed) return;
      prop.shatter(v);
      d.setFlightVelocity(v.multiplyScalar(c.breakKeep));
      this.impact.hit({ strength: clamp(speed / 35, 0, 1), point: prop.position, dir, kind: 'break' });
      return;
    }

    if (other.kind === 'dummy') {
      const o = this.dummies[other.id];
      if (!o.standing || speed < 5) return;
      o.react(clamp(speed / 30, 0, 1), dir);
      o.launch(v.clone().multiplyScalar(c.chainTransfer / o.type.launchMul));
      d.setFlightVelocity(v.multiplyScalar(c.chainKeep));
      _pt.copy(d.center).add(o.center).multiplyScalar(0.5);
      this.impact.hit({ strength: clamp(speed / 30, 0, 1), point: _pt.clone(), dir, kind: 'chain', gore: true });
      return;
    }

    if (other.kind === 'ragdoll') {
      const o = this.dummies[other.id];
      o.hitPart(other.part, v.clone().multiplyScalar(4), this.now);
      return;
    }

    if (other.kind === 'static') {
      // 접촉 법선(벽 → 허수아비 방향)
      const otherCol = this.phys.world.getCollider(otherHandle);
      let found = false;
      this.phys.world.contactPair(d.collider, otherCol, (m, flipped) => {
        const n = m.normal();
        _n.set(n.x, n.y, n.z);
        if (!flipped) _n.negate();
        found = true;
      });
      if (!found) _n.copy(dir).negate();
      const into = -v.dot(_n);
      if (into < c.wallSpeed) return;
      const s = clamp(into / 32, 0, 1);
      const isFloor = _n.y > 0.7;
      _pt.copy(d.center).addScaledVector(_n, -0.3 * d.k);
      if (isFloor) _pt.y = 0;
      if (tuning.fx.decals) this.decals.crack(_pt, _n, (isFloor ? 0.6 : 0.8) + s * 1.4);
      this.impact.hit({ strength: s, point: _pt.clone(), dir, kind: isFloor ? 'floor' : 'wall' });
    }
  }

  // ── 렌더 ───────────────────────────────────
  private render(f: FrameInfo) {
    const mouse = this.input.takeMouse();
    if (this.input.locked) this.player.look(mouse.x, mouse.y);
    this.lastMouse = mouse;

    this.cam.update(f.realDt);
    const camera = this.gfx.camera;
    this.player.eye(camera.position, f.alpha).add(this.cam.offset);
    camera.rotation.set(this.player.pitch + this.cam.rot.x, this.player.yaw + this.cam.rot.y, this.cam.rot.z, 'YXZ');
    camera.updateMatrixWorld();
    this.sfx.listen(camera);
    const fov = this.gfx.baseFov + this.cam.fovOffset();
    if (Math.abs(fov - this.lastFov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
      this.lastFov = fov;
    }

    this.hands.update(
      f.simDt,
      f.realDt,
      this.player.horizontalSpeed,
      this.player.grounded,
      this.lastMouse,
      this.cam.offset,
      this.player.vel,
      this.player.yaw,
    );
    for (const d of this.dummies) d.render(f.alpha, f.simDt);
    this.props.render(f.alpha);
    this.particles.update(f.simDt);

    // 조준점이 맞힐 때 톡 튄다
    this.crossPop = Math.max(0, this.crossPop - f.realDt * 6);
    this.crosshair.style.transform = `scale(${1 + this.crossPop})`;

    this.gfx.renderer.info.reset();
    this.gfx.render(f.realDt);
    this.updateStats(f.realDt);
  }

  private updateStats(dt: number) {
    this.statT += dt;
    this.statFrames++;
    if (this.statT < 0.5) return;
    const info = this.gfx.renderer.info.render;
    this.stats.fps = Math.round(this.statFrames / this.statT);
    this.stats.drawCalls = info.calls;
    this.stats.triangles = info.triangles;
    let active = 0;
    this.phys.world.forEachActiveRigidBody(() => active++);
    this.stats.bodies = active;
    this.stats.pixelRatio = Math.round(this.gfx.currentPixelRatio * 100) / 100;
    this.statT = 0;
    this.statFrames = 0;
  }
}
