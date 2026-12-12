// 고정 크기 링 풀. 미리 만들어 두고 오래된 것부터 재사용한다.
export class RingPool<T> {
  private items: T[] = [];
  private next = 0;

  constructor(size: number, make: (i: number) => T) {
    for (let i = 0; i < size; i++) this.items.push(make(i));
  }

  take(): T {
    const item = this.items[this.next];
    this.next = (this.next + 1) % this.items.length;
    return item;
  }

  forEach(f: (item: T) => void) {
    this.items.forEach(f);
  }
}

export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const damp = (current: number, target: number, rate: number, dt: number) =>
  lerp(current, target, 1 - Math.exp(-rate * dt));
