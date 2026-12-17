import * as THREE from 'three';
import type { GoblinBrain, ActPose } from './goblin';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { bodyShape, headExtras, skinnedOutlineMat, Face, GOBLIN, HUMAN, ORC, type BodyShape, type Species, type Expr } from './dummyModel';
import { toonMat, toonInstanced } from '../render/toon';
import { parts } from '../render/parts';
import { puffyStar } from '../render/shapes';
import { BodyMarks } from './bodyMarks';
import { patchOutfit } from './outfit';
import { tuning } from '../debug/tuning';
import { clamp, damp, rand } from '../core/pool';
import { ARENA_HALF } from '../world/arena';
import { clearOfWalls } from '../world/level';

// carried: 쓰러져 기절한 채 멱살 잡혀 축 늘어진 상태(래그돌, 몸통만 손에 고정)
export type DummyState = 'idle' | 'stunned' | 'grabbed' | 'carried' | 'flying' | 'ragdoll' | 'recovering';

export interface DummyType {
  hp?: number; // 싸우는 적의 체력(goblin.ts가 붙었을 때만 쓴다). 연습 인형은 안 쓴다
  species: Species; // 몸 모양·색(종족마다 치수가 다르다)
  scale: number;
  mass: number;
  stunMax: number;
  launchMul: number;
}

// 연습용 몬스터 봉제 인형 3종
export const DUMMY_TYPES = {
  human: { species: HUMAN, scale: 1, mass: 70, stunMax: 3, launchMul: 1 },
  orc: { species: ORC, scale: 1, mass: 120, stunMax: 5, launchMul: 0.65 },
  goblin: { species: GOBLIN, scale: 1, mass: 45, stunMax: 2, launchMul: 1.35, hp: 10 },
} satisfies Record<string, DummyType>;

interface PartDef {
  shape: 'box' | 'capsule';
  size: number[]; // box: [w,h,d], capsule: [radius, halfHeight]
  pivot: [number, number, number]; // 관절 위치(서 있는 자세, 발 기준)
  offset: [number, number, number]; // 관절에서 부위 중심까지
  parent: number; // 계층/관절 부모 (-1 = 없음)
  rest?: number; // 몸을 만든 자세에서 관절의 z 회전(팔다리 벌림). offset은 이 회전 기준 국소 좌표
}

const PELVIS = 0;
const TORSO = 1;
const HEAD = 2;
const ARM_L = 3;
const ARM_R = 4;
const LEG_L = 5;
const LEG_R = 6;

// 허수아비는 +z 방향을 바라본다. 충돌 모양은 외형(dummyModel.ts)을 대충 감싼다(종족 치수에서 뽑는다)
function buildParts(sp: Species): PartDef[] {
  const T = sp.torso;
  const pelvisY = sp.hip[1] + 0.02;
  const torsoY = sp.hip[1] + 0.1;
  const torsoH = sp.shoulder[1] + 0.04 - torsoY;
  const headY = sp.shoulder[1] + 0.08;
  const D = 2 * sp.headR;
  const DH = 2 * Math.max(sp.headR, sp.chin ? sp.chin.drop + sp.chin.r * 0.8 : 0); // 턱이 길면 위아래로 늘린다(뼈는 머리 중심에 둔다)
  const armHalf = Math.max(0.02, sp.armLen / 2 - 0.05);
  const legHalf = Math.max(0.02, sp.legLen / 2 - sp.legR[0]);
  const legR = sp.legR[0] + 0.005;
  return [
    // 골반: 배가 크면 배를 감싸게 키우고 배 중심으로 올린다
    { shape: 'box', size: [2 * Math.max(sp.hip[0] + sp.legR[0], sp.pelvisR * 0.9), Math.max(0.24, sp.pelvisR), 2 * sp.pelvisR * T.flat + 0.03], pivot: [0, pelvisY, 0], offset: [0, Math.max(0, sp.pelvisC[1] - pelvisY), 0], parent: -1 },
    { shape: 'box', size: [2 * (T.r1 + 0.01), torsoH, 2 * T.r1 * T.flat], pivot: [0, torsoY, 0], offset: [0, torsoH / 2, 0], parent: PELVIS },
    { shape: 'box', size: [D * (sp.headScale?.[0] ?? 1), DH, D], pivot: [0, headY, 0], offset: [0, sp.headC[1] - headY, 0], parent: TORSO },
    { shape: 'capsule', size: [sp.armR[0] - 0.005, armHalf], pivot: [sp.shoulder[0], sp.shoulder[1], 0], offset: [0, -sp.armLen / 2, 0], parent: TORSO, rest: sp.restArm },
    { shape: 'capsule', size: [sp.armR[0] - 0.005, armHalf], pivot: [-sp.shoulder[0], sp.shoulder[1], 0], offset: [0, -sp.armLen / 2, 0], parent: TORSO, rest: -sp.restArm },
    { shape: 'capsule', size: [legR, legHalf], pivot: [sp.hip[0], sp.hip[1], 0], offset: [0, -sp.legLen / 2, 0], parent: PELVIS, rest: sp.restLeg },
    { shape: 'capsule', size: [legR, legHalf], pivot: [-sp.hip[0], sp.hip[1], 0], offset: [0, -sp.legLen / 2, 0], parent: PELVIS, rest: -sp.restLeg },
  ];
}

interface Part {
  def: PartDef;
  pivot: THREE.Object3D; // 관절
  mesh: THREE.Bone; // 부위 뼈 (외형 메시 하나가 이 뼈들에 스킨으로 붙는다)
  body: RAPIER.RigidBody; // 래그돌용 강체 (평소엔 꺼져 있음)
  prevP: THREE.Vector3;
  currP: THREE.Vector3;
  prevQ: THREE.Quaternion;
  currQ: THREE.Quaternion;
  blendFromP: THREE.Vector3;
  blendFromQ: THREE.Quaternion;
}

const _v = new THREE.Vector3();
const _ad = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _s = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);
const _o = new THREE.Vector3();
const _d = new THREE.Vector3();
const _p = new THREE.Vector3();
const _q2 = new THREE.Quaternion();
const _m3 = new THREE.Matrix4();
const _m4 = new THREE.Matrix4();
const _sm = new THREE.Matrix4();
const _fm = new THREE.Matrix4();
const _fp = new THREE.Vector3();
const _fq = new THREE.Quaternion();
const _sc = new THREE.Vector3();
const _e = new THREE.Euler();

const smooth = (x: number) => x * x * (3 - 2 * x);
// 열쇠 값 [시각, 값] 사이를 부드럽게(끝에서 멈칫하지 않는 코사인) 잇는다
function keyed(t: number, keys: [number, number][]) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1] = keys[i];
    if (t <= t1) {
      const [t0, v0] = keys[i - 1];
      const x = t1 > t0 ? (t - t0) / (t1 - t0) : 1;
      return v0 + (v1 - v0) * (0.5 - 0.5 * Math.cos(Math.PI * x));
    }
  }
  return keys[keys.length - 1][1];
}
const _q3 = new THREE.Quaternion();
const _X = new THREE.Vector3(1, 0, 0);
const _Z = new THREE.Vector3(0, 0, 1);

export const HEAD_PART = 2;

export interface BodyHit {
  part: number; // 부위 번호 (2 = 머리)
  t: number; // 광선 거리
  world: THREE.Vector3; // 맞은 자리(월드)
  bind: THREE.Vector3; // 맞은 자리(스킨 전 좌표)
  normal: THREE.Vector3; // 표면 법선(스킨 전 좌표)
  up: THREE.Vector3; // 월드 위쪽(스킨 전 좌표)
  look: THREE.Vector3; // 시선 방향(스킨 전 좌표)
}

export class Dummy {
  readonly root = new THREE.Object3D(); // 캡슐 중심
  readonly bodyOffset = new THREE.Object3D();
  readonly capsule: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  readonly parts: Part[] = [];
  readonly k: number;
  readonly sp: Species;
  private shape: BodyShape;
  // 종족 치수(크기 반영, 발 기준): 캡슐 반지름·원통 반높이·중심 높이, 중심에서 멱살·머리 꼭대기까지
  readonly capR: number;
  readonly capHalf: number;
  readonly centerY: number;
  readonly collarDrop: number;
  readonly topY: number;
  private torsoUp: number; // 캡슐 중심에서 몸통 뼈까지 높이
  state: DummyState = 'idle';
  /** 싸우는 적이면 행동(goblin.ts)이 붙어 있고 체력이 있다. 연습 인형은 없음 */
  brain?: GoblinBrain;
  hp = 0;
  dead = false; // 체력이 다함: 래그돌로 쓰러진 뒤 일어나지 않고 뿅 사라진다
  stun = 0;
  ragdollStart = 0;

  private stateTime = 0;
  private sinceHit = 99;
  // 멱살 잡힘: 멀쩡하면 버둥대다 빠져나가고, 얼얼하면 오래 잡혀 있다
  private gripLeft = 0; // 빠져나가기까지 남은 시간
  private gripMax = 1;
  private dazedGrab = false;
  private regrabCooldown = 0;
  escapeReady = false;
  private prevC = new THREE.Vector3();
  private currC = new THREE.Vector3();
  private yaw = 0;
  private homeYaw = 0; // 처음 선 방향. 플레이어를 쳐다보며 따라 돌지 않는다(제자리에 다시 서면 이 방향)
  private visualQ = new THREE.Quaternion();
  private spin = 0;
  // 날아가는 모양: 발버둥(캡슐은 선 채) / 총알(머리 쪽으로 곧게, 길이 방향으로 돎) / 공중제비(앞뒤로 구름)
  // 총알·공중제비는 충돌 캡슐도 몸과 같이 눕혀서, 머리가 벽에 먼저 꽂히게 한다
  private flyStyle: 'flail' | 'bullet' | 'tumble' = 'flail';
  private flyRate = 0; // 회전 속도(rad/s)
  private flyAngle = 0; // 공중제비 각도(물리 스텝 기준)
  private flyQ = new THREE.Quaternion(); // 캡슐(=몸) 방향
  private flyFwd = new THREE.Vector3(0, 0, 1); // 공중제비 기준 수평 진행 방향(거의 수직으로 날 때 유지)
  private world: RAPIER.World;
  private flyBlocked = false;
  private readonly onFlyOverlap = () => ((this.flyBlocked = true), false);
  private headYaw = 0;
  private headYawVel = 0;
  private tilt = 0;
  private tiltVel = 0;
  private squash = 0;
  private body!: THREE.SkinnedMesh;
  private marks = new BodyMarks();
  private lastRoll = 0;
  private face: Face;
  private stars: THREE.InstancedMesh;
  private starT = 0; // 별이 나타난 뒤 시간(뿅 커지기)
  private starFling = -1; // 고개 털어 별이 튕겨 나가는 중인 시간 (<0 이면 아님)
  private starP = new Float32Array(9); // 별 3개 위치(머리 기준)
  private starV = new Float32Array(9);
  private eyeX = 0; // 눈동자 방향(-1~1)
  private eyeY = 0;
  /** 눈으로 따라볼 대상(플레이어 눈 위치). game.ts가 매 프레임 넣어 준다 */
  viewer?: THREE.Vector3;
  private shakeT = -1; // 정신 차리며 고개 터는 시간 (<0 이면 아님)
  private holdTarget = new THREE.Vector3();
  // 일어나기: 누운 틀·선 틀과 틀 기준 부위 자세
  private gu = {
    lieP: new THREE.Vector3(),
    lieQ: new THREE.Quaternion(),
    lieLP: [0, 1, 2, 3, 4, 5, 6].map(() => new THREE.Vector3()),
    lieLQ: [0, 1, 2, 3, 4, 5, 6].map(() => new THREE.Quaternion()),
    spreadP: [0, 1, 2, 3, 4, 5, 6].map(() => new THREE.Vector3()),
    spreadQ: [0, 1, 2, 3, 4, 5, 6].map(() => new THREE.Quaternion()),
    standP: [0, 1, 2, 3, 4, 5, 6].map(() => new THREE.Vector3()),
    standQ: [0, 1, 2, 3, 4, 5, 6].map(() => new THREE.Quaternion()),
    t: 0, // 렌더 시간 기준 진행(고정 스텝 단위로 끊기지 않게)
    popped: false,
    landed: false,
  };
  /** 일어날 때: 튀어 오르는 순간(land=false), 착지하는 순간(land=true) — 연기·소리용 */
  onGetUp?: (pos: THREE.Vector3, land: boolean) => void;
  private carryP = new THREE.Vector3(); // 축 늘어져 잡혔을 때 몸통 위치(손을 부드럽게 따라간다)
  private carryQ = new THREE.Quaternion();
  readonly preVel = new THREE.Vector3();
  superT = 0; // 필살로 날아간 시간(어디 끼어도 일정 시간 뒤 사라지게)
  superFly = false; // 필살 한 방에 맞아 중력 없이 초고속으로 날아가는 중(벽은 무조건 뚫는다)
  private goneT = -1; // 하늘 너머로 사라져 안 보이는 남은 시간(<0 이면 아님)
  private spawnPop = -1; // 제자리에 '뿅' 다시 설 때 크기 튀기는 시간 (<0 이면 끝)
  /** 사라지거나(appear=false) 다시 나타날 때(appear=true) — 먼지·소리용 */
  onPoof?: (pos: THREE.Vector3, appear: boolean) => void;
  private time = rand(0, 10);

  constructor(
    readonly id: number,
    readonly type: DummyType,
    phys: Physics,
    scene: THREE.Scene,
    private home: THREE.Vector3,
  ) {
    const k = (this.k = type.scale);
    const sp = (this.sp = type.species);
    this.shape = bodyShape(sp);
    const PARTS = buildParts(sp);
    this.capR = sp.capR * k;
    this.capHalf = sp.capHalf * k;
    this.centerY = sp.centerY * k;
    this.collarDrop = (sp.collarY - sp.centerY) * k;
    this.topY = (sp.headC[1] + sp.headR - sp.centerY) * k;
    this.torsoUp = (PARTS[TORSO].pivot[1] + PARTS[TORSO].offset[1] - sp.centerY) * k;
    const w = (this.world = phys.world);

    this.capsule = w.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(home.x, this.centerY, home.z)
        .lockRotations()
        .setLinearDamping(5)
        .setCcdEnabled(true),
    );
    this.collider = w.createCollider(
      RAPIER.ColliderDesc.capsule(this.capHalf, this.capR)
        .setMass(type.mass)
        .setFriction(0.4)
        .setRestitution(0.3)
        .setCollisionGroups(GROUPS.dummy)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
      this.capsule,
    );
    phys.own(this.collider, { kind: 'dummy', id });

    // 모양: 관절 계층으로 쌓는다
    this.bodyOffset.position.y = -this.centerY;
    this.root.add(this.bodyOffset);
    scene.add(this.root);

    PARTS.forEach((def, i) => {
      const pivot = new THREE.Object3D();
      const parentDef = def.parent >= 0 ? PARTS[def.parent] : null;
      pivot.position.set(...def.pivot).sub(parentDef ? new THREE.Vector3(...parentDef.pivot) : new THREE.Vector3()).multiplyScalar(k);
      pivot.rotation.z = def.rest ?? 0; // 몸을 만든 자세로 뼈를 입힌다
      const parentObj = def.parent >= 0 ? this.parts[def.parent].pivot : this.bodyOffset;
      parentObj.add(pivot);

      const mesh = new THREE.Bone();
      mesh.position.set(...def.offset).multiplyScalar(k);
      pivot.add(mesh);

      // 래그돌 강체: 처음엔 꺼 둔다
      const body = w.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setEnabled(false).setLinearDamping(0.3).setAngularDamping(1.2).setCcdEnabled(i === TORSO));
      const cd =
        def.shape === 'box'
          ? RAPIER.ColliderDesc.cuboid((def.size[0] / 2) * k, (def.size[1] / 2) * k, (def.size[2] / 2) * k)
          : RAPIER.ColliderDesc.capsule(def.size[1] * k, def.size[0] * k);
      const c = w.createCollider(cd.setDensity(400).setFriction(0.8).setRestitution(0.15).setCollisionGroups(GROUPS.ragdoll), body);
      phys.own(c, { kind: 'ragdoll', id, part: i });

      this.parts.push({
        def,
        pivot,
        mesh,
        body,
        prevP: new THREE.Vector3(),
        currP: new THREE.Vector3(),
        prevQ: new THREE.Quaternion(),
        currQ: new THREE.Quaternion(),
        blendFromP: new THREE.Vector3(),
        blendFromQ: new THREE.Quaternion(),
      });
    });

    // 관절 (구형 관절, 자식 관절 위치를 기준으로)
    PARTS.forEach((def, i) => {
      if (def.parent < 0) return;
      const anchorW = new THREE.Vector3(...def.pivot);
      const childC = new THREE.Vector3(...def.pivot).add(new THREE.Vector3(...def.offset));
      const pd = PARTS[def.parent];
      const parentC = new THREE.Vector3(...pd.pivot).add(new THREE.Vector3(...pd.offset));
      const a1 = anchorW.clone().sub(parentC).multiplyScalar(k);
      const a2 = anchorW.clone().sub(childC).multiplyScalar(k);
      const j = w.createImpulseJoint(RAPIER.JointData.spherical(a1, a2), this.parts[def.parent].body, this.parts[i].body, true);
      j.setContactsEnabled(false); // 이웃 부위는 관절에서 겹쳐 있다: 서로 밀어내며 떨지 않게
    });

    // 외형: 이음새 없는 몸 하나 + 외곽선, 7개 뼈에 스킨
    this.root.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton(this.parts.map((p) => p.mesh));
    const geo = this.shape.geometry().clone();
    geo.scale(k, k, k);
    const bodyMat = toonMat(sp.color).clone();
    this.marks.patchBody(bodyMat);
    patchOutfit(bodyMat, sp, k);
    const body = new THREE.SkinnedMesh(geo, bodyMat);
    const outline = new THREE.SkinnedMesh(geo, skinnedOutlineMat((sh) => this.marks.patchOutlineVertex(sh)));
    this.body = body;
    for (const m of [body, outline]) {
      m.frustumCulled = false; // 래그돌이면 뼈가 캡슐(root)에서 멀리 떨어진다
      this.bodyOffset.add(m);
      m.bind(skeleton);
    }
    body.castShadow = true;

    this.face = new Face(sp.headR * k, (sp.headR / 0.2) * k, sp.face, (d) => this.shape.headRadius(d) * k);
    this.parts[HEAD].mesh.add(this.face.group);
    // 머리에 꿰매 붙인 조각(귀·코·엄니)
    const ex = headExtras(sp);
    if (ex) {
      ex.scale(k, k, k);
      this.parts[HEAD].mesh.add(parts.part(ex, { outline: 0.012 * k, cast: true, receive: false }));
    }
    this.stars = this.buildStars();
    this.parts[HEAD].mesh.add(this.stars);

    this.yaw = this.homeYaw = Math.atan2(-home.x, 8 - home.z);
    this.syncCapsule(true);
  }

  // 머리 위 별 3개를 인스턴스 한 메시로(드로우콜 절약). 위치·회전은 매 프레임 animStars에서
  private buildStars() {
    const m = toonInstanced(puffyStar(0.07 * (this.sp.headR / 0.2) * this.k), toonMat(0xffe14d), 3, { outline: 0.012, cast: false, receive: false });
    m.visible = false;
    return m;
  }

  private showStars() {
    if (this.stars.visible && this.starFling < 0) return;
    this.stars.visible = true;
    this.starT = 0;
    this.starFling = -1;
  }

  private hideStars() {
    this.stars.visible = false;
    this.starFling = -1;
  }

  /** 정신 차림: 고개를 좌우로 털고, 별이 있으면 사방으로 튕겨 날아가 사라진다 */
  private shakeOff() {
    this.shakeT = 0;
    if (!this.stars.visible || this.starFling >= 0) return;
    this.starFling = 0;
    const k = this.k;
    for (let i = 0; i < 3; i++) {
      const j = i * 3;
      const x = this.starP[j], z = this.starP[j + 2];
      const l = Math.hypot(x, z) || 1;
      const sp = rand(2.2, 3.2) * k;
      this.starV[j] = (x / l) * sp;
      this.starV[j + 1] = rand(1.6, 2.6) * k;
      this.starV[j + 2] = (z / l) * sp;
    }
  }

  private animStars(dt: number) {
    const k = this.k, t = this.time;
    let fade = 1;
    if (this.starFling >= 0) {
      this.starFling += dt;
      const f = this.starFling / 0.38;
      if (f >= 1) return this.hideStars();
      fade = 1 - f * f;
      for (let j = 0; j < 9; j += 3) {
        this.starV[j + 1] -= 9 * k * dt;
        this.starP[j] += this.starV[j] * dt;
        this.starP[j + 1] += this.starV[j + 1] * dt;
        this.starP[j + 2] += this.starV[j + 2] * dt;
      }
    } else {
      this.starT += dt;
      // 기울어진 궤도를 돈다. 기울기는 천천히 흔들리고, 별마다 따로 출렁인다
      const th = t * 4.2;
      const tx = 0.32 + Math.sin(t * 1.3) * 0.12, tz = Math.sin(t * 0.9) * 0.18;
      const R = this.sp.headR * 1.35 * k, base = (this.sp.headR + 0.1) * k;
      for (let i = 0; i < 3; i++) {
        const a = th + (i * Math.PI * 2) / 3;
        const x = Math.cos(a) * R, z = Math.sin(a) * R;
        this.starP[i * 3] = x;
        this.starP[i * 3 + 1] = base + z * tx + x * tz + Math.sin(t * 8 + i * 2.1) * 0.018 * k;
        this.starP[i * 3 + 2] = z;
      }
    }
    // 뿅: 0에서 살짝 넘치게 커졌다가 제 크기로
    const u = Math.min(1, this.starT / 0.25);
    const pop = 1 + 2.70158 * Math.pow(u - 1, 3) + 1.70158 * Math.pow(u - 1, 2);
    for (let i = 0; i < 3; i++) {
      const j = i * 3;
      _v.set(this.starP[j], this.starP[j + 1], this.starP[j + 2]);
      const spin = this.starFling >= 0 ? this.starFling * 25 : 0;
      _e.set(Math.sin(t * 5 + i) * 0.4, t * 3 + i * 1.7 + spin, Math.sin(t * 3.3 + i * 2) * 0.3);
      _q.setFromEuler(_e);
      const sc = Math.max(0.001, pop * fade * (1 + 0.15 * Math.sin(t * 4.2 + (i * Math.PI * 2) / 3)) * (i === 1 ? 0.85 : 1));
      _m.compose(_v, _q, _sc.setScalar(sc));
      this.stars.setMatrixAt(i, _m);
    }
    this.stars.instanceMatrix.needsUpdate = true;
  }

  get center() {
    const t = this.capsule.translation();
    return _v2.set(t.x, t.y, t.z);
  }

  // 얼굴(머리) 위치: 래그돌 중이면 머리 강체 위치
  headWorld(out: THREE.Vector3) {
    return this.parts[HEAD].mesh.getWorldPosition(out);
  }

  /** 손에 잡혀 있는 중(멀쩡히 잡힘 또는 기절해 축 늘어짐) */
  get isHeld() {
    return this.state === 'grabbed' || this.state === 'carried';
  }

  /** 래그돌로 누워 있거나 축 늘어져 잡힌 중 */
  get limp() {
    return this.state === 'ragdoll' || this.state === 'carried';
  }

  // 조준용 점: 서 있으면 머리·몸 중심, 쓰러져 있으면 머리·몸통·골반 강체 위치
  aimPoints(out: THREE.Vector3[]): THREE.Vector3[] {
    if (this.limp) {
      out[0].copy(this.parts[HEAD].currP);
      out[1].copy(this.parts[TORSO].currP);
      out[2].copy(this.parts[PELVIS].currP);
      return out;
    }
    this.headWorld(out[0]);
    out[1].copy(this.center);
    out[2].copy(out[1]);
    return out;
  }

  // 몸통 위치(어떤 상태든 보이는 몸 기준)
  torsoWorld(out: THREE.Vector3) {
    return this.parts[TORSO].mesh.getWorldPosition(out);
  }

  /** 잡혀 있을 때 벽 쓸기용 모양(캡슐과 같은 크기) */
  get holdShape() {
    return (this._holdShape ??= new RAPIER.Capsule(this.capHalf, this.capR));
  }
  private _holdShape?: RAPIER.Capsule;

  get canGrab() {
    return this.standing && this.regrabCooldown <= 0;
  }

  // 버둥대는 세기 0~1 (빠져나가기 직전일수록 세다)
  get struggle() {
    if (this.state !== 'grabbed') return 0;
    if (this.dazedGrab) return 0.12;
    return 0.35 + 0.65 * (1 - this.gripLeft / this.gripMax);
  }

  get standing() {
    return (this.state === 'idle' || this.state === 'stunned') && this.goneT < 0;
  }

  get gone() {
    return this.goneT >= 0;
  }

  get flying() {
    return this.state === 'flying';
  }

  get velocity() {
    const v = this.capsule.linvel();
    return new THREE.Vector3(v.x, v.y, v.z);
  }

  private setState(s: DummyState) {
    this.state = s;
    this.stateTime = 0;
  }

  // ── 맞았을 때 반응 ───────────────────────────
  // swingDir: 손이 지나가는 방향(월드). 얼굴이 그쪽으로 돌아간다.
  react(strength: number, swingDir: THREE.Vector3) {
    this.sinceHit = 0;
    if (tuning.fx.reaction) {
      const face = _v.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
      const sign = Math.sign(face.clone().cross(swingDir).y) || 1;
      this.headYawVel += sign * (12 + strength * 30);
      this.tiltVel += sign * (3 + strength * 8);
      this.squash = 0.6 + strength * 0.6;
    }
  }

  // ── 맞은 자리 찾기 ─────────────────────────
  // 시선(월드 광선)이 몸 표면에 닿는 곳. 부위(뼈)마다 광선을 몸을 만든 자세 좌표로 옮겨
  // 외형을 만든 거리 함수 그대로 따라가며 찾는다 → 마칭 큐브 메시와 같은 표면, 부위를 따라 붙는다
  locate(origin: THREE.Vector3, dir: THREE.Vector3, maxT: number): BodyHit | null {
    const k = this.k;
    const body = this.body;
    const bones = body.skeleton.bones;
    const inv = body.skeleton.boneInverses;
    let best: BodyHit | null = null;
    for (let i = 0; i < 7; i++) {
      // 스킨 전 좌표 → 월드 (이 뼈 하나만 따른다고 볼 때)
      _m.copy(body.matrixWorld).multiply(body.bindMatrixInverse).multiply(bones[i].matrixWorld).multiply(inv[i]).multiply(body.bindMatrix);
      _m2.copy(_m).invert();
      _o.copy(origin).applyMatrix4(_m2);
      _d.copy(origin).add(dir).applyMatrix4(_m2).sub(_o);
      const sf = _d.length();
      _d.divideScalar(sf);
      const tMax = maxT * sf;
      let t = 0;
      let hit = false;
      for (let it = 0; it < 80 && t < tMax; it++) {
        _p.copy(_o).addScaledVector(_d, t);
        const dist = this.shape.bodyDist(_p.x / k, _p.y / k, _p.z / k) * k;
        if (dist < 0.0015 * k) {
          hit = true;
          break;
        }
        t += Math.max(dist * 0.9, 0.002);
      }
      if (!hit) continue;
      // 그 자리가 실제로 이 뼈에 붙은 부위일 때만
      let near = 0, nd = Infinity;
      for (let j = 0; j < 7; j++) {
        const dj = this.shape.partDist(j, _p.x / k, _p.y / k, _p.z / k);
        if (dj < nd) {
          nd = dj;
          near = j;
        }
      }
      if (near !== i) continue;
      const tw = t / sf;
      if (best && tw >= best.t) continue;
      const e = 0.003;
      const x = _p.x / k, y = _p.y / k, z = _p.z / k;
      const n = new THREE.Vector3(
        this.shape.bodyDist(x + e, y, z) - this.shape.bodyDist(x - e, y, z),
        this.shape.bodyDist(x, y + e, z) - this.shape.bodyDist(x, y - e, z),
        this.shape.bodyDist(x, y, z + e) - this.shape.bodyDist(x, y, z - e),
      ).normalize();
      // 월드 위쪽·시선 방향을 이 부위 좌표로 (손가락 방향 잡는 데 쓴다)
      const up = UP.clone().transformDirection(_m2);
      const look = dir.clone().transformDirection(_m2);
      best = { part: i, t: tw, world: origin.clone().addScaledVector(dir, tw), bind: _p.clone(), normal: n, up, look };
    }
    return best;
  }

  /**
   * 핏방울이 이번 스텝(p에서 dir로 len만큼)에 몸에 닿는지. 먼저 뼈 위치로 대충 거르고, 가까울 때만 외형 거리 함수로 찾는다.
   * 처음부터 몸 속에서 출발한 방울은 무시한다
   */
  clearBlood() {
    this.marks.blood.clear();
  }

  bloodLocate(p: THREE.Vector3, dir: THREE.Vector3, len: number): BodyHit | null {
    if (!this.root.visible || !this.body) return null;
    const bones = this.body.skeleton.bones;
    let cx = 0, cy = 0, cz = 0;
    for (const b of bones) {
      const e = b.matrixWorld.elements;
      cx += e[12];
      cy += e[13];
      cz += e[14];
    }
    cx /= bones.length;
    cy /= bones.length;
    cz /= bones.length;
    let r2 = 0;
    for (const b of bones) {
      const e = b.matrixWorld.elements;
      r2 = Math.max(r2, (e[12] - cx) ** 2 + (e[13] - cy) ** 2 + (e[14] - cz) ** 2);
    }
    const r = Math.sqrt(r2) + 0.7 * this.k + len;
    if ((p.x - cx) ** 2 + (p.y - cy) ** 2 + (p.z - cz) ** 2 > r * r) return null;
    const hit = this.locate(p, dir, len);
    return hit && hit.t > 1e-4 ? hit : null;
  }

  /** 다른 인형에게서 튄 피를 몸에 묻힌다. speed = 방울 속력, size = 반지름 대략(m) */
  addBlood(hit: BodyHit, speed: number, size: number) {
    _o.copy(hit.up).multiplyScalar(-1);
    _d.copy(hit.look).multiplyScalar(speed);
    this.marks.blood.add(hit.bind, hit.normal, _o, _d, size);
  }

  // 맞은 자리에 손자국(세면 멍). mirror: 1 = 손바닥, -1 = 손등. side: 손이 지나가는 쪽(손가락 기울기)
  mark(hit: BodyHit, strength: number, mirror: number, side: number): number {
    const M = tuning.marks;
    const n = hit.normal;
    const t = hit.up.clone().addScaledVector(n, -hit.up.dot(n));
    if (t.lengthSq() < 0.09) t.copy(hit.look).addScaledVector(n, -hit.look.dot(n)); // 정수리 같은 곳
    t.normalize();
    // 손이 들어온 쪽으로 기울이되 매번 크게 다르게: 바로 전 자국과 비슷한 각이면 다시 뽑는다
    let roll = side * 0.35 + rand(-M.roll, M.roll);
    for (let i = 0; i < 4 && Math.abs(roll - this.lastRoll) < 0.45; i++) roll = side * 0.35 + rand(-M.roll, M.roll);
    this.lastRoll = roll;
    t.applyAxisAngle(n, roll);
    return this.marks.add(hit.bind, n, t, (M.size + strength * M.sizeStrength) * this.k * rand(0.92, 1.08), mirror, strength);
  }

  // 입 위치(침·이빨이 여기서 튄다)
  mouthWorld(out: THREE.Vector3) {
    return out.copy(this.face.mouth).applyMatrix4(this.parts[HEAD].mesh.matrixWorld);
  }

  addStun(amount: number) {
    if (this.state !== 'idle') {
      if (this.state === 'stunned') this.stateTime = Math.min(this.stateTime, 0.5); // 때리면 얼얼 연장
      return;
    }
    this.stun += amount;
    if (this.stun >= this.type.stunMax) {
      this.stun = this.type.stunMax;
      this.setState('stunned');
      this.showStars();
    }
  }

  // ── 싸우는 적 ─────────────────────────────
  get handBone() {
    return this.parts[ARM_R].mesh;
  }

  get facing() {
    return this.yaw;
  }

  faceTo(yaw: number) {
    this.yaw = yaw;
  }

  /** 수평 속도를 바로 준다(vy를 주면 뛰어오른다) */
  drive(x: number, z: number, vy?: number) {
    this.capsule.setLinvel({ x, y: vy ?? this.capsule.linvel().y, z }, true);
  }

  /** 걷기: 바라는 속도로 부드럽게 */
  walk(x: number, z: number, dt: number) {
    const v = this.capsule.linvel();
    const a = 1 - Math.exp(-14 * dt);
    this.capsule.setLinvel({ x: v.x + (x - v.x) * a, y: v.y, z: v.z + (z - v.z) * a }, true);
  }

  /** 공중에서 감속 없이(날아드는 박치기) / 평소로 */
  setFree(on = false) {
    if (this.state === 'flying') return; // 날아가는 동안의 감속은 launch가 정한다
    this.capsule.setLinearDamping(on ? 0 : 5);
  }

  /** 체력 깎기. 이번에 다 닳았으면 true. dir을 주면 서 있던 몸이 그쪽으로 쓰러진다 */
  hurt(n: number, dir?: THREE.Vector3) {
    if (!this.brain || this.dead || this.gone) return false;
    this.hp -= n;
    if (this.hp > 0) return false;
    this.dead = true;
    if (dir && (this.standing || this.state === 'grabbed')) {
      _ad.copy(dir).setY(0);
      if (_ad.lengthSq() > 1e-4) _ad.normalize();
      this.launch(_ad.multiplyScalar(5.5).setY(3.2).divideScalar(this.type.launchMul));
    }
    return true;
  }

  /** 치워 둠: 안 보이고 부딪히지 않는다(되돌리려면 reset·spawnAt) */
  park() {
    this.reset();
    this.capsule.setEnabled(false);
    this.root.visible = false;
    this.goneT = Infinity;
    if (this.brain?.knife.held) this.brain.knife.hide(); // 떨어뜨린 칼은 바닥에 남아 있다가 사라진다
  }

  /** 그 자리에 뿅 등장 */
  spawnAt(x: number, z: number, yaw: number) {
    this.home.set(x, 0, z);
    this.homeYaw = yaw;
    this.reset();
    this.hp = this.type.hp ?? 0;
    this.dead = false;
    this.brain?.spawn();
    this.spawnPop = 0;
    this.root.scale.setScalar(0.001);
    this.onPoof?.(new THREE.Vector3(x, this.centerY, z), true);
  }

  knock(vel: THREE.Vector3) {
    if (!this.standing) return;
    this.capsule.setLinvel({ x: vel.x, y: Math.max(0, vel.y), z: vel.z }, true);
  }

  // 멱살 잡기
  grab() {
    const d = tuning.dummy;
    this.dazedGrab = this.state === 'stunned';
    this.gripMax = this.dazedGrab ? d.grabHoldDazed : d.grabHoldFresh;
    this.gripLeft = this.gripMax;
    this.escapeReady = false;
    this.setState('grabbed');
    if (this.dazedGrab) this.showStars();
    else this.hideStars();
    this.capsule.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    this.collider.setCollisionGroups(GROUPS.dummyHeld);
  }

  // 쓰러진 채로 멱살 잡힘: 몸통만 손에 고정하고 나머지는 래그돌 그대로 축 늘어진다
  grabLimp() {
    if (this.state !== 'ragdoll') return;
    this.setState('carried');
    this.showStars(); // 기절
    const torso = this.parts[TORSO].body;
    torso.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    const t = torso.translation();
    this.carryP.set(t.x, t.y, t.z);
    const r = torso.rotation();
    this.carryQ.set(r.x, r.y, r.z, r.w);
  }

  // 축 늘어진 상태에서 벗어나 다시 캡슐 하나로(날아가기 직전)
  private fromCarried() {
    const torso = this.parts[TORSO].body;
    torso.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    const t = torso.translation();
    for (const p of this.parts) {
      p.body.setEnabled(false);
      p.mesh.matrixAutoUpdate = true;
    }
    this.capsule.setEnabled(true);
    this.capsule.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    this.capsule.setTranslation({ x: t.x, y: Math.max(t.y - this.torsoUp, this.centerY), z: t.z }, true);
    this.capsule.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.collider.setCollisionGroups(GROUPS.dummy);
    this.resetPose();
    this.syncCapsule(true);
    this.root.position.copy(this.currC);
    this.visualQ.setFromAxisAngle(UP, this.yaw);
    this.root.quaternion.copy(this.visualQ);
    this.state = 'idle';
  }

  // 축 늘어진 몸은 손을 늦게 따라온다: 잡은 자리에서 앞(ff) 쪽으로 얼마나 밀려 있는지(m). 걸어가면 -, 물러서면 +
  carryLag(ff: THREE.Vector3) {
    if (this.state !== 'carried') return 0;
    return (this.carryP.x - this.holdTarget.x) * ff.x + (this.carryP.z - this.holdTarget.z) * ff.z;
  }

  hold(target: THREE.Vector3, faceYaw: number) {
    this.holdTarget.copy(target);
    this.yaw = faceYaw;
  }

  release() {
    this.capsule.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    this.collider.setCollisionGroups(GROUPS.dummy);
    this.escapeReady = false;
  }

  // 잡힌 채로 맞음: 조금 더 붙잡아 두고, 얼얼해질 만큼 맞으면 오래 잡혀 있게 된다
  heldHit() {
    if (this.state !== 'grabbed' || this.dazedGrab) return;
    const d = tuning.dummy;
    this.stun += 1;
    if (this.stun >= this.type.stunMax) {
      this.stun = this.type.stunMax;
      this.dazedGrab = true;
      this.gripMax = this.gripLeft = d.grabHoldDazed;
      this.showStars();
    } else {
      this.gripLeft = Math.min(this.gripMax, this.gripLeft + d.grabHitExtend);
    }
  }

  // 서 있는 몸이 떨어지다 땅에 닿는 순간: 찌그러지고 휘청(놓았을 때·뿌리치고 빠져나간 뒤 착지)
  private fallVy = 0;
  private landBump() {
    const vy = this.capsule.linvel().y;
    if (this.fallVy < -1 && vy > this.fallVy * 0.3) {
      const k = Math.min(1, -this.fallVy / 4);
      this.squash = Math.max(this.squash, 0.4 + 0.5 * k);
      this.tiltVel += (this.tilt >= 0 ? 1 : -1) * (2 + 3 * k);
    }
    this.fallVy = vy;
  }

  // 그냥 놓기: 멀쩡하면 그 자리에 서고, 얼얼하면 얼얼한 채로, 축 늘어진 몸은 털썩 떨어져 다시 래그돌
  drop() {
    if (this.state === 'carried') {
      this.parts[TORSO].body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      this.setState('ragdoll');
      return;
    }
    if (this.state !== 'grabbed') return;
    this.release();
    // 놓는 순간 살짝 통 튀었다 내려앉고 몸이 한쪽으로 휘청(뿌리치고 빠져나갈 때보다 작게)
    this.capsule.setLinvel({ x: 0, y: 1.3, z: 0 }, true);
    this.tiltVel += (Math.random() < 0.5 ? -1 : 1) * 3;
    this.squash = Math.max(this.squash, 0.35);
    this.regrabCooldown = 0.25;
    if (this.dazedGrab) this.setState('stunned');
    else {
      this.setState('idle');
      this.hideStars();
    }
  }

  // 뿌리치고 빠져나간다: 잡은 사람 반대쪽으로 튕겨 나간다
  breakFree(away: THREE.Vector3) {
    this.release();
    this.setState('idle');
    this.hideStars();
    this.regrabCooldown = 0.5;
    this.capsule.setLinvel({ x: away.x * 3.2, y: 1.6, z: away.z * 3.2 }, true);
    this.tiltVel += (Math.random() < 0.5 ? -1 : 1) * 4;
  }

  // 날려 보내기
  launch(vel: THREE.Vector3) {
    if (this.state === 'grabbed') this.release();
    if (this.state === 'carried') this.fromCarried();
    if (this.state === 'ragdoll' || this.state === 'recovering') return;
    this.hideStars();
    this.stun = 0;
    this.setState('flying');
    this.capsule.setGravityScale(tuning.dummy.flightGravityScale, true);
    this.capsule.setLinearDamping(tuning.dummy.flightDamping);
    const v = vel.clone().multiplyScalar(this.type.launchMul);
    this.capsule.setLinvel(v, true);
    this.preVel.copy(v);
    this.brain?.knife.drop(v); // 날아가면 칼을 놓친다
    this.pickFlyStyle(v);
    if (this.slipT > 0) {
      this.slipT = 0;
      this.collider.setCollisionGroups(GROUPS.dummy);
    }
  }

  // 필살 한 방: 중력·감속 없이 머리부터 일직선, 빠르게 빙글
  launchSuper(vel: THREE.Vector3) {
    this.launch(vel.clone().divideScalar(this.type.launchMul)); // 종족 무게와 상관없이 같은 속도
    this.flyStyle = 'bullet';
    this.flyRate = tuning.flight.bulletSpinFast * 1.5;
    this.capsule.setGravityScale(0, true);
    this.capsule.setLinearDamping(0);
    this.collider.setCollisionGroups(GROUPS.dummySuper);
    this.superFly = true;
    this.superT = 0;
  }

  // 하늘 너머로 사라짐: 안 보이고 부딪히지 않다가 delay초 뒤 제자리에 뿅
  vanish(delay: number) {
    if (this.brain) {
      this.dead = true;
      this.park();
      return;
    }
    this.reset();
    this.capsule.setEnabled(false);
    this.root.visible = false;
    this.goneT = delay;
  }

  // 날아가는 모양을 뽑는다(비율은 디버그 패널 flight)
  private pickFlyStyle(v: THREE.Vector3) {
    const F = tuning.flight;
    const wB = v.length() >= F.bulletMinSpeed ? F.bullet : 0;
    const total = F.flail + wB + F.tumble;
    const r = Math.random() * total;
    this.flyStyle = total <= 0 ? 'flail' : r < wB ? 'bullet' : r < wB + F.tumble ? 'tumble' : 'flail';
    const sign = Math.random() < 0.5 ? -1 : 1;
    if (this.flyStyle === 'bullet') {
      // 천천히 도는 것과 빠르게 도는 것 중 하나(사이 값은 밋밋해서 둘로 나눈다)
      this.flyRate = sign * (Math.random() < 0.5 ? F.bulletSpinSlow : F.bulletSpinFast) * rand(0.8, 1.2);
      this.capsule.setGravityScale(F.bulletGravity, true);
    } else {
      this.flyRate = F.tumbleSpin * rand(0.8, 1.2);
    }
    this.flyAngle = 0;
    this.spin = 0;
    this.flyQ.copy(this.visualQ);
    _v.set(v.x, 0, v.z);
    if (_v.lengthSq() > 1e-4) this.flyFwd.copy(_v.normalize());
  }

  // 총알·공중제비: 캡슐을 몸 방향대로 돌린다(물리 스텝마다)
  private steerFlight(dt: number) {
    const v = this.capsule.linvel();
    if (this.flyStyle === 'bullet') {
      _d.set(v.x, v.y, v.z);
      const sp = _d.length();
      if (sp > 0.5) _q.setFromUnitVectors(UP, _d.divideScalar(sp));
      else _q.copy(this.flyQ);
    } else {
      this.flyAngle += this.flyRate * dt;
      _v.set(v.x, 0, v.z);
      if (_v.lengthSq() > 0.25) this.flyFwd.copy(_v.normalize());
      const f = this.flyFwd;
      _d.crossVectors(UP, f); // 옆 축: 이 축으로 돌면 머리가 앞으로 넘어간다
      _q.setFromAxisAngle(_d, this.flyAngle).multiply(_q2.setFromAxisAngle(UP, Math.atan2(-f.x, -f.z)));
    }
    // 돌린 캡슐이 벽·바닥에 박히면 CCD가 움직임만 막고 충돌은 알리지 않아, 벽에 눌린 채 미끄러진다.
    // 새 각도에서 무언가와 겹치면 이번 스텝은 돌리지 않는다(그대로 날아가 부딪히며 정상적으로 벽꿍)
    _q3.copy(this.flyQ).slerp(_q, 1 - Math.exp(-20 * dt));
    this.flyBlocked = false;
    this.world.intersectionsWithShape(this.capsule.translation(), _q3, this.collider.shape, this.onFlyOverlap, undefined, this.collider.collisionGroups(), undefined, this.capsule);
    if (this.flyBlocked) {
      if (this.flyStyle === 'tumble') this.flyAngle -= this.flyRate * dt;
      return;
    }
    this.flyQ.copy(_q3);
    this.capsule.setRotation(this.flyQ, true);
  }

  /** 중심에서 방향 n 쪽으로 몸이 뻗은 길이(캡슐이 누워 있으면 길어진다) — 벽꿍 자리 계산용 */
  reach(n: THREE.Vector3) {
    const r = this.capsule.rotation();
    _v.set(0, 1, 0).applyQuaternion(_q.set(r.x, r.y, r.z, r.w));
    return this.capR + this.capHalf * Math.abs(_v.dot(n));
  }

  private caps = this.makeCaps();
  private makeCaps() {
    return Array.from({ length: 8 }, () => ({ a: new THREE.Vector3(), b: new THREE.Vector3(), r: 0 }));
  }

  /** 지금 보이는 자세의 몸을 캡슐 8개로(월드). 나무 벽에 몸 모양 구멍을 낼 때 쓴다 */
  silhouette() {
    const { sp, k, caps } = this;
    const T = sp.torso;
    this.root.updateMatrixWorld(true);
    const set = (i: number, part: number, ay: number, by: number, r: number, fromBone = false) => {
      const m = (fromBone ? this.parts[part].mesh : this.parts[part].pivot).matrixWorld;
      caps[i].a.set(0, ay * k, 0).applyMatrix4(m);
      caps[i].b.set(0, by * k, 0).applyMatrix4(m);
      caps[i].r = r * k;
    };
    set(0, 0, 0, 0, sp.pelvisR, true);
    set(1, 1, 0.05, sp.shoulder[1] - sp.hip[1] - 0.16, (T.r0 + T.r1) / 2 * 0.95);
    set(2, 2, sp.headR * 0.2, sp.chin ? -sp.chin.drop : 0, sp.headR, true);
    set(3, 3, 0, -sp.armLen, sp.armR[0] + 0.015);
    set(4, 4, 0, -sp.armLen, sp.armR[0] + 0.015);
    set(5, 5, 0, -sp.legLen, sp.legR[0] + 0.015);
    set(6, 6, 0, -sp.legLen, sp.legR[0] + 0.015);
    // 어깨(좌우로 누운 캡슐)
    const sh = this.parts[1].pivot.matrixWorld, sy = (T.shY - sp.hip[1] - 0.1) * k;
    caps[7].a.set(-T.shX * k, sy, 0).applyMatrix4(sh);
    caps[7].b.set(T.shX * k, sy, 0).applyMatrix4(sh);
    caps[7].r = T.shR * k;
    // 그린 자리는 물리보다 한 박자 늦다 → 캡슐 자리로 맞춘다
    const c = this.capsule.translation();
    _v.setFromMatrixPosition(this.root.matrixWorld);
    _v2.set(c.x - _v.x, c.y - _v.y, c.z - _v.z);
    for (const x of caps) (x.a.add(_v2), x.b.add(_v2));
    return caps;
  }

  private slipT = 0;
  /** 잠깐 부서지는 벽과 안 부딪힌다(몸 모양 구멍을 빠져나가는 동안) */
  slipWall(t: number) {
    this.slipT = t;
    this.collider.setCollisionGroups(GROUPS.dummySlip);
  }

  // 비행 중 속도를 직접 깎는다(사물을 부술 때)
  setFlightVelocity(v: THREE.Vector3) {
    this.capsule.setLinvel(v, true);
  }

  // ── 래그돌 ────────────────────────────────
  toRagdoll(now: number) {
    this.superFly = false;
    if (this.state === 'grabbed') this.release();
    this.setState('ragdoll');
    this.ragdollStart = now;
    this.hideStars();
    const v = this.capsule.linvel();
    this.root.scale.setScalar(1); // 총알처럼 늘어났던 몸을 되돌린 뒤 부위 자리를 잰다
    this.root.updateMatrixWorld(true);
    for (const p of this.parts) {
      p.mesh.getWorldPosition(_v);
      p.mesh.getWorldQuaternion(_q);
      p.body.setTranslation(_v, true);
      p.body.setRotation(_q, true);
      p.body.setLinvel({ x: v.x * rand(0.85, 1.05), y: v.y, z: v.z * rand(0.85, 1.05) }, true);
      const sp = Math.min(12, Math.hypot(v.x, v.z) * 0.4);
      p.body.setAngvel({ x: rand(-sp, sp), y: rand(-sp, sp), z: rand(-sp, sp) }, true);
      p.body.setEnabled(true);
      p.currP.copy(_v);
      p.prevP.copy(_v);
      p.currQ.copy(_q);
      p.prevQ.copy(_q);
      p.mesh.matrixAutoUpdate = false;
    }
    this.capsule.setEnabled(false);
    this.capsule.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
  }

  // 래그돌 부위 하나를 때림 (바닥에 쓰러진 허수아비 저글링)
  hitPart(part: number, impulse: THREE.Vector3, now: number) {
    if (!this.limp) return;
    this.sinceHit = 0;
    // 잡힌 몸통은 손에 고정돼 있으니 대신 머리가 휙 돌아간다
    const b = this.parts[this.state === 'carried' && part === TORSO ? HEAD : part].body;
    b.applyImpulse(impulse, true);
    this.ragdollStart = Math.max(this.ragdollStart, now - tuning.dummy.ragdollTime * 0.5);
  }

  private respawn(at: { x: number; y: number; z: number }) {
    this.onPoof?.(new THREE.Vector3(at.x, at.y, at.z), false);
    if (this.brain) {
      this.dead = true;
      this.park();
      return;
    }
    this.reset();
    this.spawnPop = 0;
    this.onPoof?.(new THREE.Vector3(this.home.x, this.centerY, this.home.z), true);
  }

  private recover() {
    const pelvis = this.parts[PELVIS].body.translation();
    const lim = ARENA_HALF - 0.6;
    const { x: cx, z: cz } = clearOfWalls({ x: clamp(pelvis.x, -lim, lim), z: clamp(pelvis.z, -lim, lim) }, this.capR + 0.05);
    this.capsule.setEnabled(true);
    this.capsule.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    this.capsule.setTranslation({ x: cx, y: this.centerY + 0.02, z: cz }, true);
    this.capsule.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.capsule.setGravityScale(1, true);
    this.capsule.setLinearDamping(5);
    this.collider.setCollisionGroups(GROUPS.dummy);

    for (const p of this.parts) {
      p.blendFromP.copy(p.currP);
      p.blendFromQ.copy(p.currQ);
      p.body.setEnabled(false);
      p.mesh.matrixAutoUpdate = true;
    }
    this.syncCapsule(true);
    this.root.position.copy(this.currC);
    this.root.quaternion.identity();
    this.resetPose();
    this.root.updateMatrixWorld(true);

    // 선 자세에서 각 부위가 몸(root) 기준으로 어디 있는지: 공중에서 팔다리 벌린 자세, 착지 후 평소 자세
    _m2.copy(this.root.matrixWorld).invert();
    this.parts.forEach((p, i) => {
      _m.multiplyMatrices(_m2, p.mesh.matrixWorld).decompose(this.gu.spreadP[i], this.gu.spreadQ[i], _sc);
    });
    this.idlePivots();
    this.root.updateMatrixWorld(true);
    this.parts.forEach((p, i) => {
      _m.multiplyMatrices(_m2, p.mesh.matrixWorld).decompose(this.gu.standP[i], this.gu.standQ[i], _sc);
    });
    // 누운 몸의 틀: 몸통이 선 자세의 몸통 자리에 오도록 거꾸로 맞춘 몸 전체 위치·회전
    const T = this.parts[TORSO];
    _m.compose(T.blendFromP, T.blendFromQ, _s);
    _m3.compose(this.gu.standP[TORSO], this.gu.standQ[TORSO], _s).invert();
    _m.multiply(_m3);
    _m.decompose(this.gu.lieP, this.gu.lieQ, _sc);
    // 누운 자세에서 각 부위가 그 틀 기준으로 어디 있는지
    _m2.copy(_m).invert();
    this.parts.forEach((p, i) => {
      _m3.compose(p.blendFromP, p.blendFromQ, _s);
      _m3.premultiply(_m2).decompose(this.gu.lieLP[i], this.gu.lieLQ[i], _sc);
    });
    // 선 방향: 누운 틀의 머리 쪽을 위로 세웠을 때 가장 적게 도는 방향
    _v.set(0, 1, 0).applyQuaternion(this.gu.lieQ);
    _q.setFromUnitVectors(_v, UP).multiply(this.gu.lieQ);
    _v.set(0, 0, 1).applyQuaternion(_q);
    this.yaw = Math.atan2(_v.x, _v.z);
    this.root.quaternion.setFromAxisAngle(UP, this.yaw);
    this.visualQ.copy(this.root.quaternion);
    this.root.updateMatrixWorld(true);
    this.gu.t = 0;
    this.gu.popped = false;
    this.gu.landed = false;
    this.setState('recovering');
  }

  private resetPose() {
    for (const p of this.parts) {
      p.pivot.rotation.set(0, 0, p.def.rest ?? 0);
      p.mesh.position.set(...p.def.offset).multiplyScalar(this.k);
      p.mesh.quaternion.identity();
    }
    this.parts[HEAD].mesh.scale.set(1, 1, 1);
  }

  reset() {
    this.superFly = false;
    this.goneT = -1;
    this.root.visible = true;
    if (this.state === 'grabbed') this.release();
    this.parts[TORSO].body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    for (const p of this.parts) {
      p.body.setEnabled(false);
      p.mesh.matrixAutoUpdate = true;
    }
    this.capsule.setEnabled(true);
    this.capsule.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    this.capsule.setTranslation({ x: this.home.x, y: this.centerY, z: this.home.z }, true);
    this.capsule.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    this.capsule.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.capsule.setGravityScale(1, true);
    this.capsule.setLinearDamping(5);
    this.collider.setCollisionGroups(GROUPS.dummy);
    this.stun = 0;
    this.hideStars();
    this.marks.clear();
    this.yaw = this.homeYaw;
    this.headYaw = this.headYawVel = this.tilt = this.tiltVel = 0;
    this.shakeT = -1;
    this.resetPose();
    this.spawnPop = -1;
    this.root.scale.setScalar(1);
    this.syncCapsule(true);
    this.setState('idle');
  }

  private syncCapsule(snap = false) {
    const t = this.capsule.translation();
    if (!snap) this.prevC.copy(this.currC);
    this.currC.set(t.x, t.y, t.z);
    if (snap) this.prevC.copy(this.currC);
  }

  // ── 고정 스텝 ──────────────────────────────
  preStep() {
    if (this.state === 'grabbed') this.capsule.setNextKinematicTranslation(this.holdTarget);
    if (this.state === 'carried') {
      // 몸통을 손 앞으로 끌어올린다. 바로 옮기지 않고 빠르게 따라가게 해서 팔다리·머리가 출렁이며 딸려 온다
      _v.copy(this.holdTarget);
      _v.y += this.torsoUp;
      this.carryP.lerp(_v, 1 - Math.exp(-22 / 60));
      // 플레이어를 보며 고개 숙인 듯 살짝 앞으로 구부정하게
      _q.setFromAxisAngle(UP, this.yaw).multiply(_q2.setFromAxisAngle(_X, 0.18));
      this.carryQ.slerp(_q, 1 - Math.exp(-14 / 60));
      const torso = this.parts[TORSO].body;
      torso.setNextKinematicTranslation(this.carryP);
      torso.setNextKinematicRotation(this.carryQ);
      // 머리: 관절에 각도 제한이 없어 그냥 두면 목이 부러진 듯 아래로 대롱대롱 매달린다.
      // 앞으로 푹 숙인 정도까지만 처지게 약한 스프링으로 받친다(맞으면 휙 돌아갔다 돌아온다)
      const head = this.parts[HEAD].body;
      const hr = head.rotation();
      _q2.set(hr.x, hr.y, hr.z, hr.w);
      _q.copy(this.carryQ).multiply(_q3.setFromAxisAngle(_X, 0.7)).multiply(_q2.invert()); // 지금 → 목표 회전
      if (_q.w < 0) _q.set(-_q.x, -_q.y, -_q.z, -_q.w);
      const ang = 2 * Math.acos(Math.min(1, _q.w));
      const sn = Math.sqrt(Math.max(1e-8, 1 - _q.w * _q.w));
      const w = head.angvel();
      const kS = 9, kD = 0.25; // 스프링 세기(초당), 남기는 원래 회전 비율
      head.setAngvel({ x: w.x * kD + (_q.x / sn) * ang * kS, y: w.y * kD + (_q.y / sn) * ang * kS, z: w.z * kD + (_q.z / sn) * ang * kS }, true);
    }
    if (this.state === 'flying') {
      const v = this.capsule.linvel();
      this.preVel.set(v.x, v.y, v.z);
      if (this.slipT > 0 && (this.slipT -= 1 / 60) <= 0) this.collider.setCollisionGroups(this.superFly ? GROUPS.dummySuper : GROUPS.dummy);
      if (this.flyStyle !== 'flail') this.steerFlight(1 / 60);
    }
  }

  postStep(dt: number, now: number, ragdollCount: number) {
    if (this.goneT >= 0) {
      this.goneT -= dt;
      if (this.goneT < 0) {
        this.capsule.setEnabled(true);
        this.root.visible = true;
        this.spawnPop = 0;
        this.onPoof?.(new THREE.Vector3(this.home.x, this.centerY, this.home.z), true);
      }
      return;
    }
    this.stateTime += dt;
    this.sinceHit += dt;
    const d = tuning.dummy;

    this.regrabCooldown = Math.max(0, this.regrabCooldown - dt);
    switch (this.state) {
      case 'grabbed':
        // 얼얼하게 잡힌 채로 시간이 다 되면 정신 차리고 버둥대기 시작
        this.gripLeft -= dt;
        if (this.gripLeft <= 0) {
          if (this.dazedGrab) {
            this.dazedGrab = false;
            this.stun = 0;
            this.shakeOff();
            this.gripMax = this.gripLeft = d.grabHoldFresh;
          } else this.escapeReady = true;
        }
        break;
      case 'idle':
        if (this.sinceHit > d.stunDecayDelay) this.stun = Math.max(0, this.stun - dt);
        this.landBump();
        break;
      case 'stunned':
        this.landBump();
        if (this.stateTime > d.stunTime) {
          this.stun = 0;
          this.setState('idle');
          this.shakeOff();
        }
        break;
      case 'flying': {
        const v = this.capsule.linvel();
        const speed = Math.hypot(v.x, v.y, v.z);
        const t = this.capsule.translation();
        // 바닥을 스치듯 빠르게 날아가는 중이면 아직 래그돌로 바꾸지 않는다(벽에 꽂히는 판정을 놓치지 않게)
        const nearGround = t.y < this.centerY + 0.08 && v.y <= 0.5 && Math.hypot(v.x, v.z) < 10;
        if ((this.stateTime > 0.25 && speed < d.ragdollSpeed) || (this.stateTime > 0.3 && nearGround) || this.stateTime > 3.5) {
          this.toRagdoll(now);
        }
        break;
      }
      case 'ragdoll': {
        const pv = this.parts[PELVIS].body.linvel();
        const still = Math.hypot(pv.x, pv.y, pv.z) < 0.6;
        const overCap = ragdollCount > d.maxRagdolls;
        // 벽을 뚫고 마당으로 나갔으면 잠깐 누워 있다가 '뿅' 사라지고 제자리에 다시 선다
        const pp = this.parts[PELVIS].body.translation();
        // 체력이 다한 적: X 눈으로 잠깐 누워 있다가 뿅 사라진다
        if (this.dead) {
          const w = tuning.goblin.corpseTime;
          if ((now - this.ragdollStart > w && still) || now - this.ragdollStart > w + 1.5 || overCap) this.respawn(pp);
          break;
        }
        if (Math.abs(pp.x) > ARENA_HALF || Math.abs(pp.z) > ARENA_HALF) {
          const wait = tuning.walls.respawnDelay;
          if ((now - this.ragdollStart > wait && still) || now - this.ragdollStart > wait + 2.5 || overCap) this.respawn(pp);
          break;
        }
        if ((now - this.ragdollStart > d.ragdollTime && still) || now - this.ragdollStart > d.ragdollTime + 2 || overCap) this.recover();
        break;
      }
      case 'recovering':
        if (this.stateTime > d.recoverTime) {
          for (const p of this.parts) p.mesh.matrixAutoUpdate = true;
          this.resetPose();
          this.setState('idle');
          this.shakeOff(); // 일어나서도 정신 차리며 고개 털기
        }
        break;
    }

    if (this.limp) {
      for (const p of this.parts) {
        p.prevP.copy(p.currP);
        p.prevQ.copy(p.currQ);
        const t = p.body.translation();
        const r = p.body.rotation();
        p.currP.set(t.x, t.y, t.z);
        p.currQ.set(r.x, r.y, r.z, r.w);
      }
    } else if (this.state !== 'recovering') {
      this.syncCapsule();
    }
  }

  // 고개는 돌리지 않고 눈동자만 플레이어를 따라간다. eyeRange(도)를 넘으면 눈이 끝에 머물고, 훨씬 넘으면(뒤쪽) 정면으로 돌아온다
  private followEyes(dt: number) {
    const D = tuning.dummy;
    let tx = 0, ty = 0;
    if (this.viewer && !this.limp) {
      _v.copy(this.viewer);
      this.parts[HEAD].mesh.worldToLocal(_v);
      const yaw = Math.atan2(_v.x, _v.z), pitch = Math.atan2(_v.y, Math.hypot(_v.x, _v.z));
      const range = (D.eyeRange * Math.PI) / 180;
      if (Math.abs(yaw) < range + 0.6) {
        tx = clamp(yaw / range, -1, 1) * D.eyeAmount;
        ty = clamp(pitch / range, -1, 1) * D.eyeAmount;
      }
    }
    const a = 1 - Math.exp(-D.eyeSpeed * dt);
    this.eyeX += (tx - this.eyeX) * a;
    this.eyeY += (ty - this.eyeY) * a;
    this.face.look(this.eyeX, this.eyeY);
  }

  // ── 렌더 ─────────────────────────────────
  render(alpha: number, dt: number) {
    if (!this.root.visible) return; // 치워 둔 몸
    this.time += dt;
    const head = this.parts[HEAD];

    this.marks.update(dt);
    if (this.stars.visible) this.animStars(dt);
    if (this.shakeT >= 0) {
      this.shakeT += dt;
      if (this.shakeT > tuning.dummy.shakeTime) this.shakeT = -1;
    }
    this.face.set(this.expression());
    this.face.update(dt);
    this.followEyes(dt);

    if (this.limp) {
      for (const p of this.parts) {
        _v.lerpVectors(p.prevP, p.currP, alpha);
        _q.slerpQuaternions(p.prevQ, p.currQ, alpha);
        this.setMeshWorld(p, _v, _q);
      }
      return;
    }

    if (this.state === 'recovering') {
      this.renderGetUp(dt);
      return;
    }

    this.root.position.lerpVectors(this.prevC, this.currC, alpha);
    // '뿅': 0에서 살짝 넘치게 커졌다가 제 크기로
    if (this.spawnPop >= 0) {
      this.spawnPop += dt;
      const t = Math.min(1, this.spawnPop / 0.32);
      const sc = t < 0.6 ? (t / 0.6) * 1.18 : 1.18 - ((t - 0.6) / 0.4) * 0.18;
      this.root.scale.setScalar(Math.max(0.001, sc));
      if (t >= 1) {
        this.spawnPop = -1;
        this.root.scale.setScalar(1);
      }
    }

    // 머리·몸통 스프링
    this.headYawVel += (-this.headYaw * 160 - this.headYawVel * 9) * dt;
    this.headYaw += this.headYawVel * dt;
    this.tiltVel += (-this.tilt * 90 - this.tiltVel * 7) * dt;
    this.tilt += this.tiltVel * dt;
    this.squash = damp(this.squash, 0, 14, dt);

    const target = _q.setFromAxisAngle(UP, this.yaw);
    const pose = { armUp: 0, armOut: 0.08, legSwing: 0, legOut: 0, torsoPitch: 0, headPitch: 0 };
    let roll = 0;
    let stretch = 0;

    if (this.state === 'flying' && this.flyStyle === 'bullet') {
      // 총알: 머리부터 곧게, 팔은 몸에 붙이고 다리는 모은 채 길이 방향으로 빙글
      const v = this.capsule.linvel();
      this.spin += dt * this.flyRate;
      roll = this.spin;
      stretch = tuning.flight.bulletStretch * clamp(Math.hypot(v.x, v.y, v.z) / 25, 0, 1);
      pose.armOut = this.sp.idleArm;
      pose.legSwing = Math.sin(this.time * 45) * 0.04;
      pose.legOut = -0.03;
      pose.headPitch = -0.15;
      this.visualQ.slerp(this.flyQ, 1 - Math.exp(-30 * dt));
    } else if (this.state === 'flying' && this.flyStyle === 'tumble') {
      // 공중제비: 팔다리를 대자로 벌리고 앞뒤로 휙휙 구른다
      pose.armUp = 0.25;
      pose.armOut = 1.35 + Math.sin(this.time * 13) * 0.12;
      pose.legOut = 0.32;
      pose.legSwing = Math.sin(this.time * 11) * 0.15;
      pose.headPitch = 0.25;
      this.visualQ.slerp(this.flyQ, 1 - Math.exp(-30 * dt));
    } else if (this.state === 'flying') {
      // 날아가는 방향의 반대를 보고, 뒤로 젖혀진 채 빙글 돈다
      const v = this.capsule.linvel();
      const hs = Math.hypot(v.x, v.z);
      const back = Math.atan2(-v.x, -v.z);
      this.spin += dt * Math.min(14, hs * 0.35);
      const lean = clamp(hs / 18, 0, 1) * 1.25;
      target.setFromAxisAngle(UP, back);
      target.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -lean));
      target.multiply(new THREE.Quaternion().setFromAxisAngle(UP, this.spin * 0.3));
      pose.armUp = 2.6 + Math.sin(this.time * 25) * 0.25;
      pose.armOut = 0.5;
      pose.legSwing = Math.sin(this.time * 20) * 0.5;
      pose.headPitch = -0.4;
      this.visualQ.slerp(target, 1 - Math.exp(-18 * dt));
    } else if (this.state === 'grabbed') {
      // 버둥댈수록 팔다리를 더 빠르고 크게 휘젓고 몸을 비튼다
      const st = this.struggle;
      const f = 0.6 + st * 1.2;
      pose.armUp = 0.25 + Math.sin(this.time * 14 * f) * (0.1 + st * 0.5);
      pose.armOut = 1.1 + Math.sin(this.time * 17 * f) * (0.15 + st * 0.6);
      pose.legSwing = Math.sin(this.time * 9 * f) * (0.15 + st * 0.6);
      pose.headPitch = this.dazedGrab ? 0.3 : -0.25;
      this.tilt += Math.sin(this.time * 21 * f) * dt * st * 6;
      this.visualQ.slerp(target, 1 - Math.exp(-25 * dt));
    } else {
      if (this.state === 'stunned') {
        pose.headPitch = 0.3 + Math.sin(this.time * 3) * 0.1;
        pose.torsoPitch = 0.12;
        pose.armOut = 0.32;
        this.tilt += Math.sin(this.time * 2.5) * dt * 0.4;
      } else {
        pose.armOut = this.sp.idleArm + Math.sin(this.time * 1.5) * 0.02; // 곧게 내려오되 몸통에 파묻히지 않게
      }
      this.visualQ.slerp(target, 1 - Math.exp(-14 * dt));
    }
    this.root.quaternion.copy(this.visualQ);
    if (roll) this.root.quaternion.multiply(_q2.setFromAxisAngle(UP, roll));
    if (this.spawnPop < 0) this.root.scale.set(1 - stretch * 0.5, 1 + stretch, 1 - stretch * 0.5);
    const act = this.brain && (this.state === 'idle' || this.state === 'stunned') ? this.brain.pose(alpha / 60, dt) : null;
    if (act) this.applyAct(act);
    else if (this.brain && this.state === 'grabbed' && this.stateTime < 0.12) this.applyAct(this.brain.lifted(1 - this.stateTime / 0.12));

    const P = this.parts;
    // 고개 털기: 좌우로 빠르게 몇 번 흔들고 잦아든다. 고개는 살짝 갸웃, 몸통은 반대로 조금
    let sh = 0;
    if (this.shakeT >= 0 && (this.state === 'idle' || this.state === 'grabbed')) {
      const D = tuning.dummy;
      const u = this.shakeT / D.shakeTime;
      sh = Math.sin(u * Math.PI * 2 * D.shakeSwings) * Math.min(1, u * 8) * Math.pow(1 - u, 1.3) * D.shakeAmp;
    }
    P[TORSO].pivot.rotation.set(pose.torsoPitch, -sh * 0.12, this.tilt * 0.35);
    P[HEAD].pivot.rotation.set(pose.headPitch, this.headYaw * 0.9 + sh, this.headYaw * 0.15 + sh * 0.3);
    P[ARM_L].pivot.rotation.set(-pose.armUp, 0, pose.armOut);
    P[ARM_R].pivot.rotation.set(-pose.armUp * (this.state === 'flying' ? 0.85 : 1), 0, -pose.armOut);
    P[LEG_L].pivot.rotation.set(pose.legSwing, 0, 0.04 + pose.legOut);
    P[LEG_R].pivot.rotation.set(-pose.legSwing, 0, -0.04 - pose.legOut);
    P[ARM_R].pivot.scale.y = act ? act.reach : 1;
    if (act) {
      P[TORSO].pivot.rotation.set(act.tp, act.ty - sh * 0.12, act.tr + this.tilt * 0.35);
      P[HEAD].pivot.rotation.set(act.hp, act.hy + this.headYaw * 0.9 + sh, act.hr + this.headYaw * 0.15 + sh * 0.3);
      P[ARM_L].pivot.rotation.set(-act.uL, 0, act.oL);
      P[ARM_R].pivot.rotation.set(-act.uR, 0, -act.oR);
      P[LEG_L].pivot.rotation.set(act.lL, 0, 0.04 + act.lo);
      P[LEG_R].pivot.rotation.set(act.lR, 0, -0.04 - act.lo);
    }
    if (this.brain) {
      const kp = this.brain.knife.pivot;
      kp.rotation.x = act ? act.knife : 0;
      kp.scale.y = act ? 1 / act.reach : 1; // 늘어난 팔에 칼까지 늘어나지 않게
    }
    const sq = this.squash;
    head.mesh.scale.set(1 + sq * 0.25, 1 - sq * 0.2, 1 + sq * 0.15);
  }

  // 몸 전체를 눕히고 기울이고 늘인다(발바닥 기준). 앞으로 누우면 머리 끝이 캡슐 앞면을 넘지 않게 뒤로 당긴다(벽을 뚫고 보이지 않게)
  private applyAct(a: ActPose) {
    const r = this.root;
    r.quaternion.multiply(_q2.setFromAxisAngle(_X, a.pitch));
    if (a.roll) r.quaternion.multiply(_q2.setFromAxisAngle(_Z, a.roll));
    const sxz = 1 / Math.sqrt(a.sy);
    if (this.spawnPop < 0) r.scale.set(sxz, a.sy, sxz);
    r.position.y += a.dy + this.centerY * (a.sy - 1) * Math.cos(Math.min(1.57, Math.abs(a.pitch)));
    const back = Math.max(0, this.topY * a.sy * Math.sin(Math.max(0, a.pitch)) - this.capR);
    r.position.x -= Math.sin(this.yaw) * back;
    r.position.z -= Math.cos(this.yaw) * back;
  }

  // ── 일어나기: 카툰식 '뿅' ─────────────────────
  // 누운 채 납작하게 눌렸다가 → 늘어나며 튀어 올라 공중에서 선 자세가 되고 → 착지하며 찌그러졌다 돌아온다.
  // 몸 전체를 한 틀로 움직이고 부위 자세는 그 틀 안에서만 바꾼다(부위가 바닥·몸통을 뚫고 미끄러지지 않게)
  private renderGetUp(dt: number) {
    const D = tuning.dummy;
    const g = this.gu;
    g.t = Math.min(1, g.t + dt / D.recoverTime);
    const t = g.t;
    const A = D.getUpCrouch; // 눌리는 구간 끝 = 뛰어오르는 순간
    const B = 0.7; // 착지 순간
    const u = clamp((t - A) / (B - A), 0, 1); // 공중 진행
    const k = this.k;

    // 틀 위치·회전: 누운 자리 → 선 자리. 높이는 포물선(뛰어오르는 순간부터 속도가 붙는다)
    const m = smooth(u);
    _fp.lerpVectors(g.lieP, this.currC, m);
    _fp.y = g.lieP.y + (this.currC.y - g.lieP.y) * smooth(Math.min(1, u * 1.6)) + D.getUpHop * k * Math.sin(Math.PI * u);
    _fq.slerpQuaternions(g.lieQ, this.root.quaternion, smooth(Math.min(1, u * 1.25)));
    _fm.compose(_fp, _fq, _s);

    // 세로 늘이기·찌그러뜨리기: 열쇠 값 사이를 부드럽게 잇는다(구간 경계에서 튀지 않게)
    const sy = keyed(t, [
      [0, 1],
      [A, 0.72], // 바닥에서 납작하게 모았다가
      [A + 0.1, 1.22], // 늘어나며 튀어 오르고
      [B - 0.06, 1.0],
      [B + 0.08, 0.8], // 착지하며 찌그러졌다가
      [0.9, 1.04],
      [1, 1],
    ]);
    const sxz = 1 / Math.sqrt(sy);
    // 기준점은 발 높이(누워 있을 땐 바닥): 바닥에서 위로 눌리고 늘어난다. 끊김 없이 이어지는 값
    const pivotY = Math.max(0, _fp.y - this.centerY);
    _sm.makeTranslation(_fp.x, pivotY, _fp.z)
      .multiply(_m3.makeScale(sxz, sy, sxz))
      .multiply(_m4.makeTranslation(-_fp.x, -pivotY, -_fp.z))
      .multiply(_fm);

    // 부위 자세: 누운 자세 → (공중) 팔다리 벌린 자세 → (착지하며) 평소 자세
    const a = smooth(clamp(u / 0.6, 0, 1));
    const b = smooth(clamp((t - (B - 0.1)) / (1 - (B - 0.1)), 0, 1));
    this.parts.forEach((p, i) => {
      _v.lerpVectors(g.lieLP[i], g.spreadP[i], a).lerp(g.standP[i], b);
      _q.slerpQuaternions(g.lieLQ[i], g.spreadQ[i], a).slerp(g.standQ[i], b);
      _m.compose(_v, _q, _s).premultiply(_sm);
      p.mesh.matrixAutoUpdate = false;
      const parent = p.mesh.parent!;
      parent.updateWorldMatrix(true, false);
      p.mesh.matrix.multiplyMatrices(_m2.copy(parent.matrixWorld).invert(), _m);
    });

    if (!g.popped && t >= A) {
      g.popped = true;
      this.onGetUp?.(_v.set(g.lieP.x, 0.05, g.lieP.z), false);
    }
    if (!g.landed && t >= B) {
      g.landed = true;
      this.onGetUp?.(_v.set(this.currC.x, 0.05, this.currC.z), true);
    }
  }

  // 평소 서 있는 자세의 관절 각(render의 기본 자세와 같아야 일어난 뒤 자세가 튀지 않는다)
  private idlePivots() {
    const P = this.parts;
    P[TORSO].pivot.rotation.set(0, 0, 0);
    P[HEAD].pivot.rotation.set(0, 0, 0);
    P[ARM_L].pivot.rotation.set(0, 0, this.sp.idleArm);
    P[ARM_R].pivot.rotation.set(0, 0, -this.sp.idleArm);
    P[LEG_L].pivot.rotation.set(0, 0, 0.04);
    P[LEG_R].pivot.rotation.set(0, 0, -0.04);
  }

  // 상태 → 표정 (글자 대신 얼굴로 알린다)
  private expression(): Expr {
    const s = this.state;
    if (s === 'flying') return 'fly';
    if (this.sinceHit < 0.3) return 'hit';
    if (s === 'idle' && this.brain?.act === 'splat') return 'hit'; // 벽에 박음
    if (s === 'recovering' && !this.gu.landed) return 'hit'; // 끙차: 질끈 감고 튀어 오른다
    if (this.shakeT >= 0 && (s === 'idle' || s === 'grabbed')) return 'hit'; // 고개 털 땐 질끈
    if (s === 'ragdoll' || s === 'carried') return 'fly';
    if (s === 'stunned' || (s === 'grabbed' && this.dazedGrab)) return 'stun';
    if (s === 'grabbed') return 'grab';
    return 'idle';
  }

  private setMeshWorld(p: Part, pos: THREE.Vector3, quat: THREE.Quaternion) {
    p.mesh.matrixAutoUpdate = false;
    const parent = p.mesh.parent!;
    parent.updateWorldMatrix(true, false);
    _m.compose(pos, quat, _s);
    _m2.copy(parent.matrixWorld).invert();
    p.mesh.matrix.multiplyMatrices(_m2, _m);
  }
}

