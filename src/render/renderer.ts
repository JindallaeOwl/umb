import * as THREE from 'three';
import { EffectComposer, EffectPass, RenderPass } from 'postprocessing';
import { setToonRamp } from './toon';
import { tuning } from '../debug/tuning';
import { PAL } from './palette';
import { SUN_DIR } from '../world/sun';
import { level } from '../world/level';
import { PostFX } from './post';
import { HAZE } from '../world/incursion';
import type { Res } from '../core/settings';

const MOOD_SUN = new THREE.Color(0xffb08a), MOOD_SKY = new THREE.Color(0x8f7fe0);

const MAX_PIXEL_RATIO = 1.5;
const RES_SCALE: Record<Res, number> = { low: 0.6, mid: 0.8, high: 1, auto: 1 }; // 높음 = 화면 배율 그대로
// 해상도는 화면 배율 그대로(최대 1.5) 고정. 설정에서 고르고, 프레임 따라 자동으로 바꾸는 건 "자동"을 골랐을 때만(사용자 결정:
// 바뀔 때 갑자기 흐려지고 멈칫함. Iris Xe에서도 60fps 유지).

export class Graphics {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  // 1인칭 손은 따로 그려서 벽에 파묻히지 않게 한다
  readonly handScene = new THREE.Scene();
  readonly handCamera: THREE.PerspectiveCamera;
  readonly composer: EffectComposer;
  readonly post = new PostFX();
  readonly baseFov = 78;
  private pixelRatio: number;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
    this.pixelRatio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    // 하늘 돔(field.ts)이 덮지만, 지평선 색을 바탕·안개에도 맞춰 들판 끝이 하늘에 녹아들게
    this.scene.background = new THREE.Color(PAL.skyHorizon);
    this.scene.fog = new THREE.Fog(PAL.skyHorizon, 40, 110);

    this.camera = new THREE.PerspectiveCamera(this.baseFov, innerWidth / innerHeight, 0.05, 360); // 들판 끝까지 날아가도 태양·구름이 보이게
    this.handCamera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.01, 5);

    this.setupLights();

    this.composer = new EffectComposer(this.renderer, { multisampling: 4 });
    // MSAA 깊이는 합치지 않는다: 결과를 쓰는 곳이 없는데 프레임마다 두 번씩 돌아 그리는 시간의 30~45%였다(GTX 1060).
    // 깊이를 읽는 후처리(depthTexture)를 넣게 되면 다시 켤 것
    this.composer.inputBuffer.resolveDepthBuffer = false;
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    const handPass = new RenderPass(this.handScene, this.handCamera);
    handPass.clearPass.setClearFlags(false, true, false);
    handPass.ignoreBackground = true;
    handPass.skipShadowMapUpdate = true;
    this.composer.addPass(handPass);
    this.composer.addPass(new EffectPass(this.camera, this.post.effect));

    window.addEventListener('resize', () => this.resize());
  }

  private hemi!: THREE.HemisphereLight;
  private sun!: THREE.DirectionalLight;
  private handHemi!: THREE.HemisphereLight;
  private handSun!: THREE.DirectionalLight;

  /** 조명·명암 단계(디버그 패널 look). 색 있는 명암: 그림자 쪽은 햇빛 없이 차가운 반구광만 받아 푸른 보랏빛, 밝은 쪽은 따뜻한 햇빛 */
  applyLook(L: typeof tuning.look) {
    if (L.colored) {
      this.hemi.color.set(L.skyColor);
      this.hemi.groundColor.set(L.shadeColor);
      this.hemi.intensity = L.ambient;
      this.sun.color.set(L.sunColor);
      this.sun.intensity = L.sun;
      setToonRamp(L.rampDark, L.rampMid);
    } else {
      // 예전 모습(비교용)
      this.hemi.color.set(0xdfe9f5);
      this.hemi.groundColor.set(0x5a4a40);
      this.hemi.intensity = 1.1;
      this.sun.color.set(0xfff1dc);
      this.sun.intensity = 2.4;
      setToonRamp(70, 160);
    }
    this.handHemi.color.copy(this.hemi.color);
    this.handHemi.groundColor.copy(this.hemi.groundColor);
    this.handHemi.intensity = this.hemi.intensity * (1.2 / 1.1);
    this.handSun.color.copy(this.sun.color);
    this.handSun.intensity = this.sun.intensity * (2.2 / 2.4);
  }

  /** 인커전 동안: 안개는 하늘 지평선 색으로, 햇빛은 붉게, 그늘은 보랏빛으로(applyLook 다음에 부른다) */
  applyMood(k: number, amount: number, height = 0) {
    const fog = this.scene.fog as THREE.Fog;
    const up = Math.min(1, Math.max(0, height - 4) / 60); // 높이 올라가면 멀리까지 보인다
    fog.near = 40 + 50 * up;
    fog.far = 110 + 150 * up;
    fog.color.set(PAL.skyHorizon).lerp(HAZE, k);
    (this.scene.background as THREE.Color).copy(fog.color);
    const m = k * amount;
    if (!m) return;
    for (const s of [this.sun, this.handSun]) {
      s.color.lerp(MOOD_SUN, m);
      s.intensity *= 1 - 0.2 * m;
    }
    for (const h of [this.hemi, this.handHemi]) {
      h.color.lerp(MOOD_SKY, m);
      h.intensity *= 1 - 0.25 * m;
    }
  }

  private setupLights() {
    const hemi = (this.hemi = new THREE.HemisphereLight(0xdfe9f5, 0x5a4a40, 1.1));
    this.scene.add(hemi);
    const sun = (this.sun = new THREE.DirectionalLight(0xfff1dc, 2.4));
    sun.position.copy(SUN_DIR).setY(SUN_DIR.y * 2.4).normalize().multiplyScalar(22); // 하늘의 태양 쪽에서(그림자가 짧게 조금 더 높이서)
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    const s = sun.shadow.camera;
    s.left = s.bottom = -level.shadow;
    s.right = s.top = level.shadow;
    s.near = 1;
    s.far = 45;
    sun.shadow.bias = -0.001;
    sun.shadow.normalBias = 0.045;
    this.scene.add(sun);

    this.handScene.add((this.handHemi = new THREE.HemisphereLight(0xdfe9f5, 0x5a4a40, 1.2)));
    const handSun = (this.handSun = new THREE.DirectionalLight(0xfff1dc, 2.2));
    handSun.position.set(0.6, 1, 0.4);
    this.handScene.add(handSun);
  }

  // 설정의 해상도. 자동은 느릴 때만 한 단계씩 내린다(올리지는 않는다: 오르내리면 그때마다 흐려졌다 멈칫해서 거슬렸음)
  private res: Res = 'high';
  private resScale = 1;
  private slow = { n: 0, bad: 0, sum: 0, runs: 0, skip: 0, before: 0, stop: false };

  setResolution(res: Res) {
    this.res = res;
    Object.assign(this.slow, { n: 0, bad: 0, sum: 0, runs: 0, skip: 240, before: 0, stop: false });
    this.scaleTo(RES_SCALE[res]);
  }

  private scaleTo(s: number) {
    if (s === this.resScale) return;
    this.resScale = s;
    this.resize();
  }

  /** 게임이 도는 동안 매 프레임: 2초씩 재서 두 번 연달아 느리면(절반 가까이가 47fps 아래) 한 단계 내린다 */
  autoResolution(dt: number) {
    const s = this.slow;
    if (this.res !== 'auto' || s.stop) return;
    if (s.skip > 0) return void s.skip--; // 바꾼 직후의 멈칫은 세지 않는다
    s.n++;
    s.sum += dt;
    if (dt > 0.0213) s.bad++;
    if (s.n < 120) return;
    const avg = s.sum / s.n, bad = s.bad / s.n > 0.4;
    s.n = s.bad = s.sum = 0;
    // 내렸는데도 빨라지지 않으면 해상도 탓이 아니다 → 되돌리고 그만
    if (s.before > 0 && bad && avg > s.before * 0.93) {
      s.stop = true;
      return this.scaleTo(this.resScale < 0.7 ? 0.8 : 1);
    }
    s.before = 0;
    s.runs = bad ? s.runs + 1 : 0;
    if (s.runs < 2 || this.resScale < 0.7) return;
    s.runs = 0;
    s.before = avg;
    s.skip = 30;
    this.scaleTo(this.resScale > 0.9 ? 0.8 : 0.6);
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.handCamera.aspect = w / h;
    this.handCamera.updateProjectionMatrix();
    this.pixelRatio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO) * this.resScale; // 다른 모니터로 옮겼을 때
    this.renderer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(w, h);
  }

  // 셰이더 예열: 처음 등장하는 순간(첫 싸대기·첫 벽꿍 등) 컴파일되며 멈칫하지 않게 시작할 때 전부 미리 컴파일한다.
  // 숨겨 둔 것(파티클·자국·표정·벽 조각 등)도 잠깐 보이게 해서 같이 컴파일하고 되돌린다
  async warmup() {
    const hidden: THREE.Object3D[] = [];
    for (const sc of [this.scene, this.handScene])
      sc.traverse((o) => {
        if (!o.visible) {
          hidden.push(o);
          o.visible = true;
        }
      });
    // 실제로 그리는 후처리 버퍼에 대고 컴파일해야 같은 셰이더 변형이 나온다(화면에 바로 그리면 색 공간이 달라 다른 변형)
    // 그 버퍼에 한 번 실제로 그려서 그림자용 재질까지 만든다. 화면에 나가지 않는 버퍼라 보이지 않는다
    const target = (this.composer as unknown as { inputBuffer: THREE.WebGLRenderTarget }).inputBuffer;
    const r = this.renderer;
    try {
      r.setRenderTarget(target);
      await r.compileAsync(this.scene, this.camera);
      await r.compileAsync(this.handScene, this.handCamera);
      r.setRenderTarget(target);
      r.render(this.scene, this.camera);
      r.render(this.handScene, this.handCamera);
    } catch (e) {
      console.warn('셰이더 예열 실패', e);
    } finally {
      r.setRenderTarget(null);
      for (const o of hidden) o.visible = false;
    }
  }

  get currentPixelRatio() {
    return this.pixelRatio;
  }

  render(realDt: number) {
    this.post.update(realDt, this.camera.aspect);
    this.composer.render(realDt);
  }

  toScreen(p: THREE.Vector3, out: THREE.Vector2): boolean {
    const v = p.clone().project(this.camera);
    out.set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5);
    return v.z < 1;
  }
}
