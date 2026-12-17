import * as THREE from 'three';
import earthUrl from '../assets/sky/earth.png?url';
import { PAL } from '../render/palette';
import { tuning } from '../debug/tuning';
import { SUN_DIR } from './sun';

// 인커전: 다른 지구가 하늘을 덮는다. 1단계는 멈춘 지구(구름만 아주 천천히 흐른다)
//
// 지구는 물체가 아니라 하늘 돔 셰이더가 시선마다 구와 만나는 자리를 계산해 그린다.
// → 실제 크기를 안 둬도 되고(먼 평면 200m 그대로), 아무리 커져도 윤곽이 매끈하다. 드로우콜 1
// 불투명한 것을 다 그린 뒤 맨 뒤 깊이에 그려서 벽·바닥에 가린 픽셀은 계산하지 않는다. 꺼져 있으면 비용 0
//
// 해안선은 그림이 아니라 거리 지도(earth.png: R = 해안까지 거리 ±3°, G = 메마른 정도, B = 도시)라 크게 키워도 또렷하다

const FADE = 1.6; // 켜고 끌 때 하늘이 바뀌는 시간(초)
export const HAZE = new THREE.Color(0xf2a08c); // 지평선(안개도 이 색으로)

const c = (hex: number) => {
  const k = new THREE.Color(hex);
  return `vec3(${k.r.toFixed(4)}, ${k.g.toFixed(4)}, ${k.b.toFixed(4)})`;
};

// 셰이더용 잡음: 무작위 32³ 덩어리 하나를 겹겹이 읽는다(수식으로 만드는 것보다 훨씬 싸다)
function noiseTexture() {
  const N = 32, d = new Uint8Array(N * N * N);
  let s = 12345; // 매번 같은 구름 모양
  for (let i = 0; i < d.length; i++) {
    // mulberry32. 단순한 선형 합동식은 층끼리 값이 닮아 구름이 한 방향 줄무늬가 됐다
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    d[i] = (t ^ (t >>> 14)) >>> 24;
  }
  const t = new THREE.Data3DTexture(d, N, N, N);
  t.format = THREE.RedFormat;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

const FRAG = /* glsl */ `
precision highp sampler3D;
uniform sampler2D uMap;
uniform sampler3D uNoise;
uniform vec3 uC;      // 지구 쪽 방향
uniform float uD;     // 지구 중심까지 거리(지구 반지름 = 1)
uniform mat3 uToEarth; // 월드 → 지구 좌표(+y = 북극)
uniform vec3 uL;      // 지구를 비추는 빛
uniform vec3 uHaze;
uniform vec3 uTop;
uniform vec3 uHor;
uniform float uTime;
uniform float uK;     // 0 평소 하늘 ~ 1 인커전
varying vec3 vDir;

float n3(vec3 p) {
  vec3 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f); // 칸 경계가 꺾여 보이지 않게
  return texture(uNoise, (i + f + 0.5) / 32.0).r;
}
// 큰 덩어리용: GPU의 필터는 사이값이 256단계뿐이라 크게 늘리면 가장자리가 자잘하게 깨진다 → 직접 섞는다
float n3x(vec3 p) {
  vec3 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  ivec3 a = ivec3(i) & 31, b = (a + 1) & 31;
  #define T(x, y, z) texelFetch(uNoise, ivec3(x, y, z), 0).r
  return mix(mix(mix(T(a.x, a.y, a.z), T(b.x, a.y, a.z), f.x), mix(T(a.x, b.y, a.z), T(b.x, b.y, a.z), f.x), f.y),
             mix(mix(T(a.x, a.y, b.z), T(b.x, a.y, b.z), f.x), mix(T(a.x, b.y, b.z), T(b.x, b.y, b.z), f.x), f.y), f.z);
}
float fbm(vec3 p) {
  return n3x(p) * 0.5 + n3x(p * 2.03 + 7.1) * 0.26 + n3(p * 4.1 + 3.7) * 0.15 + n3(p * 8.3 + 1.9) * 0.09;
}
vec3 spin(vec3 p, float a) { float s = sin(a), k = cos(a); return vec3(p.x * k + p.z * s, p.y, p.z * k - p.x * s); }

// 소용돌이 구름: 가운데로 갈수록 더 감긴다
void swirl(inout vec3 p, vec3 o, float r, float turn) {
  float d = length(p - o) / r;
  if (d > 1.0) return;
  float a = turn * (1.0 - d) * (1.0 - d), s = sin(a), k = cos(a);
  p = p * k + cross(o, p) * s + o * dot(o, p) * (1.0 - k);
}
float cloud(vec3 p) {
  p = spin(p, uTime * 0.0016);
  swirl(p, vec3(0.702, 0.454, 0.549), 0.3, 7.0);
  swirl(p, vec3(0.389, -0.292, -0.874), 0.26, -7.0);
  swirl(p, vec3(0.907, -0.375, 0.193), 0.28, -7.0);
  vec3 q = p * vec3(5.0, 9.5, 5.0); // 위도를 따라 길게
  q.xz += (n3x(p * 4.0 + 11.0) - 0.5) * vec2(2.4, -2.4); // 결이 휘게
  q.y += (n3x(p * 3.0 + 4.0) - 0.5) * 1.8;
  float band = 0.5 + 0.5 * cos(p.y * 11.0 + 0.5); // 적도와 중위도에 많고 사막 위도는 맑다
  return fbm(q) + band * 0.12 - 0.085;
}

vec3 stars(vec3 d) {
  vec3 q = d * 46.0, i = floor(q);
  float r = n3(i * 1.37 + 0.5), r2 = n3(i * 2.71 + 5.3);
  vec3 o = normalize(i + 0.3 + 0.4 * vec3(r2, r, n3(i * 3.3)));
  if (r < 0.7 || floor(o * 46.0) != i) return vec3(0.0); // 칸 밖으로 나간 별은 잘려 보인다
  float px = length(fwidth(d));
  float size = 0.0007 + 0.0022 * r2 * r2 * r2;
  float m = 1.0 - smoothstep(size - px * 0.5, size + px, length(d - o));
  return mix(vec3(0.75, 0.86, 1.0), vec3(1.0, 0.9, 0.74), step(0.5, r2)) * m * (0.75 + 0.25 * sin(uTime * 1.3 + r * 90.0));
}

vec3 earth(vec3 n, float ndv, float px) {
  vec3 p = uToEarth * n;
  float aa = px / max(ndv, 0.12); // 이 픽셀이 덮는 땅 너비(라디안)
  float lat = asin(clamp(p.y, -1.0, 1.0));
  vec3 m = texture(uMap, vec2(atan(-p.z, p.x) / 6.2831853 + 0.5, lat / 3.14159265 + 0.5)).rgb;
  float f1 = n3(p * 22.0), f2 = n3(p * 60.0 + 3.0), f3 = n3(p * 150.0 + 9.0);
  float s = (m.r - 0.5) * 6.0 + (f2 - 0.5) * 0.34 + (f3 - 0.5) * 0.2;
  float w = degrees(aa) * 0.8 + 0.015;

  // 바다: 깊은 쪽부터 세 단
  vec3 sea = mix(${c(0x0b4fa6)}, ${c(0x1769c8)}, smoothstep(-w, w, s + 2.1 + (f1 - 0.5) * 1.6));
  sea = mix(sea, ${c(0x2f9be0)}, smoothstep(-w, w, s + 0.75 + (f1 - 0.5) * 0.7));
  sea = mix(sea, ${c(0x7fd8ee)}, smoothstep(-w, w, s + 0.2));

  // 땅: 초록 ↔ 사막 ↔ 눈. 얼룩마다 경계를 딱 끊는다
  float big = n3(p * 9.0 + 2.0);
  float e = aa * 9.0 + 0.012;
  float dry = m.g + (f1 - 0.5) * 0.34 + (f2 - 0.5) * 0.2;
  float al = abs(lat);
  vec3 land = mix(${c(0x5fb23e)}, ${c(0x2f8f3c)}, smoothstep(-e, e, big + (f1 - 0.5) * 0.5 - 0.5 + (0.22 - al) * 0.5)); // 적도는 짙은 숲
  land = mix(land, ${c(0xb9b850)}, smoothstep(-e, e, dry - 0.42));
  land = mix(land, ${c(0xf0c469)}, smoothstep(-e, e, dry - 0.6));
  land = mix(land, ${c(0xdc9f4c)}, smoothstep(-e, e, dry - 0.72) * smoothstep(-e, e, f1 * 0.7 + big * 0.5 - 0.66)); // 사막의 바위 땅
  float cold = al + (f1 - 0.5) * 0.16 + (f2 - 0.5) * 0.06;
  land = mix(land, ${c(0xa9bf9a)}, smoothstep(-e, e, cold - 1.06));
  float ice = max(cold - 1.2, 0.3 - distance(p, vec3(0.237, 0.951, 0.199)) + (f1 - 0.5) * 0.08); // 극지방, 그린란드
  land = mix(land, ${c(0xf4fbff)}, smoothstep(-e, e, ice));
  land *= mix(0.62, 1.0, smoothstep(-w, w, s - 0.13 - w)); // 해안을 따라 짙은 선
  float isLand = smoothstep(-w, w, s);
  vec3 col = mix(sea, land, isLand);

  // 구름: 빛 쪽으로 조금 옮겨 한 번 더 읽어 그늘과 땅에 진 그림자를 낸다
  vec3 l = uToEarth * uL;
  vec3 lt = l - p * dot(l, p);
  float c0 = cloud(p), c1 = cloud(normalize(p + lt * 0.02));
  float ce = aa * 5.0 + 0.008;
  float cl = smoothstep(-ce, ce, c0 - 0.545);
  col *= 1.0 - 0.42 * smoothstep(-ce, ce, c1 - 0.555);
  vec3 cc = mix(vec3(1.0), ${c(0xb9d4f2)}, smoothstep(-ce * 0.6, ce * 0.6, c1 - c0 - 0.012));
  col = mix(col, cc, cl);

  // 낮 → 해질녘 → 밤
  float nl = dot(n, uL) + (f1 - 0.5) * 0.03;
  float day = smoothstep(0.0, 0.016, nl), noon = smoothstep(0.2, 0.216, nl);
  vec3 lit = col * mix(${c(0xc9a6d8)}, vec3(1.0), noon);
  vec3 night = col * vec3(0.035, 0.055, 0.14) + vec3(0.004, 0.008, 0.03);
  float city = smoothstep(0.5, 0.56, m.b * 0.85 + f3 * 0.45 + (f2 - 0.5) * 0.35) * isLand * (1.0 - cl * 0.8);
  night += ${c(0xffc04d)} * city * (1.2 + f3);
  night += ${c(0xff9a3c)} * smoothstep(0.1, 0.5, m.b) * isLand * 0.12;
  col = mix(night, lit, day);
  col = mix(col, col * 0.6 + ${c(0xff7a3a)} * 0.4, smoothstep(0.045, 0.0, abs(nl - 0.015)) * 0.6); // 낮과 밤 사이 노을

  // 가장자리로 갈수록 두꺼워지는 푸른 대기(두 단 + 부드러운 막)
  float rim = 1.0 - ndv, sky = smoothstep(-0.25, 0.35, dot(n, uL));
  float a = 0.1 + 0.28 * smoothstep(0.35, 0.95, rim) + 0.14 * smoothstep(0.7, 0.72, rim) + 0.2 * smoothstep(0.87, 0.89, rim);
  return mix(col, mix(${c(0x1c3f9c)}, ${c(0x8fd4ff)}, sky), a * (0.25 + 0.75 * sky));
}

void main() {
  vec3 d = normalize(vDir);
  float up = max(d.y, 0.0);
  vec3 plain = mix(uHor, uTop, pow(up, 0.6));

  // 하늘: 지구 둘레부터 우주가 비친다. 멀리는 보랏빛 노을
  float b = dot(d, uC);
  float rad = asin(1.0 / uD), off = acos(clamp(b, -1.0, 1.0)) - rad;
  float space = 1.0 - smoothstep(0.0, 1.5, off);
  vec3 col = mix(${c(0x7a78cf)}, ${c(0x2b3f9e)}, smoothstep(0.1, 0.8, up));
  col = mix(col, ${c(0x070a24)}, space);
  if (off > -0.01) col += stars(d) * smoothstep(0.1, 0.75, space) * 1.3;

  float h = b > 0.0 ? uD * sqrt(max(1.0 - b * b, 0.0)) : 9.0; // 시선이 지구 중심에서 비껴가는 거리
  float px = length(fwidth(d)) * 0.7;
  if (h < 1.6) {
    // 바깥 대기: 가장자리에 붙은 밝은 띠 두 단 + 넓게 번지는 빛
    vec3 q = normalize(d * (b * uD) - uC * uD);
    float sky = smoothstep(-0.3, 0.45, dot(q, uL));
    float x = max(h - 1.0, 0.0), w = px * uD;
    float g = 0.5 * exp(-x * 26.0) + 0.3 * (1.0 - smoothstep(0.016 - w, 0.016 + w, x)) + 0.18 * (1.0 - smoothstep(0.04 - w, 0.04 + w, x)) + 0.22 * exp(-x * 6.0);
    col = mix(col, mix(${c(0x2746a8)}, ${c(0x9fe0ff)}, sky), clamp(g * (0.16 + 0.84 * sky), 0.0, 1.0));
    float edge = smoothstep(1.0 + w, 1.0 - w, h);
    if (edge > 0.0) {
      // 진짜 이 거리라면 둥근 면의 일부만 보여 어느 대륙인지 모른다. 크기는 그대로 두고 반구 전체가 보이게 편다
      float a = clamp(acos(clamp(b, -1.0, 1.0)) / rad, 0.0, 0.9995);
      float z = sqrt(1.0 - a * a);
      col = mix(col, earth(normalize(d - uC * b) * a - uC * z, z, px / rad), edge);
    }
  }
  // 우리 쪽 공기: 지평선에 가까울수록 뿌옇게 묻혀서 아주 멀리 있어 보인다
  float air = exp(-up * 6.5);
  col = mix(col, mix(uHaze, ${c(0xb08ad0)}, smoothstep(0.02, 0.4, up)), air * 0.93 + 0.05);
  gl_FragColor = vec4(mix(plain, col, uK), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export class Incursion {
  on = false;
  k = 0; // 하늘이 바뀐 정도(0~1)
  private mesh: THREE.Mesh;
  private u;

  constructor(scene: THREE.Scene) {
    const map = new THREE.TextureLoader().load(earthUrl);
    map.colorSpace = THREE.NoColorSpace; // 색이 아니라 값
    map.wrapS = THREE.RepeatWrapping;
    map.generateMipmaps = false; // 날짜 변경선에서 줄이 생기지 않게
    map.minFilter = THREE.LinearFilter;
    this.u = {
      uMap: { value: map },
      uNoise: { value: noiseTexture() },
      uC: { value: new THREE.Vector3(0, 0, -1) },
      uD: { value: 1.4 },
      uToEarth: { value: new THREE.Matrix3() },
      uL: { value: new THREE.Vector3(0, 1, 0) },
      uHaze: { value: HAZE },
      uTop: { value: new THREE.Color(PAL.skyTop) },
      uHor: { value: new THREE.Color(PAL.skyHorizon) },
      uTime: { value: 0 },
      uK: { value: 0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
          gl_Position.z = gl_Position.w * 0.999999; // 맨 뒤
        }
      `,
      fragmentShader: FRAG,
      side: THREE.BackSide,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(100, 24, 12), mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 0.5; // 불투명한 것 다음, 태양 얼굴(1)보다 먼저
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  update(dt: number) {
    const T = tuning.incursion, u = this.u;
    this.k = THREE.MathUtils.clamp(this.k + ((this.on ? 1 : -1) * dt) / FADE, 0, 1);
    this.mesh.visible = this.k > 0;
    if (!this.k) return;
    u.uK.value = this.k * this.k * (3 - 2 * this.k);
    u.uTime.value += dt;
    const R = THREE.MathUtils.degToRad;
    const az = R(T.azimuth), el = R(T.height);
    const C = u.uC.value.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    u.uD.value = 1 / Math.sin(R(T.size / 2));
    // 빛은 태양 쪽에서 오되, 보이는 면이 넉넉히 밝게 플레이어 쪽으로 조금 돌린다
    u.uL.value.copy(SUN_DIR).addScaledVector(C, -T.frontLight).normalize();

    // 플레이어를 보는 자리(위도·경도)와 북극 기울기
    const la = R(T.lat), lo = R(T.lon);
    _s.set(Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo));
    _n.set(-Math.sin(la) * Math.cos(lo), Math.cos(la), Math.sin(la) * Math.sin(lo));
    _e.crossVectors(_n, _s);
    _v.copy(C).negate();
    _up.set(0, 1, 0).addScaledVector(_v, -_v.y).normalize().applyAxisAngle(_v, R(T.roll));
    _r.crossVectors(_up, _v);
    _a.makeBasis(_s, _n, _e);
    _b.makeBasis(_v, _up, _r).transpose();
    u.uToEarth.value.setFromMatrix4(_a.multiply(_b));
  }
}

const _s = new THREE.Vector3(), _n = new THREE.Vector3(), _e = new THREE.Vector3();
const _v = new THREE.Vector3(), _up = new THREE.Vector3(), _r = new THREE.Vector3();
const _a = new THREE.Matrix4(), _b = new THREE.Matrix4();
