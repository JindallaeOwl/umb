import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RAPIER, GROUPS, type Physics } from '../physics/world';
import { toonMesh, toonVertexMat, paint } from '../render/toon';

export const ARENA_HALF = 13;

const C = {
  floor: 0xb9a68a,
  floorPatch: 0xa8957a,
  wall: 0x5f8f9c,
  wallBand: 0x4a7480,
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
  const wallH = 6;
  const t = 1;

  staticBox(scene, phys, [H * 2, 1, H * 2], [0, -0.5, 0], C.floor, { outline: false });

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

  // 벽 4면 + 아래쪽 띠
  const walls: [[number, number, number], [number, number, number]][] = [
    [[H * 2 + t * 2, wallH, t], [0, wallH / 2, -H - t / 2]],
    [[H * 2 + t * 2, wallH, t], [0, wallH / 2, H + t / 2]],
    [[t, wallH, H * 2], [-H - t / 2, wallH / 2, 0]],
    [[t, wallH, H * 2], [H + t / 2, wallH / 2, 0]],
  ];
  // 벽은 충돌체만 따로 만들고, 모양은 한 메시로 합친다
  for (const [size, pos] of walls) staticBox(scene, phys, size, pos, C.wall, { noMesh: true });
  scene.add(
    toonMesh(
      mergeGeometries(walls.map(([size, pos]) => new THREE.BoxGeometry(...size).translate(...pos))),
      C.wall,
      { outline: 0.03, cast: false },
    ),
  );
  const bands = toonMesh(
    mergeGeometries(walls.map(([size, pos]) => new THREE.BoxGeometry(size[0] + 0.02, 1.1, size[2] + 0.02).translate(pos[0], 0.55, pos[2]))),
    C.wallBand,
    { outline: false, cast: false },
  );
  scene.add(bands);

  // 기둥 2개 (기둥 + 받침을 한 메시로)
  const pillarGeos: THREE.BufferGeometry[] = [];
  for (const x of [-5.5, 5.5]) {
    staticBox(scene, phys, [1.3, wallH, 1.3], [x, wallH / 2, -5], C.pillar, { noMesh: true });
    pillarGeos.push(paint(new THREE.BoxGeometry(1.3, wallH, 1.3).translate(x, wallH / 2, -5), C.pillar));
    pillarGeos.push(paint(new THREE.BoxGeometry(1.7, 0.4, 1.7).translate(x, 0.2, -5), C.trim));
  }
  scene.add(toonMesh(mergeGeometries(pillarGeos), C.pillar, { outline: 0.03, cast: true, mat: toonVertexMat() }));
}
