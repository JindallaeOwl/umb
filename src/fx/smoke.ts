import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { uniqueToonMat } from '../render/toon';
import { tuning } from '../debug/tuning';

// 카툰 연기 덩어리: 크기가 다른 구 3개를 뭉친 구름 모양. 겹친 자리의 명암 경계가 덩어리감을 만든다.
export function smokeGeometry(): THREE.BufferGeometry {
  const lobes: [number, number, number, number][] = [
    [0.17, 0, 0, 0],
    [0.12, 0.12, 0.06, 0.03],
    [0.11, -0.09, 0.08, -0.07],
  ];
  const parts = lobes.map(([r, x, y, z], li) => {
    const g = new THREE.IcosahedronGeometry(r, 2);
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    const m = mergeVertices(g);
    m.translate(x, y, z);
    // 다른 구 속에 묻힌 삼각형은 버린다. 남기면 디졸브 구멍 너머로 엉킨 리본처럼 보인다
    const pos = m.getAttribute('position');
    const idx = m.getIndex()!;
    const keep: number[] = [];
    const c = new THREE.Vector3();
    for (let t = 0; t < idx.count; t += 3) {
      c.set(0, 0, 0);
      for (let k = 0; k < 3; k++) c.x += pos.getX(idx.getX(t + k)) / 3, c.y += pos.getY(idx.getX(t + k)) / 3, c.z += pos.getZ(idx.getX(t + k)) / 3;
      const buried = lobes.some(([r2, x2, y2, z2], lj) => lj !== li && c.distanceTo(new THREE.Vector3(x2, y2, z2)) < r2 * 0.97);
      if (!buried) keep.push(idx.getX(t), idx.getX(t + 1), idx.getX(t + 2));
    }
    m.setIndex(keep);
    m.computeVertexNormals();
    return m;
  });
  const geo = mergeGeometries(parts);
  geo.computeBoundingSphere();
  return geo;
}

// 모든 연기가 함께 쓰는 셰이더 값. 매 프레임 tuning.smoke에서 옮겨 온다.
const uniforms = {
  uNoiseScale: { value: 5 },
  uEdge: { value: 0.08 },
  uEdgeShade: { value: 0.72 },
  uShadeCut: { value: -0.15 },
  uShadeDark: { value: 0.8 },
  uLitBright: { value: 1 },
  uSmokeLight: { value: new THREE.Vector3(0.35, 1, 0.25).normalize() },
};

export function syncSmokeUniforms() {
  const s = tuning.smoke;
  uniforms.uNoiseScale.value = s.noiseScale;
  uniforms.uEdge.value = s.edge;
  uniforms.uEdgeShade.value = s.edgeShade;
  uniforms.uShadeCut.value = s.shadeCut;
  uniforms.uShadeDark.value = s.shadeDark;
  uniforms.uLitBright.value = s.litBright;
}

// 침식 디졸브: 인스턴스마다 aDis(0 = 멀쩡, 1 = 다 사라짐)를 받아 노이즈보다 낮은 곳을 잘라 낸다.
// 노이즈는 물체 좌표에 붙어 있어서 보는 각도가 바뀌어도 구멍이 흔들리지 않는다.
export function smokeMaterial(color: number): THREE.MeshToonMaterial {
  const mat = uniqueToonMat(color);
  // 구멍 너머로 안쪽 면이 그늘색으로 보여야 속이 꽉 찬 덩어리처럼 읽힌다(뒷면을 안 그리면 빈 껍질처럼 보임)
  mat.side = THREE.DoubleSide;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aDis;
        attribute float aSeed;
        varying float vDis;
        varying vec3 vObj;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vDis = aDis;
        vObj = position + aSeed * vec3(17.3, 31.7, 11.1);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uNoiseScale;
        uniform float uEdge;
        uniform float uEdgeShade;
        uniform float uShadeCut;
        uniform float uShadeDark;
        uniform float uLitBright;
        uniform vec3 uSmokeLight;
        varying float vDis;
        varying vec3 vObj;
        float smHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float smNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(smHash(i), smHash(i + vec3(1, 0, 0)), f.x), mix(smHash(i + vec3(0, 1, 0)), smHash(i + vec3(1, 1, 0)), f.x), f.y),
            mix(mix(smHash(i + vec3(0, 0, 1)), smHash(i + vec3(1, 0, 1)), f.x), mix(smHash(i + vec3(0, 1, 1)), smHash(i + vec3(1, 1, 1)), f.x), f.y),
            f.z);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 q = vObj * uNoiseScale;
          float n = smNoise(q) * 0.8 + smNoise(q * 2.03) * 0.2;
          n = clamp((n - 0.2) / 0.6, 0.0, 1.0);
          if (n < vDis) discard;
          // 깎여 나가는 가장자리에 어두운 띠 (디졸브가 시작된 뒤에만)
          if (n < vDis + uEdge * min(vDis * 6.0, 1.0) || !gl_FrontFacing) diffuseColor.rgb *= uEdgeShade;
        }`,
      )
      // 명암은 덩어리마다 공처럼 3단으로 갈리지 않게 두 톤만: 위(하늘 쪽)는 같은 밝기로 이어져 한 뭉텅이로 읽히고,
      // 아랫면만 한 단 어둡다(카툰 구름). 빛 방향은 월드 기준 고정
      .replace(
        '#include <opaque_fragment>',
        `{
          vec3 wn = inverseTransformDirection(normal, viewMatrix);
          float sh = dot(wn, uSmokeLight) > uShadeCut ? 1.0 : uShadeDark;
          outgoingLight = diffuseColor.rgb * uLitBright * sh;
        }
        #include <opaque_fragment>`,
      );
  };
  return mat;
}
