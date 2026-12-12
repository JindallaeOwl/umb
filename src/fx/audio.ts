import { rand } from '../core/pool';
import { tuning } from '../debug/tuning';

// 효과음은 전부 Web Audio로 합성한다(파일 없음).
export class Sfx {
  private ctx: AudioContext | null = null;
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

    // 짧은 잔향: 지수 감쇠하는 노이즈를 임펄스 응답으로 쓴다
    const len = Math.floor(ctx.sampleRate * 1.3);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    const conv = ctx.createConvolver();
    conv.buffer = ir;
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.5;
    this.reverbSend.connect(conv);
    conv.connect(this.master);

    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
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

  private thump(ctx: AudioContext, at: number, from: number, to: number, peak: number, decay: number) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(from, at);
    osc.frequency.exponentialRampToValueAtTime(to, at + decay);
    const g = this.env(ctx, peak, 0.004, decay, at);
    this.chain(osc, g, this.master);
    osc.start(at);
    osc.stop(at + decay + 0.05);
  }

  // "짝!" + 저음 쿵 + 잔향. 세기에 따라 층이 늘어난다.
  slap(s: number) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const p = rand(0.9, 1.1) * (1.15 - s * 0.25);

    const crack = this.chain(this.noiseSrc(ctx, t, 0.2), this.filter(ctx, 'highpass', 1800 * p), this.env(ctx, 0.9, 0.002, 0.05 + s * 0.06, t));
    crack.connect(this.master);
    const body = this.chain(this.noiseSrc(ctx, t, 0.3), this.filter(ctx, 'bandpass', 950 * p, 1.4), this.env(ctx, 1.1, 0.002, 0.09 + s * 0.08, t));
    body.connect(this.master);
    if (s > 0.3) {
      const send = ctx.createGain();
      send.gain.value = s;
      body.connect(send);
      send.connect(this.reverbSend);
      this.thump(ctx, t, 140, 42, 0.5 + s * 0.6, 0.18 + s * 0.25);
    }
    if (s > 0.85) this.thump(ctx, t + 0.01, 70, 28, 0.9, 0.5);
  }

  thud(s: number) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    this.thump(ctx, t, 110 * rand(0.9, 1.1), 35, 0.4 + s * 0.6, 0.25 + s * 0.2);
    const n = this.chain(this.noiseSrc(ctx, t, 0.3), this.filter(ctx, 'lowpass', 500), this.env(ctx, 0.6 + s * 0.5, 0.003, 0.15 + s * 0.1, t));
    n.connect(this.master);
    if (s > 0.5) n.connect(this.reverbSend);
  }

  // 나무 부서지는 소리: 짧은 딱딱 소리 여러 개
  crash(s: number) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const count = 4 + Math.floor(s * 4);
    for (let i = 0; i < count; i++) {
      const at = t + rand(0, 0.12);
      const n = this.chain(this.noiseSrc(ctx, at, 0.1), this.filter(ctx, 'bandpass', rand(500, 1900), 3), this.env(ctx, rand(0.4, 0.9), 0.002, rand(0.03, 0.08), at));
      n.connect(this.master);
    }
    this.thump(ctx, t, 180, 60, 0.35, 0.12);
  }

  whoosh(s: number) {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const f = this.filter(ctx, 'bandpass', 500, 1.5);
    f.frequency.setValueAtTime(400, t);
    f.frequency.exponentialRampToValueAtTime(1600 + s * 1200, t + 0.13);
    this.chain(this.noiseSrc(ctx, t, 0.2), f, this.env(ctx, 0.12 + s * 0.15, 0.03, 0.12, t), this.master);
  }

  grab() {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    this.chain(this.noiseSrc(ctx, t, 0.15), this.filter(ctx, 'lowpass', 1400), this.env(ctx, 0.35, 0.005, 0.08, t), this.master);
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
