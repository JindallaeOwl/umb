// @ts-nocheck — 시험용 페이지(게임 빌드에는 들어가지 않는다)
import * as THREE from 'three';
import { tuning } from '../debug/tuning';
import { Graphics } from '../render/renderer';
import { PostFX } from '../render/post';
import { SHOTS, TestWorld } from './world';

// webgpu.html             → 좌우 비교 화면(아래 두 개를 iframe으로 띄운다)
// webgpu.html?mode=webgl  → 지금 게임의 렌더러
// webgpu.html?mode=webgpu → WebGPU 렌더러 (&mode=webgpu-gl: 같은 코드를 WebGL2로 돌림 = WebGPU가 없는 브라우저)
const MODES = { webgl: '지금 (WebGL)', webgpu: 'WebGPU', 'webgpu-gl': '새 방식 + WebGL2' };
const mode = new URLSearchParams(location.search).get('mode');

// ── 화면 하나 ─────────────────────────────────
function webglSide(box) {
  const gfx = new Graphics(box);
  gfx.applyLook(tuning.look);
  return {
    gfx,
    label: 'WebGL2',
    warmup: () => gfx.warmup(),
    draw(w) {
      w.paintBoard(gfx.renderer);
      gfx.composer.render(1 / 60);
    },
    done: () => waitGL(gfx.renderer.getContext()),
  };
}
/** GPU가 시킨 일을 다 끝낼 때까지 기다린다 */
async function waitGL(gl) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
}

async function webgpuSide(box, forceWebGL) {
  const GPU = await import('three/webgpu');
  const { convertScene, postNode, boardMat, wallShadow } = await import('./tsl');
  const { SUN_DIR } = await import('../world/sun');
  const renderer = new GPU.WebGPURenderer({ antialias: false, forceWebGL, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = GPU.PCFShadowMap;
  box.appendChild(renderer.domElement);
  await renderer.init();
  if (!forceWebGL && !renderer.backend.isWebGPUBackend) throw new Error('이 브라우저에서는 WebGPU를 쓸 수 없습니다');

  const { PAL } = await import('../render/palette');
  const aspect = innerWidth / innerHeight;
  const gfx = {
    renderer,
    scene: new THREE.Scene(),
    handScene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(78, aspect, 0.05, 200),
    handCamera: new THREE.PerspectiveCamera(62, aspect, 0.01, 5),
    post: new PostFX(),
  };
  gfx.scene.background = new THREE.Color(PAL.skyHorizon);
  gfx.scene.fog = new THREE.Fog(PAL.skyHorizon, 40, 110);
  // 조명은 게임 코드를 그대로 빌려 쓴다
  Graphics.prototype.setupLights.call(gfx);
  Graphics.prototype.applyLook.call(gfx, tuning.look);
  wallShadow.dir.value.copy(gfx.sun.position).normalize();

  // 게임의 후처리 버퍼와 같은 조건: 8비트 sRGB, MSAA 4배
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const rt = new GPU.RenderTarget(size.x, size.y, { samples: 4, type: THREE.UnsignedByteType, colorSpace: THREE.SRGBColorSpace });
  const pipe = new GPU.RenderPipeline(renderer, postNode(rt, gfx.post.effect));
  addEventListener('resize', () => {
    for (const c of [gfx.camera, gfx.handCamera]) (c.aspect = innerWidth / innerHeight), c.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    renderer.getDrawingBufferSize(size);
    rt.setSize(size.x, size.y);
  });
  const side = {
    gfx,
    label: renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2 (새 방식)',
    async warmup(w) {
      convertScene(gfx.scene);
      convertScene(gfx.handScene);
      w.wallBlood.mesh.material = boardMat(w.wallBlood.mat);
      w.wallBlood.compiled = true;
      const hidden = [];
      for (const s of [gfx.scene, gfx.handScene]) s.traverse((o) => !o.visible && hidden.push(o));
      for (const o of hidden) o.visible = true;
      side.draw(w);
      for (const o of hidden) o.visible = false;
    },
    draw(w) {
      w.paintBoard(renderer);
      renderer.setRenderTarget(rt);
      renderer.autoClearColor = true;
      renderer.render(gfx.scene, gfx.camera);
      renderer.autoClearColor = false; // 손은 깊이만 지우고 위에 덮어 그린다
      renderer.render(gfx.handScene, gfx.handCamera);
      renderer.autoClearColor = true;
      renderer.setRenderTarget(null);
      pipe.render();
    },
    nextFrame: () => renderer._nodes.nodeFrame.update(), // 한 번에 여러 번 그릴 때도 그림자를 매번 새로 그리게
    async done() {
      const bk = renderer.backend;
      if (bk.isWebGPUBackend) await bk.device.queue.onSubmittedWorkDone();
      else {
        bk.state.bindFramebuffer(bk.gl.FRAMEBUFFER, null);
        await waitGL(bk.gl);
      }
    },
  };
  return side;
}

async function child() {
  const box = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'view' }));
  try {
    const side = mode === 'webgl' ? webglSide(box) : await webgpuSide(box, mode === 'webgpu-gl');
    const world = new TestWorld(side.gfx);
    await world.init();
    await side.warmup(world);
    const api = {
      label: side.label,
      show(shot, frame) {
        world.goto(shot, frame);
        side.draw(world);
      },
      // 속도 재기: 장면마다 여러 순간에서, 같은 화면을 연달아 그리고 GPU가 끝날 때까지의 실제 시간을 잰다.
      // (GPU 타이머는 WebGL과 WebGPU가 재는 구간이 달라 비교에 쓸 수 없다)
      async bench(report) {
        const rows = [];
        const N = 40;
        for (let s = 0; s < SHOTS.length; s++) {
          report?.(SHOTS[s].name);
          const all = [], cpu = [];
          for (let k = 1; k <= 5; k++) {
            world.goto(s, Math.round((SHOTS[s].frames * k) / 5.5));
            for (let i = 0; i < 5; i++) side.nextFrame?.(), side.draw(world); // 준비 운동
            await side.done();
            for (let r = 0; r < 3; r++) {
              await new Promise(requestAnimationFrame);
              const t = performance.now();
              for (let i = 0; i < N; i++) side.nextFrame?.(), side.draw(world);
              cpu.push((performance.now() - t) / N);
              await side.done();
              all.push((performance.now() - t) / N);
            }
          }
          const mid = (a) => a.sort((x, y) => x - y)[a.length >> 1];
          rows.push({ name: SHOTS[s].name, all: mid(all), cpu: mid(cpu) });
        }
        return rows;
      },
    };
    Object.assign(window, { __side: side, __world: world, __api: api });
    if (parent === window) {
      let f = 0, s = 0;
      const tick = () => (requestAnimationFrame(tick), ++f > SHOTS[s].frames && ((f = 1), (s = (s + 1) % SHOTS.length)), api.show(s, f));
      if (!new URLSearchParams(location.search).has('hold')) tick();
    }
  } catch (e) {
    window.__error = String(e?.message ?? e);
    box.innerHTML = `<p style="padding:60px 24px">${window.__error}</p>`;
    console.error(e);
  }
}

// ── 비교 화면 ─────────────────────────────────
function compare() {
  const el = (tag, props = {}, up = document.body) => up.appendChild(Object.assign(document.createElement(tag), props));
  let left, right, rightMode = 'webgpu', shot = 0, frame = 1, playing = true, split = 0.5, acc = 0, last = 0, slow = 1, benching = false;
  const load = async (m) => {
    const f = el('iframe', { src: `?mode=${m}` });
    document.body.prepend(f);
    while (!f.contentWindow?.__api && !f.contentWindow?.__error) await new Promise((r) => setTimeout(r, 50));
    return f;
  };
  const drag = el('div', { id: 'drag' });
  const line = el('div', { id: 'line' });
  const tagL = el('div', { className: 'tag', id: 'tagL', textContent: MODES.webgl });
  const tagR = el('div', { className: 'tag', id: 'tagR' });
  const bar = el('div', { id: 'bar' });
  const out = el('div', { id: 'out', hidden: true });

  const setSplit = (x) => {
    split = Math.min(1, Math.max(0, x));
    line.style.left = `${split * 100}%`;
    if (right) right.style.clipPath = `inset(0 0 0 ${split * 100}%)`;
  };
  drag.onpointerdown = (e) => (drag.setPointerCapture(e.pointerId), setSplit(e.clientX / innerWidth));
  drag.onpointermove = (e) => e.buttons && setSplit(e.clientX / innerWidth);

  const shots = SHOTS.map((s, i) => el('button', { textContent: s.name, onclick: () => ((shot = i), (frame = 1), mark()) }, bar));
  const mark = () => shots.forEach((b, i) => b.classList.toggle('on', i === shot));
  const play = el('button', { textContent: '멈춤', onclick: () => ((playing = !playing), (play.textContent = playing ? '멈춤' : '재생')) }, bar);
  el('button', { textContent: '한 프레임', onclick: () => (playing && play.click(), next(1)) }, bar);
  const slowB = el('button', { textContent: '느리게', onclick: () => ((slow = slow === 1 ? 0.2 : 1), slowB.classList.toggle('on', slow < 1)) }, bar);
  const pick = el('select', { onchange: () => start(pick.value) }, bar);
  for (const m of ['webgpu', 'webgpu-gl']) el('option', { value: m, textContent: `오른쪽: ${MODES[m]}` }, pick);
  el('button', { textContent: '속도 재기', onclick: bench }, bar);

  const next = (n) => {
    frame += n;
    if (frame > SHOTS[shot].frames) frame = 1;
  };
  // 물리가 앞서 지나온 장면의 영향을 조금 받으므로, 두 쪽을 항상 같이 새로 띄워 똑같은 순서로 돌린다
  async function start(m) {
    rightMode = m;
    left?.remove(), right?.remove();
    left = right = null;
    tagR.textContent = '준비 중…';
    const a = await load('webgl');
    const b = await load(m);
    a.after(b);
    frame = 1;
    left = a;
    right = b;
    tagR.textContent = b.contentWindow.__error ?? MODES[m];
    setSplit(split);
  }
  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (benching || !left) return;
    if (playing) {
      acc += dt * 60 * slow;
      const n = Math.floor(acc);
      acc -= n;
      if (n) next(n);
    }
    left.contentWindow.__api?.show(shot, frame);
    right?.contentWindow.__api?.show(shot, frame);
  }

  // 한 번에 하나만 띄워 잰다(두 화면이 GPU를 나눠 쓰지 않게)
  async function bench() {
    if (benching) return;
    benching = true;
    left?.remove(), right?.remove();
    left = right = null;
    out.hidden = false;
    const res = {};
    for (const m of Object.keys(MODES)) {
      out.textContent = `${MODES[m]} 준비 중…`;
      const f = await load(m);
      if (f.contentWindow.__api) res[m] = await f.contentWindow.__api.bench((n) => (out.textContent = `${MODES[m]} 재는 중: ${n}`));
      f.remove();
    }
    window.__bench = res;
    const ms = (v) => (v == null ? '–' : v.toFixed(2));
    const cols = Object.keys(res);
    const table = (title, key) =>
      `<h3>${title}</h3><table><tr><th>장면</th>${cols.map((m) => `<th>${MODES[m]}</th>`).join('')}</tr>${SHOTS.map((s, i) => `<tr><td>${s.name}</td>${cols.map((m) => `<td>${ms(res[m][i][key])}</td>`).join('')}</tr>`).join('')}</table>`;
    out.innerHTML = `${innerWidth}×${innerHeight}, 배율 ${Math.min(devicePixelRatio, 1.5)}, 단위 ms (작을수록 빠름)` +
      table('한 화면 그리는 데 걸린 실제 시간', 'all') + table('그중 CPU가 그리기 명령을 만든 시간', 'cpu');
    el('p', {}, out);
    el('button', { textContent: '닫고 비교로 돌아가기', onclick: () => ((out.hidden = true), (benching = false), start(rightMode)) }, out);
  }
  Object.assign(window, { __cmp: { bench, set: (s, f) => ((shot = s), (frame = f), (playing = false), mark()), split: setSplit } });
  mark();
  setSplit(0.5);
  start('webgpu');
  requestAnimationFrame(tick);
}

if (mode) child();
else compare();
