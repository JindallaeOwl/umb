import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { regOutline, uniqueToonMat } from './toon';

// 뼈마다 딱딱한 부품을 붙여 메시 하나로 합친다: 부품이 몇 개든 본체 1 + 외곽선 1(+ 그림자 1)

// 큰 덩어리만 모서리를 둥글린다(작은 것까지 하면 삼각형이 배로 든다)
export const box = (w: number, h: number, d: number, r = 0) => (r ? new RoundedBoxGeometry(w, h, d, 1, r) : new THREE.BoxGeometry(w, h, d));
/** 위에서 아래 순서로 적는다(뒤집어 넘겨야 면이 바깥을 본다) */
export const lathe = (pts: [number, number][], seg = 14) => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)).reverse(), seg);
export const cyl = (r: number, h: number, seg = 12) => new THREE.CylinderGeometry(r, r, h, seg);
export const ball = (rx: number, ry = rx, rz = rx, seg = 14) => new THREE.SphereGeometry(1, seg, Math.ceil(seg * 0.6)).scale(rx, ry, rz);

export class Rig {
  readonly root = new THREE.Group();
  readonly heat = { value: 0 }; // 빛나는 부품의 밝기
  private bones: THREE.Bone[] = [];
  private parts: THREE.BufferGeometry[] = [];
  private slots: number[] = [];
  private bare: boolean[] = [];
  private binds = new Map<THREE.Bone, THREE.Matrix4>();
  private geo!: THREE.BufferGeometry;

  /** s = -1이면 왼쪽(거울에 비춘 자리) */
  bone(parent: THREE.Object3D, s = 1, x = 0, y = 0, z = 0) {
    const b = new THREE.Bone();
    b.rotation.order = 'YXZ';
    b.position.set(x * s, y, z);
    parent.add(b);
    this.bones.push(b);
    return b;
  }

  /** 뼈에 부품을 붙인다. s = -1이면 거울에 비춘 모양. bare: 외곽선을 안 두른다 */
  part(b: THREE.Bone, s: number, geo: THREE.BufferGeometry, slot: number, x = 0, y = 0, z = 0, bare = false) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.deleteAttribute('uv');
    g.translate(x, y, z);
    if (s < 0) {
      g.scale(-1, 1, 1);
      // 뒤집힌 삼각형은 감는 방향도 되돌린다
      for (const name of ['position', 'normal']) {
        const a = g.getAttribute(name).array as Float32Array;
        for (let i = 0; i < a.length; i += 9) for (let k = 0; k < 3; k++) [a[i + 3 + k], a[i + 6 + k]] = [a[i + 6 + k], a[i + 3 + k]];
      }
    }
    const id = this.bones.indexOf(b);
    this.push(g, () => id, slot, bare);
  }

  /** 여러 뼈에 나눠 붙어 찢어지지 않고 휘는 부품(머리카락). 모양은 parent 기준 좌표, limbs는 parent의 자식, w는 limbs마다 따르는 정도(합 1 이하, 셋까지) */
  soft(parent: THREE.Bone, limbs: THREE.Bone[], g: THREE.BufferGeometry, slot: number, w: (x: number, y: number, z: number) => number[]) {
    for (const b of limbs) this.binds.set(b, new THREE.Matrix4().makeTranslation(b.position.clone().negate()));
    const id = this.bones.indexOf(parent), ids = limbs.map((b) => this.bones.indexOf(b)), p = g.getAttribute('position');
    this.push(g, () => id, slot, false);
    const si = g.getAttribute('skinIndex').array, sw = g.getAttribute('skinWeight').array;
    for (let i = 0; i < p.count; i++) {
      const ks = w(p.getX(i), p.getY(i), p.getZ(i));
      ks.forEach((k, n) => {
        si[i * 4 + 1 + n] = ids[n];
        sw[i * 4 + 1 + n] = k;
        sw[i * 4] -= k;
      });
    }
  }

  /** 고무호스: 고리마다 뼈 하나. 뼈의 +y가 관이 뻗는 쪽. 굵기는 고리마다 다르게 줄 수 있다 */
  tube(bones: THREE.Bone[], radius: number | number[], slot: number, seg = 9) {
    const pos: number[] = [], nor: number[] = [], who: number[] = [];
    const v = (k: number, i: number) => {
      const a = (i / seg) * Math.PI * 2, r = typeof radius === 'number' ? radius : radius[k];
      pos.push(Math.sin(a) * r, 0, Math.cos(a) * r);
      nor.push(Math.sin(a), 0, Math.cos(a));
      who.push(this.bones.indexOf(bones[k]));
    };
    for (let k = 0; k < bones.length - 1; k++)
      for (let i = 0; i < seg; i++) {
        v(k, i); v(k, i + 1); v(k + 1, i + 1);
        v(k, i); v(k + 1, i + 1); v(k + 1, i);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    this.push(g, (i) => who[i], slot, false);
  }

  private push(g: THREE.BufferGeometry, who: (i: number) => number, slot: number, bare: boolean) {
    const n = g.getAttribute('position').count;
    const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      si[i * 4] = who(i);
      sw[i * 4] = 1;
      this.slots.push(slot);
      this.bare.push(bare);
    }
    if (!g.hasAttribute('hair')) g.setAttribute('hair', new THREE.BufferAttribute(new Float32Array(n * 4), 4));
    g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    this.parts.push(g);
  }

  /** 부품을 다 붙인 뒤 한 번. glow: 빛나는 색 번호, line: 외곽선 굵기(m) */
  build(colors: number[], glow: number, line: number) {
    const g = (this.geo = mergeGeometries(this.parts)!);
    this.parts = [];
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.slots.length * 3), 3));
    g.setAttribute('glow', new THREE.Float32BufferAttribute(this.slots.map((v) => (v === glow ? 1 : 0)), 1));
    this.paint(colors);

    const mat = uniqueToonMat(0xffffff);
    mat.vertexColors = true;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uHeat = this.heat;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float glow;\nattribute vec4 hair;\nvarying float vGlow;\nvarying vec4 vHair;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;\nvHair = hair;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uHeat;\nvarying float vGlow;\n' + HAIR_GLSL)
        .replace('#include <color_fragment>', '#include <color_fragment>\nif (vHair.w > 0.5) diffuseColor.rgb = hairColor(diffuseColor.rgb);')
        .replace('#include <opaque_fragment>', 'if (vGlow > 0.5) outgoingLight = mix(vec3(0.02, 0.02, 0.03), vColor.rgb * (0.85 + 0.35 * uHeat), min(uHeat, 1.0));\n#include <opaque_fragment>');
    };
    mat.customProgramCacheKey = () => 'rig';

    const skel = new THREE.Skeleton(this.bones, this.bones.map((b) => this.binds.get(b) ?? new THREE.Matrix4()));
    const add = (geo: THREE.BufferGeometry, m: THREE.Material, shadow: boolean) => {
      const mesh = new THREE.SkinnedMesh(geo, m);
      mesh.frustumCulled = false;
      mesh.castShadow = shadow; // 받지는 않는다: 머리카락 그림자가 얼굴에 얼룩처럼 번졌음
      this.root.add(mesh);
      mesh.bind(skel, new THREE.Matrix4());
    };
    add(g, mat, true);
    add(this.outline(g, glow), regOutline(outlineMaterial(line)), false);
  }

  paint(colors: number[]) {
    const cols = colors.map((c) => new THREE.Color(c));
    const a = this.geo.getAttribute('color') as THREE.BufferAttribute;
    this.slots.forEach((v, i) => a.setXYZ(i, cols[v].r, cols[v].g, cols[v].b));
    a.needsUpdate = true;
  }

  // 정점을 합쳐 부드러운 법선으로(모서리에서 안 갈라지게)
  private outline(g: THREE.BufferGeometry, glow: number) {
    const keep: number[] = [];
    this.slots.forEach((v, i) => v !== glow && !this.bare[i] && keep.push(i));
    const o = new THREE.BufferGeometry();
    for (const [name, n] of [['position', 3], ['skinIndex', 4], ['skinWeight', 4]] as const) {
      const a = g.getAttribute(name), A = name === 'skinIndex' ? new Uint16Array(keep.length * n) : new Float32Array(keep.length * n);
      keep.forEach((i, j) => { for (let k = 0; k < n; k++) A[j * n + k] = a.array[i * n + k]; });
      o.setAttribute(name, new THREE.BufferAttribute(A, n));
    }
    const m = mergeVertices(o, 1e-5);
    m.computeVertexNormals();
    return m;
  }
}

// 머리카락 결: 그림 없이 셰이더로 칠한다. vHair = (한 결 안에서의 가로 0~1, 높이 m, 결마다 다른 씨앗, 1 겉 / 2 안쪽)
const HAIR_GLSL = /* glsl */ `
varying vec4 vHair;
float hairRnd(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
vec3 hairColor(vec3 base) {
  if (vHair.w > 1.5) return base * 0.35;
  float s = vHair.x, y = vHair.y, seed = floor(vHair.z + 0.5);
  float aa = min(fwidth(s), 0.25), ay = fwidth(y);
  // 결과 결 사이의 골: 가운데가 가장 굵고 끝으로 가늘어진다
  float gap = 0.028 + 0.02 * hairRnd(seed);
  float edge = min(s, 1.0 - s);
  vec3 c = mix(base, base * 0.3, 1.0 - smoothstep(gap - aa, gap + aa, edge));
  // 윤기: 가닥마다 길이가 다른 뾰족한 줄이 모여 띠가 된다
  float n = 4.0, k = floor(s * n), f = abs(fract(s * n) - 0.5) * 2.0;
  float r1 = hairRnd(seed * 7.0 + k), r2 = hairRnd(seed * 3.0 + k + 40.0);
  float mid = 1.0 - abs(s - 0.5) * 2.0;
  float top = 0.15 + 0.03 * r1 * mid - 0.03 * f * f, low = 0.105 - 0.075 * r2 * mid + 0.045 * f * f;
  float body = smoothstep(gap + 0.06 - aa, gap + 0.06 + aa, edge);
  float shine = smoothstep(low - ay, low + ay, y) * (1.0 - smoothstep(top - ay, top + ay, y)) * body;
  c = mix(c, base * 2.6 + 0.012, shine);
  // 사이사이 가는 가닥
  float fine = abs(s - (0.3 + 0.4 * hairRnd(seed + 9.0)));
  c = mix(c, base * 0.45, (1.0 - smoothstep(0.012, 0.012 + aa * 1.5, fine)) * 0.8);
  return c;
}
`;

function outlineMaterial(thickness: number) {
  return new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(0x15151a) }, thickness: { value: thickness } },
    vertexShader: /* glsl */ `
      uniform float thickness;
      #include <skinning_pars_vertex>
      void main() {
        #include <skinbase_vertex>
        vec3 objectNormal = normal;
        #include <skinnormal_vertex>
        vec3 transformed = position;
        #include <skinning_vertex>
        vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
        mv.xyz += normalize(normalMatrix * objectNormal) * thickness * clamp(-mv.z * 0.3, 0.7, 3.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: 'uniform vec3 color;\nvoid main() { gl_FragColor = vec4(color, 1.0); }',
    side: THREE.BackSide,
  });
}
