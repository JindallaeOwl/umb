import type { WallSound } from '../fx/audio';
import { PAL } from '../render/palette';
import { tuning } from '../debug/tuning';

// 벽 재질: 모양(무늬·쪼개지는 방식)과 단단함이 다르다
// plaster·wood는 맞는 순간 쪼개지고(liveWall.ts), old·brick은 미리 쪼개 둔 조각으로 깨진다(walls.ts)
export type WallKind = 'plaster' | 'old' | 'brick' | 'wood';

export interface WallSpec {
  kind: WallKind;
  sound: WallSound; // 깨지는 소리
  live: boolean;
  thick: number; // 두께(m)
  color: number;
  band: number; // 아래 띠 색(띠가 없으면 color와 같게)
  grit: number; // 튀는 부스러기
  readonly breakFrom: number; // 이 세기부터 뚫린다
  readonly chipFrom: number; // 이 세기부터 표면이 깨져 튄다
  readonly dmg: number; // 벽꿍 피해 배율
  readonly keep: number; // 뚫고 나서 남는 속도 비율
}

const W = tuning.walls;
const stone = { sound: 'plaster' as const, thick: 1, color: PAL.wall, band: PAL.band, grit: PAL.grit, dmg: 1 };
export const WALL_KINDS: Record<WallKind, WallSpec> = {
  plaster: { ...stone, kind: 'plaster', live: true, get breakFrom() { return W.breakFrom; }, get chipFrom() { return W.chipFrom; }, get keep() { return W.breakKeep; } },
  old: { ...stone, kind: 'old', live: false, get breakFrom() { return W.breakFrom; }, get chipFrom() { return W.chipFrom; }, get keep() { return W.breakKeep; } },
  brick: {
    kind: 'brick', sound: 'brick', live: false, thick: 1, color: PAL.brick, band: PAL.brick, grit: PAL.brick,
    get breakFrom() { return W.brickFrom; }, get chipFrom() { return W.chipFrom; }, get dmg() { return W.brickDmg; }, get keep() { return W.brickKeep; },
  },
  wood: {
    kind: 'wood', sound: 'wood', live: true, thick: 0.4, color: PAL.wood, band: PAL.wood, grit: PAL.woodCore,
    get breakFrom() { return W.woodFrom; }, get chipFrom() { return W.woodFrom * 0.5; }, get dmg() { return W.woodDmg; }, get keep() { return W.woodKeep; },
  },
};

/** 벽 하나의 자리. 축에 나란한 벽만 된다(x축 또는 z축을 따라감) */
export interface WallDef {
  kind: WallKind;
  along: 'x' | 'z';
  x: number; // 두께 가운데의 중심
  z: number;
  len: number;
  h: number;
  front: 1 | -1; // 앞면이 보는 쪽(along이 x면 z축, z면 x축의 부호)
  posts: boolean; // 양 끝이 안 부서지는 기둥에 붙어 있나(아니면 바닥만 받친다)
  both: boolean; // 뒷면에도 피가 묻나(사람이 양쪽에서 싸우는 벽)
  shadow: boolean; // 멀쩡할 때도 그림자를 드리우나(방을 둘러싼 벽은 끔)
}

/** 네모난 방의 벽 4면(정면 -z, 뒤 +z, 왼쪽 -x, 오른쪽 +x). 안쪽 면이 늘 half 자리에 온다 */
export function roomWalls(half: number, h: number, kinds: readonly [WallKind, WallKind, WallKind, WallKind]): WallDef[] {
  return kinds.map((kind, i) => {
    const along = i < 2 ? 'x' : 'z';
    const s = i % 2 ? 1 : -1;
    const d = s * (half + WALL_KINDS[kind].thick / 2);
    return { kind, along, x: along === 'x' ? 0 : d, z: along === 'x' ? d : 0, len: half * 2, h, front: -s as 1 | -1, posts: true, both: false, shadow: false };
  });
}

/** 연습장 벽 4면: 정면, 뒤, 왼쪽, 오른쪽 */
export const PRACTICE_WALLS = ['plaster', 'old', 'brick', 'wood'] as const;

/** 연습장 안에 홀로 선 시험용 벽(양쪽에서 부술 수 있나 보려고). 고블린 싸움에서는 치운다 */
export const PRACTICE_FREE: WallDef[] = [
  { kind: 'plaster', along: 'z', x: -6.5, z: 6.5, len: 6.5, h: 4, front: 1, posts: false, both: true, shadow: true },
  { kind: 'brick', along: 'z', x: 6.5, z: 6.5, len: 6.5, h: 4, front: -1, posts: false, both: true, shadow: true },
];
