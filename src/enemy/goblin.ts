import * as THREE from 'three';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { tuning } from '../debug/tuning';
import { clamp, rand } from '../core/pool';
import type { Dummy } from './dummy';
import { Knife } from './knife';
import type { Nav } from './nav';

// 덤비는 고블린의 머리(행동)와 몸짓. 몸·날아가기·래그돌·잡기는 Dummy가 그대로 맡고,
// 여기서는 멀쩡히 서 있는 동안(state 'idle')만 걷고 때린다. 맞아서 상태가 바뀌면 하던 동작을 버린다.
// 팔꿈치·무릎이 없는 몸이라 관절을 꺾기보다 몸 전체를 기울이고 누르고 늘이는 만화식 동작이다

/** 관절·몸 전체 값. 팔: u = 앞으로 들기(0 아래, π/2 앞, π 위), o = 옆으로 벌리기 */
export interface ActPose {
  uL: number; oL: number; uR: number; oR: number;
  lL: number; lR: number; lo: number; // 다리(+ = 뒤로), 벌리기
  tp: number; ty: number; tr: number; // 몸통 숙임·비틀기·기울기
  hp: number; hy: number; hr: number; // 머리
  pitch: number; roll: number; // 몸 전체를 앞으로 눕히기·옆으로 기울이기
  dy: number; sy: number; // 높이, 세로 늘이기(발바닥 기준)
  reach: number; // 칼 든 팔 길이 배율
  knife: number; // 칼 각도(0 = 팔과 일직선, - = 위로 세움)
}
const KEYS = ['uL', 'oL', 'uR', 'oR', 'lL', 'lR', 'lo', 'tp', 'ty', 'tr', 'hp', 'hy', 'hr', 'pitch', 'roll', 'dy', 'sy', 'reach', 'knife'] as const;
const restPose = (idleArm: number): ActPose => ({
  uL: 0, oL: idleArm, uR: 0, oR: idleArm, lL: 0, lR: 0, lo: 0, tp: 0, ty: 0, tr: 0, hp: 0, hy: 0, hr: 0, pitch: 0, roll: 0, dy: 0, sy: 1, reach: 1, knife: 0,
});

export type Act =
  | 'move' // 다가오기·맴돌기
  | 'notice' // 깜짝 놀라 통 튀기
  | 'taunt' // 약 올리기
  | 'stabWind' | 'stab' | 'stabMiss'
  | 'buttWind' | 'leap' | 'flop' | 'bounce' | 'splat'
  | 'reel' | 'fall' | 'dazed' | 'sit' | 'getup' // 기절: 비틀비틀 물러남·엉덩방아 → 선 채로·앉은 채로 → 벌떡
  | 'fumble' // 예고 중에 맞아 허둥지둥
  | 'flinch'; // 맞아서 움찔

export type GoblinFx = 'glint' | 'scrape' | 'stab' | 'leap' | 'flop' | 'splat' | 'hop' | 'knifeGone';

export interface GoblinWorld {
  phys: Physics;
  player: { readonly position: THREE.Vector3 };
  playerDown(): boolean;
  nav: Nav;
  others: GoblinBrain[];
  /** 지금 덤벼도 되나(한꺼번에 덤비는 수 제한) */
  claim(): boolean;
  /** 플레이어를 때림. 안 먹혔으면(대시 무적 등) false */
  hitPlayer(kind: 'stab' | 'butt', dir: THREE.Vector3): boolean;
  /** 소리·먼지 */
  fx(kind: GoblinFx, at: THREE.Vector3, dir: THREE.Vector3): void;
}

// [시각, 값] 사이를 부드럽게 잇는다
function key(t: number, ...k: [number, number][]) {
  if (t <= k[0][0]) return k[0][1];
  for (let i = 1; i < k.length; i++)
    if (t <= k[i][0]) {
      const [a, va] = k[i - 1], [b, vb] = k[i];
      const x = b > a ? (t - a) / (b - a) : 1;
      return va + (vb - va) * (0.5 - 0.5 * Math.cos(Math.PI * x));
    }
  return k[k.length - 1][1];
}

const _to = new THREE.Vector3();
const _w = new THREE.Vector3();
const _t = new THREE.Vector3();
const _at = new THREE.Vector3();
const _UP = new THREE.Vector3(0, 1, 0);
const LEAP_T = 0.45; // 박치기로 떠 있는 시간(초)
const GRAV = 20;
const GETUP = 0.5; // 앉았다 벌떡 일어나는 시간(초)
const _ease = restPose(0);

export class GoblinBrain {
  act: Act = 'move';
  t = 0; // 지금 동작이 시작된 뒤 시간
  cooldown = rand(0.5, 1.6);
  readonly knife: Knife;
  private path = new THREE.Vector3(); // 벽을 돌아갈 때 걸어갈 쪽
  private route: 'direct' | 'path' | null = 'direct';
  private routeT = 0;
  private stuckT = 0; // 돌아가는데 못 움직인 시간
  private want: 'stab' | 'butt' | null = null; // 덤비기로 하고 다가가는 중
  private wantT = 0;
  private yaw = 0;
  private dir = new THREE.Vector3(0, 0, 1); // 공격 방향(예고 끝에 정해져 안 바뀐다)
  private speed = 0;
  private hit = false;
  private side = Math.random() < 0.5 ? -1 : 1;
  private sideT = rand(1, 3);
  private tauntT = rand(3, 7);
  private cue = 0; // 동작 안에서 한 번씩만 내는 소리·먼지 순서
  private wasIdle = false;
  // 자세 이어 붙이기: 동작이 바뀌면 마지막으로 보인 자세에서 fade초에 걸쳐 넘어간다
  private out: ActPose;
  private from: ActPose;
  private fade = 0.1;
  private fadeT = 9;
  private phase = rand(0, 6); // 걸음
  private moveAmt = 0; // 걷는 정도(0~1)
  private sideAmt = 0; // 옆걸음 정도(-1~1)
  private time = rand(0, 10);
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });

  constructor(readonly d: Dummy, private w: GoblinWorld, scene: THREE.Scene) {
    this.out = restPose(d.sp.idleArm);
    this.from = restPose(d.sp.idleArm);
    this.knife = new Knife(d, scene);
    this.knife.onPoof = (at) => w.fx('knifeGone', at, _UP);
  }

  get alive() {
    return !this.d.gone && !this.d.dead;
  }

  /** 덤비는 중(동시에 덤비는 수를 셀 때) */
  get attacking() {
    return this.alive && this.d.state === 'idle' && (this.want !== null || this.act === 'stabWind' || this.act === 'stab' || this.act === 'buttWind' || this.act === 'leap');
  }

  get leaping() {
    return this.act === 'leap' && this.d.state === 'idle';
  }

  /** 새로 등장 */
  spawn() {
    this.knife.attach();
    this.want = null;
    this.cooldown = rand(0.6, 1.8);
    this.wasIdle = false;
    this.act = 'move';
    this.t = -rand(0.35, 0.7); // 뿅 하고 나타난 뒤 잠깐 있다가 놀란다
  }

  /** 앉았을 때 엉덩이가 바닥에 닿게 내려갈 높이 */
  private get seat() {
    return this.d.sp.pelvisC[1] - this.d.sp.pelvisR - 0.04;
  }

  private go(a: Act, fade = 0.1) {
    Object.assign(this.from, this.out);
    this.fade = fade;
    this.fadeT = 0;
    this.act = a;
    this.t = 0;
    this.cue = 0;
    this.hit = false;
  }

  /** 싸대기를 맞음. 날아드는 중이었으면 true(받아치기: 부른 쪽이 날려 보낸다) */
  slapped() {
    if (this.d.state !== 'idle') return false;
    if (this.act === 'leap') return true;
    this.want = null;
    this.cooldown = Math.max(this.cooldown, rand(0.5, 1));
    if (this.act === 'flop' || this.act === 'splat' || this.act === 'getup') return false; // 누워 있을 땐 하던 대로
    this.go(this.act === 'stabWind' || this.act === 'buttWind' ? 'fumble' : 'flinch', 0.05);
    return false;
  }

  /** 날아들다 상자·의자에 부딪힘: 부수고 그대로 지나간다 */
  plow() {
    this.d.drive(this.dir.x * this.speed, this.dir.z * this.speed);
  }

  // ── 고정 스텝(물리 뒤) ─────────────────────
  step(dt: number) {
    const d = this.d;
    this.knife.step(dt);
    if (d.state === 'stunned' && !d.gone && !d.dead) {
      this.daze(dt);
      return;
    }
    if (d.gone || d.state !== 'idle' || d.dead) {
      if (this.wasIdle) {
        this.want = null;
        d.setFree();
        this.act = 'move';
        this.t = 0;
      }
      this.wasIdle = false;
      return;
    }
    if (!this.wasIdle) {
      // 맞거나 잡혔다가 다시 멀쩡히 섬: 평소 선 자세에서 이어서 시작
      this.wasIdle = true;
      Object.assign(this.out, restPose(d.sp.idleArm));
      const t = this.t;
      this.go('move', 0.3);
      if (t < 0) this.t = t;
      this.yaw = d.facing;
      this.cooldown = Math.max(this.cooldown, 0.5);
    }
    const G = tuning.goblin;
    const prev = this.t;
    this.t += dt;
    this.cooldown -= dt;
    _at.copy(d.center);
    const pp = this.w.player.position;
    _to.set(pp.x - _at.x, 0, pp.z - _at.z);
    const dist = _to.length();
    if (dist > 1e-3) _to.divideScalar(dist);
    const t = this.t;

    switch (this.act) {
      case 'move':
        if (prev < 0) {
          if (t >= 0) this.go('notice');
          break;
        }
        this.steer(dt);
        this.turn(dt, 9, this.route === 'path' ? this.path : _to); // 돌아갈 땐 가는 쪽을 본다
        this.roam(dt, dist);
        break;
      case 'notice':
        this.turn(dt, 12);
        if (this.cue === 0 && t > 0.1) {
          this.cue = 1;
          this.w.fx('hop', _at, _UP);
        }
        if (t > 0.6) this.go('move', 0.15);
        break;
      case 'taunt':
        this.turn(dt, 9);
        if (t > 1.1) this.go('move', 0.15);
        break;
      case 'flinch':
        if (t > 0.3) this.go('move', 0.15);
        break;
      case 'fumble':
        if (t > 0.65) this.go('move', 0.15);
        break;

      case 'stabWind': {
        const W = G.stabWind;
        if (t < W - 0.12) this.turn(dt, 8);
        if (this.cue === 0 && t > W * 0.6) {
          this.cue = 1;
          this.w.fx('glint', this.knife.tip(_w), _UP);
        }
        if (t >= W) {
          this.aimDir();
          this.go('stab', 0.03);
          this.w.fx('stab', _at, this.dir);
        }
        break;
      }
      case 'stab':
        // 칼이 뻗은 동안 앞에 있으면 맞는다
        if (!this.hit && t > 0.03 && t < 0.15 && dist < G.stabReach && this.clear(dist) && _to.dot(this.dir) > 0.8 && Math.abs(pp.y - _at.y) < 1.2) {
          this.hit = true;
          this.w.hitPlayer('stab', this.dir);
        }
        if (t < 0.12) d.drive(this.dir.x * G.stabLunge, this.dir.z * G.stabLunge);
        if (t > 0.18) {
          const landed = this.hit;
          this.rest();
          this.go(landed ? 'taunt' : 'stabMiss', 0.12);
        }
        break;
      case 'stabMiss': // 칼에 끌려가듯 앞으로 종종종
        if (t < 0.32) d.drive(this.dir.x * 2.6 * (1 - t / 0.4), this.dir.z * 2.6 * (1 - t / 0.4));
        if (t > 0.6) this.go('move', 0.15);
        break;

      case 'buttWind': {
        const W = G.buttWind;
        if (t < W - 0.15) this.turn(dt, 8);
        // 발로 땅을 두 번 긁는다
        if (this.cue < 2 && t > W * (0.35 + this.cue * 0.3)) {
          this.cue++;
          this.w.fx('scrape', _at, _w.copy(_to).negate());
        }
        if (t >= W) {
          this.aimDir();
          this.speed = clamp((dist + 1) / LEAP_T, 6, G.leapSpeed);
          this.go('leap', 0.06);
          d.setFree(true);
          d.drive(this.dir.x * this.speed, this.dir.z * this.speed, (GRAV * LEAP_T) / 2);
          this.w.fx('leap', _at, this.dir);
        }
        break;
      }
      case 'leap': {
        if (!this.hit && dist < d.capR + 0.6 && _to.dot(this.dir) > 0.2 && Math.abs(pp.y - _at.y) < 1.3) {
          this.hit = true;
          if (this.w.hitPlayer('butt', this.dir)) {
            this.rest();
            this.go('bounce', 0.06);
            d.setFree();
            d.drive(-this.dir.x * 6, -this.dir.z * 6, 3);
            break;
          }
        }
        const v = d.velocity;
        // 벽·기둥·들고 있는 동료에 막힘: 머리부터 납작
        if (t > 0.03 && v.x * this.dir.x + v.z * this.dir.z < this.speed * 0.45) {
          if (dist < d.capR + 0.75) {
            // 대시 무적·맞은 직후 무적인 플레이어에 걸림: 그 앞에 엎어진다
            this.dir.negate(); // 배로 미끄러질 땐 뒤로 살짝
            this.go('flop', 0.06);
            d.setFree();
            d.drive(0, 0, -1);
            this.w.fx('flop', _at, this.dir);
            break;
          }
          this.go('splat', 0.03);
          d.setFree();
          d.drive(0, 0, 0);
          this.w.fx('splat', _w.copy(_at).addScaledVector(this.dir, d.capR), this.dir);
          break;
        }
        if (t > 0.15 && v.y <= 0.1 && _at.y < d.centerY + 0.06) {
          this.go('flop', 0.06);
          d.setFree();
          this.w.fx('flop', _at, this.dir);
        }
        break;
      }
      case 'flop':
        if (t < 0.3) d.drive(this.dir.x * 3.5 * (1 - t / 0.3), this.dir.z * 3.5 * (1 - t / 0.3));
        if (this.cue === 0 && t > G.flopTime - 0.25) {
          this.cue = 1;
          this.w.fx('hop', _at, _UP);
        }
        if (t > G.flopTime) {
          this.rest();
          this.go('move', 0.15);
        }
        break;
      case 'bounce':
        if (t > 0.5) this.go('taunt', 0.15);
        break;
      case 'splat':
        // 납작하게 붙었다가 튕겨 나오는 순간부터 얼얼: 바로 잡아서 차지할 수 있다
        if (t > 0.15) {
          this.rest();
          const sit = Math.random() < G.sitChance;
          d.addStun(d.type.stunMax);
          this.go(sit ? 'fall' : 'reel', 0.05);
          const v = sit ? 7.5 : 5;
          d.drive(-this.dir.x * v, -this.dir.z * v, sit ? 3.4 : 1.8);
        }
        break;
      // 정신이 든 뒤
      case 'fall':
      case 'sit':
        this.go('getup', 0.08);
        break;
      case 'reel':
      case 'dazed':
        this.go('move', 0.3);
        break;
      case 'getup':
        if (this.cue === 0 && t > GETUP * 0.3) {
          this.cue = 1;
          this.w.fx('hop', _at, _UP);
        }
        if (t > GETUP) this.go('move', 0.15);
        break;
    }
    d.faceTo(this.yaw);
  }

  // 얼얼한 동안(state 'stunned'): 하던 자세에서 끊기지 않고 이어지게 여기서 자세를 정한다
  private daze(dt: number) {
    const d = this.d;
    this.t += dt;
    if (!this.wasIdle) {
      this.wasIdle = true;
      Object.assign(this.out, restPose(d.sp.idleArm));
    }
    this.want = null;
    this.cooldown = Math.max(this.cooldown, 0.8);
    _at.copy(d.center);
    switch (this.act) {
      case 'fall':
        if (this.t > 0.12 && _at.y < d.centerY + 0.04) {
          this.go('sit', 0.04);
          this.w.fx('flop', _at, this.dir);
        }
        break;
      case 'sit':
      case 'dazed':
        break;
      case 'reel': // 뒤로 종종종 비틀거리다 겨우 선다
        if (this.t > 0.2 && this.t < 0.7) d.walk(-this.dir.x * 1.5, -this.dir.z * 1.5, dt);
        if (this.t > 0.8) this.go('dazed', 0.25);
        break;
      default: // 맞아서 얼얼해짐
        d.setFree();
        this.go('dazed', this.out.pitch > 0.5 ? 0.3 : 0.18);
    }
  }

  /** 잡히는 순간: 앉거나 기울었던 몸이 순간이동하지 않고 끌려 일어나게. k 1 → 0 */
  lifted(k: number): ActPose {
    const o = this.out;
    _ease.pitch = o.pitch * k;
    _ease.roll = o.roll * k;
    _ease.dy = o.dy * k;
    _ease.sy = 1 + (o.sy - 1) * k;
    return _ease;
  }

  private rest() {
    const G = tuning.goblin;
    this.want = null;
    this.cooldown = rand(G.cooldownMin, Math.max(G.cooldownMin, G.cooldownMax));
  }

  private aimDir() {
    this.dir.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
  }

  private turn(dt: number, rate: number, to = _to) {
    let da = Math.atan2(to.x, to.z) - this.yaw;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    this.yaw += da * (1 - Math.exp(-rate * dt));
  }

  // 플레이어에게 곧장 갈 수 있나, 벽을 돌아가야 하나(0.1초쯤마다 다시 본다)
  private steer(dt: number) {
    this.routeT -= dt;
    if (this.routeT > 0) return;
    this.routeT = rand(0.07, 0.12);
    this.route = this.w.nav.toward(_at, this.w.player.position, this.path);
  }

  // 다가오기 → 둘레를 맴돌기 → 차례가 오면 덤비기
  private roam(dt: number, dist: number) {
    const G = tuning.goblin;
    const d = this.d;
    if (this.w.playerDown()) {
      d.walk(0, 0, dt);
      if (this.t > 0.2) this.go('taunt', 0.15);
      return;
    }
    if (!this.want && this.cooldown <= 0 && dist < 5 && this.clear(dist) && this.w.claim()) {
      this.want = this.knife.held && Math.random() < (dist < 2 ? 0.8 : 0.5) ? 'stab' : 'butt';
      this.wantT = 0;
    }
    if (this.want) {
      this.wantT += dt;
      const [lo, hi] = this.want === 'stab' ? [0, G.stabFrom] : [G.buttFrom, G.buttTo];
      if (dist >= lo && dist <= hi && this.clear(dist)) {
        const w = this.want;
        d.drive(0, 0);
        this.go(w === 'stab' ? 'stabWind' : 'buttWind', 0.08);
        this.want = null;
        return;
      }
      if (this.wantT > 1.6) this.rest(); // 못 따라잡으면 물러난다
    }
    this.sideT -= dt;
    if (this.sideT <= 0) {
      this.sideT = rand(1.2, 3.5);
      if (Math.random() < 0.5) this.side = -this.side;
    }
    this.tauntT -= dt;
    if (this.tauntT <= 0 && !this.want && dist > 2.2 && dist < 5) {
      this.tauntT = rand(4, 9);
      d.drive(0, 0);
      this.go('taunt', 0.12);
      return;
    }

    // 바라는 속도: 멀면 곧장, 가까우면 둘레를 옆걸음
    const R = this.want === 'stab' ? 0 : this.want === 'butt' ? (G.buttFrom + G.buttTo) / 2 : G.orbit;
    const near = this.want ? 0 : clamp(1.6 - Math.abs(dist - R), 0, 1);
    const radial = clamp((dist - R) * 2, -1, 1);
    _t.set(_to.z, 0, -_to.x).multiplyScalar(this.side);
    _w.copy(_to).multiplyScalar(radial).addScaledVector(_t, near * 0.7);
    if (this.route === 'path') _w.copy(this.path);
    else if (!this.route) _w.set(0, 0, 0); // 길이 없으면 열릴 때까지 기다린다
    // 동료와 겹치지 않게
    for (const o of this.w.others) {
      if (o === this || !o.alive) continue;
      const c = o.d.center;
      const dx = _at.x - c.x, dz = _at.z - c.z, l = Math.hypot(dx, dz);
      if (l < 1.5 && l > 1e-3) {
        const k = (1.5 - l) * 1.2;
        _w.x += (dx / l) * k;
        _w.z += (dz / l) * k;
      }
    }
    if (_w.lengthSq() > 1) _w.normalize();
    // 기둥·벽·사물이 앞을 막으면 면을 따라 비켜 간다
    const round = this.route === 'path';
    const l = _w.length();
    if (l > 0.1) {
      // 길을 따라 돌아가는 중에는 바로 앞만 본다(모서리를 돌 때 엉뚱한 쪽으로 밀리지 않게). 걸려서 못 가면 좌우로 번갈아 비켜 본다
      const v = d.velocity;
      this.stuckT = round && Math.hypot(v.x, v.z) < 0.5 ? this.stuckT + dt : Math.max(0, this.stuckT - dt * 2);
      if (this.stuckT > 0.4) {
        const s = Math.floor(this.stuckT / 0.8) % 2 ? -this.side : this.side;
        const x = _w.x;
        _w.x += _w.z * s * 1.5;
        _w.z -= x * s * 1.5;
        _w.normalize();
      }
      const n = this.block(_w.x / l, _w.z / l, round ? 0.6 : 1.1);
      const slide = round ? 0 : 0.8;
      const k = n ? _w.x * n.x + _w.z * n.z : 0;
      if (n && k < 0) {
        _w.x += -n.x * k + n.z * this.side * slide;
        _w.z += -n.z * k - n.x * this.side * slide;
        if (round) _w.setLength(l);
        else if (_w.lengthSq() > 1) _w.normalize();
      }
      if (round) this.w.nav.slide(_at, _w);
    }
    const sp = this.want || round || dist > G.orbit + 1.5 ? G.speed : G.orbitSpeed;
    d.walk(_w.x * sp, _w.z * sp, dt);
  }

  private block(x: number, z: number, len: number) {
    const r = this.ray;
    r.origin = { x: _at.x, y: 0.5, z: _at.z };
    r.dir = { x, y: 0, z };
    const h = this.w.phys.world.castRayAndGetNormal(r, len, true, undefined, GROUPS.obstacles);
    return h && Math.abs(h.normal.y) < 0.5 ? h.normal : null;
  }

  // 플레이어까지 사이에 기둥·벽이 없나
  private clear(dist: number) {
    const r = this.ray;
    r.origin = { x: _at.x, y: 0.7, z: _at.z };
    r.dir = { x: _to.x, y: 0, z: _to.z };
    return !this.w.phys.world.castRay(r, dist, true, undefined, GROUPS.wallsOnly);
  }

  // ── 자세(렌더 시간) ─────────────────────────
  /** 이번 프레임 자세. ahead = 마지막 물리 스텝 뒤로 흐른 시간(초) */
  pose(ahead: number, dt: number): ActPose {
    this.time += dt;
    this.fadeT += dt;
    const p = this.make(Math.max(0, this.t + ahead), dt);
    const x = Math.min(1, this.fadeT / this.fade);
    const a = x * x * (3 - 2 * x);
    for (const k of KEYS) this.out[k] = this.from[k] + (p[k] - this.from[k]) * a;
    return this.out;
  }

  private make(t: number, dt: number): ActPose {
    const p = restPose(this.d.sp.idleArm);
    const G = tuning.goblin;
    // 기본 싸움 자세: 낮게 웅크리고 칼끝을 앞으로 까딱까딱
    const armed = this.knife.held;
    const guard = () => {
      if (!armed) {
        // 맨손: 이제 박치기뿐이라 머리를 내밀고 두 팔은 힘 빼고 옆에 늘어뜨린다
        p.uL = p.uR = -0.12;
        p.oL = p.oR = 0.5;
        p.tp = 0.22; p.hp = -0.2; p.lo = 0.08;
        return;
      }
      p.uL = 0.5; p.oL = 0.75;
      p.uR = 0.75; p.oR = 0.4;
      p.knife = -0.95 + Math.sin(this.time * 9) * 0.16;
      p.tp = 0.16; p.hp = -0.12; p.lo = 0.08;
    };
    switch (this.act) {
      case 'move': {
        guard();
        const v = this.d.velocity;
        const sp = Math.hypot(v.x, v.z);
        this.moveAmt += (clamp(sp / 1.4, 0, 1) - this.moveAmt) * (1 - Math.exp(-12 * dt));
        const m = this.moveAmt;
        // 걸음: 빠를수록 잰걸음. 발이 닿을 때마다 눌리고, 큰 머리가 반대로 기우뚱
        this.phase += dt * (3 + Math.min(sp, 5) * 3.4);
        const s = Math.sin(this.phase), up = Math.abs(Math.cos(this.phase));
        const fwd = sp > 0.1 ? (v.x * Math.sin(this.yaw) + v.z * Math.cos(this.yaw)) / sp : 0;
        const lat = sp > 0.1 ? (v.x * Math.cos(this.yaw) - v.z * Math.sin(this.yaw)) / sp : 0;
        this.sideAmt += (lat - this.sideAmt) * (1 - Math.exp(-10 * dt));
        p.lL = s * 0.65 * m * clamp(fwd * 2, -1, 1);
        p.lR = -p.lL;
        p.lo += up * 0.25 * m * Math.abs(this.sideAmt);
        p.dy = up * 0.075 * m;
        p.sy = 0.95 + up * 0.07 * m + (1 - m) * Math.sin(this.time * 5) * 0.018;
        p.roll = s * 0.13 * m - this.sideAmt * 0.1 * m;
        p.hr = -s * 0.17 * m + (1 - m) * Math.sin(this.time * 2.2) * 0.06;
        p.tp += Math.max(0, fwd) * 0.12 * m;
        p.uL += s * 0.35 * m;
        p.oL += up * 0.12 * m;
        if (!armed) {
          // 빈손이면 두 팔을 번갈아 덜렁덜렁
          p.uL = -0.12 + s * 0.6 * m;
          p.uR = -0.12 - s * 0.6 * m;
          p.oR = p.oL;
        }
        p.tr = Math.sin(this.time * 5) * 0.03 * (1 - m);
        break;
      }
      case 'notice': {
        guard();
        const u = clamp((t - 0.1) / 0.32, 0, 1);
        p.sy = key(t, [0, 0.95], [0.1, 0.74], [0.2, 1.22], [0.42, 0.82], [0.6, 0.96]);
        p.dy = Math.sin(Math.PI * u) * 0.34;
        const u0 = p.uL, r0 = p.uR;
        p.uR = key(t, [0, r0], [0.1, 0.2], [0.2, 2.9], [0.48, 2.7], [0.6, armed ? 1 : r0]);
        p.uL = key(t, [0, u0], [0.1, 0.1], [0.2, 2.6], [0.45, 2.2], [0.6, armed ? 0.6 : u0]);
        p.oL = 0.9; p.oR = 0.6;
        p.knife = key(t, [0, -0.95], [0.2, 0], [0.45, 0], [0.6, -0.95]);
        p.lo = 0.08 + Math.sin(Math.PI * u) * 0.4;
        p.hp = key(t, [0, -0.1], [0.2, -0.35], [0.6, -0.1]);
        p.tp = 0;
        break;
      }
      case 'taunt': {
        // 통통 뛰며 칼을 흔들어 약 올린다
        guard();
        const h = Math.abs(Math.sin(t * 11));
        p.dy = h * 0.13;
        p.sy = 0.88 + h * 0.16;
        p.uR = 2.3 + Math.sin(t * 22) * 0.35;
        p.knife = Math.sin(t * 22 + 0.8) * 0.4;
        p.oR = 0.5;
        p.uL = 1.2 + Math.sin(t * 11) * 0.3;
        p.oL = 1.0;
        if (!armed) {
          // 빈손이면 두 팔을 번쩍 들고 번갈아 흔든다
          p.uL = 2.4 + Math.sin(t * 22) * 0.4;
          p.uR = 2.4 - Math.sin(t * 22) * 0.4;
          p.oL = p.oR = 0.6;
        }
        p.roll = Math.sin(t * 11) * 0.13;
        p.hr = -Math.sin(t * 11) * 0.28;
        p.hp = -0.25;
        p.tp = 0;
        p.lo = 0.2;
        break;
      }
      case 'stabWind': {
        // 몸을 옆으로 틀고 칼 든 팔을 뒤로 쭉. 끝에 가서 잠깐 멈춘다
        const W = G.stabWind, a = W * 0.6;
        // 칼 든 손은 몸 옆 바깥으로 빼서 정면(플레이어 쪽)에서도 칼날이 보이게
        p.ty = key(t, [0, 0], [a, -0.7]) + (t > a ? Math.sin(t * 90) * 0.02 : 0);
        p.hy = key(t, [0, 0], [a, 0.65]);
        p.uR = key(t, [0, 0.75], [a, -0.35]);
        p.oR = key(t, [0, 0.4], [a, 1.5]);
        p.knife = key(t, [0, -0.95], [a, -2.1]);
        p.uL = key(t, [0, 0.5], [a, 1.35]); // 왼손으로 겨눈다
        p.oL = 0.35;
        p.tp = key(t, [0, 0.16], [a, -0.12]);
        p.sy = key(t, [0, 0.95], [a, 0.8], [W, 0.78]);
        p.lL = key(t, [0, 0], [a, -0.35]);
        p.lR = key(t, [0, 0], [a, 0.45]);
        p.lo = 0.12;
        p.hp = 0.12;
        break;
      }
      case 'stab': {
        // 팔이 고무처럼 늘어나며 푹
        p.ty = key(t, [0, -0.7], [0.06, 0.7]);
        p.hy = key(t, [0, 0.65], [0.06, -0.65]);
        // 몸통이 숙여지고 틀어진 만큼 팔을 위·바깥으로 돌려 칼끝이 앞쪽 위(플레이어 얼굴)를 향하게
        p.uR = key(t, [0, 0.4], [0.04, 2.5]);
        p.oR = key(t, [0, 1.2], [0.04, 0.6]);
        p.knife = key(t, [0, -1.4], [0.04, 0]);
        p.reach = key(t, [0, 1], [0.06, 1.75], [0.18, 1.5]);
        p.uL = -0.9; p.oL = 0.8;
        p.tp = key(t, [0, 0], [0.06, 0.5]);
        p.hp = -0.45;
        p.sy = key(t, [0, 0.8], [0.06, 1.08], [0.18, 0.98]);
        p.lL = 0.75; p.lR = -0.85;
        break;
      }
      case 'stabMiss': {
        // 앞으로 쏠려 종종종, 팔을 휘저으며 균형 잡기
        const k = clamp(1 - t / 0.5, 0, 1);
        const s = Math.sin(t * 38);
        p.tp = key(t, [0, 0.6], [0.3, 0.75], [0.5, -0.25], [0.6, 0.1]);
        p.hp = -0.5 * k;
        p.lL = s * 0.7 * k; p.lR = -s * 0.7 * k;
        p.uR = 1.6 + Math.sin(t * 24) * 0.6 * k - (1 - k) * 0.7;
        p.oR = 0.5;
        p.knife = -0.9 * (1 - k);
        p.uL = -0.6 + Math.sin(t * 24 + 2) * 1.2 * k;
        p.oL = 1.1;
        p.sy = 0.96;
        p.roll = Math.sin(t * 17) * 0.14 * k;
        p.reach = 1 + 0.4 * k;
        break;
      }
      case 'buttWind': {
        // 고개를 처박고 엉덩이를 든 채 뒷발로 땅을 긁는다
        const W = G.buttWind, a = W * 0.25;
        p.tp = key(t, [0, 0.16], [a, 1.0], [W * 0.85, 1.05], [W, 1.2]);
        p.hp = key(t, [0, -0.1], [a, -0.4]);
        p.uL = p.uR = key(t, [0, 0.5], [a, -0.5]); // 몸통이 숙여져 있어 팔은 뒤로 뻗은 것처럼 보인다
        p.oL = p.oR = 0.7;
        p.sy = key(t, [0, 0.95], [a, 0.86], [W * 0.8, 0.86], [W, 0.7]);
        // 긁기 두 번: 앞에서 뒤로 휙
        const u = clamp((t - W * 0.2) / (W * 0.6), 0, 1) * 2;
        p.lR = 0.15 - 0.65 * Math.sin(u * Math.PI * 2) * Math.sin(Math.min(1, u) * Math.PI * 0.5);
        p.lL = -0.15;
        p.roll = Math.sin(t * 40) * 0.02;
        p.lo = 0.1;
        break;
      }
      case 'leap': {
        // 머리를 앞세워 쭉 늘어나 날아온다
        p.pitch = key(t, [0, 0.5], [0.1, 1.2], [0.3, 1.35], [0.45, 1.55]);
        p.sy = key(t, [0, 0.75], [0.08, 1.28], [0.4, 1.12]);
        p.hp = -0.55;
        p.uL = p.uR = -0.5;
        p.oL = p.oR = 0.5;
        p.lL = Math.sin(t * 30) * 0.2; p.lR = -p.lL;
        p.lo = 0.1;
        p.dy = 0.05;
        break;
      }
      case 'flop': {
        // 배로 철퍼덕 → 엉덩이 들썩·허우적 → 튀어 일어난다
        const E = G.flopTime;
        const u = clamp((t - (E - 0.28)) / 0.28, 0, 1), us = u * u * (3 - 2 * u);
        const lie = this.d.sp.torso.r0 * this.d.sp.torso.flat + 0.03 - this.d.centerY; // 배가 바닥에 닿는 높이
        const w = key(t, [0.25, 0], [0.35, 1], [E - 0.3, 1], [E - 0.2, 0]);
        p.pitch = key(t, [0, 1.55], [E - 0.28, 1.5], [E - 0.1, 0.1], [E, 0]);
        p.dy = lie * (1 - us) + Math.sin(Math.PI * u) * 0.3 + key(t, [0, 0.02], [0.08, 0.12], [0.18, 0], [0.24, 0.05], [0.3, 0]);
        p.sy = key(t, [0, 1.1], [0.08, 0.9], [0.2, 1], [E - 0.28, 0.92], [E - 0.14, 1.18], [E, 0.92]);
        const arm = key(t, [0, -0.5], [0.12, 2.5], [E - 0.28, 2.5], [E, 0.6]);
        p.uL = arm + Math.sin(t * 26) * 0.4 * w;
        p.uR = arm - Math.sin(t * 26) * 0.4 * w;
        p.oL = p.oR = 0.7;
        p.lL = (0.2 + Math.sin(t * 24) * 0.45 * w) * (1 - us);
        p.lR = (0.2 - Math.sin(t * 24) * 0.45 * w) * (1 - us);
        p.hp = -0.5 * (1 - us);
        p.knife = -0.9 * us;
        break;
      }
      case 'bounce': {
        // 박치기가 맞고 반대로 통 튕겨 나온다
        p.pitch = key(t, [0, 1.1], [0.15, -0.35], [0.4, 0]);
        p.sy = key(t, [0, 0.7], [0.12, 1.12], [0.38, 0.85], [0.5, 0.96]);
        p.uL = p.uR = key(t, [0, -0.4], [0.15, 1.9], [0.5, 0.7]);
        p.oL = p.oR = 0.9;
        p.lL = p.lR = key(t, [0, 0.3], [0.15, -0.5], [0.4, 0]);
        p.knife = -0.5;
        break;
      }
      case 'splat': {
        // 머리부터 납작하게 붙는다(이어서 'fall' 또는 'reel')
        p.pitch = 1.35;
        p.sy = key(t, [0, 1.1], [0.04, 0.5], [0.15, 0.56]);
        p.oL = p.oR = key(t, [0, 0.5], [0.05, 1.5]);
        p.lo = key(t, [0, 0.1], [0.05, 0.5]);
        p.hp = -0.2;
        break;
      }
      case 'reel': {
        // 퐁 떨어지며 뒤로 젖혀졌다가, 팔을 휘저으며 뒷걸음질
        const k = key(t, [0.1, 0], [0.25, 1], [0.8, 0]);
        const s = Math.sin(t * 26);
        p.pitch = key(t, [0, 1.2], [0.2, -0.38], [0.45, 0.12], [0.65, -0.14], [0.8, 0]);
        p.sy = key(t, [0, 0.62], [0.12, 1.2], [0.26, 0.86], [0.4, 1]);
        p.hp = key(t, [0, -0.2], [0.2, -0.45], [0.45, 0.3], [0.8, 0.2]);
        p.uL = key(t, [0, 0.2], [0.2, 1.6], [0.8, 0.1]) + Math.sin(t * 19) * 0.8 * k;
        p.uR = key(t, [0, 0.2], [0.2, 1.6], [0.8, 0.1]) + Math.sin(t * 19 + 2.4) * 0.8 * k;
        p.oL = p.oR = key(t, [0, 1.4], [0.8, 0.45]);
        p.lL = s * 0.55 * k; p.lR = -p.lL;
        p.lo = 0.1;
        p.roll = Math.sin(t * 13) * 0.16 * k;
        p.knife = -0.4;
        break;
      }
      case 'dazed': {
        // 선 채 해롱해롱: 몸이 발바닥을 축으로 작은 원을 그리고 머리는 한 박자 늦게 돈다
        const w = this.time * 3.4;
        p.pitch = Math.cos(w) * 0.09;
        p.roll = Math.sin(w) * 0.11;
        p.tp = 0.1;
        p.hp = 0.26 + Math.cos(w - 1) * 0.17;
        p.hr = Math.sin(w - 1) * 0.24;
        p.uL = Math.cos(w - 1.6) * 0.16; p.uR = Math.cos(w - 1.2) * 0.16;
        p.oL = 0.42 + Math.sin(w - 1.4) * 0.1; p.oR = 0.42 - Math.sin(w - 1.4) * 0.1;
        p.lL = Math.max(0, Math.sin(w)) * -0.16; p.lR = Math.max(0, -Math.sin(w)) * -0.16;
        p.lo = 0.1;
        p.sy = 0.96;
        p.knife = 0.1;
        break;
      }
      case 'fall': {
        // 벽에서 퐁 튕겨 나와 뒤로 젖혀진 채 엉덩이부터 떨어진다
        const s = key(t, [0.02, 0], [0.26, 1]); // 앉은 자세로 접히는 정도
        p.pitch = key(t, [0, 1.2], [0.16, -0.5], [0.34, -0.28]);
        p.sy = key(t, [0, 0.62], [0.1, 1.2], [0.3, 1.02]);
        p.dy = -this.seat * s * p.sy;
        p.lL = -1.65 * s; p.lR = -1.5 * s;
        p.lo = 0.1 + 0.2 * s;
        p.uL = p.uR = key(t, [0, 0.3], [0.16, 2.1], [0.34, 1.7]);
        p.oL = p.oR = 0.9;
        p.hp = key(t, [0, -0.2], [0.16, 0.35]);
        p.knife = -0.3;
        break;
      }
      case 'sit': {
        // 쿵 찌그러졌다 한 번 통 튀고, 다리를 뻗고 앉은 채 머리를 빙글빙글
        const w = this.time * 3.2;
        const a = key(t, [0.3, 0], [0.8, 1]); // 해롱대기 시작
        p.sy = key(t, [0, 0.95], [0.06, 0.66], [0.17, 1.1], [0.27, 0.88], [0.38, 0.98]);
        p.pitch = key(t, [0, -0.28], [0.1, -0.2], [0.3, -0.1]) + Math.cos(w) * 0.05 * a;
        p.roll = Math.sin(w) * 0.07 * a;
        p.dy = -this.seat * p.sy + key(t, [0.08, 0], [0.17, 0.08], [0.27, 0]);
        const kick = key(t, [0, 0], [0.12, 0.35], [0.3, 0]);
        p.lL = -1.36 - kick; p.lR = -1.36 - kick * 0.8;
        p.lo = 0.32;
        p.tp = key(t, [0, 0], [0.1, 0.35], [0.4, 0.14]);
        p.hp = key(t, [0, 0.35], [0.1, 0.5], [0.25, -0.1], [0.5, 0.2]) + Math.cos(w - 0.9) * 0.2 * a;
        p.hr = Math.sin(w - 0.9) * 0.3 * a;
        p.uL = p.uR = key(t, [0, 1.7], [0.12, 0.4], [0.2, 0.7], [0.4, 0.12]);
        p.oL = p.oR = key(t, [0, 0.9], [0.4, 0.5]);
        p.knife = key(t, [0.1, -0.3], [0.4, -1.1]); // 칼끝이 바닥을 찌르지 않게 앞으로
        break;
      }
      case 'getup': {
        // 앉은 채 꾹 눌렸다가 벌떡 튀어 서고, 착지하며 찌그러진다
        const a = GETUP * 0.3, e = GETUP * 0.72;
        const u = clamp((t - a) / (e - a), 0, 1), s = 1 - u * u * (3 - 2 * u);
        p.sy = key(t, [0, 0.95], [a, 0.7], [a + 0.08, 1.2], [e, 1], [e + 0.06, 0.8], [GETUP, 0.97]);
        p.dy = -this.seat * s * p.sy + Math.sin(Math.PI * u) * 0.22;
        p.pitch = key(t, [0, -0.1], [a, 0.15], [e, 0]);
        p.lL = p.lR = -1.36 * s;
        p.lo = 0.08 + 0.24 * s;
        p.uL = p.uR = key(t, [0, 0.12], [a, -0.3], [a + 0.1, 1.7], [GETUP, 0.6]);
        p.oL = key(t, [0, 0.5], [a + 0.1, 0.9], [GETUP, 0.75]);
        p.oR = key(t, [0, 0.5], [a + 0.1, 0.9], [GETUP, 0.4]);
        p.hp = 0.05;
        p.knife = -1;
        break;
      }
      case 'fumble': {
        // 칼을 놓칠 뻔: 손에서 빙글 돌고 허둥지둥 붙잡는다
        guard();
        const k = clamp(1 - t / 0.6, 0, 1);
        p.tp = -0.3 * k;
        p.hp = -0.2 * k;
        p.uR = 1.3 + Math.sin(t * 34) * 0.5 * k;
        p.uL = 1.3 + Math.sin(t * 34 + 2.2) * 0.7 * k;
        p.oL = 0.35; p.oR = 0.2;
        if (!armed) {
          // 붙잡을 칼이 없으니 팔을 벌리고 휘청
          p.uL = -0.12 + (1 + Math.sin(t * 26) * 0.7) * k;
          p.uR = -0.12 + (1 + Math.sin(t * 26 + 2.2) * 0.7) * k;
          p.oL = p.oR = 0.5 + 0.7 * k;
        }
        p.knife = -0.95 + key(t, [0, -Math.PI * 4], [0.5, 0]);
        p.lL = Math.sin(t * 30) * 0.4 * k; p.lR = -p.lL;
        p.dy = Math.abs(Math.sin(t * 15)) * 0.09 * k;
        p.sy = 0.96;
        p.roll = Math.sin(t * 20) * 0.12 * k;
        break;
      }
      case 'flinch':
        guard();
        p.tp = key(t, [0, 0.1], [0.06, -0.3], [0.3, 0.16]);
        p.sy = key(t, [0, 0.95], [0.06, 0.86], [0.3, 0.95]);
        p.oL = key(t, [0, 0.75], [0.06, 1.2], [0.3, armed ? 0.75 : 0.5]);
        p.oR = key(t, [0, 0.4], [0.06, armed ? 0.9 : 1.2], [0.3, armed ? 0.4 : 0.5]);
        break;
    }
    return p;
  }
}
