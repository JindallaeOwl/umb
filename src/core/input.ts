// 입력. 버튼 배치는 여기서만 바꾼다.
// 눌림/뗌은 게임 스텝이 소비할 때까지 남겨 둔다(히트스톱 중 입력도 버퍼에 남는다).

export type Action = 'slap' | 'grab' | 'jump' | 'dash' | 'reset' | 'item' | 'jet';

const MOUSE_MAP: Record<number, Action> = {
  2: 'slap', // 우클릭
  0: 'grab', // 좌클릭
};

const KEY_MAP: Record<string, Action> = {
  Space: 'jump',
  ShiftLeft: 'dash',
  ShiftRight: 'dash',
  KeyR: 'reset',
  KeyF: 'jet', // 제트팩 메기·벗기
  Digit1: 'item', // 쥬스 캔 꺼내기·집어넣기
  // 트랙패드용: 마우스 버튼과 똑같이 누르고 있는 동안 유지된다(차지·던지기도 동일)
  KeyQ: 'grab', // 멱살 잡기 (떼면 던지기)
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
  /** Esc로 마우스 잠금이 풀림(브라우저가 Esc를 가로챈다) */
  onUnlock: (() => void)[] = [];
  /** 다음 한 번은 일부러 푸는 것(디버그 패널)이라 알리지 않는다 */
  quiet = false;
  private lockTry = 0;
  private blurT = -1e9;
  onKey: ((code: string) => void)[] = [];

  constructor(private el: HTMLElement) {
    el.addEventListener('click', () => void this.lock());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === el;
      this.skipMoves = 2; // 잠금 직후 튀는 값 버리기
      this.mouseDX = this.mouseDY = 0;
      if (this.locked) this.onLock.forEach((f) => f());
      else {
        this.clearHeld();
        // Esc로 풀었을 때만 알린다. 다른 창으로 나가면서 풀린 것은 초점도 같이 잃는다(순서가 들쭉날쭉해 잠깐 뒤에 본다)
        if (!this.quiet) setTimeout(() => !this.locked && document.hasFocus() && performance.now() - this.blurT > 300 && this.onUnlock.forEach((f) => f()), 30);
      }
      this.quiet = false;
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
    window.addEventListener('blur', () => {
      this.blurT = performance.now();
      this.clearHeld();
    });
  }

  /**
   * 마우스를 잠근다. Esc로 푼 직후 1초쯤은 브라우저가 거절하므로 잠깐 되풀이해 본다(누른 지 몇 초 안이면 받아 준다).
   * 가속 없는 원시 입력을 먼저 시도하고, 지원하지 않으면 일반 잠금으로
   */
  async lock() {
    const my = ++this.lockTry;
    let raw = true;
    for (let i = 0; i < 14 && !this.locked && my === this.lockTry; i++) {
      try {
        await (this.el.requestPointerLock(raw ? ({ unadjustedMovement: true } as PointerLockOptions) : undefined) as unknown as Promise<void> | undefined);
        if (i > 0 || !raw) await 0;
      } catch (e) {
        if (raw && (e as DOMException).name === 'NotSupportedError') {
          raw = false;
          continue;
        }
      }
      if (!this.locked) await new Promise((r) => setTimeout(r, 120));
    }
    return this.locked;
  }

  /** 되풀이하던 잠금 시도를 그만둔다 */
  cancelLock() {
    this.lockTry++;
  }

  /** 아직 안 쓴 누름을 버린다(메뉴에서 돌아올 때) */
  flush() {
    this.pressed.clear();
    this.mouseDX = this.mouseDY = 0;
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
