// 새로 열기 앞뒤를 잇는 동그란 장막(글자 없음). 닫고 → 새로고침 → 준비가 끝나면 열린다
const KEY = 'reopen';

let el: HTMLDivElement | null = null;

function make() {
  if (el) return el;
  el = document.createElement('div');
  el.style.cssText = 'position:fixed;left:50%;top:50%;width:0;height:0;z-index:9;border-radius:50%;transform:translate(-50%,-50%);box-shadow:0 0 0 200vmax #15151a;pointer-events:none';
  document.body.appendChild(el);
  return el;
}

function slide(from: number, to: number, ms: number, easing: string) {
  const d = Math.hypot(innerWidth, innerHeight);
  const px = (k: number) => ({ width: `${d * k}px`, height: `${d * k}px` });
  return make().animate([px(from), px(to)], { duration: ms, easing, fill: 'forwards' });
}

/** 동그랗게 닫고 페이지를 새로 연다. state는 새로 열린 쪽이 takeReopen으로 돌려받는다 */
export function reopen(state: string) {
  sessionStorage.setItem(KEY, state);
  // 닫히는 움직임이 멈춰도(다른 탭 등) 새로 열기는 한다
  setTimeout(() => location.reload(), 650);
  slide(1, 0, 520, 'cubic-bezier(0.5, 0, 0.8, 0.4)');
}

/** 새로 연 것이면 그때 넘긴 값을 주고, 준비되는 동안 장막을 닫아 둔다 */
export function takeReopen() {
  const s = sessionStorage.getItem(KEY);
  if (s === null) return null;
  sessionStorage.removeItem(KEY);
  make();
  return s;
}

export function openCurtain() {
  if (!el) return;
  slide(0, 1, 620, 'cubic-bezier(0.2, 0.7, 0.3, 1)').onfinish = () => {
    el?.remove();
    el = null;
  };
}
