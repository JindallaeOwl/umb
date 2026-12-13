import * as THREE from 'three';
import type { Loop } from '../core/loop';
import type { Graphics } from '../render/renderer';
import type { CameraFX } from './shake';
import type { Particles } from './particles';
import type { Sfx } from './audio';
import type { Hands } from '../player/hands';
import type { Props } from '../world/props';
import type { Dummy } from '../enemy/dummy';
import type { Clouds, Sun } from '../world/sun';
import { SunBlast } from './sunBlast';
import { waveMat } from './waveMat';
import { puffyStar } from '../render/shapes';
import { tuning } from '../debug/tuning';
import { rand } from '../core/pool';

// 갤릭서 쥬스 필살 한 방
// 1) 버프: 오른손 장갑이 금빛으로 맥박 치며 스파크가 튀고, 화면 가장자리에 붉은·금빛 기운, 낮은 심장 박동
// 2) 잡고 풀차지로 치면: 정적 + 긴 히트스톱 동안 흑백 반전 컷 여러 장 → 풀리는 순간 콰앙(FOV·흔들림·충격파·집중선)
//    + 하얀 입체 충격파 고리 2개(맞은 자리·바닥) + 반경 안 사물 박살·인형 밀어냄
// 3) 맞은 인형은 조준점 쪽으로 중력 없이 일직선 초고속(벽은 무조건 뚫음) + 연속 소닉붐 고리 + 하얀 리본 꼬리
//    → 끝까지 실제로 일직선으로 날아가다(구름이 있으면 뻥 뚫고) 멀리서 반짝 별이 된다 → 제자리에 뿅
// 연출 수치는 디버그 패널 super

export interface SuperDeps {
  loop: Loop;
  gfx: Graphics;
  cam: CameraFX;
  particles: Particles;
  sfx: Sfx;
  hands: Hands;
  props: Props;
  dummies: Dummy[];
  clouds: Clouds;
  sun: Sun;
}

const _v = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _f = new THREE.Vector3();
const _s = new THREE.Vector2();

interface Ring {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  t: number;
  life: number;
  size: number;
  from: number; // 시작 크기 비율
  alpha: number;
  vel: THREE.Vector3; // 연속 소닉붐 고리는 뒤로 밀려난다
}
interface Spark {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  t: number;
  life: number;
}
// 하얀 리본 꼬리: 지나간 자리를 점으로 기억하고, 매 프레임 카메라를 향한 띠로 다시 만든다(오래된 점일수록 가늘어짐)
const RIB_N = 64;
class Ribbon {
  pts: THREE.Vector3[] = [];
  born: number[] = [];
  head = 0; // 다음에 쓸 자리
  count = 0;
  owner: Dummy | null = null; // 꼬리를 그리는 인형
  fill: THREE.Mesh;
  private pos: Float32Array;
  constructor(scene: THREE.Scene, fillMat: THREE.Material) {
    for (let i = 0; i < RIB_N; i++) (this.pts.push(new THREE.Vector3()), this.born.push(-1e9));
    const idx: number[] = [];
    for (let i = 0; i < RIB_N - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(RIB_N * 2 * 3);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(idx);
    this.fill = new THREE.Mesh(g, fillMat);
    this.fill.frustumCulled = false;
    this.fill.visible = false;
    this.fill.renderOrder = 4;
    scene.add(this.fill);
  }
  get free() {
    return this.owner === null && !this.fill.visible;
  }
  start(owner: Dummy) {
    this.owner = owner;
    this.count = 0;
    this.head = 0;
  }
  push(p: THREE.Vector3, now: number) {
    this.pts[this.head].copy(p);
    this.born[this.head] = now;
    this.head = (this.head + 1) % RIB_N;
    this.count = Math.min(RIB_N, this.count + 1);
  }
  // 새 점부터 오래된 점 순서로 띠를 만든다. 다 사라졌으면 false
  build(now: number, eye: THREE.Vector3, life: number, width: number) {
    let alive = 0;
    for (let k = 0; k < RIB_N; k++) {
      const i = (this.head - 1 - k + RIB_N * 2) % RIB_N;
      let w = 0;
      if (k < this.count) {
        const age = (now - this.born[i]) / life;
        if (age < 1) {
          // 머리 쪽은 뿅 굵게 시작, 꼬리로 갈수록·시간 지날수록 가늘게
          w = width * (1 - age) ** 0.8 * Math.min(1, 0.35 + k * 0.4);
          alive++;
        }
      }
      // 진행 방향(이웃 점 차이)과 카메라 쪽 방향에 수직인 옆 방향
      const p = this.pts[i];
      // 카메라 코앞(손에서 막 출발한 자리)은 0까지 가늘게: 안 그러면 띠가 화면을 크게 가르며 튀었음
      const d = p.distanceTo(eye);
      w *= THREE.MathUtils.smoothstep(d, 3, 8);
      const nk = Math.min(this.count - 1, k + 1), pk = Math.max(0, k - 1);
      const a = this.pts[(this.head - 1 - pk + RIB_N * 2) % RIB_N];
      const b = this.pts[(this.head - 1 - nk + RIB_N * 2) % RIB_N];
      _t.subVectors(a, b);
      if (_t.lengthSq() < 1e-8) _t.set(0, 1, 0);
      _e.subVectors(eye, p);
      _sd.crossVectors(_t, _e);
      if (_sd.lengthSq() < 1e-8) _sd.set(1, 0, 0);
      _sd.normalize();
      const arr = this.pos, o = k * 6, h = w * 0.5;
      arr[o] = p.x + _sd.x * h;
      arr[o + 1] = p.y + _sd.y * h;
      arr[o + 2] = p.z + _sd.z * h;
      arr[o + 3] = p.x - _sd.x * h;
      arr[o + 4] = p.y - _sd.y * h;
      arr[o + 5] = p.z - _sd.z * h;
    }
    const on = alive > 1;
    this.fill.visible = on;
    if (on) (this.fill.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    return on;
  }
  hide() {
    this.owner = null;
    this.count = 0;
    this.fill.visible = false;
  }
}
const _t = new THREE.Vector3();
const _e = new THREE.Vector3();
const _sd = new THREE.Vector3();

interface Twinkle {
  mesh: THREE.Mesh;
  t: number;
  size: number;
}

export class SuperPunch {
  charged = false;
  private aura = 0;
  private t = 0;
  private beatT = 0;
  private boomIn = -1;
  private boomAt = new THREE.Vector3();
  private boomDir = new THREE.Vector3();
  private boomTarget: Dummy | null = null;
  private rings: Ring[] = []; // 맞은 순간의 큰 도넛 고리
  private sonics: Ring[] = []; // 날아가는 동안 연속 소닉붐 고리
  private cones: Ring[] = []; // 맞은 순간 때린 방향으로 뻗는 바람 압력 원뿔
  private sonicState = new Map<Dummy, { n: number; t: number }>();
  private sparks: Spark[] = [];
  private sparkT = 0;
  private holed = new Map<Dummy, number[]>(); // 날아가며 이미 뚫은 구름
  private sunBound = new Set<Dummy>(); // 태양으로 날아가는 중
  private blast: SunBlast;
  private twinkles: Twinkle[] = [];
  private ribbons: Ribbon[] = [];
  private now = 0;

  constructor(
    scene: THREE.Scene,
    handScene: THREE.Scene,
    private d: SuperDeps,
  ) {
    // 충격파: 입체 도넛 고리(큰 것), 얇은 소닉붐 고리(연속), 바람 압력 원뿔. 전부 하얀 반투명, 깊이는 안 씀
    const mk = (geo: THREE.BufferGeometry, cone: boolean, list: Ring[], n: number) => {
      for (let i = 0; i < n; i++) {
        const mat = waveMat(cone);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.visible = false;
        mesh.renderOrder = 5;
        mesh.frustumCulled = false;
        scene.add(mesh);
        list.push({ mesh, mat, t: 1, life: 1, size: 1, from: 0, alpha: 1, vel: new THREE.Vector3() });
      }
    };
    mk(new THREE.TorusGeometry(1, 0.075, 14, 72), false, this.rings, 3);
    mk(new THREE.TorusGeometry(1, 0.035, 8, 56), false, this.sonics, 10);
    // 원뿔: 꼭짓점이 원점, +Z로 길이 1·끝 반지름 1로 벌어짐
    const cg = new THREE.ConeGeometry(1, 1, 40, 1, true);
    cg.translate(0, -0.5, 0).rotateX(Math.PI).rotateX(Math.PI / 2);
    mk(cg, true, this.cones, 1);
    // 장갑 스파크: 손 장면에 짧은 금빛 줄 여러 개
    const sg = new THREE.BoxGeometry(0.006, 0.006, 0.05);
    const sm = new THREE.MeshBasicMaterial({ color: 0xffe36b, fog: false });
    for (let i = 0; i < 28; i++) {
      const mesh = new THREE.Mesh(sg, sm);
      mesh.visible = false;
      handScene.add(mesh);
      this.sparks.push({ mesh, vel: new THREE.Vector3(), t: 1, life: 1 });
    }
    // 하얀 리본 꼬리(외곽선 없음, 사용자 지시)
    const fillMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthWrite: false, fog: false });
    for (let i = 0; i < 4; i++) this.ribbons.push(new Ribbon(scene, fillMat));
    this.blast = new SunBlast(scene);
    // 반짝 별(하늘 멀리)
    const star = puffyStar(1);
    star.center();
    const stm = new THREE.MeshBasicMaterial({ color: 0xfff6c8, fog: false });
    for (let i = 0; i < 3; i++) {
      const mesh = new THREE.Mesh(star, stm);
      mesh.visible = false;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.twinkles.push({ mesh, t: 1, size: 1 });
    }
  }

  // 쥬스를 마셨다(지금은 디버그 키·패널 버튼)
  drink() {
    if (this.charged) return;
    this.charged = true;
    this.beatT = 0;
    this.d.sfx.pop(undefined, 0.7, 0.6);
    this.d.cam.addTrauma(0.15);
    this.d.hands.flash();
  }

  // 필살 한 방: 맞힌 순간 부른다(인형은 아직 손에). 날리기는 여기서 한다
  strike(target: Dummy, point: THREE.Vector3, dir: THREE.Vector3) {
    const S = tuning.super;
    this.charged = false;
    const { loop, gfx, sfx } = this.d;
    loop.hitstop(S.freeze);
    // 멈춘 동안 흑백 반전 컷 → 그대로 → 반전 컷(빨강) → 그대로
    gfx.post.flashSeq([
      [S.freeze * 0.32, 1],
      [S.freeze * 0.16, 0],
      [S.freeze * 0.26, 2],
      [S.freeze * 0.12, 0],
    ]);
    sfx.slap(1, point); // 맞는 '착' 한 번, 그 뒤는 정적
    this.boomIn = S.freeze;
    this.boomAt.copy(point);
    this.boomTarget = target;
    // 조준점 쪽으로 일직선(바닥은 통과하니 아래로는 안 보낸다)
    _v.copy(dir);
    _v.y = Math.max(_v.y, 0.02);
    _v.normalize();
    // 날아가는 직선이 태양 구에 실제로 닿을 때만 태양행(조준 보정 없음 — 겉면을 쏘면 겉면에 맞는다, 사용자 지시)
    _a.subVectors(this.d.sun.center, target.center);
    const along = _a.dot(_v);
    if (along > 0 && _a.lengthSq() - along * along < this.d.sun.radius ** 2) this.sunBound.add(target);
    else this.sunBound.delete(target);
    this.boomDir.copy(_v);
    _v.multiplyScalar(S.speed);
    this.sonicState.set(target, { n: 0, t: 0 });
    target.launchSuper(_v);
    const rib = this.ribbons.find((r) => r.free) ?? this.ribbons[0];
    rib.start(target);
  }

  // 멈춤이 풀리는 순간의 콰앙
  private boom() {
    const S = tuning.super;
    const { gfx, cam, sfx, particles } = this.d;
    const p = this.boomAt, dir = this.boomDir;
    cam.addTrauma(1);
    cam.kick(tuning.fx.fovKickMax * S.fovMul);
    if (gfx.toScreen(p, _s)) gfx.post.shock(_s, 2.2);
    gfx.post.speedLines(1);
    sfx.superBoom(p);
    // 바람 압력 원뿔: 맞은 자리에서 때린 방향으로 거대하게 뻗어 나감
    this.spawn(this.cones, p, dir, 1, 0.55, 0, 0.75);
    // 도넛 고리: 날아가는 방향에 수직으로 거대하게 퍼짐, 하나 더 크게 늦게 + 바닥에 납작하게
    this.spawn(this.rings, p, dir, S.ringSize, 0.45, 0, 0.95);
    this.spawn(this.rings, p, dir, S.ringSize * 1.6, 0.65, 0, 0.6);
    this.spawn(this.rings, _a.set(p.x, 0.06, p.z), _up, S.ringSize * 1.3, 0.55, 0, 0.7);
    particles.smokeRing(_a.set(p.x, 0.1, p.z), 22, 12);
    particles.burst('smoke', p, dir.clone().negate(), 10, [3, 8], 0.9, [0.35, 0.6], [1, 1.8]);
    particles.burst('star', p, _up, 10, [4, 9], 1, [0.4, 0.7], [1.2, 2]);
    // 반경 안 휩쓸기
    const R = S.blastRadius;
    for (const pr of this.d.props.list) {
      if (pr.broken || pr.held) continue;
      pr.center(_a);
      _b.subVectors(_a, p);
      const dist = _b.length();
      if (dist > R) continue;
      const k = 1 - dist / R;
      _b.y = Math.max(_b.y, 0) + 0.4;
      _b.normalize().multiplyScalar(10 + 18 * k);
      pr.shatter(_b);
    }
    for (const o of this.d.dummies) {
      if (o === this.boomTarget) continue;
      const c = o.center;
      _b.subVectors(c, p);
      const dist = _b.length();
      if (dist > R) continue;
      const k = 1 - dist / R;
      _b.y = 0;
      if (_b.lengthSq() < 1e-4) _b.set(rand(-1, 1), 0, rand(-1, 1));
      _b.normalize();
      if (o.standing) {
        o.react(0.6 + k * 0.4, _b);
        o.launch(_b.multiplyScalar((8 + 14 * k) / o.type.launchMul).add(_a.set(0, 3 + 3 * k, 0)));
      }
    }
    this.boomTarget = null;
  }

  private spawn(list: Ring[], at: THREE.Vector3, normal: THREE.Vector3, size: number, life: number, from: number, alpha: number) {
    const r = list.find((x) => x.t >= x.life) ?? list[0];
    r.mesh.position.copy(at);
    r.mesh.quaternion.setFromUnitVectors(_b.set(0, 0, 1), _a.copy(normal).normalize());
    r.t = 0;
    r.life = life;
    r.size = size;
    r.from = from;
    r.alpha = alpha;
    r.vel.set(0, 0, 0);
    r.mesh.visible = true;
    return r;
  }

  // 초고속 비행 중(물리 스텝마다): 몸 뒤쪽에서 하얀 리본을 찍고, 처음 몇 번은 소닉붐 고리를 연달아 터뜨린다
  trail(dm: Dummy) {
    const S = tuning.super;
    const v = dm.capsule.linvel();
    _v.set(v.x, v.y, v.z);
    if (_v.lengthSq() < 1) return;
    _v.normalize();
    const rib = this.ribbons.find((r) => r.owner === dm);
    // 머리부터 날아가므로 몸 뒤(발쪽)에서 시작해야 몸을 가리지 않는다
    if (rib) rib.push(_f.copy(dm.center).addScaledVector(_v, -0.9), this.now);
    // 구름에 닿으면 지나가는 길 둘레로 동그랗게 뻥(구름 셰이더가 잘라냄) + 입구에 고리·펑
    const ci = this.d.clouds.hitAt(dm.center);
    if (ci >= 0) {
      let done = this.holed.get(dm);
      if (!done) this.holed.set(dm, (done = []));
      if (!done.includes(ci)) {
        done.push(ci);
        this.d.clouds.punch(ci, dm.center, _v, S.cloudHole, S.cloudHoleTime);
        this.spawn(this.sonics, dm.center, _v, S.cloudHole * 1.9, 0.5, 0.5, 0.9);
        this.d.sfx.airPop(dm.center);
      }
    }
    // 태양에 닿으면 쾅
    if (this.sunBound.has(dm) && dm.center.distanceTo(this.d.sun.center) < this.d.sun.radius + 1.5) {
      this.sunHit(dm);
      return;
    }
    const st = this.sonicState.get(dm);
    if (!st) return;
    st.t -= 1 / 60;
    if (st.t > 0) return;
    st.t += S.sonicGap;
    // 몸 둘레에 얇은 고리: 제자리에 남고(인형은 앞서 나가니 뒤로 밀리는 것처럼 보임) 조금 더 뒤로 밀리며 커진다
    const r = this.spawn(this.sonics, _f.copy(dm.center).addScaledVector(_v, 0.4), _v, S.sonicSize * (1 + st.n * 0.12), 0.34, 0.3, 0.9);
    r.vel.copy(_v).multiplyScalar(-6);
    if (++st.n >= S.sonicCount) this.sonicState.delete(dm);
  }

  // 별이 될 때인가: 인형은 끝까지 실제로 날아간다(방 밖에서 바로 숨기면 0.2초만 보이고 사라졌음)
  // 구름 속이면 빠져나온 뒤에(별이 가려지지 않게, 1.5초까지만 미룸). 카메라 먼 평면(200m) 전에는 반드시
  done(dm: Dummy) {
    const S = tuning.super;
    if (dm.gone) return false; // 태양에 부딪혀 이미 사라짐
    if (this.sunBound.has(dm)) return dm.superT > 4; // 태양까지는 끝까지 간다(안전장치만)
    if (dm.center.length() > 175) return true;
    if (dm.superT < S.flyTime) return false;
    return !(dm.superT < S.flyTime + 1.5 && this.d.clouds.hitAt(dm.center) >= 0);
  }

  // 태양에 '퐁당': 물방울 리플 + 태양색 방울 왕관 + '퐁', 인형은 빠져 사라짐 → 정적 0.3초 → 핵폭발(sunBoom)
  private sunPending = -1;
  private sunAt = new THREE.Vector3();
  private sunIn = new THREE.Vector3();
  private sunHit(dm: Dummy) {
    const sun = this.d.sun;
    this.sunAt.subVectors(dm.center, sun.center).setLength(sun.radius).add(sun.center);
    const v = dm.capsule.linvel();
    this.sunIn.set(v.x, v.y, v.z).normalize(); // 날아온 방향 → 분출이 그쪽으로 기운다
    sun.splash(this.sunAt);
    this.blast.crown(sun.center, this.sunAt, sun.radius);
    this.d.sfx.pop(this.sunAt, 0.55, 0.9);
    const rib = this.ribbons.find((r) => r.owner === dm);
    if (rib) rib.owner = null;
    this.holed.delete(dm);
    this.sonicState.delete(dm);
    this.sunBound.delete(dm);
    dm.vanish(tuning.super.respawn);
    this.sunPending = tuning.super.sunPause;
  }

  // 정적이 끝나면: 아야 + 분출·버섯구름·충격파 고리 + 콰앙(화면 섬광은 사용자가 뺌)
  private sunBoom() {
    const S = tuning.super;
    const sun = this.d.sun;
    sun.hit();
    this.blast.fire(sun.center, this.sunAt, sun.radius, this.sunIn, S.sunBlast, S.sunLean);
    this.d.sfx.superBoom(this.sunAt);
    this.d.cam.addTrauma(0.35);
  }

  // 반짝 별이 되어 사라짐 → respawn초 뒤 제자리에 뿅
  vanish(dm: Dummy) {
    this.twinkle(dm.center);
    const rib = this.ribbons.find((r) => r.owner === dm);
    if (rib) rib.owner = null; // 남은 꼬리는 저절로 가늘어지며 사라짐
    this.holed.delete(dm);
    this.sonicState.delete(dm);
    dm.vanish(tuning.super.respawn);
  }

  update(realDt: number, simDt: number, camera: THREE.Camera) {
    const S = tuning.super;
    this.t += realDt;
    this.now += simDt;
    this.blast.update(simDt);
    if (this.sunPending >= 0) {
      this.sunPending -= realDt;
      if (this.sunPending < 0 && tuning.super.sunExplode) this.sunBoom();
    }
    const { gfx, hands, sfx } = this.d;

    if (this.boomIn >= 0) {
      this.boomIn -= realDt;
      if (this.boomIn < 0) this.boom();
    }

    // 버프 표시: 기운(화면 가장자리), 장갑 금빛 맥박, 스파크, 심장 박동
    this.aura += ((this.charged ? 1 : 0) - this.aura) * (1 - Math.exp(-realDt * 6));
    gfx.post.aura = this.aura * S.aura;
    hands.superGlow = this.aura;
    if (this.charged) {
      this.beatT -= realDt;
      if (this.beatT <= 0) {
        this.beatT = 0.85;
        sfx.heartbeat();
        gfx.post.auraBeat = 1;
      }
      this.sparkT -= realDt;
      while (this.sparkT <= 0) {
        this.sparkT += 1 / 30;
        this.spark();
      }
    }
    for (const s of this.sparks) {
      if (s.t >= s.life) continue;
      s.t += realDt;
      if (s.t >= s.life) {
        s.mesh.visible = false;
        continue;
      }
      s.mesh.position.addScaledVector(s.vel, realDt);
      s.mesh.scale.set(1, 1, 1 - s.t / s.life);
    }

    // 고리·원뿔: 빠르게 커지며 옅어진다
    for (const list of [this.rings, this.sonics]) {
      for (const r of list) {
        if (!this.age(r, realDt)) continue;
        const k = r.t / r.life;
        r.mesh.scale.setScalar(Math.max(0.01, r.size * (r.from + (1 - r.from) * (1 - (1 - k) ** 3))));
        r.mesh.position.addScaledVector(r.vel, realDt);
      }
    }
    for (const r of this.cones) {
      if (!this.age(r, realDt)) continue;
      const k = r.t / r.life;
      const e = 1 - (1 - k) ** 3;
      r.mesh.scale.set(S.coneRadius * (0.3 + 0.7 * e), S.coneRadius * (0.3 + 0.7 * e), Math.max(0.01, S.coneLength * e));
    }

    // 리본: 주인이 없어지거나(래그돌·리셋) 점이 다 사라지면 반납
    for (const r of this.ribbons) {
      if (r.owner === null && !r.fill.visible) continue;
      if (r.owner && !r.owner.superFly) r.owner = null;
      // 멀리 갈수록 굵게(하늘로 올라간 꼬리가 실처럼 보이지 않게)
      const far = THREE.MathUtils.clamp(r.pts[(r.head - 1 + RIB_N) % RIB_N].distanceTo(camera.position) / 40, 1, 3);
      if (!r.build(this.now, camera.position, S.trailLife, S.trailWidth * far) && r.owner === null) r.hide();
    }

    for (const tw of this.twinkles) {
      if (tw.t >= 1) continue;
      tw.t += realDt / 0.75;
      if (tw.t >= 1) {
        tw.mesh.visible = false;
        continue;
      }
      const k = tw.t;
      // 뿅 커졌다 작아지며 빙글
      const sc = k < 0.25 ? (k / 0.25) * 1.35 : k < 0.4 ? 1.35 - ((k - 0.25) / 0.15) * 0.35 : 1 - ((k - 0.4) / 0.6) ** 2;
      tw.mesh.scale.setScalar(Math.max(0.001, sc * tw.size));
      tw.mesh.lookAt(camera.position);
      tw.mesh.rotateZ(k * 4);
    }
  }

  // 수명을 늘리고 불투명도를 맞춘다. 끝났으면 숨기고 false
  private age(r: Ring, dt: number) {
    if (r.t >= r.life) return false;
    r.t += dt;
    if (r.t >= r.life) {
      r.mesh.visible = false;
      return false;
    }
    r.mat.uniforms.uOpacity.value = (1 - r.t / r.life) ** 1.5 * r.alpha;
    return true;
  }

  private spark() {
    const s = this.sparks.find((x) => x.t >= x.life);
    if (!s) return;
    this.d.hands.gloveWorld(s.mesh.position);
    s.mesh.position.add(_a.set(rand(-0.05, 0.05), rand(-0.04, 0.06), rand(-0.05, 0.03)));
    s.vel.set(rand(-1, 1), rand(-0.3, 1.2), rand(-0.6, 0.6)).normalize().multiplyScalar(rand(0.25, 0.6));
    s.mesh.lookAt(_b.copy(s.mesh.position).add(s.vel));
    s.t = 0;
    s.life = rand(0.12, 0.25);
    s.mesh.visible = true;
  }

  private twinkle(at: THREE.Vector3) {
    const tw = this.twinkles.find((x) => x.t >= 1) ?? this.twinkles[0];
    tw.mesh.position.copy(at);
    tw.t = 0;
    tw.size = tuning.super.starSize;
    tw.mesh.visible = true;
    this.d.sfx.twinkle();
  }

  reset() {
    this.charged = false;
    this.boomIn = -1;
    this.holed.clear();
    this.sunBound.clear();
    this.blast.reset();
    this.sunPending = -1;
    for (const r of this.ribbons) r.hide();
    this.d.clouds.clearHoles();
    for (const r of [...this.rings, ...this.sonics, ...this.cones]) ((r.t = r.life), (r.mesh.visible = false));
    this.sonicState.clear();
    for (const tw of this.twinkles) ((tw.t = 1), (tw.mesh.visible = false));
  }
}
