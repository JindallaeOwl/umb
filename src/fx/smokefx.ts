import * as THREE from 'three';
import { rand } from '../core/pool';
import type { Loop } from '../core/loop';
import type { Particles, SpawnOpts } from './particles';
import { tuning } from '../debug/tuning';

// 벽꿍 연기 연출 (단계는 참고 자료 기준)
// 1. 압축: 맞은 자리에 밝은 덩어리가 맺힌다. 히트스톱 동안 그대로 멈춰 있다
// 2. 방사: 히트스톱이 풀리는 순간 벽면을 따라 사방으로 팡. 몇 프레임 만에 최대 크기의 70~80%까지
// 3. 소용돌이: 급제동하며 덩어리로 쪼개지고, 방 안쪽으로 말려 나온다(크기 차이로 리듬)
// 4. 소멸: 제자리에서 구멍이 숭숭 뚫리며 오므라들어 사라진다(침식 디졸브)

type EvKind = 'ring' | 'donut' | 'jet' | 'punch';

interface Ev {
  on: boolean;
  kind: EvKind;
  at: THREE.Vector3;
  n: THREE.Vector3; // 방 쪽을 보는 벽 법선
  dir: THREE.Vector3; // 날아가던 방향
  m: number; // 0~1 크기 단계
  k: number; // 관통 연기 전체 배율(구멍이 작은 나무 벽은 작게)
  frames: number; // 최소 이만큼 화면에 그린 뒤에 터진다(압축이 보이게)
  delay: number; // 히트스톱이 풀린 뒤 추가로 기다릴 시뮬레이션 시간
}

const PUFF_R = 0.22; // 크기 1일 때 연기 덩어리 반지름(대략)

const _t1 = new THREE.Vector3();
const _t2 = new THREE.Vector3();
const _d = new THREE.Vector3();
const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _x = new THREE.Vector3(1, 0, 0);

export class SmokeFx {
  private q: Ev[] = [];
  private opts: SpawnOpts = {};
  private lastAt = new THREE.Vector3(1e9, 0, 0);
  private lastT = -1e9;
  /** 연기가 뻥 뚫리는 순간(소리용) */
  onPunch?: (at: THREE.Vector3, k: number) => void;

  constructor(
    private p: Particles,
    private loop: Loop,
  ) {
    for (let i = 0; i < 8; i++) {
      this.q.push({ on: false, kind: 'ring', at: new THREE.Vector3(), n: new THREE.Vector3(), dir: new THREE.Vector3(), m: 0, k: 1, frames: 0, delay: 0 });
    }
  }

  // 벽꿍 중: 표면만 깨질 때. m = 0(깨지기 시작) ~ 1(뚫기 직전)
  wallSlam(at: THREE.Vector3, n: THREE.Vector3, m: number) {
    if (this.repeated(at)) return;
    // 세기 곡선: 약하게 던진 건 작게, 뚫기 직전에만 관통에 가깝게 커진다(센 것과 차이가 나게)
    m = Math.pow(m, tuning.smoke.slamCurve);
    this.compress(at, n, (0.5 + m * 0.5) * (0.6 + 0.4 * m));
    this.push('ring', at, n, n, m, 0);
  }

  // 벽꿍 강: 뚫고 나감. 앞면엔 도넛, 벽 너머엔 원뿔 제트
  breach(at: THREE.Vector3, n: THREE.Vector3, dir: THREE.Vector3, wallThickness: number, k = 1) {
    if (this.repeated(at)) return;
    this.compress(at, n, k);
    this.push('donut', at, n, dir, 1, 0, k);
    _p.copy(at).addScaledVector(n, -wallThickness);
    this.push('jet', _p, n, dir, 1, 0.02, k);
    // 지나간 궤적이 한 박자 늦게 뻥 뚫린다(연기에 가려진 구멍이 드러나게)
    if (tuning.smoke.punchRadius > 0) this.push('punch', at, n, dir, 1, tuning.smoke.punchDelay, k);
  }

  // 한 번 꽂힐 때 이웃 패널에 연달아 닿아 두 번 터지는 것을 막는다(두 번째가 첫 연기를 풀에서 밀어냄)
  private repeated(at: THREE.Vector3) {
    const now = performance.now();
    const rep = now - this.lastT < 300 && at.distanceTo(this.lastAt) < 2.5;
    if (!rep) {
      this.lastT = now;
      this.lastAt.copy(at);
    }
    return rep;
  }

  update(simDt: number) {
    for (const e of this.q) {
      if (!e.on) continue;
      if (e.frames > 0) e.frames--;
      if (e.frames > 0 || this.loop.frozen) continue;
      e.delay -= simDt;
      if (e.delay > 0) continue;
      e.on = false;
      if (e.kind === 'jet') this.jet(e);
      else if (e.kind === 'punch') this.punch(e);
      else this.ring(e, e.kind === 'donut');
    }
  }

  clear() {
    for (const e of this.q) e.on = false;
  }

  private push(kind: EvKind, at: THREE.Vector3, n: THREE.Vector3, dir: THREE.Vector3, m: number, delay: number, k = 1) {
    const e = this.q.find((x) => !x.on) ?? this.q[0];
    e.on = true;
    e.kind = kind;
    e.at.copy(at);
    e.n.copy(n);
    e.dir.copy(dir).normalize();
    e.m = m;
    e.k = k;
    e.frames = 2;
    e.delay = delay;
  }

  // 1단계: 밝게 맺힌 압축 덩어리. 히트스톱이 풀리면 순식간에 깎여 사라진다
  private compress(at: THREE.Vector3, n: THREE.Vector3, m: number) {
    const S = tuning.smoke;
    if (S.compress <= 0) return;
    const o = this.opts;
    o.pop = 0; // 처음부터 다 부푼 크기로 맺힌다(히트스톱 중엔 시간이 안 흐름)
    o.drag = 30;
    o.curlAxis = undefined;
    o.bright = S.compressBright;
    _p.copy(at).addScaledVector(n, 0.25);
    _v.set(0, 0, 0);
    this.p.smoke(_p, _v, 0.12, (1.2 + m * 1.1) * S.compress, o);
    for (let i = 0; i < 3; i++) {
      _d.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(0.18 * m);
      _d.add(_p);
      this.p.smoke(_d, _v, rand(0.08, 0.12), (0.4 + m * 0.4) * S.compress, o);
    }
  }

  // 벽면 위의 두 축
  private basis(n: THREE.Vector3) {
    _t1.crossVectors(Math.abs(n.y) > 0.9 ? _x : _up, n).normalize();
    _t2.crossVectors(n, _t1).normalize();
  }

  // 2~4단계: 벽면을 따라 퍼지는 고리. donut이면 방 쪽으로 꺾인 부채꼴(관통 앞면)
  private ring(e: Ev, donut: boolean) {
    const S = tuning.smoke;
    const m = e.m;
    this.basis(e.n);
    // 관통 도넛은 따로 크게(뚫린 구멍 4m보다 확실히 커야 묻히지 않는다)
    const sizeK = donut ? (S.breachSize * e.k) / 4 : S.ringSize / 4;
    const dia = donut ? S.breachSize * e.k : ((1.4 + 2.6 * m) * S.ringSize / 4) * (donut ? 1 : S.slamSize * (0.55 + 0.45 * m)); // 벽꿍 중은 세기 따라 커지고, 뚫기 직전이면 ringSize m
    // 관통 연기는 자욱하게 오래 머문다(뚫린 굴이 보이게). 수명이 늘어난 만큼 부푸는 비율은 줄여 '팡' 하는 속도는 그대로
    const L = donut ? 1 + (S.breachLinger - 1) * e.k : 1;
    const lifeK = donut ? 1.35 * L : 1;
    const sk = donut ? 1 : S.slamSize * (0.55 + 0.45 * m); // 벽꿍 중 전체 크기(약할수록 더 작게)
    const big = (1.1 + 1.0 * m) * sizeK * sk; // 바깥 고리 덩어리 크기 (고리 두께 < 반지름이어야 가운데가 빈 도넛으로 읽힌다)
    // 안에서 밖으로: 덜 급제동해서 퍼지는 게 눈에 보이게, 작게 시작해 나가면서 부푼다(0이면 예전처럼 순식간에 팡)
    const so = S.spreadOut;
    const drag = S.ringBrake / (1 + 1.5 * so);
    const popK = 1 + 4 * so;
    const curlK = drag / S.ringBrake; // 덜 급제동하면 오래 움직이는 만큼 더 말리므로, 총 말림은 예전과 같게
    const away = S.awayFromWall; // 방 쪽으로 밀려 나오는 정도(작을수록 벽에 붙는다)
    const count = Math.round((donut ? 28 * (0.4 + 0.6 * e.k) : 10 + 14 * m) * S.ringAmount);
    const o = this.opts;
    o.bright = 1;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + rand(-0.12, 0.12);
      _d.copy(_t1).multiplyScalar(Math.cos(a)).addScaledVector(_t2, Math.sin(a));
      // 바닥 아래로는 덜 퍼진다
      const downK = _d.y < 0 ? 1 - Math.min(1, -_d.y * Math.max(0, 1.6 - e.at.y)) * 0.6 : 1;
      const size = big * rand(0.7, 1.3);
      // 바깥 지름이 dia가 되도록: 중심 거리 = 반지름 - 덩어리 반지름(부푼 크기). 1.1 = 말리며 줄어드는 거리 보정
      const reach = Math.max(0.2, dia / 2 - PUFF_R * size * 1.1) * downK * (donut ? 1.35 : 1.1); // 도넛은 방 쪽으로 꺾이는 만큼 더 보정
      // 멈추는 거리 = 처음 속도 / 감속
      _v.copy(_d).multiplyScalar(reach * drag * rand(0.85, 1.15));
      if (donut) _v.addScaledVector(e.n, reach * drag * 0.3 * away);
      else _v.addScaledVector(e.n, reach * drag * 0.08 * away);
      _axis.crossVectors(_d, e.n).normalize(); // 이 축으로 돌면 방 쪽으로 말려 나온다
      o.pop = (0.06 * popK) / L;
      o.drag = drag;
      o.curlAxis = _axis;
      o.curlRate = S.curl * rand(0.7, 1.3) * (donut ? 0.5 : 1) * curlK * away;
      _p.copy(e.at).addScaledVector(e.n, 0.15 + PUFF_R * size * 0.5);
      this.p.smoke(_p, _v, (rand(0.9, 1.25) + m * 0.5) * lifeK, size, o);
    }
    // 안쪽 작은 덩어리들: 느리게 퍼지며 크기 리듬을 만든다
    const inner = Math.round(count * 0.5);
    for (let i = 0; i < inner; i++) {
      const a = rand(0, Math.PI * 2);
      _d.copy(_t1).multiplyScalar(Math.cos(a)).addScaledVector(_t2, Math.sin(a));
      const size = big * rand(0.45, 0.75);
      const reach = (dia / 2) * rand(0.6, 0.8); // 중심은 비워 두고 바깥 고리 안쪽을 따라온다
      _v.copy(_d).multiplyScalar(reach * drag).addScaledVector(e.n, reach * drag * (donut ? 0.6 : 0.2) * away);
      _axis.crossVectors(_d, e.n).normalize();
      o.pop = (0.1 * popK) / L;
      o.drag = drag;
      o.curlAxis = _axis;
      o.curlRate = S.curl * 0.6 * curlK * away;
      _p.copy(e.at).addScaledVector(e.n, 0.2);
      this.p.smoke(_p, _v, (rand(0.7, 1.0) + m * 0.3) * lifeK, size, o);
    }
    if (!donut) return;
    // 관통: 구멍에서 방 쪽으로 뭉게뭉게 쏟아져 나오는 큰 덩어리
    const billow = Math.round(16 * e.k * S.ringAmount);
    for (let i = 0; i < billow; i++) {
      _d.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(0.6).add(e.n).normalize();
      const reach = dia * rand(0.2, 0.42) * (0.3 + 0.7 * away);
      _v.copy(_d).multiplyScalar(reach * drag * 0.6);
      o.pop = (0.08 * popK) / L;
      o.drag = drag * 0.6;
      o.curlAxis = undefined;
      _p.copy(e.at).addScaledVector(e.n, 0.3);
      this.p.smoke(_p, _v, rand(1.4, 2.0) * L, big * rand(1.2, 1.7), o);
    }
  }

  // 뻥 뚫림: 궤적 둘레 연기를 바깥으로 팩 밀어내며 빨리 깎고, 구멍 앞에 작은 고리가 한 번 퍼진다
  private punch(e: Ev) {
    const S = tuning.smoke;
    const R = S.punchRadius * (0.3 + 0.7 * e.k);
    this.p.punchSmoke(e.at, e.dir, S.punchLen, S.punchLen * 0.7, R, S.punchPush, S.punchFade);
    this.onPunch?.(e.at, e.k);
    // 고리: 진행 방향에 수직인 면에서 바깥으로 퍼지며 급제동, 금방 사라진다
    this.basis(e.dir);
    const o = this.opts;
    o.bright = 1.1;
    o.curlAxis = undefined;
    const count = 12;
    const drag = 16;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + rand(-0.15, 0.15);
      _d.copy(_t1).multiplyScalar(Math.cos(a)).addScaledVector(_t2, Math.sin(a));
      _p.copy(e.at).addScaledVector(e.n, 0.5).addScaledVector(_d, R * 0.55);
      _v.copy(_d).multiplyScalar(R * 0.7 * drag * rand(0.85, 1.15));
      o.pop = 0.08;
      o.drag = drag;
      this.p.smoke(_p, _v, rand(0.35, 0.5), rand(0.45, 0.65) * S.punchRing, o);
    }
  }

  // 관통 뒷면: 구멍에서 진행 방향으로 길게 뻗는 원뿔 제트. 순식간에 뻗고 급제동하며 뭉친다
  private jet(e: Ev) {
    const S = tuning.smoke;
    if (S.jetLength <= 0) return;
    const sizeK = (S.breachSize * e.k) / 5;
    const drag = 7;
    const L = 1 + (S.breachLinger - 1) * 0.7; // 벽 너머도 조금 오래
    const o = this.opts;
    o.bright = 1;
    o.curlAxis = undefined;
    // 중심부: 속도를 길게 나눠 일렬로 늘어서게 해 줄기를 만든다
    const core = 14;
    for (let i = 0; i < core; i++) {
      const f = i / (core - 1);
      const dist = S.jetLength * (0.15 + 0.85 * Math.pow(f, 0.8));
      _d.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(0.08).add(e.dir).normalize();
      _v.copy(_d).multiplyScalar(dist * drag);
      o.pop = 0.05 / L;
      o.drag = drag;
      this.p.smoke(e.at, _v, rand(0.9, 1.3) * L, (2.6 - 1.4 * f) * sizeK * rand(0.8, 1.2), o);
    }
    // 가장자리: 넓은 부채꼴로 튕겨 나가는 작은 덩어리
    const edge = 10;
    for (let i = 0; i < edge; i++) {
      _d.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(0.7).add(e.dir).normalize();
      _v.copy(_d).multiplyScalar(S.jetLength * rand(0.3, 0.6) * drag);
      o.pop = 0.08 / L;
      o.drag = drag;
      this.p.smoke(e.at, _v, rand(0.7, 1.0) * L, rand(0.8, 1.3) * sizeK, o);
    }
  }
}
