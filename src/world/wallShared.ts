import * as THREE from 'three';
import { toonVertexMat, regOutline } from '../render/toon';
import { PAL } from '../render/palette';
import { WALL_BLOOD_FRAG, WALL_BLOOD_OUT, type FaceRect } from '../fx/wallBlood';
import { WALL_KINDS, type WallDef } from './wallKinds';

// 벽(미리 쪼갠 walls.ts, 실시간으로 쪼개는 liveWall.ts)이 같이 쓰는 치수·다각형 도구·재질

export const WALL_COLOR = PAL.wall;
export const BAND_COLOR = PAL.band;
export const WALL_H = 6;
export const WALL_T = 1;
export const BAND_H = 1.1;
export const TEX_W = 128; // 데이터 텍스처 폭(텍셀). 조각 하나에 2텍셀(위치+크기, 회전)

/** 벽돌 한 장·널빤지 한 장의 기준 크기(m). 벽 길이·높이에 딱 나누어떨어지게 조금 늘이거나 줄인다(fit) */
export const BRICK_W = 26 / 24;
export const BRICK_H = WALL_H / 11;
export const PLANK_W = 26 / 38;
export const fit = (len: number, unit: number) => len / Math.max(1, Math.round(len / unit));
/** 무늬 종류(surf 속성의 z). 벽돌은 두 겹이 반 장씩 어긋난다 */
export const SURF = { none: 0, brickA: 1, brickB: 2, wood: 3 } as const;

const glf = (v: number) => v.toFixed(5);
const glc = (hex: number) => {
  const c = new THREE.Color(hex);
  return `vec3(${glf(c.r)}, ${glf(c.g)}, ${glf(c.b)})`;
};
// 그림 텍스처 없이 거리 함수로 그린다. vSurf = (벽 시작부터 u, 높이 y — 둘 다 기준 크기로 늘이거나 줄인 값, 무늬). 무늬가 음수면 떨어져 나간 조각
const SURF_FRAG = /* glsl */ `
  float sk = abs(vSurf.z);
  float fw = max(length(fwidth(vSurf.xy)) * 0.7, 1e-4);
  if (sk > 0.5) {
    vec2 sp = vSurf.xy;
    if (sk < 2.5) {
      float row = floor(sp.y / ${glf(BRICK_H)});
      float su = sp.x + (mod(row, 2.0) + (sk > 1.5 ? 1.0 : 0.0)) * ${glf(BRICK_W / 2)};
      float cell = floor(su / ${glf(BRICK_W)});
      vec2 q = vec2((fract(su / ${glf(BRICK_W)}) - 0.5) * ${glf(BRICK_W)}, (fract(sp.y / ${glf(BRICK_H)}) - 0.5) * ${glf(BRICK_H)});
      float h = fract(sin(row * 12.99 + cell * 78.23) * 437.58);
      float wob = 0.005 * sin(q.x * 15.0 + h * 40.0) + 0.004 * sin(q.y * 23.0 + h * 70.0);
      vec2 hb = vec2(${glf(BRICK_W / 2)}, ${glf(BRICK_H / 2)}) - 0.026;
      vec2 e = abs(q) - hb + 0.055;
      float d = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0) - 0.055 + wob;
      // 아래·옆 모서리 그늘과 위 모서리 빛: 한 장씩 도톰해 보이게
      vec2 e2 = abs(q - vec2(-0.014, 0.022)) - hb + 0.055;
      float d2 = length(max(e2, 0.0)) + min(max(e2.x, e2.y), 0.0) - 0.055 + wob;
      vec3 bc = diffuseColor.rgb * mix(1.0, 0.72, smoothstep(-fw, fw, d2 + 0.012));
      vec2 e3 = q - vec2((h - 0.5) * 0.4, 0.05);
      // 몇 장에만 짧은 긁힌 자국
      if (h > 0.62) {
        float m = length(vec2(max(abs(e3.x) - 0.07, 0.0), e3.y)) - 0.011;
        float m2 = length(vec2(max(abs(e3.x - 0.09) - 0.035, 0.0), e3.y + 0.055)) - 0.01;
        bc = mix(bc, diffuseColor.rgb * 0.72, 1.0 - smoothstep(-fw, fw, min(m, m2)));
      }
      if (vSurf.z > 0.0) {
        vec3 mc = ${glc(PAL.mortar)} * (d2 < 0.03 && q.y < 0.0 ? 0.86 : 1.0);
        bc = mix(bc, mc, smoothstep(-fw, fw, d));
      }
      diffuseColor.rgb = bc;
    } else {
      float su = sp.x;
      float id = floor(su / ${glf(PLANK_W)});
      float x = su - (id + 0.5) * ${glf(PLANK_W)};
      float h = fract(sin(id * 91.7 + 3.1) * 437.58);
      float k = 1.0;
      // 나뭇결: 널마다 길고 굵기가 변하는 선 세 줄
      for (int i = 0; i < 3; i++) {
        float fi = float(i);
        float g = fract(h * (7.3 + fi * 3.7) + fi * 0.37);
        float gx = (fi - 1.0) * 0.2 + (g - 0.5) * 0.1 + 0.018 * sin(sp.y * (1.1 + g) + g * 30.0);
        float run = sin(sp.y * (0.9 + g * 0.8) + g * 50.0);
        float w = 0.011 * smoothstep(-0.1, 0.7, run);
        k = mix(k, 0.8, (1.0 - smoothstep(-fw, fw, abs(x - gx) - w)) * step(0.001, w));
      }
      // 옹이
      vec2 kp = vec2(x - (h - 0.5) * 0.3, (sp.y - (0.9 + fract(h * 17.0) * 4.2)) * 0.6);
      float kd = length(kp);
      if (h > 0.45) {
        k = mix(k, 1.0, 1.0 - smoothstep(-fw, fw, kd - 0.085));
        k = mix(k, 0.8, 1.0 - smoothstep(-fw, fw, abs(kd - 0.07) - 0.009));
        k = mix(k, 0.66, 1.0 - smoothstep(-fw, fw, kd - 0.034));
      }
      float edge = ${glf(PLANK_W / 2)} - abs(x);
      k = mix(k, 1.1, (1.0 - smoothstep(-fw, fw, edge - 0.035)) * step(x, 0.0));
      k = mix(k, 0.42, 1.0 - smoothstep(-fw, fw, edge - 0.011));
      diffuseColor.rgb *= k;
      // 못 두 개씩 위아래
      vec2 np = vec2(abs(x) - 0.2, min(abs(sp.y - 0.4), abs(sp.y - 5.6)));
      float nd = length(np);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.14, 0.17), 1.0 - smoothstep(-fw, fw, nd - 0.03));
    }
  }
`;

/** 떨어졌지만 아직 벽에 붙다시피 한 조각의 크기 값(그림자 없음) */
export const NO_SHADOW = 0.9995;

/** 벽 하나의 좌표계와 핏자국 그림판 자리 */
export interface WallFrame {
  def: WallDef;
  base: THREE.Vector3; // 두께 가운데, 바닥
  normal: THREE.Vector3; // 앞면이 보는 쪽
  tangent: THREE.Vector3; // 벽을 따라가는 쪽
  zAxis: THREE.Vector3; // 조각 로컬 z(두께 방향)
  inSign: number; // 로컬 z가 앞면 쪽이면 +1
  half: number; // 길이 절반
  h: number;
  front: FaceRect;
  back: FaceRect | null;
}

/** 벽 정의 → 좌표계. 핏자국 면들은 한 그림판에 줄줄이 채워 넣는다 */
export function wallFrames(defs: readonly WallDef[]) {
  const width = Math.max(...defs.map((d) => d.len));
  const gap = 0.1;
  let u = 0, v = 0, row = 0;
  const place = (len: number, h: number): FaceRect => {
    if (u > 0 && u + len > width + 1e-6) ((v += row + gap), (u = row = 0));
    const r = { u, v, len, h };
    u += len + gap;
    row = Math.max(row, h);
    return r;
  };
  const frames = defs.map((def): WallFrame => {
    const x = def.along === 'x';
    const tangent = new THREE.Vector3(x ? 1 : 0, 0, x ? 0 : 1);
    const normal = new THREE.Vector3(x ? 0 : def.front, 0, x ? def.front : 0);
    const zAxis = new THREE.Vector3().crossVectors(tangent, new THREE.Vector3(0, 1, 0));
    return {
      def, tangent, normal, zAxis, base: new THREE.Vector3(def.x, 0, def.z), inSign: zAxis.dot(normal) > 0 ? 1 : -1, half: def.len / 2, h: def.h,
      front: place(def.len, def.h), back: def.both ? place(def.len, def.h) : null,
    };
  });
  return { frames, width, height: v + row };
}

/** 면 한가운데 좌표(월드). side: 앞면 1, 뒷면 -1 */
export const faceDepth = (f: WallFrame, side: number) => (WALL_KINDS[f.def.kind].thick / 2) * side;

const SHADOW_PUSH = 4; // 그림자 깊이를 기울기에 비례해 뒤로 미는 정도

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
        '#include <common>\nvarying vec3 vSurf;\nvarying vec3 vBlood;\nuniform sampler2D uBloodTex;\nuniform vec3 uBloodColor;\nuniform vec3 uBloodDry;',
      )
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + SURF_FRAG + WALL_BLOOD_FRAG)
      // 홀로 선 벽의 해를 등진 면은 그림자를 받지 않는다(어차피 직사광이 없는 면. 받으면 자기 그림자가 톱니로 비친다)
      .replace(
        '#include <lights_fragment_begin>',
        THREE.ShaderChunk.lights_fragment_begin.replace(
          /directLight\.visible && receiveShadow/g,
          'directLight.visible && receiveShadow && (abs(vBlood.z - 0.5) < 1.0 || dot(geometryNormal, directLight.direction) > 0.0)',
        ),
      )
      .replace('#include <opaque_fragment>', WALL_BLOOD_OUT + '\n#include <opaque_fragment>');
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + glsl + '\nattribute vec3 restPos;\nattribute vec3 blood;\nattribute vec3 surf;\nvarying vec3 vBlood;\nvarying vec3 vSurf;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvBlood = blood;')
      .replace('#include <beginnormal_vertex>', 'fetchCell();\nvSurf = vec3(surf.xy, cellP.w < 0.0 ? surf.z : -surf.z);\nvec3 objectNormal = qrot(cellQ, normal);')
      // 제자리에 붙어 있으면(크기 -1) 미리 계산한 월드 좌표 그대로 → 이웃과 틈이 생기지 않는다
      .replace('#include <begin_vertex>', 'vec3 transformed = cellP.w == -1.0 ? restPos : qrot(cellQ, position * abs(cellP.w)) + cellP.xyz;');
  };
  mat.customProgramCacheKey = () => 'wallcells';
  // 그림자: 벽에서 다 빠져나온 조각(크기 1)과, 홀로 선 벽이면 붙어 있는 조각도(blood.z가 -1이나 2).
  // 벽 속에 숨은 면(-2)은 뺀다. 아래 깊이 보정은 꼭짓점에서 그만큼 해 쪽으로 당겨 없앤다 — 그대로 두면
  // 발치 10여 cm에 그림자가 비어 벽이 떠 보였다(빛 방향으로만 당기니 그림자 윤곽은 안 변한다)
  // 막 떨어진 조각은 크기를 NO_SHADOW로 — 안 그러면 맞는 순간 벽이 시커멓게 물든다. 방을 둘러싼 벽은 붙어 있으면 그림자 없음
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = (sh) => {
    sh.uniforms.cellTex = { value: tex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + glsl + '\nattribute vec3 restPos;\nattribute vec3 blood;')
      .replace(
        '#include <begin_vertex>',
        `fetchCell();
        bool stands = cellP.w < -0.5 && (blood.z > 1.5 || abs(blood.z + 1.0) < 0.5);
        vec3 transformed = stands ? (cellP.w == -1.0 ? restPos : qrot(cellQ, position * -cellP.w) + cellP.xyz)
          : cellP.w < 0.9998 ? vec3(0.0, -1e4, 0.0) : qrot(cellQ, position * cellP.w) + cellP.xyz;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        if (stands) {
          vec3 ln = mat3(viewMatrix) * qrot(cellQ, normal);
          float slope = max(abs(ln.x), abs(ln.y)) / max(abs(ln.z), 1e-3);
          float texel = 2.0 / projectionMatrix[0][0] / 1024.0; // 그림자 맵 한 칸(m)
          gl_Position.z += projectionMatrix[2][2] * min(slope * texel * ${SHADOW_PUSH.toFixed(1)} + 0.1, 4.0);
        }`,
      );
  };
  depth.customProgramCacheKey = () => 'wallcells-depth';
  // 조각 면에 줄무늬 그림자(여드름)가 져서 그림자 맵에 그릴 때만 깊이를 살짝 뒤로 민다
  depth.polygonOffset = true;
  depth.polygonOffsetFactor = SHADOW_PUSH;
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
  return [mesh, outline];
}
