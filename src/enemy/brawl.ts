import * as THREE from 'three';
import { GROUPS, RAPIER, type Physics } from '../physics/world';
import type { CameraFX } from '../fx/shake';
import type { Particles } from '../fx/particles';
import type { Sfx } from '../fx/audio';
import type { PostFX } from '../render/post';
import type { Player } from '../player/controller';
import type { Hands } from '../player/hands';
import { Hearts } from '../player/hearts';
import { tuning } from '../debug/tuning';
import { clamp, rand } from '../core/pool';
import { DUMMY_TYPES, Dummy } from './dummy';
import { Nav } from './nav';
import { GoblinBrain, type GoblinFx, type GoblinWorld } from './goblin';

// 고블린 싸움 한 판: 무리 등장, 덤비는 순서, 플레이어 체력·쓰러짐.
// 연습장(인형 3개)과 번갈아 쓴다(개발 모드 G 키). 지금은 다 쓰러뜨리면 조금 더 많은 무리가 다시 나온다

const WAVES = [3, 4, 5]; // 무리마다 마릿수(마지막 수로 계속)
export const GOBLIN_MAX = 5;

const _f = new THREE.Vector3();
const _l = new THREE.Vector3();
const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

export interface BrawlDeps {
  phys: Physics;
  scene: THREE.Scene;
  player: Player;
  hands: Hands;
  cam: CameraFX;
  post: PostFX;
  particles: Particles;
  sfx: Sfx;
  half: number; // 방 반폭
  /** 플레이어가 쓰러지는 순간: 들고 있던 것을 놓는다 */
  onDown(): void;
  /** 장막이 닫힌 사이에 방을 처음 상태로 */
  resetRoom(): void;
}

export class Brawl implements GoblinWorld {
  readonly goblins: Dummy[] = [];
  readonly others: GoblinBrain[] = [];
  readonly hearts = new Hearts();
  on = false;
  hp = 0;
  private wave = 0;
  private queue = 0; // 아직 안 나온 수
  private spawnT = 0;
  private clearT = -1; // 다 쓰러뜨린 뒤 시간
  private safeT = 0; // 맞은 뒤 남은 무적
  private gapT = 0;
  private downT = -1; // 쓰러진 뒤 시간(실제 시간)
  private reopened = false;
  private shape = new RAPIER.Ball(0.6);
  readonly phys: Physics;
  readonly player: Player;
  readonly nav: Nav;

  constructor(private d: BrawlDeps, firstId: number) {
    this.phys = d.phys;
    this.player = d.player;
    this.nav = new Nav(d.phys, d.half, DUMMY_TYPES.goblin.species.capR);
    for (let i = 0; i < GOBLIN_MAX; i++) {
      const g = new Dummy(firstId + i, DUMMY_TYPES.goblin, d.phys, d.scene, new THREE.Vector3(-10 + i, 0, 11));
      const b = new GoblinBrain(g, this, d.scene);
      g.brain = b;
      this.goblins.push(g);
      this.others.push(b);
    }
  }

  /** 켜기(무리부터 다시 시작) */
  start() {
    this.on = true;
    this.downT = -1;
    this.d.cam.fall = 0;
    this.hearts.setIris(1);
    this.hearts.show(true);
    this.restart();
  }

  stop() {
    this.on = false;
    this.hearts.show(false);
    this.hearts.setIris(1);
    this.downT = -1;
    this.d.cam.fall = 0;
    for (const g of this.goblins) g.park();
  }

  private restart() {
    for (const g of this.goblins) {
      g.park();
      g.brain!.knife.hide();
    }
    this.hp = tuning.health.max;
    this.hearts.set(this.hp, tuning.health.max);
    this.wave = 0;
    this.safeT = 0;
    this.nav.reset();
    this.begin(0.6);
  }

  private begin(delay: number) {
    this.queue = WAVES[Math.min(this.wave, WAVES.length - 1)];
    this.spawnT = delay;
    this.clearT = -1;
  }

  // ── 고블린이 부르는 것 ────────────────────────
  playerDown() {
    return this.downT >= 0;
  }

  claim() {
    const G = tuning.goblin;
    if (this.gapT > 0 || this.playerDown() || this.player.position.y > 2.8) return false; // 머리 위로 날아가 있으면 덤비지 않는다
    let n = 0;
    for (const b of this.others) if (b.attacking) n++;
    if (n >= G.attackers) return false;
    this.gapT = G.attackGap;
    return true;
  }

  hitPlayer(kind: 'stab' | 'butt', dir: THREE.Vector3) {
    const { player, cam, post, sfx } = this.d;
    if (this.safeT > 0 || player.dodging || this.playerDown()) return false;
    const H = tuning.health;
    const heavy = kind === 'butt';
    this.hp--;
    this.safeT = H.safe;
    this.hearts.set(this.hp, H.max);
    post.hurt = 1;
    sfx.playerHurt(heavy);
    cam.addTrauma(heavy ? 0.42 : 0.26);
    // 맞은 쪽의 반대로 꺾인다: 앞에서 맞으면 뒤로 젖혀지고, 옆에서 맞으면 옆으로
    player.flatForward(_f);
    player.left(_l);
    const front = -dir.dot(_f), side = dir.dot(_l);
    cam.flinch(front * (heavy ? 4.2 : 2), side * (heavy ? 3 : 2.2) + (heavy ? rand(-0.6, 0.6) : 0));
    player.shove(_v.copy(dir).multiplyScalar(heavy ? tuning.goblin.buttShove : 3).setY(heavy ? 2.2 : 0));
    _p.copy(player.position).addScaledVector(dir, -0.45).setY(player.position.y + (heavy ? 0.15 : 0.1));
    this.d.particles.burst('star', _p, UP, heavy ? 6 : 3, [2, 4.5], 1, [0.25, 0.45], [0.7, 1.2]);
    if (this.hp <= 0) this.down(side >= 0 ? 1 : -1);
    return true;
  }

  fx(kind: GoblinFx, at: THREE.Vector3, dir: THREE.Vector3) {
    const { particles, sfx } = this.d;
    const foot = _p.set(at.x, 0.08, at.z);
    switch (kind) {
      case 'glint': // 칼끝 번쩍
        particles.burst('star', at, UP, 1, [0.1, 0.3], 1, [0.22, 0.28], [1.1, 1.3]);
        break;
      case 'scrape':
        sfx.scrape(foot);
        particles.burst('smoke', foot, _v.copy(dir).setY(0.35).normalize(), 3, [1.5, 3], 0.4, [0.25, 0.4], [0.3, 0.5]);
        break;
      case 'stab':
        sfx.foeSwing(at);
        break;
      case 'leap':
        sfx.foeSwing(at, true);
        particles.burst('smoke', foot, _v.copy(dir).negate().setY(0.3).normalize(), 5, [1.5, 3.5], 0.5, [0.3, 0.5], [0.4, 0.7]);
        break;
      case 'flop':
        sfx.thud(0.12, foot);
        particles.smokeRing(foot, 7, 2);
        break;
      case 'splat':
        sfx.thud(0.32, at);
        this.d.cam.addTrauma(0.1);
        particles.burst('star', at, _v.copy(dir).negate(), 6, [2, 4.5], 0.9, [0.3, 0.5], [0.8, 1.3]);
        particles.burst('smoke', at, _v, 5, [1, 2.5], 0.9, [0.3, 0.5], [0.4, 0.7]);
        break;
      case 'knifeGone': // 떨어진 칼이 뿅
        sfx.pop(at, 1.5, 0.3);
        particles.burst('smoke', _p.set(at.x, 0.12, at.z), UP, 6, [0.5, 1.4], 1, [0.35, 0.55], [0.45, 0.7]);
        break;
      case 'hop':
        particles.burst('smoke', foot, UP, 3, [0.6, 1.5], 1, [0.25, 0.4], [0.3, 0.5]);
        break;
    }
  }

  // ── 쓰러짐 ─────────────────────────────────
  private fallSide = 1;
  private down(side: number) {
    this.downT = 0;
    this.reopened = false;
    this.fallSide = side;
    this.player.down = true;
    this.d.onDown();
  }

  // ── 고정 스텝 ───────────────────────────────
  step(dt: number) {
    if (!this.on) return;
    this.safeT -= dt;
    this.gapT -= dt;
    this.nav.step(dt, this.player.position);
    for (const g of this.goblins) {
      // 맵 밖으로 날아가면 체력과 상관없이 끝
      if (!g.gone && !g.dead && (g.flying || g.state === 'ragdoll')) {
        const c = g.flying ? g.center : g.torsoWorld(_p);
        const lim = this.d.half + 1.2;
        if (Math.abs(c.x) > lim || Math.abs(c.z) > lim) g.hurt(999);
      }
      g.brain!.step(dt);
    }
    if (this.playerDown()) return;
    if (this.queue > 0) {
      this.spawnT -= dt;
      if (this.spawnT <= 0) {
        this.spawnT = 0.28;
        if (this.spawn()) this.queue--;
      }
      return;
    }
    if (this.others.some((b) => b.alive)) return;
    if (this.clearT < 0) {
      this.clearT = 0;
      const H = tuning.health;
      this.hp = Math.min(H.max, this.hp + H.waveHeal);
      this.hearts.set(this.hp, H.max);
    }
    this.clearT += dt;
    if (this.clearT > 2) {
      this.wave++;
      this.begin(0);
    }
  }

  // 플레이어에게서 떨어진 빈자리에 하나
  private spawn() {
    const g = this.goblins.find((x) => x.gone);
    if (!g) return false;
    const pp = this.player.position;
    const lim = this.d.half - 1.8;
    for (let i = 0; i < 40; i++) {
      const x = rand(-lim, lim), z = rand(-lim, lim);
      const dist = Math.hypot(x - pp.x, z - pp.z);
      if (dist < 6 || dist > 14) continue;
      if (this.phys.world.intersectionWithShape({ x, y: 0.75, z }, { x: 0, y: 0, z: 0, w: 1 }, this.shape, undefined, GROUPS.spawn)) continue;
      g.spawnAt(x, z, Math.atan2(pp.x - x, pp.z - z));
      return true;
    }
    return false;
  }

  /** 쓰러짐 연출(실제 시간): 옆으로 픽 → 동그랗게 닫힘 → 방을 되돌리고 다시 열림 */
  update(realDt: number) {
    if (this.downT < 0) return;
    const t = (this.downT += realDt);
    const cam = this.d.cam;
    if (!this.reopened) {
      // 픽 쓰러져 바닥에 한 번 튕긴다
      const u = clamp(t / 0.55, 0, 1);
      const b = clamp((t - 0.55) / 0.3, 0, 1);
      cam.fall = this.fallSide * (u * u - Math.sin(b * Math.PI) * 0.07);
      this.hearts.setIris(1 - (t < 1 ? 0 : Math.pow(clamp((t - 1) / 0.5, 0, 1), 1.6)));
      if (t > 1.75) {
        this.reopened = true;
        cam.fall = 0;
        this.d.resetRoom();
        this.restart();
      }
      return;
    }
    const o = clamp((t - 1.85) / 0.5, 0, 1);
    this.hearts.setIris(1 - Math.pow(1 - o, 1.6));
    if (o >= 1) this.downT = -1;
  }
}
