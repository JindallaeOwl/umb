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
} as const;

export const groups = (member: number, filter: number) => (member << 16) | filter;

export const GROUPS = {
  static: groups(G.STATIC, 0xffff),
  player: groups(G.PLAYER, G.STATIC | G.DUMMY | G.PROP),
  dummy: groups(G.DUMMY, G.STATIC | G.DUMMY | G.PLAYER | G.PROP | G.RAGDOLL),
  dummyHeld: groups(G.DUMMY, G.STATIC | G.PROP | G.RAGDOLL),
  // 래그돌끼리도 부딪힌다(팔이 몸통을 뚫지 않게). 관절로 바로 이어진 부위끼리는 관절에서 접촉을 끈다
  ragdoll: groups(G.RAGDOLL, G.STATIC | G.PROP | G.DEBRIS | G.DUMMY | G.RAGDOLL),
  prop: groups(G.PROP, G.STATIC | G.PLAYER | G.DUMMY | G.RAGDOLL | G.PROP | G.DEBRIS),
  propHeld: groups(G.PROP, G.STATIC | G.DUMMY | G.RAGDOLL | G.PROP | G.DEBRIS), // 손에 든 사물은 플레이어 몸에 걸리지 않게
  wallsOnly: groups(0xffff, G.STATIC), // 벽·고정물만 찾는 질의용
  occupy: groups(0xffff, G.PLAYER | G.DUMMY | G.RAGDOLL | G.PROP), // 자리가 비었는지 보는 질의용
  debris: groups(G.DEBRIS, G.STATIC | G.PROP | G.RAGDOLL | G.DEBRIS),
};

export type Owner =
  | { kind: 'static' }
  | { kind: 'wall'; id: number } // 부서지는 벽 패널
  | { kind: 'player' }
  | { kind: 'dummy'; id: number }
  | { kind: 'ragdoll'; id: number; part: number }
  | { kind: 'prop'; id: number }
  | { kind: 'debris' };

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

  ownerOf(handle: number): Owner | undefined {
    return this.owners.get(handle);
  }

  step() {
    this.world.step(this.events);
  }
}
