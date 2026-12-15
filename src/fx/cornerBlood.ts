import * as THREE from 'three';
import { tuning } from '../debug/tuning';
import { WB_RAMP } from './wallBlood';
import { FLOOR_RAMP } from './bloodSplats';
import { bloodColor, bloodDry } from './bloodShape';

// 벽과 바닥이 만나는 모서리에 고인 피: 벽 피와 바닥 피가 이어진 자리에서만 구석을 둥글게 메운다.
// 벽 네 면의 아래 모서리를 1m 칸으로 나누고, 근처에 바닥 피가 있는 칸만 인스턴스로 그린다(없으면 드로우콜 0).
// 얼마나 둥글게 메울지는 꼭짓점 셰이더가 벽 피 그림판과 바닥 피 그림판을 읽어 정한다(둘 다 피가 있는 곳만, 끝으로 갈수록 가늘게).
// 윤곽은 벽 피가 내려온 자리와 바닥 피가 올라온 자리를 이어서 만든다(일자로 채우면 벽과 바닥에서 동떨어져 보였음).
// 오목한 가운데로 갈수록 은은하게 어두워지고 양 끝 색은 벽·바닥 피와 똑같다. 밝은 반짝임은 분홍 얼룩처럼 보여 쓰지 않는다

const SEG = 1; // 칸 길이(m)
const COLS = 40;
const ROWS = 6;
const GATE_PPM = 20; // 벽 조각이 붙어 있는지 적어 두는 간격(1m당)

const vert = /* glsl */ `
  attribute vec2 aSeg; // x: 벽 번호, y: 칸이 시작하는 자리(벽을 따라, m)
  uniform sampler2D uWall;
  uniform sampler2D uFloor;
  uniform sampler2D uGate;
  uniform float uHalf;
  uniform float uWallH;
  uniform float uSize;
  varying float vT; // 0 벽 쪽 ~ 1 바닥 쪽
  varying float vK; // 메운 정도 0~1
  varying vec2 vWallUv;
  varying vec2 vFloorUv;

  vec3 nrm(int w) { return w == 0 ? vec3(0.0, 0.0, 1.0) : w == 1 ? vec3(0.0, 0.0, -1.0) : w == 2 ? vec3(1.0, 0.0, 0.0) : vec3(-1.0, 0.0, 0.0); }
  vec2 wallUv(int w, float u, float y) { return vec2((u + uHalf) / (2.0 * uHalf), (float(w) * uWallH + y) / (4.0 * uWallH)); }
  vec2 floorUv(vec3 p) { return vec2(p.x, -p.z) / uHalf * 0.5 + 0.5; }

  void main() {
    int w = int(aSeg.x + 0.5);
    vec3 n = nrm(w);
    vec3 t = w < 2 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
    float u = aSeg.y + (position.x) * ${SEG.toFixed(1)};
    vT = position.y;

    // 벽 쪽·바닥 쪽에 피가 얼마나 있나. 양옆까지 섞어 끝이 서서히 가늘어지게
    float a = 0.0, b = 0.0;
    for (int i = -3; i <= 3; i++) {
      float uu = u + float(i) * 0.022;
      float wd = (0.5 - max(texture2D(uWall, wallUv(w, uu, 0.02)).a, texture2D(uWall, wallUv(w, uu, 0.07)).a)) * ${WB_RAMP.toFixed(3)};
      vec4 f = texture2D(uFloor, floorUv(-n * uHalf + t * uu + n * 0.03));
      float fd = (0.5 - f.a) * ${FLOOR_RAMP.toFixed(3)};
      a += smoothstep(0.004, -0.008, wd);
      b += max(smoothstep(0.004, -0.012, fd), smoothstep(0.48, 0.56, f.r));
    }
    a /= 7.0;
    b /= 7.0;
    float gate = texture2D(uGate, vec2((u + uHalf) / (2.0 * uHalf), (float(w) + 0.5) / 4.0)).r;
    vK = sqrt(smoothstep(0.1, 0.8, min(a, b))) * step(0.5, gate);

    float r = uSize * vK;
    float th = vT * 1.5707963;
    float off = r * (1.0 - cos(th));
    float y = r * (1.0 - sin(th));
    vWallUv = wallUv(w, u, max(y, 0.02));
    vFloorUv = floorUv(-n * uHalf + t * u + n * max(off, 0.03));
    // 벽·바닥 피(높이 1cm까지)보다 살짝 앞에
    vec3 p = -n * uHalf + t * u + n * (off + 0.002) + vec3(0.0, y + 0.0105, 0.0);
    gl_Position = vK > 0.02 ? projectionMatrix * viewMatrix * vec4(p, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

const frag = /* glsl */ `
  uniform sampler2D uWall;
  uniform sampler2D uFloor;
  uniform vec3 uColor;
  uniform vec3 uDry;
  uniform float uShade;
  varying float vT;
  varying float vK;
  varying vec2 vWallUv;
  varying vec2 vFloorUv;
  void main() {
    vec4 f = texture2D(uFloor, vFloorUv);
    vec4 w = texture2D(uWall, vWallUv);
    // 윤곽: 벽 피는 아래로 내려올수록, 바닥 피는 위로 올라갈수록 움츠러든다
    float wd = (0.5 - w.a) * ${WB_RAMP.toFixed(3)} + 0.02 * smoothstep(0.4, 1.0, vT);
    float fd = (0.5 - f.a) * ${FLOOR_RAMP.toFixed(3)};
    fd = min(fd, (0.5 - f.r) * 0.12) + 0.034 * smoothstep(0.7, 0.1, vT);
    float d = min(wd, fd);
    float fw = clamp(fwidth(d), 1e-4, 0.01);
    float alpha = 1.0 - smoothstep(-fw, fw, d);
    if (alpha <= 0.0) discard;
    // 마른 정도: 양 끝에서 벽·바닥 피와 똑같고 사이는 부드럽게. 벽 피가 없는 틈에서는 바닥 쪽 값만
    float onWall = (1.0 - smoothstep(0.0, 1.0, vT)) * smoothstep(0.0, 0.05, w.r);
    float dry = mix(clamp(f.g / max(f.r, 1e-3), 0.0, 1.0), clamp(w.g / max(w.r, 1e-4), 0.0, 1.0), onWall);
    vec3 c = mix(uColor, uDry, dry);
    float dip = sin(vT * 3.14159265);
    c *= 1.0 - uShade * dip * dip * vK;
    gl_FragColor = vec4(c, alpha);
  }
`;

export class CornerBlood {
  private mesh: THREE.InstancedMesh;
  private seg: THREE.InstancedBufferAttribute;
  private uniforms;
  private gate: THREE.DataTexture;
  private gateData: Uint8Array;
  private gateN: number;
  private perWall: number;
  private on: Uint8Array;

  /** solid(벽, 자리) = 그 자리 맨 아래 벽 조각이 제자리에 붙어 있나 */
  constructor(
    scene: THREE.Scene,
    private half: number,
    wallH: number,
    wallTex: THREE.Texture,
    floorTex: THREE.Texture,
    private solid: (wall: number, u: number) => boolean,
  ) {
    this.perWall = Math.ceil((half * 2) / SEG);
    this.on = new Uint8Array(this.perWall * 4);
    this.gateN = Math.ceil(half * 2 * GATE_PPM);
    this.gateData = new Uint8Array(this.gateN * 4).fill(255);
    this.gate = new THREE.DataTexture(this.gateData, this.gateN, 4, THREE.RedFormat);
    this.gate.unpackAlignment = 1;
    this.gate.needsUpdate = true;
    this.uniforms = {
      uWall: { value: wallTex },
      uFloor: { value: floorTex },
      uGate: { value: this.gate },
      uHalf: { value: half },
      uWallH: { value: wallH },
      uSize: { value: 0.05 },
      uShade: { value: 0.3 },
      uColor: bloodColor,
      uDry: bloodDry,
    };
    const geo = new THREE.PlaneGeometry(1, 1, COLS, ROWS).translate(0.5, 0.5, 0);
    this.seg = new THREE.InstancedBufferAttribute(new Float32Array(this.on.length * 2), 2);
    this.seg.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aSeg', this.seg);
    const mat = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: vert, fragmentShader: frag, side: THREE.DoubleSide, transparent: true, depthWrite: false });
    this.mesh = new THREE.InstancedMesh(geo, mat, this.on.length);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.renderOrder = 3; // 바닥 피 위에
    scene.add(this.mesh);
  }

  /** near(표시) = 살아 있는 바닥 자국 가운데 벽에 닿을 만한 것을 (x, z, 닿는 거리)로 알려 준다 */
  update(each: (cb: (x: number, z: number, reach: number) => void) => void) {
    const H = this.half;
    const n = this.perWall;
    this.on.fill(0);
    const mark = (wall: number, u: number, r: number) => {
      const a = Math.max(0, Math.floor((u - r + H) / SEG));
      const b = Math.min(n - 1, Math.floor((u + r + H) / SEG));
      for (let i = a; i <= b; i++) this.on[wall * n + i] = 1;
    };
    each((x, z, r) => {
      if (z + H < r) mark(0, x, r);
      if (H - z < r) mark(1, x, r);
      if (x + H < r) mark(2, z, r);
      if (H - x < r) mark(3, z, r);
    });
    let k = 0;
    let gateDirty = false;
    for (let w = 0; w < 4; w++)
      for (let i = 0; i < n; i++) {
        if (!this.on[w * n + i]) continue;
        this.seg.setXY(k++, w, -H + i * SEG);
        for (let g = i * SEG * GATE_PPM; g < Math.min(this.gateN, (i + 1) * SEG * GATE_PPM); g++) {
          const v = this.solid(w, -H + (g + 0.5) / GATE_PPM) ? 255 : 0;
          if (this.gateData[w * this.gateN + g] === v) continue;
          this.gateData[w * this.gateN + g] = v;
          gateDirty = true;
        }
      }
    if (gateDirty) this.gate.needsUpdate = true;
    this.mesh.count = k;
    this.mesh.visible = k > 0 && tuning.fx.bloodCorner > 0;
    if (k > 0) this.seg.needsUpdate = true;
    this.uniforms.uSize.value = tuning.fx.bloodCorner;
    this.uniforms.uShade.value = tuning.fx.bloodCornerShade;
  }
}
