import * as THREE from 'three';
import { tuning } from '../debug/tuning';
import { clamp, damp } from '../core/pool';
import { ball, box, cyl, lathe, type Rig } from '../render/rig';
import type { Player } from './controller';

// 등에 멘 제트팩. 접혀 있을 때는 네모난 등짐이고, F를 누르면 통이 벌어지고 날개 팔이 돌아 올라와 마디마다 뻗은 뒤
// 분사통·블록·띠·안테나·노즐이 차례로 척척 붙는다. 부품은 캐릭터(avatar.ts)와 한 메시로 합쳐져 드로우콜이 안 늘어난다

const BODY = 0, FRAME = 1, PANEL = 2, ACCENT = 3, STEEL = 4, DARK = 5;
export const GLOW = 6;
/** 색 조합: 분사통, 뼈대, 판, 블록, 쇠, 어두운 속, 노즐 안 불빛 */
export const JET_COLORS: Record<string, number[]> = {
  red: [0xe8432f, 0x2b3a78, 0xf6ead0, 0xffc22e, 0x77809a, 0x2a2c38, 0x9fe6ff],
  mint: [0x2fc4ae, 0x3d3566, 0xf6ead0, 0xff8a3c, 0x7d8496, 0x2a2c38, 0x9fe6ff],
  white: [0xf4efe4, 0x33415c, 0xff8a3c, 0x35b6e6, 0x7d8496, 0x2a2c38, 0x9fe6ff],
};

const FAST = 1.7; // 공중에서 켤 때 빠르기
const FOLD = 1.9; // 접을 때 빠르기
const END = 0.95;
const WAIT = 0.3; // 카메라가 뒤로 빠질 때까지 기다렸다 펼치기 시작
/** 땅에서 켰을 때 F를 누르고 떠오르기까지(초). 노즐이 열리는 순간 */
export const JET_ARM = WAIT + 0.74;

// 소리와 덜컹이 나는 순간: [시각, 세기]. 세기 0.5부터는 큰 철컥
const MARKS: [number, number][] = [
  [0.02, 0.35], [0.14, 0.7], [0.25, 0.8], [0.34, 0.8],
  [0.45, 0.6], [0.5, 0.6],
  [0.54, 0.25], [0.575, 0.25], [0.61, 0.25], [0.645, 0.25], [0.68, 0.3],
  [0.7, 0.55], [0.735, 0.6], [0.82, 0.9],
];

const SIZE = 1.75; // 날개 크기(치수는 아래 숫자에 곱해진다)
const RISE = 0.16; // 다 펼친 날개가 위로 들린 정도
const DOWN = -1.35; // 접혔을 때는 아래로 늘어뜨린다

type Kind = (u: number) => number;
const back: Kind = (u) => 1 + 2.5 * (u - 1) ** 3 + 1.5 * (u - 1) ** 2; // 살짝 지나쳤다 딱 멈춤
const slam: Kind = (u) => (u < 0.8 ? (u / 0.8) ** 2.2 : 1 - 0.06 * Math.sin(((u - 0.8) / 0.2) * Math.PI)); // 빨라지며 부딪히고 조금 튕김
const span = (t: number, a: number, b: number, f: Kind = back) => f(clamp((t - a) / (b - a), 0, 1));

interface Side {
  s: number;
  arm: THREE.Bone; seg2: THREE.Bone; seg3: THREE.Bone; rod: THREE.Bone; pod: THREE.Bone;
  tubes: { bone: THREE.Bone; band: THREE.Bone; petals: THREE.Bone[] }[];
  vents: THREE.Bone[]; bolts: THREE.Bone[]; mast: THREE.Bone;
}

export class Jetpack {
  private sides: Side[];
  private core: { tanks: THREE.Bone[]; lid: THREE.Bone };
  private t = 0;
  private speed = 1;
  private was = false;
  private tilt = 0;
  private time = 0;
  private puff = 0;
  /** 지금 덜컹이는 정도(몸도 같이 움찔한다) */
  jolt = 0;
  private joltV = 0;
  /** 부품이 척 붙는 순간: 세기 0~1, 접는 중인가 */
  onClack?: (k: number, folding: boolean) => void;
  /** 펼치기 시작 / 접기 시작 */
  onMove?: (folding: boolean) => void;

  constructor(private rig: Rig, private back: THREE.Bone) {
    this.core = this.buildCore();
    this.sides = [1, -1].map((s) => this.buildSide(s));
    this.pose();
  }

  /** 분사통 뼈 넷(-y로 내뿜는다) */
  get nozzles() {
    return this.sides.flatMap((s) => s.tubes.map((t) => t.bone));
  }

  /** 펼쳐진 정도(0 접힘 ~ 1 다 펼침) */
  get open() {
    return clamp(this.t / END, 0, 1);
  }

  private bone(parent: THREE.Object3D, s: number, x = 0, y = 0, z = 0) {
    return this.rig.bone(parent, s, x, y, z);
  }

  // 등판 + 통 두 개 + 가운데 상자(참고 그림의 가운데 구성). +z가 등 뒤
  private buildCore() {
    const { rig, back } = this;
    rig.part(back, 1, box(0.34, 0.4, 0.07, 0.02), FRAME, 0, 0, 0.01);
    for (const s of [1, -1]) rig.part(back, s, box(0.05, 0.1, 0.1, 0.012), FRAME, 0.16, 0.1, 0.04);
    const tanks = [1, -1].map((s) => {
      const b = this.bone(back, s, 0.092, 0, 0.1);
      rig.part(b, s, lathe([[0, 0.235], [0.025, 0.232], [0.05, 0.222], [0.068, 0.203], [0.079, 0.175], [0.083, 0.14], [0.083, -0.15], [0.078, -0.18], [0.064, -0.205], [0.042, -0.22], [0, -0.225]], 16), BODY);
      rig.part(b, s, lathe([[0.083, 0.095], [0.09, 0.09], [0.09, 0.055], [0.083, 0.05]], 16), PANEL);
      rig.part(b, s, lathe([[0, 0.262], [0.02, 0.258], [0.026, 0.23], [0, 0.22]], 10), ACCENT);
      return b;
    });
    const lid = this.bone(back, 1, 0, -0.02, 0.16);
    rig.part(lid, 1, box(0.15, 0.24, 0.1, 0.016), FRAME, 0, 0, 0.02);
    rig.part(lid, 1, box(0.17, 0.05, 0.11, 0.012), PANEL, 0, 0.09, 0.02);
    rig.part(lid, 1, box(0.09, 0.05, 0.012), ACCENT, 0, 0.015, 0.072);
    for (const y of [-0.035, -0.06, -0.085]) rig.part(lid, 1, box(0.08, 0.01, 0.012), STEEL, 0, y, 0.071);
    return { tanks, lid };
  }

  private buildSide(s: number): Side {
    const P = (b: THREE.Bone, g: THREE.BufferGeometry, slot: number, x = 0, y = 0, z = 0) => this.rig.part(b, s, g, slot, x, y, z);
    // 팔: +x가 뻗는 쪽, +z가 등 뒤를 보는 면
    const arm = this.bone(this.back, s, 0.13, 0.1, 0.04);
    P(arm, box(0.24, 0.135, 0.085, 0.012), FRAME, 0.1);
    const seg2 = this.bone(arm, s);
    P(seg2, box(0.22, 0.112, 0.066, 0.01), PANEL, 0.1);
    P(seg2, box(0.02, 0.124, 0.076), FRAME, 0.205);
    const seg3 = this.bone(seg2, s);
    // 끝으로 갈수록 좁아지는 판
    const tip = box(0.21, 0.098, 0.05, 0.008);
    const tp = tip.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < tp.count; i++) {
      const k = clamp((tp.getX(i) + 0.105) / 0.21, 0, 1);
      tp.setY(i, tp.getY(i) * (1 - k * 0.3));
    }
    P(seg3, tip, PANEL, 0.1);
    P(seg3, box(0.2, 0.016, 0.058), FRAME, 0.105, -0.043); // 아래 테
    P(seg3, box(0.018, 0.082, 0.06), FRAME, 0.2);
    for (const z of [-0.027, 0.027]) {
      P(seg3, box(0.05, 0.034, 0.006), FRAME, 0.06, 0.008, z); // 이름판
      P(seg3, box(0.03, 0.007, 0.006), BODY, 0.125, 0.016, z);
      P(seg3, box(0.03, 0.007, 0.006), BODY, 0.125, 0.0, z);
    }
    const vents: THREE.Bone[] = [];
    for (let i = 0; i < 5; i++) {
      const v = this.bone(seg3, s, 0.022 + i * 0.039, -0.05, 0);
      P(v, box(0.033, 0.036, 0.046), ACCENT, 0, -0.018);
      P(v, box(0.02, 0.008, 0.032), DARK, 0, -0.036);
      vents.push(v);
    }
    const bolts: THREE.Bone[] = [];
    for (let i = 0; i < 4; i++) {
      const b = this.bone(seg3, s, 0.04 + i * 0.026, 0.04 - i * 0.003, 0);
      P(b, cyl(0.007, 0.024, 6), STEEL, 0, 0.01);
      P(b, ball(0.0085, 0.0085, 0.0085, 6), ACCENT, 0, 0.024);
      bolts.push(b);
    }
    const mast = this.bone(seg3, s, 0.17, 0.03, 0);
    P(mast, lathe([[0, 0.2], [0.003, 0.19], [0.004, 0.05], [0.007, 0.045], [0.008, 0], [0, 0]], 8), STEEL);
    P(mast, ball(0.009, 0.009, 0.009, 8), BODY, 0, 0.2);
    // 날개 끝 마감: 빨간 깃과 노란 등
    const cap = box(0.085, 0.075, 0.044, 0.008), cp = cap.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < cp.count; i++) {
      const k = clamp((cp.getX(i) + 0.0425) / 0.085, 0, 1);
      cp.setXYZ(i, cp.getX(i), cp.getY(i) * (1 - k * 0.45) + k * 0.012, cp.getZ(i) * (1 - k * 0.4));
    }
    P(seg3, cap, BODY, 0.25);
    P(seg3, ball(0.014, 0.014, 0.014, 8), ACCENT, 0.296, 0.012);
    // 분사통은 날개 안쪽, 몸 바로 옆에 단다(사용자 결정). 쇠 받침이 뒤로 밀려 나오며 통을 세운다
    const rod = this.bone(arm, s, 0.135, -0.035, 0);
    for (const x of [-0.048, 0.048]) P(rod, cyl(0.012, 0.07).rotateX(Math.PI / 2), STEEL, x, 0.02, 0.035);
    const pod = this.bone(rod, s, 0, 0, 0.078);
    P(pod, box(0.165, 0.05, 0.03, 0.008), FRAME, 0, 0.02, -0.022);
    P(pod, cyl(0.021, 0.02, 14).rotateX(Math.PI / 2), ACCENT, 0, 0.02, 0.03);
    P(pod, box(0.03, 0.05, 0.05), FRAME, 0, 0.02, 0);

    const tubes = [0, 1].map((i) => {
      const bone = this.bone(pod, s, i ? 0.05 : -0.05, i ? 0.012 : -0.012, 0);
      P(bone, lathe([[0, 0.136], [0.013, 0.1345], [0.025, 0.13], [0.034, 0.121], [0.041, 0.108], [0.0455, 0.09], [0.0475, 0.065], [0.048, -0.04], [0.045, -0.05], [0.04, -0.053], [0, -0.053]], 20), BODY);
      P(bone, lathe([[0.0, 0.146], [0.011, 0.142], [0.014, 0.13], [0, 0.128]], 12), ACCENT); // 꼭지
      P(bone, lathe([[0.0465, 0.086], [0.0505, 0.083], [0.0505, 0.075], [0.047, 0.072]], 16), FRAME); // 위쪽 가는 줄
      P(bone, ball(0.029, 0.029, 0.029, 10), GLOW, 0, -0.066);
      P(bone, lathe([[0.04, -0.05], [0.042, -0.054], [0.042, -0.064], [0.037, -0.068]], 16), DARK); // 노즐 목
      const band = this.bone(bone, s);
      P(band, lathe([[0.047, 0.03], [0.054, 0.027], [0.055, 0.022], [0.055, -0.022], [0.054, -0.027], [0.047, -0.03]], 16), PANEL);
      P(band, box(0.03, 0.034, 0.016), STEEL, 0, 0, 0.054); // 걸쇠(플레이어 쪽)
      const petals: THREE.Bone[] = [];
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2, r = 0.037;
        const b = this.bone(bone, s, Math.sin(a) * r, -0.064, Math.cos(a) * r);
        b.rotation.y = a * s;
        const g = new THREE.BoxGeometry(1, 0.044, 0.007, 2, 1, 1);
        const p = g.getAttribute('position') as THREE.BufferAttribute;
        for (let j = 0; j < p.count; j++) {
          const down = 0.5 - p.getY(j) / 0.044; // 위 0, 아래 1
          const w = p.getX(j) * (Math.PI * 2) * (0.112 + down * 0.026), rr = r + p.getZ(j);
          p.setXYZ(j, Math.sin(w) * rr, p.getY(j) - 0.02, Math.cos(w) * rr - r);
        }
        g.computeVertexNormals();
        P(b, g, STEEL);
        petals.push(b);
      }
      return { bone, band, petals };
    });
    return { s, arm, seg2, seg3, rod, pod, tubes, vents, bolts, mast };
  }

  // ── 매 프레임 ──────────────────────────────
  update(dt: number, P: Player) {
    if (P.jet !== this.was) {
      this.was = P.jet;
      this.speed = P.jet ? (P.flying ? FAST : 1) : FOLD;
      if (P.jet && this.t <= 0) this.t = -WAIT;
      this.onMove?.(!P.jet);
    }
    const from = this.t;
    this.t = P.jet ? Math.min(END, from + dt * this.speed) : Math.max(0, from - dt * this.speed);
    for (const [at, k] of MARKS) {
      const open = from < at && this.t >= at, shut = from > at && this.t <= at;
      if (!open && !shut) continue;
      this.onClack?.(k, shut);
      this.joltV -= k * 1.3;
    }
    const h = Math.min(dt, 1 / 30) / 2;
    for (let i = 0; i < 2; i++) {
      this.joltV = (this.joltV - this.jolt * 420 * h) * Math.exp(-19 * h);
      this.jolt += this.joltV * h;
    }
    this.time += dt;
    const v = P.vel, fly = P.flying ? 1 : 0;
    const fwd = -v.x * Math.sin(P.yaw) - v.z * Math.cos(P.yaw);
    this.tilt = damp(this.tilt, fly * clamp(-(fwd / tuning.jet.cruise) * 0.22 * (1 - P.boost), -0.3, 0.3), 6, dt);
    const want = fly * (0.65 + P.boost * 0.6 + Math.sin(this.time * 23) * 0.06);
    this.puff = damp(this.puff, want, 9, dt);
    this.rig.heat.value = clamp((this.t - 0.74) / 0.12, 0, 1) * (0.25 + this.puff);
    this.pose(P.boost);
  }

  private pose(boost = 0) {
    const T = Math.max(0, this.t);
    // 접힘: 통이 가운데로 모여 상자 뒤에 숨은 네모난 등짐
    const wide = span(T, 0, 0.13, slam);
    this.core.tanks.forEach((b, i) => {
      b.position.x = (i ? -1 : 1) * (0.06 + 0.036 * wide);
      b.position.z = 0.07 + 0.03 * wide;
      b.scale.set(0.8 + 0.2 * wide, 0.74 + 0.26 * wide, 0.8 + 0.2 * wide);
    });
    this.core.lid.position.z = 0.125 + 0.035 * wide + this.jolt * 0.2;
    const buzz = Math.sin(this.time * 71) * boost * 0.006;
    for (const S of this.sides) {
      const { s } = S, t = Math.max(0, T - (s < 0 && T < END ? 0.018 : 0)); // 좌우가 아주 조금 어긋나야 기계 같다
      const out = span(t, 0.03, 0.17, slam);
      S.arm.scale.setScalar(SIZE * (0.42 + 0.58 * out));
      S.arm.position.z = 0.015 + 0.025 * out;
      S.arm.rotation.set(0, -0.12 * s, (DOWN + (RISE - DOWN) * out + this.jolt * 0.8 + buzz) * s);
      S.seg2.position.x = 0.17 * span(t, 0.14, 0.26, slam) * s;
      S.seg3.position.x = (0.01 + 0.17 * span(t, 0.23, 0.35, slam)) * s;
      S.rod.position.z = -0.07 * (1 - span(t, 0.3, 0.4));
      const turn = 1 - span(t, 0.3, 0.46);
      S.pod.rotation.set(this.tilt * (1 - turn), 0, -RISE * s * (1 - turn));
      S.tubes.forEach((b, i) => {
        const u = span(t, 0.33 + i * 0.05, 0.46 + i * 0.05, slam);
        b.bone.rotation.x = (1 - u) * (i ? 1.55 : -1.55);
        b.bone.scale.setScalar(0.5 + 0.4 * u);
        const c = span(t, 0.62 + i * 0.035, 0.71 + i * 0.035, slam);
        b.band.position.y = (1 - c) * 0.075;
        b.band.scale.set(1.16 - c * 0.16, 1, 1.16 - c * 0.16);
        const open = span(t, 0.74, 0.88);
        for (const p of b.petals) p.rotation.x = 0.4 - open * (0.78 + boost * 0.2);
      });
      S.vents.forEach((b, i) => {
        const u = span(t, 0.48 + i * 0.035, 0.55 + i * 0.035);
        b.rotation.x = (1 - u) * 1.9;
        b.scale.setScalar(0.45 + 0.55 * u);
      });
      S.bolts.forEach((b, i) => (b.position.y = 0.04 - i * 0.003 - (1 - span(t, 0.5 + i * 0.035, 0.57 + i * 0.035)) * 0.034));
      S.mast.scale.set(1, Math.max(0.04, span(t, 0.66, 0.8)), 1);
      S.mast.rotation.z = -0.1 * s + this.jolt * 4;
      S.mast.rotation.x = this.tilt * 0.4 + buzz * 3;
    }
  }
}
