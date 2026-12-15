// @ts-nocheck — 시험용: TSL 노드 타입이 너무 깊어 타입 검사를 끈다
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, Continue, Break, Discard, select,
  float, int, vec2, vec3, vec4, ivec2, mat3,
  uniform, uniformArray, attribute, varying, texture, textureLoad, uv,
  positionGeometry, positionLocal, normalGeometry, normalLocal, normalView, normalWorld,
  modelViewMatrix, cameraProjectionMatrix, cameraViewMatrix, transformNormalToView,
  materialColor, output, frontFacing,
  sin, cos, abs, atan, clamp, cross, dot, exp, floor, fract, fwidth, length, max, min, mix, normalize, smoothstep, step,
} from 'three/tsl';
import { DRIP_TIME, BLOOD_LIFE } from '../fx/bloodShape';
import { WB_RAMP } from '../fx/wallBlood';

// 게임의 WebGL(GLSL) 재질을 WebGPU용(TSL) 재질로 바꾼다. 계산식은 원본 GLSL을 그대로 옮긴 것.
// 값(유니폼)은 원본 재질에서 꺼내 같은 객체를 같이 쓰므로, 게임 코드가 값을 바꾸면 이쪽에도 바로 반영된다.

// ── 값 이어받기 ────────────────────────────────
const refs = new WeakMap();
function U(u, type) {
  let n = refs.get(u);
  if (!n) {
    n = typeof u.value === 'number' ? uniform(u.value, type ?? 'float').onRenderUpdate(() => u.value) : uniform(u.value);
    refs.set(u, n);
  }
  return n;
}
const arrs = new WeakMap();
function UA(u) {
  let n = arrs.get(u);
  if (!n) arrs.set(u, (n = uniformArray(u.value, 'vec4')));
  return n;
}

/** onBeforeCompile이 넣는 유니폼 꺼내기 */
function harvest(mat) {
  const sh = { uniforms: {}, vertexShader: '', fragmentShader: 'void main()' };
  mat.onBeforeCompile(sh, null);
  return sh.uniforms;
}

// ── 피 모양 (bloodShape.ts) ─────────────────────
const H = (seed, n) => fract(sin(float(n).mul(12.9898).add(seed.mul(78.233))).mul(43758.5453));
const smin = (a, b, k) => {
  const r = clamp(float(0.5).add(b.sub(a).mul(0.5).div(k)), 0, 1).toVar();
  return mix(b, a, r).sub(r.mul(k).mul(r.oneMinus()));
};
const taper = (p, d, len, ra, rb) => {
  const t = clamp(dot(p, d).div(max(len, 1e-4)), 0, 1).toVar();
  return length(p.sub(d.mul(len).mul(t))).sub(mix(ra, rb, t));
};
const easeOutBack = (x0) => {
  const x = float(x0).sub(1).toVar();
  return x.mul(x).mul(x).mul(2.6).add(x.mul(x).mul(1.6)).add(1);
};
const easeOut = (x0) => {
  const x = clamp(x0, 0, 1).oneMinus().toVar();
  return x.mul(x).mul(x).oneMinus();
};
const loop = (n, name, f) => Loop({ start: int(0), end: int(n), type: 'int', condition: '<', name }, (o) => f(float(o[name]).toVar(), o[name]));

function bShape(p, age, bias, seed, grow) {
  const g = clamp(age.div(grow), 0, 1);
  const body = easeOutBack(g).mul(easeOut(age.div(2)).mul(0.15).add(1)).toVar();
  const spikeG = easeOut(age.sub(grow.mul(0.1)).div(grow.mul(0.9))).toVar();
  const kind = H(seed, 0.5).toVar();
  const spiky = select(kind.lessThan(0.35), 0.15, select(kind.lessThan(0.75), 0.75, 0.45)).toVar();
  const drag = select(kind.greaterThanEqual(0.75), 1, 0.35).toVar();
  const st = bias.mul(drag).mul(0.9).add(1);
  const q = vec2(p.x.sub(bias.mul(drag).mul(0.12)).div(st), p.y.mul(bias.mul(drag).mul(0.15).add(1))).toVar();
  const a = atan(q.y, q.x).toVar();
  const r0 = H(seed, 1.5).mul(0.08).add(0.3).mul(body).mul(
    sin(a.mul(3).add(H(seed, 1).mul(6.28))).mul(0.1)
      .add(sin(a.mul(5).add(H(seed, 2).mul(6.28))).mul(0.06))
      .add(sin(a.mul(9).add(H(seed, 2.5).mul(6.28))).mul(0.03)).add(1),
  ).toVar();
  const d = length(q).sub(r0).toVar();
  loop(3, 'b1', (fi) => {
    const an = H(seed, fi.add(200)).mul(6.2832).toVar();
    const c = vec2(cos(an), sin(an)).mul(r0).mul(H(seed, fi.add(210)).mul(0.3).add(0.75));
    d.assign(smin(d, length(q.sub(c)).sub(r0.mul(H(seed, fi.add(220)).mul(0.25).add(0.35))), 0.08));
  });
  loop(8, 'b2', (fi) => {
    If(H(seed, fi.add(7)).greaterThan(spiky), () => Continue());
    const an = fi.add(H(seed, fi.add(3)).mul(0.9)).div(8).mul(6.2832).toVar();
    const dir = vec2(cos(an), sin(an)).toVar();
    const fwd = max(dir.x, 0), back = max(dir.x.negate(), 0);
    const len = H(seed, fi.add(20)).mul(0.45).add(0.28).mul(bias.mul(fwd).mul(0.8).sub(bias.mul(back).mul(0.5)).add(1)).mul(spikeG).toVar();
    const w = H(seed, fi.add(40)).mul(0.055).add(0.045).mul(body).toVar();
    const sd = taper(p, dir, len, w.mul(1.2), w.mul(0.4)).toVar();
    const bulb = length(p.sub(dir.mul(len))).sub(w.mul(H(seed, fi.add(60)).mul(0.6).add(0.9)).mul(spikeG));
    d.assign(smin(d, smin(sd, bulb, 0.03), 0.09));
  });
  const dd = float(1e3).toVar();
  const dg = easeOutBack(clamp(age.sub(grow.mul(0.5)).div(grow.mul(0.6)), 0, 1)).toVar();
  loop(8, 'b3', (fi) => {
    If(H(seed, fi.add(90)).greaterThan(spiky.mul(0.6).add(0.35)), () => Continue());
    const an = H(seed, fi.add(80)).sub(0.5).mul(6.2832).mul(bias.mul(0.5).oneMinus()).toVar();
    const dir = vec2(cos(an), sin(an)).toVar();
    const dist = H(seed, fi.add(100)).mul(0.38).add(0.55).mul(bias.mul(max(dir.x, 0)).mul(0.4).add(1));
    dd.assign(min(dd, length(p.sub(dir.mul(dist))).sub(H(seed, fi.add(120)).mul(0.05).add(0.03).mul(dg))));
  });
  return vec2(d, dd);
}

/** 흘러내림: d(변수)를 줄기까지 합친 거리로 바꾼다 */
function bDrips(p, d, R, L, age, seed) {
  If(L.greaterThan(0), () => {
    const n = floor(H(seed, 300).mul(2.99)).add(1).toVar();
    loop(3, 'b4', (fi) => {
      If(fi.greaterThanEqual(n), () => Break());
      const x0 = H(seed, fi.add(310)).sub(0.5).mul(0.9).mul(R);
      const w = R.mul(H(seed, fi.add(320)).mul(0.05).add(0.07)).toVar();
      const t = easeOut(age.sub(0.25).sub(H(seed, fi.add(330)).mul(0.3)).div(DRIP_TIME)).toVar();
      const len = L.mul(H(seed, fi.add(340)).mul(0.55).add(0.45)).mul(t).toVar();
      const q = p.sub(vec2(x0, R.mul(-0.15))).toVar();
      const sd = taper(q, vec2(0, -1), len.add(R.mul(0.15)), w, w.mul(0.8)).toVar();
      const bulb = length(q.sub(vec2(0, len.negate().sub(R.mul(0.15))))).sub(w.mul(1.35).mul(smoothstep(0, 0.15, t)));
      d.assign(smin(d, min(sd, bulb), 0.02));
    });
  });
}

/** 물체 자기 좌표 핏자국(surfaceBlood.ts의 fragBody). base 위에 피를 덮은 색을 돌려준다 */
function paintBlood(base, u, pos, nrm, curved) {
  const data = UA(u.uSb);
  const N = U(u.uSbN, 'int');
  const time = U(u.uSbTime), grow = U(u.uSbGrow), rim = U(u.uSbRim);
  const col = vec3(base).toVar();
  If(N.greaterThan(0), () => {
    const bd = float(1e3).toVar(), bdd = float(1e3).toVar(), bdry = float(0).toVar();
    const sn = normalize(nrm).toVar();
    loop(u.uSb.value.length / 4, 'bs', (_, i) => {
      If(i.greaterThanEqual(N), () => Break());
      const s0 = data.element(i.mul(4)).toVar();
      const s1 = data.element(i.mul(4).add(1)).toVar();
      const q = pos.sub(s0.xyz).toVar();
      const plane = abs(dot(q, s1.xyz));
      If(curved ? dot(sn, s1.xyz).lessThan(0.3).or(plane.greaterThan(s0.w.mul(0.6))) : dot(sn, s1.xyz).lessThan(0.9).or(plane.greaterThan(0.025)), () => Continue());
      const age = time.sub(s1.w).toVar();
      const fade = clamp(age.sub(BLOOD_LIFE).div(0.6), 0, 1).oneMinus().toVar();
      If(fade.lessThanEqual(0), () => Continue());
      const s2 = data.element(i.mul(4).add(2)).toVar();
      const s3 = data.element(i.mul(4).add(3)).toVar();
      const R = s0.w;
      const p = vec2(dot(q, cross(s2.xyz, s1.xyz)), dot(q, s2.xyz)).div(max(fade, 0.001)).toVar();
      If(abs(p.x).greaterThan(R.mul(1.3)).or(p.y.greaterThan(R.mul(1.3))).or(p.y.lessThan(R.mul(-1.3).sub(s3.z))), () => Continue());
      const seed = floor(s2.w.add(0.5)).toVar();
      const ca = cos(s3.y).toVar(), sa = sin(s3.y).toVar();
      const pr = vec2(ca.mul(p.x).add(sa.mul(p.y)), ca.mul(p.y).sub(sa.mul(p.x))).div(R).toVar();
      const sh = bShape(pr, age, s3.x, seed, grow).mul(R).toVar();
      const shx = sh.x.toVar();
      bDrips(p, shx, R, s3.z, age, seed);
      const k = max(fade, 0.001);
      shx.mulAssign(k);
      const shy = sh.y.mul(k).toVar();
      If(min(shx, shy).lessThan(min(bd, bdd)), () => bdry.assign(smoothstep(2, 14, age)));
      bd.assign(min(bd, shx));
      bdd.assign(min(bdd, shy));
    });
    const fw = min(max(fwidth(bd), 1e-4), 0.01).toVar();
    const inD = min(bd.add(rim), bdd);
    col.assign(mix(col, U(u.uSbRimColor), smoothstep(fw.negate(), fw, bd).oneMinus()));
    col.assign(mix(col, mix(U(u.uSbColor), U(u.uSbDry), bdry), smoothstep(fw.negate(), fw, inD).oneMinus()));
  });
  return col;
}

// ── 옷 (outfit.ts) ─────────────────────────────
const zig = (a0) => {
  const a = float(a0).toVar();
  return abs(fract(a).sub(0.5)).mul(1.4).add(abs(fract(a.mul(2.37).add(0.31)).sub(0.5)).mul(0.6));
};
function layer(col, cloth, d0) {
  const d = float(d0).toVar();
  const w = clamp(fwidth(d), 1e-4, 0.01).toVar();
  col.assign(mix(col, mix(vec3(0.008), cloth, smoothstep(float(0.009).sub(w), float(0.009).add(w), d)), smoothstep(w.negate(), w, d)));
}
function outfit(base, u) {
  const col = vec3(base).toVar();
  const sh = U(u.uOSh), hip = U(u.uOHip), top = U(u.uOTop), bot = U(u.uOBot), belt = U(u.uOBelt);
  const holes = UA(u.uOHole);
  const p = positionGeometry.div(U(u.uOutK)).toVar();
  const ax = abs(p.x).toVar();
  const ra = vec2(ax.sub(sh.x), p.y.sub(sh.y)).toVar();
  const armT = dot(ra, sh.zw).toVar();
  const armP = dot(ra, vec2(sh.w.negate(), sh.z)).toVar();
  const armholeD = max(armT.negate(), sh.x.sub(0.02).sub(ax)).toVar();
  const onArm = armholeD.lessThan(0);
  const rl = vec2(ax.sub(hip.x), p.y.sub(hip.y)).toVar();
  const legT = max(dot(rl, hip.zw), 0).toVar();
  const legP = dot(rl, vec2(hip.w.negate(), hip.z)).toVar();

  const holeD = float(1).toVar();
  loop(3, 'o1', (_, i) => {
    const h = holes.element(i).toVar();
    If(h.w.lessThanEqual(0), () => Continue());
    const q = p.sub(h.xyz).toVar();
    holeD.assign(min(holeD, length(q).sub(h.w.mul(zig(atan(q.y, q.x.add(q.z)).div(6.2832).mul(7)).mul(0.45).add(0.75)))));
  });
  If(bot.w.greaterThan(0.5).and(onArm.not()), () => {
    const leg = bot.y.sub(bot.z.mul(zig(atan(p.z, legP).div(6.2832).mul(6)))).sub(legT);
    layer(col, U(u.uOBotC), min(select(p.y.lessThan(hip.y.sub(0.02)), leg, bot.x.sub(p.y)), holeD));
  });
  If(top.y.greaterThan(top.x), () => {
    const hem = top.x.sub(top.w.mul(zig(atan(p.z, p.x).div(6.2832).mul(9))));
    const d = min(p.y.sub(hem), top.y.sub(p.y));
    const sleeve = top.z.sub(top.w.mul(0.6).mul(zig(atan(p.z, armP).div(6.2832).mul(6)))).sub(armT);
    layer(col, U(u.uOTopC), min(min(d, max(armholeD, sleeve)), holeD));
  });
  If(belt.z.greaterThan(0.5).and(onArm.not()), () => {
    const by = abs(p.y.sub(belt.x)).toVar();
    layer(col, U(u.uOBeltC), belt.y.sub(by));
    If(belt.w.greaterThan(0.5).and(p.z.greaterThan(0)), () => layer(col, U(u.uOBuckC), min(belt.y.mul(1.05).sub(by), belt.y.mul(1.3).sub(ax))));
  });
  return col;
}

// ── 손자국·멍 (bodyMarks.ts) ────────────────────
const mkMin = (a, b, k) => {
  const h = max(float(k).sub(abs(a.sub(b))), 0).div(k).toVar();
  return min(a, b).sub(h.mul(h).mul(k * 0.25));
};
const mkTaper = (p, a, b, ra, rb) => {
  const pa = p.sub(a).toVar(), ba = b.sub(a).toVar();
  const h = clamp(dot(pa, ba).div(dot(ba, ba)), 0, 1).toVar();
  return length(pa.sub(ba.mul(h))).sub(mix(float(ra), float(rb), h)).toVar();
};
function mkHand(p) {
  const L = 0.155;
  const g = p.mul(L).add(vec2(0, 0.08)).toVar();
  const d = length(g.sub(vec2(0, 0.045)).div(vec2(0.0475, 0.0425))).sub(1).mul(0.0425).toVar();
  for (let i = 0; i < 3; i++) {
    const x = 0.03 - i * 0.03, a = x * 16, len = i === 1 ? 0.0933 : 0.088;
    d.assign(mkMin(d, mkTaper(g, vec2(-x, 0.045), vec2(-x - Math.sin(a) * len, 0.045 + Math.cos(a) * len), 0.026, 0.0185), 0.008));
  }
  d.assign(mkMin(d, mkTaper(g, vec2(0.03, 0.03), vec2(0.03 + Math.sin(1.1) * 0.054, 0.03 + Math.cos(1.1) * 0.054), 0.025, 0.0185), 0.01));
  return d.div(L);
}
const mkBlob = (p, r, seed) => {
  const a = atan(p.y, p.x).toVar();
  return length(p).sub(r.mul(sin(a.mul(3).add(seed)).mul(0.13).add(sin(a.mul(5).add(seed.mul(2.3))).mul(0.08)).add(sin(a.mul(7).add(seed.mul(4.1))).mul(0.05)).add(1)));
};
function marks(base, u) {
  const col = vec3(base).toVar();
  const C = UA(u.uMarkC), Nn = UA(u.uMarkN), T = UA(u.uMarkT), Pp = UA(u.uMarkP);
  const N = normalize(normalGeometry).toVar();
  loop(u.uMarkC.value.length, 'm1', (_, i) => {
    const P = Pp.element(i).toVar();
    If(P.x.add(P.y).lessThanEqual(0.002), () => Continue());
    const c = C.element(i).toVar(), nn = Nn.element(i).toVar(), tt = T.element(i).toVar();
    const size = c.w, n = nn.xyz, t = tt.xyz;
    const d = positionGeometry.sub(c.xyz).toVar();
    const w = smoothstep(0.1, 0.35, dot(N, n)).mul(smoothstep(0.3, 0.5, abs(dot(d, n)).div(size)).oneMinus()).toVar();
    If(w.lessThanEqual(0), () => Continue());
    const p = vec2(dot(d, cross(n, t)).mul(nn.w), dot(d, t)).div(size).toVar();
    If(P.y.greaterThan(0), () => {
      const bo = mkBlob(p, P.z, tt.w).toVar();
      const bi = mkBlob(p.add(vec2(0.03, -0.02)).toVar(), P.z.mul(0.58), tt.w.add(1.7)).toVar();
      const ao = fwidth(bo).mul(0.8).toVar(), ai = fwidth(bi).mul(0.8).toVar();
      col.assign(mix(col, U(u.uBruiseA), P.y.mul(w).mul(smoothstep(ao.negate(), ao, bo).oneMinus())));
      col.assign(mix(col, U(u.uBruiseB), P.y.mul(w).mul(smoothstep(ai.negate(), ai, bi).oneMinus())));
    });
    If(P.x.greaterThan(0), () => {
      const hd = mkHand(p).toVar();
      const aa = fwidth(hd).mul(0.8).toVar();
      col.assign(mix(col, U(u.uFlushCol), P.x.mul(w).mul(0.45).mul(smoothstep(float(0.05).sub(aa), float(0.05).add(aa), hd).oneMinus())));
      col.assign(mix(col, U(u.uHandRim), P.x.mul(w).mul(smoothstep(aa.negate(), aa, hd).oneMinus())));
      col.assign(mix(col, U(u.uHandCol), P.x.mul(w).mul(smoothstep(float(-0.032).sub(aa), float(-0.032).add(aa), hd).oneMinus())));
    });
  });
  return col;
}
/** 부어오름(정점) */
function swell(u) {
  const C = UA(u.uMarkC), Nn = UA(u.uMarkN), Pp = UA(u.uMarkP);
  const s = float(0).toVar();
  loop(u.uMarkC.value.length, 'm2', (_, i) => {
    const w = Pp.element(i).w.toVar();
    If(w.lessThanEqual(0).or(dot(normalGeometry, Nn.element(i).xyz).lessThan(0.2)), () => Continue());
    const c = C.element(i).toVar();
    const d = positionGeometry.sub(c.xyz).toVar();
    s.addAssign(w.mul(exp(dot(d, d).div(c.w.mul(c.w)).mul(-9))));
  });
  return s;
}

// ── 공통 재질 ──────────────────────────────────
const INK = 0x15151a;
function toon(src) {
  const m = new THREE.MeshToonNodeMaterial();
  m.color = src.color; // 같은 객체: 장갑이 달아오르면 같이 바뀐다
  m.emissive = src.emissive;
  m.gradientMap = src.gradientMap;
  m.vertexColors = src.vertexColors;
  m.side = src.side;
  return m;
}
function ink(push) {
  const m = new THREE.MeshBasicNodeMaterial({ color: INK, side: THREE.BackSide, fog: false });
  m.vertexNode = Fn(() => {
    const mv = modelViewMatrix.mul(vec4(positionLocal, 1)).xyz.toVar();
    const vn = normalize(transformNormalToView(normalLocal)).toVar();
    return cameraProjectionMatrix.mul(vec4(push(mv, vn), 1));
  })();
  return m;
}
const thick = (t, mv, hi = 3) => float(t).mul(clamp(mv.z.mul(-0.3), 0.7, hi));

// ── 벽 조각 (walls.ts) ──────────────────────────
const TEX_W = 128;
const qrot = (q, v) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));
function fetchCell(tex) {
  const i = int(attribute('cell', 'float').add(0.5)).mul(2).toVar();
  const x = i.mod(TEX_W), y = i.div(TEX_W);
  return [textureLoad(tex, ivec2(x, y)).toVar(), textureLoad(tex, ivec2(x.add(1), y)).toVar()];
}
function wallMat(src) {
  const u = harvest(src);
  const m = toon(src);
  const tex = u.cellTex.value;
  m.positionNode = Fn(() => {
    const [P, Q] = fetchCell(tex);
    return select(P.w.equal(-1), attribute('restPos', 'vec3'), qrot(Q, positionGeometry.mul(abs(P.w))).add(P.xyz));
  })();
  m.normalNode = normalize(transformNormalToView(varying(Fn(() => qrot(fetchCell(tex)[1], normalGeometry))())));
  // 그림자: 떨어진 조각만. WebGPU는 그림자용 polygonOffset을 따로 못 줘서 태양 반대쪽으로 조금 밀어 대신한다
  m.castShadowPositionNode = Fn(() => {
    const [P, Q] = fetchCell(tex);
    // 원본의 polygonOffset(4, 10)처럼 빛에 비스듬한 면일수록 더 민다
    const nl = clamp(abs(dot(qrot(Q, normalGeometry), wallShadow.dir)), 0.1, 1).toVar();
    const tan = nl.mul(nl).oneMinus().sqrt().div(nl);
    const p = qrot(Q, positionGeometry.mul(P.w)).add(P.xyz).sub(wallShadow.dir.mul(tan.mul(wallShadow.texel * 4).add(0.02)));
    return select(P.w.lessThan(0), vec3(0, -1e4, 0), p);
  })();
  m.outputNode = Fn(() => {
    const col = output.rgb.toVar();
    const b = varying(attribute('blood', 'vec3'));
    If(b.z.greaterThan(0.5), () => {
      // WebGPU 그림판은 위가 0이라 세로를 뒤집어 읽는다
      const bl = texture(u.uBloodTex.value, vec2(b.x, b.y.oneMinus())).level(0).toVar();
      const bd = float(0.5).sub(bl.r).mul(WB_RAMP).toVar();
      const bdd = float(0.5).sub(bl.g).mul(WB_RAMP);
      const fw = max(fwidth(bd), 1e-4).toVar();
      col.assign(mix(col, U(u.uBloodRimColor), smoothstep(fw.negate(), fw, bd).oneMinus()));
      col.assign(mix(col, mix(U(u.uBloodColor), U(u.uBloodDry), bl.b), smoothstep(fw.negate(), fw, min(bd.add(U(u.uBloodRim)), bdd)).oneMinus()));
    });
    return vec4(col, output.a);
  })();
  return m;
}
/** 햇빛이 오는 방향(world.ts가 채운다) */
export const wallShadow = { dir: uniform(new THREE.Vector3(0, 1, 0)), texel: 0.04 };

function wallOutline(src) {
  const tex = src.uniforms.cellTex.value;
  const m = new THREE.MeshBasicNodeMaterial({ color: INK, side: THREE.BackSide, fog: false });
  m.vertexNode = Fn(() => {
    const [P, Q] = fetchCell(tex);
    const p = positionGeometry.toVar(), n = normalGeometry.toVar();
    If(P.w.lessThan(0), () => {
      const l = length(n.xy).toVar();
      n.assign(select(l.greaterThan(1e-4), vec3(n.xy.div(max(l, 1e-4)), 0), vec3(0)));
      p.z.mulAssign(0.99);
    });
    const mv = cameraViewMatrix.mul(vec4(qrot(Q, p.mul(abs(P.w))).add(P.xyz), 1)).xyz.toVar();
    const vn = mat3(cameraViewMatrix).mul(qrot(Q, n));
    return cameraProjectionMatrix.mul(vec4(mv.add(vn.mul(thick(0.025, mv))), 1));
  })();
  return m;
}

// ── 벽 피 그림판 (wallBlood.ts) ──────────────────
export function boardMat(src) {
  const m = new THREE.NodeMaterial();
  m.depthTest = m.depthWrite = false;
  m.blending = THREE.CustomBlending;
  m.blendEquation = THREE.MaxEquation;
  m.blendSrc = m.blendDst = THREE.OneFactor;
  const A = attribute('aA', 'vec4'), B = attribute('aB', 'vec4'), C = attribute('aC', 'vec2');
  const local = Fn(() => mix(vec2(B.x.mul(-1.3), B.x.mul(-1.3).sub(B.y)), vec2(B.x.mul(1.3)), positionGeometry.xy.add(0.5)))();
  m.vertexNode = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(C.add(local), 0, 1));
  const vP = varying(local), vA = varying(A), vB = varying(B), vY = varying(C.y.add(local.y));
  const time = U(src.uniforms.uTime), grow = U(src.uniforms.uGrow);
  m.fragmentNode = Fn(() => {
    Discard(vY.lessThan(vB.z).or(vY.greaterThan(vB.w)));
    const seed = floor(vA.y.add(0.5)).toVar();
    const age = time.sub(vA.x).toVar();
    const fade = max(clamp(age.sub(BLOOD_LIFE).div(0.6), 0, 1).oneMinus(), 0.001).toVar();
    const p = vP.div(fade).toVar();
    const ca = cos(vA.w).toVar(), sa = sin(vA.w).toVar();
    const pr = vec2(ca.mul(p.x).add(sa.mul(p.y)), ca.mul(p.y).sub(sa.mul(p.x))).div(vB.x).toVar();
    const sh = bShape(pr, age, vA.z, seed, grow).mul(vB.x).toVar();
    const x = sh.x.toVar();
    bDrips(p, x, vB.x, vB.y, age, seed);
    const s = vec2(x, sh.y).mul(fade).toVar();
    return vec4(clamp(vec2(0.5).sub(s.div(WB_RAMP)), 0, 1), smoothstep(2, 14, age).mul(step(min(s.x, s.y), 0)), 1);
  })();
  return m;
}

// ── 연기 (smoke.ts) ─────────────────────────────
const smHash = (p0) => {
  const p = fract(p0.mul(0.3183099).add(0.1)).mul(17).toVar();
  return fract(p.x.mul(p.y).mul(p.z).mul(p.x.add(p.y).add(p.z)));
};
const smNoise = Fn(([x]) => {
  const i = floor(x).toVar();
  const f0 = fract(x).toVar();
  const f = f0.mul(f0).mul(f0.mul(-2).add(3)).toVar();
  const h = (a, b, c) => smHash(i.add(vec3(a, b, c)));
  return mix(
    mix(mix(h(0, 0, 0), h(1, 0, 0), f.x), mix(h(0, 1, 0), h(1, 1, 0), f.x), f.y),
    mix(mix(h(0, 0, 1), h(1, 0, 1), f.x), mix(h(0, 1, 1), h(1, 1, 1), f.x), f.y),
    f.z,
  );
});
function smokeMat(src, u) {
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  m.color = src.color;
  const dis = varying(attribute('aDis', 'float'));
  const obj = varying(positionGeometry.add(attribute('aSeed', 'float').mul(vec3(17.3, 31.7, 11.1))));
  m.colorNode = Fn(() => {
    const q = obj.mul(U(u.uNoiseScale)).toVar();
    const n = clamp(smNoise(q).mul(0.8).add(smNoise(q.mul(2.03)).mul(0.2)).sub(0.2).div(0.6), 0, 1).toVar();
    Discard(n.lessThan(dis));
    const edge = n.lessThan(dis.add(U(u.uEdge).mul(min(dis.mul(6), 1)))).or(frontFacing.not());
    const shade = select(dot(normalWorld, U(u.uSmokeLight)).greaterThan(U(u.uShadeCut)), 1, U(u.uShadeDark));
    return vec4(materialColor.mul(select(edge, U(u.uEdgeShade), 1)).mul(U(u.uLitBright)).mul(shade), 1);
  })();
  return m;
}

// ── 종류별 변환 ─────────────────────────────────
const cache = new WeakMap();
function build(src, mesh) {
  const key = Object.hasOwn(src, 'customProgramCacheKey') ? src.customProgramCacheKey() : '';
  if (src.isMeshToonMaterial) {
    if (key === 'wallcells') return wallMat(src);
    if (key === 'body-marks') {
      const u = harvest(src);
      const m = toon(src);
      m.positionNode = Fn(() => positionLocal.add(normalLocal.mul(swell(u))))();
      m.colorNode = Fn(() => marks(outfit(materialColor, u), u))();
      m.outputNode = Fn(() => vec4(paintBlood(output.rgb, u, positionGeometry, normalGeometry, true), output.a))();
      return m;
    }
    if (key === 'surfaceBlood') {
      const u = harvest(src);
      const m = toon(src);
      m.outputNode = Fn(() => vec4(paintBlood(output.rgb, u, positionGeometry.add(U(u.uSbOff)), normalGeometry, false), output.a))();
      return m;
    }
    if (key === 'puffGlove') {
      const u = harvest(src);
      const m = toon(src);
      m.setupPositionView = () => {
        const n = normalize(transformNormalToView(normalLocal));
        return modelViewMatrix.mul(vec4(positionLocal, 1)).xyz.add(n.mul(U(u.uSwell)).mul(U(u.uSag).mul(max(n.y.negate(), 0)).add(1)));
      };
      m.outputNode = Fn(() => {
        const hl = dot(normalView, normalize(vec3(-0.4, 0.75, 1))).toVar();
        const aa = fwidth(hl).toVar();
        return vec4(mix(output.rgb, vec3(1, 0.94, 0.92), U(u.uShine).mul(0.85).mul(smoothstep(float(0.955).sub(aa), float(0.955).add(aa), hl))), output.a);
      })();
      return m;
    }
    if (key === 'drop') {
      const m = toon(src);
      m.outputNode = vec4(mix(output.rgb, vec3(1), smoothstep(0.86, 0.88, dot(normalView, normalize(vec3(-0.45, 0.6, 0.66))))), output.a);
      return m;
    }
    if (Object.hasOwn(src, 'onBeforeCompile')) {
      const u = harvest(src);
      if (u.uNoiseScale) return smokeMat(src, u);
      console.warn('[webgpu-test] 옮기지 않은 재질', key);
    }
    return toon(src);
  }
  if (key === 'dummy-outline') {
    const u = harvest(src);
    const m = ink((mv, vn) => {
      const p = mv.add(vn.mul(thick(0.02, mv, 1.6))).toVar();
      return p.add(normalize(p).mul(0.06)); // 깊이만 조금 멀리
    });
    m.positionNode = Fn(() => positionLocal.add(normalLocal.mul(swell(u))))();
    return m;
  }
  if (src.isShaderMaterial) {
    const u = src.uniforms;
    if (u.cellTex) return wallOutline(src);
    if (u.uSwell)
      return ink((mv, vn) => mv.add(vn.mul(thick(U(u.thickness), mv).add(U(u.uSwell).mul(U(u.uSag).mul(max(vn.y.negate(), 0)).add(1))))));
    if (u.thickness) return ink((mv, vn) => mv.add(vn.mul(thick(U(u.thickness), mv))));
    if (u.thick) {
      // 물방울 외곽선: 인스턴스 행렬 전에 부풀려야 해서 모양 자체를 부풀려 둔다
      const g = mesh.geometry.clone();
      const p = g.attributes.position, n = g.attributes.normal;
      for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + n.getX(i) * u.thick.value, p.getY(i) + n.getY(i) * u.thick.value, p.getZ(i) + n.getZ(i) * u.thick.value);
      mesh.geometry = g;
      return ink((mv) => mv);
    }
    console.warn('[webgpu-test] 옮기지 않은 셰이더', src);
    return new THREE.MeshBasicNodeMaterial({ color: 0xff00ff });
  }
  // 기본 재질(얼굴 등)
  const m = new THREE.MeshBasicNodeMaterial({ vertexColors: src.vertexColors, side: src.side, transparent: src.transparent, opacity: src.opacity });
  m.color = src.color;
  m.polygonOffset = src.polygonOffset;
  m.polygonOffsetFactor = src.polygonOffsetFactor;
  m.polygonOffsetUnits = src.polygonOffsetUnits;
  return m;
}

/** 장면 안의 재질을 전부 WebGPU용으로 바꾼다 */
export function convertScene(scene) {
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const src = o.material;
    if (src.isNodeMaterial) return;
    let m = cache.get(src);
    if (!m || src.uniforms?.thick) cache.set(src, (m = build(src, o)));
    o.material = m;
    o.customDepthMaterial = undefined;
  });
}

// ── 후처리 (post.ts) ────────────────────────────
export function postNode(rt, fx) {
  const e = (n) => U(fx.u(n));
  const hash1 = (n) => fract(sin(n.mul(12.9898)).mul(43758.5453));
  return Fn(() => {
    const raw = uv();
    const p = vec2(raw.x, raw.y.oneMinus()).toVar(); // 게임과 같은 좌표(아래가 0)
    const aspect = e('uAspect'), center = e('uCenter'), amp = e('uShockAmp'), radius = e('uShockRadius');
    const asp = vec2(aspect, 1);
    If(amp.greaterThan(0), () => {
      const d = p.sub(center).mul(asp).toVar();
      const dist = length(d).toVar();
      const k = dist.sub(radius).div(0.06).toVar();
      p.subAssign(d.div(max(dist, 1e-4)).div(asp).mul(exp(k.mul(k).negate()).mul(amp)));
    });
    const c = texture(rt.texture, vec2(p.x, p.y.oneMinus())).level(0).rgb.toVar();
    const d = p.sub(center).mul(asp).toVar();
    const dist = length(d).toVar();
    If(amp.greaterThan(0), () => {
      const k = dist.sub(radius).div(0.02).toVar();
      c.addAssign(exp(k.mul(k).negate()).mul(amp).mul(5));
    });
    const lines = e('uLines'), ls = e('uLineSeed');
    If(lines.greaterThan(0), () => {
      const u = atan(d.y, d.x).add(Math.PI).div(Math.PI * 2).mul(110).toVar();
      const seg = floor(u).toVar();
      const r = hash1(seg.add(ls)).toVar();
      const inner = r.mul(0.3).add(0.3).toVar();
      const mid = hash1(seg.add(ls).add(7)).sub(0.5).mul(0.4).add(0.5);
      const half = hash1(seg.add(ls).add(13)).mul(0.2).add(0.22).mul(clamp(dist.sub(inner).div(0.45), 0, 1)).toVar();
      const off = abs(fract(u).sub(mid));
      const aa = min(fwidth(u), 0.2).toVar();
      const m = step(0.5, r).mul(smoothstep(half.sub(aa), half.add(aa), off).oneMinus()).mul(step(inner, dist));
      c.assign(mix(c, vec3(1, 0.98, 0.92), m.mul(lines)));
    });
    const v = p.sub(0.5).mul(asp).toVar();
    const r = length(v).toVar();
    c.mulAssign(e('uVignette').mul(smoothstep(0.35, 1, r)).oneMinus());
    const aura = e('uAura'), beat = e('uAuraBeat'), time = e('uTime');
    If(aura.greaterThan(0), () => {
      const ang = atan(v.y, v.x).toVar();
      const wob = sin(ang.mul(7).add(time.mul(5))).mul(0.05).add(sin(ang.mul(13).sub(time.mul(7))).mul(0.04)).toVar();
      const k = smoothstep(float(0.5).sub(beat.mul(0.035)), 0.97, r.add(wob));
      const col = mix(vec3(1, 0.22, 0.08), vec3(1, 0.82, 0.25), smoothstep(0.6, 1, r.add(wob.mul(2))));
      c.assign(mix(c, mix(col, vec3(1, 0.1, 0.04), beat.mul(0.45)), k.mul(aura).mul(beat.mul(0.25).add(0.55))));
    });
    const flash = e('uFlash');
    If(flash.greaterThan(0), () => {
      const l = dot(c, vec3(0.299, 0.587, 0.114)).toVar();
      const red = mix(vec3(0.04), vec3(1, 0.2, 0.14), step(0.4, l));
      c.assign(mix(c, select(e('uFlashMode').lessThan(1.5), vec3(step(l, 0.4)), red), flash));
    });
    return vec4(c, 1);
  })();
}
