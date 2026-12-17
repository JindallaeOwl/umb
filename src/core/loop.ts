// 물리 60Hz 고정 스텝 + 렌더 보간. 히트스톱은 시뮬레이션만 멈추고, 슬로모는 시뮬레이션 속도를 줄인다.
export const FIXED_DT = 1 / 60;

export interface LoopHandlers {
  step(dt: number): void;
  render(info: FrameInfo): void;
}

export interface FrameInfo {
  realDt: number;
  simDt: number;
  alpha: number;
  time: number;
}

export class Loop {
  private acc = 0;
  private last = 0;
  private time = 0;
  private hitstopLeft = 0;
  private slowLeft = 0;
  private slowScale = 1;
  private pendingSlow: { scale: number; time: number } | null = null;
  paused = false; // 일시정지 메뉴: 시뮬레이션·히트스톱·슬로모가 그 자리에 멈추고 그리기만 계속한다
  timeScale = 1; // 개발용 전체 느리게 보기(디버그 패널 fx.timeScale, 개발 모드 T 키)

  constructor(private handlers: LoopHandlers) {}

  start() {
    this.last = performance.now();
    const frame = (now: number) => {
      const realDt = Math.max(0, Math.min(0.1, (now - this.last) / 1000)); // 첫 프레임은 시작 시각보다 앞설 수 있다
      this.last = now;
      this.time += realDt;
      this.tick(realDt);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  hitstop(seconds: number) {
    this.hitstopLeft = Math.max(this.hitstopLeft, seconds);
  }

  // 슬로모는 히트스톱이 끝난 다음에 시작한다.
  slowmo(scale: number, seconds: number) {
    this.pendingSlow = { scale, time: seconds };
  }

  get frozen() {
    return this.hitstopLeft > 0;
  }

  private tick(realDt: number) {
    let simDt = 0;
    if (this.paused) {
      // 그대로
    } else if (this.hitstopLeft > 0) {
      this.hitstopLeft -= realDt;
    } else {
      if (this.pendingSlow) {
        this.slowScale = this.pendingSlow.scale;
        this.slowLeft = this.pendingSlow.time;
        this.pendingSlow = null;
      }
      let scale = 1;
      if (this.slowLeft > 0) {
        this.slowLeft -= realDt;
        // 끝날 때 부드럽게 1배속으로 돌아온다
        const t = Math.max(0, this.slowLeft) / 0.15;
        scale = this.slowLeft > 0.15 ? this.slowScale : this.slowScale + (1 - this.slowScale) * (1 - Math.min(1, t));
      }
      simDt = realDt * scale * this.timeScale;
    }
    this.acc += simDt;
    let steps = 0;
    while (this.acc >= FIXED_DT && steps < 5) {
      this.handlers.step(FIXED_DT);
      this.acc -= FIXED_DT;
      steps++;
    }
    if (steps === 5) this.acc = 0;
    this.handlers.render({ realDt, simDt, alpha: this.acc / FIXED_DT, time: this.time });
  }
}
