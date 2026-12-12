import * as THREE from 'three';
import { RingPool, rand } from '../core/pool';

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

const crackTex = canvasTexture(256, (g, s) => {
  g.translate(s / 2, s / 2);
  g.strokeStyle = '#1a1414';
  g.lineCap = 'round';
  g.fillStyle = '#1a1414';
  g.beginPath();
  g.arc(0, 0, 14, 0, Math.PI * 2);
  g.fill();
  const branch = (x: number, y: number, a: number, len: number, w: number, depth: number) => {
    if (depth === 0 || len < 8) return;
    const nx = x + Math.cos(a) * len;
    const ny = y + Math.sin(a) * len;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(nx, ny);
    g.stroke();
    branch(nx, ny, a + rand(-0.5, 0.5), len * 0.7, w * 0.7, depth - 1);
    if (Math.random() < 0.5) branch(nx, ny, a + rand(-1.2, 1.2), len * 0.5, w * 0.6, depth - 1);
  };
  for (let i = 0; i < 8; i++) branch(0, 0, (i / 8) * Math.PI * 2 + rand(-0.3, 0.3), rand(30, 50), 6, 4);
});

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

export class Decals {
  private cracks: RingPool<THREE.Mesh>;
  private splats: RingPool<THREE.Mesh>;
  private n = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    const crackMat = new THREE.MeshBasicMaterial({ map: crackTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
    const splatMat = new THREE.MeshBasicMaterial({ map: splatTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
    const plane = new THREE.PlaneGeometry(1, 1);
    const make = (mat: THREE.Material) => () => {
      const m = new THREE.Mesh(plane, mat);
      m.visible = false;
      m.renderOrder = 1;
      scene.add(m);
      return m;
    };
    this.cracks = new RingPool(16, make(crackMat));
    this.splats = new RingPool(48, make(splatMat));
  }

  crack(point: THREE.Vector3, normal: THREE.Vector3, size: number) {
    const m = this.cracks.take();
    this.n.copy(normal).normalize();
    m.position.copy(point).addScaledVector(this.n, 0.01);
    m.lookAt(this.n.clone().add(m.position));
    m.rotateZ(rand(0, Math.PI * 2));
    m.scale.setScalar(size);
    m.visible = true;
  }

  splat(point: THREE.Vector3, size: number) {
    const m = this.splats.take();
    m.position.set(point.x, 0.006 + Math.random() * 0.002, point.z);
    m.rotation.set(-Math.PI / 2, 0, rand(0, Math.PI * 2));
    m.scale.setScalar(size);
    m.visible = true;
  }

  clear() {
    this.cracks.forEach((m) => (m.visible = false));
    this.splats.forEach((m) => (m.visible = false));
  }
}
