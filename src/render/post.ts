import * as THREE from 'three';
import { BlendFunction, Effect } from 'postprocessing';
import { clamp } from '../core/pool';

// 충격파 왜곡, 집중선, 비네트, 임팩트 프레임을 한 패스로 처리한다.
const fragment = /* glsl */ `
uniform vec2 uCenter;
uniform float uAspect;
uniform float uShockRadius;
uniform float uShockAmp;
uniform float uFlash;
uniform float uFlashMode;
uniform float uVignette;
uniform float uLines;
uniform float uLineSeed;
uniform float uAura;
uniform float uAuraBeat;
uniform float uTime;
uniform float uHurt;

void mainUv(inout vec2 uv) {
  if (uShockAmp > 0.0) {
    vec2 d = uv - uCenter;
    d.x *= uAspect;
    float dist = length(d);
    float k = (dist - uShockRadius) / 0.06;
    float w = exp(-k * k) * uShockAmp;
    vec2 dir = d / max(dist, 1e-4);
    dir.x /= uAspect;
    uv -= dir * w;
  }
}

float hash1(float n) { return fract(sin(n * 12.9898) * 43758.5453); }

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = inputColor.rgb;
  vec2 d = uv - uCenter;
  d.x *= uAspect;
  float dist = length(d);

  if (uShockAmp > 0.0) {
    float k = (dist - uShockRadius) / 0.02;
    c += exp(-k * k) * uShockAmp * 5.0;
  }

  if (uLines > 0.0) {
    // 선마다 안쪽 끝은 바늘처럼 뾰족하고 바깥으로 갈수록 굵어지는 쐐기
    float a = atan(d.y, d.x);
    float u = (a + 3.14159265) / 6.2831853 * 110.0;
    float seg = floor(u);
    float r = hash1(seg + uLineSeed);
    float inner = 0.3 + r * 0.3;
    float center = 0.5 + (hash1(seg + uLineSeed + 7.0) - 0.5) * 0.4;
    float maxHalf = 0.22 + 0.2 * hash1(seg + uLineSeed + 13.0);
    float half_ = maxHalf * clamp((dist - inner) / 0.45, 0.0, 1.0);
    float off = abs(fract(u) - center);
    float aa = min(fwidth(u), 0.2); // 각도가 한 바퀴 도는 경계(왼쪽 수평선)에서 값이 튀지 않게
    float m = step(0.5, r) * (1.0 - smoothstep(half_ - aa, half_ + aa, off)) * step(inner, dist);
    c = mix(c, vec3(1.0, 0.98, 0.92), m * uLines);
  }

  vec2 v = uv - 0.5;
  v.x *= uAspect;
  c *= 1.0 - uVignette * smoothstep(0.35, 1.0, length(v));

  if (uAura > 0.0) {
    // 필살 버프: 화면 가장자리에 붉은·금빛 기운이 일렁이며 맥박 친다
    float r = length(v);
    float ang = atan(v.y, v.x);
    float wob = 0.05 * sin(ang * 7.0 + uTime * 5.0) + 0.04 * sin(ang * 13.0 - uTime * 7.0);
    // 박동 땐 테두리가 조금 부풀고 붉어진다(부풂은 작게: 크게 튀면 일렁임이 처음부터 다시 도는 것처럼 보였음)
    float e = smoothstep(0.5 - uAuraBeat * 0.035, 0.97, r + wob);
    vec3 col = mix(vec3(1.0, 0.22, 0.08), vec3(1.0, 0.82, 0.25), smoothstep(0.6, 1.0, r + wob * 2.0));
    col = mix(col, vec3(1.0, 0.1, 0.04), uAuraBeat * 0.45);
    c = mix(c, col, e * uAura * (0.55 + uAuraBeat * 0.25));
  }

  // 맞음: 가장자리만 붉게 번쩍(가운데는 가리지 않는다)
  if (uHurt > 0.0) c = mix(c, vec3(0.86, 0.1, 0.1), smoothstep(0.42, 1.0, length(v)) * uHurt * 0.75);

  if (uFlash > 0.0) {
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    vec3 inv = vec3(step(l, 0.4));
    vec3 red = mix(vec3(0.04), vec3(1.0, 0.2, 0.14), step(0.4, l));
    c = mix(c, uFlashMode < 1.5 ? inv : red, uFlash);
  }

  outputColor = vec4(c, inputColor.a);
}
`;

export class ImpactEffect extends Effect {
  constructor() {
    super('ImpactEffect', fragment, {
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, THREE.Uniform>([
        ['uCenter', new THREE.Uniform(new THREE.Vector2(0.5, 0.5))],
        ['uAspect', new THREE.Uniform(1)],
        ['uShockRadius', new THREE.Uniform(0)],
        ['uShockAmp', new THREE.Uniform(0)],
        ['uFlash', new THREE.Uniform(0)],
        ['uFlashMode', new THREE.Uniform(1)],
        ['uVignette', new THREE.Uniform(0.3)],
        ['uLines', new THREE.Uniform(0)],
        ['uLineSeed', new THREE.Uniform(0)],
        ['uAura', new THREE.Uniform(0)],
        ['uAuraBeat', new THREE.Uniform(0)],
        ['uTime', new THREE.Uniform(0)],
        ['uHurt', new THREE.Uniform(0)],
      ]),
    });
  }

  u(name: string) {
    return this.uniforms.get(name)!;
  }
}

export class PostFX {
  readonly effect = new ImpactEffect();
  private shockT = 1;
  private shockStrength = 0;
  private flashT = 0;
  private flashDur = 0.06;
  private flashFrames = 0; // 프레임이 낮아도 반전·빨강 두 장면을 최소 1프레임씩 보여 준다
  private lines = 0;
  charge = 0;
  hurt = 0; // 맞은 직후 1 → 0
  aura = 0; // 필살 버프 기운(0~1)
  private beatAge = 9; // 마지막 심장 박동 뒤 흐른 시간
  /** 심장 박동: 기운 테두리가 짧게 차올랐다(0.07초) 부드럽게 잦아든다. 한 프레임에 확 튀면 일렁임이 초기화되는 것처럼 보였음 */
  beat() {
    this.beatAge = 0;
  }
  private time = 0;
  private seq: [number, number][] = []; // 임팩트 프레임 컷 순서: [길이(초), 0 그대로 / 1 흑백 반전 / 2 빨강]
  private seqT = 0;

  shock(screen: THREE.Vector2, strength: number) {
    (this.effect.u('uCenter').value as THREE.Vector2).copy(screen);
    this.shockT = 0;
    this.shockStrength = strength;
  }

  flash(duration: number) {
    this.flashT = duration;
    this.flashDur = duration;
    this.flashFrames = 2;
  }

  // 여러 컷짜리 임팩트 프레임(필살기): 히트스톱 동안 실제 시간으로 진행
  flashSeq(steps: [number, number][]) {
    this.seq = steps.slice();
    this.seqT = 0;
  }

  speedLines(strength: number) {
    this.lines = Math.max(this.lines, strength);
    this.effect.u('uLineSeed').value = Math.random() * 100;
  }

  /** 빠르게 나는 동안의 옅은 집중선(화면 가운데 기준, 선 자리는 초당 14번쯤만 바꾼다) */
  rush(strength: number, realDt: number) {
    if (strength <= 0) return;
    if (this.shockT >= 1) (this.effect.u('uCenter').value as THREE.Vector2).set(0.5, 0.5);
    this.lines = Math.max(this.lines, strength);
    this.rushT -= realDt;
    if (this.rushT > 0) return;
    this.rushT = 0.07;
    this.effect.u('uLineSeed').value = Math.random() * 100;
  }
  private rushT = 0;

  update(realDt: number, aspect: number) {
    const e = this.effect;
    e.u('uAspect').value = aspect;

    // 충격파: 0.35초 동안 반경이 커지며 약해진다
    this.shockT = Math.min(1, this.shockT + realDt / 0.35);
    const t = this.shockT;
    e.u('uShockRadius').value = 0.02 + t * 0.75;
    e.u('uShockAmp').value = t < 1 ? this.shockStrength * 0.035 * (1 - t) * (1 - t) : 0;

    this.time += realDt;
    e.u('uTime').value = this.time;
    this.beatAge += realDt;
    const ba = this.beatAge;
    const rise = Math.min(1, ba / 0.07);
    e.u('uAura').value = this.aura;
    e.u('uAuraBeat').value = ba < 0.07 ? rise * rise * (3 - 2 * rise) : Math.exp(-(ba - 0.07) * 5);

    // 임팩트 프레임: 앞 절반은 흑백 반전, 뒤 절반은 빨강
    if (this.seq.length > 0) {
      // 컷마다 최소 1프레임은 보이게(프레임이 낮아도 건너뛰지 않음)
      const [dur, mode] = this.seq[0];
      e.u('uFlash').value = mode > 0 ? 1 : 0;
      e.u('uFlashMode').value = mode;
      this.seqT += realDt;
      if (this.seqT >= dur) {
        this.seqT = 0;
        this.seq.shift();
      }
    } else if (this.flashT > 0 || this.flashFrames > 0) {
      e.u('uFlash').value = 1;
      e.u('uFlashMode').value = this.flashFrames === 2 || this.flashT > this.flashDur * 0.5 ? 1 : 2;
      this.flashFrames = Math.max(0, this.flashFrames - 1);
      this.flashT -= realDt;
    } else {
      e.u('uFlash').value = 0;
    }

    this.hurt = Math.max(0, this.hurt - realDt * 2.6);
    e.u('uHurt').value = this.hurt * this.hurt;
    this.lines = Math.max(0, this.lines - realDt * 3.5);
    e.u('uLines').value = clamp(this.lines, 0, 1);
    e.u('uVignette').value = 0.28 + this.charge * 0.45;
  }
}
