import * as THREE from 'three';
import type { Input } from '../core/input';
import type { Hands, Key } from './hands';
import { REST_L, REST_R, keyMatrix } from './hands';
import type { Sfx } from '../fx/audio';
import type { CameraFX } from '../fx/shake';
import type { Player } from './controller';
import { toonMesh, toonMat, addOutline } from '../render/toon';
import { tuning } from '../debug/tuning';
import { clamp, damp, rand } from '../core/pool';

// 갤릭서 쥬스 캔: 1 키로 꺼냄 → 우클릭 한 번에 뚜껑 '딱' → 우클릭 꾹 눌러 꿀꺽꿀꺽 → 다 마시면 빠직 찌그러뜨려 뒤로 휙 → 기운이 돎
// 개수는 일단 무한. 집어넣어도 딴 상태·마신 양은 그대로 기억한다

const OUTLINE = 0.0055; // 손과 같은 굵기
const H = 0.13; // 캔 높이
const HALF = H / 2;
// 캔은 왼손 장갑 기준으로 손바닥 쪽(-y)에 붙는다. 캔 축(+y)은 장갑의 +x(손가락에 수직, 손바닥에 나란히)
// → 장갑을 z축으로 90° 세우면 캔이 똑바로 선다
// 든 모습은 손 닿음 계산 전 자리·굽힘 그대로(사용자: 그게 더 자연스러움)
const CAN_POS = new THREE.Vector3(0, -0.081, -0.072);
const TOP_LOCAL = new THREE.Vector3(HALF, -0.081, -0.072); // 장갑 기준 캔 윗면 가운데
// 찌그러뜨릴 때 캔은 손가락에 밀려 주먹 안 빈 공간(손바닥과 굽은 손가락 사이)의 한가운데로 몰린다.
// 주먹은 끝까지 쥐고(CRUSH), 그만큼 캔은 치약처럼 주먹 양옆(검지 쪽·새끼 쪽 = 캔 축 방향)으로 밀려 나온다
const ROOM_STEP = 0.02;
const FIST = 1.25; // 꽉 쥔 굽힘(사용자: 끝까지 꽉 쥐어야). 다 쥐면 주먹 속 캔 가운데는 장갑 속에 숨을 만큼 가늘어진다
const BAND = 0.074; // 손가락이 덮는 캔 길이(축 방향 반폭). 바깥은 주먹 밖
const GRIP = 0.62; // 캔을 든 손가락 굽힘

// 캔을 든 자세: 손바닥이 안쪽, 윗면이 살짝 보이게 앞으로 기울임
const HOLD_CAN: Key = { t: 1, p: [-0.2, -0.17, -0.46], r: [0.3, -0.1, Math.PI / 2], c: GRIP };
// 찌그러뜨릴 때: 꽉 쥐되 주먹 끝까지는 아님(손가락이 구겨진 허리에 닿는 정도)
const CRUSH: Key = { ...HOLD_CAN, c: FIST };
// 빠직 하기 전: 힘을 주며 버티는 동안
// 던지기: 빠직(0.32초) 뒤 주먹이 다 닫히자마자 시작(텀이 있으면 어색함). 휘두르기 길이·놓는 순간(비율)
const TOSS_START = 0.4;
const TOSS_DUR = 0.5;
const TOSS_RELEASE = 0.62;
// 뚜껑 따기(우클릭 한 번, 길이 tuning.juice.popTime). 단계는 길이에 대한 비율
// 손이 캔 윗면 높이로 옆에서 들어와 손등이 위로 엎어 덮는다. 손가락은 다 같이 굽고(검지는 갈고리), 엄지는 캔 옆면에 받침
// 다가가기 → 걸기(검지 끝이 따개 고리 밑으로) → 힘주기(손 전체가 조금씩 더 말리며 덜덜, 따개 조금 들림, 캔·왼손 딸려 올라감) → 딱(따개 끝까지 세움) → 잠깐 머묾 → 빠지기
const POP_HOOK = 0.34;
const POP_SNAP = 0.68;
const POP_AWAY = 0.84;
// 따개 고리가 있는 쪽(캔 기준 z). 구멍은 반대편 → 고리는 먼 쪽, 구멍은 플레이어(입) 쪽
const TAB_DIR = -1;
const HOLE_R = 0.0106; // 딴 구멍 반지름(가로). 세로(고리 쪽 방향)는 HOLE_Z배
const HOLE_Z = 1.2;
const LID_Y = 0.1252 - HALF; // 스코어 판 자리 높이(뚜껑 윗면 0.125보다 0.2mm 위)
const GROOVE_Y = 0.1251 - HALF; // 따개·구멍 둘레 홈 띠 높이(뚜껑 윗면 0.1mm 위)
const LID_COLOR = 0xe2cf96; // 캔 셰이더의 uLid와 같은 색
// 스코어 판(따지는 쇠판): 반지름 비율(HOLE_R 기준 타원)과 높이(m). 가운데가 살짝 볼록하고 가장자리는 홈으로 내려간다
const SCORE_PANEL: [number, number][] = [[0, 0.001], [0.5, 0.0009], [0.78, 0.0007], [0.91, 0.00035], [0.98, 0.00004]];
// 판 둘레의 홈 바깥벽과 얕은 턱(움직이지 않음). 바깥 끝은 뚜껑 면에 닿는다
const SCORE_RIM: [number, number][] = [[0.99, 0.00002], [1.05, 0.0009], [1.13, 0.00025], [1.22, -0.00015]];
const PANEL_CRACK = 0.035; // 칙: 판이 경첩(따개 쪽) 기준으로 내려앉는 각도
const PANEL_ROLL = 0.06; // 칙: 왼쪽이 더 내려앉게 기울임 → 왼쪽·플레이어 쪽 가장자리에 까만 틈
const PANEL_IN = 1.4; // 딸깍: 캔 안으로 꺾여 들어간 각도(여기까지 가면 숨김)

// 따개·구멍 둘레 홈: 둘 다 감싸는 길쭉한 타원 띠. 뚜껑은 몸통과 한 덩어리라 실제로 파면 가려 안 보이므로
// 위치는 뚜껑 위 0.1mm로 평평하게 두고 법선만 깊이 GROOVE_D의 U자 홈처럼 꺾는다(툰 명암은 법선으로만 정해짐)
const GROOVE = { a: 0.019, b: 0.029, zc: 0.001 * -TAB_DIR, w: 0.0013, d: 0.0008 }; // 반폭(x)·반길이(z)·가운데·홈 반폭·깊이
function grooveGeometry() {
  const SEG = 72;
  const ACROSS = [-1, -0.6, -0.25, 0, 0.25, 0.6, 1];
  const { a, b, zc, w, d } = GROOVE;
  const pos: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < SEG; i++) {
    const t = (i / SEG) * Math.PI * 2;
    const px = a * Math.cos(t);
    const pz = zc + b * Math.sin(t);
    let nx = Math.cos(t) / a;
    let nz = Math.sin(t) / b;
    const l = Math.hypot(nx, nz);
    nx /= l;
    nz /= l;
    for (const k of ACROSS) {
      pos.push(px + nx * k * w, 0, pz + nz * k * w);
      const slope = (2 * d * k) / w; // h = -d(1 - k²) 의 기울기
      const n = new THREE.Vector3(-slope * nx, 1, -slope * nz).normalize();
      nrm.push(n.x, n.y, n.z);
    }
  }
  const C = ACROSS.length;
  for (let i = 0; i < SEG; i++) {
    const i2 = (i + 1) % SEG;
    for (let j = 0; j < C - 1; j++) {
      const p0 = i * C + j;
      const p1 = i2 * C + j;
      idx.push(p0, p1, p0 + 1, p1, p1 + 1, p0 + 1); // 윗면이 앞면
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return g;
}

function scoreGeometry(prof: [number, number][]) {
  const SEG = 28;
  const pos: number[] = [];
  const idx: number[] = [];
  for (const [r, h] of prof) {
    for (let i = 0; i < SEG; i++) {
      const a = (i / SEG) * Math.PI * 2;
      pos.push(Math.cos(a) * r * HOLE_R, h, Math.sin(a) * r * HOLE_R * HOLE_Z);
    }
  }
  for (let j = 0; j < prof.length - 1; j++) {
    for (let i = 0; i < SEG; i++) {
      const a = j * SEG + i;
      const b = j * SEG + ((i + 1) % SEG);
      idx.push(a, b, a + SEG, b, b + SEG, a + SEG); // 윗면이 앞면
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
const JET_A = Math.PI + 0.25; // 김이 나오는 자리(금의 왼쪽 끝 근처)
const FIZZ = 32; // 탄산 물보라 방울 풀: 앞 20개는 딱 할 때 물보라, 뒤 12개는 틈새로 뿜는 김
const JET0 = 20;
// 힘주다 따개가 살짝 들려 틈새로 김이 '칙' 새는 때(길이 비율), 놓은 따개가 떨어지기 시작하는 때, 다 떨어져 누운 각도
const POP_CRACK = 0.53;
const JET_T = 0.06; // 김은 아주 짧게 '칙'
const TAB_DROP = 0.74;
const TAB_REST = 0.2;
const SQUEEZE: Key = { ...HOLD_CAN, c: 1.3 };
// 화면 아래(꺼내고 넣을 때 지나는 자리)
const OFF: Key = { t: 0.45, p: [-0.22, -0.62, -0.4], r: [0.6, -0.1, Math.PI / 2], c: GRIP, hold: true };

type State = 'off' | 'raise' | 'out' | 'lower' | 'finish';

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);
const _sc = new THREE.Vector3();

// 몸통 무늬: 원통 둘레 좌표(호 길이, 높이)에 번개·주먹을 거리 함수로 그린다 → 해상도 없이 또렷한 선
const canCrushed = { value: 0 };
const CAN_GLSL = /* glsl */ `
  varying vec3 vCan;
  uniform vec3 uRed, uGold, uLid, uInk, uCream;
  uniform float uCrushed; // 1 = 찌그러지는 중: 얹어 둔 구멍·홈 조각 대신 여기서 칠한다
  const vec2 BOLT[7] = vec2[7](
    vec2(-0.0066, 0.0198), vec2(0.0099, 0.0198), vec2(0.0022, 0.0033), vec2(0.0121, 0.0033),
    vec2(-0.0088, -0.022), vec2(-0.0011, -0.0033), vec2(-0.011, -0.0033)
  );
  float sdPoly(vec2 p) {
    float d = dot(p - BOLT[0], p - BOLT[0]);
    float s = 1.0;
    for (int i = 0, j = 6; i < 7; j = i, i++) {
      vec2 e = BOLT[j] - BOLT[i];
      vec2 w = p - BOLT[i];
      vec2 b = w - e * clamp(dot(w, e) / dot(e, e), 0.0, 1.0);
      d = min(d, dot(b, b));
      bvec3 c = bvec3(p.y >= BOLT[i].y, p.y < BOLT[j].y, e.x * w.y > e.y * w.x);
      if (all(c) || all(not(c))) s *= -1.0;
    }
    return s * sqrt(d);
  }
  float sdRBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }
  // 그림 하나: 채움 색 + 검은 테두리
  vec3 ink(vec3 base, vec3 fill, float d, float edge) {
    float aa = max(fwidth(d), 1e-5);
    base = mix(base, uInk, 1.0 - smoothstep(-aa, aa, d - edge));
    return mix(base, fill, 1.0 - smoothstep(-aa, aa, d));
  }
  // 펜으로 그린 만화 주먹(정면): 키가 다른 손가락 4개 + 아래 검은 그림자 덩어리 + 가로로 감은 엄지 + 마디 빗금·주름
  float seg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
  }
  float finger(vec2 u, vec2 c, vec2 h, float tilt) {
    vec2 p = u - c;
    float s = sin(tilt), co = cos(tilt);
    return sdRBox(vec2(co * p.x + s * p.y, -s * p.x + co * p.y), h, 0.17);
  }
  // 짧은 펜 선 n개: 가운데 c, 선 방향 dir, 선끼리 간격 off, 반길이 len
  float hatch(vec2 u, vec2 c, vec2 dir, vec2 off, float len, int n) {
    float d = 1e3;
    for (int i = 0; i < 5; i++) {
      if (i >= n) break;
      vec2 m = c + off * (float(i) - float(n - 1) * 0.5);
      d = min(d, seg(u, m - dir * len, m + dir * len));
    }
    return d;
  }
  vec3 penLine(vec3 c, float d, float w) {
    float a = max(fwidth(d), 1e-5);
    return mix(c, uInk, 1.0 - smoothstep(w - a, w + a, d));
  }
  // 손으로 그린 듯 테두리를 살짝 울퉁불퉁하게
  float wob(vec2 u) {
    return 0.011 * (sin(u.x * 23.0 + u.y * 7.0) + sin(u.y * 31.0 - u.x * 11.0));
  }
  vec3 fist(vec3 c, vec2 q) {
    vec2 u = q / 0.024; // 그림 단위(주먹 폭 약 2)
    // 손가락: 가운데, 반폭·반높이, 기울기 (왼쪽부터 검지). 서로 겹쳐 사이엔 가는 금만
    vec2 FC[4] = vec2[4](vec2(-0.53, 0.17), vec2(-0.06, 0.19), vec2(0.37, 0.08), vec2(0.77, -0.02));
    vec2 FH[4] = vec2[4](vec2(0.29, 0.5), vec2(0.25, 0.66), vec2(0.23, 0.66), vec2(0.23, 0.56));
    float FT[4] = float[4](0.08, 0.02, -0.04, -0.12);
    float w = wob(u);
    float df[4];
    float sil = 1e3;
    for (int i = 0; i < 4; i++) {
      df[i] = finger(u, FC[i], FH[i], FT[i]) + w;
      sil = min(sil, df[i]);
    }
    float th = sdRBox(u - vec2(-0.38, -0.58), vec2(0.4, 0.19), 0.16) + w;
    // 손가락 밑 그늘진 손바닥: 검게 칠한 덩어리(오른쪽 아래 모서리는 비스듬히 깎음)
    float mass = sdRBox(u - vec2(-0.25, -0.5), vec2(0.72, 0.33), 0.2);
    mass = max(mass, dot(u - vec2(0.2, -0.85), vec2(0.42, -0.91))) + w;
    sil = min(min(sil, th), mass);
    float a = max(fwidth(sil), 1e-5);
    c = mix(c, uInk, 1.0 - smoothstep(0.08 - a, 0.08 + a, sil));
    // 손가락: 왼쪽부터 차례로 덮어 칠한다 → 사이에 검은 금. 금은 아래로 갈수록 굵어짐(그늘)
    for (int i = 0; i < 4; i++) {
      float e = 0.028 + 0.07 * clamp(0.35 - (u.y - FC[i].y) / FH[i].y * 0.65, 0.0, 1.0);
      c = ink(c, uCream, df[i] + e, e);
    }
    c = ink(c, uCream, th + 0.04, 0.04);
    // 엄지 손톱: 왼쪽이 트인 테두리
    vec2 nq = u - vec2(-0.17, -0.61);
    if (nq.x > -0.12) c = penLine(c, abs(sdRBox(nq, vec2(0.17, 0.1), 0.08)) + w * 0.5, 0.024);
    // 마디 빗금(위쪽)과 주름(아래쪽 짧은 가로선), 검지 왼쪽 그늘 선
    vec2 sl = normalize(vec2(0.42, -0.9));
    float h = hatch(u, vec2(-0.16, 0.6), sl, vec2(0.05, 0.012), 0.09, 5);
    h = min(h, hatch(u, vec2(0.25, 0.48), sl, vec2(0.05, 0.012), 0.075, 4));
    h = min(h, hatch(u, vec2(0.67, 0.3), sl, vec2(0.05, 0.01), 0.055, 3));
    h = min(h, hatch(u, vec2(-0.5, 0.55), normalize(vec2(1.0, -0.5)), vec2(0.0, 0.05), 0.05, 2));
    vec2 dx = normalize(vec2(1.0, 0.08)), dy = vec2(0.01, 0.05);
    h = min(h, hatch(u, vec2(-0.6, -0.2), dx, dy, 0.08, 2));
    h = min(h, hatch(u, vec2(-0.1, -0.36), dx, dy, 0.08, 3));
    h = min(h, hatch(u, vec2(0.34, -0.46), dx, dy, 0.07, 2));
    h = min(h, hatch(u, vec2(0.74, -0.44), dx, dy, 0.06, 2));
    h = min(h, hatch(u, vec2(-0.62, -0.68), dx, dy, 0.09, 2));
    h = min(h, seg(u, vec2(-0.74, 0.12), vec2(-0.7, -0.2)));
    return penLine(c, h, 0.02);
  }
  vec3 canColor(vec3 p) {
    float y = p.y + ${HALF.toFixed(3)};
    float r = length(p.xz);
    if (y > 0.1245 && r < 0.034) {
      if (uCrushed < 0.5) return uLid;
      // 찌그러질 땐 뚜껑을 따라 구겨지게 구멍·홈을 직접 칠한다(얹은 조각은 평평해서 떠 보였음)
      vec2 hq = vec2(p.x / ${(HOLE_R * 0.97).toFixed(5)}, (p.z - ${(-0.012 * TAB_DIR).toFixed(5)}) / ${(HOLE_R * 0.97 * HOLE_Z).toFixed(5)});
      float hd = (length(hq) - 1.0) * ${(HOLE_R * 0.97).toFixed(5)};
      float ha = max(fwidth(hd), 1e-5);
      vec2 gq = vec2(p.x / ${(GROOVE.a).toFixed(5)}, (p.z - ${(GROOVE.zc).toFixed(5)}) / ${(GROOVE.b).toFixed(5)});
      float gd = abs((length(gq) - 1.0) * ${(GROOVE.a).toFixed(5)}) - 0.0006;
      float ga = max(fwidth(gd), 1e-5);
      vec3 lc = mix(uLid * 0.78, uLid, smoothstep(-ga, ga, gd));
      return mix(vec3(0.165, 0.043, 0.055), lc, smoothstep(-ha, ha, hd));
    }
    float aa = max(fwidth(y), 1e-5);
    // 위아래 테 + 가는 금색 줄
    float gold = max(1.0 - smoothstep(0.012 - aa, 0.012 + aa, y), smoothstep(0.112 - aa, 0.112 + aa, y));
    gold = max(gold, 1.0 - smoothstep(0.0022 - aa, 0.0022 + aa, abs(y - 0.024)));
    gold = max(gold, 1.0 - smoothstep(0.0022 - aa, 0.0022 + aa, abs(y - 0.104)));
    vec3 c = mix(uRed, uGold, gold);
    if (y < 0.03 || y > 0.098) return c;
    // 둘레를 4칸으로: 번개 / 주먹이 번갈아
    float a = atan(p.z, p.x);
    float k = floor(a / 1.5708 + 0.5);
    vec2 q = vec2((a - k * 1.5708) * 0.047, y - 0.064);
    if (mod(k, 2.0) < 0.5) return ink(c, uGold, sdPoly(q), 0.0014);
    return fist(c, q);
  }
`;

function canMaterial() {
  const m = new THREE.MeshToonMaterial({ color: 0xffffff });
  const col = (h: number) => ({ value: new THREE.Color(h) });
  const u = { uRed: col(0xe3202a), uGold: col(0xffc22e), uLid: col(0xe2cf96), uInk: col(0x15151a), uCream: col(0xfff8ea) };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u, { uCrushed: canCrushed });
    // 무늬는 찌그러지기 전 원래 좌표(rest)로 칠한다 → 찌그러져도 무늬가 표면에 붙어 같이 구겨진다
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCan;\nattribute vec3 rest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCan = rest;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + CAN_GLSL)
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = canColor(vCan);');
  };
  m.customProgramCacheKey = () => 'juiceCan';
  return m;
}

// 통통한 카툰 캔: 배가 볼록하고 어깨가 둥글게 좁아지며 윗면은 테 안쪽으로 살짝 들어감
function canGeometry() {
  const pts = [
    [0, 0.003], [0.033, 0], [0.039, 0.004], [0.042, 0.012], [0.047, 0.028], [0.0485, 0.065],
    [0.047, 0.1], [0.042, 0.116], [0.037, 0.123], [0.038, 0.128], [0.036, 0.13], [0.033, 0.125], [0, 0.125],
  ];
  // 손가락 자국이 또렷하게 파이도록 옆면을 촘촘히(약 4mm 간격) 나눈다
  const out: THREE.Vector2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    if (i > 0) {
      const [px, py] = pts[i - 1];
      const n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / 0.004));
      for (let k = 1; k < n; k++) out.push(new THREE.Vector2(px + ((x - px) * k) / n, py + ((y - py) * k) / n - HALF));
    }
    out.push(new THREE.Vector2(x, y - HALF));
  }
  return new THREE.LatheGeometry(out, 40);
}

// 손가락·엄지·손바닥을 캔 기준 좌표의 캡슐(양 끝 반지름이 다른 막대) 몇 개로 본다
interface Capsule {
  a: THREE.Vector3;
  b: THREE.Vector3;
  ra: number;
  rb: number;
}
const PAD = 0.006; // 장갑·캔 외곽선 두께만큼 더 띄움
const MIN_R = 0.003; // 아무리 쥐어도 캔 축을 넘어가지는 않는다
const SAMPLES = [0, 0.3, 0.6, 0.85, 1];
const _m4 = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

export interface JuiceDeps {
  input: Input;
  hands: Hands;
  sfx: Sfx;
  cam: CameraFX;
  player: Player;
  canStart: () => boolean; // 꺼낼 수 있나(손이 비었고 기운이 아직 없음)
  onDrunk: () => void; // 다 마셨다 → 기운이 돈다
}

export class JuiceCan {
  private state: State = 'off';
  private t = 0;
  private opened = false;
  private progress = 0; // 마신 양 0~1
  private gulped = 0;
  private popT = -1; // 뚜껑 따는 중
  private tabAngle = 0; // 따개 들린 각도
  private tabVel = 0; // 놓은 따개가 떨어지는 속도
  private clacked = false;
  private cracked = false; // 힘줘서 스코어 판이 살짝 내려앉음(칙)
  private readonly lidHole = new THREE.Group(); // 구멍·스코어 판 묶음(찌그러질 때 같이 끌려감)
  private readonly panelPivot = new THREE.Group(); // 스코어 판 경첩(따개 쪽 가장자리)
  private panelAng = 0;
  private readonly groove: THREE.Mesh;
  private panelRoll = 0;
  private jetT = -1; // 틈새로 김 뿜는 중(초)
  private jetI = 0;
  private readonly popHold: Key = { ...HOLD_CAN, p: [...HOLD_CAN.p] }; // 따는 동안 왼손(힘주면 딸려 올라감)
  private readonly fizz: THREE.InstancedMesh;
  private readonly fz = Array.from({ length: FIZZ }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), age: 1, life: 1, size: 0 }));
  private liftT = 0; // 입으로 가져가는 중
  private tossT = -1;
  private crushT = -1;
  private bounce = 0;
  private bounceV = 0;
  private readonly drinkKey: Key = { t: 1, p: [0, 0, 0], r: [0, 0, Math.PI / 2], c: GRIP };
  private readonly tossVel = new THREE.Vector3();
  private readonly spin = new THREE.Vector3();

  readonly can = new THREE.Group();
  private readonly body: THREE.Mesh;
  private readonly tabPivot = new THREE.Group();
  private readonly hole: THREE.Mesh;
  private readonly ring: THREE.Mesh;
  private readonly top = new THREE.Object3D();
  // 손에 쥐어 찌그러짐: 손가락이 눌러 들어온 자리의 꼭짓점을 캔 축 쪽으로 밀어 넣는다(한 번 들어가면 그대로)
  private readonly base: Float32Array; // 원래 꼭짓점
  private readonly outlineGeo: THREE.BufferGeometry;
  private readonly outlineMap: Int32Array; // 외곽선 꼭짓점 → 몸통 꼭짓점
  private readonly caps: Capsule[] = [];
  private nCaps = 0;
  private squeezing = false;
  private dented = false;
  private readonly contact: number[] = []; // 손가락(0~2)·엄지(3)마다 멀쩡한 캔에 딱 닿는 굽힘
  private readonly core: number[] = []; // 엄지(3)는 찌그러뜨릴 때도 이 굽힘에서 멈춤
  private room: number[] = []; // 굽힘마다 주먹 안 빈 공간의 한가운데와 너비(장갑 기준 y, z, 반지름), roomC0부터 ROOM_STEP 간격
  private roomC0 = 0;
  private readonly wrinkle = new Float32Array(10); // 캔마다 주름 모양(둘레·높이 방향 횟수, 위상)

  constructor(private d: JuiceDeps) {
    this.body = new THREE.Mesh(canGeometry(), canMaterial());
    const outline = addOutline(this.body, OUTLINE);
    this.outlineGeo = outline.geometry;
    const bp = this.body.geometry.getAttribute('position') as THREE.BufferAttribute;
    const op = this.outlineGeo.getAttribute('position') as THREE.BufferAttribute;
    bp.setUsage(THREE.DynamicDrawUsage);
    op.setUsage(THREE.DynamicDrawUsage);
    this.base = (bp.array as Float32Array).slice();
    this.body.geometry.setAttribute('rest', new THREE.BufferAttribute(this.base.slice(), 3));
    // 외곽선은 이음매 꼭짓점을 합친 따로 된 지오메트리 → 같은 자리 몸통 꼭짓점을 미리 짝지어 둔다
    this.outlineMap = new Int32Array(op.count);
    const key = (x: number, y: number, z: number) => `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
    const idx = new Map<string, number>();
    for (let i = 0; i < bp.count; i++) idx.set(key(bp.getX(i), bp.getY(i), bp.getZ(i)), i);
    for (let j = 0; j < op.count; j++) {
      let i = idx.get(key(op.getX(j), op.getY(j), op.getZ(j)));
      if (i === undefined) {
        let best = Infinity;
        for (let q = 0; q < bp.count; q++) {
          const d = (bp.getX(q) - op.getX(j)) ** 2 + (bp.getY(q) - op.getY(j)) ** 2 + (bp.getZ(q) - op.getZ(j)) ** 2;
          if (d < best) (best = d), (i = q);
        }
      }
      this.outlineMap[j] = i!;
    }
    for (let i = 0; i < 24; i++) this.caps.push({ a: new THREE.Vector3(), b: new THREE.Vector3(), ra: 0, rb: 0 });
    this.solveContact();
    // 탄산 물보라: 하얀 작은 방울(인스턴스 1, 외곽선 없음). 안 쓰는 건 크기 0
    this.fizz = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), toonMat(0xf6fbff), FIZZ);
    this.fizz.frustumCulled = false;
    this.fizz.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < FIZZ; i++) this.fizz.setMatrixAt(i, _m4.makeScale(0, 0, 0));
    d.hands.rig.add(this.fizz);
    this.can.add(this.body);
    // 따개: 납작한 고리. 꼭지(가운데) 기준으로 들린다
    const ring = new THREE.TorusGeometry(0.0105, 0.0032, 6, 18).rotateX(Math.PI / 2).scale(1, 0.6, 1.25);
    const tab = toonMesh(ring, 0xd8d2c4, { outline: OUTLINE * 0.6, cast: false, receive: false });
    tab.position.set(0, 0.0015, 0.011 * TAB_DIR);
    this.ring = tab;
    this.tabPivot.add(tab);
    this.tabPivot.position.set(0, 0.126 - HALF, 0);
    this.can.add(this.tabPivot);
    // 딴 구멍 자리: 따개 반대편. 바깥 끝이 뚜껑 가장자리(반지름 3.3cm)에서 8mm 넘게 안쪽에 오게
    // (가까이 가면 비스듬히 볼 때 테두리를 넘어 삐져나와 보였음)
    this.lidHole.position.set(0, LID_Y, -0.012 * TAB_DIR);
    this.can.add(this.lidHole);
    // 까만 속: 스코어 판보다 조금 작고 낮게. 판이 내려앉아 이보다 낮아진 곳만 까맣게 드러난다
    this.hole = new THREE.Mesh(new THREE.CircleGeometry(HOLE_R * 0.97, 24).rotateX(-Math.PI / 2).scale(1, 1, HOLE_Z), new THREE.MeshBasicMaterial({ color: 0x2a0b0e }));
    this.hole.position.y = -0.0001;
    this.lidHole.add(this.hole);
    // 스코어 판 + 둘레 홈·턱. 캔 몸통처럼 그라디언트 맵 없는 툰(뚜껑과 같은 명암)
    const lidMat = new THREE.MeshToonMaterial({ color: LID_COLOR });
    this.lidHole.add(new THREE.Mesh(scoreGeometry(SCORE_RIM), lidMat));
    const hinge = TAB_DIR * HOLE_R * HOLE_Z;
    this.panelPivot.position.z = hinge;
    const panel = new THREE.Mesh(scoreGeometry(SCORE_PANEL), lidMat);
    panel.position.z = -hinge;
    this.panelPivot.add(panel);
    this.lidHole.add(this.panelPivot);
    // 따개·구멍 둘레 홈
    this.groove = new THREE.Mesh(grooveGeometry(), lidMat);
    this.groove.position.y = GROOVE_Y;
    this.can.add(this.groove);
    this.top.position.set(0, HALF, 0);
    this.can.add(this.top);
    this.attach();
  }

  get busy() {
    return this.state !== 'off';
  }

  private attach() {
    const c = this.can;
    this.d.hands.left.root.add(c);
    c.position.copy(CAN_POS);
    c.rotation.set(0, 0, -Math.PI / 2);
    c.scale.setScalar(1);
    this.undent();
    this.squeezing = false;
    c.visible = false;
    this.tabAngle = this.opened ? TAB_REST : 0;
    this.tabVel = 0;
    this.panelAng = this.opened ? PANEL_IN : 0;
    this.panelRoll = 0;
    this.syncLid();
  }

  // 찌그러진 캔을 새 캔으로
  private undent() {
    if (!this.dented) return;
    this.dented = false;
    const pos = this.body.geometry.getAttribute('position') as THREE.BufferAttribute;
    (pos.array as Float32Array).set(this.base);
    this.placeLid(0, 0, 1, 1);
    this.syncDents();
  }

  // 따개·구멍도 캔 몸통과 같이 끌려가고 홀쭉해진다
  private placeLid(lx: number, lz: number, sr: number, sy: number) {
    this.tabPivot.position.set(lx, (0.126 - HALF) * sy, lz);
    this.tabPivot.scale.setScalar(sr);
    this.lidHole.position.set(lx, (LID_Y + HALF) * sy - HALF, lz - 0.012 * TAB_DIR * sr);
    this.groove.position.set(lx, (GROOVE_Y + HALF) * sy - HALF, lz);
    this.groove.scale.setScalar(sr);
    this.lidHole.scale.setScalar(sr);
  }

  private syncDents() {
    // 찌그러지면 평평하게 얹은 구멍·쇠판·홈 조각은 숨기고 캔 셰이더가 뚜껑에 직접 칠한다
    canCrushed.value = this.dented ? 1 : 0;
    this.lidHole.visible = !this.dented;
    this.groove.visible = !this.dented;
    const bp = this.body.geometry.getAttribute('position') as THREE.BufferAttribute;
    const op = this.outlineGeo.getAttribute('position') as THREE.BufferAttribute;
    const b = bp.array as Float32Array;
    const o = op.array as Float32Array;
    const map = this.outlineMap;
    for (let j = 0; j < map.length; j++) {
      const i = map[j] * 3;
      o[j * 3] = b[i];
      o[j * 3 + 1] = b[i + 1];
      o[j * 3 + 2] = b[i + 2];
    }
    bp.needsUpdate = true;
    op.needsUpdate = true;
    this.body.geometry.computeVertexNormals();
    this.outlineGeo.computeVertexNormals();
  }

  // 지금 왼손(손가락 3개·엄지·손바닥)을 캔 기준 좌표의 캡슐들로. 지난 프레임에 그린 행렬 그대로라 손과 캔이 서로 맞는다
  private gatherHand() {
    const hand = this.d.hands.left;
    // 손 행렬은 그릴 때 갱신된다 → 이번 프레임 손 자세로 지금 갱신(빠르게 쥘 때 한 프레임 늦으면 손가락이 캔을 뚫고 지나감)
    hand.root.updateWorldMatrix(true, true);
    _inv.copy(this.can.matrixWorld).invert();
    this.nCaps = 0;
    for (const f of hand.fingers) this.addFinger(f.bender);
    this.addFinger(hand.thumbBend);
    // 손바닥: 납작한 구(반지름 x 6.4, y 3.4, z 5.7cm, 손목에서 6.1cm 앞) → 가로·세로 막대 두 개
    _m4.multiplyMatrices(_inv, hand.root.matrixWorld);
    const r = 0.034 + PAD;
    this.addCap(_a.set(-0.03, 0, -0.061).applyMatrix4(_m4), _b.set(0.03, 0, -0.061).applyMatrix4(_m4), r, r);
    this.addCap(_a.set(0, 0, -0.084).applyMatrix4(_m4), _b.set(0, 0, -0.038).applyMatrix4(_m4), r, r);
  }

  private addFinger(f: { len: number; mesh: THREE.Object3D; center(d: number, out: THREE.Vector3): THREE.Vector3; radiusAt(d: number): number }) {
    _m4.multiplyMatrices(_inv, f.mesh.matrixWorld);
    let prevR = 0;
    for (let i = 0; i < SAMPLES.length; i++) {
      const d = SAMPLES[i] * f.len;
      f.center(d, _b).applyMatrix4(_m4);
      const r = f.radiusAt(d) + PAD;
      if (i > 0) this.addCap(_a, _b, prevR, r);
      _a.copy(_b);
      prevR = r;
    }
    // 손끝 둥근 부분
    f.center(f.len + f.radiusAt(f.len) * 0.5, _b).applyMatrix4(_m4);
    this.addCap(_a, _b, prevR, prevR * 0.8);
  }

  private addCap(a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number) {
    const c = this.caps[this.nCaps++];
    c.a.copy(a);
    c.b.copy(b);
    c.ra = ra;
    c.rb = rb;
  }

  // 손 속에 들어간 캔 꼭짓점을 캔 축 쪽(안쪽)으로 손 표면 밖까지 밀어 넣는다
  // 언제나 안쪽으로만 밀어서, 손가락이 한 프레임에 깊이 들어와도 캔이 손등 쪽으로 튀어나오지 않는다
  private dent() {
    const pos = this.body.geometry.getAttribute('position') as THREE.BufferAttribute;
    const a = pos.array as Float32Array;
    // 쥔 만큼(k) 손가락이 감싼 가운데(축 방향 ±BAND)는 주먹 안 빈 공간(손바닥과 굽은 손가락 사이)의 한가운데로 끌려가
    // 그 너비만큼 홀쭉해지고, 밀려난 만큼 캔이 축 방향으로 늘어나 양 끝이 주먹 밖으로 구겨진 채 굵게 삐져나온다.
    // 그래도 손가락·엄지·손바닥에 걸리는 곳은 한가운데 쪽으로 밀어 자국을 낸다. 매번 원래 모양에서 다시 계산
    const J = tuning.juice;
    const c = this.d.hands.left.fingers[1].curl;
    const k = clamp((c - GRIP) / (FIST - GRIP), 0, 1);
    const tab = this.room;
    const n = tab.length / 3;
    const u = clamp((c - this.roomC0) / ROOM_STEP, 0, n - 1.001);
    const i0 = Math.floor(u), fr = u - i0;
    const at = (o: number) => tab[i0 * 3 + o] + (tab[i0 * 3 + 3 + o] - tab[i0 * 3 + o]) * fr;
    const lx = -(at(0) - CAN_POS.y) * k, lz = (at(1) - CAN_POS.z) * k;
    // 주먹 속 굵기: 남은 공간 너비(다 쥐면 거의 0 → 손가락 사이로 살짝만 보임)
    const rBand = 1 + (clamp(at(2), 0.004, 0.048) / 0.048 - 1) * Math.min(1, k * 1.5);
    const rEnd = 1 - J.endSquash * k; // 삐져나온 끝 굵기
    const stretch = 1 + J.squeezeOut * k; // 축 방향으로 늘어남
    const b = this.base;
    const W = this.wrinkle;
    for (let i = 0; i < a.length; i += 3) {
      const x = b[i], y0 = b[i + 1], z = b[i + 2];
      const y = y0 * stretch;
      const ang = Math.atan2(z, x);
      // 주먹 안(0) ↔ 밖(1)
      const t = clamp((Math.abs(y) - BAND) / 0.014, 0, 1);
      const out = t * t * (3 - 2 * t);
      // 쭈글쭈글: 방향·간격이 다른 접힘 세 겹. |sin|이라 골은 날카롭게 안으로 꺾이고 마루는 둥글다. 캔마다 무작위
      const crease =
        0.5 * Math.abs(Math.sin(W[0] * ang + W[1] * y0 + W[2])) +
        0.3 * Math.abs(Math.sin(W[3] * ang - W[4] * y0 + W[5])) +
        0.2 * Math.abs(Math.sin(W[6] * ang + W[7] * y0 + W[8]));
      const f = (rBand + (rEnd - rBand) * out) * (1 - k * J.wrinkle * (1 - crease));
      // 한쪽(손바닥 쪽)으로 더 납작하게
      a[i] = x * f * (1 - J.flatten * k) + lx;
      // 테가 비뚤게 휨
      a[i + 1] = y + k * 0.008 * Math.sin(ang * 2 + W[9]) * (y0 / HALF);
      a[i + 2] = z * f + lz;
    }
    const sr = rEnd;
    this.placeLid(lx, lz, sr, stretch);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < a.length; i += 3) {
        let x = a[i] - lx;
        const y = a[i + 1];
        let z = a[i + 2] - lz;
        let rho = Math.hypot(x, z);
        if (rho <= MIN_R + 1e-5) continue;
        for (let k = 0; k < this.nCaps; k++) {
          const cp = this.caps[k];
          const ax = cp.a.x - lx, az = cp.a.z - lz;
          const ex = cp.b.x - cp.a.x, ey = cp.b.y - cp.a.y, ez = cp.b.z - cp.a.z;
          const ee = ex * ex + ey * ey + ez * ez;
          let t = ee > 1e-10 ? ((x - ax) * ex + (y - cp.a.y) * ey + (z - az) * ez) / ee : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const R = cp.ra + (cp.rb - cp.ra) * t;
          const wx = x - (ax + ex * t), wy = y - (cp.a.y + ey * t), wz = z - (az + ez * t);
          const ww = wx * wx + wy * wy + wz * wz;
          if (ww >= R * R) continue;
          // 캔 축 쪽으로 움직여 이 구 밖으로 나가는 거리
          const nx = x / rho, nz = z / rho;
          const wr = wx * nx + wz * nz;
          const push = wr + Math.sqrt(Math.max(0, wr * wr - ww + R * R));
          if (push <= 0) continue;
          const r2 = Math.max(MIN_R, rho - push);
          x = nx * r2;
          z = nz * r2;
          rho = r2;
          if (rho <= MIN_R + 1e-5) break;
        }
        a[i] = x + lx;
        a[i + 2] = z + lz;
      }
    }
    this.dented = true;
    this.syncDents();
  }

  // 캔과 손가락은 둘 다 장갑에 붙어 있어 서로 위치가 굽힘 값으로만 정해진다
  // → 손가락·엄지마다 멀쩡한 캔에 딱 닿는 굽힘과, 캔 심에 닿는 굽힘을 처음에 한 번 찾아 둔다(이분 탐색, 장갑 기준 좌표)
  private solveContact() {
    const hand = this.d.hands.left;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const p = new THREE.Vector3();
    const side = hand.side;
    type Bender = { len: number; center(d: number, out: THREE.Vector3, curl?: number, s?: number): THREE.Vector3; radiusAt(d: number): number };
    // 캔 축은 장갑 x축과 나란하고 (y, z) = CAN_POS. 캔 길이 밖(양 끝 너머)은 안 본다
    const hits = (b: Bender, bend: number, rad: number) => {
      for (let i = 1; i <= 10; i++) {
        const d = i === 10 ? b.len + b.radiusAt(b.len) * 0.5 : (i / 9) * b.len;
        b.center(d, p, bend, 0).applyMatrix4(m);
        const r = b.radiusAt(d) + PAD;
        if (Math.abs(p.x - CAN_POS.x) > HALF + r * 0.3) continue;
        if (Math.hypot(p.y - CAN_POS.y, p.z - CAN_POS.z) < rad + r) return true;
      }
      return false;
    };
    const solve = (test: (c: number) => boolean) => {
      let lo = -0.3, hi = 1.3;
      if (!test(hi)) return hi;
      if (test(lo)) return lo;
      for (let i = 0; i < 16; i++) {
        const mid = (lo + hi) / 2;
        if (test(mid)) hi = mid;
        else lo = mid;
      }
      return lo;
    };
    hand.fingers.forEach((f, idx) => {
      const test = (rad: number) => (c: number) => {
        q.setFromEuler(e.set(-c * 0.45, f.spread * (1 - clamp(c, 0, 1) * 0.8), 0));
        m.compose(f.knuckle.position, q, f.knuckle.scale);
        return hits(f.bender, c * 2.3, rad);
      };
      this.contact[idx] = solve(test(0.048));
    });
    const thumb = (rad: number) => (c: number) => {
      const tc = clamp(c, -0.3, 1.2);
      q.setFromEuler(e.set(-tc * 0.5, side * (1.1 - clamp(tc, 0, 1) * 0.6), side * 0.3));
      m.compose(hand.thumb.position, q, hand.thumb.scale);
      return hits(hand.thumbBend, Math.max(0, tc) * 1.4, rad);
    };
    this.contact[3] = solve(thumb(0.048));
    this.core[3] = GRIP; // 엄지는 든 자세 그대로 대고만 있고 쥐어짜지 않는다
    this.solveRoom();
  }

  // 굽힘 c마다 주먹 안 빈 공간 찾기: 손가락·엄지·손바닥을 캔 단면(장갑 y,z 평면)에 비춘 원·막대들에서
  // 가장 멀리 떨어진 점(= 빈 공간 한가운데)과 그 여유. 비춰 보면 실제보다 가까워 보이니 안전한 쪽
  private solveRoom() {
    const hand = this.d.hands.left;
    const segs: number[] = []; // y0,z0,y1,z1,r0,r1
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const m = new THREE.Matrix4();
    const side = hand.side;
    type Bender = { len: number; center(d: number, out: THREE.Vector3, curl?: number, s?: number): THREE.Vector3; radiusAt(d: number): number };
    const addBender = (b: Bender, bend: number) => {
      let py = 0, pz = 0, pr = 0;
      for (let i = 0; i <= 10; i++) {
        const d = i === 10 ? b.len + b.radiusAt(b.len) * 0.5 : (i / 9) * b.len;
        b.center(d, p, bend, 0).applyMatrix4(m);
        const r = b.radiusAt(d) + PAD;
        if (i > 0) segs.push(py, pz, p.y, p.z, pr, r);
        py = p.y;
        pz = p.z;
        pr = r;
      }
    };
    const clearance = (y: number, z: number) => {
      let best = Infinity;
      for (let i = 0; i < segs.length; i += 6) {
        const ey = segs[i + 2] - segs[i], ez = segs[i + 3] - segs[i + 1];
        const ee = ey * ey + ez * ez;
        let t = ee > 1e-12 ? ((y - segs[i]) * ey + (z - segs[i + 1]) * ez) / ee : 0;
        t = clamp(t, 0, 1);
        const d = Math.hypot(y - segs[i] - ey * t, z - segs[i + 1] - ez * t) - (segs[i + 4] + (segs[i + 5] - segs[i + 4]) * t);
        if (d < best) best = d;
      }
      return best;
    };
    const c0 = GRIP;
    this.roomC0 = c0;
    this.room = [];
    for (let c = c0; c <= 1.3 + 1e-6; c += ROOM_STEP) {
      segs.length = 0;
      for (const f of hand.fingers) {
        q.setFromEuler(e.set(-c * 0.45, f.spread * (1 - clamp(c, 0, 1) * 0.8), 0));
        m.compose(f.knuckle.position, q, f.knuckle.scale);
        addBender(f.bender, c * 2.3);
      }
      const tc = GRIP;
      q.setFromEuler(e.set(-tc * 0.5, side * (1.1 - clamp(tc, 0, 1) * 0.6), side * 0.3));
      m.compose(hand.thumb.position, q, hand.thumb.scale);
      addBender(hand.thumbBend, Math.max(0, tc) * 1.4);
      // 손바닥: 단면에서 두께 3.4cm, 앞뒤 5.7cm 납작한 구 → 막대
      const pr = 0.034 + PAD;
      segs.push(0, -0.084, 0, -0.038, pr, pr);
      // 주먹 안 공간 = 가운데 손가락이 그리는 원(일정한 곡률로 휨)의 안쪽. 중심은 원호 위 세 점의 외심
      const f = hand.fingers[1];
      q.setFromEuler(e.set(-c * 0.45, f.spread * (1 - clamp(c, 0, 1) * 0.8), 0));
      m.compose(f.knuckle.position, q, f.knuckle.scale);
      const P = [0.15, 0.55, 0.95].map((t) => {
        f.bender.center(t * f.bender.len, p, c * 2.3, 0).applyMatrix4(m);
        return [p.y, p.z];
      });
      const [[ay, az], [by0, bz0], [cy, cz]] = P;
      const dd = 2 * (ay * (bz0 - cz) + by0 * (cz - az) + cy * (az - bz0));
      if (Math.abs(dd) < 1e-9) continue;
      const a2 = ay * ay + az * az, b2 = by0 * by0 + bz0 * bz0, c2 = cy * cy + cz * cz;
      const by = (a2 * (bz0 - cz) + b2 * (cz - az) + c2 * (az - bz0)) / dd;
      const bz = (a2 * (cy - by0) + b2 * (ay - cy) + c2 * (by0 - ay)) / dd;
      // 너비: 손가락 안쪽 면까지, 손바닥까지, (비춰 본) 다른 손가락·엄지까지 중 가장 가까운 것
      const bc = Math.min(clearance(by, bz), 0.048);
      if (bc < 0.004) break;
      this.room.push(by, bz, bc);
    }
    if (this.room.length < 6) this.room.push(CAN_POS.y, CAN_POS.z, 0.048, CAN_POS.y, CAN_POS.z, 0.048);
  }

  // 손가락이 더 굽지 않는 한계: 들고 있을 땐 없음. 힘을 주면 0.1초 버티며 조금씩 → 빠직 하면 끝까지. 엄지는 든 자세 그대로
  private gripLimit() {
    const hand = this.d.hands.left;
    const held = this.can.parent === hand.root && this.can.visible;
    const lim = (i: number) => {
      if (!held || !this.squeezing) return 9;
      if (i === 3) return this.core[3];
      return this.crushT < 0.1 ? Math.max(GRIP, this.contact[i]) + this.crushT * 0.5 : 9;
    };
    hand.fingers.forEach((f, i) => (f.cap = lim(i)));
    hand.thumbCap = lim(3);
  }

  private syncLid() {
    this.hole.visible = this.opened || this.cracked;
    this.panelPivot.visible = this.panelAng < PANEL_IN - 0.01;
    this.panelPivot.rotation.set(this.panelAng * -TAB_DIR, 0, this.panelRoll);
    this.tabPivot.rotation.x = -this.tabAngle * TAB_DIR;
  }

  reset() {
    this.d.hands.leftPose = null;
    this.state = 'off';
    this.opened = false;
    this.cracked = false;
    this.progress = 0;
    this.gulped = 0;
    this.popT = this.tossT = this.crushT = -1;
    this.bounce = this.bounceV = 0;
    this.attach();
  }

  fixedUpdate(dt: number) {
    const { input, hands } = this.d;
    const item = input.consumePressed('item');
    this.t += dt;

    switch (this.state) {
      case 'off':
        if (item && this.d.canStart()) {
          this.state = 'raise';
          this.t = 0;
          hands.leftPose = HOLD_CAN;
          hands.pose('left', [OFF, { ...HOLD_CAN }], 0.5);
          input.consumePressed('slap');
        }
        break;
      case 'raise':
        if (this.t >= 0.22) this.can.visible = true; // 화면 아래로 내려간 손에 캔이 쥐어져 올라온다
        if (this.t >= 0.5) this.state = 'out';
        break;
      case 'lower':
        if (this.t >= 0.24) this.can.visible = false;
        if (this.t >= 0.5) this.state = 'off';
        break;
      case 'out':
        this.out(dt, item);
        break;
      case 'finish':
        this.finish(dt);
        break;
    }
  }

  private out(dt: number, item: boolean) {
    const { input, hands, sfx } = this.d;
    const J = tuning.juice;
    if (this.popT >= 0) {
      // 뚜껑 따는 중: 검지로 따개를 걸어 들어 올린다
      const D = J.popTime;
      const was = this.popT;
      this.popT += dt;
      const u = this.popT / D;
      // 힘주는 동안 캔·왼손이 위로 딸려 올라간다
      const strain = u < POP_SNAP ? clamp((u - POP_HOOK) / (POP_SNAP - POP_HOOK), 0, 1) : 0;
      this.popHold.p[1] = HOLD_CAN.p[1] + 0.02 * strain;
      if (strain > 0.15 && J.popShake > 0) {
        // 버티는 동안 양손이 덜덜(점점 세게)
        const a = (0.06 + 0.12 * strain) * J.popShake;
        const jr = hands.right.jigVel;
        jr.x += rand(-1, 1) * a;
        jr.y += rand(-1, 1) * a;
        const jl = hands.left.jigVel;
        jl.x += rand(-1, 1) * a * 0.6;
        jl.y += rand(-1, 1) * a * 0.6;
      }
      if (was < POP_CRACK * D && this.popT >= POP_CRACK * D) {
        // 칙: 따개가 살짝 들려 틈새로 김이 스프레이처럼 뿜어진다
        this.cracked = true;
        sfx.canHiss();
        this.jetT = 0;
        this.bounceV += 0.8;
      }
      if (was < POP_SNAP * D && this.popT >= POP_SNAP * D) {
        // 딸깍: 따개가 휙 들리고, 캔·왼손은 툭 내려앉고, 구멍에서 탄산이 치익
        this.opened = true;
        sfx.canOpen();
        this.bounceV += 2.6;
        hands.left.kick(_v.set(0, -1.4, 0));
        this.d.cam.addTrauma(0.06);
        this.spray();
      }
      if (this.popT >= D) {
        this.popT = -1;
        hands.steady = null;
        hands.leftPose = HOLD_CAN;
      }
      input.consumePressed('slap');
      return;
    }
    if (item) {
      this.lower();
      return;
    }
    if (!this.opened) {
      if (input.consumePressed('slap')) this.startPop();
      return;
    }
    input.consumePressed('slap');
    if (input.isHeld('slap')) {
      // 입으로 가져가 기울인다. 다 올라오면 마시기 시작
      this.liftT += dt;
      this.updateDrinkKey();
      hands.leftPose = this.drinkKey;
      if (this.liftT > 0.15) {
        this.progress = Math.min(1, this.progress + dt / J.drinkTime);
        const n = Math.max(1, Math.round(J.gulps));
        while (this.gulped < n && this.progress >= this.gulped / n) {
          this.gulped++;
          sfx.gulp();
          this.bounceV += 3;
          hands.left.kick(_v.set(0, 0.6, 0.3));
          this.d.cam.addTrauma(0.18);
        }
        if (this.progress >= 1) {
          this.state = 'finish';
          this.t = 0;
          hands.leftPose = HOLD_CAN;
        }
      }
    } else {
      this.liftT = 0;
      hands.leftPose = HOLD_CAN;
    }
  }

  // 마시는 자세: 기울일수록(많이 마실수록) 캔 바닥이 들린다. 윗면은 입 자리에 고정
  private updateDrinkKey() {
    // 캔 윗면이 오는 자리(손 장면 좌표), 처음 기울기(90°를 넘기면 바닥이 윗면보다 들림), 좌우 돌림은 디버그 패널 super의 juice*
    const J = tuning.juice;
    const k = this.drinkKey;
    const rx = J.tiltStart + J.tilt * this.progress;
    _q.setFromEuler(_e.set(rx, J.yaw, Math.PI / 2, 'YXZ'));
    _v.copy(TOP_LOCAL).applyQuaternion(_q);
    k.p[0] = J.mouthX - _v.x;
    k.p[1] = J.mouthY - _v.y;
    k.p[2] = J.mouthZ - _v.z;
    k.r[0] = rx;
    k.r[1] = J.yaw;
  }

  private startPop() {
    const { hands } = this.d;
    const D = tuning.juice.popTime;
    this.popT = 0;
    this.cracked = false;
    // 따는 동안 시점을 돌려도 손목이 안 꺾이고, 오른손은 캔 든 왼손이 HOLD_CAN에서 벗어난 만큼(점프 출렁임·힘줄 때 들림) 따라간다
    hands.steady = HOLD_CAN;
    this.popHold.p[1] = HOLD_CAN.p[1];
    hands.leftPose = this.popHold;
    // 따개 고리 자리와 캔 위쪽 방향(손 장면 좌표): 지금 왼손이 아니라 HOLD_CAN 자세의 왼손 기준으로 구한다
    // (지금 자리로 구하면 누른 순간 점프로 출렁이던 만큼 오른손 동작이 통째로 위·아래·앞으로 어긋남)
    this.can.updateWorldMatrix(true, true);
    const toHold = keyMatrix(HOLD_CAN, new THREE.Matrix4()).multiply(_m4.copy(hands.left.root.matrix).invert());
    const ring = this.ring.getWorldPosition(new THREE.Vector3());
    hands.rig.worldToLocal(ring).applyMatrix4(toHold);
    const up = new THREE.Vector3(0, 1, 0).transformDirection(this.can.matrixWorld).transformDirection(_m4.copy(hands.rig.matrixWorld).invert()).transformDirection(toHold);
    const q = new THREE.Quaternion();
    const tip = new THREE.Vector3();
    // 검지 끝이 target에 오게 장갑 자리를 거꾸로 구한다(검지 굽힘에 따라 손끝 자리가 달라짐)
    const key = (t: number, target: THREE.Vector3, r: [number, number, number], cf: [number, number, number], w: number, hold = false): Key => {
      q.setFromEuler(new THREE.Euler(r[0], r[1], r[2], 'YXZ'));
      hands.tipLocal('right', 0, cf[0], tip).applyQuaternion(q);
      const p = target.clone().sub(tip);
      return { t, p: [p.x, p.y, p.z], r, c: cf[1], cf, w, hold };
    };
    const at = (k: number, dx = 0, dz = 0) => ring.clone().addScaledVector(up, k).add(new THREE.Vector3(dx, 0, dz * TAB_DIR)); // dz: + = 고리 바깥쪽
    // 장갑이 커서 손가락을 갈고리로 굽히면 손바닥이 따개보다 한참 위로 뜬다 → 손은 따개 높이에서 캔 오른쪽 옆에 두고,
    // 손끝이 왼쪽을 보게 엎은 채 손가락을 위로 들어 아치처럼 넘겨 굽혀 따개에 건다(엄지·검지 쪽이 앞, 엄지 쪽을 내려 캔 옆면에)
    const r0: [number, number, number] = [0.55, 1.45, 0.45];
    const r1: [number, number, number] = [0.62, 1.4, 0.4]; // 힘주며 손목이 조금씩 젖혀짐
    const r2: [number, number, number] = [1.05, 1.35, 0.3]; // 딱: 손 전체가 말려 올라감
    hands.pose(
      'right',
      [
        key(0.24, at(0.03, 0.025, 0.01), r0, [0.4, 0.5, 0.5], 0), // 다가가기: 손을 벌린 채 따개 옆으로
        key(POP_HOOK, at(-0.003, 0, 0.004), r0, [0.6, 0.8, 0.8], 0, true), // 걸기: 검지 끝을 고리 밑으로, 나머지도 같이 굽음
        key(POP_HOOK + 0.12, at(0.002, 0, 0.004), r1, [0.66, 0.88, 0.88], 0, true), // 버팀: 거의 안 움직임
        key(POP_SNAP - 0.02, at(0.01, 0, 0.002), r1, [0.74, 0.95, 0.95], 0, true), // 힘주기: 손 전체가 더 말리며 조금 들림
        key(POP_SNAP + 0.06, at(0.03, 0.012, -0.006), r2, [0.85, 1.05, 1.05], -0.25), // 딱: 따개를 끝까지 세우며 손이 말려 올라감
        key(POP_AWAY, at(0.034, 0.016, -0.006), r2, [0.85, 1.0, 1.0], -0.2, true), // 잠깐 머묾
        { ...REST_R },
      ],
      D,
    );
  }

  // 딱 하는 순간 구멍에서 탄산 물보라: 작은 방울은 빠르게 튀고 큰 거품 몇 개는 느리게 부풀었다 사라짐
  private spray() {
    const rig = this.d.hands.rig;
    const at = this.hole.getWorldPosition(_p);
    rig.worldToLocal(at);
    const up = _v.set(0, 1, 0).transformDirection(this.can.matrixWorld);
    const n = Math.min(JET0, Math.round(tuning.juice.fizz));
    for (let i = 0; i < n; i++) {
      const f = this.fz[i];
      const big = i < 3;
      f.p.copy(at);
      f.v.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(big ? 0.15 : 0.45).addScaledVector(up, big ? rand(0.25, 0.45) : rand(0.6, 1.3));
      f.age = 0;
      f.life = big ? rand(0.4, 0.6) : rand(0.25, 0.5);
      f.size = big ? rand(0.008, 0.012) : rand(0.0025, 0.006);
    }
  }

  // 따는 동안 따개가 검지 끝을 따라 들린다(걸기 전엔 그대로, 힘줄 땐 조금만 — 틈새가 나면 조금 더, 딸깍 하면 끝까지)
  // 검지가 놓으면 뚜껑 위로 툭 떨어져 '탁' 하고 작게 한 번 튄 뒤 눕는다(세워 두면 마실 때 구멍을 가렸음)
  private followTab(dt: number) {
    const D = tuning.juice.popTime;
    const u = this.popT >= 0 ? this.popT / D : 2;
    if (u >= POP_HOOK && u < TAB_DROP) {
      const hand = this.d.hands.right;
      hand.root.updateWorldMatrix(true, true);
      const b = hand.fingers[0].bender;
      b.center(b.len + b.radiusAt(b.len) * 0.9, _a).applyMatrix4(b.mesh.matrixWorld);
      this.tabPivot.parent!.updateWorldMatrix(true, false);
      this.tabPivot.parent!.worldToLocal(_a).sub(this.tabPivot.position);
      const ang = Math.atan2(_a.y - 0.0015, Math.max(0.004, _a.z * TAB_DIR));
      const cap = u < POP_CRACK ? 0.1 : u < POP_SNAP ? 0.22 : 1.5;
      this.tabAngle = Math.max(this.tabAngle, clamp(ang, 0, cap));
      this.tabVel = -2.5;
      this.clacked = false;
    } else if (this.opened) {
      this.tabVel -= 110 * dt;
      this.tabAngle += this.tabVel * dt;
      if (this.tabAngle <= TAB_REST) {
        this.tabAngle = TAB_REST;
        if (this.tabVel < -3) {
          if (!this.clacked) {
            this.clacked = true;
            this.d.sfx.canClack();
            this.bounceV += 0.6;
          }
          this.tabVel = -this.tabVel * 0.22;
        } else this.tabVel = 0;
      }
    } else this.tabAngle = 0;
  }

  // 벌어진 금(구멍 바깥 끝)에서 김이 뚜껑에서 15°쯤 눕힌 각도로 바깥을 향해 가늘고 날카롭게 '칙' 뿜어진다
  private updateJet(dt: number) {
    if (this.jetT < 0) return;
    this.jetT += dt;
    if (this.jetT > JET_T) {
      this.jetT = -1;
      return;
    }
    const m = this.can.matrixWorld;
    const rig = this.d.hands.rig;
    const at = _p.copy(this.lidHole.position);
    at.y += 0.0003;
    const ca = Math.cos(JET_A);
    const sa = -Math.sin(JET_A);
    at.x += HOLE_R * ca * this.lidHole.scale.x;
    at.z += HOLE_R * HOLE_Z * sa * this.lidHole.scale.z;
    at.applyMatrix4(m);
    rig.worldToLocal(at);
    const k = 1 - this.jetT / JET_T; // 처음이 가장 세다
    for (let n = 0; n < 3; n++) {
      const f = this.fz[JET0 + (this.jetI++ % (FIZZ - JET0))];
      const yaw = rand(-0.16, 0.16);
      const pitch = rand(0.2, 0.32); // 약 15°
      // 금에서 바깥(테두리에 수직)으로, 좌우로 조금 퍼지게
      const dx = ca * Math.cos(yaw) - sa * Math.sin(yaw);
      const dz = ca * Math.sin(yaw) + sa * Math.cos(yaw);
      f.v.set(dx * Math.cos(pitch), Math.sin(pitch), dz * Math.cos(pitch)).transformDirection(m);
      f.v.multiplyScalar(rand(1.2, 1.8) * (0.6 + k * 0.4));
      f.p.copy(at);
      f.age = 0;
      f.life = rand(0.05, 0.09);
      f.size = rand(0.0007, 0.0013) * (0.7 + k * 0.4);
    }
  }

  // 스코어 판: 칙 하면 살짝 내려앉고(왼쪽이 더), 딸깍 하면 따개 쪽 경첩으로 캔 안에 쑥 꺾여 들어가 사라진다
  private updatePanel(dt: number) {
    if (this.opened) {
      this.panelAng = Math.min(PANEL_IN, this.panelAng + dt * 30);
      this.panelRoll = damp(this.panelRoll, 0, 20, dt);
    } else {
      const g = tuning.juice.crackGap;
      this.panelAng = damp(this.panelAng, this.cracked ? PANEL_CRACK * g : 0, 40, dt);
      this.panelRoll = damp(this.panelRoll, this.cracked ? PANEL_ROLL * g : 0, 40, dt);
    }
  }

  private updateFizz(dt: number) {
    for (let i = 0; i < FIZZ; i++) {
      const f = this.fz[i];
      if (f.age >= f.life) continue;
      f.age += dt;
      f.v.y -= 2.2 * dt;
      f.v.multiplyScalar(Math.exp(-dt * 2.5));
      f.p.addScaledVector(f.v, dt);
      const k = clamp(f.age / f.life, 0, 1);
      // 뿅 부풀었다가 오므라들며 사라짐
      const s = f.size * Math.min(1, k * 8) * (1 - k * k);
      if (i >= JET0) {
        // 김 줄기: 날아가는 방향으로 길쭉하게(날카로운 스프레이)
        _q.setFromUnitVectors(_Y, _a.copy(f.v).normalize());
        this.fizz.setMatrixAt(i, _m4.compose(f.p, _q, _sc.set(s, s * 7, s)));
      } else this.fizz.setMatrixAt(i, _m4.makeScale(s, s, s).setPosition(f.p));
    }
    this.fizz.instanceMatrix.needsUpdate = true;
  }

  private lower() {
    this.state = 'lower';
    this.t = 0;
    this.liftT = 0;
    this.d.hands.leftPose = null;
    this.d.hands.pose('left', [{ ...OFF, t: 0.5 }, { ...REST_L }], 0.5);
  }

  // 다 마셨다: 입에서 내림 → 빠직 찌그러뜨림 → 등 뒤로 휙 → 땡그랑 → 쿵 기운이 돎
  private finish(dt: number) {
    const { hands, sfx } = this.d;
    const t = this.t;
    const at = (x: number) => t >= x && t - dt < x;
    if (at(0.22)) {
      // 힘을 주기 시작: 손가락이 캔을 밀고 들어가며 버틴다(덜덜)
      this.crushT = 0;
      this.squeezing = true;
      const W = this.wrinkle;
      W.set([rand(4, 6), rand(60, 90), rand(0, 6.3), rand(7, 10), rand(90, 130), rand(0, 6.3), rand(2, 4), rand(140, 190), rand(0, 6.3), rand(0, 6.3)]);
      W[0] = Math.round(W[0]);
      W[3] = Math.round(W[3]);
      W[6] = Math.round(W[6]); // 둘레 방향은 정수 번 → 이음매에서 끊기지 않게
      hands.leftPose = SQUEEZE;
    }
    if (at(0.32)) {
      // 버티다 빠직: 확 쥐어 손가락 자국대로 우그러진다
      sfx.canCrush();
      hands.leftPose = CRUSH;
      hands.left.squash = 0.45;
      this.d.cam.addTrauma(0.12);
    }
    // 찌그러뜨려 주먹이 다 닫히자마자 던진다. 찌그러뜨림과 던지기가 겹치면 뭘 했는지 모호했고, 텀이 있으면 늘어짐
    if (at(TOSS_START)) {
      // 던지기: 아래·안쪽으로 끌어내렸다가(예비 동작) 어깨 너머로 크게 휘둘러 놓고, 손을 활짝 편 채 끝까지 넘어갔다 돌아온다
      hands.leftPose = null;
      hands.pose(
        'left',
        [
          { t: 0.24, p: [-0.1, -0.33, -0.38], r: [0.6, -0.1, Math.PI / 2], c: FIST, hold: true },
          { t: TOSS_RELEASE, p: [-0.46, 0.1, -0.22], r: [-0.7, -0.9, 1.1], c: FIST },
          { t: 0.76, p: [-0.54, 0.17, -0.1], r: [-0.95, -1.05, 1.0], c: -0.3, hold: true },
          { ...REST_L },
        ],
        TOSS_DUR,
      );
    }
    if (at(TOSS_START + TOSS_RELEASE * TOSS_DUR)) {
      // 휘두르는 손이 가장 빠를 때 놓는다. 손 장면에 보이는 자리 그대로 두고 날려 보냄
      this.squeezing = false;
      hands.rig.attach(this.can);
      this.tossT = 0;
      this.tossVel.set(rand(-2.2, -1.6), 3.6, 3.4);
      this.spin.set(rand(-22, -15), rand(-6, 6), rand(9, 14));
      hands.left.kick(_v.set(-1.5, 1.2, 1.5));
      sfx.whoosh(0.4);
      this.d.cam.addTrauma(0.08);
    }
    if (at(TOSS_START + 0.82)) {
      // 등 뒤 바닥에서 땡그랑
      const p = this.d.player;
      p.eye(_p).addScaledVector(p.flatForward(_v), -1.6).setY(0.1);
      sfx.canClang(_p);
    }
    if (at(TOSS_START + 0.92)) {
      sfx.powerUp();
      this.d.onDrunk();
      this.d.cam.addTrauma(0.3);
      // 새 캔(무한): 안 딴 채로
      this.opened = false;
      this.progress = 0;
      this.gulped = 0;
    }
    if (t >= TOSS_START + 1.07) {
      this.state = 'off';
      this.tossT = -1;
      this.crushT = -1;
      this.attach();
    }
  }

  // 그리는 쪽(프레임마다): 통통 튐, 찌그러짐, 던진 캔 날아감
  update(dt: number) {
    if (dt <= 0) return;
    // 꿀꺽·딱 때마다 캔이 통통 튄다(감쇠 스프링)
    this.bounceV += (-this.bounce * 260 - this.bounceV * 12) * dt;
    this.bounce = clamp(this.bounce + this.bounceV * dt, -0.4, 0.4);
    this.followTab(dt);
    this.updatePanel(dt);
    this.updateJet(dt);
    this.syncLid();
    this.updateFizz(dt);

    const c = this.can;
    const sy = 1 - this.bounce * 0.12;
    const sr = 1 + this.bounce * 0.09;
    this.gripLimit();
    if (this.squeezing) {
      this.crushT += dt;
      // 버티는 동안 손이 덜덜 떨린다(캔 딸 때 오른손 떨림 popShake 0.7의 가장 센 순간과 같은 세기)
      if (this.crushT < 0.1) {
        const jig = this.d.hands.left.jigVel;
        jig.x += rand(-1, 1) * 0.126;
        jig.y += rand(-1, 1) * 0.126;
      }
      this.gatherHand();
      this.dent();
    }
    if (this.tossT >= 0) {
      this.tossT += dt;
      c.position.addScaledVector(this.tossVel, dt);
      this.tossVel.y -= 9 * dt;
      c.rotation.x += this.spin.x * dt;
      c.rotation.y += this.spin.y * dt;
      c.rotation.z += this.spin.z * dt;
      if (c.position.z > 0.2 || this.tossT > 0.9) c.visible = false; // 머리 뒤로 넘어감
    }
    c.scale.set(sr, sy, sr);
  }
}
