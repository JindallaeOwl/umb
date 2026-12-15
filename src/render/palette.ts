import * as THREE from 'three';

// 색 팔레트: 배경(벽·바닥·기둥·들판·하늘)은 밝고 흐린 파스텔, 캐릭터·사물은 선명한 비비드
// 사람 눈은 채도 높은 것에 먼저 끌린다 → 때릴 대상과 이펙트가 배경에서 저절로 도드라진다
// 색은 시작할 때 정점 색 등에 구워지므로, 디버그 패널(look → pastel)에서 바꾸면 새로고침해서 적용한다

const KEY = 'palette';
export const PASTEL = typeof localStorage === 'undefined' || localStorage.getItem(KEY) !== 'old';

export function setPalette(pastel: boolean) {
  localStorage.setItem(KEY, pastel ? 'pastel' : 'old');
  location.reload();
}

const pick = <T>(old: T, pastel: T): T => (PASTEL ? pastel : old);

export const PAL = {
  wall: pick(0x5f8f9c, 0x9cc8d2),
  band: pick(0x4a7480, 0x84b3c0),
  brick: pick(0xb5674f, 0xdb8f78),
  mortar: pick(0xd8cbb4, 0xf3e6d0),
  wood: pick(0xb98a52, 0xe3bd86),
  woodCore: pick(0xdcb984, 0xf8e4ba), // 부러진 속살
  floor: pick(0xb9a68a, 0xcdbb9c),
  floorPatch: pick(0xa8957a, 0xc0ad8e),
  pillar: pick(0xc2665a, 0xe0705f), // 배경이지만 방의 포인트라 선명하게
  trim: pick(0xe6d3a8, 0xf3e7cd),
  grass: pick(0x5f9a44, 0x93c77e),
  grassMid: pick(0x79b44e, 0xa8d690),
  grassTip: pick(0xa6d667, 0xc8e8a8),
  hill: pick(0x6aa64c, 0xa2d090),
  hillFar: pick(0x8cbf72, 0xc0e0b4),
  skyTop: pick(0x5aa8e6, 0x2f86e0), // 연한 하늘색 벽과 갈리게 진한 파랑
  skyHorizon: pick(0xcfe8f5, 0x9fd2f4),
  grit: pick(0x6a97a3, 0xa6cfd8),
  // 사물(비비드)
  crate: pick(0xd9a05b, 0xf5a83a),
  crateLid: pick(0xa86f35, 0xcf7d28),
  chair: pick(0x9a6340, 0xe0503c),
};

const _hsl = { h: 0, s: 0, l: 0 };
/** 캐릭터 색을 더 선명하게(파스텔 팔레트일 때만) */
export function vivid(c: number): number {
  if (!PASTEL) return c;
  const col = new THREE.Color(c);
  col.getHSL(_hsl, THREE.SRGBColorSpace);
  return col.setHSL(_hsl.h, Math.min(1, _hsl.s * 1.35 + 0.08), _hsl.l, THREE.SRGBColorSpace).getHex();
}
