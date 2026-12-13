import * as THREE from 'three';
import type { Input } from '../core/input';
import type { Hands, Key } from './hands';
import { REST_L, REST_R } from './hands';
import type { Sfx } from '../fx/audio';
import type { CameraFX } from '../fx/shake';
import type { Player } from './controller';
import { toonMesh, addOutline } from '../render/toon';
import { tuning } from '../debug/tuning';
import { clamp, rand } from '../core/pool';

// 갤릭서 쥬스 캔: 1 키로 꺼냄 → 우클릭 한 번에 뚜껑 '딱' → 우클릭 꾹 눌러 꿀꺽꿀꺽 → 다 마시면 빠직 찌그러뜨려 뒤로 휙 → 기운이 돎
// 개수는 일단 무한. 집어넣어도 딴 상태·마신 양은 그대로 기억한다

const OUTLINE = 0.0055; // 손과 같은 굵기
const H = 0.13; // 캔 높이
const HALF = H / 2;
// 캔은 왼손 장갑 기준으로 손바닥 쪽(-y)에 붙는다. 캔 축(+y)은 장갑의 +x(손가락에 수직, 손바닥에 나란히)
// → 장갑을 z축으로 90° 세우면 캔이 똑바로 선다
const CAN_POS = new THREE.Vector3(0, -0.081, -0.072);
const TOP_LOCAL = new THREE.Vector3(HALF, -0.081, -0.072); // 장갑 기준 캔 윗면 가운데

// 캔을 든 자세: 손바닥이 안쪽, 윗면이 살짝 보이게 앞으로 기울임
const HOLD_CAN: Key = { t: 1, p: [-0.2, -0.17, -0.46], r: [0.3, -0.1, Math.PI / 2], c: 0.62 };
const CRUSH: Key = { ...HOLD_CAN, c: 1.3 };
// 화면 아래(꺼내고 넣을 때 지나는 자리)
const OFF: Key = { t: 0.45, p: [-0.22, -0.62, -0.4], r: [0.6, -0.1, Math.PI / 2], c: 0.62, hold: true };

type State = 'off' | 'raise' | 'out' | 'lower' | 'finish';

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();

// 몸통 무늬: 원통 둘레 좌표(호 길이, 높이)에 번개·주먹을 거리 함수로 그린다 → 해상도 없이 또렷한 선
const CAN_GLSL = /* glsl */ `
  varying vec3 vCan;
  uniform vec3 uRed, uGold, uLid, uInk, uCream;
  const vec2 BOLT[7] = vec2[7](
    vec2(-0.0066, 0.0198), vec2(0.0099, 0.0198), vec2(0.0022, 0.0033), vec2(0.0121, 0.0033),
    vec2(-0.0088, -0.022), vec2(-0.0011, -0.0033), vec2(-0.011, -0.0033)
  );
  float sdPoly(vec2 p) {
    float d = dot(p - BOLT[0], p - BOLT[0]);
    float s = 1.0;
    for (int i = 0, j = 6; i < 7; j = i, i++) {
      vec2 e = BOLT[j] - BOLT[i];
      vec2 w = p - BOLT[i];
      vec2 b = w - e * clamp(dot(w, e) / dot(e, e), 0.0, 1.0);
      d = min(d, dot(b, b));
      bvec3 c = bvec3(p.y >= BOLT[i].y, p.y < BOLT[j].y, e.x * w.y > e.y * w.x);
      if (all(c) || all(not(c))) s *= -1.0;
    }
    return s * sqrt(d);
  }
  float sdRBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }
  // 그림 하나: 채움 색 + 검은 테두리
  vec3 ink(vec3 base, vec3 fill, float d, float edge) {
    float aa = max(fwidth(d), 1e-5);
    base = mix(base, uInk, 1.0 - smoothstep(-aa, aa, d - edge));
    return mix(base, fill, 1.0 - smoothstep(-aa, aa, d));
  }
  vec3 canColor(vec3 p) {
    float y = p.y + ${HALF.toFixed(3)};
    float r = length(p.xz);
    if (y > 0.12 && r < 0.034) return uLid;
    float aa = max(fwidth(y), 1e-5);
    // 위아래 테 + 가는 금색 줄
    float gold = max(1.0 - smoothstep(0.012 - aa, 0.012 + aa, y), smoothstep(0.112 - aa, 0.112 + aa, y));
    gold = max(gold, 1.0 - smoothstep(0.0022 - aa, 0.0022 + aa, abs(y - 0.024)));
    gold = max(gold, 1.0 - smoothstep(0.0022 - aa, 0.0022 + aa, abs(y - 0.104)));
    vec3 c = mix(uRed, uGold, gold);
    if (y < 0.03 || y > 0.098) return c;
    // 둘레를 4칸으로: 번개 / 주먹이 번갈아
    float a = atan(p.z, p.x);
    float k = floor(a / 1.5708 + 0.5);
    vec2 q = vec2((a - k * 1.5708) * 0.047, y - 0.064);
    if (mod(k, 2.0) < 0.5) return ink(c, uGold, sdPoly(q), 0.0014);
    // 주먹: 손가락 마디 4개 + 손등 + 엄지 선
    float d = sdRBox(q - vec2(0.0, -0.003), vec2(0.017, 0.01), 0.005);
    for (int i = 0; i < 4; i++) d = min(d, length(q - vec2(-0.0135 + float(i) * 0.009, 0.008)) - 0.0049);
    c = ink(c, uCream, d, 0.0014);
    if (d < 0.0) {
      float line = 1e3;
      for (int i = 0; i < 3; i++) {
        float x = -0.009 + float(i) * 0.009;
        line = min(line, max(abs(q.x - x), abs(q.y - 0.0085) - 0.0055));
      }
      line = min(line, abs(sdRBox(q - vec2(-0.003, -0.002), vec2(0.011, 0.0032), 0.003)));
      float la = max(fwidth(line), 1e-5);
      c = mix(c, uInk, 1.0 - smoothstep(0.0007 - la, 0.0007 + la, line));
    }
    return c;
  }
`;

function canMaterial() {
  const m = new THREE.MeshToonMaterial({ color: 0xffffff });
  const col = (h: number) => ({ value: new THREE.Color(h) });
  const u = { uRed: col(0xe3202a), uGold: col(0xffc22e), uLid: col(0xe2cf96), uInk: col(0x15151a), uCream: col(0xfff0da) };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCan;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCan = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + CAN_GLSL)
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = canColor(vCan);');
  };
  m.customProgramCacheKey = () => 'juiceCan';
  return m;
}

// 통통한 카툰 캔: 배가 볼록하고 어깨가 둥글게 좁아지며 윗면은 테 안쪽으로 살짝 들어감
function canGeometry() {
  const pts = [
    [0, 0.003], [0.033, 0], [0.039, 0.004], [0.042, 0.012], [0.047, 0.028], [0.0485, 0.065],
    [0.047, 0.1], [0.042, 0.116], [0.037, 0.123], [0.038, 0.128], [0.036, 0.13], [0.033, 0.125], [0, 0.125],
  ].map(([x, y]) => new THREE.Vector2(x, y - HALF));
  return new THREE.LatheGeometry(pts, 32);
}

export interface JuiceDeps {
  input: Input;
  hands: Hands;
  sfx: Sfx;
  cam: CameraFX;
  player: Player;
  canStart: () => boolean; // 꺼낼 수 있나(손이 비었고 기운이 아직 없음)
  onDrunk: () => void; // 다 마셨다 → 기운이 돈다
}

export class JuiceCan {
  private state: State = 'off';
  private t = 0;
  private opened = false;
  private progress = 0; // 마신 양 0~1
  private gulped = 0;
  private popT = -1; // 뚜껑 따는 중
  private liftT = 0; // 입으로 가져가는 중
  private tossT = -1;
  private crushT = -1;
  private tabT = 1;
  private bounce = 0;
  private bounceV = 0;
  private readonly drinkKey: Key = { t: 1, p: [0, 0, 0], r: [0, 0, Math.PI / 2], c: 0.62 };
  private readonly tossVel = new THREE.Vector3();
  private readonly spin = new THREE.Vector3();

  readonly can = new THREE.Group();
  private readonly body: THREE.Mesh;
  private readonly tabPivot = new THREE.Group();
  private readonly hole: THREE.Mesh;
  private readonly top = new THREE.Object3D();

  constructor(private d: JuiceDeps) {
    this.body = new THREE.Mesh(canGeometry(), canMaterial());
    addOutline(this.body, OUTLINE);
    this.can.add(this.body);
    // 따개: 납작한 고리. 꼭지(가운데) 기준으로 들린다
    const ring = new THREE.TorusGeometry(0.0105, 0.0032, 6, 18).rotateX(Math.PI / 2).scale(1, 0.6, 1.25);
    const tab = toonMesh(ring, 0xd8d2c4, { outline: OUTLINE * 0.6, cast: false, receive: false });
    tab.position.set(0, 0.0015, 0.011);
    this.tabPivot.add(tab);
    this.tabPivot.position.set(0, 0.126 - HALF, 0);
    this.can.add(this.tabPivot);
    // 딴 구멍: 따개 반대편의 까만 물방울 모양
    this.hole = new THREE.Mesh(new THREE.CircleGeometry(0.0085, 18).rotateX(-Math.PI / 2).scale(1, 1, 1.4), new THREE.MeshBasicMaterial({ color: 0x2a0b0e }));
    this.hole.position.set(0, 0.1256 - HALF, -0.014);
    this.can.add(this.hole);
    this.top.position.set(0, HALF, 0);
    this.can.add(this.top);
    this.attach();
  }

  get busy() {
    return this.state !== 'off';
  }

  private attach() {
    const c = this.can;
    this.d.hands.left.root.add(c);
    c.position.copy(CAN_POS);
    c.rotation.set(0, 0, -Math.PI / 2);
    c.scale.setScalar(1);
    c.visible = false;
    this.tabT = 1;
    this.syncLid();
  }

  private syncLid() {
    this.hole.visible = this.opened;
    // 따면 고리가 휙 들렸다가 살짝 내려앉는다
    const up = this.opened ? 1.15 - 0.35 * Math.min(1, this.tabT) : 0;
    this.tabPivot.rotation.x = -up;
  }

  reset() {
    this.d.hands.leftPose = null;
    this.state = 'off';
    this.opened = false;
    this.progress = 0;
    this.gulped = 0;
    this.popT = this.tossT = this.crushT = -1;
    this.bounce = this.bounceV = 0;
    this.attach();
  }

  fixedUpdate(dt: number) {
    const { input, hands } = this.d;
    const item = input.consumePressed('item');
    this.t += dt;

    switch (this.state) {
      case 'off':
        if (item && this.d.canStart()) {
          this.state = 'raise';
          this.t = 0;
          hands.leftPose = HOLD_CAN;
          hands.pose('left', [OFF, { ...HOLD_CAN }], 0.5);
          input.consumePressed('slap');
        }
        break;
      case 'raise':
        if (this.t >= 0.22) this.can.visible = true; // 화면 아래로 내려간 손에 캔이 쥐어져 올라온다
        if (this.t >= 0.5) this.state = 'out';
        break;
      case 'lower':
        if (this.t >= 0.24) this.can.visible = false;
        if (this.t >= 0.5) this.state = 'off';
        break;
      case 'out':
        this.out(dt, item);
        break;
      case 'finish':
        this.finish(dt);
        break;
    }
  }

  private out(dt: number, item: boolean) {
    const { input, hands, sfx } = this.d;
    const J = tuning.juice;
    if (this.popT >= 0) {
      // 뚜껑 따는 중: 오른손 검지가 내려와 '딱'
      const was = this.popT;
      this.popT += dt;
      if (was < 0.32 && this.popT >= 0.32) {
        this.opened = true;
        this.tabT = 0;
        sfx.canOpen();
        this.bounceV += 2.2;
        hands.left.kick(_v.set(0, -0.5, 0));
      }
      if (this.popT >= 0.55) this.popT = -1;
      input.consumePressed('slap');
      return;
    }
    if (item) {
      this.lower();
      return;
    }
    if (!this.opened) {
      if (input.consumePressed('slap')) this.startPop();
      return;
    }
    input.consumePressed('slap');
    if (input.isHeld('slap')) {
      // 입으로 가져가 기울인다. 다 올라오면 마시기 시작
      this.liftT += dt;
      this.updateDrinkKey();
      hands.leftPose = this.drinkKey;
      if (this.liftT > 0.15) {
        this.progress = Math.min(1, this.progress + dt / J.drinkTime);
        const n = Math.max(1, Math.round(J.gulps));
        while (this.gulped < n && this.progress >= this.gulped / n) {
          this.gulped++;
          sfx.gulp();
          this.bounceV += 3;
          hands.left.kick(_v.set(0, 0.6, 0.3));
          this.d.cam.addTrauma(0.18);
        }
        if (this.progress >= 1) {
          this.state = 'finish';
          this.t = 0;
          hands.leftPose = HOLD_CAN;
        }
      }
    } else {
      this.liftT = 0;
      hands.leftPose = HOLD_CAN;
    }
  }

  // 마시는 자세: 기울일수록(많이 마실수록) 캔 바닥이 들린다. 윗면은 입 자리에 고정
  private updateDrinkKey() {
    // 캔 윗면이 오는 자리(손 장면 좌표), 처음 기울기(90°를 넘기면 바닥이 윗면보다 들림), 좌우 돌림은 디버그 패널 super의 juice*
    const J = tuning.juice;
    const k = this.drinkKey;
    const rx = J.tiltStart + J.tilt * this.progress;
    _q.setFromEuler(_e.set(rx, J.yaw, Math.PI / 2, 'YXZ'));
    _v.copy(TOP_LOCAL).applyQuaternion(_q);
    k.p[0] = J.mouthX - _v.x;
    k.p[1] = J.mouthY - _v.y;
    k.p[2] = J.mouthZ - _v.z;
    k.r[0] = rx;
    k.r[1] = J.yaw;
  }

  private startPop() {
    const { hands } = this.d;
    this.popT = 0;
    // 캔 윗면 자리(손 장면 좌표)를 기준으로 오른손 손끝이 닿게
    this.top.updateWorldMatrix(true, false);
    this.top.getWorldPosition(_v);
    hands.rig.worldToLocal(_v);
    // 손끝이 왼쪽 아래를 보게(옆에서 다가감): 손끝 방향 ≈ (-0.77, -0.57, -0.3), 장갑 기준점에서 손끝까지 약 0.15m
    const at = (dx: number, dy: number, dz: number): [number, number, number] => [_v.x + 0.115 + dx, _v.y + 0.085 + dy, _v.z + 0.045 + dz];
    const r: [number, number, number] = [-0.6, 1.2, 0];
    hands.pose(
      'right',
      [
        { t: 0.45, p: at(0.015, 0.035, 0), r, c: 0.35, w: -0.35, hold: true },
        { t: 0.58, p: at(0, -0.004, 0), r, c: 0.55, w: 0.45 },
        { t: 0.75, p: at(0.04, 0.05, 0), r: [-0.4, 1.0, -0.3], c: 0.3, w: 0 },
        { ...REST_R },
      ],
      0.55,
    );
  }

  private lower() {
    this.state = 'lower';
    this.t = 0;
    this.liftT = 0;
    this.d.hands.leftPose = null;
    this.d.hands.pose('left', [{ ...OFF, t: 0.5 }, { ...REST_L }], 0.5);
  }

  // 다 마셨다: 입에서 내림 → 빠직 찌그러뜨림 → 등 뒤로 휙 → 땡그랑 → 쿵 기운이 돎
  private finish(dt: number) {
    const { hands, sfx } = this.d;
    const t = this.t;
    const at = (x: number) => t >= x && t - dt < x;
    if (at(0.22)) {
      this.crushT = 0;
      sfx.canCrush();
      hands.leftPose = CRUSH;
      hands.left.squash = 0.6;
      this.d.cam.addTrauma(0.12);
    }
    if (at(0.45)) {
      // 손에서 떼어 손 장면에 그대로 둔 채(보이는 자리 그대로) 어깨 너머로 던진다
      hands.leftPose = null;
      hands.pose('left', [{ t: 0.4, p: [-0.4, -0.08, -0.44], r: [-0.3, -0.5, 1.2], c: 0.1 }, { ...REST_L }], 0.45);
      hands.rig.attach(this.can);
      this.tossT = 0;
      this.tossVel.set(rand(-1.3, -0.8), 2.4, 2.6);
      this.spin.set(rand(-14, -9), rand(-4, 4), rand(6, 10));
      sfx.whoosh(0.15);
    }
    if (at(0.85)) {
      // 등 뒤 바닥에서 땡그랑
      const p = this.d.player;
      p.eye(_p).addScaledVector(p.flatForward(_v), -1.6).setY(0.1);
      sfx.canClang(_p);
    }
    if (at(0.95)) {
      sfx.powerUp();
      this.d.onDrunk();
      this.d.cam.addTrauma(0.3);
      // 새 캔(무한): 안 딴 채로
      this.opened = false;
      this.progress = 0;
      this.gulped = 0;
    }
    if (t >= 1.1) {
      this.state = 'off';
      this.tossT = -1;
      this.crushT = -1;
      this.attach();
    }
  }

  // 그리는 쪽(프레임마다): 통통 튐, 찌그러짐, 던진 캔 날아감
  update(dt: number) {
    if (dt <= 0) return;
    // 꿀꺽·딱 때마다 캔이 통통 튄다(감쇠 스프링)
    this.bounceV += (-this.bounce * 260 - this.bounceV * 12) * dt;
    this.bounce = clamp(this.bounce + this.bounceV * dt, -0.4, 0.4);
    this.tabT += dt / 0.25;
    this.syncLid();

    const c = this.can;
    let sy = 1 - this.bounce * 0.12;
    let sr = 1 + this.bounce * 0.09;
    if (this.crushT >= 0) {
      this.crushT = Math.min(1, this.crushT + dt / 0.12);
      const k = 1 - (1 - this.crushT) ** 3;
      sy *= 1 - 0.5 * k;
      sr *= 1 + 0.2 * k;
    }
    if (this.tossT >= 0) {
      this.tossT += dt;
      c.position.addScaledVector(this.tossVel, dt);
      this.tossVel.y -= 9 * dt;
      c.rotation.x += this.spin.x * dt;
      c.rotation.y += this.spin.y * dt;
      c.rotation.z += this.spin.z * dt;
      if (c.position.z > 0.2 || this.tossT > 0.9) c.visible = false; // 머리 뒤로 넘어감
    } else if (this.crushT >= 0) {
      c.rotation.set(0.15 * this.crushT, 0, -Math.PI / 2 + 0.2 * this.crushT);
    }
    c.scale.set(sr, sy, sr);
  }
}
