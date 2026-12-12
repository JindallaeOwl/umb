import { rand } from '../core/pool';
import * as THREE from 'three';
import { tuning } from '../debug/tuning';

// 효과음: src/assets/sfx/<이벤트>/ 폴더에 넣은 파일을 자동으로 찾아 쓴다.
// 이벤트마다 여러 개를 넣으면 무작위로 골라 음높이를 살짝 바꿔 틀어서 반복감이 없다.
// 파일이 없는 이벤트는 Web Audio 합성음으로 대신한다.
//   slap: 손바닥 '착'(젖은 수건 타격을 짧게 가공) / punch: 묵직한 몸통 타격(아주 세게 칠 때만 얇게 겹침)
//   thud: 몸이 벽·바닥에 부딪힘 / crash: 나무 부서짐 / whoosh: 가볍게 휘두름 / swing: 묵직하게 휘두름
//   grab: 옷 움켜쥠 / ding: 퍼펙트 타이밍 / fly: 날아갈 때 (없으면 swing을 음높이 올려 쓴다)
// 출처는 src/assets/sfx/CREDITS.txt
const FILES = import.meta.glob('../assets/sfx/*/*.{ogg,mp3,wav}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
export type SfxEvent = 'slap' | 'punch' | 'thud' | 'crash' | 'whoosh' | 'swing' | 'grab' | 'ding' | 'fly';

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
  private hum: { osc: OscillatorNode; gain: GainNode } | null = null;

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
      refDistance: 1.5,
      rolloffFactor: 1,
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
    if (!ctx || !list || list.length === 0) return false;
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
    return true;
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

  thud(s: number, p?: THREE.Vector3) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const out = this.spot(p);
    if (this.sample('thud', 0.5 + s * 0.6, 1.1 - s * 0.3, { reverb: s > 0.6 ? 0.3 : 0, dest: out })) {
      if (s > 0.7) this.thump(ctx, t, 90, 32, 0.25 + s * 0.3, 0.2, out);
      return;
    }
    this.thump(ctx, t, 110 * rand(0.9, 1.1), 35, 0.4 + s * 0.6, 0.25 + s * 0.2, out);
    const n = this.chain(this.noiseSrc(ctx, t, 0.3), this.filter(ctx, 'lowpass', 500), this.env(ctx, 0.6 + s * 0.5, 0.003, 0.15 + s * 0.1, t));
    n.connect(out);
    if (s > 0.5) n.connect(this.reverbSend);
  }

  // 나무 부서지는 소리: 짧은 딱딱 소리 여러 개
  crash(s: number, p?: THREE.Vector3) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const out = this.spot(p);
    if (this.sample('crash', 0.6 + s * 0.5, 1.05 - s * 0.15, { dest: out })) {
      if (s > 0.5) this.sample('crash', 0.35, 0.8, { at: t + 0.04, dest: out }); // 세면 한 겹 더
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

  chargeStart() {
    const ctx = this.ready();
    if (!ctx || this.hum) return;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = 120;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    osc.connect(gain);
    gain.connect(this.master);
    osc.start();
    this.hum = { osc, gain };
  }

  chargeUpdate(c: number) {
    if (!this.hum || !this.ctx) return;
    const t = this.ctx.currentTime;
    this.hum.osc.frequency.setTargetAtTime(120 + c * 260, t, 0.03);
    this.hum.gain.gain.setTargetAtTime(0.04 + c * 0.06, t, 0.03);
  }

  chargeStop() {
    if (!this.hum || !this.ctx) return;
    const { osc, gain } = this.hum;
    gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
    osc.stop(this.ctx.currentTime + 0.08);
    this.hum = null;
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
