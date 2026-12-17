import './pauseMenu.css';
import type { Sfx } from '../fx/audio';
import type { SunFace } from '../world/sun';
import { BLOOD, RES, settings } from '../core/settings';

// 일시정지 메뉴의 글자와 색 조각(DOM). 카메라가 태양으로 가는 것은 sunView.ts, 게임을 멈추는 것은 game.ts
// 움직임은 전부 CSS가 맡고 여기서는 무엇을 골랐는지만 안다

type Page = 'main' | 'settings';

interface Line {
  page: Page;
  id: string;
  label: string;
  /** 한 번 더 물을 때 바뀌는 글자 */
  ask?: string;
  face: SunFace | (() => SunFace);
  /** 값 줄. 막대는 0~10 칸, 낱말은 왼쪽·오른쪽으로 넘긴다 */
  bar?: { key: 'sound' | 'sens'; min: number };
  pick?: { key: 'res' | 'blood'; vals: readonly string[]; words: string[] };
  color: string;
  x: number; // 화면 너비 %
  y: number; // 화면 높이 %
  size: number;
  tilt: number; // 도
}

const LINES: Line[] = [
  { page: 'main', id: 'resume', label: '계속하기', face: 'base', color: '#fff7e0', x: 51, y: 11, size: 1.04, tilt: -7 },
  { page: 'main', id: 'restart', label: '처음부터', ask: '정말?', face: 'surprise', color: '#8fe3ff', x: 56, y: 37.5, size: 0.9, tilt: -3 },
  { page: 'main', id: 'settings', label: '설정', face: 'shock', color: '#fff7e0', x: 53, y: 62, size: 1.12, tilt: -9 },
  { page: 'settings', id: 'sound', label: '소리', face: () => (settings.sound === 0 ? 'sleepy' : settings.sound === 10 ? 'surprise' : 'base'), bar: { key: 'sound', min: 0 }, color: '#fff7e0', x: 50, y: 8, size: 0.6, tilt: -5.5 },
  { page: 'settings', id: 'sens', label: '감도', face: 'base', bar: { key: 'sens', min: 1 }, color: '#8fe3ff', x: 52, y: 25, size: 0.6, tilt: -4 },
  { page: 'settings', id: 'res', label: '해상도', face: 'base', pick: { key: 'res', vals: RES, words: ['낮음', '보통', '높음', '자동'] }, color: '#fff7e0', x: 49, y: 42.5, size: 0.6, tilt: -5.5 },
  { page: 'settings', id: 'blood', label: '피 묘사', face: 'base', pick: { key: 'blood', vals: BLOOD, words: ['끄기', '약하게', '강하게'] }, color: '#8fe3ff', x: 52, y: 60, size: 0.6, tilt: -4 },
  { page: 'settings', id: 'back', label: '뒤로', face: 'base', color: '#fff7e0', x: 57, y: 77.5, size: 0.72, tilt: -4.5 },
];

// 떠다니는 조각: x·y(%), 크기(vh), 색, 모양
const TRI = ['polygon(0 70%, 100% 0, 62% 100%)', 'polygon(0 0, 100% 46%, 18% 100%)', 'polygon(0 38%, 100% 0, 80% 100%)'];
const BITS: [number, number, number, number, string][] = [
  [95, 3, 12, 9, '#ffd83d'], [94, 34, 8, 12, '#ff6a5c'], [44, 88, 15, 8, '#ffd83d'], [70, 89, 9, 9, '#8fe3ff'],
  [60, 3, 7, 7, '#8fe3ff'], [90, 78, 16, 13, '#ff6a5c'], [41, 6, 6, 8, '#ff6a5c'], [84, 68, 6, 6, '#fff7e0'],
];

/** 글자마다 따로 통통 튀게 나눈다 */
const letters = (s: string) => [...s].map((c, n) => `<b style="--n:${n}">${c === ' ' ? '&nbsp;' : c}</b>`).join('');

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
  /** 설정 값이 바뀜(settings에는 이미 들어가 있다) */
  onSetting: (key: 'sound' | 'sens' | 'res' | 'blood') => void = () => {};
  private page: Page = 'main';
  private drag = -1; // 막대를 잡고 끄는 줄
  /** 메뉴가 떠 있는 동안 키보드를 혼자 쓴다(닫히는 동안에도 게임으로 안 샌다) */
  private on = false;
  private asking = false;
  private ready = false; // 글자가 다 꽂혔다. 그 전의 클릭·키는 싸우던 손이 누른 것이라 버린다
  private armed = false;
  private held = false; // 왼쪽·오른쪽을 메뉴에서 누르기 시작했다(달리던 A·D의 반복과 구별)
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
      LINES.map((l, i) => `<div class="line" style="--x:${l.x}vw;--y:${l.y}vh;--s:${l.size};--r:${l.tilt}deg;--col:${l.color};--i:${i - LINES.findIndex((m) => m.page === l.page)}"></div>`).join('');
    document.body.appendChild(el);
    this.lines = [...el.querySelectorAll<HTMLElement>('.line')];
    this.lines.forEach((_, i) => this.write(i));
    void document.fonts.load("20px 'MenuBlack'", '계속하기'); // 처음 열 때 글꼴이 늦지 않게

    // 글자가 가만있는 마우스 밑으로 날아와도 골라지지 않게, 마우스를 정말 움직였을 때만
    el.addEventListener('pointermove', (e) => {
      if (!this.ready || !(e.movementX || e.movementY)) return;
      if (this.drag >= 0) return this.slide(this.drag, e.clientX);
      const i = this.under(e.clientX, e.clientY);
      if (i >= 0) this.select(i);
    });
    // 싸우며 누르던 클릭이 메뉴로 새지 않게, 글자가 다 꽂힌 뒤에 누르기 시작한 것만 받는다
    el.addEventListener('pointerdown', (e) => {
      this.armed = this.ready && e.button === 0;
      const i = this.armed ? this.under(e.clientX, e.clientY) : -1;
      if (i < 0 || !LINES[i].bar) return;
      this.select(i);
      if (!this.slide(i, e.clientX)) return; // 글자 쪽을 누른 것
      this.drag = i;
      this.armed = false;
      el.setPointerCapture(e.pointerId);
    });
    const drop = () => (this.drag = -1);
    el.addEventListener('pointerup', drop);
    el.addEventListener('pointercancel', drop);
    el.addEventListener('click', (e) => {
      const i = this.under(e.clientX, e.clientY);
      if (!this.ready || !this.armed || i < 0) return;
      this.armed = false;
      this.select(i);
      const word = this.lines[i].querySelector('.word')?.getBoundingClientRect();
      if (word) this.step(e.clientX < word.left + word.width * 0.25 ? -1 : 1);
      else this.choose();
    });
    window.addEventListener('keydown', (e) => this.key(e), true);
    window.addEventListener('resize', () => this.aim());
  }

  get face() {
    const f = LINES[this.sel].face;
    return typeof f === 'function' ? f() : f;
  }

  open() {
    if (this.on) return;
    this.on = true;
    this.ready = this.armed = false;
    this.unask();
    this.drag = -1;
    clearTimeout(this.timer);
    this.el.classList.add('live');
    this.el.style.setProperty('--wait', '0.2s');
    void this.el.offsetWidth; // 숨어 있던 자리에서부터 날아오게
    this.el.classList.add('on');
    this.turn('main', 0);
    document.body.classList.add('paused');
    this.sfx.whoosh(0.5);
    this.settle(620);
  }

  /** 다 꽂힌 다음에 고른 줄이 튀어나온다. 그때까지는 클릭도 키도 안 받는다 */
  private settle(ms: number) {
    this.ready = this.armed = false;
    this.el.classList.remove('ready');
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.ready = true;
      this.el.classList.add('ready');
      this.sfx.slap(0.12);
    }, ms);
  }

  /** 쪽 넘기기: 앞쪽은 왼쪽으로 쓸려 나가고 뒤쪽이 오른쪽에서 날아온다. 돌아갈 땐 거꾸로 */
  private turn(page: Page, sel: number) {
    this.page = page;
    this.lines.forEach((l, i) => {
      l.classList.toggle('show', LINES[i].page === page);
      l.classList.toggle('past', page === 'settings' && LINES[i].page === 'main');
    });
    this.sel = sel;
    this.mark();
  }

  private go(page: Page, sel: string) {
    this.unask();
    this.el.style.setProperty('--wait', '0.18s'); // 나가는 글자가 먼저 비켜난 다음에
    this.turn(page, LINES.findIndex((l) => l.id === sel));
    this.sfx.whoosh(0.4);
    this.settle(520);
    this.onSelect();
  }

  close() {
    if (!this.on) return;
    this.on = this.ready = false;
    this.drag = -1;
    clearTimeout(this.timer);
    this.el.classList.remove('on', 'ready');
    document.body.classList.remove('paused');
    this.lines.forEach((l) => l.classList.remove('show'));
    this.timer = window.setTimeout(() => {
      this.el.classList.remove('live');
      this.lines.forEach((l) => l.classList.remove('past'));
    }, 450);
  }

  private write(i: number, label = LINES[i].label) {
    const L = LINES[i];
    let t = letters(label);
    if (L.bar) t += `<span class="val bar">${'<i></i>'.repeat(10)}</span>`;
    if (L.pick) t += '<span class="val pick"><i class="l"></i><span class="word"></span><i class="r"></i></span>';
    this.lines[i].innerHTML = `<span class="under"></span><span class="txt">${t}</span><span class="cut" aria-hidden="true"><span class="txt">${t}</span></span>`;
    this.value(i);
  }

  /** 막대 칸·낱말을 지금 값에 맞춘다(겹쳐 둔 두 벌 모두) */
  private value(i: number) {
    const { bar, pick } = LINES[i], l = this.lines[i];
    if (bar) l.querySelectorAll('.bar').forEach((b) => [...b.children].forEach((c, n) => c.classList.toggle('full', n < settings[bar.key])));
    if (pick) l.querySelectorAll('.word').forEach((w) => (w.innerHTML = letters(pick.words[pick.vals.indexOf(settings[pick.key])])));
  }

  private setBar(i: number, v: number) {
    const { key, min } = LINES[i].bar!, n = Math.min(10, Math.max(min, v));
    if (n === settings[key]) return;
    settings[key] = n;
    this.value(i);
    // 방금 찬 칸이 톡 튄다
    this.lines[i].querySelectorAll('.bar').forEach((b) => {
      const c = b.children[Math.max(0, n - 1)] as HTMLElement;
      c.classList.remove('tap');
      void c.offsetWidth;
      c.classList.add('tap');
    });
    this.onSetting(key);
    if (key === 'sound') this.sfx.slap(0.3); // 바뀐 크기로 '착'
    else this.sfx.whoosh(0.1 + n * 0.04);
    this.aim();
  }

  /** 마우스 자리로 막대를 맞춘다. 막대보다 한참 왼쪽(글자 위)이면 false */
  private slide(i: number, x: number) {
    const c = [...this.lines[i].querySelectorAll('.txt > .bar')[0].children].map((e) => e.getBoundingClientRect());
    const w = c[1].left - c[0].left;
    if (this.drag < 0 && x < c[0].left - w * 1.2) return false;
    this.setBar(i, Math.ceil((x - c[0].left) / w));
    return true;
  }

  /** 왼쪽·오른쪽으로 한 칸 */
  private step(d: number) {
    const { bar, pick } = LINES[this.sel];
    if (bar) return this.setBar(this.sel, settings[bar.key] + d);
    if (!pick) return;
    const { key, vals } = pick;
    Object.assign(settings, { [key]: vals[(vals.indexOf(settings[key]) + d + vals.length) % vals.length] });
    this.value(this.sel);
    const cls = d > 0 ? 'r' : 'l';
    this.lines[this.sel].querySelectorAll<HTMLElement>(`.pick .${cls}`).forEach((a) => {
      a.classList.remove('tap');
      void a.offsetWidth;
      a.classList.add('tap');
    });
    this.sfx.slap(0.15);
    this.onSetting(pick.key);
    this.onSelect();
  }

  /**
   * 마우스가 가리키는 줄. 움직이는 글자가 아니라 가만있는 제자리로 잰다(고른 줄이 커지고 밀리면서 마우스 밑의 줄이 바뀌면
   * 둘 사이를 휙휙 오갔다). 지금 고른 줄은 조금 더 붙들고 있어서 경계에서도 안 오간다
   */
  private under(x: number, y: number) {
    let best = -1, bestD = 1.5;
    this.lines.forEach((l, i) => {
      if (LINES[i].page !== this.page) return;
      const h = l.offsetHeight, cx = l.offsetLeft; // 왼쪽 끝을 축으로 기울어 있다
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
    const l = this.lines[this.sel], bar = LINES[this.sel].bar;
    const at = bar ? 0.45 + settings[bar.key] * 0.04 : 0.45; // 막대는 찬 끝을 쳐다본다
    this.look.x = ((l.offsetLeft + l.offsetWidth * at) / innerWidth) * 2 - 1;
    this.look.y = 1 - ((l.offsetTop + l.offsetHeight / 2) / innerHeight) * 2;
  }

  private unask() {
    if (!this.asking) return;
    this.asking = false;
    LINES.forEach((l, i) => l.ask && this.write(i));
  }

  /** 짧은 움직임을 처음부터 다시 */
  private play(cls: string) {
    const l = this.lines[this.sel];
    l.classList.remove('hit');
    void l.offsetWidth;
    l.classList.add(cls);
  }

  private choose() {
    const l = LINES[this.sel];
    if (l.pick) return this.step(1);
    if (l.bar) return this.play('hit');
    this.sfx.slap(0.2);
    if (l.id === 'settings') return this.go('settings', 'sound');
    if (l.id === 'back') return this.go('main', 'settings');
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

  private key(e: KeyboardEvent) {
    if (e.code === 'Backquote' || (!this.on && !this.grab())) return; // 디버그 패널은 메뉴에서도 열린다
    if (e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.code)) return;
    e.stopPropagation();
    if (!this.on) {
      if (e.code === 'Escape' && !e.repeat) this.onBack(); // 닫히는 중에 다시 Esc
      return;
    }
    // 달리던 W·S를 누른 채로 열면 키 반복이 계속 들어온다 → 새로 누른 것만
    // (값을 바꾸는 왼쪽·오른쪽은 꾹 눌러도 된다. 막대 끝에서 멈추니 돌지 않는다)
    const side = e.code === 'ArrowLeft' || e.code === 'KeyA' ? -1 : e.code === 'ArrowRight' || e.code === 'KeyD' ? 1 : 0;
    if (!this.ready || (e.repeat && !(side && this.held && LINES[this.sel].bar))) return e.preventDefault();
    this.held = side !== 0;
    if (side) {
      this.step(side);
      return e.preventDefault();
    }
    const from = LINES.findIndex((l) => l.page === this.page), n = LINES.filter((l) => l.page === this.page).length;
    switch (e.code) {
      case 'ArrowUp':
      case 'KeyW':
        this.select(from + ((this.sel - from + n - 1) % n));
        break;
      case 'ArrowDown':
      case 'KeyS':
        this.select(from + ((this.sel - from + 1) % n));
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
        } else if (this.page === 'settings') this.go('main', 'settings');
        else this.onBack();
        break;
      default:
        return;
    }
    e.preventDefault();
  }
}
