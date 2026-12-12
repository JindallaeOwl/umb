import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RingPool, rand } from '../core/pool';
import { outlineGeo, toonInstanced, toonVertexMat } from '../render/toon';

function canvasTexture(size: number, draw: (g: CanvasRenderingContext2D, s: number) => void) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  draw(g, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 빨간 손자국: 손바닥 + 손가락 4개 + 엄지
const handTex = canvasTexture(128, (g, s) => {
  g.fillStyle = '#e0303a';
  g.translate(s / 2, s / 2);
  g.beginPath();
  g.ellipse(0, 18, 26, 30, 0, 0, Math.PI * 2);
  g.fill();
  const fingers: [number, number, number][] = [
    [-21, -22, -0.18],
    [-7, -30, -0.05],
    [8, -29, 0.06],
    [21, -21, 0.2],
  ];
  for (const [x, y, r] of fingers) {
    g.save();
    g.translate(x, y);
    g.rotate(r);
    g.beginPath();
    g.roundRect(-6, -24, 12, 38, 6);
    g.fill();
    g.restore();
  }
  g.save();
  g.translate(-30, 22);
  g.rotate(-0.9);
  g.beginPath();
  g.roundRect(-6, -18, 12, 30, 6);
  g.fill();
  g.restore();
});

// ── 벽꿍 자국: 입체로 파인 자국 ─────────────────────────
// 가운데 어둡게 파인 바닥 + 둘레에 바깥으로 들려 튀어나온 깨진 돌 조각 링 + 안쪽에 꽂힌 파편.
// 손·상자와 같은 툰 명암과 검은 외곽선을 쓴다. 지름 1 기준으로 만들어 두고 크기·회전만 바꿔 인스턴스로 그린다(플레이 중 새로 만들지 않음).
// 정점색은 밝기(회색)만 담고, 실제 색은 맞은 면 색을 인스턴스 색으로 곱한다.
const DENT_VARIANTS = 4;
const DENT_MAX = 12; // 동시에 남는 자국 수(오래된 것부터 재사용)

function shade(geo: THREE.BufferGeometry, base: number) {
  // 위(+z)를 보는 면은 밝게, 옆면은 어둡게: 툰 명암과 별개로 파인 깊이감을 준다
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.computeVertexNormals();
  const n = g.getAttribute('normal');
  const col = new Float32Array(n.count * 3);
  for (let i = 0; i < n.count; i++) {
    const v = base * (0.62 + 0.38 * Math.max(0, n.getZ(i)));
    col.set([v, v, v], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

const CRACK_SHADE = 0.07;
function crack(parts: THREE.BufferGeometry[], x: number, y: number, a: number, len: number, w: number, depth: number) {
  const segs = 3 + Math.floor(Math.random() * 2);
  const pts: number[][] = [[x, y, w]];
  let side = Math.random() < 0.5 ? 1 : -1;
  let px = x;
  let py = y;
  for (let k = 0; k < segs; k++) {
    const dir = a + side * rand(0.28, 0.6);
    side = -side;
    const l = (len / segs) * rand(0.75, 1.25);
    px += Math.cos(dir) * l;
    py += Math.sin(dir) * l;
    const pw = w * (1 - (k + 1) / segs);
    pts.push([px, py, pw]);
    if (depth > 0 && k > 0 && k < segs - 1 && Math.random() < 0.55) crack(parts, px, py, dir - side * rand(0.5, 0.9), len * rand(0.3, 0.45), pw * 0.85, depth - 1);
  }
  // 꺾이는 점마다 앞뒤 마디 방향의 평균으로 폭을 벌린다(이음매가 벌어지지 않게)
  const pos: number[] = [];
  const side2 = (i: number) => {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[Math.min(pts.length - 1, i + 1)];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const l = Math.hypot(dx, dy) || 1;
    return [-dy / l, dx / l];
  };
  const z = 0.004;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay, aw] = pts[i];
    const [bx, by, bw] = pts[i + 1];
    const [nax, nay] = side2(i);
    const [nbx, nby] = side2(i + 1);
    const a1 = [ax + nax * aw, ay + nay * aw, z];
    const a2 = [ax - nax * aw, ay - nay * aw, z];
    const b1 = [bx + nbx * bw, by + nby * bw, z];
    const b2 = [bx - nbx * bw, by - nby * bw, z];
    pos.push(...a2, ...b2, ...b1, ...a2, ...b1, ...a1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const n = pos.length / 3;
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(n).fill([0, 0, 1]).flat(), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(n * 3).fill(CRACK_SHADE), 3));
  parts.push(g);
}

function dentGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  // 파인 바닥: 들쭉날쭉한 다각형, 어둡게
  const n = 11 + Math.floor(Math.random() * 4);
  const shape = new THREE.Shape();
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = 0.37 * rand(0.82, 1.08);
    if (i === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  parts.push(shade(new THREE.ShapeGeometry(shape).translate(0, 0, 0.006), 0.3));
  // 같은 모양을 조금 작게 아래로 비켜 밝게 덮는다 → 위쪽 안쪽에 그늘 띠가 남아 깊어 보인다(빛은 위에서)
  parts.push(shade(new THREE.ShapeGeometry(shape).scale(0.86, 0.86, 1).translate(0, -0.035, 0.01), 0.46));
  // 둘레: 바깥으로 들린 돌 조각 (안쪽 모서리가 들리고 바깥은 벽면에 묻힌다)
  const chunks = 12 + Math.floor(Math.random() * 5);
  for (let i = 0; i < chunks; i++) {
    const a = (i / chunks) * Math.PI * 2 + rand(-0.12, 0.12);
    const w = rand(0.13, 0.22); // 둘레 방향 폭
    const l = rand(0.12, 0.2); // 반지름 방향 길이
    const h = rand(0.07, 0.12); // 두께
    const g = new THREE.BoxGeometry(l, w, h);
    g.rotateY(rand(0.5, 0.9)); // 안쪽(구덩이 쪽) 모서리가 들리게 기울임
    g.rotateZ(a + rand(-0.15, 0.15));
    const r = rand(0.4, 0.47);
    g.translate(Math.cos(a) * r, Math.sin(a) * r, h * 0.15);
    parts.push(shade(g, rand(0.92, 1.05)));
  }
  // 바깥에 흩어진 작은 돌 몇 개
  for (let i = 0; i < 5; i++) {
    const a = rand(0, Math.PI * 2);
    const sz = rand(0.04, 0.07);
    const g = new THREE.BoxGeometry(sz, sz * rand(0.7, 1.2), sz * 0.7);
    g.rotateX(rand(0, 3)).rotateY(rand(0, 3)).rotateZ(rand(0, 3));
    const r = rand(0.56, 0.7);
    g.translate(Math.cos(a) * r, Math.sin(a) * r, 0.01);
    parts.push(shade(g, 0.95));
  }
  // 파인 바닥에 떨어진 돌 조각
  for (let i = 0; i < 3; i++) {
    const a = rand(0, Math.PI * 2);
    const sz = rand(0.07, 0.1);
    const g = new THREE.BoxGeometry(sz, sz * rand(0.7, 1), sz * 0.6);
    g.rotateZ(rand(0, 3)).rotateX(rand(-0.4, 0.4));
    const r = rand(0.1, 0.24);
    g.translate(Math.cos(a) * r, Math.sin(a) * r - 0.05, 0.02);
    parts.push(shade(g, 0.62));
  }
  // 둘레에서 바깥으로 뻗는 금: 그림이 아니라 납작한 모양이라 가까이서도 선이 또렷하다.
  // 카툰식으로 지그재그로 각지게 꺾이며 끝으로 갈수록 가늘어져 뾰족하게 끝난다
  const arms = 6 + Math.floor(Math.random() * 3);
  for (let i = 0; i < arms; i++) {
    const a = (i / arms) * Math.PI * 2 + rand(-0.3, 0.3);
    const r0 = rand(0.44, 0.5);
    crack(parts, Math.cos(a) * r0, Math.sin(a) * r0, a, rand(0.4, 0.72), rand(0.03, 0.042), 1);
  }
  return mergeGeometries(parts.map((p) => {
    for (const k of Object.keys(p.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') p.deleteAttribute(k);
    return p;
  }))!;
}

const splatTex = canvasTexture(128, (g, s) => {
  g.fillStyle = '#c4232b';
  g.translate(s / 2, s / 2);
  g.beginPath();
  g.arc(0, 0, 26, 0, Math.PI * 2);
  g.fill();
  for (let i = 0; i < 7; i++) {
    const a = rand(0, Math.PI * 2);
    const d = rand(24, 46);
    g.beginPath();
    g.arc(Math.cos(a) * d, Math.sin(a) * d, rand(5, 11), 0, Math.PI * 2);
    g.fill();
  }
});

export function createHandprint(): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    map: handTex,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  m.renderOrder = 2;
  m.visible = false;
  return m;
}

// 좁은 면(기둥)이나 튀어나온 띠·받침 너머로 자국이 허공에 삐져나가지 않게,
// 자국마다 맞은 면의 범위(월드 좌표 상자)를 넘겨 그 밖의 픽셀은 버린다
const CLIP_VERT_HEAD = /* glsl */ `
  attribute vec3 clipMin;
  attribute vec3 clipMax;
  varying vec3 vClipW;
  varying vec3 vClipMin;
  varying vec3 vClipMax;
`;
const CLIP_VERT_BODY = /* glsl */ `
  vClipW = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;
  vClipMin = clipMin;
  vClipMax = clipMax;
`;
const CLIP_FRAG_HEAD = /* glsl */ `
  varying vec3 vClipW;
  varying vec3 vClipMin;
  varying vec3 vClipMax;
`;
const CLIP_FRAG_BODY = /* glsl */ `
  if (any(lessThan(vClipW, vClipMin)) || any(greaterThan(vClipW, vClipMax))) discard;
`;

function clippedToon(): THREE.MeshToonMaterial {
  const m = toonVertexMat().clone();
  // 파인 바닥·금이 면과 거의 같은 높이라 비스듬히 볼 때 깊이 다툼이 나지 않게 앞으로 당겨 그린다
  m.polygonOffset = true;
  m.polygonOffsetFactor = -2;
  m.polygonOffsetUnits = -4;
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = CLIP_VERT_HEAD + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n' + CLIP_VERT_BODY);
    sh.fragmentShader = CLIP_FRAG_HEAD + sh.fragmentShader.replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n' + CLIP_FRAG_BODY);
  };
  m.customProgramCacheKey = () => 'dent-clip';
  return m;
}

function clippedOutline(thickness: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { thickness: { value: thickness }, color: { value: new THREE.Color(0x15151a) } },
    vertexShader: /* glsl */ `
      uniform float thickness;
      ${CLIP_VERT_HEAD}
      void main() {
        vec4 p = instanceMatrix * vec4(position, 1.0);
        vec3 n = mat3(instanceMatrix) * normal;
        vec4 mv = modelViewMatrix * p;
        vec3 vn = normalize(normalMatrix * n);
        mv.xyz += vn * thickness * clamp(-mv.z * 0.3, 0.7, 3.0);
        gl_Position = projectionMatrix * mv;
        ${CLIP_VERT_BODY}
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      ${CLIP_FRAG_HEAD}
      void main() {
        ${CLIP_FRAG_BODY}
        gl_FragColor = vec4(color, 1.0);
      }
    `,
    side: THREE.BackSide,
  });
}

const BIG = 1e4;

interface Dent {
  mesh: THREE.InstancedMesh; // 모양 변형별 인스턴스 메시
  clipMin: THREE.InstancedBufferAttribute;
  clipMax: THREE.InstancedBufferAttribute;
  index: number;
  pos: THREE.Vector3;
  normal: THREE.Vector3;
  radius: number;
  alive: boolean;
}

export class Decals {
  private splats: RingPool<THREE.Mesh>;
  private dents: Dent[] = [];
  private nextDent = 0;
  private dentMeshes: THREE.InstancedMesh[] = [];
  private n = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private q2 = new THREE.Quaternion();
  private sc = new THREE.Vector3();
  private m = new THREE.Matrix4();
  private v = new THREE.Vector3();
  private c = new THREE.Color();
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(scene: THREE.Scene) {
    const splatMat = new THREE.MeshBasicMaterial({ map: splatTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
    const plane = new THREE.PlaneGeometry(1, 1);
    const make = (mat: THREE.Material) => () => {
      const m = new THREE.Mesh(plane, mat);
      m.visible = false;
      m.renderOrder = 1;
      scene.add(m);
      return m;
    };
    this.splats = new RingPool(48, make(splatMat));

    // 자국: 모양 변형 4가지 × 인스턴스 (금도 같은 모양에 들어 있다)
    const per = DENT_MAX / DENT_VARIANTS;
    const dentMat = clippedToon();
    const outMat = clippedOutline(0.02);
    const clips: [THREE.InstancedBufferAttribute, THREE.InstancedBufferAttribute][] = [];
    for (let v = 0; v < DENT_VARIANTS; v++) {
      const geo = dentGeometry();
      const lo = new THREE.InstancedBufferAttribute(new Float32Array(per * 3).fill(-BIG), 3);
      const hi = new THREE.InstancedBufferAttribute(new Float32Array(per * 3).fill(BIG), 3);
      geo.setAttribute('clipMin', lo);
      geo.setAttribute('clipMax', hi);
      const im = toonInstanced(geo, dentMat, per, { outline: false, cast: false });
      const og = outlineGeo(geo);
      og.setAttribute('clipMin', lo);
      og.setAttribute('clipMax', hi);
      const o = new THREE.InstancedMesh(og, outMat, per);
      o.instanceMatrix = im.instanceMatrix;
      o.frustumCulled = false;
      im.add(o);
      for (let i = 0; i < per; i++) {
        im.setMatrixAt(i, this.zero);
        im.setColorAt(i, this.c.set(0xffffff));
      }
      im.visible = false;
      scene.add(im);
      this.dentMeshes.push(im);
      clips.push([lo, hi]);
    }
    for (let i = 0; i < DENT_MAX; i++) {
      const v = i % DENT_VARIANTS;
      this.dents.push({
        mesh: this.dentMeshes[v],
        clipMin: clips[v][0],
        clipMax: clips[v][1],
        index: Math.floor(i / DENT_VARIANTS),
        pos: new THREE.Vector3(),
        normal: new THREE.Vector3(),
        radius: 0,
        alive: false,
      });
    }
  }

  // 입체로 파인 자국. point = 맞은 면 위의 점, diameter = 지름(m), color = 맞은 면 색,
  // clipMin/Max = 맞은 면 범위(월드 상자). 그 밖으로 나간 부분은 그리지 않는다
  dent(point: THREE.Vector3, normal: THREE.Vector3, diameter: number, color: number, clipMin?: THREE.Vector3, clipMax?: THREE.Vector3) {
    this.n.copy(normal).normalize();
    // 비스듬히 꽂혀 벽을 긁고 지나가면 충돌이 여러 번 나서 자국이 겹겹이 쌓인다(겹친 바닥이 깜빡이며 시커멓게 보임).
    // 같은 면에 크게 겹치는 자국이 있으면 더 큰 쪽 하나만 남긴다
    const r = diameter / 2;
    for (const o of this.dents) {
      if (!o.alive || o.normal.dot(this.n) < 0.9) continue;
      if (o.pos.distanceTo(point) > (o.radius + r) * 0.95) continue;
      if (r <= o.radius * 1.1) return;
      this.kill(o);
    }
    const d = this.dents[this.nextDent];
    this.nextDent = (this.nextDent + 1) % DENT_MAX;
    d.normal.copy(this.n);
    this.q.setFromUnitVectors(this.v.set(0, 0, 1), this.n);
    this.q.multiply(this.q2.setFromAxisAngle(this.v, rand(0, Math.PI * 2)));
    d.pos.copy(point).addScaledVector(this.n, 0.002);
    d.radius = diameter / 2;
    d.alive = true;
    this.m.compose(d.pos, this.q, this.sc.setScalar(diameter));
    d.mesh.setMatrixAt(d.index, this.m);
    d.mesh.setColorAt(d.index, this.c.set(color));
    if (clipMin && clipMax) {
      d.clipMin.setXYZ(d.index, clipMin.x, clipMin.y, clipMin.z);
      d.clipMax.setXYZ(d.index, clipMax.x, clipMax.y, clipMax.z);
    } else {
      d.clipMin.setXYZ(d.index, -BIG, -BIG, -BIG);
      d.clipMax.setXYZ(d.index, BIG, BIG, BIG);
    }
    d.clipMin.needsUpdate = d.clipMax.needsUpdate = true;
    d.mesh.instanceMatrix.needsUpdate = true;
    if (d.mesh.instanceColor) d.mesh.instanceColor.needsUpdate = true;
    d.mesh.visible = true;
  }

  private kill(d: Dent) {
    d.alive = false;
    d.mesh.setMatrixAt(d.index, this.zero);
    d.mesh.instanceMatrix.needsUpdate = true;
  }

  // 벽 패널이 부서지면 그 패널에 걸친 자국을 지운다(구멍 위에 허공에 뜨지 않게)
  hideCracksIn(center: THREE.Vector3, half: number) {
    for (const d of this.dents) {
      if (!d.alive) continue;
      const r = half + d.radius * 0.6;
      const p = d.pos;
      if (Math.abs(p.x - center.x) < r && Math.abs(p.y - center.y) < r && Math.abs(p.z - center.z) < r) this.kill(d);
    }
  }

  splat(point: THREE.Vector3, size: number) {
    const m = this.splats.take();
    m.position.set(point.x, 0.006 + Math.random() * 0.002, point.z);
    m.rotation.set(-Math.PI / 2, 0, rand(0, Math.PI * 2));
    m.scale.setScalar(size);
    m.visible = true;
  }

  clear() {
    for (const d of this.dents) if (d.alive) this.kill(d);
    this.splats.forEach((m) => (m.visible = false));
  }
}
