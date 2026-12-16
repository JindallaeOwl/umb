import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// 3단계 계단식 명암: 햇빛을 받는 비율(어두운 면·중간·밝은 면). 디버그 패널 look에서 바꾼다
const rampData = new Uint8Array([70, 160, 255]);
const gradientMap = (() => {
  const data = rampData;
  const tex = new THREE.DataTexture(data, data.length, 1, THREE.RedFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
})();

export function setToonRamp(dark: number, mid: number) {
  if (rampData[0] === dark && rampData[1] === mid) return;
  rampData[0] = dark;
  rampData[1] = mid;
  gradientMap.needsUpdate = true;
}

const matCache = new Map<number, THREE.MeshToonMaterial>();

export function toonMat(color: number): THREE.MeshToonMaterial {
  let m = matCache.get(color);
  if (!m) {
    m = new THREE.MeshToonMaterial({ color, gradientMap });
    matCache.set(color, m);
  }
  return m;
}

// 여러 색을 한 메시로 합칠 때(드로우콜 절약) 쓰는 버텍스 컬러 재질
let vertexMat: THREE.MeshToonMaterial | null = null;
export function toonVertexMat(): THREE.MeshToonMaterial {
  if (!vertexMat) {
    vertexMat = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap, vertexColors: true });
    vertexMat.onBeforeCompile = shadeLitOnly;
    vertexMat.customProgramCacheKey = () => 'litOnly';
  }
  return vertexMat;
}

/** 해를 등진 면은 그림자를 받지 않는다(어차피 직사광이 없다. 받으면 자기 그림자가 점박이로 비친다) */
export function shadeLitOnly(sh: { fragmentShader: string }) {
  sh.fragmentShader = sh.fragmentShader.replace(
    '#include <lights_fragment_begin>',
    THREE.ShaderChunk.lights_fragment_begin.replace(/directLight\.visible && receiveShadow/g, 'directLight.visible && receiveShadow && dot(geometryNormal, directLight.direction) > 0.0'),
  );
}

/** 바닥에 선 큰 고정물의 그림자: 12cm 해 쪽으로 당겨 그린다. 그대로 두면 깊이 보정 때문에 발치에 밝은 틈이 남는다 */
export function groundShadow(mesh: THREE.Mesh) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\ngl_Position.z += projectionMatrix[2][2] * 0.12;');
  };
  m.customProgramCacheKey = () => 'groundShadow';
  mesh.customDepthMaterial = m;
  return mesh;
}

// 지오메트리 하나에 단색 버텍스 컬러를 칠한다
export function paint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

// 캐시하지 않는 재질 (손처럼 색이 따로 변하는 것)
export function uniqueToonMat(color: number): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({ color, gradientMap });
}

// 외곽선 재질 전부: 디버그 패널에서 한꺼번에 켜고 끈다(재질을 숨기면 그 재질을 쓰는 메시는 안 그려진다)
const allOutlines = new Set<THREE.Material>();
let outlinesOn = true;
export function regOutline<T extends THREE.Material>(m: T): T {
  allOutlines.add(m);
  m.visible = outlinesOn;
  return m;
}
export function setOutlines(on: boolean) {
  if (on === outlinesOn) return;
  outlinesOn = on;
  for (const m of allOutlines) m.visible = on;
}

// 외곽선: 법선 방향으로 부풀린 메시를 뒷면만 그린다. 후처리 경계 검출보다 훨씬 싸다.
const outlineMats = new Map<number, THREE.ShaderMaterial>();

export function outlineMat(thickness: number): THREE.ShaderMaterial {
  let m = outlineMats.get(thickness);
  if (!m) {
    m = new THREE.ShaderMaterial({
      uniforms: {
        thickness: { value: thickness },
        color: { value: new THREE.Color(0x15151a) },
      },
      vertexShader: /* glsl */ `
        uniform float thickness;
        void main() {
          vec4 p = vec4(position, 1.0);
          vec3 n = normal;
          #ifdef USE_INSTANCING
            p = instanceMatrix * p;
            n = mat3(instanceMatrix) * n;
          #endif
          vec4 mv = modelViewMatrix * p;
          vec3 vn = normalize(normalMatrix * n);
          float d = -mv.z;
          mv.xyz += vn * thickness * clamp(d * 0.3, 0.7, 3.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 color;
        void main() { gl_FragColor = vec4(color, 1.0); }
      `,
      side: THREE.BackSide,
    });
    outlineMats.set(thickness, regOutline(m));
  }
  return m;
}

const outlineGeos = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();

// 모서리에서 외곽선이 갈라지지 않도록 정점을 합쳐 부드러운 법선을 만든다
export function outlineGeo(g: THREE.BufferGeometry): THREE.BufferGeometry {
  let o = outlineGeos.get(g);
  if (!o) {
    const c = new THREE.BufferGeometry();
    c.setAttribute('position', g.getAttribute('position'));
    if (g.index) c.setIndex(g.index);
    o = mergeVertices(c, 1e-4);
    o.computeVertexNormals();
    outlineGeos.set(g, o);
  }
  return o;
}

export function addOutline(mesh: THREE.Mesh, thickness = 0.022): THREE.Mesh {
  const o = new THREE.Mesh(outlineGeo(mesh.geometry), outlineMat(thickness));
  o.castShadow = false;
  o.receiveShadow = false;
  mesh.add(o);
  return o;
}

// 같은 모양 여러 개를 한 번에 그린다(벽 조각 등). 외곽선도 같은 인스턴스 행렬을 쓴다
export function toonInstanced(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  count: number,
  opts: { outline?: number | false; cast?: boolean; receive?: boolean } = {},
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.castShadow = opts.cast ?? true;
  mesh.receiveShadow = opts.receive ?? true;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  if (opts.outline !== false) {
    const o = new THREE.InstancedMesh(outlineGeo(geo), outlineMat(opts.outline ?? 0.022), count);
    o.instanceMatrix = mesh.instanceMatrix; // 행렬 버퍼를 같이 쓴다
    o.frustumCulled = false;
    o.castShadow = false;
    o.receiveShadow = false;
    mesh.add(o);
  }
  return mesh;
}

export function toonMesh(
  geo: THREE.BufferGeometry,
  color: number,
  opts: { outline?: number | false; cast?: boolean; receive?: boolean; mat?: THREE.Material } = {},
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, opts.mat ?? toonMat(color));
  mesh.castShadow = opts.cast ?? true;
  mesh.receiveShadow = opts.receive ?? true;
  if (opts.outline !== false) addOutline(mesh, opts.outline ?? 0.022);
  return mesh;
}
