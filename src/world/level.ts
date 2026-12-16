import { WALL_H } from './wallShared';
import { PRACTICE_FREE, PRACTICE_WALLS, roomWalls, WALL_KINDS, type WallDef, type WallKind } from './wallKinds';
import { PAL } from '../render/palette';

// 구역 정의: 크기·벽·기둥·물건 자리를 한곳에 적는다. 나머지 코드는 여기 적힌 대로 세운다
//   practice 연습장: 벽 4면으로 막힌 방
//   yard     시험용 구역: 낮은 담장을 두른 마당 + 부술 수 있는 건물 한 채(지붕 없음, 문 하나)
// 벽·바닥이 시작할 때 구워지므로 바꾸면 새로고침한다(개발 모드 Z 키, 디버그 패널 zone 폴더)

/** 안 부서지는 상자(모서리 기둥·담장·문틀). 가운데 x·y·z와 크기 */
export interface SolidBox {
  at: [number, number, number];
  size: [number, number, number];
  color: number;
  band?: number; // 아래 띠(높이 1.1m, 1cm 튀어나옴) 색
}

export interface Level {
  name: 'practice' | 'yard';
  half: number; // 싸우는 자리의 반폭. 이 밖은 맵 밖
  rim: number; // 둘레 벽·담장 두께
  walls: WallDef[];
  solids: SolidBox[];
  solidShadow: boolean;
  guard: boolean; // 담장이 낮아 플레이어만 막는 투명 벽을 세우나
  pillars: [number, number][]; // 늘 둘(핏자국 셰이더가 둘로 고정)
  pillarH: number;
  patches: [x: number, z: number, w: number, d: number][]; // 색 다른 바닥
  start: [x: number, z: number];
  dummies: [x: number, z: number][]; // 인간·오크·고블린
  crates: [x: number, floor: number, z: number, yaw?: number][]; // floor: 몇 층에 쌓나
  chairs: [x: number, z: number, yaw: number][];
  shadow: number; // 그림자가 닿는 반폭
}

const BAND = 1.1;

function practice(): Level {
  const half = 13, t = 1, c = half + t / 2;
  return {
    name: 'practice', half, rim: t, solidShadow: false, guard: false,
    walls: [...roomWalls(half, WALL_H, PRACTICE_WALLS), ...PRACTICE_FREE],
    solids: [-1, 1].flatMap((sx) => [-1, 1].map((sz): SolidBox => ({ at: [sx * c, WALL_H / 2, sz * c], size: [t, WALL_H, t], color: PAL.wall, band: PAL.band }))),
    pillars: [[-5.5, -5], [5.5, -5]],
    pillarH: WALL_H,
    patches: [[-4, 2, 5, 3], [5, -3, 4, 6], [0, 7, 8, 2]],
    start: [0, 8],
    dummies: [[-3, 0], [0, -2], [3, 0]],
    crates: [
      // 상자 더미 3곳
      [-8, 0, -8], [-7.1, 0, -8], [-7.55, 1, -8],
      [8, 0, -9, 0.3], [8.9, 0, -8.7, 0.1], [8.45, 1, -8.85, 0.2],
      [-9.5, 0, 3], [-9.5, 1, 3, 0.4],
      // 낱개
      [2.5, 0, -8, 0.5], [-2.8, 0, -9.5, 0.2], [9.5, 0, 4, 0.7],
    ],
    chairs: [[-3.5, -4.5, 0.4], [3.8, -3.8, -0.6], [0.5, -7, 2.8], [7, 1.5, 1.2]],
    shadow: 15,
  };
}

/** 네모난 건물: 벽 4면 + 모서리 기둥 + 앞(+z)면의 문. 벽은 전부 한 재질 */
function building(kind: WallKind, cx: number, cz: number, half: number, h: number, door: { x: number; w: number; h: number }) {
  const t = WALL_KINDS[kind].thick, d = half + t / 2, J = 0.35; // J: 문설주 폭
  const wall = (along: 'x' | 'z', x: number, z: number, len: number, front: 1 | -1): WallDef => ({ kind, along, x, z, len, h, front, posts: true, both: true, shadow: true });
  const a = door.x - door.w / 2 - J, b = door.x + door.w / 2 + J; // 문틀 바깥 끝(건물 가운데 기준)
  const walls = [
    wall('x', cx + (-half + a) / 2, cz + d, a + half, 1),
    wall('x', cx + (half + b) / 2, cz + d, half - b, 1),
    wall('x', cx, cz - d, half * 2, -1),
    wall('z', cx - d, cz, half * 2, -1),
    wall('z', cx + d, cz, half * 2, 1),
  ];
  const deep = t + 0.16; // 문틀은 벽보다 조금 두껍게
  const solids: SolidBox[] = [
    ...[-1, 1].flatMap((sx) => [-1, 1].map((sz): SolidBox => ({ at: [cx + sx * d, h / 2 + 0.06, cz + sz * d], size: [t + 0.12, h + 0.12, t + 0.12], color: PAL.trim }))),
    { at: [cx + a + J / 2, h / 2, cz + d], size: [J, h, deep], color: PAL.trim },
    { at: [cx + b - J / 2, h / 2, cz + d], size: [J, h, deep], color: PAL.trim },
    { at: [cx + door.x, (door.h + h) / 2, cz + d], size: [door.w, h - door.h, deep - 0.06], color: PAL.trim },
  ];
  return { walls, solids };
}

function yard(kind: WallKind): Level {
  const half = 15, t = 0.6, H = 1.4, c = half + t / 2;
  const cx = 2.5, cz = -4.5, room = 4.5;
  const house = building(kind, cx, cz, room, 4, { x: -1.5, w: 2, h: 2.7 });
  const fence = (at: [number, number, number], size: [number, number, number]): SolidBox => ({ at, size, color: PAL.trim });
  return {
    name: 'yard', half, rim: t, solidShadow: true, guard: true,
    walls: house.walls,
    solids: [
      ...house.solids,
      fence([0, H / 2, -c], [(half + t) * 2, H, t]),
      fence([0, H / 2, c], [(half + t) * 2, H, t]),
      fence([-c, H / 2, 0], [t, H, half * 2]),
      fence([c, H / 2, 0], [t, H, half * 2]),
    ],
    pillars: [[-8.5, -5.5], [8.5, 6]],
    pillarH: 4,
    patches: [[cx, cz, room * 2, room * 2], [cx - 1.5, 4.2, 2.6, 5]],
    start: [0, 11],
    dummies: [[-5.5, 2], [4, 5], [cx + 1, cz]],
    crates: [
      [-11, 0, 0], [-10.1, 0, 0.1, 0.1], [-10.55, 1, 0, 0.2],
      [11, 0, -3, 0.3], [11.1, 1, -3, 0.6],
      [-6, 0, 8, 0.5], [12, 0, 11, 0.2], [-3, 0, -12, 0.7],
      // 건물 안
      [cx + 3.6, 0, cz - 3.6], [cx + 2.7, 0, cz - 3.7, 0.1], [cx + 3.2, 1, cz - 3.65, 0.3],
    ],
    chairs: [[cx - 3, cz - 2.5, 0.8], [cx + 3.2, cz + 2, -1.8], [cx - 0.6, cz - 3.4, 0.1], [-9, 10, 2.4]],
    shadow: 18,
  };
}

const KEY = 'zone', KIND = 'zoneKind';
const store = typeof localStorage === 'undefined' ? null : localStorage;
export const ZONE_KINDS = ['plaster', 'brick', 'wood'] as const;
const saved = store?.getItem(KIND) as (typeof ZONE_KINDS)[number];
export const zoneKind = ZONE_KINDS.includes(saved) ? saved : 'plaster';
export const level: Level = import.meta.env.DEV && store?.getItem(KEY) === 'yard' ? yard(zoneKind) : practice();

/** 연습장 ↔ 시험용 구역 */
export function switchLevel() {
  localStorage.setItem(KEY, level.name === 'yard' ? 'practice' : 'yard');
  location.reload();
}

/** 시험용 구역의 건물 재질을 바꿔 다시 연다 */
export function setZoneKind(kind: string) {
  localStorage.setItem(KIND, kind);
  localStorage.setItem(KEY, 'yard');
  location.reload();
}

export const LEVEL_BAND = BAND;

/** 안쪽에 선 벽 자리에 걸친 몸을 가까운 쪽으로 빼낸다(그 자리에 서 있으면 벽이 영영 못 메워진다) */
export function clearOfWalls(p: { x: number; z: number }, r: number) {
  for (const w of level.walls) {
    if (!w.both) continue;
    const u = w.along === 'x' ? 'x' : 'z', n = u === 'x' ? 'z' : 'x';
    if (Math.abs(p[u] - w[u]) > w.len / 2 + r) continue;
    const d = p[n] - w[n], need = WALL_KINDS[w.kind].thick / 2 + r;
    if (Math.abs(d) < need) p[n] = w[n] + (d < 0 ? -need : need);
  }
  return p;
}
