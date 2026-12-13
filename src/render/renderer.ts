import * as THREE from 'three';
import { EffectComposer, EffectPass, RenderPass } from 'postprocessing';
import { setToonRamp } from './toon';
import { tuning } from '../debug/tuning';
import { PAL } from './palette';
import { SUN_DIR } from '../world/sun';
import { PostFX } from './post';

const MAX_PIXEL_RATIO = 1.5;
const MIN_PIXEL_RATIO = 0.75;
// 화면 배율(노트북은 보통 125~150%)과 상관없이 1배로 시작한다. 내장 그래픽(Iris Xe)에선 1.5배면 픽셀이 2.25배라 버겁다.
// 여유가 많으면(평균 70fps 이상) 최대 1.5배까지 조금씩 올린다
const START_PIXEL_RATIO = 1;
const STEP_DOWN = 0.25; // 느릴 때는 한 번에 크게 내려 버벅이는 시간을 줄인다(내릴 때마다 버퍼를 다시 만들어 멈칫한다)
const STEP_UP = 0.1;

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
  private slowTime = 0;
  private fastTime = 0;
  private avgFrame = 1 / 60;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
    this.pixelRatio = Math.min(window.devicePixelRatio, START_PIXEL_RATIO);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    // 하늘 돔(field.ts)이 덮지만, 지평선 색을 바탕·안개에도 맞춰 들판 끝이 하늘에 녹아들게
    this.scene.background = new THREE.Color(PAL.skyHorizon);
    this.scene.fog = new THREE.Fog(PAL.skyHorizon, 40, 110);

    this.camera = new THREE.PerspectiveCamera(this.baseFov, innerWidth / innerHeight, 0.05, 200); // 지평선 구름까지
    this.handCamera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.01, 5);

    this.setupLights();

    this.composer = new EffectComposer(this.renderer, { multisampling: 4 });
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

  private setupLights() {
    const hemi = (this.hemi = new THREE.HemisphereLight(0xdfe9f5, 0x5a4a40, 1.1));
    this.scene.add(hemi);
    const sun = (this.sun = new THREE.DirectionalLight(0xfff1dc, 2.4));
    sun.position.copy(SUN_DIR).setY(SUN_DIR.y * 2.4).normalize().multiplyScalar(22); // 하늘의 태양 쪽에서(그림자가 짧게 조금 더 높이서)
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    const s = sun.shadow.camera;
    s.left = -15;
    s.right = 15;
    s.top = 15;
    s.bottom = -15;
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

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.handCamera.aspect = w / h;
    this.handCamera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(w, h);
  }

  // 프레임이 떨어지면 렌더 해상도를 낮추고, 여유가 생기면 다시 올린다
  private adaptResolution(realDt: number) {
    this.avgFrame += (realDt - this.avgFrame) * 0.05;
    if (this.avgFrame > 1 / 52) {
      this.slowTime += realDt;
      this.fastTime = 0;
    } else if (this.avgFrame < 1 / 70) {
      this.fastTime += realDt;
      this.slowTime = 0;
    } else {
      this.slowTime = 0;
      this.fastTime = 0;
    }
    const cap = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    if (this.slowTime > 1.5 && this.pixelRatio > MIN_PIXEL_RATIO) {
      this.pixelRatio = Math.max(MIN_PIXEL_RATIO, this.pixelRatio - STEP_DOWN);
      this.slowTime = 0;
      this.resize();
    } else if (this.fastTime > 4 && this.pixelRatio < cap) {
      this.pixelRatio = Math.min(cap, this.pixelRatio + STEP_UP);
      this.fastTime = 0;
      this.resize();
    }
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
    this.adaptResolution(realDt);
    this.post.update(realDt, this.camera.aspect);
    this.composer.render(realDt);
  }

  toScreen(p: THREE.Vector3, out: THREE.Vector2): boolean {
    const v = p.clone().project(this.camera);
    out.set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5);
    return v.z < 1;
  }
}
