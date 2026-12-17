import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rand } from '../core/pool';
import { toonInstanced } from '../render/toon';
import shockUrl from '../assets/face/sun_shock.png?url';
import poutUrl from '../assets/face/sun_pout.png?url';
import grinUrl from '../assets/face/sun_grin.png?url';

// 하늘의 카툰 태양(3D 툰): 계단 명암 구(외곽선 없음, 사용자 지시), 표면에 붙인 얼굴(표정 여러 가지), 천천히 시계방향으로 도는 입체 빛줄기
// 평소엔 맨얼굴, 가끔 선글라스(윗선 곧고 아래 둥근 새까만 렌즈)가 뿅 나타나 내려와 꼈다가 다시 올려 사라진다
// 태양·구름은 실제 3D 물체: 하늘의 정해진 자리에 떠 있어 걸어 다니면 보이는 자리가 달라진다(안개 안 받음)
// 태양은 얼굴만 천천히 플레이어 쪽으로 돌린다. 구름은 머리 위까지 퍼져 바람 따라 계속 흐른다

export const SUN_DIR = new THREE.Vector3(0.46, 0.6, -0.68).normalize(); // 방 가운데서 본 태양 방향(햇빛도 여기서 온다)
export const DIST = 90; // 방 가운데에서 태양까지
export const R = 5.2; // 태양 구 반지름(m)

const INK = new THREE.Color(0x17171c);
const UP = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();
const _q2 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const WHITE = new THREE.Color(0xffffff);

// 태양은 햇빛을 등지고 보이므로 장면 조명 대신, 보는 쪽 왼쪽 위에서 오는 고정 빛으로 계단 명암(3단)
// world=true면 월드 공간 햇빛(SUN_DIR) 기준(구름), 아니면 보는 쪽 왼쪽 위 고정 빛(태양 자신)
const HOLES = 4; // 구름 구멍 최대 개수(무늬마다)
function sunToon(lit: number, mid: number, dark: number, world = false, cut: [number, number] = [0.25, -0.35], light?: THREE.Vector3, holes = false) {
  const defines: Record<string, string> = {};
  if (world) defines.WORLD_LIGHT = '';
  if (holes) defines.HOLES = String(HOLES);
  return new THREE.ShaderMaterial({
    // 구멍이 있으면 안쪽 면도 그린다(구멍 너머로 보이는 안쪽 벽 = 터널)
    side: holes ? THREE.DoubleSide : THREE.FrontSide,
    alphaToCoverage: holes, // 구멍 가장자리를 MSAA로 부드럽게(잘라낸 경계가 계단처럼 날카로웠음)
    uniforms: {
      uHoleO: { value: Array.from({ length: HOLES }, () => new THREE.Vector4(0, 0, 0, 0)) },
      uHoleD: { value: Array.from({ length: HOLES }, () => new THREE.Vector4(0, 0, 1, -1)) },
      uTime: { value: 0 },
      uLit: { value: new THREE.Color(lit) },
      uMid: { value: new THREE.Color(mid) },
      uDark: { value: new THREE.Color(dark) },
      uL: { value: light ?? (world ? SUN_DIR.clone() : new THREE.Vector3(-0.55, 0.6, 0.6).normalize()) },
      uCut: { value: new THREE.Vector2(...cut) },
    },
    defines,
    vertexShader: /* glsl */ `
      varying vec3 vN;
      #ifdef HOLES
        varying vec3 vLocal;
        flat varying float vInst;
      #endif
      void main() {
        #ifdef HOLES
          vLocal = position;
          vInst = float(gl_InstanceID);
        #endif
        vec4 p = vec4(position, 1.0);
        vec3 n = normal;
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
          n = mat3(instanceMatrix) * n;
        #endif
        #ifdef WORLD_LIGHT
          vN = normalize(mat3(modelMatrix) * n);
        #else
          vN = normalize(normalMatrix * n);
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * p;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uLit, uMid, uDark, uL;
      uniform vec2 uCut;
      varying vec3 vN;
      #ifdef HOLES
        // 구멍: 구름 자체 좌표의 직선(xyz 한 점·w 반지름 / xyz 방향·w 인스턴스 번호, -1이면 없음) 둘레 원기둥을 잘라낸다
        uniform float uTime;
        // 값 노이즈(연기처럼 들쭉날쭉한 구멍 가장자리용)
        float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float vnoise(vec3 p) {
          vec3 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
                     mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
        }
        uniform vec4 uHoleO[HOLES];
        uniform vec4 uHoleD[HOLES];
        varying vec3 vLocal;
        flat varying float vInst;
      #endif
      void main() {
        float d = dot(normalize(vN), uL);
        vec3 c = d > uCut.x ? uLit : d > uCut.y ? uMid : uDark;
        float alpha = 1.0;
        #ifdef HOLES
          float rim = 0.0;
          for (int i = 0; i < HOLES; i++) {
            if (uHoleO[i].w <= 0.0 || abs(uHoleD[i].w - vInst) > 0.5) continue;
            vec3 dir = uHoleD[i].xyz;
            vec3 q = vLocal - uHoleO[i].xyz;
            // 구멍 둘레 각도: 축에 수직인 고정 두 축 기준
            vec3 u = normalize(cross(dir, abs(dir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
            vec3 w = cross(dir, u);
            float ang = atan(dot(q, w), dot(q, u));
            float r0 = uHoleO[i].w;
            float dd = length(cross(q, dir));
            // 연기처럼: 둘레(원 위 좌표라 이음매 없음)·깊이를 따라 노이즈 두 겹으로 가장자리를 들쭉날쭉, 천천히 일렁임
            // (매끈한 원·규칙적인 물결은 도형처럼 보였음)
            vec3 np = vec3(cos(ang) * 1.6, sin(ang) * 1.6, dot(q, dir) / r0 * 0.6) + vec3(float(i) * 7.3, 0.0, uTime * 0.35);
            float n = vnoise(np) * 0.65 + vnoise(np * 2.3 + 11.0) * 0.35;
            float r = r0 * (0.8 + 0.42 * n);
            // 경계를 넓게 녹여 흩어지듯(MSAA 알파 커버리지로 점점이 옅어짐)
            float soft = r0 * 0.18 + fwidth(dd);
            alpha = min(alpha, smoothstep(r - soft, r + soft, dd));
            // 테두리는 구멍에서 멀어질수록 서서히 원래 색으로
            rim = max(rim, 1.0 - smoothstep(r, r * 1.5, dd));
          }
          if (alpha < 0.01) discard;
          if (!gl_FrontFacing) {
            // 구멍 너머 안쪽 벽: 뒤집은 법선으로 같은 툰 명암, 조금 더 그늘지게
            float db = dot(-normalize(vN), uL);
            c = mix(db > uCut.x ? uLit : db > uCut.y ? uMid : uDark, uDark, 0.35);
          } else c = mix(c, uLit, rim * 0.35); // 가장자리는 하얗게 피어오른 연기처럼
        #endif
        gl_FragColor = vec4(c, alpha);
        #include <colorspace_fragment>
      }
    `,
  });
}

// 태양 구: 3단 툰(보는 쪽 왼쪽 위 고정 빛) + 맞았을 때 딱 한 번 물방울 리플
// - 평소엔 잔잔(계속 일렁이는 건 사용자가 원하지 않음)
// - 맞으면: 물웅덩이에 물방울 하나 떨어진 것처럼 맞은 자리가 퐁 들어갔다 튕기고,
//   고리 2~3겹 한 묶음이 표면 전체를 타고 퍼지며 잦아듦
// 색은 따로 칠하지 않고(밝은 띠·열점은 AI 티가 난다고 해서 뺌) 출렁인 표면 기울기로 법선을 기울여 태양 자기 3단 명암으로만 보이게
// 얼굴 층이 표면에 붙어 있어서 표면은 안쪽으로만 출렁인다(바깥으로 부풀면 얼굴을 덮음)
// 물방울 리플: 고리 2~3겹 한 묶음(앞머리 둘레에만)이 초속 6m로 표면을 타고 퍼지며 잦아듦
// 반환: 표면이 안쪽으로 들어간 깊이(m). slope: 맞은 자리에서 멀어지는 쪽으로의 기울기(d깊이/d거리)
const RIPPLE_GLSL = /* glsl */ `
  float ripple(vec3 dir, out float slope) {
    float d = acos(clamp(dot(dir, uHit), -1.0, 1.0)) * uR; // 맞은 자리에서 표면 거리(m)
    float x = d - uHitT * 6.0; // 앞머리 기준
    float env = exp(-x * x * 0.9) * exp(-uHitT * 0.9); // 한 묶음, 갈수록 잦아듦
    float c = 0.5 + 0.5 * cos(x * 3.6);
    float r = c * env;
    float dr = (-1.8 * sin(x * 3.6) - 1.8 * x * c) * env;
    float a = exp(-uHitT * 3.0) * (0.55 + 0.45 * cos(uHitT * 14.0)); // 맞은 자리가 퐁 들어갔다 튕김
    float dent = exp(-d * d * 0.5) * a;
    slope = 0.45 * dr - 1.2 * d * dent;
    return r * 0.45 + dent * 1.2;
  }
`;
function sunBallMat(lit: number, mid: number, dark: number) {
  const inc = (src: string) => src.replace('#include <sun_ripple>', RIPPLE_GLSL);
  return new THREE.ShaderMaterial({
    uniforms: {
      uLit: { value: new THREE.Color(lit) },
      uMid: { value: new THREE.Color(mid) },
      uDark: { value: new THREE.Color(dark) },
      uL: { value: new THREE.Vector3(-0.55, 0.6, 0.6).normalize() },
      uHit: { value: new THREE.Vector3(0, 0, 1) }, // 맞은 자리(태양 자체 좌표, 단위)
      uHitT: { value: 99 }, // 맞은 뒤 지난 시간
      uR: { value: R },
    },
    vertexShader: inc(/* glsl */ `
      uniform vec3 uHit;
      uniform float uHitT, uR;
      varying vec3 vN;
      #include <sun_ripple>
      void main() {
        vec3 dir = normalize(position);
        float slope;
        float depth = ripple(dir, slope);
        vec3 p = position - dir * depth;
        // 법선 기울이기: 맞은 자리에서 멀어지는 접선 방향 g로, 깊이가 늘어나는 쪽이 오르막(조금 과장해 명암 단이 생기게)
        vec3 g = dir * dot(dir, uHit) - uHit;
        float glen = length(g);
        vec3 n = dir;
        if (glen > 1e-4) n = normalize(dir + (g / glen) * slope * 1.6);
        vN = normalize(normalMatrix * n);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`),
    fragmentShader: inc(/* glsl */ `
      uniform vec3 uLit, uMid, uDark, uL;
      varying vec3 vN;
      void main() {
        float d = dot(normalize(vN), uL);
        vec3 c = d > 0.25 ? uLit : d > -0.35 ? uMid : uDark;
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`),
  });
}

// 구 표면에 붙이는 선·면(얼굴 Patch와 같은 방식): (u, v)는 정면 접평면 좌표(반지름 1 기준)
class OnSphere {
  pos: number[] = [];
  col: number[] = [];
  constructor(private r: number) {}
  private tri(a: number[], b: number[], c: number[], col: THREE.Color, lift: number) {
    for (const p of [a, b, c]) {
      const v = new THREE.Vector3(p[0], p[1], 1).normalize().multiplyScalar(this.r * (1 + lift));
      this.pos.push(v.x, v.y, v.z);
      this.col.push(col.r, col.g, col.b);
    }
  }
  ellipse(cx: number, cy: number, rx: number, ry: number, c: THREE.Color, lift = 0.006, seg = 28) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      this.tri([cx, cy], [cx + Math.cos(a0) * rx, cy + Math.sin(a0) * ry], [cx + Math.cos(a1) * rx, cy + Math.sin(a1) * ry], c, lift);
    }
  }
  poly(pts: [number, number][], c: THREE.Color, lift = 0.006) {
    let cx = 0, cy = 0;
    for (const p of pts) ((cx += p[0]), (cy += p[1]));
    cx /= pts.length;
    cy /= pts.length;
    for (let i = 0; i < pts.length; i++) this.tri([cx, cy], pts[i], pts[(i + 1) % pts.length], c, lift);
  }
  // 위·아래 선(왼→오른쪽 같은 개수) 사이를 채움
  band(top: [number, number][], bot: [number, number][], c: THREE.Color, lift = 0.006) {
    for (let i = 0; i < top.length - 1; i++) {
      this.tri(top[i], bot[i], top[i + 1], c, lift);
      this.tri(bot[i], bot[i + 1], top[i + 1], c, lift);
    }
  }
  // taper(t): 선을 따라 0~1 위치에서 굵기 배율(붓선)
  stroke(pts: [number, number][], w: number, c: THREE.Color, lift = 0.006, taper?: (t: number) => number) {
    const fine: [number, number][] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.03));
      for (let k = 0; k < n; k++) fine.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
    fine.push(pts[pts.length - 1]);
    const tw = (i: number) => (w / 2) * (taper ? taper(i / (fine.length - 1)) : 1);
    // 점마다 앞뒤 방향의 평균으로 옆을 잡아 이음매가 벌어지지 않게(붓선 굵기도 점마다)
    const side = fine.map((_, i) => {
      const [ax, ay] = fine[Math.max(0, i - 1)], [bx, by] = fine[Math.min(fine.length - 1, i + 1)];
      const l = Math.hypot(bx - ax, by - ay) || 1, h = tw(i);
      return [(-(by - ay) / l) * h, ((bx - ax) / l) * h];
    });
    for (let i = 0; i < fine.length - 1; i++) {
      const [ax, ay] = fine[i], [bx, by] = fine[i + 1];
      const [anx, any] = side[i], [bnx, bny] = side[i + 1];
      this.tri([ax + anx, ay + any], [ax - anx, ay - any], [bx + bnx, by + bny], c, lift);
      this.tri([ax - anx, ay - any], [bx - bnx, by - bny], [bx + bnx, by + bny], c, lift);
    }
    const h0 = tw(0), h1 = tw(fine.length - 1);
    if (h0 > 0.004) this.ellipse(fine[0][0], fine[0][1], h0, h0, c, lift, 10);
    if (h1 > 0.004) this.ellipse(fine[fine.length - 1][0], fine[fine.length - 1][1], h1, h1, c, lift, 10);
  }
  mesh() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    // 겹친 층(테두리·흰자·눈동자·눈꺼풀)은 깊이 대신 그리는 순서로 덮는다: 75m 밖에선 층 간격(수 cm)이 깊이 정밀도에 걸려 아래층이 비쳤음
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide, depthWrite: false }));
    m.renderOrder = 1;
    m.frustumCulled = false;
    return m;
  }
}

// 선글라스 렌즈 하나: 윗선은 곧고(바깥 끝이 살짝 올라감) 아래는 둥글게. 왼쪽은 좌우를 뒤집고 점 순서도 뒤집어 감기는 방향을 맞춘다
function lensShape(side: number) {
  const pts: THREE.Vector2[] = [];
  const top0 = new THREE.Vector2(0.05, 0.16), top1 = new THREE.Vector2(0.6, 0.18);
  pts.push(top0, top1);
  // 바깥 위 → 아래로 둥글게 → 안쪽 위
  const curve = new THREE.CubicBezierCurve(top1, new THREE.Vector2(0.7, 0.02), new THREE.Vector2(0.62, -0.25), new THREE.Vector2(0.34, -0.25));
  const curve2 = new THREE.CubicBezierCurve(new THREE.Vector2(0.34, -0.25), new THREE.Vector2(0.08, -0.25), new THREE.Vector2(0.0, -0.02), top0);
  pts.push(...curve.getPoints(14).slice(1), ...curve2.getPoints(12).slice(1, -1));
  // 위 점들은 시계 방향 → 반시계로 뒤집어 앞면이 앞을 보게
  let out = pts.reverse();
  if (side < 0) out = out.map((p) => new THREE.Vector2(-p.x, p.y)).reverse();
  return new THREE.Shape(out);
}

// ── 얼굴 ──────────────────────────────
// 기본: 굵은 검은 테두리의 크고 동그란 흰 눈 + 바깥쪽으로 살짝 쏠린 까만 눈동자 + 작은 미소(사용자 그림)
const EX = 0.33, EY = 0.12, ERX = 0.2, ERY = 0.175, RIM = 0.035;
const MOUTH_IN = new THREE.Color(0x5a1a1f);
type Expr = 'base' | 'blink' | 'surprise' | 'sleepy' | 'look' | 'cool' | 'grin' | 'pout' | 'shock' | 'hurt';
/** 일시정지 메뉴에서 짓는 표정 */
export type SunFace = Expr;
const ALL: Expr[] = ['base', 'blink', 'surprise', 'sleepy', 'look', 'cool', 'grin', 'pout', 'shock', 'hurt'];
const FUN: Expr[] = ['sleepy', 'look', 'grin', 'pout', 'shock'];

function arcPts(cx: number, cy: number, w: number, h: number, n = 20): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const u = -0.5 + i / n;
    out.push([cx + u * w, cy + h * (1 - (2 * u) ** 2)]);
  }
  return out;
}
function eyeOpen(o: OnSphere, cx: number, cy: number, grow = 0) {
  o.ellipse(cx, cy, ERX + grow + RIM, ERY + grow + RIM, INK, 0.008, 36);
  o.ellipse(cx, cy, ERX + grow, ERY + grow, WHITE, 0.01, 36);
}
function pupil(o: OnSphere, cx: number, cy: number, sx: number, r = 0.058, dx = 0.045, dy = 0.01) {
  o.ellipse(cx + sx * dx, cy + dy, r, r, INK, 0.012, 18);
}
const smile = (o: OnSphere) => o.stroke(arcPts(0, -0.1, 0.15, -0.045), 0.03, INK, 0.012);

// 사용자가 준 그림을 그대로(누끼): 밝은 바탕은 셰이더에서 버리고 선·색만 구 표면에 붙인다(사각 판을 구면에 맞춰 휨)
// crop: 쓸 부분(px), mask: 이 타원(px: 중심 x, y, 반지름 x, y) 밖은 버림(그림 속 머리 윤곽선 지우기), (cx, cy): 얼굴 좌표 (0, vy)에 올 그림 점(px), k: 1px당 얼굴 좌표. ink면 남은 부분을 전부 잉크색으로
interface ImgFace { url: string; w: number; h: number; crop: [number, number, number, number]; cx: number; cy: number; vy: number; k: number; ink: boolean; mask?: [number, number, number, number] }
function imageFace(o: ImgFace): THREE.Mesh {
  const [x0, y0, x1, y1] = o.crop;
  const g = new THREE.PlaneGeometry(1, 1, 32, 32);
  const p = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < p.count; i++) {
    const px = x0 + (p.getX(i) + 0.5) * (x1 - x0), py = y0 + (0.5 - p.getY(i)) * (y1 - y0);
    const v = new THREE.Vector3((px - o.cx) * o.k, o.vy - (py - o.cy) * o.k, 1).normalize().multiplyScalar(R * 1.012);
    p.setXYZ(i, v.x, v.y, v.z);
    uv.setXY(i, px / o.w, 1 - py / o.h);
  }
  const tex = new THREE.TextureLoader().load(o.url);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      map: { value: tex },
      ink: { value: INK.clone() },
      uMask: { value: o.mask ? new THREE.Vector4(o.mask[0] / o.w, 1 - o.mask[1] / o.h, o.mask[2] / o.w, o.mask[3] / o.h) : new THREE.Vector4(0.5, 0.5, 9, 9) },
    },
    defines: o.ink ? { INK_ONLY: '' } : {},
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      uniform vec3 ink;
      uniform vec4 uMask;
      varying vec2 vUv;
      void main() {
        vec2 q = (vUv - uMask.xy) / uMask.zw;
        if (dot(q, q) > 1.0) discard;
        vec3 c = texture2D(map, vUv).rgb;
        #ifdef INK_ONLY
          // 회색 바탕 그림: 어두운 선만
          float a = 1.0 - smoothstep(0.08, 0.22, c.g);
          vec3 col = ink;
        #else
          // 흰 바탕 그림: 흰색에 가까운 곳만 버리고 선·볼터치 색은 그대로
          float a = 1.0 - smoothstep(0.72, 0.9, min(c.r, min(c.g, c.b)));
          vec3 col = c;
        #endif
        if (a < 0.01) discard;
        gl_FragColor = vec4(col, a);
        #include <colorspace_fragment>
      }
    `,
  });
  const m = new THREE.Mesh(g, mat);
  m.renderOrder = 1;
  m.frustumCulled = false;
  return m;
}

function buildExpr(e: Expr): THREE.Mesh {
  if (e === 'shock') return imageFace({ url: shockUrl, w: 480, h: 494, crop: [0, 0, 480, 494], cx: 240, cy: 110, vy: 0.14, k: 1.25 / 494, ink: true });
  if (e === 'grin') return imageFace({ url: grinUrl, w: 335, h: 237, crop: [16, 24, 306, 224], cx: 165, cy: 68, vy: 0.15, k: 0.62 / 180, ink: false, mask: [165, 120, 175, 120] });
  if (e === 'pout') return imageFace({ url: poutUrl, w: 282, h: 212, crop: [0, 42, 266, 212], cx: 147, cy: 125, vy: 0.12, k: 0.6 / 118, ink: false });
  const o = new OnSphere(R);
  switch (e) {
    case 'base':
    case 'look':
      for (const sx of [-1, 1]) eyeOpen(o, sx * EX, EY);
      smile(o);
      break;
    case 'blink':
      for (const sx of [-1, 1]) o.stroke(arcPts(sx * EX, EY - 0.02, 0.34, -0.06), 0.035, INK, 0.012);
      smile(o);
      break;
    case 'surprise':
      // 인형이 세게 날아가면: 놀라 동그래진 눈 + 작은 O 입(눈동자는 따로, 날아가는 쪽을 쫓음)
      for (const sx of [-1, 1]) eyeOpen(o, sx * EX, EY + 0.01, 0.02);
      o.ellipse(0, -0.16, 0.05, 0.065, INK, 0.01, 22);
      o.ellipse(0, -0.163, 0.03, 0.043, MOUTH_IN, 0.012, 18);
      break;
    case 'hurt': {
      // 필살로 날아온 인형에 맞음: 질끈 감은 > < 눈 + 크게 벌린 입
      for (const sx of [-1, 1]) {
        const x = sx * EX;
        o.stroke([[x + sx * 0.15, EY + 0.13], [x - sx * 0.1, EY], [x + sx * 0.15, EY - 0.13]], 0.06, INK, 0.012); // 꼭짓점이 코 쪽(> <)
      }
      o.ellipse(0, -0.18, 0.11, 0.085, INK, 0.01, 26);
      o.ellipse(0, -0.183, 0.075, 0.055, MOUTH_IN, 0.012, 22);
      break;
    }
    case 'sleepy':
      // 눈꺼풀이 위 절반을 덮은 졸린 눈 + 납작한 입
      for (const sx of [-1, 1]) {
        // 눈꺼풀을 덧칠하지 않고 아래 절반만 그린다(노란 눈꺼풀은 태양 그늘 위에서 밝게 떠 보였음)
        const half = (rx: number, ry: number, c: THREE.Color, lift: number) => {
          const pts: [number, number][] = [];
          for (let i = 0; i <= 20; i++) {
            const a = Math.PI * (1 + i / 20);
            pts.push([sx * EX + Math.cos(a) * rx, EY - 0.01 + Math.sin(a) * ry]);
          }
          for (let i = 1; i < 12; i++) pts.push([sx * EX + rx * (1 - i / 6), EY - 0.01]); // 윗변도 잘게 나눠야 구면을 따라 휜다
          o.poly(pts, c, lift);
        };
        half(ERX + RIM, ERY + RIM, INK, 0.008);
        half(ERX, ERY, WHITE, 0.01);
        pupil(o, sx * EX, EY - 0.075, sx, 0.055, 0.02, 0);
        o.stroke([[sx * EX - ERX - RIM, EY - 0.01], [sx * EX + ERX + RIM, EY - 0.01]], 0.035, INK, 0.016);
      }
      o.stroke([[-0.05, -0.12], [0.05, -0.12]], 0.028, INK, 0.012);
      break;
    case 'cool':
      // 선글라스 낄 때: 눈은 렌즈가 가리니 비죽 웃는 입만
      o.stroke([[-0.09, -0.11], [0.0, -0.13], [0.08, -0.11], [0.11, -0.08]], 0.032, INK, 0.012);
      break;
  }
  return o.mesh();
}

export class Sun {
  readonly group = new THREE.Group();
  private rays = new THREE.Group();
  private ballMat: THREE.ShaderMaterial;
  private hitDir = new THREE.Vector3(0, 0, 1); // 맞은 자리(월드 방향, 태양 중심 기준)
  private glasses = new THREE.Group();
  private faces = new Map<Expr, THREE.Mesh>();
  private pupils: THREE.Mesh;
  private pupilsSmall: THREE.Mesh;
  private alarmT = 0; // 놀람을 유지할 남은 시간
  private t = 0;
  // 선글라스: 평소엔 안 끼고, 가끔 뿅 나타나 내려와 꼈다가 다시 올려 뿅 사라진다
  private gState: 'none' | 'in' | 'on' | 'out' = 'none';
  private gT = 0;
  private nextOn = rand(25, 40);
  private onFor = 4;
  private expr: Expr = 'base';
  private exprT = 0;
  private nextFun = rand(9, 16);
  private funFor = 2;
  private gaze = new THREE.Vector2(); // 눈동자 돌림(라디안, x: 좌우, y: 위아래)
  private nextBlink = rand(2, 4);
  private blinkEnd = 0;

  constructor(scene: THREE.Scene) {
    // 구
    // 물결이 실루엣까지 보이게 촘촘히(삼각형 약 1.3만)
    this.ballMat = sunBallMat(0xffd83d, 0xffb726, 0xf39a1c);
    const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(R, 24), this.ballMat);
    this.group.add(ball);

    // 표정마다 메시 하나(표면에 붙임), 보일 것만 켠다
    for (const e of ALL) {
      const m = e === 'look' ? this.faces.get('base')! : buildExpr(e);
      if (e !== 'look') this.group.add(m);
      m.visible = e === 'base';
      this.faces.set(e, m);
    }
    // 눈동자는 따로(기본·두리번에서 구면을 따라 굴린다)
    const pp = new OnSphere(R);
    for (const sx of [-1, 1]) pupil(pp, sx * EX, EY, sx, 0.058, 0, 0); // 가운데: 정면(플레이어)을 똑바로 본다
    this.pupils = pp.mesh();
    this.pupils.renderOrder = 2; // 흰자 위에
    const ps = new OnSphere(R);
    for (const sx of [-1, 1]) pupil(ps, sx * EX, EY + 0.01, sx, 0.034, 0, 0);
    this.pupilsSmall = ps.mesh();
    this.pupilsSmall.renderOrder = 2;
    this.group.add(this.pupilsSmall);
    this.group.add(this.pupils);

    // 선글라스: 새까만 두께 있는 렌즈 2개 + 브리지, 렌즈마다 흰 반짝 줄·점
    const ext = { depth: 0.06, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 3, curveSegments: 16 };
    const lensGeo = mergeGeometries([
      new THREE.ExtrudeGeometry(lensShape(1), ext),
      new THREE.ExtrudeGeometry(lensShape(-1), ext),
      new THREE.BoxGeometry(0.16, 0.06, 0.06).translate(0, 0.14, 0.03),
    ].map((g) => g.toNonIndexed()));
    lensGeo.computeVertexNormals();
    lensGeo.translate(0, 0.12, 0).scale(R, R, R); // 눈 높이로
    const lens = new THREE.Mesh(lensGeo, sunToon(0x2b2b36, 0x0e0e12, 0x040405));
    this.glasses.add(lens);
    const gl = new OnSphere(1);
    const z = 0.115;
    const glint = (x0: number, y0: number, x1: number, y1: number, w: number) => {
      const nx = -(y1 - y0), ny = x1 - x0, l = Math.hypot(nx, ny);
      const hx = (nx / l) * w, hy = (ny / l) * w;
      gl.pos.push(x0 + hx, y0 + hy, z, x0 - hx, y0 - hy, z, x1 + hx, y1 + hy, z, x0 - hx, y0 - hy, z, x1 - hx, y1 - hy, z, x1 + hx, y1 + hy, z);
      for (let i = 0; i < 6; i++) gl.col.push(1, 1, 1);
    };
    const dot = (cx: number, cy: number, r: number) => {
      for (let i = 0; i < 12; i++) {
        const a0 = (i / 12) * Math.PI * 2, a1 = ((i + 1) / 12) * Math.PI * 2;
        gl.pos.push(cx, cy, z, cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, z, cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, z);
        for (let k = 0; k < 3; k++) gl.col.push(1, 1, 1);
      }
    };
    for (const sx of [-1, 1]) {
      glint(sx * 0.17, 0.05, sx * 0.3, 0.13, 0.02);
      dot(sx * 0.14, -0.04, 0.025);
      glint(sx * 0.46, -0.13, sx * 0.53, -0.06, 0.012);
    }
    const glintMesh = gl.mesh();
    glintMesh.geometry.translate(0, 0.12, 0).scale(R, R, R);
    this.glasses.add(glintMesh);
    this.glasses.visible = false;
    this.group.add(this.glasses);

    // 빛줄기: 끝이 둥근 입체 뿔 10개(길이 번갈아), 판에 누워 바깥을 향한다
    const rg: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const len = (i % 2 ? 0.42 : 0.58) * R;
      const g = new THREE.CapsuleGeometry(0.11 * R, len, 4, 10);
      // 바깥으로 갈수록 가늘게
      const p = g.getAttribute('position');
      for (let k = 0; k < p.count; k++) {
        const y = p.getY(k) / (len / 2 + 0.11 * R); // -1(안쪽)~1(바깥)
        const sc = 1 - 0.45 * Math.max(0, (y + 1) / 2);
        p.setX(k, p.getX(k) * sc);
        p.setZ(k, p.getZ(k) * sc * 0.7);
      }
      g.computeVertexNormals();
      g.translate(0, R * 1.3 + len / 2, 0).rotateZ(a - Math.PI / 2);
      rg.push(g);
    }
    const rayMesh = new THREE.Mesh(mergeGeometries(rg), sunToon(0xffd23a, 0xffaa1f, 0xf08a12));
    this.rays.add(rayMesh);
    this.group.add(this.rays);

    for (const o of [this.group]) o.traverse((c) => (c.frustumCulled = false));
    this.group.position.copy(SUN_DIR).multiplyScalar(DIST);
    this.group.lookAt(0, 1.6, 0);
    scene.add(this.group);
  }

  // 표정이 바뀔 때 통통: 살짝 눌렸다 늘어나며 튕기고 잦아든다(놀람은 더 크게)
  private bounceT = 9;
  private bounceA = 0;
  private show(e: Expr) {
    this.exprT = 0;
    // 두리번은 눈동자만 굴리는 거라, 들어갈 때·끝나고 돌아올 때 둘 다 튕기지 않는다
    const prev = this.expr;
    this.expr = e;
    if (e === 'look' || (prev === 'look' && e === 'base')) return;
    this.bounceT = 0;
    this.bounceA = e === 'surprise' ? 0.14 : 0.07;
  }

  get center() {
    return this.group.position;
  }
  readonly radius = R;
  private hurtT = 0;
  private shakeT = 9;
  // 필살로 날아온 인형에 맞음: 아야 표정 + 크게 찌그러졌다 튕김 + 부르르
  // 퐁당: 맞은 표면 자리(월드)에서 물방울 리플 한 번
  splash(at: THREE.Vector3) {
    this.hitDir.subVectors(at, this.group.position).normalize();
    this.ballMat.uniforms.uHitT.value = 0;
  }

  // 폭발: 아야 표정 + 크게 찌그러졌다 튕김 + 부르르
  hit() {
    this.hurtT = 1.6;
    this.show('hurt');
    this.bounceA = 0.3;
    this.shakeT = 0;
    if (this.gState === 'on' || this.gState === 'in') ((this.gState = 'out'), (this.gT = 0));
  }

  /** 톡 건드린 듯 통통(메뉴에서 다른 줄을 고를 때) */
  nudge() {
    this.bounceT = 0;
    this.bounceA = 0.06;
  }

  // menu: 일시정지 중. at(고른 줄의 자리)을 눈이 먼저 보고 얼굴이 뒤따라 돌아간다. 표정도 정해 준 것만
  // target: 눈으로 쫓을 것(날아가는 인형). 없으면 플레이어(카메라). alarm: 인형이 세게 날아가는 중 → 놀람
  update(dt: number, camera: THREE.Camera, target?: THREE.Vector3, alarm = false, menu?: { at: THREE.Vector3; face: SunFace }) {
    this.t += dt;
    // 얼굴은 플레이어 쪽으로 천천히 돌린다(자리는 고정)
    _m.lookAt(menu ? _s.copy(camera.position).lerp(menu.at, 0.36) : camera.position, this.group.position, UP);
    _q.setFromRotationMatrix(_m);
    this.group.quaternion.slerp(_q, 1 - Math.exp(-dt * (menu ? 5 : 2)));
    this.rays.rotation.z = -this.t * 0.12; // 보는 사람 기준 시계방향, 천천히
    // 표면 물결: 맞은 자리는 월드에 고정(얼굴은 플레이어 쪽으로 도니 매 프레임 태양 자체 좌표로 바꿔 넘김)
    const bu = this.ballMat.uniforms;
    bu.uHitT.value += dt;
    (bu.uHit.value as THREE.Vector3).copy(this.hitDir).applyQuaternion(_q2.copy(this.group.quaternion).invert());
    const breath = 1 + Math.sin(this.t * 1.5) * 0.02;
    this.bounceT += dt;
    const sq = this.bounceT < 0.6 ? -this.bounceA * Math.sin(this.bounceT * 25) * Math.exp(-this.bounceT * 8) : 0;
    this.group.scale.set(breath * (1 - sq * 0.6), breath * (1 + sq), breath * (1 - sq * 0.6));
    // 맞으면 부르르(자리 흔들림)
    this.shakeT += dt;
    this.group.position.copy(SUN_DIR).multiplyScalar(DIST);
    if (this.shakeT < 0.7) {
      const a = 0.9 * Math.exp(-this.shakeT * 5);
      this.group.position.x += Math.sin(this.shakeT * 61) * a;
      this.group.position.y += Math.sin(this.shakeT * 47 + 1) * a;
    }

    // 선글라스: 'none' → 'in'(이마 위에서 뿅 → 툭 내려 낌) → 'on' → 'out'(이마로 올림 → 뿅 사라짐)
    this.gT += dt;
    const ease = (x: number) => x * x * (3 - 2 * x);
    let lift = 1, pop = 0;
    switch (this.gState) {
      case 'none':
        if (this.gT > this.nextOn && this.expr === 'base' && !alarm) ((this.gState = 'in'), (this.gT = 0));
        break;
      case 'in':
        pop = Math.min(1, this.gT / 0.18);
        pop = 1 + Math.sin(pop * Math.PI) * 0.25 * (1 - pop) + (pop - 1); // 뿅(살짝 넘쳤다 돌아옴)
        lift = 1 - ease(Math.max(0, Math.min(1, (this.gT - 0.22) / 0.25)));
        if (this.gT > 0.47) ((this.gState = 'on'), (this.gT = 0), (this.onFor = rand(3.5, 6)));
        break;
      case 'on':
        pop = 1;
        lift = 0;
        if (this.gT > this.onFor || alarm || menu) ((this.gState = 'out'), (this.gT = 0)); // 놀라면 선글라스를 벗는다
        break;
      case 'out':
        lift = ease(Math.min(1, this.gT / 0.35));
        pop = 1 - Math.max(0, Math.min(1, (this.gT - 0.4) / 0.15));
        if (this.gT > 0.55) ((this.gState = 'none'), (this.gT = 0), (this.nextOn = rand(40, 70)));
        break;
    }
    // 이마 위로 올리면 구면을 따라 뒤로 젖혀진다
    const ang = lift * 0.75;
    this.glasses.visible = pop > 0.001;
    this.glasses.position.set(0, Math.sin(ang) * R * 0.95, Math.cos(ang) * R * 0.95);
    this.glasses.rotation.set(-ang, 0, lift * 0.08);
    this.glasses.scale.setScalar(Math.max(0.001, pop));
    const worn = this.glasses.visible && lift < 0.4;

    // 표정: 평소엔 기본 + 가끔 깜빡임, 몇 초마다 바리에이션 하나
    this.exprT += dt;
    if (alarm) this.alarmT = 1.2; // 다 날아간 뒤에도 잠깐 더
    else this.alarmT -= dt;
    this.hurtT -= dt;
    if (menu) {
      if (this.expr === 'blink') {
        if (this.exprT > this.blinkEnd) this.expr = 'base';
      } else if (this.expr !== menu.face) {
        if (!worn) this.show(menu.face);
        this.nextBlink = rand(1.5, 3);
      } else if (menu.face === 'base' && this.exprT > this.nextBlink) {
        this.expr = 'blink';
        this.blinkEnd = this.exprT + 0.13;
        this.nextBlink = this.exprT + rand(2, 4);
      }
      this.funFor = 0.4; // 닫으면 곧 평소 얼굴로
    } else if (this.hurtT > 0) {
      if (this.expr !== 'hurt') this.show('hurt');
    } else if (this.expr === 'hurt') {
      this.show('base');
      this.nextBlink = rand(1.5, 3.5);
    } else if (worn) {
      if (this.expr !== 'cool') this.show('cool');
    } else if (this.alarmT > 0) {
      if (this.expr !== 'surprise') this.show('surprise');
    } else if (this.expr === 'cool' || this.expr === 'surprise') {
      this.show('base');
      this.nextBlink = rand(1.5, 3.5);
    }
    else if (this.expr === 'base') {
      if (this.exprT > this.nextFun) {
        this.show(FUN[Math.floor(Math.random() * FUN.length)]);
        this.funFor = rand(2.5, 4);
        this.nextFun = rand(9, 16);
      } else if (this.exprT > this.nextBlink) {
        this.expr = 'blink';
        this.blinkEnd = this.exprT + 0.13;
        this.nextBlink = this.exprT + rand(2.5, 5);
      }
    } else if (this.expr === 'blink') {
      if (this.exprT > this.blinkEnd) this.expr = 'base';
    } else if (this.exprT > this.funFor) {
      this.show('base');
      this.nextBlink = rand(1.5, 3.5);
    }
    for (const [e, m] of this.faces) if (e !== 'look') m.visible = false;
    this.faces.get(this.expr)!.visible = true;
    this.pupils.visible = this.expr === 'base' || this.expr === 'look';
    // 시선: 얼굴은 플레이어 쪽으로 천천히 돌고, 눈동자는 대상 쪽으로 바로 굴린다(얼굴 기준 방향 × 배율, 끝에서 멈춤)
    _v.copy(menu?.at ?? target ?? camera.position);
    this.group.worldToLocal(_v);
    const gx = THREE.MathUtils.clamp(Math.atan2(_v.x, _v.z) * 0.6, menu ? -0.09 : -0.065, menu ? 0.09 : 0.065);
    const gy = THREE.MathUtils.clamp(Math.atan2(_v.y, Math.hypot(_v.x, _v.z)) * 0.6, -0.05, 0.05);
    const kk = 1 - Math.exp(-dt * 12);
    this.gaze.x += (gx - this.gaze.x) * kk;
    this.gaze.y += (gy - this.gaze.y) * kk;
    let lx = this.gaze.x, ly = this.gaze.y;
    if (this.expr === 'look') {
      // 두리번: 눈동자를 구면을 따라 빙 굴린다
      const a = this.exprT * 4.5;
      const k = Math.min(1, this.exprT * 4, (this.funFor - this.exprT) * 4);
      lx += Math.sin(a) * 0.05 * k;
      ly += Math.cos(a) * 0.035 * k;
    }
    this.pupils.rotation.set(-ly, lx, 0);
    this.pupilsSmall.visible = this.expr === 'surprise';
    this.pupilsSmall.rotation.set(-ly, lx, 0);
  }
}

// ── 툰 구름 ─────────────────────────────────
// 구 여러 개를 입체로 뭉친 덩어리(위는 볼록, 바닥은 납작). 모양 2가지를 인스턴스로 여러 개 → 드로우콜 4
// 방 둘레 넓은 하늘(머리 위 포함)에 흩어져 바람 따라 흐르고, 끝에 닿으면 오므라들어 사라졌다가 반대편에서 뿅 생긴다
const SPAN = 65; // 구름이 흐르는 범위(방 가운데서 ±)
const EDGE = 14; // 끝에서 이만큼 동안 오므라든다/커진다
const WIND = new THREE.Vector3(1.6, 0, 0.7); // m/s

// 뭉게구름: 아래층은 납작하게 누른 구를 같은 높이로 옆으로 늘어놓고, 위에만 작은 구 몇 개를 얹는다. 바닥은 일자로 자른다
// 구는 매끈한 법선(인덱스 구) → 툰 명암 경계가 곡선을 따라 부드럽게 휜다
// puffs: 구멍 판정용 덩어리(구름 자체 좌표, 세로로 눌린 구)
function cloudGeometry(seed: number, puffs: Puff[]): THREE.BufferGeometry {
  let s = seed;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const geos: THREE.BufferGeometry[] = [];
  const puff = (x: number, y: number, z: number, rad: number, sy: number) => {
    const g = new THREE.SphereGeometry(rad, 14, 9);
    g.scale(1, sy, 1);
    g.translate(x, y, z);
    geos.push(g);
    puffs.push({ c: new THREE.Vector3(x, y, z), r: rad, sy });
  };
  // 아래층: 가로로 길게 5~7개
  const nb = 5 + Math.floor(r() * 3);
  for (let i = 0; i < nb; i++) {
    const t = nb === 1 ? 0 : i / (nb - 1) - 0.5;
    const c = 1 - Math.abs(t) * 1.4;
    puff(t * 7 + (r() - 0.5) * 0.8, 0, (r() - 0.5) * 2.2, 1.6 + c * 0.9 + r() * 0.4, 0.6);
  }
  // 위: 가운데 쪽에 작은 구 2~4개
  const nt = 2 + Math.floor(r() * 3);
  for (let i = 0; i < nt; i++) {
    const x = (r() - 0.5) * 3.6, z = (r() - 0.5) * 1.4;
    const rad = 1.3 + r() * 0.9;
    puff(x, 0.9 + rad * 0.35 - Math.abs(x) * 0.15, z, rad, 0.85);
  }
  const g = mergeGeometries(geos);
  // 바닥을 일자로
  const p = g.getAttribute('position');
  const floor = -0.55;
  for (let i = 0; i < p.count; i++) if (p.getY(i) < floor) p.setY(i, floor);
  g.computeVertexNormals();
  return g;
}

interface Puff {
  c: THREE.Vector3;
  r: number;
  sy: number;
}

interface Hole {
  cloud: number; // list 번호
  o: THREE.Vector3; // 구름 자체 좌표
  d: THREE.Vector3;
  r: number; // 다 열렸을 때 반지름(구름 자체 좌표)
  t: number;
  life: number;
}

interface Cloud {
  v: number; // 무늬 번호
  mesh: THREE.InstancedMesh;
  i: number;
  pos: THREE.Vector3;
  scale: number;
  yaw: number;
  ring: boolean; // 지평선 고리(빙 돎) / 머리 위(바람 따라 흐름)
  ang: number;
  rad: number;
}

const RING = 8; // 무늬마다 지평선 구름 수(×2)
const OVER = 2; // 무늬마다 머리 위 구름 수(×2)
const RING_SPIN = 0.004; // rad/s, 지평선 구름이 빙 도는 속도

const DUSK = [0xffd9cc, 0xd9a3c4, 0x7d6bb5].map((h) => new THREE.Color(h));

export class Clouds {
  private list: Cloud[] = [];
  private meshes: THREE.InstancedMesh[] = [];
  private mats: THREE.ShaderMaterial[] = [];
  private puffs: Puff[][] = [[], []];
  private holes: Hole[] = [];

  /** 인커전 하늘에 맞춰 노을빛으로 물든다(0~1) */
  mood(k: number) {
    for (const m of this.mats) {
      (m.uniforms.uLit.value as THREE.Color).set(0xffffff).lerp(DUSK[0], k);
      (m.uniforms.uMid.value as THREE.Color).set(0xe3efff).lerp(DUSK[1], k);
      (m.uniforms.uDark.value as THREE.Color).set(0x93c5fd).lerp(DUSK[2], k);
    }
  }

  constructor(scene: THREE.Scene) {
    // 위 80%는 순백, 바닥 쪽만 얇게 파스텔 하늘색(빛은 거의 위에서 + 해 쪽 조금)
    const PER = RING + OVER;
    for (let v = 0; v < 2; v++) {
      // 구멍 자리가 무늬(메시)마다 달라서 재질을 따로(같은 셰이더라 프로그램은 하나)
      const mat = sunToon(0xffffff, 0xe3efff, 0x93c5fd, true, [-0.45, -0.72], new THREE.Vector3(0, 1, 0).addScaledVector(SUN_DIR, 0.35).normalize(), true);
      this.mats.push(mat);
      const m = toonInstanced(cloudGeometry(1234 + v * 777, this.puffs[v]), mat, PER, { outline: false, cast: false, receive: false });
      scene.add(m);
      this.meshes.push(m);
    }
    // 지평선: 각도를 16칸으로 나눠 칸마다 하나(간격 확보), 멀수록 크게, 낮게
    const n = RING * 2;
    for (let k = 0; k < n; k++) {
      const rad = rand(90, 125);
      const t = (rad - 90) / 35;
      this.list.push({
        v: k % 2, mesh: this.meshes[k % 2], i: Math.floor(k / 2),
        pos: new THREE.Vector3(), ring: true,
        ang: ((k + rand(0.15, 0.85)) / n) * Math.PI * 2, rad,
        scale: 3.4 + t * 2 + rand(-0.3, 0.3),
        yaw: 0,
      });
      this.list[this.list.length - 1].pos.y = rand(18, 40);
    }
    // 머리 위: 4칸(2×2)에 하나씩 → 같은 바람으로 흐르고 같이 넘어가니 간격이 유지돼 겹치지 않는다
    for (let k = 0; k < OVER * 2; k++) {
      const gx = (k % 2) - 0.5, gz = Math.floor(k / 2) - 0.5;
      this.list.push({
        v: k % 2, mesh: this.meshes[k % 2], i: RING + Math.floor(k / 2),
        pos: new THREE.Vector3(gx * SPAN + rand(-6, 6) + gz * 18, rand(64, 78), gz * SPAN + rand(-6, 6)), ring: false,
        ang: 0, rad: 0,
        scale: rand(3.2, 4.2),
        yaw: rand(0, Math.PI * 2),
      });
    }
    this.update(0);
  }

  update(dt: number) {
    for (const m of this.mats) m.uniforms.uTime.value += dt;
    for (const c of this.list) {
      if (c.ring) {
        c.ang += RING_SPIN * dt;
        c.pos.set(Math.cos(c.ang) * c.rad, c.pos.y, Math.sin(c.ang) * c.rad);
        _e.set(0, -c.ang + Math.PI / 2, 0); // 긴 쪽이 원둘레를 따라
        _q.setFromEuler(_e);
        _m.compose(c.pos, _q, _s.setScalar(c.scale));
        c.mesh.setMatrixAt(c.i, _m);
        continue;
      }
      c.pos.addScaledVector(WIND, dt);
      // 넘어가면 반대편으로
      if (c.pos.x > SPAN) c.pos.x -= SPAN * 2;
      if (c.pos.z > SPAN) c.pos.z -= SPAN * 2;
      if (c.pos.x < -SPAN) c.pos.x += SPAN * 2;
      if (c.pos.z < -SPAN) c.pos.z += SPAN * 2;
      // 끝 가까이에선 오므라든다(뿅 사라지고 뿅 생기는 카툰식)
      const edge = Math.min(SPAN - Math.abs(c.pos.x), SPAN - Math.abs(c.pos.z));
      const k = Math.min(1, edge / EDGE);
      const pop = k * k * (3 - 2 * k);
      _e.set(0, c.yaw, 0);
      _q.setFromEuler(_e);
      _m.compose(c.pos, _q, _s.setScalar(Math.max(0.001, c.scale * pop)));
      c.mesh.setMatrixAt(c.i, _m);
    }
    for (const m of this.meshes) m.instanceMatrix.needsUpdate = true;
    this.updateHoles(dt);
  }

  // 월드 점이 어느 구름 덩어리 안에 있나(구름 번호, 없으면 -1)
  hitAt(p: THREE.Vector3): number {
    for (let ci = 0; ci < this.list.length; ci++) {
      const c = this.list[ci];
      c.mesh.getMatrixAt(c.i, _m);
      const sc = _s.setFromMatrixScale(_m).x;
      if (sc < 0.3 || p.distanceTo(c.pos) > sc * 7) continue; // 오므라든 구름·먼 구름은 건너뜀
      _lp.copy(p).applyMatrix4(_mi.copy(_m).invert());
      for (const f of this.puffs[c.v]) {
        const dx = _lp.x - f.c.x, dy = (_lp.y - f.c.y) / f.sy, dz = _lp.z - f.c.z;
        if (dx * dx + dy * dy + dz * dz < f.r * f.r) return ci;
      }
    }
    return -1;
  }

  // 구름 ci를 월드 점 p를 지나 dir 방향으로 반지름 radius(m) 원기둥으로 뚫는다. life초 뒤 오므라들며 메워짐
  punch(ci: number, p: THREE.Vector3, dir: THREE.Vector3, radius: number, life: number) {
    const c = this.list[ci];
    c.mesh.getMatrixAt(c.i, _m);
    const sc = _s.setFromMatrixScale(_m).x;
    _mi.copy(_m).invert();
    const same = this.holes.filter((h) => this.list[h.cloud].v === c.v);
    let h = same.length >= HOLES ? same.reduce((a, b) => (a.t / a.life > b.t / b.life ? a : b)) : undefined;
    if (!h) {
      h = { cloud: ci, o: new THREE.Vector3(), d: new THREE.Vector3(), r: 0, t: 0, life };
      this.holes.push(h);
    }
    h.cloud = ci;
    h.o.copy(p).applyMatrix4(_mi);
    h.d.copy(dir).transformDirection(_mi);
    h.r = radius / sc;
    h.t = 0;
    h.life = life;
  }

  private updateHoles(dt: number) {
    for (const m of this.mats) for (const v of m.uniforms.uHoleD.value as THREE.Vector4[]) v.w = -1;
    const used = [0, 0];
    for (let k = this.holes.length - 1; k >= 0; k--) {
      const h = this.holes[k];
      h.t += dt;
      if (h.t >= h.life) {
        this.holes.splice(k, 1);
        continue;
      }
      // 뻥: 순식간에 조금 넘치게 열림 → 버팀 → 끝에서 뿅 오므라듦
      const t = h.t, close = 0.35;
      let r = t < 0.06 ? (t / 0.06) * 1.12 : t < 0.18 ? 1.12 - ((t - 0.06) / 0.12) * 0.12 : 1;
      const left = h.life - t;
      if (left < close) {
        const k2 = left / close;
        r *= k2 * k2 * (3 - 2 * k2);
      }
      const c = this.list[h.cloud];
      const slot = used[c.v]++;
      if (slot >= HOLES) continue;
      const u = this.mats[c.v].uniforms;
      (u.uHoleO.value as THREE.Vector4[])[slot].set(h.o.x, h.o.y, h.o.z, h.r * r);
      (u.uHoleD.value as THREE.Vector4[])[slot].set(h.d.x, h.d.y, h.d.z, c.i);
    }
  }

  clearHoles() {
    this.holes.length = 0;
    this.updateHoles(0);
  }
}
const _lp = new THREE.Vector3();
const _mi = new THREE.Matrix4();
