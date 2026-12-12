import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RAPIER, GROUPS, G, groups, type Physics } from '../physics/world';
import { toonInstanced, toonVertexMat, toonMat, paint } from '../render/toon';
import { rand } from '../core/pool';
import { tuning } from '../debug/tuning';

// 부서지는 벽: 방 벽 4면을 2m 패널로 나눈다.
// 패널은 미리 4조각으로 나눠 둔 잔해로 바꿔치기하고(실시간으로 쪼개지 않음), 몇 초 뒤 조각들이 통통 튀며 돌아와 '뿅' 메워진다.
// 패널에는 부풀린 외곽선을 쓰지 않는다(촘촘히 붙인 상자끼리 이음매에 선이 비친다). 대신 벽 윗단과 구멍 가장자리에만
// 얇은 검은 테 막대를 실제로 놓아서, 멀쩡할 때는 통짜 벽처럼 보이고 구멍이 나면 구멍 둘레에만 선이 생긴다.

export const WALL_COLOR = 0x5f8f9c;
export const BAND_COLOR = 0x4a7480;
export const WALL_H = 6;
export const WALL_T = 1;
const P = 2; // 패널 한 변
const BAND_H = 1.1;
const PIECE = 0.92; // 조각 한 변(사분면 1m보다 조금 작게)
const MAX_PIECES = 64; // 동시에 굴러다니는 조각 수 상한(16패널 분량)
const RETURN_DUR = 0.42;
const RETURN_STAGGER = 0.07;
const POP_DUR = 0.22;
const OCCUPY_GROUPS = groups(0xffff, G.PLAYER | G.DUMMY | G.RAGDOLL);
const OCCUPY_SHAPE = new RAPIER.Cuboid(P / 2 - 0.05, P / 2 - 0.05, WALL_T / 2);

interface Panel {
  id: number;
  wall: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  normal: THREE.Vector3; // 방 안쪽
  u: number; // 벽을 따라가는 좌표
  bottom: boolean;
  mesh: THREE.InstancedMesh;
  index: number;
  collider: RAPIER.Collider;
  broken: boolean;
  brokenAt: number;
  returning: number; // <0 이면 아님, 아니면 돌아오기 시작한 뒤 시간
  pop: number; // 메워진 뒤 '뿅' 시간 (<0 이면 끝)
  pieces: Piece[];
  col: number;
  row: number;
}

interface Piece {
  body: RAPIER.RigidBody;
  index: number;
  owner: Panel | null;
  slot: THREE.Vector3; // 패널 안 제자리(월드)
  color: THREE.Color;
  prevP: THREE.Vector3;
  currP: THREE.Vector3;
  prevQ: THREE.Quaternion;
  currQ: THREE.Quaternion;
  fromP: THREE.Vector3;
  fromQ: THREE.Quaternion;
  delay: number;
  trailT: number; // 연기 꼬리 다음 방울까지 남은 시간
  state: 'idle' | 'free' | 'return';
}

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

export class Walls {
  readonly panels: Panel[] = [];
  private pieces: Piece[] = [];
  private nextPiece = 0;
  private pieceMesh: THREE.InstancedMesh;
  private meshes: THREE.InstancedMesh[] = [];
  private now = 0;
  private grid: (Panel | undefined)[][][] = []; // [벽][열][행]
  private cols: number;
  private rows: number;
  private rims: THREE.InstancedMesh;
  private rimCount = 0;
  private rimsDirty = true;
  /** 구멍이 메워질 때(위치, 방 안쪽 방향) — 소리·먼지용 */
  onRestore?: (pos: THREE.Vector3, normal: THREE.Vector3) => void;
  // 빠르게 날아가는 조각 뒤에 연기 꼬리를 남길 때 부른다
  onTrail?: (pos: THREE.Vector3, speed: number) => void;

  constructor(
    private phys: Physics,
    scene: THREE.Scene,
    half: number,
  ) {
    const cols = (this.cols = Math.round((half * 2) / P));
    const rows = (this.rows = Math.round(WALL_H / P));
    this.grid = [0, 1, 2, 3].map(() => Array.from({ length: cols }, () => new Array<Panel | undefined>(rows)));
    // 아랫줄 패널은 띠까지 한 지오메트리로
    // 이웃과 5mm씩 겹치게 해서 경계에 실금이 비치지 않게 한다
    const W = P + 0.01;
    const upperGeo = paint(new THREE.BoxGeometry(W, W, WALL_T), WALL_COLOR);
    const bottomGeo = mergeGeometries([
      paint(new THREE.BoxGeometry(W, P - BAND_H + 0.005, WALL_T).translate(0, BAND_H / 2 + 0.0025, 0), WALL_COLOR),
      paint(new THREE.BoxGeometry(W, BAND_H, WALL_T + 0.02).translate(0, BAND_H / 2 - P / 2, 0), BAND_COLOR),
    ]);
    const nWall = 4 * cols;
    const bottomMesh = toonInstanced(bottomGeo, toonVertexMat(), nWall, { outline: false, cast: false });
    const upperMesh = toonInstanced(upperGeo, toonVertexMat(), nWall * (rows - 1), { outline: false, cast: false });
    this.meshes.push(bottomMesh, upperMesh);
    scene.add(bottomMesh, upperMesh);

    // 벽 4면: [벽 중심선 좌표, 방 안쪽 법선, 벽이 x축을 따라가는가]
    const defs: [THREE.Vector3, THREE.Vector3, boolean][] = [
      [new THREE.Vector3(0, 0, -half - WALL_T / 2), new THREE.Vector3(0, 0, 1), true],
      [new THREE.Vector3(0, 0, half + WALL_T / 2), new THREE.Vector3(0, 0, -1), true],
      [new THREE.Vector3(-half - WALL_T / 2, 0, 0), new THREE.Vector3(1, 0, 0), false],
      [new THREE.Vector3(half + WALL_T / 2, 0, 0), new THREE.Vector3(-1, 0, 0), false],
    ];
    let bi = 0;
    let ui = 0;
    defs.forEach(([base, normal, alongX], wall) => {
      const quat = alongX ? new THREE.Quaternion() : new THREE.Quaternion().setFromAxisAngle(UP, Math.PI / 2);
      for (let i = 0; i < cols; i++) {
        const u = -half + P * (i + 0.5);
        for (let j = 0; j < rows; j++) {
          const pos = alongX ? new THREE.Vector3(u, P * (j + 0.5), base.z) : new THREE.Vector3(base.x, P * (j + 0.5), u);
          const bottom = j === 0;
          const half3 = alongX ? [P / 2, P / 2, WALL_T / 2] : [WALL_T / 2, P / 2, P / 2];
          const collider = phys.world.createCollider(
            RAPIER.ColliderDesc.cuboid(half3[0], half3[1], half3[2])
              .setTranslation(pos.x, pos.y, pos.z)
              .setCollisionGroups(GROUPS.static)
              .setFriction(0.9)
              .setRestitution(0.1),
          );
          const panel: Panel = {
            id: this.panels.length,
            wall,
            pos,
            quat,
            normal,
            u,
            bottom,
            mesh: bottom ? bottomMesh : upperMesh,
            index: bottom ? bi++ : ui++,
            collider,
            broken: false,
            brokenAt: 0,
            returning: -1,
            pop: -1,
            pieces: [],
            col: i,
            row: j,
          };
          this.grid[wall][i][j] = panel;
          phys.own(collider, { kind: 'wall', id: panel.id });
          this.panels.push(panel);
          this.writePanel(panel, 1);
        }
      }
    });
    for (const m of this.meshes) m.instanceMatrix.needsUpdate = true;

    // 검은 테 막대(구멍 둘레 앞뒤 + 벽 윗단 앞뒤)
    this.rims = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x15151a }), this.panels.length * 8 + this.panels.length * 2);
    this.rims.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rims.frustumCulled = false;
    this.rims.count = 0;
    scene.add(this.rims);

    // 조각: 색은 인스턴스마다(벽색/띠색)
    this.pieceMesh = toonInstanced(new THREE.BoxGeometry(PIECE, PIECE, PIECE), toonMat(0xffffff), MAX_PIECES, { outline: 0.025, cast: true });
    this.pieceMesh.visible = false; // 굴러다니는 조각이 있을 때만 그린다
    scene.add(this.pieceMesh);
    const white = new THREE.Color(0xffffff);
    for (let i = 0; i < MAX_PIECES; i++) {
      const body = phys.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(0, -50, 0).setLinearDamping(0.15).setAngularDamping(0.4).setCanSleep(true).setEnabled(false),
      );
      const c = phys.world.createCollider(
        RAPIER.ColliderDesc.cuboid(PIECE / 2, PIECE / 2, PIECE / 2).setDensity(400).setFriction(0.9).setRestitution(0.25).setCollisionGroups(GROUPS.debris),
        body,
      );
      phys.own(c, { kind: 'debris' });
      this.pieces.push({
        body,
        index: i,
        owner: null,
        slot: new THREE.Vector3(),
        color: white.clone(),
        prevP: new THREE.Vector3(),
        currP: new THREE.Vector3(),
        prevQ: new THREE.Quaternion(),
        currQ: new THREE.Quaternion(),
        fromP: new THREE.Vector3(),
        fromQ: new THREE.Quaternion(),
        delay: 0,
        trailT: 0,
        state: 'idle',
      });
      _m.makeScale(0, 0, 0);
      this.pieceMesh.setMatrixAt(i, _m);
      this.pieceMesh.setColorAt(i, white);
    }
  }

  // 패널 이웃 판정: 열 밖은 모서리 기둥(멀쩡), 행 밖은 바닥·하늘(테 없음)
  private intactAt(wall: number, col: number, row: number): boolean | null {
    if (row < 0 || row >= this.rows) return null;
    if (col < 0 || col >= this.cols) return true;
    return !this.grid[wall][col][row]!.broken;
  }

  private rebuildRims() {
    this.rimsDirty = false;
    this.rimCount = 0;
    const R = 0.07; // 테 두께
    const D = 0.07; // 테 깊이
    for (const p of this.panels) {
      _v.set(0, 0, 1).applyQuaternion(p.quat);
      const front = Math.sign(_v.dot(p.normal)); // 방 쪽이 로컬 +z 인가 -z 인가
      const zs = [front * (WALL_T / 2 - D / 2 + 0.004), -front * (WALL_T / 2 - D / 2 + 0.004)];
      if (!p.broken) {
        // 멀쩡한 맨 윗줄: 벽 윗단 모서리 선
        if (p.row === this.rows - 1) for (const z of zs) this.addRim(p, 0, P / 2, z, P + 0.01, R, D);
        continue;
      }
      // 구멍: 멀쩡한 이웃과 맞닿은 변마다 앞뒤로. 옆벽은 패널이 90° 돌아가 있어 로컬 +x 쪽 이웃이 열 번호 -1일 수 있다
      _v.set(1, 0, 0).applyQuaternion(p.quat);
      const sx = Math.sign(p.wall < 2 ? _v.x : _v.z);
      const edges: [number, number, number, number, number, number][] = [
        [-sx, 0, -P / 2 + R / 2, 0, R, P], // 로컬 왼
        [sx, 0, P / 2 - R / 2, 0, R, P], // 로컬 오
        [0, -1, 0, -P / 2 + R / 2, P, R], // 아래
        [0, 1, 0, P / 2 - R / 2, P, R], // 위
      ];
      for (const [dc, dr, x, y, w, h] of edges) {
        if (this.intactAt(p.wall, p.col + dc, p.row + dr) !== true) continue;
        for (const z of zs) this.addRim(p, x, y, z, w, h, D);
      }
    }
    this.rims.count = this.rimCount;
    this.rims.instanceMatrix.needsUpdate = true;
  }

  private addRim(p: Panel, x: number, y: number, z: number, w: number, h: number, d: number) {
    _p.set(x, y, z).applyQuaternion(p.quat).add(p.pos);
    _s.set(w, h, d);
    _m.compose(_p, p.quat, _s);
    this.rims.setMatrixAt(this.rimCount++, _m);
  }

  get(id: number) {
    return this.panels[id];
  }

  private writePanel(p: Panel, scale: number) {
    _s.setScalar(scale);
    _m.compose(p.pos, p.quat, _s);
    p.mesh.setMatrixAt(p.index, _m);
    p.mesh.instanceMatrix.needsUpdate = true;
  }

  // 세게 부딪힘: 맞은 자리 둘레 패널을 부수고 조각을 날린다. 부순 패널 목록을 돌려준다(그 위 균열 지우기용)
  smash(hitId: number, point: THREE.Vector3, vel: THREE.Vector3): Panel[] {
    const hit = this.panels[hitId];
    const r = tuning.walls.breakRadius;
    const pu = hit.wall < 2 ? point.x : point.z;
    const out: Panel[] = [];
    for (const p of this.panels) {
      if (p.wall !== hit.wall || p.broken) continue;
      const dx = Math.max(Math.abs(pu - p.u) - P / 2, 0);
      const dy = Math.max(Math.abs(point.y - p.pos.y) - P / 2, 0);
      if (p !== hit && dx * dx + dy * dy > r * r) continue;
      this.breakPanel(p, point, vel);
      out.push(p);
    }
    return out;
  }

  private breakPanel(p: Panel, point: THREE.Vector3, vel: THREE.Vector3) {
    p.broken = true;
    p.brokenAt = this.now;
    p.returning = -1;
    p.pop = -1;
    p.collider.setEnabled(false);
    this.writePanel(p, 0);
    this.rimsDirty = true;
    for (const old of p.pieces) if (old.owner === p) old.owner = null;
    p.pieces = [];

    const speed = vel.length();
    const k = tuning.walls.pieceSpeed;
    // 사분면 4조각
    for (const [a, b] of [
      [-0.5, -0.5],
      [0.5, -0.5],
      [-0.5, 0.5],
      [0.5, 0.5],
    ]) {
      const piece = this.takePiece();
      piece.owner = p;
      p.pieces.push(piece);
      piece.slot.set(a, b, 0).applyQuaternion(p.quat).add(p.pos);
      const isBand = p.bottom && b < 0;
      piece.color.setHex(isBand ? BAND_COLOR : WALL_COLOR);
      this.pieceMesh.setColorAt(piece.index, piece.color);
      // 맞은 자리에서 바깥으로 퍼지며, 날아가던 방향으로 끌려간다
      _v.copy(piece.slot).sub(point);
      _v.y *= 0.5;
      _v.normalize();
      const body = piece.body;
      body.setEnabled(true);
      body.setTranslation(piece.slot, true);
      body.setRotation(p.quat, true);
      body.setLinvel(
        {
          x: vel.x * rand(0.3, 0.55) * k + _v.x * rand(1.5, 3.5),
          y: Math.abs(vel.y) * 0.2 + rand(1, 3.5) + _v.y * 2,
          z: vel.z * rand(0.3, 0.55) * k + _v.z * rand(1.5, 3.5),
        },
        true,
      );
      const sp = 4 + speed * 0.3;
      body.setAngvel({ x: rand(-sp, sp), y: rand(-sp, sp), z: rand(-sp, sp) }, true);
      piece.state = 'free';
      piece.trailT = 0;
      piece.currP.copy(piece.slot);
      piece.prevP.copy(piece.slot);
      piece.currQ.copy(p.quat);
      piece.prevQ.copy(p.quat);
    }
    if (this.pieceMesh.instanceColor) this.pieceMesh.instanceColor.needsUpdate = true;
  }

  // 오래된 조각부터 재사용. 그 조각의 원래 패널은 조각 없이 '뿅'만 하고 메워진다
  private takePiece() {
    const piece = this.pieces[this.nextPiece];
    this.nextPiece = (this.nextPiece + 1) % MAX_PIECES;
    if (piece.owner) {
      const o = piece.owner;
      o.pieces = o.pieces.filter((x) => x !== piece);
      piece.owner = null;
    }
    return piece;
  }

  // 구멍 자리에 사람·허수아비가 있으면 메우지 않고 기다린다
  private occupied(p: Panel) {
    let hit = false;
    this.phys.world.intersectionsWithShape(p.pos, p.quat, OCCUPY_SHAPE, () => {
      hit = true;
      return false;
    }, undefined, OCCUPY_GROUPS);
    return hit;
  }

  step(dt: number) {
    this.now += dt;
    for (const piece of this.pieces) {
      if (piece.state !== 'free') continue;
      piece.prevP.copy(piece.currP);
      piece.prevQ.copy(piece.currQ);
      const t = piece.body.translation();
      const r = piece.body.rotation();
      piece.currP.set(t.x, t.y, t.z);
      piece.currQ.set(r.x, r.y, r.z, r.w);
      if (this.onTrail) {
        piece.trailT -= dt;
        const lv = piece.body.linvel();
        const v2 = lv.x * lv.x + lv.y * lv.y + lv.z * lv.z;
        const S = tuning.smoke;
        if (piece.trailT <= 0 && v2 > S.trailSpeed * S.trailSpeed) {
          piece.trailT = S.trailEvery;
          this.onTrail(piece.currP, Math.sqrt(v2));
        }
      }
    }
    for (const p of this.panels) {
      if (!p.broken) continue;
      if (p.returning < 0) {
        if (this.now - p.brokenAt < tuning.walls.restoreTime) continue;
        if (this.occupied(p)) {
          p.brokenAt += 0.5;
          continue;
        }
        // 조각들이 하나씩 통통 튀어 제자리로
        p.returning = 0;
        p.pieces.forEach((piece, i) => {
          piece.body.setEnabled(false);
          piece.state = 'return';
          piece.fromP.copy(piece.currP);
          piece.fromQ.copy(piece.currQ);
          piece.delay = i * RETURN_STAGGER;
        });
        continue;
      }
      p.returning += dt;
      const total = RETURN_DUR + Math.max(0, p.pieces.length - 1) * RETURN_STAGGER;
      if (p.returning >= total) {
        for (const piece of p.pieces) {
          piece.state = 'idle';
          piece.owner = null;
          _m.makeScale(0, 0, 0);
          this.pieceMesh.setMatrixAt(piece.index, _m);
        }
        p.pieces = [];
        p.broken = false;
        p.returning = -1;
        p.pop = 0;
        p.collider.setEnabled(true);
        this.rimsDirty = true;
        this.onRestore?.(p.pos, p.normal);
      }
    }
  }

  render(alpha: number, dt: number) {
    if (this.rimsDirty) this.rebuildRims();
    let anyPiece = false;
    for (const piece of this.pieces) {
      if (piece.state === 'idle') continue;
      anyPiece = true;
      if (piece.state === 'free') {
        _p.lerpVectors(piece.prevP, piece.currP, alpha);
        _q.slerpQuaternions(piece.prevQ, piece.currQ, alpha);
        _s.setScalar(1);
      } else {
        const owner = piece.owner;
        const t = owner ? Math.min(1, Math.max(0, (owner.returning - piece.delay) / RETURN_DUR)) : 1;
        const e = t * t * (3 - 2 * t);
        _p.lerpVectors(piece.fromP, piece.slot, e);
        _p.y += Math.sin(Math.PI * e) * 1.3; // 통 튀며 날아온다
        _q.slerpQuaternions(piece.fromQ, owner ? owner.quat : piece.fromQ, e);
        _s.setScalar(1);
      }
      _m.compose(_p, _q, _s);
      this.pieceMesh.setMatrixAt(piece.index, _m);
    }
    this.pieceMesh.visible = anyPiece;
    if (anyPiece) this.pieceMesh.instanceMatrix.needsUpdate = true;

    // '뿅': 살짝 부풀었다가 제자리
    for (const p of this.panels) {
      if (p.pop < 0) continue;
      p.pop += dt;
      const t = Math.min(1, p.pop / POP_DUR);
      const sc = 1 + Math.sin(Math.PI * t) * 0.12 * (1 - t * 0.5);
      this.writePanel(p, t >= 1 ? 1 : sc);
      if (t >= 1) p.pop = -1;
    }
  }

  reset() {
    for (const piece of this.pieces) {
      piece.state = 'idle';
      piece.owner = null;
      piece.body.setEnabled(false);
      _m.makeScale(0, 0, 0);
      this.pieceMesh.setMatrixAt(piece.index, _m);
    }
    this.pieceMesh.instanceMatrix.needsUpdate = true;
    for (const p of this.panels) {
      p.pieces = [];
      p.broken = false;
      p.returning = -1;
      p.pop = -1;
      p.collider.setEnabled(true);
      this.writePanel(p, 1);
    }
    this.rimsDirty = true;
  }
}
