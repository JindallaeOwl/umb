import * as THREE from 'three';
import { outlineGeo, regOutline, toonVertexMat } from './toon';
import { patchBatchBlood, SB_MAX, SB_PER, type BloodSlots } from '../fx/surfaceBlood';

// 모양이 변하지 않는 물건(상자·의자와 그 조각, 칼, 고블린 귀 등)을 전부 메시 하나로 합쳐 그린다.
// 물건마다 본체·외곽선·그림자로 3번씩 그리던 것을 몇 개든 합쳐서 3번으로. 위치는 데이터 텍스처로 넘긴다(벽 조각과 같은 방식).
// part()가 돌려주는 자리표(Object3D)를 메시처럼 장면에 붙이고 옮기고 숨기면 그대로 따라 그린다.

interface PartOpts {
  outline: number; // 외곽선 두께
  cast: boolean; // 그림자를 드리우나
  receive: boolean; // 그림자를 받나
  blood?: BloodSlots; // 묻는 피
  bloodOff?: THREE.Vector3; // 이 모양 좌표 → 핏자국 좌표
}
interface Part extends PartOpts {
  node: THREE.Object3D;
  geo: THREE.BufferGeometry;
  on: boolean; // 지금 보이나
  idx: number[][]; // 본체·외곽선에서 이 물건의 삼각형
}

const BLOOD_W = SB_MAX * SB_PER + 1; // 마지막 칸은 개수

const PART_GLSL = /* glsl */ `
  uniform highp sampler2D partTex;
  attribute vec4 part; // 번호, 핏자국 줄(-1 없음), 그림자 받기, 드리우기
  mat4 partMatrix() {
    int i = int(part.x + 0.5);
    vec4 a = texelFetch(partTex, ivec2(0, i), 0), b = texelFetch(partTex, ivec2(1, i), 0), c = texelFetch(partTex, ivec2(2, i), 0);
    return mat4(vec4(a.xyz, 0.0), vec4(b.xyz, 0.0), vec4(c.xyz, 0.0), vec4(a.w, b.w, c.w, 1.0));
  }
`;

function dataTex(w: number, h: number) {
  const t = new THREE.DataTexture(new Float32Array(w * h * 4), w, h, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
}

class PartBatch {
  private list: Part[] = [];
  private bloods: BloodSlots[] = [];
  private seen: number[] = []; // 마지막으로 올린 핏자국 목록 판
  private built = 0;
  private scene: THREE.Scene | null = null;
  private meshes: THREE.Mesh[] = [];
  private tex = { value: null as THREE.DataTexture | null };
  private bloodTex = { value: null as THREE.DataTexture | null };

  /** 물건 하나를 올린다. geo에 정점 색이 있어야 한다(paint) */
  part(geo: THREE.BufferGeometry, o: PartOpts): THREE.Object3D {
    const node = new THREE.Object3D();
    this.list.push({ node, geo, on: false, idx: [], ...o });
    return node;
  }

  /** 장면 행렬이 정해진 직후, 그림자를 그리기 전에 매번 맞춘다 */
  attach(scene: THREE.Scene) {
    this.scene = scene;
    this.build();
    scene.onBeforeRender = () => this.sync();
  }

  private build() {
    const n = (this.built = this.list.length);
    for (const m of this.meshes) {
      this.scene!.remove(m);
      m.geometry.dispose();
    }
    this.tex.value?.dispose();
    this.bloodTex.value?.dispose();
    this.bloods = [...new Set(this.list.flatMap((p) => (p.blood ? [p.blood] : [])))];
    this.seen = this.bloods.map(() => -1);
    this.tex.value = dataTex(3, Math.max(1, n));
    this.bloodTex.value = dataTex(BLOOD_W, Math.max(1, this.bloods.length));

    const pos: number[] = [], nrm: number[] = [], col: number[] = [], inf: number[] = [], bp: number[] = [];
    const oPos: number[] = [], oNrm: number[] = [], oInf: number[] = [], oThick: number[] = [];
    const index = (g: THREE.BufferGeometry, base: number) => {
      const to: number[] = [];
      const k = g.index ? g.index.count : g.getAttribute('position').count;
      for (let j = 0; j < k; j++) to.push(base + (g.index ? g.index.getX(j) : j));
      return to;
    };
    this.list.forEach((p, i) => {
      const info = [i, p.blood ? this.bloods.indexOf(p.blood) : -1, +p.receive, +p.cast];
      const P = p.geo.getAttribute('position'), N = p.geo.getAttribute('normal'), C = p.geo.getAttribute('color');
      p.on = false;
      p.idx = [index(p.geo, pos.length / 3), index(outlineGeo(p.geo), oPos.length / 3)];
      const f = p.bloodOff;
      for (let j = 0; j < P.count; j++) {
        pos.push(P.getX(j), P.getY(j), P.getZ(j));
        nrm.push(N.getX(j), N.getY(j), N.getZ(j));
        col.push(C.getX(j), C.getY(j), C.getZ(j));
        inf.push(...info);
        bp.push(P.getX(j) + (f?.x ?? 0), P.getY(j) + (f?.y ?? 0), P.getZ(j) + (f?.z ?? 0));
      }
      const o = outlineGeo(p.geo);
      const OP = o.getAttribute('position'), ON = o.getAttribute('normal');
      for (let j = 0; j < OP.count; j++) {
        oPos.push(OP.getX(j), OP.getY(j), OP.getZ(j));
        oNrm.push(ON.getX(j), ON.getY(j), ON.getZ(j));
        oInf.push(...info);
        oThick.push(p.outline);
      }
    });
    const make = (which: number, a: Record<string, [number[], number]>) => {
      const g = new THREE.BufferGeometry();
      for (const k in a) g.setAttribute(k, new THREE.Float32BufferAttribute(a[k][0], a[k][1]));
      const ix = new THREE.BufferAttribute(new Uint32Array(this.list.reduce((c, p) => c + p.idx[which].length, 0)), 1);
      g.setIndex(ix.setUsage(THREE.DynamicDrawUsage));
      g.setDrawRange(0, 0);
      return g;
    };
    const body = new THREE.Mesh(make(0, { position: [pos, 3], normal: [nrm, 3], color: [col, 3], part: [inf, 4], bloodPos: [bp, 3] }), this.mat);
    body.customDepthMaterial = this.depth;
    body.castShadow = body.receiveShadow = true;
    const line = new THREE.Mesh(make(1, { position: [oPos, 3], normal: [oNrm, 3], part: [oInf, 4], thick: [oThick, 1] }), this.line);
    this.meshes = [body, line];
    for (const m of this.meshes) {
      m.frustumCulled = false;
      m.matrixAutoUpdate = false;
      this.scene!.add(m);
    }
  }

  private sync() {
    if (this.built !== this.list.length) this.build(); // 새로 올린 물건이 있으면(구역이 바뀔 때 등) 다시 합친다
    const t = this.tex.value!;
    const d = t.image.data as Float32Array;
    let changed = false;
    this.list.forEach((p, i) => {
      const on = this.shown(p.node);
      if (on !== p.on) {
        p.on = on;
        changed = true;
      }
      if (!on) return;
      const k = i * 12;
      const e = p.node.matrixWorld.elements;
      for (let c = 0; c < 3; c++) {
        d[k + c * 4] = e[c * 4];
        d[k + c * 4 + 1] = e[c * 4 + 1];
        d[k + c * 4 + 2] = e[c * 4 + 2];
        d[k + c * 4 + 3] = e[12 + c];
      }
    });
    t.needsUpdate = true;
    // 보이는 물건의 삼각형만 앞으로 모은다(나타나거나 사라질 때만)
    if (changed)
      this.meshes.forEach((m, w) => {
        const ix = m.geometry.index!;
        let n = 0;
        for (const p of this.list)
          if (p.on) {
            (ix.array as Uint32Array).set(p.idx[w], n);
            n += p.idx[w].length;
          }
        ix.needsUpdate = true;
        m.geometry.setDrawRange(0, n);
      });

    const b = this.bloodTex.value!;
    const bd = b.image.data as Float32Array;
    this.bloods.forEach((s, r) => {
      if (this.seen[r] === s.version) return;
      this.seen[r] = s.version;
      const at = r * BLOOD_W * 4;
      s.data.forEach((v, j) => v.toArray(bd, at + j * 4));
      bd[at + (BLOOD_W - 1) * 4] = s.count.value;
      b.needsUpdate = true;
    });
  }

  private shown(o: THREE.Object3D | null) {
    for (; o; o = o.parent) {
      if (!o.visible) return false;
      if (o === this.scene) return true;
    }
    return false; // 장면에 없음
  }

  private mat = (() => {
    const m = toonVertexMat().clone();
    m.onBeforeCompile = (sh) => {
      sh.uniforms.partTex = this.tex;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\n' + PART_GLSL + 'flat varying float vRecv;\n')
        .replace('#include <beginnormal_vertex>', 'mat4 pm = partMatrix();\nvec3 objectNormal = mat3(pm) * normal;')
        .replace('#include <begin_vertex>', 'vec3 transformed = (pm * vec4(position, 1.0)).xyz;\nvRecv = part.z;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nflat varying float vRecv;')
        // 그림자를 받는지는 물건마다 다르다
        .replace('void main() {', '#define receiveShadow (vRecv > 0.5)\nvoid main() {');
      patchBatchBlood(sh, this.bloodTex);
    };
    m.customProgramCacheKey = () => 'parts';
    return m;
  })();

  private depth = (() => {
    const m = new THREE.MeshDepthMaterial();
    m.onBeforeCompile = (sh) => {
      sh.uniforms.partTex = this.tex;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\n' + PART_GLSL)
        .replace('#include <begin_vertex>', 'vec3 transformed = part.w < 0.5 ? vec3(0.0) : (partMatrix() * vec4(position, 1.0)).xyz;');
    };
    m.customProgramCacheKey = () => 'parts-depth';
    return m;
  })();

  private line = regOutline(
    new THREE.ShaderMaterial({
      uniforms: { partTex: this.tex, color: { value: new THREE.Color(0x15151a) } },
      vertexShader:
        PART_GLSL +
        /* glsl */ `
        attribute float thick;
        void main() {
          mat4 pm = partMatrix();
          vec3 n = mat3(pm) * normal;
          if (dot(n, n) < 1e-12) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
          vec4 mv = viewMatrix * pm * vec4(position, 1.0);
          vec3 vn = normalize(mat3(viewMatrix) * n);
          mv.xyz += vn * thick * clamp(-mv.z * 0.3, 0.7, 3.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 color;
        void main() { gl_FragColor = vec4(color, 1.0); }
      `,
      side: THREE.BackSide,
    }),
  );
}

export const parts = new PartBatch();
