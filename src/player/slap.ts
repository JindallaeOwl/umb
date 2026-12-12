import * as THREE from 'three';
import type { Input } from '../core/input';
import type { Player } from './controller';
import type { Hands } from './hands';
import { HEAD_PART, type Dummy } from '../enemy/dummy';
import type { Props } from '../world/props';
import type { Impact } from '../fx/impact';
import type { Sfx } from '../fx/audio';
import type { PostFX } from '../render/post';
import type { CameraFX } from '../fx/shake';
import { RAPIER, type Physics } from '../physics/world';
import { tuning } from '../debug/tuning';
import { lerp } from '../core/pool';

const RING = 2 * Math.PI * 30;
const RELEASE_DUR = 0.26; // 차지 싸대기 휘두르기 길이
const RELEASE_HIT = 0.05; // 놓은 뒤 손이 얼굴에 닿기까지

const _eye = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _left = new THREE.Vector3();
const _to = new THREE.Vector3();
const _p = new THREE.Vector3();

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
}

// 오른손 싸대기 / 왼손 잡기 / 차지 싸대기 상태 관리
export class SlapSystem {
  held: Dummy | null = null;
  private swingT = -1;
  private swingHit = true;
  private swingBack = false;
  private sinceSwing = 99;
  private queued = false;
  private charging = false;
  private chargeT = 0;
  private chargeTier = 0;
  private perfectPlayed = false;
  private pending: { strength: number; launch: boolean; t: number } | null = null;
  private ringEl = document.querySelector<SVGSVGElement>('#charge')!;
  private ringArc = document.querySelector<SVGCircleElement>('#charge .ring')!;

  constructor(private d: SlapDeps) {
    this.ringArc.style.strokeDasharray = `${RING}`;
  }

  get isCharging() {
    return this.charging;
  }

  fixedUpdate(dt: number, now: number) {
    const { input } = this.d;
    const s = tuning.slap;
    this.sinceSwing += dt;

    if (this.held && this.held.state !== 'grabbed') this.held = null;
    // 버둥대던 적이 결국 빠져나간다 (차지 싸대기가 날아가는 중이면 그게 먼저)
    if (this.held && this.held.escapeReady && !this.pending) this.escape();
    this.d.hands.struggle = this.held?.struggle ?? 0;

    // 왼손
    if (input.consumePressed('grab') && !this.held) this.tryGrab();
    input.consumeReleased('grab');
    if (this.held && !this.pending && !input.isHeld('grab')) {
      if (this.charging) this.cancelCharge();
      this.throwHeld();
    }

    // 오른손
    if (this.pending) {
      this.pending.t += dt;
      if (this.pending.t >= RELEASE_HIT) this.applyRelease();
    }

    if (input.consumePressed('slap')) {
      if (this.pending) {
        // 차지 싸대기가 나가는 중에는 무시
      } else if (this.held) this.startCharge();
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

  // 시야 원뿔 안에서 가장 잘 맞는 서 있는 허수아비
  private findDummy(reach: number, filter: (d: Dummy) => boolean): Dummy | null {
    let best: Dummy | null = null;
    let bestScore = -Infinity;
    for (const dm of this.d.dummies) {
      if (!filter(dm)) continue;
      for (const pt of [dm.headWorld(_p), dm.center]) {
        _to.copy(pt).sub(_eye);
        const dist = _to.length();
        if (dist > reach + 0.3 * dm.k) continue;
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
    const dm = this.findDummy(s.reach, (x) => x.standing);
    if (dm) {
      const strength = s.quickStrength * (this.swingBack ? 1.1 : 1);
      const at = this.strike(dm, strength, this.swingBack ? -1 : 1);
      dm.react(strength, swingDir);
      dm.addStun(s.stunPerSlap);
      dm.knock(_fwd.clone().setY(0).normalize().multiplyScalar(s.quickKnockback).addScaledVector(swingDir, 1.2));
      this.d.impact.hit({ strength, point: at.point, dir: swingDir.clone().multiplyScalar(0.7).addScaledVector(_fwd, 0.3).normalize(), kind: 'slap', gore: at.head, mouth: at.mouth, dust: !at.head });
      this.d.onHit(strength);
      return;
    }
    // 쓰러진 허수아비나 사물
    const ball = new RAPIER.Ball(0.5);
    const at = _eye.clone().addScaledVector(_fwd, 1.15);
    let done = false;
    this.d.phys.world.intersectionsWithShape(at, { x: 0, y: 0, z: 0, w: 1 }, ball, (col) => {
      const o = this.d.phys.ownerOf(col.handle);
      if (!o) return true;
      const imp = _fwd.clone().addScaledVector(swingDir, 0.6).normalize();
      if (o.kind === 'ragdoll') {
        const dm = this.d.dummies[o.id];
        const pt = col.translation();
        const point = new THREE.Vector3(pt.x, pt.y, pt.z);
        // 쓰러진 몸에도 맞은 자리에 자국
        const hit = dm.locate(_eye, _to.copy(point).sub(_eye).normalize(), 4);
        if (hit) {
          if (tuning.fx.decals) dm.mark(hit, 0.3, this.swingBack ? -1 : 1, this.swingBack ? -1 : 1);
          point.copy(hit.world);
        }
        dm.hitPart(o.part, imp.multiplyScalar(60).setY(25), now);
        this.d.impact.hit({ strength: 0.3, point, dir: imp, kind: 'slap', gore: false, dust: true });
        done = true;
      } else if (o.kind === 'prop') {
        const prop = this.d.props.get(o.id);
        prop.push(imp.multiplyScalar(30).setY(8));
        this.d.impact.hit({ strength: 0.2, point: prop.position, dir: imp, kind: 'slap', gore: false });
        done = true;
      }
      return !done;
    });
    if (done) this.d.onHit(0.25);
  }

  // 시선이 닿은 부위에 자국을 남기고, 맞은 자리를 돌려준다. mirror: 1 = 손바닥, -1 = 손등
  private strike(dm: Dummy, strength: number, mirror: number): { point: THREE.Vector3; head: boolean; mouth?: THREE.Vector3 } {
    const reach = tuning.slap.reach + 1.5;
    let hit = dm.locate(_eye, _fwd, reach);
    if (!hit) {
      // 시선이 몸을 살짝 비껴가면(조준 원뿔 안), 시선에 더 가까운 쪽(머리·몸통)을 향해 다시 찾는다
      const toHead = dm.headWorld(new THREE.Vector3()).sub(_eye).normalize();
      const toBody = dm.center.clone().sub(_eye).normalize();
      const [a, b] = toHead.dot(_fwd) >= toBody.dot(_fwd) ? [toHead, toBody] : [toBody, toHead];
      hit = dm.locate(_eye, a, reach) ?? dm.locate(_eye, b, reach);
    }
    if (!hit) return { point: dm.headWorld(new THREE.Vector3()), head: true, mouth: dm.mouthWorld(new THREE.Vector3()) };
    if (tuning.fx.decals) dm.mark(hit, strength, mirror, mirror);
    const head = hit.part === HEAD_PART;
    return { point: hit.world, head, mouth: head ? dm.mouthWorld(new THREE.Vector3()) : undefined };
  }

  // ── 왼손 잡기 ─────────────────────────────
  private tryGrab() {
    this.aim();
    const dm = this.findDummy(tuning.slap.grabReach, (x) => x.standing);
    if (!dm) {
      this.d.hands.grabMiss();
      this.d.sfx.whoosh(0.15);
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

  private positionHeld() {
    const dm = this.held!;
    const p = this.d.player;
    p.eye(_eye);
    const ff = p.flatForward(new THREE.Vector3());
    const collar = _eye.clone().addScaledVector(ff, 0.9 + 0.25 * dm.k).addScaledVector(p.left(new THREE.Vector3()), 0.05);
    collar.y -= 0.05;
    const center = collar.clone();
    center.y = Math.max(collar.y - 0.65 * dm.k, 0.95 * dm.k);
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

  private throwHeld() {
    const dm = this.held!;
    const s = tuning.slap;
    this.aim();
    const dir = _fwd.clone();
    dir.y = Math.max(dir.y, -0.05) + s.launchLift;
    dir.normalize();
    dm.launch(dir.multiplyScalar(lerp(s.launchSpeedMin, s.launchSpeedMax, s.throwStrength) * 0.75));
    this.d.sfx.fly(0.4);
    this.held = null;
    this.d.hands.throwHeld();
    this.d.sfx.whoosh(0.7);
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
    this.pending = { strength, launch: level === 2 || perfect, t: 0 };
  }

  private applyRelease() {
    const { strength, launch } = this.pending!;
    this.pending = null;
    const s = tuning.slap;
    const dm = this.held;
    if (!dm) return;
    this.aim();
    const swingDir = _left.clone();
    const at = this.strike(dm, strength, 1);
    dm.react(strength, swingDir);
    this.d.impact.hit({ strength, point: at.point, dir: swingDir.clone().multiplyScalar(0.6).addScaledVector(_fwd, 0.4).normalize(), kind: 'slap', gore: at.head, mouth: at.mouth, dust: !at.head });
    this.d.onHit(strength);

    if (!launch) {
      dm.heldHit(); // 1단은 계속 잡고 있다. 맞을수록 덜 버둥대고 오래 잡혀 있다
      return;
    }

    const dir = _fwd.clone();
    dir.y = Math.max(dir.y, -0.05) + s.launchLift;
    dir.normalize();
    const speed = lerp(s.launchSpeedMin, s.launchSpeedMax, strength);
    dm.launch(dir.multiplyScalar(speed).addScaledVector(swingDir, speed * 0.08));
    this.d.sfx.fly(strength);
    this.held = null;
    this.d.hands.letGo();
  }

  reset() {
    if (this.charging) this.endChargeUi();
    this.held = null;
    this.swingT = -1;
    this.queued = false;
    this.pending = null;
  }
}
