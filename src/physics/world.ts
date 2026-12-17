import RAPIER from '@dimforge/rapier3d-compat';

export { RAPIER };

// 충돌 그룹 비트
export const G = {
  STATIC: 1 << 0,
  PLAYER: 1 << 1,
  DUMMY: 1 << 2,
  RAGDOLL: 1 << 3,
  PROP: 1 << 4,
  DEBRIS: 1 << 5,
  WALL: 1 << 6, // 붙어 있는 벽 조각(고정물과 같지만, 무너지는 조각이 벽만 통과하고 바닥에는 닿게 따로 둔다)
  GUARD: 1 << 8, // 담장 위 투명 벽: 걸어 다니는 플레이어만 막는다(제트팩을 메면 넘어간다)
  DECOR: 1 << 7, // 핏방울 판정 전용(기둥 받침 등): 어떤 몸과도 부딪히지 않고, 이 비트를 고르는 질의에만 걸린다
} as const;

const SOLID = G.STATIC | G.WALL; // 고정물 + 벽 조각

export const groups = (member: number, filter: number) => (member << 16) | filter;

export const GROUPS = {
  static: groups(G.STATIC, 0xffff),
  wall: groups(G.WALL, 0xffff),
  decor: groups(G.DECOR, 0xffff),
  guard: groups(G.GUARD, G.PLAYER), // 플레이어만 막는 투명 벽
  edge: groups(G.STATIC, 0xffff & ~G.PLAYER), // 들판 가장자리 투명 벽: 플레이어는 지나간다
  player: groups(G.PLAYER, SOLID | G.DUMMY | G.PROP | G.GUARD),
  playerJet: groups(G.PLAYER, SOLID | G.DUMMY | G.PROP),
  dummy: groups(G.DUMMY, SOLID | G.DUMMY | G.PLAYER | G.PROP | G.RAGDOLL),
  dummyHeld: groups(G.DUMMY, SOLID | G.PROP | G.RAGDOLL),
  // 필살 한 방에 날아가는 중: 기둥·바닥(고정물)은 통과하고 벽 조각·사물·인형에만 부딪힌다(기둥에 막혀 멈춰 있었음)
  dummySuper: groups(G.DUMMY, G.WALL | G.DUMMY | G.PROP | G.RAGDOLL),
  dummySlip: groups(G.DUMMY, G.STATIC | G.DUMMY | G.PROP | G.RAGDOLL), // 몸 모양으로 뚫린 구멍을 빠져나가는 잠깐 동안
  // 래그돌끼리도 부딪힌다(팔이 몸통을 뚫지 않게). 관절로 바로 이어진 부위끼리는 관절에서 접촉을 끈다
  ragdoll: groups(G.RAGDOLL, SOLID | G.PROP | G.DEBRIS | G.DUMMY | G.RAGDOLL),
  prop: groups(G.PROP, SOLID | G.PLAYER | G.DUMMY | G.RAGDOLL | G.PROP | G.DEBRIS),
  propHeld: groups(G.PROP, SOLID | G.DUMMY | G.RAGDOLL | G.PROP | G.DEBRIS), // 손에 든 사물은 플레이어 몸에 걸리지 않게
  obstacles: groups(0xffff, SOLID | G.PROP), // 걸어오는 적이 비켜 갈 것(질의용)
  spawn: groups(0xffff, SOLID | G.DUMMY | G.RAGDOLL | G.PROP | G.DEBRIS), // 적이 나타날 빈자리 찾기(질의용)
  wallsOnly: groups(0xffff, SOLID), // 벽·고정물만 찾는 질의용
  camera: groups(G.PLAYER, SOLID), // 3인칭 카메라를 막는 것(플레이어가 지나가는 들판 가장자리 투명 벽은 빠진다)
  lowBar: groups(G.PLAYER, SOLID | G.PROP), // 낮게 날 때 미리 보고 넘을 것
  occupy: groups(0xffff, G.PLAYER | G.DUMMY | G.RAGDOLL | G.PROP), // 자리가 비었는지 보는 질의용
  debris: groups(G.DEBRIS, SOLID | G.PROP | G.RAGDOLL | G.DEBRIS),
};

/** 안 부서지는 상자의 겉모습: 색, 아래 띠 색, 자국이 시작되는 높이 */
export interface StaticLook {
  color: number;
  band?: number;
  y0?: number;
}

export type Owner =
  | { kind: 'static'; pillar?: number; look?: StaticLook } // pillar: 피가 묻는 기둥 번호, look: 자국이 남는 면(없으면 안 보이는 벽)
  | { kind: 'wall'; id: number } // 부서지는 벽 패널
  | { kind: 'player' }
  | { kind: 'dummy'; id: number }
  | { kind: 'ragdoll'; id: number; part: number }
  | { kind: 'prop'; id: number }
  | { kind: 'debris'; prop?: number; piece?: number }; // prop·piece: 부서진 사물 조각

export class Physics {
  world!: RAPIER.World;
  events!: RAPIER.EventQueue;
  private owners = new Map<number, Owner>();

  async init() {
    await RAPIER.init();
    this.world = new RAPIER.World({ x: 0, y: -20, z: 0 });
    this.world.timestep = 1 / 60;
    this.events = new RAPIER.EventQueue(true);
  }

  own(collider: RAPIER.Collider, owner: Owner) {
    this.owners.set(collider.handle, owner);
  }

  disown(collider: RAPIER.Collider) {
    this.owners.delete(collider.handle);
  }

  ownerOf(handle: number): Owner | undefined {
    return this.owners.get(handle);
  }

  step() {
    this.world.step(this.events);
  }
}
