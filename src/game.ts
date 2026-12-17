import * as THREE from 'three';
import { Loop, type FrameInfo } from './core/loop';
import { Input } from './core/input';
import { clamp, damp, rand } from './core/pool';
import { Graphics } from './render/renderer';
import { Physics, RAPIER, G, groups, type Owner } from './physics/world';
import { buildArena, ARENA_HALF, pillarBlood, PILLAR_BASE, PILLAR_BASE_H } from './world/arena';
import { updateSurfaceBlood } from './fx/surfaceBlood';
import { Walls, WALL_T } from './world/walls';
import { level, switchLevel, LEVEL_BAND } from './world/level';
import { WALL_KINDS, type WallSpec } from './world/wallKinds';
import type { WallFrame } from './world/wallShared';
import { Props, type Prop } from './world/props';
import { Field } from './world/field';
import { Incursion } from './world/incursion';
import { Dummy, DUMMY_TYPES, type BodyHit } from './enemy/dummy';
import { Brawl } from './enemy/brawl';
import { Player } from './player/controller';
import { Hands } from './player/hands';
import { Avatar } from './player/avatar';
import { JetFlame } from './fx/jetFlame';
import { ChaseCam } from './player/chaseCam';
import { JuiceCan } from './player/juice';
import { SlapSystem } from './player/slap';
import { CameraFX } from './fx/shake';
import { Particles } from './fx/particles';
import { BloodSplats } from './fx/bloodSplats';
import { WallBlood } from './fx/wallBlood';
import { CornerBlood, PillarCorners, wallEdges } from './fx/cornerBlood';
import { bloodColor, bloodDry, OLD_BLOOD } from './fx/bloodShape';
import { SmokeFx } from './fx/smokefx';
import { Decals } from './fx/decals';
import { Sfx } from './fx/audio';
import { Impact } from './fx/impact';
import { tuning } from './debug/tuning';
import { setOutlines } from './render/toon';
import { parts } from './render/parts';
import { Sun, Clouds, type SunFace } from './world/sun';
import { PauseMenu } from './ui/pauseMenu';
import { SunView } from './ui/sunView';
import { openCurtain, reopen, takeReopen } from './ui/curtain';
import { applySettings, saveSettings, settings } from './core/settings';
import { SuperPunch } from './fx/superPunch';
import { createPanel, type Stats } from './debug/panel';

const _n = new THREE.Vector3();
const _pt = new THREE.Vector3();
const _clipLo = new THREE.Vector3();
const _clipHi = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _wallHe = { x: WALL_T / 2, y: 0, z: WALL_T / 2 };

const _bp = new THREE.Vector3();
const _bn = new THREE.Vector3();
const _bd = new THREE.Vector3();

export class Game {
  private gfx: Graphics;
  private phys = new Physics();
  private input: Input;
  private loop: Loop;
  private player!: Player;
  private hands!: Hands;
  private avatar!: Avatar; // 3인칭에서만 보이는 내 몸 + 제트팩
  private flame!: JetFlame;
  private chase!: ChaseCam;
  private eyeAt = new THREE.Vector3();
  private fightT = 9; // 마지막으로 때리거나 잡은 뒤 지난 시간
  private slap!: SlapSystem;
  private superPunch!: SuperPunch;
  private juice!: JuiceCan;
  private dummies: Dummy[] = []; // 연습 인형 3개 + 싸우는 고블린
  private practice: Dummy[] = [];
  private brawl!: Brawl;
  private props!: Props;
  private walls!: Walls;
  private field!: Field;
  private incursion!: Incursion;
  private sun!: Sun;
  private sunWatch = new THREE.Vector3();
  private clouds!: Clouds;
  private cam = new CameraFX();
  private particles!: Particles;
  private smokeFx!: SmokeFx;
  private blood!: BloodSplats;
  private wallBlood!: WallBlood;
  private cornerBlood!: CornerBlood;
  private pillarCorners!: PillarCorners;
  private decals!: Decals;
  private sfx = new Sfx();
  private impact!: Impact;
  private now = 0;
  private menu!: PauseMenu;
  private sunView!: SunView;
  private pause: 'off' | 'open' | 'closing' | 'await' | 'reopen' = 'off';
  private menuSun = { at: new THREE.Vector3(), face: 'base' as SunFace };
  private still: FrameInfo = { realDt: 0, simDt: 0, alpha: 0, time: 0 };
  private lastMouse = { x: 0, y: 0 };
  private crosshair = document.querySelector<HTMLDivElement>('#crosshair')!;
  private crossPop = 0;
  private stats: Stats = { fps: 0, drawCalls: 0, triangles: 0, bodies: 0, pixelRatio: 1 };
  private statT = 0;
  private statFrames = 0;
  private lastFov = 0;
  private lastPop = -1;
  private lastLand = -1;
  private wallHitAt: number[] = []; // 허수아비마다 마지막 벽꿍 시각(한 번에 여러 조각에 닿아도 한 번만)

  constructor(container: HTMLElement) {
    this.gfx = new Graphics(container);
    this.input = new Input(container);
    container.addEventListener('pointerdown', () => this.sfx.resume());
    this.loop = new Loop({ step: (dt) => this.step(dt), render: (f) => this.render(f) });
  }

  async start() {
    const again = takeReopen(); // 피 모양을 바꿔 새로 연 것이면 하던 모드
    await this.phys.init();
    const scene = this.gfx.scene;

    buildArena(scene, this.phys);
    this.field = new Field(scene, level.half + level.rim);
    this.incursion = new Incursion(scene);
    this.sun = new Sun(scene);
    this.clouds = new Clouds(scene);
    this.walls = new Walls(this.phys, scene, level.walls);
    this.props = new Props(this.phys, scene);
    const home = (i: number) => new THREE.Vector3(level.dummies[i][0], 0, level.dummies[i][1]);
    this.practice = [
      new Dummy(0, DUMMY_TYPES.human, this.phys, scene, home(0)),
      new Dummy(1, DUMMY_TYPES.orc, this.phys, scene, home(1)),
      new Dummy(2, DUMMY_TYPES.goblin, this.phys, scene, home(2)),
    ];
    this.player = new Player(this.phys);
    this.player.onDash = () => this.sfx.dash();
    // 화면은 건드리지 않는다: 시야를 확 넓혔다 되돌리고 흔들었더니 떠오르는 동안 끊겨 보였다
    this.player.onLaunch = () => {
      this.flame.ignite();
      this.sfx.engineKick(0.55);
    };
    this.player.onBump = (v, at) => {
      const s = clamp(v / 45, 0, 1);
      this.sfx.thud(0.12 + s * 0.45, at);
      this.cam.addTrauma(0.15 + s * 0.45);
      this.particles.burst('smoke', at, _n.set(0, 1, 0), 4 + Math.floor(s * 8), [1, 3 + s * 3], 1, [0.3, 0.55], [0.5, 1 + s]);
    };
    this.hands = new Hands(this.gfx.handScene);
    this.avatar = new Avatar(scene);
    this.chase = new ChaseCam(this.phys);
    this.avatar.jet.onClack = (k, fold) => this.sfx.clack(k, fold);
    this.avatar.jet.onMove = (fold) => this.sfx.servo(fold);
    this.decals = new Decals(scene);
    // 방 안에 선 벽의 발치(벽 모서리에 고인 피가 읽는다)
    const stands = this.walls.frames.filter((f) => f.back).map((f) => {
      const t = WALL_KINDS[f.def.kind].thick / 2, x = f.def.along === 'x';
      return new THREE.Vector4(f.def.x, f.def.z, x ? f.half : t, x ? t : f.half);
    });
    this.blood = new BloodSplats(scene, ARENA_HALF, PILLAR_BASE, stands);
    // 핏방울이 바닥에 떨어지면 하나하나 자국으로 퍼진다(큰 방울일수록 크게)
    this.wallBlood = new WallBlood(this.walls.sheet.w, this.walls.sheet.h);
    this.walls.bloodU.uBloodTex.value = this.wallBlood.rt.texture;
    this.cornerBlood = new CornerBlood(
      scene,
      wallEdges(this.walls.frames, this.walls.sheet.w, this.walls.sheet.h, this.walls.footSolid),
      this.wallBlood.rt.texture,
      new THREE.Vector2(1 / this.walls.sheet.w, 1 / this.walls.sheet.h),
      this.blood.rt.texture,
      ARENA_HALF,
    );
    this.pillarCorners = new PillarCorners(scene, PILLAR_BASE, PILLAR_BASE_H, this.blood.rt.texture, ARENA_HALF);
    this.particles = new Particles(
      scene,
      (p, v, size) => {
        if (tuning.fx.decals) this.blood.splat(p, (0.07 + 0.11 * size) * (0.85 + Math.random() * 0.3), v);
      },
      (p, v, dt, size, age, source) => this.bloodHit(p, v, dt, size, age, source),
    );
    this.flame = new JetFlame(scene, this.avatar.jet, this.particles);
    this.flame.onBoost = () => this.sfx.engineKick(1);
    this.smokeFx = new SmokeFx(this.particles, this.loop);
    this.smokeFx.onPunch = (p, k) => this.sfx.airPop(p, k);
    this.walls.onTrail = (p) => this.particles.trailPuff(p, 1.3);
    this.impact = new Impact(this.loop, this.gfx, this.cam, this.particles, this.sfx);
    // 구멍이 메워지는 '뿅', 허수아비가 사라지고 다시 서는 '뿅'
    // 조각이 하나씩 메워질 때마다 작은 '뽁', 무리의 마지막 조각에서 큰 '뿅'
    this.walls.onRestore = (pos, n, last) => {
      // 먼지는 보고 있는 쪽 면에서
      const cam = this.gfx.camera.position;
      const near = (cam.x - pos.x) * n.x + (cam.z - pos.z) * n.z < 0 ? -1 : 1;
      n = _n.copy(n).multiplyScalar(near);
      _pt.copy(pos).addScaledVector(n, 0.6);
      if (last) {
        this.sfx.pop(pos, rand(0.85, 1.05));
        this.particles.burst('smoke', _pt, n, 10, [1, 3.5], 1, [0.35, 0.6], [0.7, 1.2]);
        return;
      }
      if (this.now - this.lastPop > 0.06) {
        this.lastPop = this.now;
        this.sfx.pop(pos, rand(1.15, 1.4), 0.35);
      }
      this.particles.burst('smoke', _pt, n, 2, [0.8, 2], 1, [0.25, 0.4], [0.4, 0.7]);
    };
    // 무너진 조각이 바닥에 쿵: 돌덩이 소리 + 먼지 + 부스러기
    this.walls.onLand = (pos, speed, wall) => {
      const spec = this.walls.specs[wall];
      const wood = spec.kind === 'wood';
      const s = clamp(speed / 16, 0, 1);
      if (this.now - this.lastLand > 0.06) {
        this.lastLand = this.now;
        this.sfx.wallLand(spec.sound, s, pos);
      }
      _pt.copy(pos);
      _pt.y = Math.max(0.15, _pt.y - 0.4);
      this.particles.burst('smoke', _pt, _n.set(0, 1, 0), 2 + Math.floor(s * 3), [0.8, 2.2], 1, [0.3, 0.5], [0.5, 0.9 + s * 0.4]);
      this.wallBits(spec, () => {
        if (s > 0.3) this.particles.burst(wood ? 'chip' : 'rubble', _pt, _n, 2 + Math.floor(s * 3), [1.5, 4], 0.9, [0.6, 1.1], [0.4, 0.8]);
        this.particles.burst('grit', _pt, _n, 3 + Math.floor(s * 8), [1.5, 4.5], 1, [1.8, 3], [0.6, 1.3]);
      });
    };
    this.brawl = new Brawl(
      {
        phys: this.phys,
        scene,
        player: this.player,
        hands: this.hands,
        cam: this.cam,
        post: this.gfx.post,
        particles: this.particles,
        sfx: this.sfx,
        half: ARENA_HALF,
        onDown: () => {
          this.slap.abort();
          this.juice.reset();
        },
        resetRoom: () => this.resetRoom(),
      },
      this.practice.length,
    );
    this.dummies = [...this.practice, ...this.brawl.goblins];
    for (const d of this.dummies) {
      // 일어나기: 튀어 오를 때 '뿅' + 바닥 먼지, 착지할 때 작은 '퍽' + 연기 고리
      d.onGetUp = (pos, land) => {
        if (land) {
          this.sfx.thud(0.04, pos);
          this.particles.smokeRing(pos, 8, 2.2);
        } else {
          this.sfx.pop(pos, 1.35, 0.4);
          this.particles.burst('smoke', pos, _n.set(0, 1, 0), 5, [0.8, 2], 1, [0.3, 0.5], [0.5, 0.9]);
        }
      };
      d.onPoof = (pos, appear) => {
        this.sfx.pop(pos, appear ? 1.15 : 0.9, appear ? 0.8 : 0.6);
        this.particles.burst('smoke', pos, _n.set(0, 1, 0), appear ? 12 : 9, [1.5, 4], 1, [0.35, 0.6], [0.8, 1.4]);
        if (appear) this.particles.burst('star', pos, _n.set(0, 1, 0), 6, [2, 4], 1, [0.3, 0.5], [1, 1.4]);
      };
    }
    for (const pr of this.props.list) {
      pr.onPoof = (pos) => {
        this.sfx.pop(pos, 1.25, 0.6);
        this.particles.burst('smoke', pos, _n.set(0, 1, 0), 8, [1.2, 3], 1, [0.3, 0.5], [0.6, 1.1]);
        this.particles.burst('star', pos, _n.set(0, 1, 0), 4, [2, 4], 1, [0.3, 0.5], [0.8, 1.2]);
      };
    }
    this.superPunch = new SuperPunch(scene, this.gfx.handScene, {
      loop: this.loop,
      gfx: this.gfx,
      cam: this.cam,
      particles: this.particles,
      sfx: this.sfx,
      hands: this.hands,
      props: this.props,
      dummies: this.dummies,
      clouds: this.clouds,
      sun: this.sun,
    });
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
      superReady: () => this.superPunch.charged,
      // 조준점 쪽으로: 화면 가운데 시선이 먼 곳(120m)에 닿는 자리를 향해 인형 자리에서 날린다
      busy: () => this.juice.busy || this.player.down,
      onSuper: (dm, p, dir) => {
        const aim = this.gfx.camera.position.clone().addScaledVector(dir, 120);
        this.superPunch.strike(dm, p, aim.sub(dm.center).normalize());
      },
    });

    this.juice = new JuiceCan({
      input: this.input,
      hands: this.hands,
      sfx: this.sfx,
      cam: this.cam,
      player: this.player,
      canStart: () => !this.superPunch.charged && this.slap.idle && !this.player.down,
      onDrunk: () => this.superPunch.drink(),
    });

    const panel = createPanel(this.stats, () => this.reset(), () => this.superPunch.drink(), () => this.toggleFight());
    this.input.onLock.push(() => {
      this.sfx.resume();
      if (this.pause === 'open') document.exitPointerLock(); // 닫다가 다시 연 사이에 늦게 잠긴 것
    });
    this.input.onKey.push((code) => {
      if (code === 'Backquote') this.input.quiet = panel.toggle() && this.input.locked;
      if (code === 'Escape' && !this.input.locked) this.openMenu(); // 잠겨 있을 땐 브라우저가 Esc를 가로채 잠금을 푼다 → onUnlock
      if (import.meta.env.DEV && code === 'KeyJ') this.superPunch.drink(); // 쥬스(테스트용: 캔 없이 바로)
      if (code === 'KeyG') this.toggleFight(); // 연습장 ↔ 고블린 싸움
      if (code === 'KeyI') this.incursion.on = !this.incursion.on; // 하늘에 다른 지구(감상용)
      if (code === 'KeyZ') switchLevel(); // 연습장 ↔ 시험용 구역
      if (import.meta.env.DEV && code === 'KeyT') tuning.fx.timeScale = tuning.fx.timeScale < 1 ? 1 : 0.2; // 느리게 보기
    });

    this.sunView = new SunView(this.phys);
    this.menu = new PauseMenu(this.sfx, () => this.pause !== 'off');
    this.menu.onSelect = () => this.sun.nudge();
    this.menu.onBack = () => (this.pause === 'open' ? this.closeMenu() : this.openMenu());
    this.menu.onChoose = (id) => {
      if (id === 'restart') this.reset();
      this.closeMenu();
    };
    this.menu.onSetting = (key) => {
      if (key === 'blood') {
        if (settings.blood === 'off') this.clearBlood();
      } else if (key === 'res') this.gfx.setResolution(settings.res);
      else applySettings();
      saveSettings();
    };
    applySettings();
    this.gfx.setResolution(settings.res);
    this.input.onUnlock.push(() => this.openMenu());

    this.gfx.renderer.info.autoReset = false;
    // 개발 모드에서만 자동 테스트용으로 노출
    if (import.meta.env.DEV) Object.assign(window, { __game: this, __tuning: tuning });
    parts.attach(this.gfx.scene);
    await this.gfx.warmup();
    this.brawl.stop(); // 시작은 연습장. 고블린은 예열까지 보이게 뒀다가 치운다
    if (again !== null) {
      if (again === 'fight') this.toggleFight();
      // 새로 열면 마우스를 다시 넘겨받아야 하니, 화면을 누를 때까지 멈춰 기다린다
      this.loop.paused = true;
      this.pause = 'await';
      document.body.classList.add('await');
      requestAnimationFrame(() => openCurtain());
    }
    this.loop.start();
  }


  // 핏방울이 이번 걸음에 벽 조각(붙어 있든 날아가든)에 닿으면 그 자리에 핏자국. 벽 너머로 지나가지 않고 사라진다
  private bloodRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  private bloodHit(p: THREE.Vector3, v: THREE.Vector3, dt: number, size: number, age: number, source: number) {
    const sp = v.length();
    if (sp < 1e-3) return false;
    const r = this.bloodRay;
    r.origin = { x: p.x, y: p.y, z: p.z };
    r.dir = { x: v.x / sp, y: v.y / sp, z: v.z / sp };
    const len = sp * dt + 0.01;
    const hit = this.phys.world.castRayAndGetNormal(r, len, true, undefined, groups(0xffff, G.WALL | G.DEBRIS | G.STATIC | G.PROP | G.DECOR));
    // 인형 몸: 외형 거리 함수로 찾는다(캡슐보다 몸이 작다). 막 튀어나온 방울은 피 낸 인형 몸 속에서 출발할 수 있어 잠깐 건너뛴다
    if (age > 0.08) {
      const dir = _bd.set(v.x / sp, v.y / sp, v.z / sp);
      let best: BodyHit | null = null;
      let bestD: Dummy | null = null;
      const maxT = hit ? hit.timeOfImpact + 0.005 : len;
      for (const d of this.dummies) {
        // 맞은 인형은 제 피가 안 묻는다(맞는 상대 팔·몸에 너무 많이 묻었음). 잡고 있는 상대도 마찬가지
        if (d.isHeld || source & (1 << d.id)) continue;
        const h = d.bloodLocate(p, dir, maxT);
        if (h && (!best || h.t < best.t)) {
          best = h;
          bestD = d;
        }
      }
      if (best && bestD) {
        if (tuning.fx.decals) bestD.addBlood(best, sp, (0.07 + 0.11 * size) * (0.85 + Math.random() * 0.3) * 0.8);
        return true;
      }
    }
    if (!hit) return false;
    const owner = this.phys.ownerOf(hit.collider.handle);
    if (!owner) return false;
    const at = _bp.copy(p).addScaledVector(v, hit.timeOfImpact / sp);
    const n = _bn.set(hit.normal.x, hit.normal.y, hit.normal.z);
    if (n.lengthSq() < 0.5) return false; // 물체 속에서 출발한 방울
    const R = (0.07 + 0.11 * size) * (0.85 + Math.random() * 0.3);
    const paint = tuning.fx.decals;
    if (owner.kind === 'wall') {
      const b = this.walls.bloodHit(owner.id, at, n, v);
      if (b && paint) this.wallBlood.add(b.face, b.u, b.y, R, b.du, b.dv, v.dot(n));
      return true;
    }
    // 기둥(움직이지 않으니 월드 좌표 그대로). 바닥 등 다른 고정물은 그냥 지나가 바닥 핏자국이 된다
    if (owner.kind === 'static') {
      if (owner.pillar === undefined) return false;
      if (paint) this.pillarCorners.add(owner.pillar, at, n, pillarBlood[owner.pillar].add(at, n, _bd.set(0, -1, 0), v, R));
      return true;
    }
    if (owner.kind === 'prop' || (owner.kind === 'debris' && owner.prop !== undefined)) {
      const pr = this.props.get(owner.kind === 'prop' ? owner.id : owner.prop!);
      if (paint) pr.addBlood(owner.kind === 'prop' ? -1 : owner.piece!, at, n, v, R);
      return true;
    }
    return false;
  }
  /** 연습장(가만히 선 인형) ↔ 고블린 싸움 */
  private toggleFight() {
    if (this.brawl.on) this.brawl.stop();
    else this.brawl.on = true;
    this.reset();
  }

  private openMenu() {
    if (this.pause === 'open' || this.pause === 'reopen') return;
    this.pause = 'open';
    this.loop.paused = true;
    this.input.cancelLock();
    document.body.classList.remove('await');
    this.sunView.start(this.gfx.camera.position, this.sun.center);
    this.sfx.chargeStop();
    this.menu.open();
  }

  // 글자가 빠지고 시점이 돌아오는 동안은 계속 멈춰 있다. 마우스까지 넘겨받은 다음에 게임이 이어진다
  private closeMenu() {
    this.pause = 'closing';
    this.menu.close();
    // 피 모양은 셰이더를 시작할 때 만들어 둔 것이라, 다른 모양을 골랐으면 장막을 닫았다 새로 연다
    if (settings.blood !== 'off' && (settings.blood === 'weak') !== OLD_BLOOD) {
      this.pause = 'reopen';
      return reopen(this.brawl.on ? 'fight' : 'practice');
    }
    void this.input.lock();
  }

  private updateMenu(dt: number) {
    this.sunView.update(dt, this.pause === 'open');
    if (this.pause === 'open' || this.pause === 'reopen' || this.sunView.k > 0) return;
    if (this.input.locked) {
      this.pause = 'off';
      this.loop.paused = false;
      this.input.flush();
      document.body.classList.remove('await');
    } else if (this.pause === 'closing') {
      this.pause = 'await'; // Esc로 닫으면 브라우저가 마우스를 바로 안 준다. 화면을 누르면 이어진다
      document.body.classList.add('await');
    }
  }

  // 묻은 피와 날아가던 핏방울을 모두 지운다(멍·이빨·침은 그대로)
  private clearBlood() {
    this.particles.clearBlood();
    this.blood.clear();
    this.wallBlood.clear();
    for (const b of pillarBlood) b.clear();
    this.pillarCorners.clear();
    this.props.clearBlood();
    for (const d of this.dummies) d.clearBlood();
  }

  private reset() {
    this.resetRoom();
    if (this.brawl.on) this.brawl.start();
    else for (const d of this.brawl.goblins) d.park();
  }

  // 방·플레이어·연습 인형을 처음으로
  private resetRoom() {
    this.slap.reset();
    this.juice.reset();
    this.player.reset();
    this.props.reset();
    this.walls.reset();
    if (level.name === 'practice') this.walls.frames.forEach((f, w) => f.back && this.walls.show(w, !this.brawl.on)); // 홀로 선 시험용 벽은 싸움에서 치운다(고블린이 아직 벽을 돌아가지 못한다)
    for (const d of this.practice) this.brawl.on ? d.park() : d.reset();
    this.superPunch.reset();
    this.particles.clear();
    this.smokeFx.clear();
    this.decals.clear();
    this.blood.clear();
    this.wallBlood.clear();
    for (const b of pillarBlood) b.clear();
    this.pillarCorners.clear();
  }

  // ── 고정 스텝 ───────────────────────────────
  private step(dt: number) {
    this.now += dt;
    if (this.input.consumePressed('reset')) this.reset();

    this.player.fixedUpdate(dt, this.input);
    this.juice.fixedUpdate(dt); // 캔을 든 동안엔 클릭을 캔이 먼저 가져간다
    this.slap.fixedUpdate(dt, this.now);
    for (const d of this.dummies) d.preStep();

    this.phys.step();
    this.phys.events.drainCollisionEvents((h1, h2, started) => {
      if (started) this.onCollision(h1, h2);
    });

    const ragdolls = this.dummies.filter((d) => d.limp).length;
    for (const d of this.dummies) d.postStep(dt, this.now, ragdolls);
    // 필살 한 방에 맞아 날아가는 인형: 꼬리·소닉붐·구름 뚫기, 멀리 가면 반짝 별
    for (const d of this.dummies) {
      if (!d.superFly || !d.flying) continue;
      d.superT += dt;
      this.superPunch.trail(d);
      if (this.superPunch.done(d)) this.superPunch.vanish(d);
    }
    this.brawl.step(dt);
    this.props.step(dt);
    this.walls.step(dt);
    this.rubbleBonk();
  }

  // 떨어지는 벽 조각이 서 있는 허수아비 머리에 쿵: 얼얼(별) + 휘청. 조각은 튕겨 나간다(플레이어는 그냥 통과)
  private rubbleBonk() {
    this.bonk(this.walls.cells);
    for (const l of this.walls.lives) if (l) this.bonk(l.pieces);
  }

  private bonk(list: readonly { state: string; bonked: boolean; body: RAPIER.RigidBody | null; currP: THREE.Vector3 }[]) {
    for (const c of list) {
      if (c.state !== 'free' || c.bonked || !c.body) continue;
      const v = c.body.linvel();
      if (v.y > -3) continue;
      for (const d of this.dummies) {
        if (!d.standing) continue;
        const ctr = d.center;
        const dx = c.currP.x - ctr.x;
        const dz = c.currP.z - ctr.z;
        const above = c.currP.y - ctr.y;
        if (dx * dx + dz * dz > (d.capR + 0.45) ** 2 || above < d.capR || above > d.topY + 0.5) continue;
        c.bonked = true;
        const s = clamp(-v.y / 12, 0.25, 1);
        _n.set(dx, 0, dz);
        if (_n.lengthSq() < 1e-4) _n.set(rand(-1, 1), 0, rand(-1, 1));
        _n.normalize();
        d.react(s, _n.clone().negate());
        d.addStun(d.type.stunMax);
        d.hurt(tuning.goblin.dmgRubble, _n.clone().negate());
        c.body.setLinvel({ x: v.x * 0.3 + _n.x * 2.5, y: -v.y * 0.35, z: v.z * 0.3 + _n.z * 2.5 }, true);
        d.headWorld(_pt);
        this.sfx.thud(0.15 + s * 0.3, _pt);
        this.particles.burst('star', _pt, _n.set(0, 1, 0), 4 + Math.floor(s * 4), [2, 4], 1, [0.3, 0.5], [0.8, 1.3]);
        this.cam.addTrauma(0.05 + s * 0.08);
        break;
      }
    }
  }

  private onCollision(h1: number, h2: number) {
    const o1 = this.phys.ownerOf(h1);
    const o2 = this.phys.ownerOf(h2);
    if (!o1 || !o2) return;
    if (o1.kind === 'dummy' && this.dummies[o1.id].flying) this.onFlightHit(this.dummies[o1.id], o2, h2);
    else if (o2.kind === 'dummy' && this.dummies[o2.id].flying) this.onFlightHit(this.dummies[o2.id], o1, h1);
    else if (o1.kind === 'dummy' && o2.kind === 'prop' && this.dummies[o1.id].brain?.leaping) this.plow(this.dummies[o1.id], this.props.get(o2.id));
    else if (o2.kind === 'dummy' && o1.kind === 'prop' && this.dummies[o2.id].brain?.leaping) this.plow(this.dummies[o2.id], this.props.get(o1.id));
    else if (o1.kind === 'prop' && this.props.get(o1.id).thrown) this.onThrownPropHit(this.props.get(o1.id), o2);
    else if (o2.kind === 'prop' && this.props.get(o2.id).thrown) this.onThrownPropHit(this.props.get(o2.id), o1);
  }

  // 박치기로 날아들던 고블린이 상자·의자에 머리를 박음: 부수고 그대로 지나간다
  private plow(d: Dummy, prop: Prop) {
    if (prop.broken || prop.held) return;
    const v = d.velocity;
    const at = prop.center(new THREE.Vector3());
    const dir = at.clone().sub(d.center).setY(0).normalize();
    prop.shatter(dir.clone().multiplyScalar(8).add(v.multiplyScalar(0.3)));
    this.impact.hit({ strength: 0.3, point: at, dir, kind: 'break', quick: true });
    d.brain!.plow();
  }

  // 던진 상자·의자가 무언가에 부딪힘: 부서지고, 서 있는 허수아비는 날려 보낸다
  private onThrownPropHit(prop: Prop, other: Owner) {
    if (other.kind === 'player' || other.kind === 'debris') return;
    const v = prop.preVel.clone();
    const speed = v.length();
    if (speed < tuning.collide.breakSpeed) return;
    const dir = v.clone().normalize();
    const s = clamp(speed / 30, 0, 1);
    const at = prop.center(new THREE.Vector3());
    if (other.kind === 'dummy') {
      const o = this.dummies[other.id];
      if (o.standing) {
        o.react(s, dir);
        o.hurt(tuning.goblin.dmgHit);
        o.launch(v.clone().multiplyScalar(0.7 / o.type.launchMul));
        this.impact.hit({ strength: s, point: at, dir, kind: 'chain' });
      }
    } else if (other.kind === 'ragdoll') {
      this.dummies[other.id].hitPart(other.part, v.clone().multiplyScalar(3), this.now);
    }
    prop.shatter(v.multiplyScalar(0.6));
    this.impact.hit({ strength: s, point: at, dir, kind: 'break' });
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
      d.setFlightVelocity(v.multiplyScalar(d.superFly ? 1 : c.breakKeep));
      this.impact.hit({ strength: clamp(speed / 35, 0, 1), point: prop.position, dir, kind: 'break' });
      return;
    }

    if (other.kind === 'dummy') {
      const o = this.dummies[other.id];
      if (!o.standing || speed < 5) return;
      o.react(clamp(speed / 30, 0, 1), dir);
      o.hurt(tuning.goblin.dmgHit);
      d.hurt(tuning.goblin.dmgHit / 2);
      o.launch(v.clone().multiplyScalar((d.superFly ? 0.4 : c.chainTransfer) / o.type.launchMul));
      d.setFlightVelocity(v.multiplyScalar(d.superFly ? 1 : c.chainKeep));
      _pt.copy(d.center).add(o.center).multiplyScalar(0.5);
      this.impact.hit({ strength: clamp(speed / 30, 0, 1), point: _pt.clone(), dir, kind: 'chain', gore: true, source: (1 << d.id) | (1 << o.id) });
      return;
    }

    if (other.kind === 'ragdoll') {
      const o = this.dummies[other.id];
      o.hitPart(other.part, v.clone().multiplyScalar(4), this.now);
      return;
    }

    if (other.kind === 'static' || other.kind === 'wall') {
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
      // 벽은 조각이 촘촘해서 한 번에 여러 조각에 닿는다 → 처음 것만
      if (other.kind === 'wall') {
        if (this.now - (this.wallHitAt[d.id] ?? -9) < 0.1) return;
        this.wallHitAt[d.id] = this.now;
      }
      const s = d.superFly && other.kind === 'wall' ? 1 : clamp(into / 32, 0, 1); // 필살 한 방은 벽을 무조건 뚫는다
      const isFloor = _n.y > 0.7;
      _pt.copy(d.center).addScaledVector(_n, -d.reach(_n)); // 누워 날아가면(총알) 머리 끝이 닿은 자리
      if (isFloor) _pt.y = 0;
      const W = other.kind === 'wall' ? this.walls.spec(other.id) : WALL_KINDS.plaster; // 재질마다 단단함·아픈 정도가 다르다
      const wood = W.kind === 'wood';
      const GB = tuning.goblin;
      if (!isFloor) d.hurt(Math.round((s >= W.breakFrom ? GB.dmgBreak : s >= W.chipFrom ? GB.dmgChip : GB.dmgWall) * W.dmg));

      if (other.kind === 'wall') {
        // 3단계: 세면 뚫고 나간다
        if (s >= W.breakFrom) {
          // 날아온 몸이 지나갈 자리(벽면 기준 반폭)는 꼭 비운다
          const halfU = d.reach(this.walls.tangent(other.id)) + 0.1;
          const halfY = d.reach(_up) + 0.1;
          for (const cell of this.walls.smash(other.id, _pt, v, s, d.center, halfU, halfY, wood ? d.silhouette() : undefined)) this.decals.hideCracksIn(cell.rest, cell.rad * 0.7);
          if (wood) d.slipWall(0.2); // 구멍이 몸 모양 그대로라 충돌 캡슐은 걸릴 수 있다 → 지나가는 동안 벽과 안 부딪힘
          d.setFlightVelocity(v.clone().multiplyScalar(d.superFly ? 1 : W.keep));
          this.wallBits(W, () => {
            if (wood) this.particles.burst('chip', _pt, dir, 24 + Math.floor(s * 16), [3, 11], 1, [1.4, 2.4], [0.8, 2]);
            else this.particles.burst('rubble', _pt, dir, 10 + Math.floor(s * 8), [3, 9], 0.9, [1.2, 2], [0.8, 1.6], true);
            this.particles.burst('grit', _pt, dir, 25 + Math.floor(s * 20), [3, 12], 1.1, [2.5, 4.5], [0.6, 1.5]);
          });
          this.sfx.wallBreak(W.sound, s, true, _pt);
          this.smokeFx.breach(_pt, _n, dir, W.thick, wood ? tuning.walls.woodSmoke : 1);
          this.impact.hit({ strength: s, point: _pt.clone(), dir, kind: 'wall', broke: W.sound });
          return;
        }
        // 2단계: 표면이 깨져 돌 조각이 방 안으로 튄다
        if (s >= W.chipFrom) {
          const k = (s - W.chipFrom) / Math.max(0.01, W.breakFrom - W.chipFrom);
          this.wallBits(W, () => {
            this.particles.burst(wood ? 'chip' : 'rubble', _pt, _n, 4 + Math.floor(k * 8), [2, 5 + k * 3], 0.8, [1, 1.6], [0.6, 1.2 + k * 0.4]);
            this.particles.burst('grit', _pt, _n, 8 + Math.floor(k * 14), [2, 7 + k * 3], 1, [2, 3.5], [0.6, 1.4]);
          });
          this.sfx.wallBreak(W.sound, s, false, _pt);
          this.smokeFx.wallSlam(_pt, _n, k);
        }
      }
      // 1단계(+2단계): 입체로 파인 자국. 세게 꽂히면 몸통만 하게(지름 ~1.4m), 약하면 그 절반
      if (tuning.fx.decals) this.placeDent(otherCol, other.kind === 'wall' ? this.walls.frames[this.walls.wallOf(other.id)] : null, isFloor, (0.65 + s * 0.8) * d.k);
      this.impact.hit({ strength: s, point: _pt.clone(), dir, kind: isFloor ? 'floor' : 'wall' });
    }
  }

  // 벽 재질 색으로 파편을 뿌린다
  private wallBits(spec: WallSpec, f: () => void) {
    const p = this.particles;
    p.setColor('rubble', spec.color);
    p.setColor('grit', spec.grit);
    p.setColor('chip', spec.color);
    f();
    for (const k of ['rubble', 'grit', 'chip'] as const) p.setColor(k, null);
  }

  // 자국을 맞은 면에 딱 붙인다. 면 폭에 맞춰 크기·위치를 줄이고, 면 밖(기둥 모서리 너머·받침)은 잘라 낸다.
  // 벽·모서리 기둥의 아래 띠는 1cm 튀어나와 있어서 띠에 걸치면 그만큼 앞으로 낸다(안 그러면 각도에 따라 가려진다)
  private placeDent(col: RAPIER.Collider, wall: WallFrame | null, isFloor: boolean, dia: number) {
    const isWall = wall !== null;
    if (isFloor) {
      const inRoom = Math.abs(_pt.x) < ARENA_HALF + 1 && Math.abs(_pt.z) < ARENA_HALF + 1;
      _pt.y = 0;
      _n.set(0, 1, 0);
      this.decals.dent(_pt, _n, dia, inRoom ? 0xb9a68a : 0x4f8a3a);
      return;
    }
    const t = isWall ? { x: wall.def.x, y: wall.h / 2, z: wall.def.z } : { ...col.translation() };
    const spec = wall && WALL_KINDS[wall.def.kind];
    const own = this.phys.ownerOf(col.handle);
    const look = own?.kind === 'static' ? own.look : undefined;
    if (!isWall && !look) return; // 들판 끝 투명 벽
    // 벽 조각은 볼록 껍질이라 크기가 없다 → 벽 정의에서(면 = 중심선 + 두께/2)
    const he = isWall ? _wallHe : (col.shape as { halfExtents?: { x: number; y: number; z: number } }).halfExtents;
    if (!he) return;
    const ax = Math.abs(_n.x) >= Math.abs(_n.z) ? 'x' : 'z';
    const tx = ax === 'x' ? 'z' : 'x';
    const sg = Math.sign(_n[ax]) || 1;
    if (wall) {
      if ((wall.def.along === 'x') !== (ax === 'z')) return; // 벽의 좁은 옆면에는 자국을 안 낸다
      _wallHe.x = _wallHe.z = spec!.thick / 2;
    }
    // 면 범위(가로 lo~hi, 세로 y0~y1)
    const lo = isWall ? t[tx] - wall.half : t[tx] - he[tx];
    const hi = isWall ? t[tx] + wall.half : t[tx] + he[tx];
    const y0 = isWall ? 0 : t.y - he.y + (look!.y0 ?? 0); // 받침이 있는 기둥은 받침 위부터
    const y1 = isWall ? wall.h : t.y + he.y;
    dia = Math.min(dia, (hi - lo) * 0.85, (y1 - y0) * 0.9);
    const m = dia * 0.55; // 둘레 돌 조각까지의 반지름
    _pt[tx] = lo + m < hi - m ? clamp(_pt[tx], lo + m, hi - m) : (lo + hi) / 2;
    _pt.y = Math.max(y0 + dia * 0.5, Math.min(_pt.y, y1 - m));
    const onBand = look?.band !== undefined && _pt.y - m < LEVEL_BAND; // 모서리 기둥 띠만 1cm 튀어나와 있다(벽 조각 띠는 같은 면)
    _pt[ax] = t[ax] + sg * (he[ax] + (onBand ? 0.01 : 0));
    _clipLo.set(-1e4, y0, -1e4);
    _clipHi.set(1e4, y1, 1e4);
    _clipLo[tx] = lo;
    _clipHi[tx] = hi;
    _n.set(0, 0, 0)[ax] = sg; // 면에 똑바로
    const color = spec ? (_pt.y < LEVEL_BAND ? spec.band : spec.color) : _pt.y < LEVEL_BAND ? (look!.band ?? look!.color) : look!.color;
    this.decals.dent(_pt, _n, dia, color, _clipLo, _clipHi);
  }

  // ── 렌더 ───────────────────────────────────
  private lean = 0;
  private flyFeel(dt: number) {
    const J = tuning.jet, P = this.player, v = P.vel;
    const sp = P.flying ? v.length() : P.grounded ? 0 : Math.abs(v.y); // 떨어질 때도 바람
    const fast = clamp((sp - J.cruise * 1.3) / Math.max(1, J.boost - J.cruise * 1.3), 0, 1);
    const side = v.x * Math.cos(P.yaw) - v.z * Math.sin(P.yaw);
    const want = P.flying ? J.lean * clamp(-side * 0.011 * (1 - fast) + P.veer * (0.08 + fast * 0.32), -0.4, 0.4) : 0;
    this.lean = damp(this.lean, want, 5, dt);
    this.cam.speedFov = damp(this.cam.speedFov, fast * J.fov, 5, dt);
    this.gfx.post.rush(fast > 0.25 ? (fast - 0.25) * 1.33 * J.lines : 0, dt);
    this.sfx.wind(this.pause === 'off' ? fast : 0);
  }

  private render(f: FrameInfo) {
    this.loop.timeScale = tuning.fx.timeScale; // 다음 프레임부터
    const real = f.realDt;
    if (this.pause !== 'off') this.updateMenu(real);
    const paused = this.pause !== 'off', sunK = this.sunView.k;
    if (paused) {
      // 게임 쪽은 전부 멈춘 시간으로. 하늘(태양·구름)만 진짜 시간으로 흐른다
      this.still.alpha = f.alpha;
      this.still.time = f.time;
      f = this.still;
    }
    const mouse = this.input.takeMouse();
    if (this.input.locked && !this.player.down && !paused) this.player.look(mouse.x, mouse.y);
    this.brawl.update(f.realDt);
    this.lastMouse = mouse;

    this.cam.update(f.realDt);
    const camera = this.gfx.camera;
    this.player.eye(camera.position, f.alpha).add(this.cam.offset);
    const fall = this.cam.fall; // 쓰러짐: 눈높이가 바닥 가까이 내려가며 옆으로 눕는다
    camera.position.y -= Math.abs(fall) * 1.3;
    this.gfx.handScene.position.y = -Math.abs(fall) * 0.9; // 손은 화면 밖으로 떨어진다
    this.eyeAt.copy(camera.position);
    // 제트팩을 쓰는 동안은 3인칭. 때리거나 잡는 동안은 눈으로 들어갔다가 잠시 뒤 다시 나온다
    this.fightT = this.slap.idle && !this.juice.busy ? this.fightT + f.realDt : 0;
    const P = this.player, fight = this.fightT <= tuning.jet.camStay || P.down || fall !== 0;
    this.chase.update(f.realDt, !fight && (P.jet || this.avatar.jet.open > 0.35), fight, camera.position, P.forward(_n), P.boost);
    const away = clamp((this.chase.k - 0.35) / 0.3, 0, 1);
    this.gfx.handScene.position.y -= away * 0.8;
    this.gfx.handScene.position.y -= Math.max(0, sunK) * 1.6;
    this.gfx.handScene.visible = away < 1 && sunK < 0.6;
    this.avatar.update(f.simDt, P, this.eyeAt, this.chase.clear);
    this.flame.update(f.simDt, P, this.avatar.visible);
    this.sfx.engine(P.flying && !paused, P.boost, clamp(P.vel.length() / tuning.jet.cruise, 0, 1));
    // 날 때: 옆으로 움직이거나 빠르게 틀면 화면이 그쪽으로 기울고, 빠를수록 시야가 넓어진다
    this.flyFeel(f.realDt);
    camera.rotation.set(this.player.pitch * (1 - Math.abs(fall)) + this.cam.rot.x, this.player.yaw + this.cam.rot.y, this.cam.rot.z + this.lean * (1 - this.chase.k * 0.6) + fall * 1.35, 'YXZ');
    const fov = this.gfx.baseFov + this.cam.fovOffset();
    if (sunK !== 0) {
      this.sunView.apply(camera, this.sun.center, fov);
      this.lastFov = -1;
      const L = this.menu.look; // 고른 줄이 있는 쪽 허공(카메라 앞 9m)
      this.menuSun.at.set(L.x, L.y, 0.5).unproject(camera).sub(camera.position).normalize().multiplyScalar(9).add(camera.position);
      this.menuSun.face = this.menu.face;
    } else {
      if (Math.abs(fov - this.lastFov) > 0.01) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
        this.lastFov = fov;
      }
      camera.updateMatrixWorld();
    }
    // 태양은 날아가는 인형(카메라에서 가장 먼 것)을 눈으로 쫓고, 없으면 플레이어를 본다
    // 세게(18m/s 넘게, 날리는 속도 9~36) 날아가는 인형이 있으면 놀란다
    let watch: THREE.Vector3 | undefined, far = 3, alarm = false;
    for (const d of this.dummies) {
      if (d.state !== 'flying') continue;
      const c = d.center, dist = c.distanceTo(camera.position);
      if (dist > far) ((far = dist), (watch = this.sunWatch.copy(c)));
      const v = d.capsule.linvel();
      if (v.x * v.x + v.y * v.y + v.z * v.z > 324) alarm = true;
    }
    this.sun.update(paused ? real : f.simDt, camera, watch, alarm, this.pause === 'open' && sunK > 0.3 ? this.menuSun : undefined);
    this.superPunch.update(f.realDt, f.simDt, camera);
    this.clouds.update(paused ? real : f.simDt);
    this.incursion.update(f.simDt);
    this.clouds.mood(this.incursion.k);
    this.field.update(this.now, camera.position); // 바람도 히트스톱 동안 같이 멈춘다
    if (!paused) this.sfx.listen(camera);

    this.hands.pitch = this.player.pitch;
    if (!paused) this.hands.update(
      f.simDt,
      f.realDt,
      this.player.horizontalSpeed,
      this.player.grounded,
      this.lastMouse,
      this.cam.offset,
      this.player.vel,
      this.player.yaw,
    );
    if (!paused) this.juice.update(f.simDt); // 손 다음에: 찌그러뜨릴 때 이번 프레임 손가락 위치로 캔을 민다
    setOutlines(tuning.fx.outlines);
    this.gfx.applyLook(tuning.look);
    this.gfx.applyMood(this.incursion.k, tuning.incursion.mood, camera.position.y);
    for (const d of this.dummies) {
      d.viewer = this.eyeAt;
      d.render(f.alpha, f.simDt);
    }
    this.props.render(f.alpha, f.simDt);
    this.walls.render(f.alpha, f.simDt);
    this.smokeFx.update(f.simDt);
    bloodColor.value.set(tuning.fx.bloodColor);
    bloodDry.value.set(tuning.fx.bloodDry);
    this.blood.update(f.simDt, this.gfx.renderer);
    this.wallBlood.update(f.simDt, this.gfx.renderer);
    this.cornerBlood.update(this.blood.each);
    this.pillarCorners.update(f.simDt, this.gfx.renderer, this.blood.each);
    updateSurfaceBlood(f.simDt);
    this.particles.update(f.simDt);

    // 조준점이 맞힐 때 톡 튄다
    this.crossPop = Math.max(0, this.crossPop - f.realDt * 6);
    this.crosshair.style.transform = `scale(${1 + this.crossPop})`;

    this.gfx.renderer.info.reset();
    if (!paused) this.gfx.autoResolution(real);
    this.gfx.render(real);
    this.updateStats(real);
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
