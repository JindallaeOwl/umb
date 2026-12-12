import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { toonMesh, toonVertexMat, paint } from '../render/toon';
import { WALL_COLOR, BAND_COLOR, WALL_H, WALL_T } from './walls';

export const ARENA_HALF = 13;
export const YARD_HALF = 34; // 벽 너머 빈 마당

const C = {
  floor: 0xb9a68a,
  floorPatch: 0xa8957a,
  yard: 0x9c9a86,
  fence: 0xe6d3a8,
  fencePost: 0xc9b48a,
  pillar: 0xc2665a,
  trim: 0xe6d3a8,
};

function staticBox(
  scene: THREE.Scene,
  phys: Physics,
  size: [number, number, number],
  pos: [number, number, number],
  color: number,
  opts: { outline?: number | false; cast?: boolean; noMesh?: boolean } = {},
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
  phys.own(col, { kind: 'static' });
}

export function buildArena(scene: THREE.Scene, phys: Physics) {
  const H = ARENA_HALF;
  const wallH = WALL_H;
  const t = WALL_T;

  // 바닥: 마당까지 한 충돌체. 방 바닥은 그 위에 색만 다르게 얹는다
  const Y = YARD_HALF;
  staticBox(scene, phys, [Y * 2, 1, Y * 2], [0, -0.5, 0], C.yard, { noMesh: true });
  const ground = new THREE.Mesh(
    mergeGeometries([
      paint(new THREE.PlaneGeometry(Y * 2, Y * 2).rotateX(-Math.PI / 2).translate(0, -0.004, 0), C.yard),
      paint(new THREE.PlaneGeometry(H * 2 + t * 2, H * 2 + t * 2).rotateX(-Math.PI / 2), C.floor),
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

  // 마당 가장자리: 낮은 울타리(모양) + 높은 투명 벽(허수아비가 세상 밖으로 날아가지 않게)
  const fenceGeos: THREE.BufferGeometry[] = [];
  for (let i = -Y; i <= Y; i += 3) {
    for (const [x, z] of [
      [i, -Y],
      [i, Y],
      [-Y, i],
      [Y, i],
    ]) fenceGeos.push(paint(new THREE.BoxGeometry(0.22, 1.2, 0.22).translate(x, 0.6, z), C.fencePost));
  }
  for (const h of [0.45, 0.95]) {
    fenceGeos.push(paint(new THREE.BoxGeometry(Y * 2, 0.12, 0.08).translate(0, h, -Y), C.fence));
    fenceGeos.push(paint(new THREE.BoxGeometry(Y * 2, 0.12, 0.08).translate(0, h, Y), C.fence));
    fenceGeos.push(paint(new THREE.BoxGeometry(0.08, 0.12, Y * 2).translate(-Y, h, 0), C.fence));
    fenceGeos.push(paint(new THREE.BoxGeometry(0.08, 0.12, Y * 2).translate(Y, h, 0), C.fence));
  }
  scene.add(toonMesh(mergeGeometries(fenceGeos), C.fence, { outline: false, cast: false, mat: toonVertexMat() }));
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
  for (const x of [-5.5, 5.5]) {
    staticBox(scene, phys, [1.3, wallH, 1.3], [x, wallH / 2, -5], C.pillar, { noMesh: true });
    pillarGeos.push(paint(new THREE.BoxGeometry(1.3, wallH, 1.3).translate(x, wallH / 2, -5), C.pillar));
    pillarGeos.push(paint(new THREE.BoxGeometry(1.7, 0.4, 1.7).translate(x, 0.2, -5), C.trim));
  }
  scene.add(toonMesh(mergeGeometries(pillarGeos), C.pillar, { outline: 0.03, cast: true, mat: toonVertexMat() }));
}
