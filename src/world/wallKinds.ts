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

/** 연습장 벽 4면: 정면, 뒤, 왼쪽, 오른쪽 */
export const PRACTICE_WALLS: WallKind[] = ['plaster', 'old', 'brick', 'wood'];
