import * as THREE from 'three';

// 통통한 카툰 별: 끝이 둥근 오각 별을 두툼하게 뽑고 모서리를 굴린다. 가운데가 원점, 앞면이 +z
export function puffyStar(r: number): THREE.BufferGeometry {
  const v: THREE.Vector2[] = [];
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 === 0 ? r : r * 0.52;
    v.push(new THREE.Vector2(Math.cos(a) * rr, Math.sin(a) * rr));
  }
  const s = new THREE.Shape();
  const lerp = (a: THREE.Vector2, b: THREE.Vector2, t: number) => new THREE.Vector2().lerpVectors(a, b, t);
  for (let i = 0; i < 10; i++) {
    const p = v[(i + 9) % 10], c = v[i], n = v[(i + 1) % 10];
    const t = i % 2 === 0 ? 0.3 : 0.18; // 뾰족한 끝은 크게, 안쪽 구석은 살짝 굴린다
    const a = lerp(c, p, t), b = lerp(c, n, t);
    if (i === 0) s.moveTo(a.x, a.y);
    else s.lineTo(a.x, a.y);
    s.quadraticCurveTo(c.x, c.y, b.x, b.y);
  }
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: r * 0.32,
    bevelEnabled: true,
    bevelThickness: r * 0.22,
    bevelSize: r * 0.1,
    bevelSegments: 2,
    curveSegments: 3,
  });
  g.deleteAttribute('uv');
  g.center();
  return g;
}
