import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { PAL } from '../render/palette';
import { paint } from '../render/toon';

// 벽 밖 잔디 들판: 풀잎(드로우콜 1) + 하늘 돔(1). 먼 언덕은 바닥 메시에 합친다(arena.ts, 드로우콜 0)
//
// 풀잎 최적화
// - 풀포기 하나 = 뾰족한 삼각형 잎 5장(삼각형 5개). 조명 계산 없이 높이에 따라 3단 계단색
// - 배치는 T×T 타일을 카메라 둘레로 무한 반복: 각 포기가 '카메라에서 가장 가까운 복사본' 자리에 그려진다.
//   그래서 들판이 아무리 넓어도 카메라 주변 일정량만 그리고, 위치가 타일 단위로만 바뀌어 풀이 미끄러지지 않는다
// - 가까운 층(촘촘·작음)과 먼 층(듬성·큼) 두 겹. 경계에선 크기를 줄였다 키워 이어 붙인다(투명도 안 씀)
// - 흔들림·숨기기(방 안, 먼 곳)는 전부 셰이더에서. CPU는 매 프레임 시간·카메라 위치만 넘긴다

export const FIELD_COLORS = {
  ground: PAL.grass, // 풀 뿌리색과 같게 맞춰 경계가 안 보이게
  mid: PAL.grassMid,
  tip: PAL.grassTip,
  hill: PAL.hill,
  hillFar: PAL.hillFar,
  skyTop: PAL.skyTop,
  skyHorizon: PAL.skyHorizon,
};

const BLADES = 5;
const NEAR = { period: 22, count: 5200, scale: [0.75, 1.2] as const };
const FAR = { period: 84, count: 6400, scale: [1.4, 2.2] as const };
const NEAR_R = 10; // 가까운 층이 사라지고 먼 층으로 넘어가는 거리
const FAR_R = 40; // 먼 층도 여기서 끝 (그 너머는 바닥색 + 안개)

function bladeClump(): THREE.BufferGeometry {
  const pos: number[] = [];
  const h: number[] = [];
  for (let i = 0; i < BLADES; i++) {
    const a = (i / BLADES) * Math.PI * 2 + Math.random() * 0.6;
    const r = 0.03 + Math.random() * 0.06;
    const cx = Math.cos(a) * r;
    const cz = Math.sin(a) * r;
    const height = 0.28 + Math.random() * 0.16;
    const w = 0.035 + Math.random() * 0.015;
    // 잎 넓은 면이 바깥을 보게, 끝은 바깥으로 살짝 기운다
    const tx = -Math.sin(a) * w;
    const tz = Math.cos(a) * w;
    const lean = 0.06 + Math.random() * 0.06;
    pos.push(cx - tx, 0, cz - tz, cx + tx, 0, cz + tz, cx + Math.cos(a) * lean, height, cz + Math.sin(a) * lean);
    h.push(0, 0, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aH', new THREE.Float32BufferAttribute(h, 1));
  return g;
}

export class Field {
  private grassUniforms = {
    uTime: { value: 0 },
    uCam: { value: new THREE.Vector3() },
    uRoom: { value: new THREE.Vector2() },
    uWind: { value: 1 },
    uBase: { value: new THREE.Color(FIELD_COLORS.ground) },
    uMid: { value: new THREE.Color(FIELD_COLORS.mid) },
    uTip: { value: new THREE.Color(FIELD_COLORS.tip) },
  };
  private sky: THREE.Mesh;

  constructor(scene: THREE.Scene, roomHalf: number) {
    this.grassUniforms.uRoom.value.set(roomHalf, roomHalf);
    scene.add(this.buildGrass());
    this.sky = this.buildSky();
    scene.add(this.sky);
  }

  update(time: number, cam: THREE.Vector3) {
    this.grassUniforms.uTime.value = time;
    this.grassUniforms.uCam.value.copy(cam);
    this.sky.position.copy(cam);
  }

  private buildGrass(): THREE.Mesh {
    const base = bladeClump();
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = null;
    geo.setAttribute('position', base.getAttribute('position'));
    geo.setAttribute('aH', base.getAttribute('aH'));
    const n = NEAR.count + FAR.count;
    const aBase = new Float32Array(n * 4); // 타일 안 x, z, 주기 T, 층(0 가까움 / 1 멂)
    const aVar = new Float32Array(n * 4); // 회전, 크기, 색 차이, 흔들림 위상
    let k = 0;
    for (const [layer, L] of [[0, NEAR], [1, FAR]] as const) {
      // 지터 격자: 완전 랜덤보다 고르게 퍼져 빈 곳·뭉친 곳이 덜 생긴다
      const side = Math.ceil(Math.sqrt(L.count));
      const cell = L.period / side;
      for (let i = 0; i < L.count; i++) {
        const gx = i % side;
        const gz = Math.floor(i / side);
        aBase.set([(gx + Math.random()) * cell, (gz + Math.random()) * cell, L.period, layer], k * 4);
        aVar.set([Math.random() * Math.PI * 2, L.scale[0] + Math.random() * (L.scale[1] - L.scale[0]), Math.random(), Math.random() * 6.28], k * 4);
        k++;
      }
    }
    geo.setAttribute('aBase', new THREE.InstancedBufferAttribute(aBase, 4));
    geo.setAttribute('aVar', new THREE.InstancedBufferAttribute(aVar, 4));
    geo.instanceCount = n;

    const mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uCam;
        uniform vec2 uRoom;
        uniform float uWind;
        attribute float aH;
        attribute vec4 aBase;
        attribute vec4 aVar;
        varying float vH;
        varying float vTint;
        #include <fog_pars_vertex>
        void main() {
          float T = aBase.z;
          vec2 lp = aBase.xy;
          // 카메라에서 가장 가까운 타일 복사본 자리
          vec2 wp = lp + T * floor((uCam.xz - lp) / T + 0.5);
          float d = distance(wp, uCam.xz);
          float s = aVar.y;
          if (aBase.w < 0.5) s *= 1.0 - smoothstep(${(NEAR_R * 0.75).toFixed(1)}, ${NEAR_R.toFixed(1)}, d);
          else s *= smoothstep(${(NEAR_R * 0.7).toFixed(1)}, ${(NEAR_R * 0.95).toFixed(1)}, d) * (1.0 - smoothstep(${(FAR_R * 0.8).toFixed(1)}, ${FAR_R.toFixed(1)}, d));
          // 방 안(벽 포함)에는 풀이 없다
          if (abs(wp.x) < uRoom.x && abs(wp.y) < uRoom.y) s = 0.0;
          float c = cos(aVar.x), sn = sin(aVar.x);
          vec3 p = position * s;
          p.xz = mat2(c, -sn, sn, c) * p.xz;
          // 바람: 큰 물결 + 잔떨림. 끝일수록 많이(높이 제곱)
          float wave = sin(uTime * 1.6 + wp.x * 0.32 + wp.y * 0.21 + aVar.w * 0.3) * 0.65
                     + sin(uTime * 0.55 + wp.x * 0.06 - wp.y * 0.04) * 0.35;
          float flick = sin(uTime * 7.0 + aVar.w) * 0.12;
          p.xz += vec2(0.8, 0.45) * (wave + flick) * 0.12 * uWind * aH * aH * s;
          p.y *= 1.0 - 0.15 * abs(wave) * aH; // 휘면 살짝 낮아진다
          vec4 mvPosition = viewMatrix * vec4(wp.x + p.x, p.y, wp.y + p.z, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          vH = aH;
          // 넓은 얼룩 + 포기마다 조금씩 다른 색
          vTint = (aVar.z - 0.5) * 0.12 + sin(wp.x * 0.09) * sin(wp.y * 0.11) * 0.1;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uBase;
        uniform vec3 uMid;
        uniform vec3 uTip;
        varying float vH;
        varying float vTint;
        #include <fog_pars_fragment>
        void main() {
          // 3단 계단색 (툰 명암처럼 딱 끊어지게)
          vec3 col = vH < 0.38 ? uBase : (vH < 0.72 ? uMid : uTip);
          col *= 1.0 + vTint;
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }
      `,
      side: THREE.DoubleSide,
      fog: true,
    });
    Object.assign(mat.uniforms, this.grassUniforms);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false; // 위치를 셰이더가 정하므로 경계 상자가 의미 없다
    return mesh;
  }

  // 하늘: 카메라를 따라다니는 돔. 위는 진한 하늘색, 지평선은 연하게(안개색과 같게)
  private buildSky(): THREE.Mesh {
    const g = new THREE.SphereGeometry(110, 24, 12);
    const top = new THREE.Color(FIELD_COLORS.skyTop);
    const hor = new THREE.Color(FIELD_COLORS.skyHorizon);
    const p = g.getAttribute('position');
    const col = new Float32Array(p.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const y = Math.max(0, p.getY(i) / 110);
      c.copy(hor).lerp(top, Math.pow(y, 0.6));
      col.set([c.r, c.g, c.b], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false });
    const mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = -1;
    mesh.frustumCulled = false;
    return mesh;
  }
}

const HILLS: { x: number; z: number; w: number; h: number; d: number; a: number }[] = [];

/** 그 자리 언덕의 높이(없으면 0). 언덕은 충돌체가 없어서 플레이어만 이걸로 받친다 */
export function hillTop(x: number, z: number) {
  let top = 0;
  for (const H of HILLS) {
    const dx = x - H.x, dz = z - H.z, c = Math.cos(H.a), s = Math.sin(H.a);
    const u = (dx * c + dz * s) / H.w, v = (dz * c - dx * s) / H.d, k = 1 - u * u - v * v;
    if (k > 0) top = Math.max(top, H.h * Math.sqrt(k) - 2);
  }
  return top;
}

// 먼 언덕: 반쯤 묻힌 납작한 구. 툰 명암 + 안개로 멀어 보이게. 바닥과 같은 재질이라 한 메시로 합친다
export function hillGeometry(): THREE.BufferGeometry {
  const geos: THREE.BufferGeometry[] = [];
  const n = 11;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.4;
    const r = 75 + Math.random() * 25;
    const w = 22 + Math.random() * 18;
    const ico = new THREE.IcosahedronGeometry(1, 3);
    ico.deleteAttribute('normal');
    ico.deleteAttribute('uv');
    const g = mergeVertices(ico);
    const h = 6 + Math.random() * 8, d = w * (0.6 + Math.random() * 0.4);
    g.scale(w, h, d);
    HILLS.push({ x: Math.cos(a) * r, z: Math.sin(a) * r, w, h, d, a });
    g.rotateY(-a);
    g.translate(Math.cos(a) * r, -2, Math.sin(a) * r);
    g.computeVertexNormals();
    geos.push(paint(g, i % 2 ? FIELD_COLORS.hill : FIELD_COLORS.hillFar));
  }
  return mergeGeometries(geos);
}

