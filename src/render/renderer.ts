import * as THREE from 'three';
import { EffectComposer, EffectPass, RenderPass } from 'postprocessing';
import { PostFX } from './post';

const MAX_PIXEL_RATIO = 1.5;
const MIN_PIXEL_RATIO = 0.75;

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
    this.pixelRatio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    // 하늘 돔(field.ts)이 덮지만, 지평선 색을 바탕·안개에도 맞춰 들판 끝이 하늘에 녹아들게
    this.scene.background = new THREE.Color(0xcfe8f5);
    this.scene.fog = new THREE.Fog(0xcfe8f5, 40, 110);

    this.camera = new THREE.PerspectiveCamera(this.baseFov, innerWidth / innerHeight, 0.05, 120);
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

  private setupLights() {
    const hemi = new THREE.HemisphereLight(0xdfe9f5, 0x5a4a40, 1.1);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff1dc, 2.4);
    sun.position.set(9, 18, 6);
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

    this.handScene.add(new THREE.HemisphereLight(0xdfe9f5, 0x5a4a40, 1.2));
    const handSun = new THREE.DirectionalLight(0xfff1dc, 2.2);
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
      this.pixelRatio = Math.max(MIN_PIXEL_RATIO, this.pixelRatio - 0.1);
      this.slowTime = 0;
      this.resize();
    } else if (this.fastTime > 4 && this.pixelRatio < cap) {
      this.pixelRatio = Math.min(cap, this.pixelRatio + 0.1);
      this.fastTime = 0;
      this.resize();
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
