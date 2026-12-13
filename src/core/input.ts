// 입력. 버튼 배치는 여기서만 바꾼다.
// 눌림/뗌은 게임 스텝이 소비할 때까지 남겨 둔다(히트스톱 중 입력도 버퍼에 남는다).

export type Action = 'slap' | 'grab' | 'jump' | 'dash' | 'reset' | 'item';

const MOUSE_MAP: Record<number, Action> = {
  2: 'slap', // 우클릭
  0: 'grab', // 좌클릭
};

const KEY_MAP: Record<string, Action> = {
  Space: 'jump',
  ShiftLeft: 'dash',
  ShiftRight: 'dash',
  KeyR: 'reset',
  Digit1: 'item', // 쥬스 캔 꺼내기·집어넣기
  // 트랙패드용: 마우스 버튼과 똑같이 누르고 있는 동안 유지된다(차지·던지기도 동일)
  KeyQ: 'grab', // 멱살 잡기 (떼면 던지기)
  KeyF: 'grab', // 같은 동작의 대체 키(써 보고 편한 쪽만 남길 것)
  KeyE: 'slap', // 싸대기 (잡은 채 꾹 누르면 차지)
};

export class Input {
  readonly keys = new Set<string>();
  private held = new Set<Action>();
  private pressed = new Set<Action>();
  private released = new Set<Action>();
  mouseDX = 0;
  mouseDY = 0;
  locked = false;
  private skipMoves = 0;
  private lastMoveT = -1e9;
  private pending = { x: 0, y: 0, t: -1e9 };
  onLock: (() => void)[] = [];
  onKey: ((code: string) => void)[] = [];

  constructor(el: HTMLElement) {
    el.addEventListener('click', () => {
      if (this.locked) return;
      // 가속 없는 원시 입력을 먼저 시도하고, 지원하지 않으면 일반 잠금으로
      const req = el.requestPointerLock({ unadjustedMovement: true } as PointerLockOptions) as unknown as Promise<void> | undefined;
      req?.catch?.(() => el.requestPointerLock());
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === el;
      this.skipMoves = 2; // 잠금 직후 튀는 값 버리기
      this.mouseDX = this.mouseDY = 0;
      if (this.locked) this.onLock.forEach((f) => f());
      else this.clearHeld();
    });
    window.addEventListener('focus', () => (this.skipMoves = 2));
    window.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      const a = MOUSE_MAP[e.button];
      if (a) this.down(a);
    });
    window.addEventListener('mouseup', (e) => {
      const a = MOUSE_MAP[e.button];
      if (a) this.up(a);
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.locked || !document.hasFocus()) return;
      if (this.skipMoves > 0) {
        this.skipMoves--;
        return;
      }
      // 크롬은 마우스가 가만히 있어도 가끔 큰 이동값을 혼자 보낸다(포인터 잠금 중 가짜 이동).
      // 진짜 손은 멈춰 있다 움직이기 시작하면 첫 값이 작다 → 정지 상태에서 갑자기 튄 값은 버린다
      // 또 가짜 이동은 0.3초쯤 간격으로 하나씩 툭 온다. 진짜 움직임은 연달아 온다
      // → 정지 뒤 첫 값은 잠깐 보류했다가 바로 다음 값이 이어질 때만 반영한다 (지연은 1프레임 이내)
      const now = e.timeStamp;
      const mag = Math.hypot(e.movementX, e.movementY);
      if (mag === 0) return;
      const idle = now - this.lastMoveT > 80;
      if ((idle && mag > 60) || mag > 600) return;
      this.lastMoveT = now;
      if (idle) {
        this.pending = { x: e.movementX, y: e.movementY, t: now };
        return;
      }
      const dt = now - this.pending.t;
      if (dt > 0.5 && dt < 50) {
        this.mouseDX += this.pending.x;
        this.mouseDY += this.pending.y;
      }
      this.pending.t = -1e9;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.onKey.forEach((f) => f(e.code));
      if (!this.locked) return;
      this.keys.add(e.code);
      const a = KEY_MAP[e.code];
      if (a) this.down(a);
      if (e.code === 'Space') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      const a = KEY_MAP[e.code];
      if (a) this.up(a);
    });
    window.addEventListener('blur', () => this.clearHeld());
  }

  private down(a: Action) {
    if (!this.held.has(a)) this.pressed.add(a);
    this.held.add(a);
  }

  private up(a: Action) {
    if (this.held.has(a)) this.released.add(a);
    this.held.delete(a);
  }

  private clearHeld() {
    for (const a of this.held) this.released.add(a);
    this.held.clear();
    this.keys.clear();
  }

  isHeld(a: Action) {
    return this.held.has(a);
  }

  consumePressed(a: Action) {
    const v = this.pressed.has(a);
    this.pressed.delete(a);
    return v;
  }

  consumeReleased(a: Action) {
    const v = this.released.has(a);
    this.released.delete(a);
    return v;
  }

  takeMouse() {
    const d = { x: this.mouseDX, y: this.mouseDY };
    this.mouseDX = 0;
    this.mouseDY = 0;
    return d;
  }

  axis() {
    const k = this.keys;
    return {
      x: (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0),
      z: (k.has('KeyS') ? 1 : 0) - (k.has('KeyW') ? 1 : 0),
    };
  }
}
