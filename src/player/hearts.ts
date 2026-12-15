// 화면 구석의 체력 하트와, 쓰러졌을 때 화면이 동그랗게 닫혔다 열리는 장막. 글자는 쓰지 않는다
const HEART = 'M24 41 C10 31 4 23 4 15 C4 8 9 4 15 4 C19 4 22 6 24 10 C26 6 29 4 33 4 C39 4 44 8 44 15 C44 23 38 31 24 41 Z';

export class Hearts {
  private el = document.querySelector<HTMLDivElement>('#hearts')!;
  private iris = document.querySelector<HTMLDivElement>('#iris')!;
  private n = 0;
  private max = 0;

  show(on: boolean) {
    this.el.classList.toggle('on', on);
  }

  /** 하트 수를 맞춘다. 잃은 하트는 부르르 떨며 비고, 얻은 하트는 톡 튀며 찬다 */
  set(n: number, max: number) {
    if (max !== this.max) {
      this.max = max;
      this.el.innerHTML = `<svg viewBox="0 0 48 45"><path class="back" d="${HEART}"/><path class="fill" d="${HEART}"/><path class="shine" d="M11 17 C11 12 13 10 16 10"/></svg>`.repeat(max);
      this.n = 0;
      [...this.el.children].forEach((h) => h.classList.add('off'));
    }
    [...this.el.children].forEach((h, i) => {
      const full = i < n, was = i < this.n;
      if (full === was) return;
      h.classList.toggle('off', !full);
      h.classList.remove('lose', 'gain');
      void (h as SVGElement).getBoundingClientRect(); // 같은 움직임을 처음부터 다시
      h.classList.add(full ? 'gain' : 'lose');
    });
    this.n = n;
  }

  /** 동그란 장막: 1 = 활짝 열림, 0 = 완전히 닫힘 */
  setIris(open: number) {
    const on = open < 1;
    this.iris.style.display = on ? 'block' : 'none';
    if (!on) return;
    const d = Math.hypot(window.innerWidth, window.innerHeight) * Math.max(0, open);
    this.iris.style.width = this.iris.style.height = `${d}px`;
  }
}
