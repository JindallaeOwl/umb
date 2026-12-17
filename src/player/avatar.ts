import * as THREE from 'three';
import { tuning } from '../debug/tuning';
import { clamp, damp } from '../core/pool';
import { Rig, ball, box, lathe } from '../render/rig';
import { GLOW, JET_COLORS, Jetpack } from './jetpack';
import type { Player } from './controller';

// 3인칭에서만 보이는 플레이어 몸(러버호스). 1인칭의 하얀 장갑·검은 팔과 같은 캐릭터.
// 흑백의 장난꾸러기: 가르마에서 결이 퍼지는 검은 단발과 방울로 묶은 양갈래, 크고 까만 눈, 콧등의 옅은 그늘, 짧은 입, 멜빵바지, 투박한 부츠(사용자 결정).
// 팔다리는 고리마다 뼈 하나를 곡선에 늘어놓은 고무호스라 어느 자세든 둥글게 휜다

const SKIN = 7, INK = 8, SHIRT = 9, PANTS = 10, SHOE = 11, HAIR = 12, WHITE = 13, SOLE = 14, SHADE = 15;
const BODY_COLORS = [0xeceae4, 0x22222a, 0x22222a, 0xa9a9b2, 0x22222a, 0x2b2b35, 0xffffff, 0x73737e, 0xdfdcd8];

const EYE = 1.6; // 발바닥에서 1인칭 눈까지
const MID = 0.92; // 발바닥에서 몸 가운데(회전 중심)까지
const HIP = 0.6;
const RINGS = 8;

interface Limb {
  s: number;
  arm: boolean;
  rings: THREE.Bone[];
  end: THREE.Bone; // 손 또는 발
  fingers?: THREE.Bone;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
}

export class Avatar {
  readonly jet: Jetpack;
  private rig = new Rig();
  private fig: THREE.Bone; // 원점이 발바닥인 틀(자식은 모두 이 좌표)
  private torso: THREE.Bone;
  private head: THREE.Bone;
  private eyes: { open: THREE.Bone; shut: THREE.Bone }[]; // 오른쪽, 왼쪽
  private wink = 0; // 0: 둘 다 깜빡, 1·2: 한쪽만 찡긋
  private hair: { b: THREE.Bone; side: number }[] = []; // 바람에 날리는 머리 뭉치(오른쪽, 왼쪽, 뒤)
  private hairP = new THREE.Vector3(); // x 뒤로 날림, y 옆으로 쏠림, z 벌어짐(떨어질 때)
  private hairV = new THREE.Vector3();
  private tuft: THREE.Bone; // 정수리에 삐죽 선 세모 머리카락
  private tails: { b: THREE.Bone; tip: THREE.Bone; side: number }[] = []; // 양갈래
  private hairPh = 0;
  private hairT = new THREE.Vector3(); // 끝은 늦게 따라온다
  private limbs: Limb[] = [];
  private color = '';
  private yaw = 0; // 몸이 보는 쪽(멈춰 있으면 시점과 따로)
  private tilt = 0;
  private bank = 0; // 도는 쪽으로 눕는 각도(왼쪽 +)
  private bankV = 0;
  private stride = 0;
  private air = 0;
  private fast = 0;
  private time = 0;
  private squash = 0;
  private squashV = 0;
  private blink = 2;
  private wasOff = false;
  private last = new THREE.Vector3();
  private acc = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    const R = this.rig;
    this.fig = R.bone(R.root);
    this.fig.position.y = -MID;
    this.torso = R.bone(this.fig, 1, 0, HIP, 0);
    const P = (b: THREE.Bone, g: THREE.BufferGeometry, slot: number, x = 0, y = 0, z = 0, bare = false, s = 1) => R.part(b, s, g, slot, x, y, z, bare);
    const squish = (g: THREE.BufferGeometry) => g.scale(1, 1, 0.84);
    // 몸통: 검은 스웨터 위에 멜빵바지
    P(this.torso, squish(lathe(TORSO, 18)), SHIRT);
    P(this.torso, squish(lathe([[0.066, 0.512], [0.08, 0.498], [0.08, 0.475], [0.06, 0.468]], 14)), WHITE); // 깃
    P(this.torso, squish(lathe([[0.118, 0.17], [0.13, 0.165], [0.139, 0.09], [0.146, 0.02], [0.136, -0.04], [0.09, -0.072], [0, -0.08]], 18)), PANTS);
    // 가슴받이: 몸통 앞면을 따라 휜 판 + 주머니 + 단추
    const chest = (x: number, y: number, out: number) => new THREE.Vector3(x, y, -Math.sqrt(Math.max(0, (torsoR(y) + out) ** 2 - x * x)) * 0.84);
    P(this.torso, sheet((u, v) => chest(u * (0.064 + 0.018 * (1 - v)), 0.14 + v * 0.21, 0.013), 8, 4, 0.014, false, true), PANTS);
    P(this.torso, sheet((u, v) => chest(u * 0.036, 0.225 + v * 0.06, 0.021), 4, 2, 0.008, false, true), SOLE);
    for (const s of [1, -1]) {
      P(this.torso, ball(0.016, 0.016, 0.011, 10), WHITE, 0.052, 0.327, -0.112, false, s);
      // 어깨끈
      const c = new THREE.CatmullRomCurve3([[0.054, 0.32, -0.108], [0.064, 0.42, -0.092], [0.072, 0.482, -0.015], [0.064, 0.44, 0.075], [0.054, 0.35, 0.1]].map(([x, y, z]) => new THREE.Vector3(x, y, z)));
      P(this.torso, new THREE.TubeGeometry(c, 10, 0.016, 6), PANTS, 0, 0, 0, false, s);
    }
    P(this.torso, lathe([[0.042, 0.58], [0.042, 0.48]], 10), SKIN); // 가는 목

    // 머리: 동그랗고 턱이 갸름하다
    this.head = R.bone(this.torso, 1, 0, 0.515, 0);
    this.head.rotation.order = 'XYZ'; // 엎드려 날 때도 고개를 좌우로 돌린다
    this.head.scale.setScalar(1.13); // 사진처럼 머리가 큰 2.8등신쯤
    const H = 0.235;
    P(this.head, skull().translate(0, H, 0), SKIN);

    // 얼굴은 사용자 참고 그림처럼: 윗변이 납작한 크고 까만 눈 + 양옆으로 내려오는 눈꺼풀 선, 콧등의 옅은 그늘, 짧은 일자 입. 코와 볼은 없다
    const flat = (g: THREE.BufferGeometry) => g.translate(0, H, 0);
    const bar = (x0: number, y0: number, x1: number, y1: number, w: number, ext = w) => {
      const l = Math.hypot(x1 - x0, y1 - y0), dx = (x1 - x0) / l, dy = (y1 - y0) / l;
      return flat(sheet((u, v) => {
        const q = v * (l + 2 * ext) - ext; // 모서리가 각지게 조금씩 넘긴다
        return onHead(x0 + dx * q - dy * u * w, y0 + dy * q + dx * u * w, 0.005);
      }, 2, 5, 0, true));
    };
    this.eyes = [1, -1].map((s) => {
      const open = R.bone(this.head), shut = R.bone(this.head);
      const X = 0.1, Y = -0.066;
      P(open, flat(sheet((u, v) => {
        const y = v * 2 - 1, w = y > 0 ? fat(y * 0.86, 2.4) : fat(y * 0.97, 2.1);
        return onHead(s * X + u * 0.028 * w, Y + y * 0.036, 0.004);
      }, 6, 12)), INK, 0, 0, 0, true);
      // 눈꺼풀: 눈 위를 지나 바깥쪽으로 더 길게 내려온다
      const lid = new THREE.CatmullRomCurve3([[-0.044, 0.012], [-0.031, 0.029], [0, 0.0365], [0.033, 0.029], [0.052, 0.002]].map(([x, y]) => new THREE.Vector3(s * (X + x), Y + y, 0)));
      P(open, flat(sheet((u, v) => {
        const p = lid.getPoint(v), d = lid.getTangent(v), w = 0.0048 * u * (0.45 + 0.55 * Math.sin(Math.PI * v));
        return onHead(p.x - d.y * w, p.y + d.x * w, 0.005);
      }, 2, 14, 0, true)), INK, 0, 0, 0, true);
      // 감은 눈: 질끈(> <)
      P(shut, bar(0.15 * s, -0.018, 0.066 * s, -0.056, 0.0095, 0.002), INK, 0, 0, 0, true);
      P(shut, bar(0.066 * s, -0.056, 0.15 * s, -0.094, 0.0095, 0.002), INK, 0, 0, 0, true);
      return { open, shut };
    });
    // 콧등의 옅은 그늘: 코 대신. 양 끝이 살짝 처진다
    const dim = sheet((u, v) => onHead(u * 0.038, -0.104 - u * u * 0.012 + (v * 2 - 1) * 0.0125 * fat(u * 0.98, 2.6), 0.004), 10, 3), dp = dim.getAttribute('position'), dn = dim.getAttribute('normal');
    for (let i = 0; i < dp.count; i++) {
      _v.set(dp.getX(i) / RX ** 2, 0, dp.getZ(i) / RZ ** 2).normalize(); // 둘레 얼굴과 같은 명암 단계를 받게
      dn.setXYZ(i, _v.x, _v.y, _v.z);
    }
    P(this.head, flat(dim), SHADE, 0, 0, 0, true);
    P(this.head, bar(-0.012, -0.158, 0.012, -0.158, 0.0036), INK, 0, 0, 0, true); // 짧은 일자 입

    // 안경(사용자 그림): 살짝 넓은 둥근 검은 테를 콧등으로 내려썼다. 얼굴에서 조금 띄우고 아래쪽이 더 들린다
    const GX = 0.093, GY = -0.094, GW = 0.066, GH = 0.056;
    const wear = (x: number, y: number) => new THREE.Vector3(x, y, -0.221 - (GY + GH - y) * 0.08 + Math.max(0, Math.abs(x) - GX + GW) * 0.27); // 렌즈는 평평하게(얼굴을 따라 감으면 휘어 보임)
    const wire = (pts: THREE.Vector3[], n: number, r: number, loop = false) => P(this.head, flat(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, loop), n, r, 6, loop)), INK, 0, 0, 0, true);
    wire([-1, -0.5, 0, 0.5, 1].map((u) => wear(u * (GX - GW + 0.003), GY + 0.02 - u * u * 0.009)), 8, 0.0062); // 코걸이
    for (const s of [1, -1]) {
      wire(Array.from({ length: 16 }, (_, i) => wear(s * (GX + Math.cos((i / 16) * Math.PI * 2) * GW), GY + Math.sin((i / 16) * Math.PI * 2) * GH)), 32, 0.0068, true);
      const hinge = wear(s * (GX + GW * 0.95), GY + 0.018);
      wire([hinge, new THREE.Vector3(s * 0.206, GY + 0.028, -0.07), new THREE.Vector3(s * 0.222, GY + 0.05, 0.03)], 8, 0.0055); // 다리는 머리카락 속으로
    }

    // 머리카락(사용자 참고 그림): 가르마 한 점에서 결이 부챗살로 퍼지는 매끈한 겉겹 + 그 밑으로 길게 나오는 속겹. 귀는 없다
    const tips = [1, -1, 0].map((side) => {
      const b = R.bone(this.head, 1, 0, H + 0.06, 0);
      this.hair.push({ b, side });
      return b;
    });
    for (const g of [mane(OVER, 0, 0), mane(UNDER, 0.7, -0.013)])
      R.soft(this.head, tips, flat(g), HAIR, (x, y, z) => {
        const k = THREE.MathUtils.smoothstep(H + 0.04 - y, 0, 0.26), r = Math.hypot(x, z) || 1;
        const a = Math.max(0, x / r), b = Math.max(0, -x / r), c = Math.max(0, z / r), sum = Math.max(1, a + b + c); // 앞머리는 거의 안 날린다
        return [(a / sum) * k, (b / sum) * k, (c / sum) * k];
      });

    this.tuft = R.bone(this.head, 1, 0.012, H + HY - 0.006, -0.03);
    P(this.tuft, tuft(), HAIR);
    // 양갈래: 귀 높이에서 방울로 묶은 짧고 통통한 다발
    for (const side of [1, -1]) {
      const b = R.bone(this.head, side, 0.246, H - 0.012, 0.05), tip = R.bone(b, side, 0.05, -0.07, 0);
      this.tails.push({ b, tip, side });
      P(b, ball(0.027, 0.027, 0.027, 12), WHITE, 0.022, 0.016, -0.04, false, side);
      R.soft(b, [tip], pigtail(side), HAIR, (_x, y) => [THREE.MathUtils.smoothstep(-y, 0.03, 0.17)]);
    }

    const back = R.bone(this.torso, 1, 0, 0.29, 0.125);
    this.jet = new Jetpack(R, back);

    for (const arm of [true, false]) for (const s of [1, -1]) this.limbs.push(this.limb(s, arm));
    R.build([...JET_COLORS.red, ...BODY_COLORS], GLOW, 0.016);
    R.root.visible = false;
    scene.add(R.root);
  }

  get visible() {
    return this.rig.root.visible;
  }

  private limb(s: number, arm: boolean): Limb {
    const R = this.rig;
    const rings = Array.from({ length: RINGS }, () => R.bone(this.fig));
    const end = R.bone(this.fig);
    let fingers: THREE.Bone | undefined;
    const P = (b: THREE.Bone, g: THREE.BufferGeometry, slot: number, x = 0, y = 0, z = 0) => R.part(b, s, g, slot, x, y, z);
    if (arm) R.tube(rings, [0.034, 0.033, 0.031, 0.03, 0.03, 0.032, 0.034, 0.036], INK);
    else {
      // 바짓단이 넓은 바지통, 그 아래로 가는 발목
      R.tube(rings.slice(0, 6), [0.07, 0.064, 0.058, 0.056, 0.058, 0.063], PANTS, 12);
      R.tube(rings.slice(5), 0.036, INK);
      P(rings[5], lathe([[0.03, 0.012], [0.066, 0.016], [0.073, 0.008], [0.073, -0.03], [0.062, -0.036]], 14), SOLE); // 접어 올린 단
    }
    if (arm) {
      // 장갑: +y가 손끝, -z가 엄지 쪽
      P(end, lathe([[0.04, 0.035], [0.066, 0.03], [0.072, 0.012], [0.066, -0.008], [0.04, -0.012]], 14), WHITE);
      P(end, ball(0.056, 0.07, 0.078, 14), WHITE, 0, 0.075);
      P(end, new THREE.CapsuleGeometry(0.028, 0.05, 2, 8).rotateX(-0.85), WHITE, 0, 0.085, -0.085);
      fingers = R.bone(end, 1, 0, 0.115, 0);
      [-0.046, 0, 0.046].forEach((z, i) => P(fingers!, new THREE.CapsuleGeometry(0.028, 0.06, 2, 8).translate(0, 0.045, 0).rotateX(z * 3.4), WHITE, 0, i === 1 ? 0.006 : 0, z));
    } else {
      // 투박한 부츠: 원점이 발목, -z가 코. 접힌 목 두 겹 + 큰 앞코
      P(end, lathe([[0.04, 0.1], [0.06, 0.097], [0.068, 0.084], [0.06, 0.066], [0.064, 0.03], [0.076, 0.0], [0.066, -0.024]], 14), SHOE);
      P(end, ball(0.07, 0.06, 0.092, 12), SHOE, 0, -0.03, 0.002);
      P(end, ball(0.086, 0.066, 0.108, 14), SHOE, 0, -0.024, -0.08);
      P(end, box(0.16, 0.038, 0.272, 0.016), SOLE, 0, -0.081, -0.052);
    }
    if (arm) end.scale.setScalar(0.84);
    return { s, arm, rings, end, fingers, pos: new THREE.Vector3(s * 0.3, arm ? 0.6 : 0.1, 0), vel: new THREE.Vector3() };
  }

  /** eye: 이번 프레임 눈 자리. show: 카메라가 몸 밖에 있나 */
  update(dt: number, P: Player, eye: THREE.Vector3, show: boolean) {
    this.jet.update(dt, P);
    const C = tuning.jet.color;
    if (C !== this.color) this.rig.paint([...(JET_COLORS[(this.color = C)] ?? JET_COLORS.red), ...BODY_COLORS]);
    const root = this.rig.root;
    if (!(root.visible = show)) {
      this.yaw = P.yaw; // 다음에 나타날 때는 늘 등을 보이고 선다
      this.wasOff = true;
      return;
    }
    const h = Math.min(dt, 1 / 30), v = P.vel;
    this.time += dt;
    const J = tuning.jet, sp = v.length(), flat = Math.hypot(v.x, v.z);
    if (this.wasOff) {
      this.wasOff = false;
      this.last.copy(v);
      this.air = P.flying ? 1 : 0;
    }

    // 몸이 보는 쪽: 날아가면 시점 쪽, 걸으면 걷는 쪽, 멈추면 그대로
    let turn = 0;
    if (P.flying ? sp > 2.2 : flat > 1) {
      const to = P.flying ? P.yaw : Math.atan2(-v.x, -v.z);
      turn = wrap(to - this.yaw) * (1 - Math.exp(-(P.flying ? 9 - 4.5 * this.fast : 11) * dt)); // 빠를수록 몸이 시점보다 늦게 따라온다
      this.yaw += turn;
    }
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const lx = v.x * cy - v.z * sy, lz = v.x * sy + v.z * cy; // 몸 기준: +x 오른쪽, -z 앞
    this.air = damp(this.air, P.flying || !P.grounded ? 1 : 0, 10, dt);
    this.fast = damp(this.fast, P.flying ? clamp((sp - J.cruise * 0.9) / (J.boost * 0.45), 0, 1) : 0, 6, dt);

    // 나는 쪽으로 몸을 눕힌다: 천천히면 살짝, 빠르면 머리부터 일직선
    const full = sp > 0.5 ? Math.acos(clamp(v.y / sp, -1, 1)) * (-lz > -0.25 * sp ? 1 : -1) : 0;
    this.tilt = damp(this.tilt, P.flying ? full * clamp(sp / J.cruise, 0, 1) * (0.2 + 0.72 * this.fast) : 0, 7, dt);
    // 도는 쪽으로 눕는다: 빠르고 급할수록 깊게. 감쇠가 약한 스프링이라 끝에 살짝 넘어갔다 돌아온다
    const most = 0.45 + 0.9 * this.fast, lie = P.flying ? clamp((P.swing * (0.45 + 1.0 * this.fast) - lx * 0.03 * (1 - this.fast)) * J.bank, -most, most) : 0;
    for (let i = 0; i < 2; i++) {
      this.bankV += ((lie - this.bank) * 42 - this.bankV * 7) * (h / 2);
      this.bank += this.bankV * (h / 2);
    }

    // 덜컹·떠오름에 눌렸다 늘어난다
    if (dt > 0) {
      _v.subVectors(v, this.last).divideScalar(dt).clampLength(0, 120);
      this.last.copy(v);
      this.acc.lerp(_v, 1 - Math.exp(-14 * dt));
    }
    for (let i = 0; i < 2; i++) {
      this.squashV = (this.squashV + (clamp(this.acc.y * 0.004, -0.1, 0.1) - this.squash) * 260 * (h / 2)) * Math.exp(-11 * (h / 2));
      this.squash += this.squashV * (h / 2);
    }
    const sq = 1 + clamp(this.squash + this.jet.jolt * 0.9, -0.2, 0.2);
    root.position.set(eye.x, eye.y + MID - EYE, eye.z);
    // 눕는 축은 몸이 아니라 나는 방향이다(몸의 축으로 돌리면 엎드렸을 때 옆으로 꺾이기만 한다)
    const climb = lz < 0 ? Math.atan2(v.y, flat + 0.5) * this.fast : 0;
    root.quaternion.setFromAxisAngle(_x.set(0, 1, 0), this.yaw)
      .multiply(_q.setFromAxisAngle(_x.set(0, -Math.sin(climb), Math.cos(climb)), this.bank))
      .multiply(_q.setFromAxisAngle(_x.set(1, 0, 0), -this.tilt));
    root.scale.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq));

    // 걷기
    const walk = clamp(flat / 5, 0, 1) * (1 - this.air);
    this.stride += flat * dt * 2.6;
    const ph = this.stride, brace = P.jet && !P.flying && this.jet.open < 1 ? 1 : 0; // 펼쳐지는 동안 다리 벌리고 버틴다
    const bounce = Math.abs(Math.sin(ph)) * 0.05 * walk - brace * 0.05 * (1 - walk);
    const hover = this.air * (1 - this.fast);
    this.torso.position.y = HIP + bounce + Math.sin(this.time * 2.1) * 0.012;
    this.torso.rotation.set(-0.14 * walk - brace * 0.16 + this.jet.jolt * 1.5, Math.sin(ph) * 0.16 * walk, 0);
    // 머리: 시점 쪽을 본다(너무 돌면 정면). 몸이 누워도 앞을 본다
    const off = wrap(P.yaw - this.yaw);
    this.head.rotation.y = damp(this.head.rotation.y, Math.abs(off) < 2 ? clamp(off, -0.9, 0.9) : 0, 8, dt);
    this.head.rotation.x = damp(this.head.rotation.x, clamp(this.tilt * 0.75 + P.pitch * 0.4 * (1 - this.fast), -0.6, 1.1), 10, dt);
    this.head.rotation.z = -this.bank * 0.4; // 고개는 덜 기울인다
    this.blink -= dt;
    if (this.blink < 0) {
      this.blink = 1.6 + Math.random() * 3;
      this.wink = Math.random() < 0.3 ? 1 + Math.floor(Math.random() * 2) : 0;
    }
    this.eyes.forEach((e, i) => {
      const shut = this.wink === 0 ? this.blink < 0.12 : this.blink < 0.4 && this.wink === i + 1;
      e.open.scale.setScalar(shut ? 0 : 1);
      e.shut.scale.setScalar(shut ? 1 : 0);
    });

    // 관성: 몸 기준 가속의 반대쪽으로 손발이 늦는다
    _a.copy(this.acc).applyQuaternion(_q.copy(root.quaternion).invert()).multiplyScalar(-0.5);
    // 머리카락: 가속과 맞바람에 밀린다(x 앞뒤, y 좌우)
    _v.copy(v).applyQuaternion(_q).applyAxisAngle(_x.set(1, 0, 0), -this.head.rotation.x); // 머리 기준 속도
    _t.set(clamp(-_v.z * 0.024, -0.35, 0.95), clamp(-_v.x * 0.03, -0.35, 0.35), clamp(-_v.y * 0.035, 0, 0.6));
    for (let n = 0; n < 2; n++) {
      const k = h / 2;
      this.hairV.addScaledVector(_b.subVectors(_t, this.hairP), 110 * k);
      this.hairV.x += _a.z * k * 0.7;
      this.hairV.y += _a.x * k * 0.7;
      this.hairV.z -= _a.y * k * -0.25;
      this.hairV.multiplyScalar(Math.exp(-7 * k));
      this.hairP.addScaledVector(this.hairV, k).clampScalar(-1, 1);
    }
    this.hairT.lerp(this.hairP, 1 - Math.exp(-7 * dt));
    const blow = 0.05 + clamp(sp / J.boost, 0, 1) * 0.16, rate = 2.4 + this.fast * 9;
    this.hairPh += rate * dt;
    for (const { b, side } of this.hair) {
      const p = this.hairP, q = this.hairT, w = Math.sin(this.hairPh + side * 1.3) * blow;
      const wide = Math.max(0, p.z) * side * 0.5;
      // 단발이라 조금만 들썩인다. 얼굴 쪽으로는 파고들지 않게
      b.rotation.set(-Math.max(-0.05, p.x * 0.2 + q.x * 0.45 + w * 0.7 + (side ? 0 : p.z * 0.6)), 0, clamp(p.y * 0.15 + q.y * 0.25, -0.16, 0.16) + wide + w * 0.15);
    }
    // 정수리 머리카락은 뿌리만 붙어 까딱거리고, 빠르게 날면 뒤로 눕는다
    const P1 = this.hairP, P2 = this.hairT;
    this.tuft.rotation.set(clamp(P1.x * 0.75 + P2.x * 0.2 + Math.sin(this.hairPh) * blow * 0.5, -0.5, 1), 0, clamp(-P1.y * 0.8 - P1.z * 0.25 + Math.sin(this.hairPh * 0.8 + 1) * blow * 0.6, -0.5, 0.5));
    for (const { b, tip, side } of this.tails) {
      const p = this.hairP, q = this.hairT, w = Math.sin(this.hairPh * 0.9 + side) * blow;
      b.rotation.set(-Math.max(-0.35, p.x * 0.8 + w * 0.5), 0, clamp(p.y * 0.6, -0.3, 0.3) + (Math.max(0, p.z) * 1.1 + w * 0.25) * side);
      tip.rotation.set(-q.x * 0.5 - w * 0.8, 0, q.y * 0.5 + Math.max(0, q.z) * 0.5 * side);
    }
    this.torso.updateMatrix();
    this.limbs.forEach((L, i) => {
      const { s } = L, w = Math.sin(this.time * 2.6 + i * 1.7), go = Math.sin(ph + (s > 0 === L.arm ? 0 : Math.PI));
      if (L.arm) {
        _t.set(0.26 * s, 0.64 + Math.abs(go) * 0.06 * walk, -0.05 - go * 0.24 * walk);
        _t.lerp(_b.set(0.37 * s, 0.74, -0.12), brace * (1 - walk));
        _t.lerp(_b.set((0.36 + w * 0.03) * s, 0.7 + w * 0.05, -0.07), hover);
        _t.lerp(_b.set(0.22 * s, 0.5, 0.07), this.fast); // 빠르면 두 팔 다 몸 옆으로 내린다(사용자 결정)
      } else {
        _t.set(0.085 * s, 0.1 + Math.max(0, Math.cos(ph + (s > 0 ? Math.PI : 0))) * 0.15 * walk, go * -0.27 * walk);
        _t.x += brace * 0.07 * s;
        _t.lerp(_b.set(0.08 * s, 0.1 + w * 0.025 + (s > 0 ? 0.07 : 0), 0.06 + w * 0.06), hover);
        _t.lerp(_b.set(0.07 * s, 0.02, 0.03 + Math.sin(this.time * 17 + i) * 0.012), this.fast);
      }
      const loose = L.arm || this.air > 0.5; // 땅을 디딘 발은 출렁이지 않는다
      for (let n = 0; n < 2; n++) {
        const k = h / 2;
        L.vel.addScaledVector(_b.subVectors(_t, L.pos), (loose ? 190 : 900) * k);
        if (loose) L.vel.addScaledVector(_a, k * 2);
        L.vel.multiplyScalar(Math.exp(-(loose ? 13 : 45) * k));
        L.pos.addScaledVector(L.vel, k);
      }
      // 뿌리(어깨·골반)에서 손발까지 휜 곡선에 고리를 늘어놓는다
      const A = (L.arm ? _r.set(0.1 * s, 0.43, 0) : _r.set(0.072 * s, -0.03, 0)).applyMatrix4(this.torso.matrix);
      _b.subVectors(L.pos, A);
      const len = L.arm ? 0.52 : 0.56, d = _b.length(), max = len * (L.arm ? 2.2 : 1.5);
      if (d > max) L.pos.copy(A).addScaledVector(_b, max / d);
      const slack = Math.sqrt(Math.max(0, len * len - d * d)) * 0.75;
      if (L.arm) _c.set(0.75 * s, -0.25, 0.6).normalize();
      else _c.set(0.2 * s, 0, -1).normalize();
      _c.multiplyScalar(slack).addScaledVector(A, 0.5).addScaledVector(L.pos, 0.5);
      L.rings.forEach((b, k) => {
        const u = k / (RINGS - 1), m = 1 - u;
        b.position.set(0, 0, 0).addScaledVector(A, m * m).addScaledVector(_c, 2 * u * m).addScaledVector(L.pos, u * u);
        _b.subVectors(_c, A).multiplyScalar(m).addScaledVector(_d.subVectors(L.pos, _c), u);
        along(b.quaternion, _b);
      });
      L.end.position.copy(L.pos);
      if (L.arm) {
        L.end.quaternion.copy(L.rings[RINGS - 1].quaternion);
        const fist = Math.max(brace * 0.9, walk * 0.75, this.fast * 0.7);
        L.fingers!.rotation.z = damp(L.fingers!.rotation.z, (0.25 + fist * 1.75) * s, 14, dt);
      } else {
        const toe = this.air * (-0.55 - this.fast * 0.55) + walk * (L.pos.z > 0.05 ? -L.pos.z * 2 : 0);
        L.end.rotation.set(toe, -0.14 * s - brace * 0.2 * s, 0);
      }
    });
  }
}

// 몸통 반지름: 어깨가 좁고 가늘다. [반지름, 높이]
const TORSO: [number, number][] = [[0.045, 0.5], [0.082, 0.488], [0.108, 0.455], [0.118, 0.4], [0.114, 0.3], [0.112, 0.2], [0.125, 0.1], [0.13, 0.07]];
function torsoR(y: number) {
  let i = 0;
  while (i < TORSO.length - 2 && y < TORSO[i + 1][1]) i++;
  const [r0, y0] = TORSO[i], [r1, y1] = TORSO[i + 1];
  return r0 + (r1 - r0) * clamp((y - y0) / (y1 - y0), 0, 1);
}

// 머리통: 볼은 통통하고, 얼굴 앞면은 턱 끝까지 곧게 내려와 작은 턱이 앞으로 또렷하다(뒤로 밀리면 무턱으로 보임)
const RX = 0.212, RY = 0.236, RZ = 0.212;
const fat = (n: number, p: number) => Math.pow(Math.max(0, 1 - Math.pow(Math.abs(n), p)), 1 / p);
const wide = (n: number) => (n < 0 ? fat(n, 2.35) * (1 - 0.36 * n * n) : fat(n, 2));
const deep = (n: number) => (n < 0 ? fat(n, 3.1) * (1 - 0.06 * n * n) : fat(n, 2));
function onHead(x: number, y: number, lift: number) {
  const n = clamp(y / RY, -0.98, 0.98), q = clamp(x / (RX * wide(n)), -0.98, 0.98);
  const p = new THREE.Vector3(x, y, -Math.sqrt(1 - q * q) * RZ * deep(n));
  return p.add(new THREE.Vector3(x / RX ** 2, (y / RY ** 2) * 0.5, p.z / RZ ** 2).setLength(lift));
}
function skull() {
  const g = new THREE.SphereGeometry(1, 28, 22), p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const n = p.getY(i), k = Math.sqrt(Math.max(1e-6, 1 - n * n)), x = p.getX(i) / k, z = p.getZ(i) / k, front = THREE.MathUtils.smoothstep(-z, -0.3, 0.5);
    if (Math.abs(n) > 0.9999) continue;
    p.setXYZ(i, x * RX * wide(n), n * RY, z * RZ * THREE.MathUtils.lerp(fat(n, 2), deep(n), front));
  }
  for (let i = 0; i < p.count; i++) if (Math.abs(p.getY(i)) > 0.9) p.setXYZ(i, 0, Math.sign(p.getY(i)) * RY, p.getY(i) < 0 ? -0.05 : 0);
  g.computeVertexNormals();
  // 얼굴이 그늘져 보이지 않게 위를 보는 것처럼 밝힌다(턱 밑만 그늘)
  const n = g.getAttribute('normal') as THREE.BufferAttribute, v = new THREE.Vector3();
  for (let i = 0; i < n.count; i++) {
    v.fromBufferAttribute(n, i);
    v.setY(v.y + 0.7 * THREE.MathUtils.smoothstep(v.y, -0.98, -0.8)).normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
  return g;
}

// 휘어진 판: f(u -1~1, v 0~1)이 자리를 준다. 앞(-z)을 본다. thick을 주면 뒤로 두께를 준다
function sheet(f: (u: number, v: number) => THREE.Vector3, nx: number, ny: number, thick = 0, flip = false, smooth = false) {
  const pos: number[] = [];
  const at = (i: number, j: number, back: boolean) => {
    const p = f((i / nx) * 2 - 1, j / ny);
    if (back) p.z += thick;
    return p;
  };
  const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => {
    for (const p of flip ? [a, c, b, a, d, c] : [a, b, c, a, c, d]) pos.push(p.x, p.y, p.z);
  };
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) quad(at(i, j, false), at(i, j + 1, false), at(i + 1, j + 1, false), at(i + 1, j, false));
  if (thick) {
    for (let i = 0; i < nx; i++) {
      quad(at(i, ny, false), at(i, ny, true), at(i + 1, ny, true), at(i + 1, ny, false));
      quad(at(i, 0, true), at(i, 0, false), at(i + 1, 0, false), at(i + 1, 0, true));
    }
    for (let j = 0; j < ny; j++) {
      quad(at(0, j, true), at(0, j + 1, true), at(0, j + 1, false), at(0, j, false));
      quad(at(nx, j, false), at(nx, j + 1, false), at(nx, j + 1, true), at(nx, j, true));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  if (smooth) {
    // 몸통을 따라 휜 판: 면마다 명암이 갈려 계단처럼 보이지 않게
    const n = g.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i < n.count; i++) {
      _v.set(pos[i * 3], 0, pos[i * 3 + 2] / 0.7).normalize();
      n.setXYZ(i, _v.x, _v.y, _v.z);
    }
  }
  return g;
}

// ── 머리카락 ──
// 한 결: 오른쪽이 +인 각도(정면 0도)로 from에서 다음 결의 from까지. at: 뾰족한 끝이 놓이는 자리(0~1), tip: 끝 높이,
// notch: from 쪽 갈라진 틈의 높이(머리 중심 기준 m), bend: 끝이 휘어 돌아가는 각도, flick: 끝이 밖으로 뻗는 정도(m)
interface Lock { from: number; at: number; tip: number; notch: number; bend: number; flick?: number }
const L = (from: number, at: number, tip: number, notch: number, bend: number, flick = 0): Lock => ({ from, at, tip, notch, bend, flick });
// 겉겹: 앞머리는 가르마에서 왼쪽으로 쓸려 갈수록 길어지고, 오른쪽은 이마가 살짝 드러난다
const OVER = [
  L(-92, 0.25, -0.15, -0.06, -14, 0.02), L(-66, 0.2, -0.105, -0.035, -16, 0.004), L(-41, 0.2, -0.045, -0.005, -15), L(-18, 0.22, -0.018, 0.022, -13), L(4, 0.25, 0.004, 0.04, -10), L(22, 0.35, 0.022, 0.052, -6),
  L(38, 0.6, -0.17, 0.1, 5), L(60, 0.65, -0.12, -0.03, 14, 0.012),
  L(88, 0.7, -0.155, -0.06, 15, 0.028), L(120, 0.65, -0.12, -0.07, 12, 0.022), L(150, 0.6, -0.16, -0.075, 9, 0.02), L(180, 0.4, -0.125, -0.08, -9, 0.022), L(210, 0.35, -0.155, -0.075, -12, 0.02), L(240, 0.3, -0.12, -0.07, -14, 0.024), L(268, 0, 0, -0.06, 0),
];
// 속겹: 얼굴 옆으로 길게 내려와 볼을 감싸고, 뒤는 목덜미까지
const UNDER = [
  L(44, 0.35, -0.285, -0.08, -5), L(60, 0.6, -0.225, -0.16, 10, 0.012), L(82, 0.65, -0.265, -0.15, 15, 0.03),
  L(110, 0.65, -0.225, -0.165, 14, 0.036), L(138, 0.6, -0.265, -0.165, 10, 0.026), L(166, 0.5, -0.225, -0.17, 8, 0.034), L(194, 0.4, -0.265, -0.17, -9, 0.026), L(222, 0.35, -0.225, -0.165, -13, 0.036),
  L(250, 0.35, -0.255, -0.16, -14, 0.03), L(276, 0.8, -0.235, -0.14, 16), L(296, 0.85, -0.29, -0.15, 24), L(315, 0, 0, -0.08, 0),
];
const HY = 0.264, HR = 0.24, BREAK = 0.07; // 정수리 높이, 둘레 반지름, 둥근 위쪽이 끝나는 높이
const PART = new THREE.Vector3(0.28, 0.9, -0.36).normalize(); // 가르마 점(공 좌표)
// 가르마에서 a도 쪽으로 흘러내린 자리. q: 0 가르마, 1 둥근 부분의 끝, 그 아래로는 1m에 1씩
function flow(a: number, q: number, out: number) {
  const r = (a * Math.PI) / 180, sin = Math.sin(r), cos = -Math.cos(r), n = BREAK / HY, e = Math.sqrt(1 - n * n);
  const d = new THREE.Vector3(sin * e, n, cos * e);
  if (q < 1) {
    const w = Math.acos(clamp(PART.dot(d), -1, 1)), s = Math.sin(w);
    d.multiplyScalar(Math.sin(q * w) / s).addScaledVector(PART, Math.sin((1 - q) * w) / s);
    return new THREE.Vector3(d.x * (HR + out), d.y * (HY + out), d.z * (HR + out) + 0.012);
  }
  const y = BREAK - (q - 1), R = (y > 0 ? HR * Math.sqrt(1 - (y / HY) ** 2) : HR - 0.62 * y * y) + out;
  return new THREE.Vector3(sin * R, y, cos * R + 0.012);
}
const reach = (y: number) => (y > BREAK ? 1 - (y - BREAK) / 0.3 : 1 + BREAK - y);
// 결들을 이어 붙인 한 겹. start: 이만큼 내려온 곳부터 만든다(위는 겉겹에 가린다), lift: 안팎으로 밀어 둔 거리
function mane(locks: Lock[], start: number, lift: number) {
  const C = 8, N = 11, IN = 5;
  const pos: number[] = [], nor: number[] = [], hair: number[] = [];
  const put = (p: THREE.Vector3, s: number, seed: number, side: number) => {
    pos.push(p.x, p.y, p.z);
    _v.set(p.x, Math.max(0, p.y) * 0.9, p.z - 0.012).normalize(); // 명암은 공처럼 매끈하게
    nor.push(_v.x, _v.y, _v.z);
    hair.push(s, p.y, seed, side);
  };
  for (let i = 0; i < locks.length - 1; i++) {
    const g = locks[i], next = locks[i + 1];
    // c: 가로 칸, t: 0 뿌리 ~ 1 끝
    const point = (c: number, t: number, inner: boolean) => {
      const u = c / C, s = u < 0.5 ? u * 2 * g.at : g.at + (u - 0.5) * 2 * (1 - g.at), x = Math.abs(u - 0.5) * 2;
      const y = g.tip + ((u < 0.5 ? g.notch : next.notch) - g.tip) * Math.pow(x, 1.25);
      const q = start + (reach(y) - start) * t, tail = 1 - x; // 갈라진 틈은 이웃과 이어져 있어야 하니 휘지 않는다
      const fall = THREE.MathUtils.smoothstep(q, 0.25, 1);
      const out = lift + 0.011 * (1 - x * x) * fall + (g.flick ?? 0) * t ** 4 * tail - (inner ? 0.016 * (1 - t ** 3) : 0);
      return { p: flow(g.from + (next.from - g.from) * s + g.bend * t ** 3 * tail, q, out), s: u };
    };
    for (let c = 0; c < C; c++) {
      const cell = (t0: number, t1: number, inner: boolean) => {
        const A = point(c, t0, inner), B = point(c, t1, inner), D = point(c + 1, t1, inner), E = point(c + 1, t0, inner);
        for (const v of inner ? [A, B, D, A, D, E] : [A, D, B, A, E, D]) put(v.p, v.s, i + 1, inner ? 2 : 1);
      };
      for (let k = 0; k < N; k++) cell(k / N, (k + 1) / N, false);
      for (let k = 0; k < IN; k++) cell(0.5 + (k / IN) * 0.5, 0.5 + ((k + 1) / IN) * 0.5, true);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('hair', new THREE.Float32BufferAttribute(hair, 4));
  return g;
}

// 정수리의 세모 머리카락(사용자 그림): 뾰족한 뿌리에서 휘어 올라가며 넓어지고 앞에서 볼 때 오른쪽으로 삐죽 뻗는다. 얇고 작게
function tuft() {
  const NU = 6, NV = 8, pos: number[] = [];
  const edge = (cx: number, cy: number, x: number, y: number, t: number) => [2 * t * (1 - t) * cx + t * t * x, 2 * t * (1 - t) * cy + t * t * y];
  const at = (i: number, j: number, side: number) => {
    const u = i / NU, t = j / NV, l = edge(-0.008, 0.044, -0.088, 0.05, t), r = edge(0.026, 0.034, 0.008, 0.08, t), k = u * (1 - u) * 4;
    const x = l[0] + (r[0] - l[0]) * u, y = l[1] + (r[1] - l[1]) * u - 0.009 * k * t ** 4;
    return [x, y, x * x * 3.2 + side * (0.002 + 0.006 * k * Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.75)))]; // 끝은 뒤로 살짝 말린다
  };
  const quad = (a: number[], b: number[], c: number[], d: number[]) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (let j = 0; j < NV; j++) {
    for (let i = 0; i < NU; i++) {
      quad(at(i, j, 1), at(i + 1, j, 1), at(i + 1, j + 1, 1), at(i, j + 1, 1));
      quad(at(i + 1, j, -1), at(i, j, -1), at(i, j + 1, -1), at(i + 1, j + 1, -1));
    }
    quad(at(0, j, -1), at(0, j, 1), at(0, j + 1, 1), at(0, j + 1, -1));
    quad(at(NU, j, 1), at(NU, j, -1), at(NU, j + 1, -1), at(NU, j + 1, 1));
  }
  for (let i = 0; i < NU; i++) quad(at(i, NV, 1), at(i + 1, NV, 1), at(i + 1, NV, -1), at(i, NV, -1));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

// 양갈래 한쪽: 끝이 뾰족한 잎 모양 가닥 몇 개를 겹쳐 묶은 다발. [휘는 자리 x·y·z, 끝 x·y·z, 굵기]
const TAIL = [
  [0.085, 0.012, 0, 0.105, -0.215, 0.0, 0.05], [0.12, 0.02, 0.01, 0.16, -0.165, 0.015, 0.038],
  [0.06, -0.01, -0.035, 0.075, -0.195, -0.045, 0.038], [0.07, 0, 0.045, 0.08, -0.2, 0.055, 0.04], [0.035, -0.04, 0.005, 0.04, -0.185, 0.005, 0.034],
];
function pigtail(side: number) {
  const N = 10, M = 8, pos: number[] = [], nor: number[] = [], hair: number[] = [];
  const p = new THREE.Vector3(), d = new THREE.Vector3(), a = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  TAIL.forEach(([cx, cy, cz, ex, ey, ez, R], k) => {
    const put = (i: number, j: number) => {
      const t = i / N, m = 1 - t, w = (j / M) * Math.PI * 2;
      p.set(2 * t * m * cx + t * t * ex, 2 * t * m * cy + t * t * ey, 2 * t * m * cz + t * t * ez);
      d.set(m * cx + t * (ex - cx), m * cy + t * (ey - cy), m * cz + t * (ez - cz)).normalize();
      a.set(0, 0, 1).addScaledVector(d, -d.z).normalize();
      c.crossVectors(d, a);
      n.copy(a).multiplyScalar(Math.cos(w)).addScaledVector(c, Math.sin(w));
      const r = i === N ? 0 : 0.012 * m + R * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.75)), 0.8);
      p.addScaledVector(n, r);
      pos.push(p.x * side, p.y, p.z);
      nor.push(n.x * side, n.y, n.z);
      hair.push(((j / M) * 2) % 1 || (j % M ? 0 : 0.001), 0.205 - t * 0.25, 20 + k, 1);
    };
    for (let i = 0; i < N; i++)
      for (let j = 0; j < M; j++) {
        const q = [[i, j], [i, j + 1], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i + 1, j]];
        const from = pos.length / 3;
        for (const [x, y] of side > 0 ? q : [q[0], q[2], q[1], q[3], q[5], q[4]]) put(x, y);
        for (let v = from; v < from + 6; v++) if (j % (M / 2) === M / 2 - 1 && hair[v * 4] < 0.01) hair[v * 4] = 1; // 반 바퀴마다 한 결
      }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('hair', new THREE.Float32BufferAttribute(hair, 4));
  return g;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

// +y를 dir 쪽으로, -z는 되도록 앞을 보게
function along(q: THREE.Quaternion, dir: THREE.Vector3) {
  _y.copy(dir).normalize();
  const steep = Math.abs(_y.z) > 0.95;
  _z.set(0, steep ? 1 : 0, steep ? 0 : 1);
  _x.crossVectors(_y, _z).normalize();
  _z.crossVectors(_x, _y);
  q.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}

const _v = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _t = new THREE.Vector3(), _r = new THREE.Vector3();
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion();
