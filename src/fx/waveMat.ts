import * as THREE from 'three';

// 바람 압력 재질: 하얀 반투명, 면을 비스듬히 볼수록(가장자리) 진하게. cone이면 꼭짓점 근처·끝으로 갈수록 옅게
export function waveMat(cone = false) {
  return new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0 } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV; varying vec2 vUv;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        vUv = uv;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec3 vN; varying vec3 vV; varying vec2 vUv;
      void main() {
        float f = 1.0 - abs(dot(normalize(vN), normalize(vV)));
        float a = uOpacity * (${cone ? '0.12 + 0.88 * f * f' : '0.35 + 0.65 * f'});
        ${cone ? 'a *= smoothstep(0.0, 0.25, 1.0 - vUv.y) * (1.0 - 0.75 * (1.0 - vUv.y)); // uv.y는 꼭짓점 1 → 끝 0' : ''}
        gl_FragColor = vec4(1.0, 1.0, 1.0, a);
      }`,
  });
}
