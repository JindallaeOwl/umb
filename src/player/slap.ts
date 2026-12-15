import * as THREE from 'three';
import type { Input } from '../core/input';
import type { Player } from './controller';
import type { Hands } from './hands';
import { HEAD_PART, type Dummy } from '../enemy/dummy';
import type { Props, Prop } from '../world/props';
import type { Impact } from '../fx/impact';
import type { Sfx } from '../fx/audio';
import type { PostFX } from '../render/post';
import type { CameraFX } from '../fx/shake';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { tuning } from '../debug/tuning';
import { lerp } from '../core/pool';

const _ff = new THREE.Vector3();
const RING = 2 * Math.PI * 30;
const RELEASE_DUR = 0.26; // 차지 싸대기 휘두르기 길이
const RELEASE_HIT = 0.05; // 놓은 뒤 손이 얼굴에 닿기까지

const _eye = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _left = new THREE.Vector3();
const _to = new THREE.Vector3();
const _aim = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const DOWN_REACH = 0.7; // 쓰러진 몸에 더 닿는 거리
const _o = new THREE.Vector3();
const _dv = new THREE.Vector3();
const _qId = { x: 0, y: 0, z: 0, w: 1 };
const _walls: RAPIER.Collider[] = [];

export interface SlapDeps {
  input: Input;
  player: Player;
  hands: Hands;
  dummies: Dummy[];
  props: Props;
  phys: Physics;
  impact: Impact;
  sfx: Sfx;
  post: PostFX;
  cam: CameraFX;
  onHit: (strength: number) => void;
  superReady: () => boolean; // 쥬스 버프가 걸려 있나
  onSuper: (dm: Dummy, point: THREE.Vector3, dir: THREE.Vector3) => void; // 필살 한 방(연출·날리기는 저쪽에서)
  busy: () => boolean; // 쥬스 캔을 든 동안: 싸대기·잡기 안 됨
}

// 오른손 싸대기 / 왼손 잡기 / 차지 싸대기 상태 관리
export class SlapSystem {
  held: Dummy | null = null;
  heldProp: Prop | null = null; // 손에 든 상자·의자
  private swingT = -1;
  private swingHit = true;
  private swingBack = false;
  private sinceSwing = 99;
  private queued = false;
  private charging = false;
  private chargeT = 0;
  private chargeTier = 0;
  private perfectPlayed = false;
  private pending: { strength: number; launch: boolean; full: boolean; t: number } | null = null;
  private ringEl = document.querySelector<SVGSVGElement>('#charge')!;
  private ringArc = document.querySelector<SVGCircleElement>('#charge .ring')!;

  constructor(private d: SlapDeps) {
    this.ringArc.style.strokeDasharray = `${RING}`;
  }

  get isCharging() {
    return this.charging;
  }

  // 아무것도 안 하는 중(쥬스 캔을 꺼낼 수 있다)
  get idle() {
    return !this.held && !this.heldProp && !this.charging && !this.pending && this.swingT < 0;
  }

  fixedUpdate(dt: number, now: number) {
    const { input } = this.d;
    const s = tuning.slap;
    this.sinceSwing += dt;
    // 쥬스 캔을 든 동안: 클릭은 캔이 가져가고, 남은 건 버린다
    if (this.d.busy()) {
      input.consumePressed('slap');
      input.consumePressed('grab');
      input.consumeReleased('slap');
      input.consumeReleased('grab');
      this.d.player.speedScale = 1;
      return;
    }

    if (this.held && !this.held.isHeld) this.held = null;
    // 들고 있던 사물이 (날아온 허수아비에 맞는 등으로) 부서지면 손에서 놓는다
    if (this.heldProp && this.heldProp.broken) {
      this.heldProp = null;
      if (this.charging) this.cancelCharge();
      if (!this.pending) this.d.hands.letGo();
    }
    // 버둥대던 적이 결국 빠져나간다 (차지 싸대기가 날아가는 중이면 그게 먼저)
    if (this.held && this.held.escapeReady && !this.pending) this.escape();
    this.d.hands.struggle = this.held?.struggle ?? 0;
    // 잡은 팔 길이: 축 늘어진 몸(carried)은 손을 늦게 따라와, 걸어가면 가까워지고 물러서면 멀어진다 → 그만큼 팔을 줄이고 늘인다
    // (멀쩡하거나 얼얼한 상대는 잡은 자리에 바로 붙어 있어 거리가 안 변한다)
    this.d.hands.holdReach = this.held ? (0.85 + this.held.carryLag(this.d.player.flatForward(_ff))) / 0.85 : 1;

    // 왼손
    if (input.consumePressed('grab') && !this.held && !this.heldProp) this.tryGrab();
    input.consumeReleased('grab');
    if ((this.held || this.heldProp) && !this.pending && !input.isHeld('grab')) {
      if (this.charging) this.cancelCharge();
      // 상대는 그냥 놓는다(날리는 건 차지 싸대기). 사물은 던진다
      if (this.held) this.dropHeld();
      else this.throwProp();
    }

    // 오른손
    if (this.pending) {
      this.pending.t += dt;
      if (this.pending.t >= RELEASE_HIT) this.applyRelease();
    }

    if (input.consumePressed('slap')) {
      if (this.pending) {
        // 차지 싸대기가 나가는 중에는 무시
      } else if (this.held || this.heldProp) this.startCharge();
      else if (this.swingT >= 0 && this.swingT < s.swingTime * 0.6) this.queued = true;
      else this.startSwing();
    }
    if (this.charging) {
      this.chargeT += dt;
      this.updateCharge();
      if (!input.isHeld('slap')) this.releaseCharge();
    } else {
      input.consumeReleased('slap');
    }

    if (this.swingT >= 0) {
      this.swingT += dt;
      if (!this.swingHit && this.swingT >= s.hitDelay) {
        this.swingHit = true;
        this.quickHit(now);
      }
      if (this.queued && this.swingT >= s.swingTime * 0.6) {
        this.queued = false;
        this.startSwing();
      } else if (this.swingT >= s.swingTime) this.swingT = -1;
    }

    this.d.player.speedScale = this.charging ? tuning.player.chargeMoveScale : 1;
    if (this.held) this.positionHeld();
    if (this.heldProp) this.positionProp();
  }

  // ── 오른손 빠른 싸대기 ──────────────────────
  private startSwing() {
    const s = tuning.slap;
    this.swingBack = this.sinceSwing < s.comboWindow ? !this.swingBack : false;
    this.sinceSwing = 0;
    this.swingT = 0;
    this.swingHit = false;
    const dur = s.swingTime * 1.6;
    this.d.hands.slap(this.swingBack, dur, Math.min(0.8, s.hitDelay / dur));
    this.d.sfx.whoosh(0.3);
  }

  private aim() {
    this.d.player.eye(_eye);
    this.d.player.forward(_fwd);
    this.d.player.left(_left);
  }

  // 시야 원뿔 안에서 가장 잘 맞는 허수아비. 쓰러진 몸은 바닥에 있어 눈에서 멀다 → 손이 조금 더 닿게
  private findDummy(reach: number, filter: (d: Dummy) => boolean): Dummy | null {
    let best: Dummy | null = null;
    let bestScore = -Infinity;
    for (const dm of this.d.dummies) {
      if (!filter(dm)) continue;
      const extra = dm.limp ? DOWN_REACH : 0;
      for (const pt of dm.aimPoints(_aim)) {
        _to.copy(pt).sub(_eye);
        const dist = _to.length();
        if (dist > reach + extra + dm.capR) continue;
        const dot = _to.normalize().dot(_fwd);
        if (dot < 0.72) continue;
        const score = dot * 2 - dist * 0.3;
        if (score > bestScore) {
          bestScore = score;
          best = dm;
        }
      }
    }
    return best;
  }

  private quickHit(now: number) {
    const s = tuning.slap;
    this.aim();
    const swingDir = _left.clone().multiplyScalar(this.swingBack ? -1 : 1);
    const dm = this.findDummy(s.reach, (x) => x.standing || x.state === 'ragdoll');
    if (dm && dm.state === 'ragdoll') {
      // 쓰러진 몸: 시선이 닿은 부위에 자국을 남기고 그 부위를 친다
      const strength = 0.3;
      const at = this.strike(dm, strength, this.swingBack ? -1 : 1, DOWN_REACH);
      const imp = _fwd.clone().addScaledVector(swingDir, 0.6).normalize();
      dm.hitPart(at.part, imp.clone().multiplyScalar(60).setY(25), now);
      this.d.impact.hit({ strength, point: at.point, dir: imp, kind: 'slap', gore: at.head, mouth: at.mouth, bruise: at.bruise, source: 1 << dm.id, dust: !at.head, quick: true });
      this.d.onHit(0.25);
      dm.hurt(tuning.goblin.dmgSlap);
      return;
    }
    if (dm && dm.brain?.slapped()) {
      this.parry(dm);
      return;
    }
    if (dm) {
      const strength = s.quickStrength * (this.swingBack ? 1.1 : 1);
      const at = this.strike(dm, strength, this.swingBack ? -1 : 1);
      dm.react(strength, swingDir);
      dm.addStun(s.stunPerSlap);
      dm.knock(_fwd.clone().setY(0).normalize().multiplyScalar(s.quickKnockback).addScaledVector(swingDir, 1.2));
      this.d.impact.hit({ strength, point: at.point, dir: swingDir.clone().multiplyScalar(0.7).addScaledVector(_fwd, 0.3).normalize(), kind: 'slap', gore: at.head, mouth: at.mouth, bruise: at.bruise, source: 1 << dm.id, dust: !at.head, quick: true });
      this.d.onHit(strength);
      dm.hurt(tuning.goblin.dmgSlap, _fwd);
      return;
    }
    // 사물: 그냥 싸대기로도 부서진다(히트스톱 없이)
    const prop = this.findProp(s.reach);
    if (prop) {
      const imp = _fwd.clone().addScaledVector(swingDir, 0.6).normalize();
      const at = prop.center(new THREE.Vector3());
      prop.shatter(imp.clone().multiplyScalar(9));
      this.d.impact.hit({ strength: 0.3, point: at, dir: imp, kind: 'slap', quick: true, mute: true });
      this.d.impact.hit({ strength: 0.3, point: at, dir: imp, kind: 'break', quick: true });
      this.d.onHit(0.25);
    }
  }

  // 날아드는 박치기를 싸대기로 받아침: 그대로 튕겨 날아간다(차지처럼 히트스톱)
  private parry(dm: Dummy) {
    const strength = tuning.goblin.parryStrength;
    const swingDir = _left.clone().multiplyScalar(this.swingBack ? -1 : 1);
    const at = this.strike(dm, strength, this.swingBack ? -1 : 1);
    dm.react(strength, swingDir);
    dm.hurt(tuning.goblin.dmgParry);
    this.d.impact.hit({ strength, point: at.point, dir: swingDir.clone().multiplyScalar(0.5).addScaledVector(_fwd, 0.5).normalize(), kind: 'slap', gore: at.head, mouth: at.mouth, bruise: at.bruise, source: 1 << dm.id, dust: !at.head });
    this.d.onHit(strength);
    const dir = _fwd.clone();
    dir.y = Math.max(dir.y, -0.05) + tuning.slap.launchLift;
    const speed = lerp(tuning.slap.launchSpeedMin, tuning.slap.launchSpeedMax, strength);
    dm.launch(dir.normalize().multiplyScalar(speed).addScaledVector(swingDir, speed * 0.1));
    this.d.sfx.fly(strength);
  }

  // 시선이 닿은 부위에 자국을 남기고, 맞은 자리를 돌려준다. mirror: 1 = 손바닥, -1 = 손등
  private strike(dm: Dummy, strength: number, mirror: number, extraReach = 0): { point: THREE.Vector3; head: boolean; part: number; mouth?: THREE.Vector3; bruise: number } {
    const reach = tuning.slap.reach + 1.5 + extraReach;
    let hit = dm.locate(_eye, _fwd, reach);
    if (!hit) {
      // 시선이 몸을 살짝 비껴가면(조준 원뿔 안), 시선에 더 가까운 쪽(머리·몸통)을 향해 다시 찾는다
      const toHead = dm.headWorld(new THREE.Vector3()).sub(_eye).normalize();
      const toBody = dm.torsoWorld(new THREE.Vector3()).sub(_eye).normalize();
      const [a, b] = toHead.dot(_fwd) >= toBody.dot(_fwd) ? [toHead, toBody] : [toBody, toHead];
      hit = dm.locate(_eye, a, reach) ?? dm.locate(_eye, b, reach);
    }
    if (!hit) return { point: dm.headWorld(new THREE.Vector3()), head: true, part: HEAD_PART, mouth: dm.mouthWorld(new THREE.Vector3()), bruise: 0 };
    const bruise = tuning.fx.decals ? dm.mark(hit, strength, mirror, mirror) : 0;
    const head = hit.part === HEAD_PART;
    return { point: hit.world, head, part: hit.part, mouth: head ? dm.mouthWorld(new THREE.Vector3()) : undefined, bruise };
  }

  // ── 왼손 잡기 ─────────────────────────────
  private tryGrab() {
    this.aim();
    const dm = this.findDummy(tuning.slap.grabReach, (x) => x.standing || x.state === 'ragdoll');
    if (!dm) {
      // 허수아비가 없으면 상자·의자를 집어 든다
      const prop = this.findProp(tuning.slap.grabReach);
      if (prop) {
        this.heldProp = prop;
        prop.grab(this.d.player.yaw);
        this.positionProp();
        this.d.hands.grab();
        this.d.sfx.grab();
        return;
      }
      this.d.hands.grabMiss();
      this.d.sfx.whoosh(0.15);
      return;
    }
    if (dm.state === 'ragdoll') {
      // 쓰러져 기절한 몸: 멱살을 잡아 축 늘어진 채로 들어 올린다
      this.held = dm;
      dm.grabLimp();
      this.positionHeld();
      this.d.hands.grab();
      this.d.sfx.grab();
      return;
    }
    if (dm.canGrab) {
      this.held = dm;
      dm.grab();
      this.positionHeld();
      this.d.hands.grab();
      this.d.sfx.grab();
    } else {
      // 방금 빠져나간 적은 잠깐 다시 잡히지 않는다
      this.d.hands.shrugged();
      dm.react(0.08, _fwd.clone().negate());
      this.d.sfx.grab();
      this.d.cam.addTrauma(0.15);
    }
  }

  // 잡은 것은 손을 따라 강제로 옮겨지는 물체라 그냥 두면 벽을 뚫고 들어간다.
  // 플레이어 몸 위치에서 손 앞 목표 자리까지 모양을 조금씩 옮기며 벽에 겹친 만큼 수평으로 밀어낸다(벽을 따라 미끄러진다).
  // 밀려난 만큼 플레이어도 뒤로 민다(든 것이 먼저 벽에 닿아 더 못 간다. 당겨 오기만 하면 카메라가 든 것 안에 들어간다)
  private clampToWalls(target: THREE.Vector3, shape: RAPIER.Shape, rot: { x: number; y: number; z: number; w: number }) {
    const pp = this.d.player.position;
    _o.set(pp.x, target.y, pp.z);
    _dv.subVectors(target, _o);
    const steps = Math.max(1, Math.ceil(_dv.length() / 0.15)); // 벽 두께(1m)보다 훨씬 잘게 — 건너뛰지 않게
    _dv.divideScalar(steps);
    for (let i = 0; i < steps; i++) {
      _o.add(_dv);
      this.pushOutOfWalls(_o, shape, rot);
    }
    _dv.subVectors(_o, target).setY(0);
    target.copy(_o);
    // 한 스텝에 최대 15cm씩 밀어 부드럽게
    if (_dv.lengthSq() > 1e-8) this.d.player.pushBack.add(_dv.clampLength(0, 0.15));
  }

  private pushOutOfWalls(pos: THREE.Vector3, shape: RAPIER.Shape, rot: { x: number; y: number; z: number; w: number }) {
    _walls.length = 0;
    this.d.phys.world.intersectionsWithShape(pos, rot, shape, (col) => {
      _walls.push(col);
      return true;
    }, undefined, GROUPS.wallsOnly);
    for (const col of _walls) {
      const c = col.contactShape(shape, pos, rot, 0);
      // 바닥처럼 위아래를 향한 면은 벽이 아니다
      if (!c || c.distance >= 0 || Math.abs(c.normal1.y) > 0.7) continue;
      pos.x -= c.normal1.x * c.distance;
      pos.z -= c.normal1.z * c.distance;
    }
  }

  // 시야 원뿔 안에서 가장 잘 맞는 부서지지 않은 사물
  private findProp(reach: number): Prop | null {
    let best: Prop | null = null;
    let bestScore = -Infinity;
    for (const pr of this.d.props.list) {
      if (pr.broken || pr.held) continue;
      _to.copy(pr.center(_aim[0])).sub(_eye);
      const dist = _to.length();
      if (dist > reach + 0.5) continue;
      const dot = _to.normalize().dot(_fwd);
      if (dot < 0.72) continue;
      const score = dot * 2 - dist * 0.3;
      if (score > bestScore) {
        bestScore = score;
        best = pr;
      }
    }
    return best;
  }

  // 든 사물: 가슴 높이, 크기에 맞춰 몸 앞
  private positionProp() {
    const pr = this.heldProp!;
    const p = this.d.player;
    p.eye(_eye);
    const ff = p.flatForward(new THREE.Vector3());
    const at = _eye.clone().addScaledVector(ff, 0.55 + pr.holdReach).addScaledVector(p.left(new THREE.Vector3()), 0.05);
    at.y -= 0.45;
    const r = pr.body.rotation();
    this.clampToWalls(at, pr.shape, r);
    pr.hold(at, p.yaw);
  }

  private throwProp() {
    const pr = this.heldProp!;
    const s = tuning.slap;
    this.aim();
    const dir = _fwd.clone();
    dir.y = Math.max(dir.y, -0.05) + s.launchLift;
    dir.normalize();
    pr.release(dir.multiplyScalar(lerp(s.launchSpeedMin, s.launchSpeedMax, s.throwStrength) * 0.7));
    this.heldProp = null;
    this.d.hands.throwHeld();
    this.d.sfx.whoosh(0.6);
  }

  // 든 사물을 차지 싸대기로 후려쳐 부순다. 세게 칠수록 조각이 멀리 튄다
  private smashProp(strength: number, launch: boolean) {
    const pr = this.heldProp!;
    this.heldProp = null;
    this.aim();
    const swingDir = _left.clone();
    const dir = swingDir.clone().multiplyScalar(0.6).addScaledVector(_fwd, 0.4).normalize();
    const at = pr.center(new THREE.Vector3());
    pr.shatter(_fwd.clone().addScaledVector(swingDir, 0.5).normalize().multiplyScalar(lerp(6, 26, strength)));
    // 날리지 않는 1단은 히트스톱 없이
    this.d.impact.hit({ strength, point: at, dir, kind: 'slap', quick: !launch, mute: true });
    this.d.impact.hit({ strength, point: at, dir, kind: 'break', quick: !launch });
    this.d.onHit(strength);
    this.d.hands.letGo();
  }

  private positionHeld() {
    const dm = this.held!;
    const p = this.d.player;
    p.eye(_eye);
    const ff = p.flatForward(new THREE.Vector3());
    const collar = _eye.clone().addScaledVector(ff, 0.85 + dm.capR).addScaledVector(p.left(new THREE.Vector3()), 0.05);
    collar.y -= 0.05;
    const center = collar.clone();
    center.y = Math.max(collar.y - dm.collarDrop, dm.centerY);
    this.clampToWalls(center, dm.holdShape, _qId);
    dm.hold(center, p.yaw);
  }

  private escape() {
    const dm = this.held!;
    if (this.charging) this.cancelCharge();
    this.held = null;
    dm.breakFree(this.d.player.flatForward(new THREE.Vector3()));
    this.d.hands.escaped();
    this.d.sfx.grab();
    this.d.cam.addTrauma(0.2);
  }

  private dropHeld() {
    const dm = this.held!;
    this.held = null;
    dm.drop();
    this.d.hands.letGo();
  }

  // ── 차지 싸대기 ──────────────────────────
  private startCharge() {
    this.charging = true;
    this.chargeT = 0;
    this.perfectPlayed = false;
    this.chargeTier = 0;
    this.swingT = -1;
    this.d.hands.chargeStart();
    this.d.sfx.chargeStart();
  }

  private chargeProgress() {
    return Math.min(1, this.chargeT / tuning.slap.fullTime);
  }

  private inPerfect() {
    const s = tuning.slap;
    return this.chargeT >= s.fullTime && this.chargeT <= s.fullTime + s.perfectWindow;
  }

  private updateCharge() {
    const s = tuning.slap;
    const c = this.chargeProgress();
    this.d.hands.chargeLevel(c);
    this.d.sfx.chargeUpdate(c);
    this.d.post.charge = c;
    this.d.cam.chargeNarrow = c;

    // 단계가 오를 때마다 고무가 팽팽해지는 '팅'
    const tier = this.chargeT >= s.fullTime ? 2 : this.chargeT >= s.level1Time ? 1 : 0;
    if (tier > this.chargeTier) {
      this.chargeTier = tier;
      this.d.sfx.chargeTier(tier);
    }

    if (this.inPerfect() && !this.perfectPlayed) {
      this.perfectPlayed = true;
      this.d.sfx.ding();
      this.d.hands.flash();
    }

    this.ringEl.classList.add('on');
    this.ringArc.style.strokeDashoffset = `${RING * (1 - c)}`;
    const cl = this.ringEl.classList;
    cl.toggle('lv2', this.chargeT >= s.level1Time);
    cl.toggle('perfect', this.inPerfect());
    cl.toggle('full', this.chargeT > s.fullTime + s.perfectWindow);
  }

  private endChargeUi() {
    this.charging = false;
    this.ringEl.classList.remove('on', 'lv2', 'full', 'perfect');
    this.d.sfx.chargeStop();
    this.d.post.charge = 0;
    this.d.cam.chargeNarrow = 0;
  }

  private cancelCharge() {
    this.endChargeUi();
    this.d.hands.chargeCancel();
  }

  private releaseCharge() {
    const s = tuning.slap;
    const t = this.chargeT;
    const perfect = this.inPerfect();
    const level = t < s.level1Time ? 1 : 2;
    const strength = perfect ? s.perfectStrength : level === 1 ? s.level1Strength : s.level2Strength;
    this.endChargeUi();
    this.d.hands.chargeRelease(RELEASE_DUR, RELEASE_HIT / RELEASE_DUR);
    this.d.sfx.whoosh(strength);
    // 판정은 손이 얼굴에 닿는 순간에 한다
    this.pending = { strength, launch: level === 2 || perfect, full: t >= s.fullTime, t: 0 };
  }

  private applyRelease() {
    const { strength, launch, full } = this.pending!;
    this.pending = null;
    const s = tuning.slap;
    if (this.heldProp) {
      this.smashProp(strength, launch);
      return;
    }
    const dm = this.held;
    if (!dm) return;
    this.aim();
    const swingDir = _left.clone();
    // 쥬스 버프 + 풀차지: 필살 한 방
    if (launch && full && this.d.superReady()) {
      const at = this.strike(dm, 1, 1);
      dm.react(1, swingDir);
      this.d.onHit(1);
      this.d.onSuper(dm, at.point, _fwd.clone());
      this.held = null;
      this.d.hands.letGo();
      return;
    }
    const at = this.strike(dm, strength, 1);
    dm.react(strength, swingDir);
    // 히트스톱은 날려 보낼 때(2단·풀차지)만. 잡은 채 살살 때리는 1단은 없이
    this.d.impact.hit({ strength, point: at.point, dir: swingDir.clone().multiplyScalar(0.6).addScaledVector(_fwd, 0.4).normalize(), kind: 'slap', gore: at.head, mouth: at.mouth, bruise: at.bruise, source: 1 << dm.id, dust: !at.head, quick: !launch });
    this.d.onHit(strength);

    if (!launch) {
      if (dm.hurt(tuning.goblin.dmgHeld, _fwd) && !dm.isHeld) {
        // 잡은 채 때려 쓰러뜨림: 손에서 놓친다
        this.held = null;
        this.d.hands.letGo();
        return;
      }
      // 축 늘어진 몸은 맞은 부위가 휙 꺾여 출렁인다
      if (dm.state === 'carried') dm.hitPart(at.part, swingDir.clone().multiplyScalar(25 + strength * 45).addScaledVector(_fwd, 8), 0);
      dm.heldHit(); // 1단은 계속 잡고 있다. 맞을수록 덜 버둥대고 오래 잡혀 있다
      return;
    }

    dm.hurt(full ? tuning.goblin.dmgFull : tuning.goblin.dmgCharge);
    const dir = _fwd.clone();
    dir.y = Math.max(dir.y, -0.05) + s.launchLift;
    dir.normalize();
    const speed = lerp(s.launchSpeedMin, s.launchSpeedMax, strength);
    dm.launch(dir.multiplyScalar(speed).addScaledVector(swingDir, speed * 0.08));
    this.d.sfx.fly(strength);
    this.held = null;
    this.d.hands.letGo();
  }

  /** 쓰러짐: 차지를 멈추고 들고 있던 것을 놓는다 */
  abort() {
    if (this.charging) this.cancelCharge();
    this.pending = null;
    this.queued = false;
    if (this.held) this.dropHeld();
    if (this.heldProp) {
      this.heldProp.release();
      this.heldProp = null;
      this.d.hands.letGo();
    }
  }

  reset() {
    if (this.charging) this.endChargeUi();
    this.held = null;
    this.heldProp = null;
    this.swingT = -1;
    this.queued = false;
    this.pending = null;
  }
}
