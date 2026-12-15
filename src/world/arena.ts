import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { toonMesh, toonVertexMat, paint } from '../render/toon';
import { WALL_COLOR, BAND_COLOR, WALL_H, WALL_T } from './walls';
import { PAL } from '../render/palette';
import { FIELD_COLORS, hillGeometry } from './field';
import { BloodSlots, bloodMat } from '../fx/surfaceBlood';

export const ARENA_HALF = 13;
export const YARD_HALF = 34; // 벽 너머 들판에서 허수아비·플레이어가 갈 수 있는 범위(투명 벽)

const C = {
  floor: PAL.floor,
  floorPatch: PAL.floorPatch,
  yard: FIELD_COLORS.ground,
  pillar: PAL.pillar,
  trim: PAL.trim,
};

function staticBox(
  scene: THREE.Scene,
  phys: Physics,
  size: [number, number, number],
  pos: [number, number, number],
  color: number,
  opts: { outline?: number | false; cast?: boolean; noMesh?: boolean; pillar?: number } = {},
) {
  if (!opts.noMesh) {
    const mesh = toonMesh(new THREE.BoxGeometry(...size), color, { outline: opts.outline ?? 0.03, cast: opts.cast ?? false });
    mesh.position.set(...pos);
    scene.add(mesh);
  }
  const col = phys.world.createCollider(
    RAPIER.ColliderDesc.cuboid(size[0] / 2, size[1] / 2, size[2] / 2)
      .setTranslation(...pos)
      .setCollisionGroups(GROUPS.static)
      .setFriction(0.9)
      .setRestitution(0.1),
  );
  phys.own(col, opts.pillar !== undefined ? { kind: 'static', pillar: opts.pillar } : { kind: 'static' });
}

/** 기둥마다 따로 두는 핏자국(기둥은 움직이지 않으니 월드 좌표 그대로) */
export const pillarBlood = [new BloodSlots(), new BloodSlots()];

/** 기둥 받침: x, z, 반폭(m) */
export const PILLAR_BASE = [new THREE.Vector3(-5.5, -5, 0.85), new THREE.Vector3(5.5, -5, 0.85)];
export const PILLAR_BASE_H = 0.4;

export function buildArena(scene: THREE.Scene, phys: Physics) {
  const H = ARENA_HALF;
  const wallH = WALL_H;
  const t = WALL_T;

  // 바닥: 마당까지 한 충돌체. 방 바닥은 그 위에 색만 다르게 얹는다
  const Y = YARD_HALF;
  staticBox(scene, phys, [Y * 2, 1, Y * 2], [0, -0.5, 0], C.yard, { noMesh: true });
  const rect = (w: number, d: number, x: number, z: number, color: number) => {
    const g = new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(x, 0, z);
    g.deleteAttribute('uv'); // 언덕과 합치려면 속성이 같아야 한다
    return paint(g, color);
  };
  // 들판 바닥은 지평선(안개 끝)까지. 방 바닥과 겹치면 멀리서 깜빡이므로 방 자리는 비우고 둘레 4장으로 깐다
  const R = H + t; // 방 바닥 반폭
  const F = 130; // 들판 반폭
  const side = F - R;
  const ground = new THREE.Mesh(
    mergeGeometries([
      rect(F * 2, side, 0, -(R + side / 2), C.yard),
      rect(F * 2, side, 0, R + side / 2, C.yard),
      rect(side, R * 2, -(R + side / 2), 0, C.yard),
      rect(side, R * 2, R + side / 2, 0, C.yard),
      rect(R * 2, R * 2, 0, 0, C.floor),
      hillGeometry(), // 먼 언덕도 같은 메시에(드로우콜 절약)
    ]),
    toonVertexMat(),
  );
  ground.receiveShadow = true;
  scene.add(ground);

  // 바닥 무늬 (충돌 없는 장식)
  const patches: [number, number, number, number][] = [
    [-4, 2, 5, 3],
    [5, -3, 4, 6],
    [0, 7, 8, 2],
  ];
  const patchGeo = mergeGeometries(
    patches.map(([x, z, w, d]) => new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(x, 0.005, z)),
  );
  const patchMesh = new THREE.Mesh(patchGeo, new THREE.MeshToonMaterial({ color: C.floorPatch }));
  patchMesh.receiveShadow = true;
  scene.add(patchMesh);

  // 벽 4면은 부서지는 패널(walls.ts). 여기서는 네 모서리 기둥만 (안 부서짐)
  const cornerGeos: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      const x = sx * (H + t / 2);
      const z = sz * (H + t / 2);
      staticBox(scene, phys, [t, WALL_H, t], [x, WALL_H / 2, z], WALL_COLOR, { noMesh: true });
      cornerGeos.push(paint(new THREE.BoxGeometry(t, WALL_H - 1.1, t).translate(x, 1.1 + (WALL_H - 1.1) / 2, z), WALL_COLOR));
      cornerGeos.push(paint(new THREE.BoxGeometry(t + 0.02, 1.1, t + 0.02).translate(x, 0.55, z), BAND_COLOR));
    }
  scene.add(toonMesh(mergeGeometries(cornerGeos), WALL_COLOR, { outline: 0.03, cast: false, mat: toonVertexMat() }));

  // 들판 가장자리: 높은 투명 벽(허수아비가 세상 밖으로 날아가지 않게)
  const FH = 12;
  for (const [size, pos] of [
    [[Y * 2, FH, 1], [0, FH / 2, -Y - 0.5]],
    [[Y * 2, FH, 1], [0, FH / 2, Y + 0.5]],
    [[1, FH, Y * 2], [-Y - 0.5, FH / 2, 0]],
    [[1, FH, Y * 2], [Y + 0.5, FH / 2, 0]],
  ] as [[number, number, number], [number, number, number]][])
    staticBox(scene, phys, size, pos, 0, { noMesh: true });

  // 기둥 2개 (기둥 + 받침을 한 메시로)
  const pillarGeos: THREE.BufferGeometry[] = [];
  PILLAR_BASE.forEach(({ x, y: z, z: hb }, i) => {
    staticBox(scene, phys, [1.3, wallH, 1.3], [x, wallH / 2, z], C.pillar, { noMesh: true, pillar: i });
    pillarGeos.push(
      mergeGeometries([
        paint(new THREE.BoxGeometry(1.3, wallH, 1.3).translate(x, wallH / 2, z), C.pillar),
        paint(new THREE.BoxGeometry(hb * 2, PILLAR_BASE_H, hb * 2).translate(x, PILLAR_BASE_H / 2, z), C.trim),
      ]),
    );
    // 받침: 핏방울이 묻게 판정만(몸들은 지금처럼 부딪히지 않음)
    const base = phys.world.createCollider(
      RAPIER.ColliderDesc.cuboid(hb, PILLAR_BASE_H / 2, hb).setTranslation(x, PILLAR_BASE_H / 2, z).setCollisionGroups(GROUPS.decor),
    );
    phys.own(base, { kind: 'static', pillar: i });
  });
  // 메시·외곽선은 하나로 두고, 핏자국 목록만 다르게 기둥마다 재질을 나눈다
  const pillars = toonMesh(mergeGeometries(pillarGeos, true), C.pillar, { outline: 0.03, cast: true });
  pillars.material = pillarBlood.map((slots) => bloodMat(toonVertexMat(), slots));
  scene.add(pillars);
}
