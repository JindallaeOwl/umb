import { rand } from '../core/pool';
import * as THREE from 'three';
import { tuning } from '../debug/tuning';

// 효과음: src/assets/sfx/<이벤트>/ 폴더에 넣은 파일을 자동으로 찾아 쓴다.
// 이벤트마다 여러 개를 넣으면 무작위로 골라 음높이를 살짝 바꿔 틀어서 반복감이 없다.
// 파일이 없는 이벤트는 Web Audio 합성음으로 대신한다.
//   slap: 손바닥 '착'(젖은 수건 타격을 짧게 가공) / punch: 몸이 벽에 꽂히는 묵직한 타격(벽꿍에 겹침)
//   thud: 몸이 벽·바닥에 부딪힘 / slam: 세게 부딪힐 때 겹치는 '쾅' / boom: 아주 셀 때 겹치는 폭발 '콰앙'
//   <plaster|brick|wood>break: 벽 재질별로 깨지는 소리 / <…>land: 그 조각이 바닥에 떨어지는 소리
//   crash: 상자·의자 부서짐 / whoosh: 가볍게 휘두름 / swing: 묵직하게 휘두름
//   pop: 카툰 '뿅'(벽 메워짐·허수아비 다시 서기) / grab: 옷 움켜쥠 / ding: 퍼펙트 타이밍 / fly: 날아갈 때 (없으면 swing을 음높이 올려 쓴다)
//   canhiss: 쥬스 캔 틈새로 김 새는 '칙' / canclick: 따개 열리는 '딸깍' / canclack: 따개가 뚜껑에 떨어지는 '탁'
//   차지 소리는 녹음 없이 합성한다(chargeStart 참고)
// 출처는 src/assets/sfx/CREDITS.txt
const FILES = import.meta.glob('../assets/sfx/*/*.{ogg,mp3,wav}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
export type WallSound = 'plaster' | 'brick' | 'wood';
export type SfxEvent =
  | `${WallSound}${'break' | 'land'}`
  | 'slap' | 'punch' | 'thud' | 'slam' | 'boom' | 'crash' | 'whoosh' | 'swing' | 'grab' | 'ding' | 'fly' | 'pop' | 'canhiss' | 'canclick' | 'canclack' | 'gulp' | 'canclang' | 'enginelow' | 'engineroar';

const smooth = (a: number, b: number, x: number) => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};
const _pos = new THREE.Vector3();
const _up = new THREE.Vector3();

export class Sfx {
  private ear = new THREE.Vector3();
  private earFwd = new THREE.Vector3(0, 0, -1);
  private ctx: AudioContext | null = null;
  private banks = new Map<string, AudioBuffer[]>();
  private master!: GainNode;
  private reverbSend!: GainNode;
  private noise!: AudioBuffer;
  // 차지 중 합성 소리: 버스(놓으면 한꺼번에 줄인다), 바람 잡음과 필터·떨림, 다음 딸깍 시각
  private charge: {
    bus: GainNode;
    air: AudioBufferSourceNode;
    band: BiquadFilterNode;
    airGain: GainNode;
    lfo: OscillatorNode;
    depth: GainNode;
    next: number; // 다음 딸깍 시각
    c: number;
  } | null = null;

  // 사용자 입력(클릭) 후에만 오디오를 켤 수 있다
  resume() {
    if (!this.ctx) this.build();
    if (this.ctx!.state === 'suspended') this.ctx!.resume();
  }

  private build() {
    const ctx = new AudioContext();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 6;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.connect(comp);

    // 방 울림: 회색 방 크기의 초기 반사음 몇 개 + 0.6초쯤 사라지는 꼬리.
    // 꼬리는 시간이 갈수록 어두워진다(벽이 고음을 먼저 먹는다). 좌우 채널을 따로 만들어 넓게 퍼지게 한다
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * 0.75);
    const ir = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const a = 0.9 * Math.exp(-t / 0.08) + 0.15; // 고음이 천천히 줄어든다(너무 어두우면 먹먹하다)
        lp += a * (Math.random() * 2 - 1 - lp);
        d[i] = t < 0.008 ? 0 : lp * Math.exp(-t / 0.09) * 0.5;
      }
      const taps = [0.009, 0.013, 0.019, 0.024, 0.031, 0.042];
      taps.forEach((tt, k) => {
        const i = Math.floor((tt + rand(-0.0015, 0.0015)) * sr);
        d[i] += (k % 2 === ch ? 0.55 : 0.4) * Math.exp(-tt / 0.03) * (Math.random() < 0.5 ? -1 : 1);
      });
    }
    const conv = ctx.createConvolver();
    conv.buffer = ir;
    this.reverbSend = ctx.createGain();
    this.reverbSend.connect(conv);
    conv.connect(this.master);

    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.loadFiles(ctx);
    // 다른 탭으로 가면 게임이 멈추는데 엔진·바람 소리만 계속 울리지 않게
    document.addEventListener('visibilitychange', () => (document.hidden ? ctx.suspend() : ctx.resume()));
  }

  // 첫 클릭 때 한 번만 전부 불러와 디코딩해 둔다 (플레이 중에는 버퍼를 재사용)
  private loadFiles(ctx: AudioContext) {
    for (const [path, url] of Object.entries(FILES)) {
      const ev = path.split('/').slice(-2)[0];
      fetch(url)
        .then((r) => r.arrayBuffer())
        .then((b) => ctx.decodeAudioData(b))
        .then((buf) => {
          const list = this.banks.get(ev) ?? [];
          list.push(buf);
          this.banks.set(ev, list);
        })
        .catch(() => {});
    }
  }

  // 매 프레임 카메라 위치·방향을 귀로 삼는다
  listen(cam: THREE.Camera) {
    cam.getWorldPosition(this.ear);
    cam.getWorldDirection(this.earFwd);
    const l = this.ctx?.listener;
    if (!l || !l.positionX) return;
    const t = this.ctx!.currentTime;
    l.positionX.setValueAtTime(this.ear.x, t);
    l.positionY.setValueAtTime(this.ear.y, t);
    l.positionZ.setValueAtTime(this.ear.z, t);
    _up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    l.forwardX.setValueAtTime(this.earFwd.x, t);
    l.forwardY.setValueAtTime(this.earFwd.y, t);
    l.forwardZ.setValueAtTime(this.earFwd.z, t);
    l.upX.setValueAtTime(_up.x, t);
    l.upY.setValueAtTime(_up.y, t);
    l.upZ.setValueAtTime(_up.z, t);
  }

  // 소리가 날 자리: 그 위치에 좌우 패너를 두고, 방 울림에도 조금 보낸다. 위치가 없으면 귀 앞 정중앙
  private spot(p?: THREE.Vector3) {
    const ctx = this.ctx!;
    const input = ctx.createGain();
    const spread = p ? tuning.fx.soundSpread : 0;
    _pos.copy(this.ear).addScaledVector(this.earFwd, 1);
    if (p) _pos.lerp(p, spread);
    const pan = new PannerNode(ctx, {
      panningModel: 'equalpower', // HRTF는 고음('착')을 깎아 먹먹해진다. 좌우 음량 차이로만 위치를 낸다
      distanceModel: 'inverse',
      refDistance: 4, // 방 안 거리(몇 m)로는 거의 작아지지 않게. 멀다고 임팩트가 죽으면 안 된다
      rolloffFactor: 0.6,
      positionX: _pos.x,
      positionY: _pos.y,
      positionZ: _pos.z,
    });
    input.connect(pan);
    pan.connect(this.master);
    // 멀수록 울림 비중이 커진다
    const room = ctx.createGain();
    room.gain.value = tuning.fx.room * (0.7 + Math.min(1, _pos.distanceTo(this.ear) / 8) * 0.8);
    input.connect(room);
    room.connect(this.reverbSend);
    return input;
  }

  has(ev: SfxEvent) {
    return (this.banks.get(ev)?.length ?? 0) > 0;
  }

  // 녹음 파일 재생. 없으면 false → 호출한 쪽이 합성음으로 대신한다
  private sample(ev: SfxEvent, gain: number, rate = 1, opts: { at?: number; reverb?: number; rateTo?: number; dest?: AudioNode } = {}) {
    const ctx = this.ctx;
    const list = this.banks.get(ev);
    if (!ctx || !list || list.length === 0) return null;
    const src = ctx.createBufferSource();
    src.buffer = list[Math.floor(Math.random() * list.length)];
    const r = rate * rand(0.93, 1.07);
    const at = opts.at ?? ctx.currentTime;
    src.playbackRate.setValueAtTime(r, at);
    // 음높이를 끌어올리며 재생 (카툰식 '휘이익')
    if (opts.rateTo) src.playbackRate.linearRampToValueAtTime(opts.rateTo, at + src.buffer.duration / ((r + opts.rateTo) / 2));
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    g.connect(opts.dest ?? this.master);
    if (opts.reverb) {
      const send = ctx.createGain();
      send.gain.value = opts.reverb;
      g.connect(send);
      send.connect(this.reverbSend);
    }
    src.start(at);
    return src;
  }

  private ready() {
    if (!this.ctx || !tuning.fx.sound) return null;
    this.master.gain.value = tuning.fx.volume;
    return this.ctx;
  }

  private env(ctx: AudioContext, peak: number, attack: number, decay: number, at = ctx.currentTime) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
    return g;
  }

  private noiseSrc(ctx: AudioContext, at: number, dur: number) {
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.start(at, Math.random() * 0.5, dur);
    return src;
  }

  private filter(ctx: AudioContext, type: BiquadFilterType, freq: number, q = 0.8) {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  }

  private chain(...nodes: AudioNode[]) {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
    return nodes[nodes.length - 1];
  }

  private thump(ctx: AudioContext, at: number, from: number, to: number, peak: number, decay: number, dest: AudioNode = this.master) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(from, at);
    osc.frequency.exponentialRampToValueAtTime(to, at + decay);
    const g = this.env(ctx, peak, 0.004, decay, at);
    this.chain(osc, g, dest);
    osc.start(at);
    osc.stop(at + decay + 0.05);
  }

  // 따귀 소리. p = 맞은 위치(그 자리에서 소리가 난다)
  slap(s: number, p?: THREE.Vector3) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const out = this.spot(p);
    if (this.has('slap')) {
      // 찰진 따귀 = 깊은 '퍽'(저음) + 날카로운 '착'(고음), 가운데(250~800Hz, 박스 소리 대역)는 비운다.
      // 샘플은 그 비율로 가공돼 있고, 저음 '퍽'은 세기에 맞춰 매번 깔아 준다. 셀수록 음이 살짝 낮아진다
      this.sample('slap', 0.9 + s * 0.2, 1.06 - s * 0.14, { reverb: s > 0.6 ? s * 0.2 : 0, dest: out });
      this.thump(ctx, t, 105, 42, 0.3 + s * 0.45, 0.07 + s * 0.1, out);
      return;
    }
    const pitch = rand(0.9, 1.1) * (1.15 - s * 0.25);

    const crack = this.chain(this.noiseSrc(ctx, t, 0.2), this.filter(ctx, 'highpass', 1800 * pitch), this.env(ctx, 0.9, 0.002, 0.05 + s * 0.06, t));
    crack.connect(out);
    const body = this.chain(this.noiseSrc(ctx, t, 0.3), this.filter(ctx, 'bandpass', 950 * pitch, 1.4), this.env(ctx, 1.1, 0.002, 0.09 + s * 0.08, t));
    body.connect(out);
    if (s > 0.3) {
      const send = ctx.createGain();
      send.gain.value = s;
      body.connect(send);
      send.connect(this.reverbSend);
      this.thump(ctx, t, 140, 42, 0.5 + s * 0.6, 0.18 + s * 0.25, out);
    }
    if (s > 0.85) this.thump(ctx, t + 0.01, 70, 28, 0.9, 0.5, out);
  }

  // 폭발 '콰앙'은 아껴 쓴다: 벽(나무 빼고)을 아주 세게 뚫을 때(broke = 뚫은 벽 재질)만, 한 번 울리면 boomGap초 동안은 다시 안 울린다.
  // 바닥·기둥·사람끼리 부딪힐 때는 세도 '퍽'과 '쾅'까지만
  private lastBoom = -99;
  thud(s: number, p?: THREE.Vector3, broke?: WallSound) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const out = this.spot(p);
    if (this.has('thud')) {
      // 세기에 따라 층이 서서히 겹친다: '퍽'(몸) → + '쾅'(묵직한 충돌) → 뚫을 때만 + '콰앙'(폭발·긴 저음·울림)
      const fx = tuning.fx;
      const slam = smooth(fx.wallSlamFrom, fx.wallSlamFrom + 0.35, s) * (!broke ? 1 : broke === 'wood' ? 0.3 : 0.55); // 뚫을 때는 재질 소리(wallBreak)가 앞에 오게
      const boom = broke && broke !== 'wood' && t - this.lastBoom > fx.boomGap ? smooth(fx.wallBoomFrom - 0.05, fx.wallBoomFrom + 0.1, s) : 0;
      if (boom > 0.05) this.lastBoom = t;
      this.sample('thud', 0.6 + s * 0.4, 1.1 - s * 0.3, { dest: out });
      this.sample('punch', 0.35 + s * 0.55, 1.0 - s * 0.2, { dest: out }); // 몸이 꽂히는 묵직한 타격
      if (slam > 0) this.sample('slam', slam * 0.85, 1.05 - s * 0.2, { reverb: slam * 0.25, dest: out });
      if (boom > 0.05) {
        this.sample('boom', boom * 0.95, 1.05 - s * 0.15, { reverb: boom * 0.5, dest: out });
        this.thump(ctx, t, 75, 26, 0.5 + boom * 0.5, 0.35 + boom * 0.35, out);
      } else this.thump(ctx, t, 95, 34, 0.3 + s * 0.5, 0.12 + s * 0.2, out);
      return;
    }
    this.thump(ctx, t, 110 * rand(0.9, 1.1), 35, 0.4 + s * 0.6, 0.25 + s * 0.2, out);
    const n = this.chain(this.noiseSrc(ctx, t, 0.3), this.filter(ctx, 'lowpass', 500), this.env(ctx, 0.6 + s * 0.5, 0.003, 0.15 + s * 0.1, t));
    n.connect(out);
    if (s > 0.5) n.connect(this.reverbSend);
  }

  // 벽이 깨지는 소리(재질별). through = 뚫림, 아니면 겉만 깨짐(작고 짧게). 몸이 부딪히는 소리(thud)에 겹쳐 낸다
  //   회벽: 낮은 '쿵' + 큰 판 몇 덩이가 그르륵 / 벽돌: '쾅' + 작은 덩어리 여럿이 와르르 / 나무: 굵은 '빠각' + 빠지직
  //   타격·쪼개짐·쏟아짐이 이미 녹음 하나에 섞여 있다(맞는 순간이 가장 크다). 여기서 늦게 시작하는 겹을 더하면
  //   맞은 순간과 소리가 따로 놀아 동떨어져 들린다
  wallBreak(kind: WallSound, s: number, through: boolean, p?: THREE.Vector3) {
    const ctx = this.ready();
    if (!ctx) return;
    const out = this.spot(p);
    const ev = `${kind}break` as const;
    const g = tuning.fx.wallBreakVolume * (through ? 0.85 + s * 0.45 : 0.45 + s * 0.5);
    const rate = through ? 1.06 - s * 0.12 : 1.12;
    this.sample(ev, g, rate, { dest: out, reverb: through ? 0.12 : 0 });
  }

  // 무너진 벽 조각이 바닥에 떨어지는 소리(재질별). 몸 맞는 소리(punch)는 섞지 않는다. 클수록 낮은 '쿵'이 더해진다
  wallLand(kind: WallSound, s: number, p?: THREE.Vector3) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const out = this.spot(p);
    const light = kind === 'wood';
    this.sample(`${kind}land`, tuning.fx.wallBreakVolume * (0.35 + s * 0.6), 1.08 - s * 0.2, { dest: out });
    this.thump(ctx, t, light ? 150 : 90 - s * 25, light ? 60 : 34, (light ? 0.12 : 0.2) + s * 0.25, 0.07 + s * 0.08, out);
  }

  // 나무 부서지는 소리: 짧은 딱딱 소리 여러 개
  crash(s: number, p?: THREE.Vector3) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const out = this.spot(p);
    if (this.sample('crash', 0.7 + s * 0.4, 1.08 - s * 0.2, { dest: out })) {
      // 세게 칠수록 층이 쌓인다: 나무 '빡' → + 쪼개지는 두 번째 겹 → + 묵직한 '쿵'과 방 울림
      this.thump(ctx, t, 190 - s * 60, 55, 0.25 + s * 0.35, 0.06 + s * 0.1, out); // 나무 몸통이 울리는 짧은 저음
      if (s > 0.45) this.sample('crash', 0.3 + s * 0.3, 0.85, { at: t + 0.035, dest: out });
      if (s > 0.7) this.sample('punch', (s - 0.7) * 1.6, 0.8, { reverb: s * 0.25, dest: out });
      return;
    }
    const count = 4 + Math.floor(s * 4);
    for (let i = 0; i < count; i++) {
      const at = t + rand(0, 0.12);
      const n = this.chain(this.noiseSrc(ctx, at, 0.1), this.filter(ctx, 'bandpass', rand(500, 1900), 3), this.env(ctx, rand(0.4, 0.9), 0.002, rand(0.03, 0.08), at));
      n.connect(out);
    }
    this.thump(ctx, t, 180, 60, 0.35, 0.12, out);
  }

  whoosh(s: number) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    // 세게 휘두를수록 묵직한 소리로
    if (s >= 0.5 && this.sample('swing', 0.3 + s * 0.4, 1.1 - s * 0.25)) return;
    if (this.sample('whoosh', 0.3 + s * 0.4, 1.12 - s * 0.2)) return;
    const f = this.filter(ctx, 'bandpass', 500, 1.5);
    f.frequency.setValueAtTime(400, t);
    f.frequency.exponentialRampToValueAtTime(1600 + s * 1200, t + 0.13);
    this.chain(this.noiseSrc(ctx, t, 0.2), f, this.env(ctx, 0.12 + s * 0.15, 0.03, 0.12, t), this.master);
  }

  grab() {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    if (this.sample('grab', 0.6)) return;
    this.chain(this.noiseSrc(ctx, t, 0.15), this.filter(ctx, 'lowpass', 1400), this.env(ctx, 0.35, 0.005, 0.08, t), this.master);
  }

  // 날아갈 때 카툰 효과음 (파일이 있을 때만)
  fly(s: number) {
    const ctx = this.ready();
    if (!ctx) return;
    if (this.sample('fly', 0.3 + s * 0.4, 1.1 - s * 0.2)) return;
    // 전용 소리가 없으면 묵직한 휘두르기를 낮게 시작해 끌어올린다 → '휘이익' 날아가는 느낌
    const t = ctx.currentTime;
    this.sample('swing', 0.35 + s * 0.35, 0.5, { rateTo: 1.25, at: t + 0.02 });
    if (s > 0.6) this.sample('swing', 0.2 + s * 0.2, 0.42, { rateTo: 1.05, at: t + 0.09 });
  }

  // 귀를 스치는 바람(k = 0~1 속도). 계속 도는 잡음 하나의 크기와 필터만 움직인다
  private windN: { band: BiquadFilterNode; gain: GainNode } | null = null;
  wind(k: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    if (!this.windN) {
      if (k <= 0) return;
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      const band = this.filter(ctx, 'bandpass', 300, 0.6), gain = ctx.createGain();
      gain.gain.value = 0;
      this.chain(src, band, gain, this.master);
      src.start();
      this.windN = { band, gain };
    }
    const t = ctx.currentTime, on = tuning.fx.sound ? 1 : 0;
    this.windN.band.frequency.setTargetAtTime((260 + k * 800) * rand(0.95, 1.05), t, 0.12);
    this.windN.gain.gain.setTargetAtTime(on * k * k * tuning.jet.wind, t, 0.1);
  }

  // 로켓 엔진: 낮은 우르릉(녹음)은 늘 깔리고, 불길이 터지는 중간 소리는 부스트할수록 커지고 또렷해진다
  private eng: { low: GainNode; roar: GainNode; open: BiquadFilterNode; src: AudioBufferSourceNode[] } | null = null;
  engine(on: boolean, boost: number, go: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    if (!this.eng) {
      const a = this.banks.get('enginelow')?.[0], b = this.banks.get('engineroar')?.[0];
      if (!on || !a || !b) return;
      const loop = (buffer: AudioBuffer) => {
        const s = ctx.createBufferSource();
        s.buffer = buffer;
        s.loop = true;
        s.start();
        return s;
      };
      const low = ctx.createGain(), roar = ctx.createGain(), open = this.filter(ctx, 'lowpass', 700, 0.5), s1 = loop(a), s2 = loop(b);
      low.gain.value = roar.gain.value = 0;
      this.chain(s1, low, this.master);
      this.chain(s2, open, roar, this.master);
      this.eng = { low, roar, open, src: [s1, s2] };
    }
    const t = ctx.currentTime, g = on && tuning.fx.sound ? tuning.jet.engine : 0, b = boost * (2 - boost), slow = on ? 0.09 : 0.22;
    this.eng.low.gain.setTargetAtTime(g * (0.42 + 0.1 * go + 0.5 * b), t, slow);
    this.eng.roar.gain.setTargetAtTime(g * (0.32 + 0.1 * go + 0.63 * b), t, slow);
    this.eng.open.frequency.setTargetAtTime(650 + 250 * go + 3200 * b, t, 0.12);
    this.eng.src[0].playbackRate.setTargetAtTime(0.92 + 0.3 * b, t, 0.15);
    this.eng.src[1].playbackRate.setTargetAtTime(0.78 + 0.27 * b, t, 0.15);
  }

  // 불이 확 붙는 순간: 낮은 '훅' + 열렸다 닫히는 불길. 폭발 녹음(boom)은 벽 전용이라 쓰지 않는다
  engineKick(k: number) {
    const ctx = this.ready(), b = this.banks.get('engineroar')?.[0], g = tuning.jet.engine;
    if (!ctx || g < 0.01) return;
    const t = ctx.currentTime;
    this.thump(ctx, t, 105, 38, g * (0.5 + k * 0.6), 0.28 + k * 0.12);
    if (!b) return;
    const src = ctx.createBufferSource(), f = this.filter(ctx, 'lowpass', 400, 0.5);
    src.buffer = b;
    src.playbackRate.value = 0.75;
    f.frequency.setValueAtTime(400, t);
    f.frequency.exponentialRampToValueAtTime(1200 + 2400 * k, t + 0.07);
    f.frequency.exponentialRampToValueAtTime(350, t + 0.5);
    this.chain(src, f, this.env(ctx, g * (0.8 + k * 0.9), 0.03, 0.5, t), this.master);
    src.start(t, Math.random() * 3);
    src.stop(t + 0.7);
  }

  // 차지: 고무팔을 태엽처럼 감는 소리. 녹음 없이 합성하되, 전자음 티가 나지 않게 잡음만 재료로 쓰고
  // 간격·음색을 매번 조금씩 흔든다.
  //   '끼릭끼릭': 짧은 잡음 딸깍을 반복, 모을수록 빨라진다
  //   '쉬이이익': 바람 잡음의 필터가 점점 높게 열리며 커진다. 미세하게 떨리고, 다 차면 부르르 떤다
  chargeStart() {
    const ctx = this.ready();
    if (!ctx || this.charge) return;
    const t = ctx.currentTime;
    const bus = ctx.createGain();
    bus.connect(this.master);

    const air = ctx.createBufferSource();
    air.buffer = this.noise;
    air.loop = true;
    const band = this.filter(ctx, 'bandpass', 350, 1.8);
    const flutter = ctx.createGain();
    const airGain = ctx.createGain();
    airGain.gain.value = 0;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = rand(8, 11);
    const depth = ctx.createGain();
    depth.gain.value = 0.15;
    lfo.connect(depth);
    depth.connect(flutter.gain);
    this.chain(air, band, flutter, airGain, bus);
    air.start(t, Math.random() * 0.5);
    lfo.start(t);

    this.charge = { bus, air, band, airGain, lfo, depth, next: t + 0.02, c: 0 };
  }

  chargeUpdate(c: number) {
    const ch = this.charge;
    const ctx = this.ctx;
    if (!ch || !ctx) return;
    const t = ctx.currentTime;
    const fx = tuning.fx;
    ch.c = c;
    const full = c >= 1;
    // 바람: 필터가 위로 열리며 커진다. 중심 주파수를 살짝씩 헤매게 해서 살아 있는 소리로
    ch.band.frequency.setTargetAtTime((350 + Math.pow(c, 1.5) * 2300) * rand(0.94, 1.06), t, 0.05);
    ch.airGain.gain.setTargetAtTime(fx.chargeAir * (0.08 + c * c * 0.9), t, 0.06);
    ch.lfo.frequency.setTargetAtTime(full ? rand(17, 22) : 8 + c * 5, t, 0.1);
    ch.depth.gain.setTargetAtTime(full ? 0.55 : 0.12 + c * 0.15, t, 0.1);
    // 태엽 딸깍: 앞으로 0.03초 안에 올 것들을 미리 예약한다
    while (ch.next < t + 0.03) {
      const at = Math.max(ch.next, t);
      this.ratchet(at, c, fx.chargeClick * (0.55 + c * 0.45), ch.bus);
      const gap = full ? 0.032 : 0.13 - Math.pow(c, 0.8) * 0.09;
      ch.next = at + gap * rand(0.8, 1.2);
    }
  }

  // 딸깍 하나: 높은 공명 잡음(톱니) + 낮은 공명 잡음(몸통). 진짜 톱니처럼 4~7ms 뒤 작은 두 번째 딸깍이 붙는다
  private ratchet(at: number, c: number, gain: number, dest: AudioNode, pitch = 1) {
    const ctx = this.ctx!;
    const f = rand(1700, 2700) * (1 + c * 0.35) * pitch;
    const hit = (when: number, g: number) => {
      this.chain(this.noiseSrc(ctx, when, 0.03), this.filter(ctx, 'bandpass', f * rand(0.95, 1.05), 7), this.env(ctx, g, 0.0005, 0.012, when), dest);
      this.chain(this.noiseSrc(ctx, when, 0.03), this.filter(ctx, 'bandpass', 650 * pitch * rand(0.9, 1.1), 3), this.env(ctx, g * 0.6, 0.0005, 0.018, when), dest);
    };
    const g = gain * rand(0.75, 1.1);
    hit(at, g);
    hit(at + rand(0.004, 0.007), g * 0.35);
  }

  // 차지 단계가 오를 때 '철컥!' (n = 1: 2단, 2: 풀차지). 단계가 높을수록 세고 높게
  chargeTier(n: number) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const g = tuning.fx.chargeClick * (1.2 + n * 0.4);
    this.ratchet(t, 0, g * 0.7, this.master, 0.6);
    this.ratchet(t + 0.028, 0.5, g, this.master, 1 + n * 0.12);
    this.thump(ctx, t + 0.028, 190, 90, 0.15 + n * 0.08, 0.06);
  }

  // 제트팩 부품이 척 붙는 소리: 작은 것은 '탁', 큰 것은 '철컥'(낮은 쇠 몸통). 접을 때는 조금 낮게
  clack(k: number, fold = false) {
    const ctx = this.ready();
    const g = tuning.jet.sound;
    if (!ctx || g < 0.01) return;
    const t = ctx.currentTime, pitch = (fold ? 0.62 : 0.72) * (1.25 - k * 0.5);
    this.ratchet(t, 0.2, g * (0.35 + k * 0.5), this.master, pitch);
    if (k < 0.5) return;
    this.ratchet(t + 0.016, 0, g * k * 0.6, this.master, pitch * 0.6);
    this.thump(ctx, t, 170 - k * 50, 70, g * k * 0.4, 0.07);
  }

  // 팔이 뻗는 동안 깔리는 낮은 '슈욱'(공기 밀대). 접을 때는 거꾸로 내려간다
  servo(fold = false) {
    const ctx = this.ready();
    const g = tuning.jet.sound;
    if (!ctx || g < 0.01) return;
    const t = ctx.currentTime, d = fold ? 0.4 : 0.7;
    const f = this.filter(ctx, 'bandpass', fold ? 900 : 350, 1.6);
    f.frequency.setValueAtTime(fold ? 900 : 350, t);
    f.frequency.exponentialRampToValueAtTime(fold ? 300 : 1100, t + d * 0.9);
    this.chain(this.noiseSrc(ctx, t, d + 0.1), f, this.env(ctx, g * 0.16, d * 0.25, d * 0.75, t), this.master);
  }

  chargeStop() {
    const ch = this.charge;
    if (!ch || !this.ctx) return;
    const t = this.ctx.currentTime;
    ch.bus.gain.cancelScheduledValues(t);
    ch.bus.gain.setValueAtTime(ch.bus.gain.value, t);
    ch.bus.gain.linearRampToValueAtTime(0, t + 0.05);
    ch.air.stop(t + 0.08);
    ch.lfo.stop(t + 0.08);
    setTimeout(() => ch.bus.disconnect(), 200);
    this.charge = null;
  }

  // 연기가 뻥 뚫릴 때: 공기가 빠지는 짧은 '펑'. 벽이 깨지는 소리 밑에 작게 깔린다(크면 폭발이 한 번 더 난 것처럼 들린다)
  airPop(p?: THREE.Vector3, k = 1) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const out = this.spot(p);
    const g = tuning.fx.airPopVolume * k;
    if (g < 0.01) return;
    this.thump(ctx, t, 85, 34, 0.42 * g, 0.13, out);
    const n = this.chain(this.noiseSrc(ctx, t, 0.2), this.filter(ctx, 'lowpass', 420), this.env(ctx, 0.45 * g, 0.004, 0.11, t));
    n.connect(out);
    const send = ctx.createGain();
    send.gain.value = 0.25;
    n.connect(send);
    send.connect(this.reverbSend);
  }

  // 필살 한 방이 터지는 '콰아앙': 정적 뒤에 묵직한 층을 한꺼번에(낮게 늘인 폭발·쾅·퍽 + 공기 '펑' + 긴 저음)
  superBoom(p?: THREE.Vector3) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const out = this.spot(p);
    this.lastBoom = t; // 바로 뒤에 벽을 뚫어도 폭발음이 겹치지 않게
    this.sample('boom', 1, 0.72, { reverb: 0.7, dest: out });
    this.sample('boom', 0.7, 0.55, { reverb: 0.5, dest: out, at: t + 0.05 });
    this.sample('slam', 0.9, 0.8, { reverb: 0.4, dest: out });
    this.sample('punch', 0.9, 0.7, { dest: out });
    this.thump(ctx, t, 90, 28, 0.9, 0.9, out);
    // 공기가 찢어지는 소리: 잡음 대역이 위에서 아래로 쓸려 내려간다
    const f = this.filter(ctx, 'bandpass', 3000, 0.8);
    f.frequency.setValueAtTime(3500, t);
    f.frequency.exponentialRampToValueAtTime(300, t + 0.6);
    this.chain(this.noiseSrc(ctx, t, 0.8), f, this.env(ctx, 0.5, 0.005, 0.5, t), out);
  }

  // 버프 중 심장 박동 '둥-둥'
  heartbeat() {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    this.thump(ctx, t, 75, 40, 0.32, 0.14);
    this.thump(ctx, t + 0.17, 68, 38, 0.22, 0.14);
  }

  // ── 쥬스 캔 ── 내 손에서 나는 소리라 위치 없이(땡그랑만 등 뒤에서)
  // 뚜껑 따는 '딱' + 탄산 '치이익'
  canOpen() {
    const ctx = this.ready();
    if (!ctx) return;
    // 녹음('딸깍' + 치익)이 있으면 그걸로. 없으면 아래 합성음
    if (this.sample('canclick', 0.8)) return;
    const t = ctx.currentTime;
    // 딱: 금속 판이 꺾이는 짧고 단단한 소리
    this.chain(this.noiseSrc(ctx, t, 0.05), this.filter(ctx, 'bandpass', 3200, 2.2), this.env(ctx, 0.75, 0.001, 0.025, t), this.master);
    this.chain(this.noiseSrc(ctx, t, 0.06), this.filter(ctx, 'bandpass', 1300, 3), this.env(ctx, 0.4, 0.001, 0.04, t), this.master);
    // 치이익: 높은 잡음이 확 터졌다가 잦아든다. 대역이 살짝 내려가며
    const f = this.filter(ctx, 'bandpass', 7000, 0.9);
    f.frequency.setValueAtTime(7500, t + 0.02);
    f.frequency.exponentialRampToValueAtTime(4200, t + 0.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.32, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.09, t + 0.25);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
    this.chain(this.noiseSrc(ctx, t + 0.015, 0.75), f, g, this.master);
    // 거품 톡톡
    for (let i = 0; i < 7; i++) {
      const at = t + 0.06 + Math.random() * 0.45;
      this.chain(this.noiseSrc(ctx, at, 0.02), this.filter(ctx, 'bandpass', rand(3500, 6500), 6), this.env(ctx, rand(0.05, 0.12), 0.001, 0.01, at), this.master);
    }
  }

  // 힘줄 때 따개가 살짝 들려 틈새로 김이 새는 '칙'
  canHiss() {
    const ctx = this.ready();
    if (!ctx) return;
    if (this.sample('canhiss', 0.5)) return;
    const t = ctx.currentTime;
    this.chain(this.noiseSrc(ctx, t, 0.25), this.filter(ctx, 'bandpass', 6500, 1), this.env(ctx, 0.2, 0.005, 0.18, t), this.master);
  }

  // 놓은 따개가 뚜껑 위로 떨어지는 '탁'
  canClack() {
    const ctx = this.ready();
    if (!ctx) return;
    if (this.sample('canclack', 0.45, 0.95)) return;
    const t = ctx.currentTime;
    this.chain(this.noiseSrc(ctx, t, 0.03), this.filter(ctx, 'bandpass', 2600, 3), this.env(ctx, 0.3, 0.001, 0.02, t), this.master);
  }

  // 꿀꺽: 목으로 넘어가는 낮은 '꿀' + 짧게 올라가는 '꺽'
  gulp() {
    const ctx = this.ready();
    if (!ctx) return;
    if (this.sample('gulp', 0.7)) return;
    const t = ctx.currentTime;
    const p = rand(0.92, 1.08);
    this.thump(ctx, t, 210 * p, 95 * p, 0.38, 0.09);
    this.chain(this.noiseSrc(ctx, t, 0.12), this.filter(ctx, 'lowpass', 520), this.env(ctx, 0.22, 0.004, 0.07, t), this.master);
    this.thump(ctx, t + 0.075, 120 * p, 230 * p, 0.2, 0.05);
  }

  // 빈 캔을 찌그러뜨리는 '빠직': 금속이 구겨지는 짧은 바스락 여러 겹 + 낮은 '꽉'
  canCrush() {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    for (let i = 0; i < 6; i++) {
      const at = t + i * 0.018 + Math.random() * 0.01;
      this.chain(this.noiseSrc(ctx, at, 0.05), this.filter(ctx, 'bandpass', rand(1800, 4200), 2.5), this.env(ctx, rand(0.35, 0.6), 0.001, rand(0.02, 0.04), at), this.master);
    }
    this.chain(this.noiseSrc(ctx, t, 0.15), this.filter(ctx, 'lowpass', 900), this.env(ctx, 0.45, 0.003, 0.08, t), this.master);
  }

  // 땡그랑: 빈 캔이 등 뒤 바닥에 떨어져 두어 번 튄다. 서로 안 맞는 높은 배음 몇 개
  canClang(p?: THREE.Vector3) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const out = this.spot(p);
    // 녹음(빈 깡통이 바닥에 떨어져 튀는 땡그랑). 없으면 아래 합성음
    if (this.sample('canclang', 0.5, 1, { dest: out, reverb: 0.2 })) return;
    for (const [d, g] of [
      [0, 0.22],
      [0.2, 0.13],
      [0.33, 0.07],
    ] as const) {
      const at = t + d;
      const base = rand(0.95, 1.05);
      for (const [f, k] of [
        [1180, 1],
        [1870, 0.7],
        [2960, 0.45],
        [4130, 0.3],
      ] as const) {
        const osc = ctx.createOscillator();
        osc.frequency.value = f * base;
        this.chain(osc, this.env(ctx, g * k, 0.001, 0.18 + k * 0.15, at), out);
        osc.start(at);
        osc.stop(at + 0.5);
      }
      this.chain(this.noiseSrc(ctx, at, 0.04), this.filter(ctx, 'highpass', 2500), this.env(ctx, g * 1.2, 0.001, 0.02, at), out);
    }
  }

  // 다 마시고 기운이 돈다 '쿵'
  powerUp() {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    this.thump(ctx, t, 110, 38, 0.75, 0.35);
    this.sample('punch', 0.45, 0.6);
  }

  // 하늘 멀리 반짝 별 '반짝'
  twinkle() {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const [f, peak, d] of [
      [2400, 0.12, 0],
      [3200, 0.08, 0.06],
    ] as const) {
      const osc = ctx.createOscillator();
      osc.frequency.value = f;
      this.chain(osc, this.env(ctx, peak, 0.003, 0.3, t + d), this.master);
      osc.start(t + d);
      osc.stop(t + d + 0.4);
    }
  }

  // 대시 '휙': 휘두르기 소리를 낮게 시작해 끌어올림. 내 몸이 내는 소리라 위치 없이,
  // 압축기를 거치지 않고 바로 출력(거치면 곧이어 친 따귀 소리가 눌려 작아짐)
  private dashOut: GainNode | null = null;
  dash() {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.dashOut) {
      this.dashOut = ctx.createGain();
      this.dashOut.connect(ctx.destination);
    }
    this.dashOut.gain.value = tuning.fx.volume * tuning.fx.dashVolume;
    this.sample('whoosh', 0.45, 0.7, { rateTo: 1.05, dest: this.dashOut });
  }

  /** 고블린이 칼을 내지르거나 몸을 날릴 때: 그 자리에서 나는 짧은 '휙' */
  foeSwing(p: THREE.Vector3, heavy = false) {
    if (!this.ready()) return;
    const out = this.spot(p);
    if (heavy) this.sample('swing', 0.55, 0.8, { rateTo: 1.2, dest: out });
    else this.sample('whoosh', 0.6, 1.25, { dest: out });
  }

  /** 발로 땅을 긁는 '슥' */
  scrape(p: THREE.Vector3) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const f = this.filter(ctx, 'bandpass', 900, 0.9);
    f.frequency.setValueAtTime(700, t);
    f.frequency.linearRampToValueAtTime(1500, t + 0.12);
    this.chain(this.noiseSrc(ctx, t, 0.2), f, this.env(ctx, 0.3, 0.03, 0.1, t), this.spot(p));
  }

  /** 내가 맞음: 몸에 꽂히는 묵직한 '퍽'. 박치기가 더 크다 */
  playerHurt(heavy: boolean) {
    const ctx = this.ready();
    if (!ctx) return;
    this.sample('punch', heavy ? 0.95 : 0.7, heavy ? 0.8 : 1.15);
    this.sample('thud', heavy ? 0.7 : 0.4, heavy ? 0.85 : 1.2);
    this.thump(ctx, ctx.currentTime, heavy ? 95 : 130, 38, heavy ? 0.6 : 0.35, heavy ? 0.2 : 0.1);
  }

  // 카툰 '뿅' (벽 구멍이 메워질 때, 허수아비가 사라지고 다시 설 때). 파일이 없으면 짧게 올라가는 음
  pop(p?: THREE.Vector3, pitch = 1, gain = 0.7) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const out = this.spot(p);
    if (this.sample('pop', gain, pitch, { dest: out })) return;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(320 * pitch, t);
    osc.frequency.exponentialRampToValueAtTime(900 * pitch, t + 0.07);
    this.chain(osc, this.env(ctx, gain * 0.3, 0.003, 0.08, t), out);
    osc.start(t);
    osc.stop(t + 0.12);
  }

  ding() {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    if (this.sample('ding', 0.6, 1)) return;
    for (const [f, peak] of [
      [1320, 0.22],
      [1980, 0.12],
    ] as const) {
      const osc = ctx.createOscillator();
      osc.frequency.value = f;
      this.chain(osc, this.env(ctx, peak, 0.003, 0.35, t), this.master);
      osc.start(t);
      osc.stop(t + 0.4);
    }
  }
}
