import * as THREE from 'three';
import { tuning } from '../debug/tuning';
import { BloodSlots, bloodUniforms, curvedBloodGLSL } from '../fx/surfaceBlood';

// 몸에 묻은 피(다른 인형에게서 튄 핏방울): 스킨 전 좌표라 래그돌로 꺾여도 붙어 있다
const BLOOD = curvedBloodGLSL('vBindPos', 'vBindNrm');

// 맞은 자리에 남는 손자국·멍
// - 허수아비 몸 재질의 셰이더 안에서 직접 칠한다(따로 그리는 메시 없음 → 드로우콜 0, 각도에 따라 깜빡이지 않음)
// - 자리는 스킨 적용 전 좌표(몸을 만든 자세)에 저장한다 → 래그돌로 꺾여도 그 부위에 그대로 붙어 있다
// - 손자국은 손 모양 거리 함수(손바닥 + 손가락 4 + 엄지)로 또렷하게, 툰처럼 평면 색 2단(테두리 진하게)
// - 같은 자리를 계속 맞으면 손자국 밑에 멍이 번진다(보라 2단). 세게 맞으면 한 번에도 멍이 든다
// - 부어오름: 맞은 자리 정점을 법선 방향으로 살짝 부풀린다(외곽선도 같이)

export const MARK_COUNT = 8;

interface Slot {
  c: THREE.Vector3; // 중심(스킨 전 좌표)
  n: THREE.Vector3; // 표면 법선
  t: THREE.Vector3; // 손가락 방향
  size: number;
  mirror: number; // 1 = 손바닥(오른손), -1 = 손등(뒤집힌 모양)
  hand: number; // 손자국 경과 시간
  bruise: number; // 멍 누적량
  bruiseAge: number;
  seed: number;
  used: boolean;
  stamp: number; // 마지막으로 맞은 순서(오래된 것부터 재사용)
}

const GLSL_COMMON = /* glsl */ `
  uniform vec4 uMarkC[${MARK_COUNT}]; // xyz 중심, w 크기
  uniform vec4 uMarkN[${MARK_COUNT}]; // xyz 법선, w 좌우 뒤집기
  uniform vec4 uMarkT[${MARK_COUNT}]; // xyz 손가락 방향, w 씨앗
  uniform vec4 uMarkP[${MARK_COUNT}]; // x 손자국 진하기, y 멍 진하기, z 멍 반지름(손 길이 배율), w 부어오름(m)
`;

// 부어오름: 손자국·멍 가운데가 가장 높고 둘레로 부드럽게 낮아진다
const GLSL_SWELL = /* glsl */ `
  float markSwell(vec3 pos, vec3 nrm) {
    float s = 0.0;
    for (int i = 0; i < ${MARK_COUNT}; i++) {
      vec4 P = uMarkP[i];
      if (P.w <= 0.0) continue;
      vec3 d = pos - uMarkC[i].xyz;
      float size = uMarkC[i].w;
      vec3 n = uMarkN[i].xyz;
      if (dot(nrm, n) < 0.2) continue;
      float r2 = dot(d, d) / (size * size);
      s += P.w * exp(-r2 * 9.0);
    }
    return s;
  }
`;

const GLSL_FRAG = /* glsl */ `
  varying vec3 vBindPos;
  varying vec3 vBindNrm;
  uniform vec3 uHandCol;
  uniform vec3 uHandRim;
  uniform vec3 uFlushCol;
  uniform vec3 uBruiseA;
  uniform vec3 uBruiseB;

  float mkMin(float a, float b, float k) {
    float h = max(k - abs(a - b), 0.0) / k;
    return min(a, b) - h * h * k * 0.25;
  }
  // 뿌리 반지름 ra → 끝 반지름 rb 로 가늘어지는 손가락
  float mkTaper(vec2 p, vec2 a, vec2 b, float ra, float rb) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h) - mix(ra, rb, h);
  }
  // 플레이어 장갑(hands.ts)과 같은 치수: 작고 둥근 손바닥 + 부채꼴로 벌린 손가락 3개 + 옆으로 벌린 엄지
  // p: 손 길이 ≈ 1 단위, x+ 쪽이 엄지, y+ 쪽이 손끝. 안에서는 장갑 치수(S 빼고)로 계산한다
  float mkHand(vec2 p) {
    const float L = 0.155; // 장갑 손바닥 뒤끝 ~ 가운데 손가락 끝
    vec2 g = p * L + vec2(0.0, 0.08);
    vec2 pq = (g - vec2(0.0, 0.045)) / vec2(0.0475, 0.0425);
    float d = (length(pq) - 1.0) * 0.0425; // 손바닥(타원)
    // 손가락: 손바닥 안쪽 마디에서 시작해 부채꼴로 벌어진다 (벌림 각 = 마디 x × 16)
    for (int i = 0; i < 3; i++) {
      float x = 0.03 - float(i) * 0.03;
      float a = x * 16.0;
      float len = i == 1 ? 0.0933 : 0.088;
      vec2 root = vec2(-x, 0.045);
      vec2 tip = root + vec2(-sin(a), cos(a)) * len;
      d = mkMin(d, mkTaper(g, root, tip, 0.026, 0.0185), 0.008);
    }
    // 엄지: 옆으로 크게 벌린다
    vec2 tr = vec2(0.03, 0.03);
    d = mkMin(d, mkTaper(g, tr, tr + vec2(sin(1.1), cos(1.1)) * 0.054, 0.025, 0.0185), 0.01);
    return d / L;
  }
  // 울퉁불퉁한 멍 모양
  float mkBlob(vec2 p, float r, float seed) {
    float a = atan(p.y, p.x);
    float rr = r * (1.0 + 0.13 * sin(3.0 * a + seed) + 0.08 * sin(5.0 * a + seed * 2.3) + 0.05 * sin(7.0 * a + seed * 4.1));
    return length(p) - rr;
  }

  vec3 applyMarks(vec3 base) {
    vec3 col = base;
    vec3 N = normalize(vBindNrm);
    for (int i = 0; i < ${MARK_COUNT}; i++) {
      vec4 P = uMarkP[i];
      if (P.x + P.y <= 0.002) continue;
      vec3 c = uMarkC[i].xyz;
      float size = uMarkC[i].w;
      vec3 n = uMarkN[i].xyz;
      vec3 d = vBindPos - c;
      // 뒷면이나 얇은 팔다리 반대편으로 비치지 않게
      float w = smoothstep(0.1, 0.35, dot(N, n)) * (1.0 - smoothstep(0.3, 0.5, abs(dot(d, n)) / size));
      if (w <= 0.0) continue;
      vec3 t = uMarkT[i].xyz;
      vec3 b = cross(n, t);
      vec2 p = vec2(dot(d, b) * uMarkN[i].w, dot(d, t)) / size;

      // 멍: 바깥 연보라 + 안쪽 진보라 (계단식 2단)
      if (P.y > 0.0) {
        float seed = uMarkT[i].w;
        float bo = mkBlob(p, P.z, seed);
        float bi = mkBlob(p * 1.0 + vec2(0.03, -0.02), P.z * 0.58, seed + 1.7);
        float ao = fwidth(bo) * 0.8, ai = fwidth(bi) * 0.8;
        col = mix(col, uBruiseA, P.y * w * (1.0 - smoothstep(-ao, ao, bo)));
        col = mix(col, uBruiseB, P.y * w * (1.0 - smoothstep(-ai, ai, bi)));
      }
      // 손자국: 둘레가 발그레 달아오르고, 손 모양은 테두리가 진한 빨강 2단
      if (P.x > 0.0) {
        float hd = mkHand(p);
        float aa = fwidth(hd) * 0.8;
        col = mix(col, uFlushCol, P.x * w * 0.45 * (1.0 - smoothstep(0.05 - aa, 0.05 + aa, hd)));
        col = mix(col, uHandRim, P.x * w * (1.0 - smoothstep(-aa, aa, hd)));
        col = mix(col, uHandCol, P.x * w * (1.0 - smoothstep(-0.032 - aa, -0.032 + aa, hd)));
      }
    }
    return col;
  }
`;

export class BodyMarks {
  private slots: Slot[] = [];
  /** 몸에 묻은 핏자국(스킨 전 좌표) */
  readonly blood = new BloodSlots();
  private stampN = 0;
  readonly uniforms = {
    uMarkC: { value: [] as THREE.Vector4[] },
    uMarkN: { value: [] as THREE.Vector4[] },
    uMarkT: { value: [] as THREE.Vector4[] },
    uMarkP: { value: [] as THREE.Vector4[] },
    uHandCol: { value: new THREE.Color(0xf0464a) },
    uHandRim: { value: new THREE.Color(0xb3172c) },
    uFlushCol: { value: new THREE.Color(0xf59a8c) },
    uBruiseA: { value: new THREE.Color(0xa56bb5) },
    uBruiseB: { value: new THREE.Color(0x5d3d8f) },
  };

  constructor() {
    for (let i = 0; i < MARK_COUNT; i++) {
      this.slots.push({
        c: new THREE.Vector3(),
        n: new THREE.Vector3(0, 0, 1),
        t: new THREE.Vector3(0, 1, 0),
        size: 0.2,
        mirror: 1,
        hand: 99,
        bruise: 0,
        bruiseAge: 99,
        seed: 0,
        used: false,
        stamp: 0,
      });
      this.uniforms.uMarkC.value.push(new THREE.Vector4(0, 0, 0, 1));
      this.uniforms.uMarkN.value.push(new THREE.Vector4(0, 0, 1, 1));
      this.uniforms.uMarkT.value.push(new THREE.Vector4(0, 1, 0, 0));
      this.uniforms.uMarkP.value.push(new THREE.Vector4(0, 0, 0, 0));
    }
  }

  // c·n·t 는 스킨 전 좌표. t는 n에 수직이어야 한다
  /** 자국을 찍고, 그 자리에 쌓인 멍 누적량을 돌려준다(피가 날지 정할 때 쓴다) */
  add(c: THREE.Vector3, n: THREE.Vector3, t: THREE.Vector3, size: number, mirror: number, strength: number): number {
    const M = tuning.marks;
    // 가까운 자리를 또 맞으면 그 자리를 덮어쓰며 멍을 키운다
    let slot: Slot | null = null;
    for (const s of this.slots) {
      if (s.used && s.c.distanceTo(c) < s.size * M.mergeDist && s.n.dot(n) > 0.3) {
        slot = s;
        break;
      }
    }
    if (!slot) {
      slot = this.slots[0];
      for (const s of this.slots) {
        if (!s.used) {
          slot = s;
          break;
        }
        if (s.stamp < slot.stamp) slot = s;
      }
      slot.bruise = 0;
      slot.seed = Math.random() * 6.28;
    }
    slot.used = true;
    slot.stamp = ++this.stampN;
    slot.c.copy(c);
    slot.n.copy(n);
    slot.t.copy(t);
    slot.size = size;
    slot.mirror = mirror;
    slot.hand = 0;
    slot.bruise = Math.min(M.bruiseMax, slot.bruise + strength * M.bruisePerHit);
    slot.bruiseAge = 0;
    return slot.bruise;
  }

  update(dt: number) {
    const M = tuning.marks;
    const U = this.uniforms;
    for (let i = 0; i < MARK_COUNT; i++) {
      const s = this.slots[i];
      const P = U.uMarkP.value[i];
      if (!s.used) {
        P.set(0, 0, 0, 0);
        continue;
      }
      s.hand += dt;
      s.bruiseAge += dt;
      const hand = s.hand < M.handTime ? 1 : Math.max(0, 1 - (s.hand - M.handTime) / M.handFade);
      // 멍은 손자국이 가라앉을 무렵 더 짙어지고 오래 남는다
      const b0 = THREE.MathUtils.smoothstep(s.bruise, M.bruiseFrom, M.bruiseFrom + 0.25);
      const bFade = s.bruiseAge < M.bruiseTime ? 1 : Math.max(0, 1 - (s.bruiseAge - M.bruiseTime) / M.bruiseFade);
      const bruise = b0 * bFade * (0.75 + 0.25 * Math.min(1, s.bruiseAge / 0.6));
      // 막 맞았을 때 확 부었다가 가라앉는다
      const pop = s.hand < 0.08 ? s.hand / 0.08 : Math.exp(-(s.hand - 0.08) * 1.5);
      const swell = M.swell * s.size * (hand * (0.35 + 0.65 * pop) + bruise * 0.6);
      if (hand <= 0 && bruise <= 0) {
        s.used = false;
        P.set(0, 0, 0, 0);
        continue;
      }
      U.uMarkC.value[i].set(s.c.x, s.c.y, s.c.z, s.size);
      U.uMarkN.value[i].set(s.n.x, s.n.y, s.n.z, s.mirror);
      U.uMarkT.value[i].set(s.t.x, s.t.y, s.t.z, s.seed);
      if (tuning.fx.decals) P.set(hand, bruise, 0.26 + 0.14 * Math.min(1, s.bruise / M.bruiseMax), swell);
      else P.set(0, 0, 0, 0);
    }
  }

  clear() {
    this.blood.clear();
    for (const s of this.slots) s.used = false;
    for (const P of this.uniforms.uMarkP.value) P.set(0, 0, 0, 0);
  }

  // 몸 재질(툰): 색에 자국을 칠하고, 정점을 부풀린다
  patchBody(mat: THREE.MeshToonMaterial) {
    const U = this.uniforms;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U, bloodUniforms(this.blood));
      sh.vertexShader =
        GLSL_COMMON +
        GLSL_SWELL +
        'varying vec3 vBindPos;\nvarying vec3 vBindNrm;\n' +
        sh.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vBindPos = position;
          vBindNrm = normal;
          transformed += normal * markSwell(position, normal);`,
        );
      sh.fragmentShader =
        GLSL_COMMON +
        GLSL_FRAG +
        BLOOD.head +
        sh.fragmentShader
          .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb = applyMarks(diffuseColor.rgb);\n' + BLOOD.body)
          .replace('#include <opaque_fragment>', BLOOD.out + '\n#include <opaque_fragment>');
    };
    mat.customProgramCacheKey = () => 'body-marks';
  }

  // 외곽선도 같이 부풀려야 부은 자리에서 선이 몸 안으로 파묻히지 않는다
  patchOutlineVertex(sh: { uniforms: Record<string, THREE.IUniform>; vertexShader: string }) {
    sh.uniforms.uMarkC = this.uniforms.uMarkC;
    sh.uniforms.uMarkN = this.uniforms.uMarkN;
    sh.uniforms.uMarkT = this.uniforms.uMarkT;
    sh.uniforms.uMarkP = this.uniforms.uMarkP;
    sh.vertexShader =
      GLSL_COMMON +
      GLSL_SWELL +
      sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n transformed += normal * markSwell(position, normal);');
  }
}
