import './pauseMenu.css';
import type { Sfx } from '../fx/audio';
import type { SunFace } from '../world/sun';

// 일시정지 메뉴의 글자와 색 조각(DOM). 카메라가 태양으로 가는 것은 sunView.ts, 게임을 멈추는 것은 game.ts
// 움직임은 전부 CSS가 맡고 여기서는 무엇을 골랐는지만 안다

interface Line {
  id: string;
  label: string;
  /** 한 번 더 물을 때 바뀌는 글자 */
  ask?: string;
  face: SunFace;
  color: string;
  x: number; // 화면 너비 %
  y: number; // 화면 높이 %
  size: number;
  tilt: number; // 도
}

const LINES: Line[] = [
  { id: 'resume', label: '계속하기', face: 'base', color: '#fff7e0', x: 51, y: 11, size: 1.04, tilt: -7 },
  { id: 'restart', label: '처음부터', ask: '정말?', face: 'surprise', color: '#8fe3ff', x: 56, y: 37.5, size: 0.9, tilt: -3 },
  { id: 'settings', label: '설정', face: 'shock', color: '#fff7e0', x: 53, y: 62, size: 1.12, tilt: -9 },
];

// 떠다니는 조각: x·y(%), 크기(vh), 색, 모양
const TRI = ['polygon(0 70%, 100% 0, 62% 100%)', 'polygon(0 0, 100% 46%, 18% 100%)', 'polygon(0 38%, 100% 0, 80% 100%)'];
const BITS: [number, number, number, number, string][] = [
  [88, 4, 13, 9, '#ffd83d'], [94, 34, 8, 12, '#ff6a5c'], [44, 88, 15, 8, '#ffd83d'], [70, 89, 9, 9, '#8fe3ff'],
  [60, 3, 7, 7, '#8fe3ff'], [90, 78, 16, 13, '#ff6a5c'], [41, 6, 6, 8, '#ff6a5c'], [80, 60, 6, 6, '#fff7e0'],
];

/** 감쇠 스프링을 CSS linear()로: 지나쳤다가 쫀득하게 달라붙는다 */
function springEase(over: number, swings: number) {
  const z = -Math.log(over) / Math.hypot(Math.PI, Math.log(over)), w = Math.PI * 2 * swings;
  const pts: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40, wd = w * Math.sqrt(1 - z * z);
    pts.push((i === 40 ? 1 : 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t))).toFixed(4));
  }
  return `linear(${pts.join(',')})`;
}

export class PauseMenu {
  /** 고른 줄(태양이 이걸 본다) */
  sel = 0;
  /** 고른 줄 가운데의 화면 자리(-1~1, 위가 +) */
  readonly look = { x: 0.4, y: 0.3 };
  onChoose: (id: string) => void = () => {};
  onBack: () => void = () => {};
  onSelect: () => void = () => {};
  /** 메뉴가 떠 있는 동안 키보드를 혼자 쓴다(닫히는 동안에도 게임으로 안 샌다) */
  private on = false;
  private asking = false;
  private ready = false; // 글자가 다 꽂혔다. 그 전의 클릭·키는 싸우던 손이 누른 것이라 버린다
  private armed = false;
  private el = document.createElement('div');
  private lines: HTMLElement[] = [];
  private timer = 0;

  constructor(private sfx: Sfx, private grab: () => boolean) {
    const el = this.el;
    el.id = 'menu';
    el.style.setProperty('--spring', springEase(0.13, 1.7));
    el.innerHTML =
      '<div class="slab"></div><div class="slab b"></div>' +
      BITS.map(([x, y, w, h, c], i) => `<div class="bit" style="left:${x}%;top:${y}%;width:${w}vh;height:${h}vh;--c:${c};--p:${TRI[i % 3]};--t:${6 + ((i * 2.3) % 5)}s;--d:${(0.25 + i * 0.04).toFixed(2)}s"><i></i></div>`).join('') +
      LINES.map((l, i) => `<div class="line" data-i="${i}" style="--x:${l.x}vw;--y:${l.y}vh;--s:${l.size};--r:${l.tilt}deg;--col:${l.color};--i:${i}"></div>`).join('');
    document.body.appendChild(el);
    this.lines = [...el.querySelectorAll<HTMLElement>('.line')];
    this.lines.forEach((_, i) => this.write(i, LINES[i].label));
    void document.fonts.load("20px 'MenuBlack'", '계속하기'); // 처음 열 때 글꼴이 늦지 않게

    // 글자가 가만있는 마우스 밑으로 날아와도 골라지지 않게, 마우스를 정말 움직였을 때만
    el.addEventListener('mousemove', (e) => {
      if (!this.ready || !(e.movementX || e.movementY)) return;
      const i = this.under(e.clientX, e.clientY);
      if (i >= 0) this.select(i);
    });
    // 싸우며 누르던 클릭이 메뉴로 새지 않게, 글자가 다 꽂힌 뒤에 누르기 시작한 것만 받는다
    el.addEventListener('pointerdown', () => (this.armed = this.ready));
    el.addEventListener('click', (e) => {
      const i = this.under(e.clientX, e.clientY);
      if (!this.ready || !this.armed || i < 0) return;
      this.armed = false;
      this.select(i);
      this.choose();
    });
    window.addEventListener('keydown', (e) => this.key(e), true);
    window.addEventListener('resize', () => this.aim());
  }

  get face() {
    return LINES[this.sel].face;
  }

  open() {
    if (this.on) return;
    this.on = true;
    this.ready = this.armed = false;
    this.unask();
    this.sel = 0;
    this.mark();
    clearTimeout(this.timer);
    this.el.classList.add('live');
    void this.el.offsetWidth; // 숨어 있던 자리에서부터 날아오게
    this.el.classList.add('on');
    document.body.classList.add('paused');
    this.sfx.whoosh(0.5);
    // 다 꽂힌 다음에 고른 줄이 튀어나온다
    this.timer = window.setTimeout(() => {
      this.ready = true;
      this.el.classList.add('ready');
      this.sfx.slap(0.12);
    }, 620);
  }

  close() {
    if (!this.on) return;
    this.on = this.ready = false;
    clearTimeout(this.timer);
    this.el.classList.remove('on', 'ready');
    document.body.classList.remove('paused');
    this.timer = window.setTimeout(() => this.el.classList.remove('live'), 450);
  }

  private write(i: number, label: string) {
    const t = [...label].map((c, n) => `<b style="--n:${n}">${c}</b>`).join('');
    this.lines[i].innerHTML = `<span class="under"></span><span class="txt">${t}</span><span class="cut" aria-hidden="true"><span class="txt">${t}</span></span>`;
  }

  /**
   * 마우스가 가리키는 줄. 움직이는 글자가 아니라 가만있는 제자리로 잰다(고른 줄이 커지고 밀리면서 마우스 밑의 줄이 바뀌면
   * 둘 사이를 휙휙 오갔다). 지금 고른 줄은 조금 더 붙들고 있어서 경계에서도 안 오간다
   */
  private under(x: number, y: number) {
    let best = -1, bestD = 1.5;
    this.lines.forEach((l, i) => {
      const w = l.offsetWidth, h = l.offsetHeight, cx = l.offsetLeft + w / 2;
      if (x < l.offsetLeft - h * 0.5) return;
      const cy = l.offsetTop + h / 2 + (x - cx) * Math.tan((LINES[i].tilt * Math.PI) / 180);
      const d = Math.abs(y - cy) / (h / 2) - (i === this.sel ? 0.35 : 0);
      if (d < bestD) ((bestD = d), (best = i));
    });
    return best;
  }

  private select(i: number) {
    if (i === this.sel) return;
    this.unask();
    this.sel = i;
    this.mark();
    this.sfx.whoosh(0.12);
    this.onSelect();
  }

  private mark() {
    this.lines.forEach((l, k) => l.classList.toggle('sel', k === this.sel));
    this.aim();
  }

  private aim() {
    const l = this.lines[this.sel];
    this.look.x = ((l.offsetLeft + l.offsetWidth / 2) / innerWidth) * 2 - 1;
    this.look.y = 1 - ((l.offsetTop + l.offsetHeight / 2) / innerHeight) * 2;
  }

  private unask() {
    if (!this.asking) return;
    this.asking = false;
    LINES.forEach((l, i) => l.ask && this.write(i, l.label));
  }

  /** 짧은 움직임을 처음부터 다시 */
  private play(cls: string) {
    const l = this.lines[this.sel];
    l.classList.remove('hit', 'no');
    void l.offsetWidth;
    l.classList.add(cls);
  }

  private choose() {
    const l = LINES[this.sel];
    this.sfx.slap(0.2);
    if (l.ask && !this.asking) {
      this.asking = true;
      this.write(this.sel, l.ask);
      this.play('hit');
      this.aim();
      this.onSelect();
      return;
    }
    this.play('hit');
    this.onChoose(l.id);
  }

  /** 아직 아무 일도 안 하는 줄 */
  refuse() {
    this.play('no');
  }

  private key(e: KeyboardEvent) {
    if (e.code === 'Backquote' || (!this.on && !this.grab())) return; // 디버그 패널은 메뉴에서도 열린다
    if (e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.code)) return;
    e.stopPropagation();
    if (!this.on) {
      if (e.code === 'Escape' && !e.repeat) this.onBack(); // 닫히는 중에 다시 Esc
      return;
    }
    // 달리던 W·S를 누른 채로 열면 키 반복이 계속 들어온다 → 새로 누른 것만
    if (e.repeat || !this.ready) return e.preventDefault();
    const n = LINES.length;
    switch (e.code) {
      case 'ArrowUp':
      case 'KeyW':
        this.select((this.sel + n - 1) % n);
        break;
      case 'ArrowDown':
      case 'KeyS':
        this.select((this.sel + 1) % n);
        break;
      case 'Enter':
      case 'NumpadEnter':
      case 'Space':
        this.choose();
        break;
      case 'Escape':
        if (this.asking) {
          this.unask();
          this.mark();
        } else this.onBack();
        break;
      default:
        return;
    }
    e.preventDefault();
  }
}
