import * as THREE from 'three';
import { toonVertexMat, regOutline } from '../render/toon';
import { PAL } from '../render/palette';
import { WALL_BLOOD_FRAG, WALL_BLOOD_OUT } from '../fx/wallBlood';

// 벽(미리 쪼갠 walls.ts, 실시간으로 쪼개는 liveWall.ts)이 같이 쓰는 치수·다각형 도구·재질

export const WALL_COLOR = PAL.wall;
export const BAND_COLOR = PAL.band;
export const WALL_H = 6;
export const WALL_T = 1;
export const BAND_H = 1.1;
export const TEX_W = 128; // 데이터 텍스처 폭(텍셀). 조각 하나에 2텍셀(위치+크기, 회전)

export interface BloodU {
  uBloodTex: { value: THREE.Texture | null };
  uBloodColor: { value: THREE.Color };
  uBloodDry: { value: THREE.Color };
}

export type V2 = [number, number];
export interface Poly {
  pts: V2[];
  lab: number[]; // lab[k]: pts[k] → pts[k+1] 변의 꼬리표
}

// 반평면 nx*x + ny*y <= c 쪽만 남긴다. 새로 생기는 변은 label
export function clip(poly: Poly, nx: number, ny: number, c: number, label: number): Poly {
  const pts: V2[] = [];
  const lab: number[] = [];
  const n = poly.pts.length;
  for (let k = 0; k < n; k++) {
    const A = poly.pts[k];
    const B = poly.pts[(k + 1) % n];
    const l = poly.lab[k];
    const da = nx * A[0] + ny * A[1] - c;
    const db = nx * B[0] + ny * B[1] - c;
    const inA = da <= 0;
    const inB = db <= 0;
    if (inA) {
      pts.push(A);
      lab.push(l);
    }
    if (inA !== inB) {
      const t = da / (da - db);
      pts.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]);
      lab.push(inA ? label : l);
    }
  }
  return { pts, lab };
}

export function centroid(poly: Poly): [number, number, number] {
  let a = 0;
  let cx = 0;
  let cy = 0;
  const n = poly.pts.length;
  for (let k = 0; k < n; k++) {
    const [x0, y0] = poly.pts[k];
    const [x1, y1] = poly.pts[(k + 1) % n];
    const cr = x0 * y1 - x1 * y0;
    a += cr;
    cx += (x0 + x1) * cr;
    cy += (y0 + y1) * cr;
  }
  a *= 0.5;
  return [cx / (6 * a), cy / (6 * a), a];
}

/** 벽 조각 전부를 그리는 메시(본체·그림자 + 외곽선)를 장면에 올린다. 조각마다 위치·회전은 tex에서 읽는다 */
export function wallMeshes(scene: THREE.Scene, tex: THREE.DataTexture, geo: THREE.BufferGeometry, ogeo: THREE.BufferGeometry, bloodU: BloodU) {
  const glsl = /* glsl */ `
    uniform highp sampler2D cellTex;
    attribute float cell;
    vec4 cellP;
    vec4 cellQ;
    void fetchCell() {
      int i = int(cell + 0.5) * 2;
      ivec2 uv = ivec2(i % ${TEX_W}, i / ${TEX_W});
      cellP = texelFetch(cellTex, uv, 0);
      cellQ = texelFetch(cellTex, uv + ivec2(1, 0), 0);
    }
    vec3 qrot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
  `;

  const mat = toonVertexMat().clone();
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.cellTex = { value: tex };
    Object.assign(sh.uniforms, bloodU);
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vBlood;\nuniform sampler2D uBloodTex;\nuniform vec3 uBloodColor;\nuniform vec3 uBloodDry;',
      )
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + WALL_BLOOD_FRAG)
      .replace('#include <opaque_fragment>', WALL_BLOOD_OUT + '\n#include <opaque_fragment>');
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + glsl + '\nattribute vec3 restPos;\nattribute vec3 blood;\nvarying vec3 vBlood;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvBlood = blood;')
      .replace('#include <beginnormal_vertex>', 'fetchCell();\nvec3 objectNormal = qrot(cellQ, normal);')
      // 제자리에 붙어 있으면(크기 -1) 미리 계산한 월드 좌표 그대로 → 이웃과 틈이 생기지 않는다
      .replace('#include <begin_vertex>', 'vec3 transformed = cellP.w == -1.0 ? restPos : qrot(cellQ, position * abs(cellP.w)) + cellP.xyz;');
  };
  mat.customProgramCacheKey = () => 'wallcells';
  // 그림자: 떨어져 나간 조각만 드리운다(붙어 있는 벽은 예전처럼 그림자 없음)
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = (sh) => {
    sh.uniforms.cellTex = { value: tex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + glsl)
      .replace('#include <begin_vertex>', 'fetchCell();\nvec3 transformed = cellP.w < 0.0 ? vec3(0.0, -1e4, 0.0) : qrot(cellQ, position * cellP.w) + cellP.xyz;');
  };
  depth.customProgramCacheKey = () => 'wallcells-depth';
  // 조각 면에 줄무늬 그림자(여드름)가 져서 그림자 맵에 그릴 때만 깊이를 살짝 뒤로 민다
  depth.polygonOffset = true;
  depth.polygonOffsetFactor = 4;
  depth.polygonOffsetUnits = 10;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.customDepthMaterial = depth;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  scene.add(mesh);

  const omat = new THREE.ShaderMaterial({
    uniforms: { cellTex: { value: tex }, thickness: { value: 0.025 }, color: { value: new THREE.Color(0x15151a) } },
    vertexShader:
      glsl +
      /* glsl */ `
      uniform float thickness;
      void main() {
        fetchCell();
        vec3 p = position;
        vec3 n = normal;
        if (cellP.w < 0.0) {
          // 붙어 있는 조각: 벽면 안에서만 옆으로 부풀리고, 앞뒤는 5mm 안으로 넣어 이웃 조각 속에 숨긴다
          n = vec3(n.xy, 0.0);
          float l = length(n);
          n = l > 1e-4 ? n / l : vec3(0.0);
          p.z *= 0.99;
        }
        vec3 wp = qrot(cellQ, p * abs(cellP.w)) + cellP.xyz;
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        vec3 vn = mat3(viewMatrix) * qrot(cellQ, n); // n은 단위 벡터이거나 0
        mv.xyz += vn * thickness * clamp(-mv.z * 0.3, 0.7, 3.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      void main() { gl_FragColor = vec4(color, 1.0); }
    `,
    side: THREE.BackSide,
  });
  const outline = new THREE.Mesh(ogeo, regOutline(omat));
  outline.frustumCulled = false;
  outline.castShadow = false;
  outline.receiveShadow = false;
  scene.add(outline);
}
