import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { toonMesh, uniqueToonMat, toonMat, outlineMat, regOutline } from '../render/toon';
import { damp, clamp, rand } from '../core/pool';
import { tuning } from '../debug/tuning';

// 러버호스 스타일: 흐물흐물한 튜브 팔 + 통통한 만화 장갑
const GLOVE = 0xf6f1e4;
const GLOVE_HOT = 0xffa08c; // 차지할수록 손이 달아오른다
const GLOVE_FLASH = 0xffe14d;
const GLOVE_RED = 0xec4f47; // 쥬스 기운: 빨갛게 달아오른 장갑(아주 살짝 파스텔)
const GLOVE_RED_DEEP = 0xd6332d; // 심장 박동으로 부풀 때 더 진하게
const HOSE = 0x24252d;
const OUTLINE = 0.0055;
const S = 1.35; // 장갑 크기

export interface Key {
  t: number;
  p: [number, number, number];
  r: [number, number, number]; // x, y, z 회전
  c: number; // 손가락 굽힘 (-0.5 젖힘 ~ 1.2 주먹)
  hold?: boolean; // 이 키에서 속도 0 (뒤로 젖힌 끝, 휘두른 끝). 없으면 속도를 유지한 채 지나간다
  w?: number; // 손목 꺾임(라디안). +면 손바닥 쪽으로 꺾음, -면 손등 쪽으로 젖힘
  cf?: [number, number, number]; // 손가락마다 따로 굽힘(0 검지, 1 가운데, 2 약지). 없으면 전부 c. 엄지는 가운데를 따라감
}

interface Anim {
  keys: Key[];
  dur: number;
  t: number;
  hitKeys?: Key[]; // 맞혔을 때 이걸로 바꿔 끼운다 (맞으면 얼굴에 막혀 손이 덜 넘어간다)
}

// 대기 자세: 손등이 바깥을 보게 옆으로 세우고, 손목은 곧게, 손가락은 쫙 편다
const REST_R: Key = { t: 1, p: [0.27, -0.2, -0.54], r: [0.0, 0.25, -1.25], c: 0.1 };
const REST_L: Key = { t: 1, p: [-0.27, -0.2, -0.54], r: [0.0, -0.25, 1.25], c: 0.1 };
// 잡은 채: 주먹 쥔 손등이 위·바깥을 본다
const HOLD_L: Key = { t: 1, p: [-0.1, -0.13, -0.6], r: [0.12, -0.15, 0.45], c: 1.1 };
// 좌클릭: 주먹을 꽉 쥐면서 앞으로 쭉 내민다
const GRAB_THRUST: Key = { t: 0.4, p: [-0.06, -0.12, -0.78], r: [0.12, -0.1, 0.4], c: 1.2 };
const CHARGE_R: Key = { t: 0, p: [0.36, -0.1, -0.32], r: [0.15, -0.5, -1.57], c: -0.2, w: -0.7 };

// ── 튜브 팔 ──────────────────────────────────
const SEGS = 18;
const RADIAL = 8;

class Hose {
  readonly mesh: THREE.Mesh;
  private geo = new THREE.BufferGeometry();
  private pos: Float32Array;
  private nrm: Float32Array;
  private pts: THREE.Vector3[] = [];
  private t = new THREE.Vector3();
  private n = new THREE.Vector3();
  private b = new THREE.Vector3();
  private d = new THREE.Vector3();

  constructor(
    parent: THREE.Object3D,
    private radius: number,
  ) {
    const count = (SEGS + 1) * (RADIAL + 1);
    this.pos = new Float32Array(count * 3);
    this.nrm = new Float32Array(count * 3);
    const idx: number[] = [];
    for (let i = 0; i < SEGS; i++) {
      for (let j = 0; j < RADIAL; j++) {
        const a = i * (RADIAL + 1) + j;
        const b = a + RADIAL + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    this.geo.setIndex(idx);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(this.nrm, 3).setUsage(THREE.DynamicDrawUsage));
    for (let i = 0; i <= SEGS; i++) this.pts.push(new THREE.Vector3());

    this.mesh = new THREE.Mesh(this.geo, toonMat(HOSE));
    this.mesh.frustumCulled = false;
    const outline = new THREE.Mesh(this.geo, outlineMat(OUTLINE));
    outline.frustumCulled = false;
    this.mesh.add(outline);
    parent.add(this.mesh);
  }

  // 3차 베지어 곡선을 따라 튜브를 다시 감는다
  update(p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3) {
    for (let i = 0; i <= SEGS; i++) {
      const u = i / SEGS;
      const a = (1 - u) ** 3;
      const b = 3 * (1 - u) ** 2 * u;
      const c = 3 * (1 - u) * u * u;
      const e = u ** 3;
      this.pts[i].set(
        a * p0.x + b * p1.x + c * p2.x + e * p3.x,
        a * p0.y + b * p1.y + c * p2.y + e * p3.y,
        a * p0.z + b * p1.z + c * p2.z + e * p3.z,
      );
    }
    // 평행 이동 프레임: 튜브가 비틀리지 않게
    this.t.subVectors(this.pts[1], this.pts[0]).normalize();
    this.n.set(0, 1, 0);
    if (Math.abs(this.t.y) > 0.9) this.n.set(1, 0, 0);
    this.n.addScaledVector(this.t, -this.n.dot(this.t)).normalize();
    for (let i = 0; i <= SEGS; i++) {
      const prev = this.pts[Math.max(0, i - 1)];
      const next = this.pts[Math.min(SEGS, i + 1)];
      this.t.subVectors(next, prev).normalize();
      this.n.addScaledVector(this.t, -this.n.dot(this.t)).normalize();
      this.b.crossVectors(this.t, this.n);
      // 어깨 쪽이 살짝 굵고 손목 쪽으로 가늘어진다
      const r = this.radius * (1.12 - 0.2 * (i / SEGS));
      for (let j = 0; j <= RADIAL; j++) {
        const ang = (j / RADIAL) * Math.PI * 2;
        this.d.copy(this.n).multiplyScalar(Math.cos(ang)).addScaledVector(this.b, Math.sin(ang));
        const k = (i * (RADIAL + 1) + j) * 3;
        this.pos[k] = this.pts[i].x + this.d.x * r;
        this.pos[k + 1] = this.pts[i].y + this.d.y * r;
        this.pos[k + 2] = this.pts[i].z + this.d.z * r;
        this.nrm[k] = this.d.x;
        this.nrm[k + 1] = this.d.y;
        this.nrm[k + 2] = this.d.z;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.normal.needsUpdate = true;
  }
}

// ── 장갑 ─────────────────────────────────────
interface Finger {
  knuckle: THREE.Object3D;
  bender: BendFinger;
  spread: number; // 펴졌을 때 부채꼴로 벌어지는 각도
  // 관성으로 휘는 양: 가속하면 뒤로 처지고, 멈추면 진행 방향으로 휘청 넘어갔다 돌아온다
  fx: number; // 손바닥 쪽
  fxv: number;
  fy: number; // 옆쪽
  fyv: number;
  curl: number;
  vel: number;
  k: number; // 손가락마다 스프링 세기가 달라 시차를 두고 출렁인다
  cap: number; // 이보다 더 굽지 않는다(쥔 물건에 닿으면 멈춤). 평소엔 크게
}

// 손가락은 손바닥 안쪽 깊이에서 시작해 뿌리가 파묻힌다 → 손바닥과 한 덩어리로 이어져 보인다
// 뿌리는 굵고 끝으로 갈수록 살짝 가늘어지는 손가락. 굵은 뿌리가 손바닥에 묻혀 이음새 없이 이어진다
function fingerShape(len: number, rBase: number, rTip: number) {
  const pts: THREE.Vector2[] = [new THREE.Vector2(0, -rBase * 0.9)];
  for (let i = 0; i <= 4; i++) {
    const a = -Math.PI / 2 + (i / 4) * (Math.PI / 2);
    pts.push(new THREE.Vector2(Math.cos(a) * rBase, Math.sin(a) * rBase * 0.9));
  }
  for (let i = 1; i <= 6; i++) {
    const u = i / 6;
    const e = u * u * (3 - 2 * u);
    pts.push(new THREE.Vector2(rBase + (rTip - rBase) * e, len * u));
  }
  for (let i = 1; i <= 6; i++) {
    const a = (i / 6) * (Math.PI / 2);
    pts.push(new THREE.Vector2(Math.max(1e-4, Math.cos(a) * rTip), len + Math.sin(a) * rTip));
  }
  // y축으로 돌려 만든 뒤 -z(손끝 방향)로 눕히고, 손등 쪽으로 살짝 납작하게
  return new THREE.LatheGeometry(pts, 12).rotateX(-Math.PI / 2).scale(1, 0.84, 1);
}
const FINGER_LEN = 0.088 * S;
const THUMB_LEN = 0.054 * S;
const FINGER_R: [number, number] = [0.026 * S, 0.0185 * S]; // 뿌리·끝 굵기(반지름)
const THUMB_R: [number, number] = [0.025 * S, 0.0185 * S];
const fingerBase = fingerShape(FINGER_LEN, ...FINGER_R);
const thumbBase = fingerShape(THUMB_LEN, ...THUMB_R);

// 관절 없이 통째로 휘는 손가락. 매 프레임 정점을 원호를 따라 굽혀서 주먹을 쥔다
class BendFinger {
  readonly mesh: THREE.Mesh;
  private geo: THREE.BufferGeometry;
  private p0: Float32Array;
  private n0: Float32Array;
  lastCurl = NaN; // 지금 휜 각도(쥔 물건과 닿는지 계산할 때 읽는다)
  lastSide = NaN;

  constructor(
    base: THREE.BufferGeometry,
    readonly len: number,
    mat: THREE.Material,
    readonly radius: [number, number] = FINGER_R,
  ) {
    this.geo = base.clone();
    this.p0 = (base.attributes.position.array as Float32Array).slice();
    this.n0 = (base.attributes.normal.array as Float32Array).slice();
    (this.geo.attributes.position as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    (this.geo.attributes.normal as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    const outline = new THREE.Mesh(this.geo, outlineMat(OUTLINE));
    outline.frustumCulled = false;
    this.mesh.add(outline);
  }

  // 지금 휜 손가락의 중심선 위 한 점(이 메시 기준). d = 뿌리에서 손끝 쪽 거리. bend와 같은 원호
  // curl·side를 주면 지금 자세 대신 그 각도로 휘었을 때
  center(d: number, out: THREE.Vector3, curl = this.lastCurl || 0, side = this.lastSide || 0) {
    const angle = Math.hypot(curl, side);
    const ux = angle > 1e-5 ? -side / angle : 0;
    const uy = angle > 1e-5 ? -curl / angle : -1;
    const k = angle / this.len;
    if (Math.abs(k) < 1e-4) return out.set(0, 0, -d);
    const dd = Math.min(d, this.len);
    const over = d - dd;
    const ph = k * dd;
    const cb = -(1 - Math.cos(ph)) / k - Math.sin(ph) * over;
    return out.set(-cb * ux, -cb * uy, -Math.sin(ph) / k - Math.cos(ph) * over);
  }

  // 그 자리 굵기(반지름). 손등 쪽으로 납작한 건 무시하고 조금 작게
  radiusAt(d: number) {
    const u = clamp(d / this.len, 0, 1);
    const e = u * u * (3 - 2 * u);
    return (this.radius[0] + (this.radius[1] - this.radius[0]) * e) * 0.92;
  }

  // curl: 손바닥 쪽(-y)으로 말리는 각도, side: 옆(-x)으로 휘는 각도 (라디안).
  // 두 값을 합친 방향으로 손가락 전체가 원호를 그리며 휜다
  bend(curl: number, side = 0) {
    if (Math.abs(curl - this.lastCurl) < 1e-3 && Math.abs(side - this.lastSide) < 1e-3) return;
    this.lastCurl = curl;
    this.lastSide = side;
    const pos = this.geo.attributes.position.array as Float32Array;
    const nrm = this.geo.attributes.normal.array as Float32Array;
    const angle = Math.hypot(curl, side);
    // u: 휘는 방향(단면 위의 단위 벡터), v: 그에 수직
    const ux = angle > 1e-5 ? -side / angle : 0;
    const uy = angle > 1e-5 ? -curl / angle : -1;
    const vx = -uy;
    const vy = ux;
    const k = angle / this.len; // 곡률
    for (let i = 0; i < pos.length; i += 3) {
      const x = this.p0[i];
      const y = this.p0[i + 1];
      const z = this.p0[i + 2];
      const d = -z; // 손가락 뿌리에서 끝 방향으로의 거리
      if (d <= 0 || Math.abs(k) < 1e-4) {
        pos[i] = x;
        pos[i + 1] = y;
        pos[i + 2] = z;
        nrm[i] = this.n0[i];
        nrm[i + 1] = this.n0[i + 1];
        nrm[i + 2] = this.n0[i + 2];
        continue;
      }
      const dd = Math.min(d, this.len);
      const over = d - dd; // 손끝 둥근 부분은 끝에서 곧게 이어 붙인다
      const ph = k * dd;
      const c = Math.cos(ph);
      const sn = Math.sin(ph);
      // 휘는 방향 기준 좌표 (a: 옆, b: 휘는 반대쪽)
      const a = x * vx + y * vy;
      const b = -(x * ux + y * uy);
      // 중심선 위치 + 휘는 축으로 돌린 단면
      const cb = -(1 - c) / k - sn * over;
      const cz = -sn / k - c * over;
      const b2 = cb + b * c;
      pos[i] = a * vx - b2 * ux;
      pos[i + 1] = a * vy - b2 * uy;
      pos[i + 2] = cz - b * sn;
      const nx0 = this.n0[i];
      const ny0 = this.n0[i + 1];
      const nz = this.n0[i + 2];
      const na = nx0 * vx + ny0 * vy;
      const nb = -(nx0 * ux + ny0 * uy);
      const nb2 = nb * c + nz * sn;
      nrm[i] = na * vx - nb2 * ux;
      nrm[i + 1] = na * vy - nb2 * uy;
      nrm[i + 2] = -nb * sn + nz * c;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.normal.needsUpdate = true;
  }
}
// 작고 납작한 손바닥 (손가락이 주인공)
const palmGeo = new THREE.SphereGeometry(0.05 * S, 16, 10).scale(0.95, 0.5, 0.85).translate(0, 0, -0.045 * S);
// 손목에 딱 붙는 얇은 말린 소매
const cuffGeo = mergeGeometries([
  new THREE.TorusGeometry(0.027 * S, 0.0075 * S, 8, 16).translate(0, 0, 0.006),
  new THREE.CylinderGeometry(0.03 * S, 0.026 * S, 0.026 * S, 14).rotateX(Math.PI / 2).translate(0, 0, -0.008),
]);

const _q = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _d = new THREE.Vector3();
const _t = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _p3 = new THREE.Vector3();
const _w = new THREE.Vector3();
const _qw = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _q4 = new THREE.Quaternion();
const _left = new THREE.Vector3(-1, 0, 0);
const _up = new THREE.Vector3(0, 1, 0);
const _q2 = new THREE.Quaternion();
const _mR = new THREE.Matrix4();
const _mL = new THREE.Matrix4();
const _ew = new THREE.Euler();
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _one = new THREE.Vector3(1, 1, 1);
const _white = new THREE.Color(GLOVE);
const _hot = new THREE.Color(GLOVE_HOT);
const _gold = new THREE.Color(GLOVE_FLASH);
const _red = new THREE.Color(GLOVE_RED);
const _redDeep = new THREE.Color(GLOVE_RED_DEEP);

class Hand {
  readonly root = new THREE.Object3D();
  readonly mat: THREE.MeshToonMaterial;
  readonly fingers: Finger[] = [];
  readonly thumb: THREE.Object3D;
  thumbCap = 9; // 엄지는 가운데 손가락을 따라 굽지만 이보다 더는 안 굽는다(쥔 물건에 닿으면 멈춤)
  readonly thumbBend: BendFinger;
  readonly pos = new THREE.Vector3(); // 애니메이션 위치
  readonly rot = new THREE.Vector3();
  readonly curlTargets: [number, number, number] = [0.3, 0.3, 0.3]; // 손가락마다 굽힘 목표
  get curlTarget() {
    return this.curlTargets[1];
  }
  set curlTarget(v: number) {
    this.curlTargets.fill(v);
  }
  anim: Anim | null = null;

  // 출렁임 상태
  readonly prevPos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly stretch = new THREE.Vector3();
  squash = 0;
  // 쥬스 기운: 물 채운 고무장갑처럼 손가락·손바닥이 법선 방향으로 빵빵하게 부푼다(셰이더에서, 단위 m)
  // sag = 아래쪽(화면 기준)이 물 무게로 더 처지는 정도, shine = 고무 반짝임
  readonly puff = { swell: { value: 0 }, sag: { value: 0 }, shine: { value: 0 } };
  puffK = 0; // 부푼 비율(평소 기운 = 1, 박동 때 더). 손바닥이 풍선처럼 둥글어지고 손가락이 쫙 벌어지며 펴진다
  private palm!: THREE.Mesh;
  private palmGeos: THREE.BufferGeometry[] = [];
  private palmBase: Float32Array[] = [];
  private palmNorm: Float32Array[] = [];
  private palmK = 0;
  // 손목 소맷단은 부풀지 않게 따로 둔 재질(색만 장갑 재질을 매 프레임 따라감)
  readonly cuffMat = uniqueToonMat(GLOVE);
  readonly elbow = new THREE.Vector3();
  readonly elbowVel = new THREE.Vector3();
  readonly shoulder: THREE.Vector3;
  readonly hose: Hose;
  private wobble = 0;
  private wobbleVel = 0;
  // 몸 반동: 점프·착지·대시 때 관성으로 늦게 따라오며 출렁이는 오프셋
  private readonly tipPrev = new THREE.Vector3();
  private readonly tipVel = new THREE.Vector3();
  private readonly tipAcc = new THREE.Vector3();
  private tipReady = 0;
  // 손목 관성: 손이 멈출 때 손 전체가 진행 방향으로 꺾였다 돌아온다
  snap = 0; // 동작이 정하는 손목 꺾임 (스냅)
  private wx = 0; // 손바닥 쪽
  private wxv = 0;
  private wy = 0; // 옆쪽
  private wyv = 0;
  readonly jig = new THREE.Vector3();
  readonly jigVel = new THREE.Vector3();
  // 시점을 돌릴 때 어깨(기준점)보다 늦게 따라오는 양: 손목(장갑), 팔꿈치. 화면 기준 좌표
  readonly trail = new THREE.Vector3();
  readonly elbowTrail = new THREE.Vector3();
  // 시점을 돌릴 때 손목 꺾임(라디안): x = 좌우(화면 세로축 기준), y = 위아래(화면 가로축 기준)
  readonly wristBend = new THREE.Vector2();
  readonly rigid = new THREE.Matrix4(); // 그린 자세에서 늘어남·찌그러짐만 뺀 행렬(다른 손이 따라 탈 때 기준)
  private readonly disp = new THREE.Vector3();

  constructor(
    readonly side: 1 | -1,
    parent: THREE.Object3D,
  ) {
    this.mat = uniqueToonMat(GLOVE);
    puffToon(this.mat, this.puff);
    const glove = { outline: OUTLINE, cast: false, receive: false, mat: this.mat };

    // 손바닥은 손마다 따로(부풀 때 손목 쪽이 좁아지게 꼭짓점을 직접 옮긴다)
    this.palm = toonMesh(palmGeo.clone(), GLOVE, glove);
    this.root.add(this.palm);
    this.palmGeos = [this.palm.geometry, (this.palm.children[0] as THREE.Mesh).geometry];
    this.palmBase = this.palmGeos.map((g) => (g.getAttribute('position').array as Float32Array).slice());
    this.palmNorm = this.palmGeos.map((g) => (g.getAttribute('normal').array as Float32Array).slice());
    const cuff = toonMesh(cuffGeo, GLOVE, { ...glove, mat: this.cuffMat });
    this.root.add(cuff);

    // 손가락을 부채꼴로 쫙 벌린다 (만화 장갑처럼)
    [0.03, 0, -0.03].forEach((x, i) => {
      const knuckle = new THREE.Object3D();
      knuckle.position.set(-x * S * side, 0, -0.045 * S);
      const spread = x * side * 16;
      knuckle.rotation.y = spread;
      const bender = new BendFinger(fingerBase, FINGER_LEN, this.mat);
      knuckle.add(bender.mesh);
      if (i === 1) knuckle.scale.z = 1.06;
      this.root.add(knuckle);
      this.fingers.push({ knuckle, bender, spread, curl: 0.1, vel: 0, k: 420 - i * 60, fx: 0, fxv: 0, fy: 0, fyv: 0, cap: 9 });
    });
    this.thumb = new THREE.Object3D();
    this.thumb.position.set(-side * 0.03 * S, -0.002, -0.03 * S);
    this.thumb.rotation.set(0, side * 1.1, side * 0.3); // 엄지도 옆으로 크게 벌린다
    this.thumbBend = new BendFinger(thumbBase, THUMB_LEN, this.mat, THUMB_R);
    this.thumb.add(this.thumbBend.mesh);
    this.root.add(this.thumb);

    // 장갑 외곽선도 같이 부푼다(다른 데 쓰는 공용 외곽선 재질 대신 이 손 전용)
    const shared = outlineMat(OUTLINE);
    const own = puffOutline(this.puff);
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh && o.material === shared && o.parent !== cuff) o.material = own;
    });

    this.root.matrixAutoUpdate = false;
    parent.add(this.root);

    this.shoulder = new THREE.Vector3(side * 0.5, -0.46, -0.08);
    this.hose = new Hose(parent, 0.021);
  }

  // 손바닥을 풍선처럼: 손끝 쪽은 넓고 두껍게, 손목 쪽은 소맷단 굵기로 곧게 좁아진다
  // (통째로 키우면 손목 쪽이 소맷단 밖으로 불룩 튀어나왔음)
  private inflatePalm(pk: number) {
    if (Math.abs(pk - this.palmK) < 0.003) return;
    this.palmK = pk;
    const zc = -0.045 * S; // 손바닥 구 중심
    const rz = 0.05 * S * 0.85;
    this.palmGeos.forEach((g, gi) => {
      const b = this.palmBase[gi];
      const bn = this.palmNorm[gi];
      const a = g.getAttribute('position') as THREE.BufferAttribute;
      const na = g.getAttribute('normal') as THREE.BufferAttribute;
      const p = a.array as Float32Array;
      const n = na.array as Float32Array;
      for (let i = 0; i < p.length; i += 3) {
        const u = (b[i + 2] - zc) / rz; // -1 손끝 쪽 ~ +1 손목 쪽
        const t = Math.min(1, Math.max(0, (u + 0.3) / 1.3));
        const w = 1 - t * t * (3 - 2 * t); // 손목 쪽으로 갈수록 0
        const sx = 1 + 0.6 * pk * w;
        const sy = 1 + 0.45 * pk * w;
        p[i] = b[i] * sx;
        p[i + 1] = b[i + 1] * sy;
        p[i + 2] = b[i + 2] - 0.012 * pk * (1 - t); // 손끝 쪽만 조금 앞으로
        // 법선은 늘인 만큼 반대로(구 이음매에서 갈라지지 않게 다시 계산하지 않음)
        const nx = bn[i] / sx;
        const ny = bn[i + 1] / sy;
        const nz = bn[i + 2];
        const l = Math.hypot(nx, ny, nz) || 1;
        n[i] = nx / l;
        n[i + 1] = ny / l;
        n[i + 2] = nz / l;
      }
      a.needsUpdate = true;
      na.needsUpdate = true;
    });
  }

  kick(v: THREE.Vector3) {
    this.elbowVel.add(v);
  }

  // 몸의 속도 변화(카메라 기준)를 받아 반대 방향으로 밀린다 = 관성
  inertia(dv: THREE.Vector3) {
    const h = tuning.hands;
    this.jigVel.addScaledVector(dv, -h.jiggle * 0.16);
    this.elbowVel.addScaledVector(dv, -h.jiggle * 0.16 * h.elbowLag);
  }

  update(dt: number) {
    if (dt <= 0) {
      this.compose(); // 히트스톱 중엔 출렁임도 멈춘다
      return;
    }
    // 반동 스프링: 손마다 세기가 조금 달라 양손이 엇박으로 출렁인다
    // 스프링은 잘게 쪼개서 적분한다: 프레임이 튀어도 터지지 않게
    const n = Math.min(12, Math.ceil(dt / (1 / 120)));
    const sd = dt / n;
    const h = tuning.hands;
    const k = h.stiffness * (this.side > 0 ? 1 : 0.85);
    for (let i = 0; i < n; i++) {
      this.jigVel.addScaledVector(this.jig, -k * sd).multiplyScalar(Math.exp(-h.damping * sd));
      this.jig.addScaledVector(this.jigVel, sd);
    }

    // 속도 → 늘어남 (부드럽게). 반동까지 포함한 실제 화면 위치 기준
    this.offset(this.disp);
    this.vel.subVectors(this.disp, this.prevPos).divideScalar(dt);
    this.prevPos.copy(this.disp);
    const q = _q.setFromEuler(_e.set(this.rot.x, this.rot.y, this.rot.z, 'YXZ'));
    _v.copy(this.vel).applyQuaternion(_qi.copy(q).invert()).multiplyScalar(0.07);
    if (_v.length() > 0.45) _v.setLength(0.45);
    this.stretch.lerp(_v, 1 - Math.exp(-22 * dt));
    this.squash = damp(this.squash, 0, 9, dt);

    // 손목 젤리: 속도에 끌려 살짝 뒤틀렸다 돌아온다
    // 손가락 가운데 점의 가속도 (손 회전까지 포함) → 손 기준 좌표로
    _v.set(0, 0, -0.1).applyQuaternion(q).add(this.disp);
    if (this.tipReady > 0) {
      _a.subVectors(_v, this.tipPrev).divideScalar(dt);
      if (this.tipReady > 1) this.tipAcc.subVectors(_a, this.tipVel).divideScalar(dt).applyQuaternion(_qi);
      this.tipVel.copy(_a);
    }
    this.tipPrev.copy(_v);
    this.tipReady = Math.min(2, this.tipReady + 1);
    const flex = tuning.hands.fingerFlex * 0.0065;
    // 카툰식: 빨라질 때(가속도와 속도가 같은 방향)는 거의 안 휘고,
    // 느려질 때(반대 방향)만 진행 방향으로 크게 휘청 넘어간다
    _w.copy(this.tipVel).applyQuaternion(_qi);
    const drag = tuning.hands.fingerDrag;
    const ax = clamp(this.tipAcc.x, -600, 600) * (this.tipAcc.x * _w.x < 0 ? 1 : drag);
    const ay = clamp(this.tipAcc.y, -600, 600) * (this.tipAcc.y * _w.y < 0 ? 1 : drag);

    // 손가락 스프링
    for (let i = 0; i < n; i++) {
      this.wobbleVel += (-this.wobble * 260 - this.wobbleVel * 11 - this.stretch.x * 360) * sd;
      this.wobble = clamp(this.wobble + this.wobbleVel * sd, -0.6, 0.6);
      for (let fi = 0; fi < this.fingers.length; fi++) {
        const f = this.fingers[fi];
        f.vel += ((this.curlTargets[fi] - f.curl) * f.k - f.vel * 13) * sd;
        f.curl = clamp(f.curl + f.vel * sd, -0.6, Math.min(1.3, f.cap));
        if (f.curl >= f.cap && f.vel > 0) f.vel = 0;
        // 관성: 가속도 반대쪽으로 휜다 (+y로 가속 → 손바닥 쪽으로 처짐, +x로 가속 → -x로 처짐)
        const fk = f.k * 0.6;
        const fc = 2 * Math.sqrt(fk) * 0.3; // 덜 감쇠시켜서 한두 번 출렁이게
        f.fxv += (ay * fk * flex - f.fx * fk - f.fxv * fc) * sd;
        f.fx = clamp(f.fx + f.fxv * sd, -1.2, 1.2);
        f.fyv += (ax * fk * flex - f.fy * fk - f.fyv * fc) * sd;
        f.fy = clamp(f.fy + f.fyv * sd, -0.9, 0.9);
      }
      // 손목: 손가락보다 빨리 반응한다 → 손이 먼저 꺾이고 손가락이 한 박자 뒤 휘청 (2단 채찍)
      const wk = 340;
      const wc = 2 * Math.sqrt(wk) * 0.35;
      const wg = tuning.hands.wristFlex * 0.004;
      this.wxv += (ay * wk * wg - this.wx * wk - this.wxv * wc) * sd;
      this.wx = clamp(this.wx + this.wxv * sd, -0.8, 0.8);
      this.wyv += (ax * wk * wg - this.wy * wk - this.wyv * wc) * sd;
      this.wy = clamp(this.wy + this.wyv * sd, -0.6, 0.6);
    }
    // 물 채운 고무장갑: 손바닥은 풍선처럼 둥글게(특히 두께), 손가락은 빵빵해져 잘 안 굽고 쫙 벌어진다
    const pk = Math.max(0, this.puffK);
    // 두께를 많이 키우면 1인칭에서 앞으로 뻗은 손가락이 손바닥 뒤로 가려진다 → 두께는 조금, 폭을 넓게
    this.inflatePalm(pk);
    const stiff = 1 - Math.min(0.65, 0.65 * pk);
    for (const f of this.fingers) {
      const curl = f.curl * stiff;
      // 뿌리에서 조금 꺾이고, 나머지는 손가락 전체가 둥글게 말린다 + 관성으로 휨
      f.knuckle.rotation.x = -curl * 0.45;
      const loose = 1 - clamp(curl, 0, 1) * 0.8; // 주먹 쥐면 덜 흐느적
      f.bender.bend(curl * 2.3 + f.fx * loose, f.fy * loose);
      // 주먹 쥘수록 부채꼴이 모인다. 부풀면 더 벌어진다
      f.knuckle.rotation.y = f.spread * (1 - clamp(curl, 0, 1) * 0.8) * (1 + 0.55 * pk);
    }
    const tc = clamp(Math.min(this.fingers[1].curl, this.thumbCap), -0.3, 1.2) * stiff;
    this.thumb.rotation.x = -tc * 0.5;
    this.thumbBend.bend(Math.max(0, tc) * 1.4);
    this.thumb.rotation.y = this.side * (1.1 - clamp(tc, 0, 1) * 0.6 + 0.6 * pk);

    // 팔꿈치 스프링: 어깨와 손목 사이에서 처지고, 늦게 따라오며 출렁인다
    _t.lerpVectors(this.shoulder, this.disp, 0.5);
    _t.y -= 0.07;
    _t.x += this.side * 0.05;
    for (let i = 0; i < n; i++) {
      this.elbowVel.addScaledVector(_a.subVectors(_t, this.elbow), 150 * sd);
      this.elbowVel.multiplyScalar(Math.exp(-7 * sd));
      this.elbow.addScaledVector(this.elbowVel, sd);
    }

    this.compose();
  }

  // 화면 위치 = 애니메이션 위치 + 반동. 반동은 멀어질수록 부드럽게 덜 가서 벽에 부딪힌 듯 멈추지 않는다
  // trail(시점 돌릴 때 끌려가는 양)은 그리는 위치에만 더한다. 속도 계산(늘어남·손가락 출렁임)과 팔꿈치 목표에는 빼야
  // 손이 비틀리지 않고 좌우로만 살랑이며, 팔꿈치는 제자리라 호스 팔이 꼬리처럼 휜다
  private offset(out: THREE.Vector3, withTrail = false) {
    const L = 0.1;
    const m = this.jig.length();
    const g = m > 1e-5 ? (Math.tanh(m / L) * L) / m : 1;
    out.copy(this.pos).addScaledVector(this.jig, g);
    return withTrail ? out.add(this.trail) : out;
  }

  // 애니메이션 자세만(출렁임·젤리·늘어남 없이)의 행렬
  baseMatrix(out: THREE.Matrix4) {
    _q.setFromEuler(_e.set(this.rot.x, this.rot.y, this.rot.z, 'YXZ'));
    _qw.setFromEuler(_ew.set(-this.snap, 0, 0));
    return out.compose(this.pos, _q2.copy(_q).multiply(_qw), _one);
  }

  // 다른 손이 기준 자세에서 벗어난 만큼(delta)을 이 손도 그대로 따라간다. k = 섞는 정도(0~1)
  // 쥬스 캔 딸 때: 양손이 따로 출렁이면 검지가 따개에서 벗어나 보여서, 오른손이 캔 든 왼손에 올라탄다
  ride(delta: THREE.Matrix4, k: number) {
    this.baseMatrix(_mR).premultiply(delta);
    const e = this.root.matrix.elements;
    const t = _mR.elements;
    for (let i = 0; i < 16; i++) e[i] += (t[i] - e[i]) * k;
    this.root.matrixWorldNeedsUpdate = true;
    // 팔도 옮긴 손목에 다시 잇는다
    const at = _d.setFromMatrixPosition(this.root.matrix);
    const back = _b.set(0, 0, 1).transformDirection(this.root.matrix);
    const elbow = _t.addVectors(this.elbow, this.elbowTrail);
    _a.subVectors(elbow, at).normalize();
    _p2.copy(at).addScaledVector(back, 0.06).addScaledVector(_a, 0.07);
    _p3.copy(at).addScaledVector(back, 0.015);
    this.hose.update(this.shoulder, elbow, _p2, _p3);
  }

  // 위치·회전 + 속도 방향 늘어남 + 맞을 때 찌그러짐을 행렬 하나로
  compose() {
    const flop = clamp(this.jigVel.y * 0.5, -0.5, 0.5); // 위아래로 흔들릴 때 손목이 낭창하게 꺾인다
    const q = _q.setFromEuler(_e.set(this.rot.x - flop, this.rot.y + this.wobble * 0.5, this.rot.z + this.wobble * 0.3, 'YXZ'));
    const s = this.stretch.length();
    _m.identity();
    if (s > 1e-4) {
      const d = _d.copy(this.stretch).divideScalar(s);
      const k = s * 0.45;
      // (1-k)I + (s+k)ddᵀ : d 방향으로 늘이고 나머지는 살짝 홀쭉하게
      const a = 1 - k;
      const b = s + k;
      _m.set(
        a + b * d.x * d.x, b * d.x * d.y, b * d.x * d.z, 0,
        b * d.y * d.x, a + b * d.y * d.y, b * d.y * d.z, 0,
        b * d.z * d.x, b * d.z * d.y, a + b * d.z * d.z, 0,
        0, 0, 0, 1,
      );
    }
    const sq = this.squash;
    _m2.makeScale(1 + sq * 0.3, 1 - sq * 0.35, 1 - sq * 0.12);
    _m.multiply(_m2);
    const at = this.offset(this.disp, true);
    // 손목 꺾임은 장갑에만 (팔 호스 방향은 그대로) — 원점이 소맷단이라 손목을 축으로 돈다
    _qw.setFromEuler(_ew.set(-(this.wx + this.snap), this.wy, 0));
    // 시점을 돌릴 때 손목 꺾임: 손끝 방향과 꺾을 방향(화면 왼쪽·위)에 모두 수직인 축으로 돌린다
    // → 장갑이 어느 쪽을 향하든 비틀리거나 뒤집히지 않고 손끝만 좌우·위아래로 꺾인다
    // 손끝이 이미 꺾을 방향을 보고 있으면(쥬스 캔 딸 때처럼 손끝이 왼쪽) 축이 시선 방향이 되어 손이 시계바늘처럼 위아래로 돈다
    // → 두 방향이 어긋난 정도(외적 길이 = sin)만큼만 꺾는다. 손끝이 앞을 보는 평소 자세는 거의 1이라 그대로
    const tip = _d.set(0, 0, -1).applyQuaternion(q);
    _q3.identity();
    if (Math.abs(this.wristBend.x) > 1e-4) {
      const ax = _p3.crossVectors(tip, _left);
      const k = ax.length();
      if (k > 1e-3) _q3.setFromAxisAngle(ax.divideScalar(k), this.wristBend.x * k);
    }
    if (Math.abs(this.wristBend.y) > 1e-4) {
      const ax = _p3.crossVectors(tip, _up);
      const k = ax.length();
      if (k > 1e-3) _q3.premultiply(_q4.setFromAxisAngle(ax.divideScalar(k), this.wristBend.y * k));
    }
    this.rigid.compose(at, _q2.copy(_q3).multiply(q).multiply(_qw), _one);
    this.root.matrix.copy(this.rigid).multiply(_m);
    this.root.matrixWorldNeedsUpdate = true;

    // 팔: 어깨 → 팔꿈치 → 손목(장갑 소맷단 안쪽)
    const back = _b.set(0, 0, 1).applyQuaternion(q);
    // 손목에서 살짝 꺾여 팔꿈치 쪽으로 자연스럽게 이어지게
    const elbow = _t.addVectors(this.elbow, this.elbowTrail);
    _a.subVectors(elbow, at).normalize();
    _p2.copy(at).addScaledVector(back, 0.06).addScaledVector(_a, 0.07);
    _p3.copy(at).addScaledVector(back, 0.015);
    this.hose.update(this.shoulder, elbow, _p2, _p3);
  }
}

type Puff = { swell: { value: number }; sag: { value: number }; shine: { value: number } };

// 장갑 툰 재질에 '물 채운 고무장갑' 부풂을 끼운다: 화면 기준 법선 방향으로 밀어내고(아래쪽은 sag만큼 더),
// 고무처럼 위쪽에 또렷한 반짝임 한 점. 값이 0이면 평소와 똑같다
function puffToon(m: THREE.MeshToonMaterial, u: Puff) {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uSwell = u.swell;
    sh.uniforms.uSag = u.sag;
    sh.uniforms.uShine = u.shine;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uSwell;\nuniform float uSag;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        if (uSwell > 0.0) {
          vec3 swN = normalize(transformedNormal);
          mvPosition.xyz += swN * uSwell * (1.0 + uSag * max(0.0, -swN.y));
          gl_Position = projectionMatrix * mvPosition;
        }`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uShine;')
      .replace(
        '#include <opaque_fragment>',
        `if (uShine > 0.0) {
          float hl = dot(normalize(normal), normalize(vec3(-0.4, 0.75, 1.0)));
          float aa = fwidth(hl);
          outgoingLight = mix(outgoingLight, vec3(1.0, 0.94, 0.92), uShine * 0.85 * smoothstep(0.955 - aa, 0.955 + aa, hl));
        }
        #include <opaque_fragment>`,
      );
  };
  m.customProgramCacheKey = () => 'puffGlove';
}

// 부푸는 장갑 전용 외곽선(공용 외곽선 셰이더와 같고, 같은 만큼 부풂)
function puffOutline(u: Puff) {
  return regOutline(
    new THREE.ShaderMaterial({
      uniforms: { thickness: { value: OUTLINE }, color: { value: new THREE.Color(0x15151a) }, uSwell: u.swell, uSag: u.sag },
      vertexShader: /* glsl */ `
        uniform float thickness;
        uniform float uSwell;
        uniform float uSag;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vec3 vn = normalize(normalMatrix * normal);
          float d = -mv.z;
          mv.xyz += vn * (thickness * clamp(d * 0.3, 0.7, 3.0) + uSwell * (1.0 + uSag * max(0.0, -vn.y)));
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 color;
        void main() { gl_FragColor = vec4(color, 1.0); }
      `,
      side: THREE.BackSide,
    }),
  );
}
const _c = new THREE.Color();

// 잡은 손: 화면에 붙은 손 장면에서 시선을 위아래로 돌린 만큼 반대로 돌려, 세상에 있는 멱살 자리에 머물게 한다
// (잡은 상대는 가슴 높이에 그대로인데 손만 시선을 따라 올라가면 빈손으로 떠 보였음)
const _pk: Key = { t: 1, p: [0, 0, 0], r: [0, 0, 0], c: 0 };
function pitchKey(k: Key, pitch: number, reach = 1): Key {
  const c = Math.cos(-pitch);
  const s = Math.sin(-pitch);
  const [x, y] = k.p;
  const z = k.p[2] * Math.min(1.3, Math.max(0.55, reach));
  _pk.p[0] = x;
  _pk.p[1] = y * c - z * s;
  _pk.p[2] = y * s + z * c;
  _pk.r[0] = k.r[0] - pitch;
  _pk.r[1] = k.r[1];
  _pk.r[2] = k.r[2];
  _pk.c = k.c;
  _pk.cf = k.cf;
  _pk.w = k.w;
  return _pk;
}

// 2차원 감쇠 스프링 한 걸음
function spring(p: THREE.Vector2, v: THREE.Vector2, tx: number, ty: number, k: number, c: number, dt: number) {
  v.x += ((tx - p.x) * k - v.x * c) * dt;
  v.y += ((ty - p.y) * k - v.y * c) * dt;
  p.x += v.x * dt;
  p.y += v.y * dt;
}

// 키 사이를 허밋 곡선으로 잇는다. 중간 키(맞는 순간 등)는 속도를 유지한 채 통과하고,
// 처음·끝·hold 키에서만 멈춘다 → 휘두르다 중간에 멈칫하지 않는다
function slope(keys: Key[], k: number, get: (key: Key) => number) {
  if (k <= 0 || k >= keys.length - 1 || keys[k].hold) return 0;
  const a = keys[k - 1];
  const b = keys[k + 1];
  return (get(b) - get(a)) / Math.max(1e-4, b.t - a.t);
}

function sample(keys: Key[], t: number, out: Key) {
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1].t) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const h = Math.max(1e-4, b.t - a.t);
  const u = clamp((t - a.t) / h, 0, 1);
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  const herm = (get: (key: Key) => number) =>
    h00 * get(a) + h10 * h * slope(keys, i, get) + h01 * get(b) + h11 * h * slope(keys, i + 1, get);
  for (let j = 0; j < 3; j++) {
    out.p[j] = herm((k) => k.p[j]);
    out.r[j] = herm((k) => k.r[j]);
  }
  out.c = herm((k) => k.c);
  const cf = out.cf!;
  for (let j = 0; j < 3; j++) cf[j] = herm((k) => (k.cf ? k.cf[j] : k.c));
  out.w = herm((k) => k.w ?? 0);
  return out;
}

const tmp: Key = { t: 0, p: [0, 0, 0], r: [0, 0, 0], c: 0, w: 0, cf: [0, 0, 0] };

const _tq = new THREE.Quaternion();
const _te = new THREE.Euler();
const _tm = new THREE.Matrix4();

export { REST_L, REST_R };

// 키 자세(위치·회전·손목 꺾기)의 장갑 행렬. 출렁임·젤리·늘어남은 없음
export function keyMatrix(k: Key, out: THREE.Matrix4) {
  _q.setFromEuler(_e.set(k.r[0], k.r[1], k.r[2], 'YXZ'));
  _qw.setFromEuler(_ew.set(-(k.w ?? 0), 0, 0));
  return out.compose(_v.set(k.p[0], k.p[1], k.p[2]), _q2.copy(_q).multiply(_qw), _one);
}

export class Hands {
  readonly rig = new THREE.Object3D();
  holdReach = 1; // 잡은 상대 몸 앞면까지 거리 ÷ 평소 거리(0.85m). 잡은 팔이 이만큼 줄고 는다
  pitch = 0; // 시선 위아래(라디안, 위가 +). 잡은 손은 이만큼 반대로 돌려 잡은 상대 자리에 머문다
  readonly right: Hand;
  readonly left: Hand;
  private holding = false;
  struggle = 0; // 잡은 적이 버둥대는 세기 → 왼손이 끌려다닌다
  private charging = 0; // 차지 진행도 0~1
  private isCharging = false;
  private flashT = 0;
  // 손 고정(쥬스 캔 딸 때): 왼손의 기준 자세를 넣어 두면
  // ① 시점을 돌려도 손목이 꺾이지 않고 ② 오른손이 왼손이 그 자세에서 벗어난 만큼(출렁임·들림·아직 덜 온 것) 그대로 따라간다
  // 오른손 동작은 이 자세의 왼손(캔) 기준으로 짜 둔다 → 누른 순간 왼손이 출렁이던 중이어도 검지가 따개에서 안 어긋남
  steady: Key | null = null;
  private steadyK = 0;
  // 풀리는 동안에는 마지막 순간의 어긋남(왼손이 기준 자세에서 벗어난 만큼)을 고정해 두고 서서히 뺀다
  // (기준을 바로 바꾸면 오른손이 튀고, 계속 따라가면 곧바로 마시기 시작할 때 오른손이 입 쪽으로 끌려감)
  private readonly steadyDelta = new THREE.Matrix4();
  superGlow = 0; // 필살 버프(0~1): 오른손이 빨갛게 달아올라 부어서 심장 박동에 맞춰 뛴다
  // 부푼 정도는 감쇠 약한 스프링: 심장이 뛸 때마다 걷어차면 물 찬 풍선처럼 출렁이며 가라앉는다
  private puffX = 0;
  private puffV = 0;
  private dubT = -1; // 두 번째 '쿵'까지 남은 시간
  beat() {
    this.puffV += tuning.super.swellBeat * 17;
    this.dubT = 0.17; // 심장 소리와 같은 간격
  }
  private bobT = 0;
  private bobAmt = 0;
  private look = new THREE.Vector2(); // 부드럽게 거른 시점 회전 속도(라디안/초)
  // 시점 흔들림: 어깨(기준점)는 거의 고정, 손목 꺾임은 출렁이는 스프링
  private swP = new THREE.Vector2();
  private swV = new THREE.Vector2();
  private bend = new THREE.Vector2();
  private bendV = new THREE.Vector2();
  private prevBodyVel = new THREE.Vector3();
  private hasBodyVel = false;
  private _dv = new THREE.Vector3();
  private pendingDv = new THREE.Vector3(); // 한 프레임에 몰아서 주지 않고 몇 프레임에 나눠 준다

  constructor(scene: THREE.Scene) {
    scene.add(this.rig);
    this.right = new Hand(1, this.rig);
    this.left = new Hand(-1, this.rig);
    for (const [h, k] of [
      [this.right, REST_R],
      [this.left, REST_L],
    ] as const) {
      h.pos.set(...k.p);
      h.prevPos.copy(h.pos);
      h.rot.set(...k.r);
      h.curlTarget = k.c;
      h.elbow.lerpVectors(h.shoulder, h.pos, 0.5);
      h.compose();
    }
  }

  // 왼손이 쉴 때 돌아갈 자세를 바꾼다(쥬스 캔을 든 자세 등). null이면 원래대로
  leftPose: Key | null = null;

  // 바깥(쥬스 캔 등)에서 손 동작을 튼다
  pose(side: 'left' | 'right', keys: Key[], dur: number) {
    this.play(side === 'left' ? this.left : this.right, keys, dur);
  }

  // 손가락 끝(손끝 둥근 부분 바깥쪽)의 장갑 기준 위치. curl = 그 손가락 굽힘. 손목 꺾임·출렁임은 빼고 계산
  tipLocal(side: 'left' | 'right', idx: number, curl: number, out: THREE.Vector3) {
    const h = side === 'left' ? this.left : this.right;
    const f = h.fingers[idx];
    _tq.setFromEuler(_te.set(-curl * 0.45, f.spread * (1 - clamp(curl, 0, 1) * 0.8), 0));
    _tm.compose(f.knuckle.position, _tq, f.knuckle.scale);
    const b = f.bender;
    return b.center(b.len + b.radiusAt(b.len) * 0.9, out, curl * 2.3, 0).applyMatrix4(_tm);
  }

  get busyRight() {
    return !!this.right.anim;
  }

  private play(h: Hand, keys: Key[], dur: number, hitKeys?: Key[]) {
    // 첫 키를 현재 자세로 바꿔 끊김 없이 이어지게 한다
    const first: Key = { t: 0, p: [h.pos.x, h.pos.y, h.pos.z], r: [h.rot.x, h.rot.y, h.rot.z], c: h.curlTarget, w: h.snap, cf: [...h.curlTargets] };
    h.anim = {
      keys: [first, ...keys.filter((k) => k.t > 0)],
      dur,
      t: 0,
      hitKeys: hitKeys && [first, ...hitKeys.filter((k) => k.t > 0)],
    };
  }

  // 오른손 싸대기 (정타 / 손등치기). contact = 손이 화면 가운데를 지나는 시점(0~1)
  slap(back: boolean, swingDur: number, contact: number) {
    // 맞는 시각은 그대로 두고, 휘두른 뒤 돌아오는 시간만 늘린다
    const dur = swingDur * 1.5;
    const c = contact / 1.5;
    // 뒤로 젖힘 → 가운데(맞는 순간) → 휘두른 끝. 끝 자세만 맞았는지에 따라 다르다
    // 손목 스냅: 팔이 뻗어 나가는 동안 손목은 뒤로 젖힌 채 끌려오다가(lag),
    // 맞기 직전 마지막 순간에 안쪽으로 확 꺾여 손끝 속도를 최대로 만든다.
    // 정타는 손바닥이 앞장서니 +쪽, 손등치기는 손등이 앞장서니 -쪽으로 꺾는다
    const [windup, lag, contactKey, hitEnd, missEnd]: Key[] = back
      ? [
          // 손등치기: 왼쪽으로 젖혔다가 오른쪽으로
          { t: c * 0.5, p: [-0.36, -0.04, -0.34], r: [0.15, 0.55, -1.57], c: 0, hold: true, w: 0.65 },
          { t: c * 0.82, p: [-0.14, -0.06, -0.56], r: [0.12, 0.2, -1.57], c: 0, w: 0.6 },
          { t: c, p: [0.0, -0.07, -0.64], r: [0.1, -0.05, -1.57], c: -0.15, w: -0.35 },
          { t: c + 0.3, p: [0.5, -0.3, -0.54], r: [0.05, -0.75, -1.45], c: 0, hold: true, w: -0.1 },
          // 헛치면 막아 주는 게 없어 손목까지 끝까지 꺾여 손이 오른쪽으로 눕는다
          { t: c + 0.34, p: [0.58, -0.33, -0.5], r: [0.0, -1.15, -1.45], c: 0.05, hold: true, w: -1.0 },
        ]
      : [
          // 정타: 오른쪽으로 젖혔다가 왼쪽으로
          { t: c * 0.5, p: [0.54, -0.02, -0.28], r: [0.15, -0.55, -1.57], c: -0.1, hold: true, w: -0.65 },
          { t: c * 0.82, p: [0.18, -0.06, -0.56], r: [0.12, -0.2, -1.57], c: -0.1, w: -0.6 },
          { t: c, p: [0.02, -0.07, -0.64], r: [0.1, 0.05, -1.57], c: -0.1, w: 0.35 },
          // 맞으면 얼굴에 막혀 손목이 덜 꺾인 채 세워져 끝난다
          { t: c + 0.3, p: [-0.48, -0.3, -0.56], r: [0.05, 0.75, -1.45], c: 0, hold: true, w: 0.1 },
          // 헛치면 손목까지 끝까지 꺾여 손이 왼쪽으로 눕는다
          { t: c + 0.34, p: [-0.56, -0.34, -0.5], r: [0.0, 1.15, -1.4], c: 0.05, hold: true, w: 1.0 },
        ];
    this.play(this.right, [windup, lag, contactKey, missEnd, { ...REST_R }], dur, [windup, lag, contactKey, hitEnd, { ...REST_R }]);
  }

  chargeStart() {
    this.isCharging = true;
    this.play(this.right, [{ ...CHARGE_R, t: 1 }], 0.12);
  }

  chargeLevel(c: number) {
    this.charging = c;
  }

  // 차지 싸대기 발사. contact 시점에 손바닥이 얼굴 위치를 지난다.
  chargeRelease(dur: number, contact: number) {
    this.isCharging = false;
    this.charging = 0;
    this.play(
      this.right,
      [
        { t: contact * 0.7, p: [0.2, -0.07, -0.56], r: [0.12, -0.2, -1.57], c: -0.2, w: -0.6 }, // 손목은 아직 젖힌 채
        { t: contact, p: [0.02, -0.06, -0.66], r: [0.1, 0.05, -1.57], c: -0.2, w: 0.4 }, // 마지막 순간 스냅
        // 풀스윙: 왼쪽 아래 끝까지 휘둘러 나갔다가 돌아온다
        { t: contact + 0.28, p: [-0.5, -0.32, -0.54], r: [0.05, 0.9, -1.4], c: 0, hold: true, w: 0.5 },
        { ...REST_R },
      ],
      dur,
    );
    this.right.kick(new THREE.Vector3(0.6, 0.5, 0));
  }

  chargeCancel() {
    this.isCharging = false;
    this.charging = 0;
    this.play(this.right, [{ ...REST_R }], 0.15);
  }

  flash() {
    this.flashT = 0.18;
  }

  // 오른손 장갑 자리(손 장면 좌표)
  gloveWorld(out: THREE.Vector3) {
    return this.right.root.getWorldPosition(out);
  }

  // 맞히는 순간: 손이 납작하게 찌그러지고 팔이 출렁인다
  impact(strength: number) {
    const h = this.right;
    // 맞혔으면 휘두른 끝 자세를 '막힌' 쪽으로 바꾼다 (히트스톱 중이라 바뀌는 순간이 안 보인다)
    if (h.anim?.hitKeys) {
      h.anim.keys = h.anim.hitKeys;
      h.anim.hitKeys = undefined;
    }
    h.squash = Math.max(h.squash, 0.35 + strength * 0.65);
    h.kick(new THREE.Vector3(rand(-1, 1), 0.6 + strength, rand(-0.5, 0.5)).multiplyScalar(0.8 + strength * 2.2));
    for (const f of h.fingers) f.vel -= 8 + strength * 22;
  }

  grab() {
    this.holding = true;
    // 잡는 순간의 시선 높이만큼 돌려 둔다(끝나고 잡은 자세로 넘어갈 때 손이 미끄러지지 않게)
    const tk = pitchKey(GRAB_THRUST, this.pitch);
    const thrust: Key = { ...tk, t: 0.5, p: [...tk.p], r: [...tk.r] };
    const hk = pitchKey(HOLD_L, this.pitch);
    this.play(this.left, [thrust, { ...hk, p: [...hk.p], r: [...hk.r] }], 0.2);
    this.left.kick(new THREE.Vector3(0.3, 0.2, -1.6));
  }

  grabMiss() {
    this.play(
      this.left,
      [
        { ...GRAB_THRUST },
        { t: 0.62, p: [-0.07, -0.13, -0.74], r: [0.12, -0.1, 0.4], c: 1.15 }, // 허공을 꽉 쥔 채 잠깐 멈춤
        { ...REST_L },
      ],
      0.42,
    );
    this.left.kick(new THREE.Vector3(0.3, 0.2, -1.6));
  }

  // 성한 적을 잡으려다 뿌리쳐짐
  shrugged() {
    this.play(
      this.left,
      [
        { ...GRAB_THRUST, t: 0.3 },
        { t: 0.5, p: [-0.34, -0.32, -0.26], r: [0.5, -0.5, 0.9], c: 0.4 },
        { ...REST_L },
      ],
      0.42,
    );
    this.left.kick(new THREE.Vector3(-1.2, -0.8, 0.6));
  }

  // 잡은 적이 뿌리치고 빠져나감
  escaped() {
    this.holding = false;
    this.play(
      this.left,
      [
        { t: 0.25, p: [-0.3, -0.24, -0.4], r: [0.4, -0.45, 0.9], c: 0.2 },
        { ...REST_L },
      ],
      0.4,
    );
    this.left.kick(new THREE.Vector3(-1.4, -0.6, 1.2));
  }

  throwHeld() {
    this.holding = false;
    this.play(this.left, [{ t: 0.35, p: [-0.02, -0.1, -0.74], r: [0.2, -0.1, 0.6], c: -0.3 }, { ...REST_L }], 0.32);
  }

  // 차지 싸대기로 날려 보낸 뒤 왼손을 놓는다
  letGo() {
    this.holding = false;
    this.play(this.left, [{ t: 0.4, p: [-0.16, -0.18, -0.6], r: [0.2, -0.2, 0.7], c: -0.3 }, { ...REST_L }], 0.3);
  }

  update(
    simDt: number,
    realDt: number,
    moveSpeed: number,
    grounded: boolean,
    mouse: { x: number; y: number },
    shake: THREE.Vector3,
    bodyVel: THREE.Vector3,
    yaw: number,
  ) {
    // 몸 속도 변화를 카메라 기준으로 바꿔 양손에 관성으로 전달
    if (simDt > 0) {
      if (this.hasBodyVel) {
        const dx = bodyVel.x - this.prevBodyVel.x;
        const dz = bodyVel.z - this.prevBodyVel.z;
        const c = Math.cos(yaw);
        const sn = Math.sin(yaw);
        const side = tuning.hands.sideJiggle;
        this.pendingDv.x += (dx * c - dz * sn) * side;
        this.pendingDv.y += bodyVel.y - this.prevBodyVel.y;
        this.pendingDv.z += (dx * sn + dz * c) * side;
        // 착지+점프처럼 충격이 겹쳐도 쌓이기만 하지 않게 부드럽게 눌러 담는다
        const m = this.pendingDv.length();
        if (m > 1e-4) this.pendingDv.multiplyScalar((Math.tanh(m / 9) * 9) / m);
        // 약 0.05초에 걸쳐 흘려보낸다 → 속도가 한 프레임에 뒤집히지 않아 동작이 끊겨 보이지 않는다
        this._dv.copy(this.pendingDv).multiplyScalar(1 - Math.exp(-simDt / 0.05));
        this.pendingDv.sub(this._dv);
        this.right.inertia(this._dv);
        this.left.inertia(this._dv);
      }
      this.prevBodyVel.copy(bodyVel);
      this.hasBodyVel = true;
    }

    // 걸을 때 흔들림, 마우스를 돌릴 때 손이 살짝 늦게 따라옴
    // 걷기 흔들림은 공중에서 서서히 잦아들고 착지하면 서서히 돌아온다 (뚝 끊기면 손이 순간이동해 보인다)
    this.bobT += simDt * moveSpeed * 1.6 * this.bobAmt;
    this.bobAmt = damp(this.bobAmt, Math.min(1, moveSpeed / 6.5) * (grounded ? 1 : 0), grounded ? 6 : 3, simDt);
    const bobAmt = this.bobAmt;
    this.lookSway(mouse, realDt);
    this.rig.position.set(
      this.swP.x + Math.sin(this.bobT) * 0.012 * bobAmt + shake.x * 0.25,
      this.swP.y + Math.abs(Math.cos(this.bobT)) * 0.014 * bobAmt + shake.y * 0.25,
      0,
    );

    this.animate(this.right, simDt, this.isCharging ? CHARGE_R : REST_R);
    this.animate(this.left, simDt, this.leftPose ?? (this.holding ? pitchKey(HOLD_L, this.pitch, this.holdReach) : REST_L));

    // 차지 중 손 떨림
    if (this.isCharging && !this.right.anim) {
      const j = this.charging * this.charging * 0.012;
      this.right.pos.x += rand(-j, j);
      this.right.pos.y += rand(-j, j);
    }

    // 잡은 적이 버둥대면 왼손이 이리저리 끌려다닌다
    if (this.struggle > 0 && simDt > 0) {
      const k = this.struggle * this.struggle;
      this.left.jigVel.x += rand(-1, 1) * k * 1.6;
      this.left.jigVel.y += rand(-1, 1) * k * 1.6;
      this.left.jigVel.z += rand(-0.6, 0.6) * k;
      if (Math.random() < simDt * 8) this.left.kick(new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-0.5, 0.5)).multiplyScalar(k * 2.5));
    }

    this.right.update(simDt);
    this.left.update(simDt);
    // 손 고정 중(쥬스 캔 딸 때): 오른손은 제 출렁임 대신 캔 든 왼손이 흔들린 만큼 같이 움직인다
    if (this.steadyK > 0.001) {
      if (this.steady) this.steadyDelta.multiplyMatrices(this.left.rigid, keyMatrix(this.steady, _mL).invert());
      this.right.ride(this.steadyDelta, this.steadyK);
    }

    // 차지할수록 장갑이 달아오르고, 퍼펙트 순간엔 금빛으로 번쩍
    this.flashT = Math.max(0, this.flashT - realDt);
    const m = this.right.mat;
    // 쥬스 기운: 물 채운 고무장갑처럼 빵빵. 심장이 쿵-쿵 뛸 때마다 더 부풀었다 출렁이며 가라앉는다
    const SP = tuning.super;
    if (this.dubT > 0) {
      this.dubT -= realDt;
      if (this.dubT <= 0) this.puffV += SP.swellBeat * 17 * 0.6;
    }
    const target = this.superGlow * SP.swell;
    const sdt = Math.min(realDt, 1 / 30);
    this.puffV += ((target - this.puffX) * 290 - this.puffV * 8) * sdt;
    this.puffX += this.puffV * sdt;
    if (this.superGlow < 0.001 && Math.abs(this.puffX) < 1e-5) this.puffX = this.puffV = 0;
    const P = this.right.puff;
    P.swell.value = Math.max(0, this.puffX);
    this.right.puffK = SP.swell > 0 ? this.puffX / SP.swell : 0;
    P.sag.value = SP.swellSag;
    P.shine.value = this.superGlow;
    const pulse = SP.swellBeat > 0 ? Math.min(1, Math.max(0, (this.puffX - target) / SP.swellBeat)) : 0;
    if (this.flashT > 0) m.color.lerpColors(_white, _gold, this.flashT / 0.18);
    else if (this.superGlow > 0.01) m.color.lerpColors(_white, _c.lerpColors(_red, _redDeep, pulse), this.superGlow);
    else m.color.lerpColors(_white, _hot, this.isCharging ? this.charging * 0.7 : 0);
    this.right.cuffMat.color.copy(m.color);
  }

  // 시점 돌리기: 꼬리처럼 낭창한 손목
  // 1) 어깨(팔 뿌리)는 화면에 거의 붙어 있고, 손목만 돌리는 반대쪽으로 크게 꺾인다
  // 2) 손목은 감쇠가 약한 스프링: 멈추면 반대쪽으로 더 꺾였다가 2~3번 출렁이며(띠용~) 멈춘다
  // 3) 손목이 꺾이는 쪽으로 팔꿈치·손도 살짝 밀려 팔 전체가 C자로 휜다
  // 마우스 입력은 프레임마다 들쭉날쭉하니 회전 속도를 먼저 거른다. 실제 시간으로 움직인다(히트스톱 중에도 시점은 돈다)
  private lookSway(mouse: { x: number; y: number }, dt: number) {
    if (dt <= 0) return;
    const H = tuning.hands;
    const sens = tuning.player.mouseSensitivity;
    this.look.x = damp(this.look.x, (mouse.x * sens) / dt, 14, dt); // 오른쪽으로 도는 속도(라디안/초)
    this.look.y = damp(this.look.y, (-mouse.y * sens) / dt, 14, dt); // 위로 드는 속도
    // 좌우로 흔들어도 마우스가 호를 그려 위아래가 섞인다 → 좌우가 훨씬 클 때는 위아래를 거의 무시
    const ax = Math.abs(this.look.x), ay = Math.abs(this.look.y);
    const yGate = ay / (ay + ax * 0.6 + 1e-4);
    const yAmt = H.lookSwayY * yGate * yGate;

    // 어깨: 살짝만 밀리고 금방 붙는다
    const tx = clamp(-this.look.x * 0.02 * H.lookSway, -0.03, 0.03);
    const ty = clamp(-this.look.y * 0.02 * H.lookSway * yAmt, -0.02, 0.02);
    // 손목: 오른쪽으로 돌리면 손끝이 왼쪽으로(+), 위로 들면 손끝이 아래로(-)
    const g = 0.07 * H.lookWrist;
    const bx = clamp(this.look.x * g, -0.2, 0.2);
    const by = clamp(-this.look.y * g * yAmt, -0.15, 0.15);
    const n = Math.min(8, Math.ceil(dt / (1 / 120)));
    const sd = dt / n;
    for (let i = 0; i < n; i++) {
      spring(this.swP, this.swV, tx, ty, 160, 22, sd);
      spring(this.bend, this.bendV, bx, by, H.lookSpring, H.lookDamping, sd);
    }
    // C자: 손끝이 왼쪽으로 꺾이면(+) 손목·팔꿈치도 왼쪽(-x)으로 살짝 밀린다. 팔꿈치가 더 많이 → 팔이 휜다
    const e = H.lookElbow;
    // 손 고정(steady)은 부드럽게 들어가고 풀린다
    this.steadyK = damp(this.steadyK, this.steady ? 1 : 0, 12, dt);
    const m = 1 - this.steadyK;
    for (const h of [this.right, this.left]) {
      h.wristBend.copy(this.bend).multiplyScalar(m);
      h.trail.set(-this.bend.x * 0.03 * e * m, this.bend.y * 0.03 * e * m, 0);
      h.elbowTrail.set(-this.bend.x * 0.08 * e * m, this.bend.y * 0.06 * e * m, 0);
    }
  }

  private animate(h: Hand, dt: number, rest: Key) {
    if (h.anim) {
      const a = h.anim;
      a.t += dt;
      const u = Math.min(1, a.t / a.dur);
      sample(a.keys, u, tmp);
      h.pos.set(...tmp.p);
      h.rot.set(...tmp.r);
      h.curlTargets[0] = tmp.cf![0];
      h.curlTargets[1] = tmp.cf![1];
      h.curlTargets[2] = tmp.cf![2];
      h.snap = tmp.w ?? 0;
      if (u >= 1) h.anim = null;
    } else {
      const r = 16;
      h.pos.x = damp(h.pos.x, rest.p[0], r, dt);
      h.pos.y = damp(h.pos.y, rest.p[1], r, dt);
      h.pos.z = damp(h.pos.z, rest.p[2], r, dt);
      h.rot.x = damp(h.rot.x, rest.r[0], r, dt);
      h.rot.y = damp(h.rot.y, rest.r[1], r, dt);
      h.rot.z = damp(h.rot.z, rest.r[2], r, dt);
      for (let j = 0; j < 3; j++) h.curlTargets[j] = rest.cf ? rest.cf[j] : rest.c;
      h.snap = damp(h.snap, rest.w ?? 0, r, dt);
    }
  }
}
