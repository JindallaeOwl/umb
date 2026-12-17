import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RAPIER, GROUPS, type Physics, type StaticLook } from '../physics/world';
import { toonMesh, toonVertexMat, groundShadow, paint } from '../render/toon';
import { level, LEVEL_BAND } from './level';
import { PAL } from '../render/palette';
import { FIELD_COLORS, hillGeometry } from './field';
import { BloodSlots, bloodMat } from '../fx/surfaceBlood';

export const ARENA_HALF = level.half;
const FIELD_HALF = 420; // 들판 바닥 반폭(제트팩으로 멀리 나가도 끝이 안 보이게)
export const YARD_HALF = 34; // 벽 너머 들판에서 허수아비가 갈 수 있는 범위(투명 벽)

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
  opts: { outline?: number | false; cast?: boolean; noMesh?: boolean; pillar?: number; look?: StaticLook; groups?: number } = {},
) {
  if (!opts.noMesh) {
    const mesh = toonMesh(new THREE.BoxGeometry(...size), color, { outline: opts.outline ?? 0.03, cast: opts.cast ?? false });
    mesh.position.set(...pos);
    scene.add(mesh);
  }
  const col = phys.world.createCollider(
    RAPIER.ColliderDesc.cuboid(size[0] / 2, size[1] / 2, size[2] / 2)
      .setTranslation(...pos)
      .setCollisionGroups(opts.groups ?? GROUPS.static)
      .setFriction(0.9)
      .setRestitution(0.1),
  );
  phys.own(col, { kind: 'static', pillar: opts.pillar, look: opts.look });
}

/** 기둥마다 따로 두는 핏자국(기둥은 움직이지 않으니 월드 좌표 그대로) */
export const pillarBlood = [new BloodSlots(), new BloodSlots()];

/** 기둥 받침: x, z, 반폭(m) */
export const PILLAR_BASE = level.pillars.map(([x, z]) => new THREE.Vector3(x, z, 0.85));
export const PILLAR_BASE_H = 0.4;

export function buildArena(scene: THREE.Scene, phys: Physics) {
  const H = ARENA_HALF;
  const wallH = level.pillarH;
  const t = level.rim;

  // 바닥: 마당까지 한 충돌체. 방 바닥은 그 위에 색만 다르게 얹는다
  const Y = YARD_HALF;
  staticBox(scene, phys, [FIELD_HALF * 2, 1, FIELD_HALF * 2], [0, -0.5, 0], C.yard, { noMesh: true });
  const rect = (w: number, d: number, x: number, z: number, color: number) => {
    const g = new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(x, 0, z);
    g.deleteAttribute('uv'); // 언덕과 합치려면 속성이 같아야 한다
    return paint(g, color);
  };
  // 들판 바닥은 지평선(안개 끝)까지. 방 바닥과 겹치면 멀리서 깜빡이므로 방 자리는 비우고 둘레 4장으로 깐다
  const R = H + t; // 방 바닥 반폭
  const F = FIELD_HALF;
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
  const patchGeo = mergeGeometries(
    level.patches.map(([x, z, w, d]) => new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(x, 0.005, z)),
  );
  const patchMesh = new THREE.Mesh(patchGeo, new THREE.MeshToonMaterial({ color: C.floorPatch }));
  patchMesh.receiveShadow = true;
  scene.add(patchMesh);

  // 부서지는 벽은 walls.ts. 여기서는 안 부서지는 것만(모서리 기둥·담장·문틀)
  const solidGeos: THREE.BufferGeometry[] = [];
  for (const b of level.solids) {
    const [w, h, d] = b.size, [x, y, z] = b.at, y0 = y - h / 2;
    staticBox(scene, phys, b.size, b.at, b.color, { noMesh: true, look: { color: b.color, band: b.band } });
    const lift = b.band === undefined ? 0 : LEVEL_BAND;
    solidGeos.push(paint(new THREE.BoxGeometry(w, h - lift, d).translate(x, y0 + (h + lift) / 2, z), b.color));
    if (b.band !== undefined) solidGeos.push(paint(new THREE.BoxGeometry(w + 0.02, lift, d + 0.02).translate(x, y0 + lift / 2, z), b.band));
  }
  scene.add(groundShadow(toonMesh(mergeGeometries(solidGeos), PAL.wall, { outline: 0.03, cast: level.solidShadow, mat: toonVertexMat() })));

  // 낮은 담장 위로 플레이어만 못 넘어가게(날아가는 몸은 넘어간다 = 맵 밖)
  if (level.guard)
    for (const s of [-1, 1])
      for (const along of [0, 1]) {
        const c = s * (H + t / 2);
        phys.world.createCollider(
          RAPIER.ColliderDesc.cuboid(along ? H + t : t / 2, 6, along ? t / 2 : H + t).setTranslation(along ? 0 : c, 6, along ? c : 0).setCollisionGroups(GROUPS.guard),
        );
      }

  // 들판 가장자리: 높은 투명 벽(허수아비가 세상 밖으로 날아가지 않게)
  const FH = 12;
  for (const [size, pos] of [
    [[Y * 2, FH, 1], [0, FH / 2, -Y - 0.5]],
    [[Y * 2, FH, 1], [0, FH / 2, Y + 0.5]],
    [[1, FH, Y * 2], [-Y - 0.5, FH / 2, 0]],
    [[1, FH, Y * 2], [Y + 0.5, FH / 2, 0]],
  ] as [[number, number, number], [number, number, number]][])
    staticBox(scene, phys, size, pos, 0, { noMesh: true, groups: GROUPS.edge });

  // 기둥 2개 (기둥 + 받침을 한 메시로)
  const pillarGeos: THREE.BufferGeometry[] = [];
  PILLAR_BASE.forEach(({ x, y: z, z: hb }, i) => {
    staticBox(scene, phys, [1.3, wallH, 1.3], [x, wallH / 2, z], C.pillar, { noMesh: true, pillar: i, look: { color: C.pillar, y0: PILLAR_BASE_H } });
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
  scene.add(groundShadow(pillars));
}
