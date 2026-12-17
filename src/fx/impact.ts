import * as THREE from 'three';
import type { Loop } from '../core/loop';
import type { Graphics } from '../render/renderer';
import type { CameraFX } from './shake';
import type { Particles } from './particles';
import type { Sfx, WallSound } from './audio';
import { tuning } from '../debug/tuning';
import { settings } from '../core/settings';
import { clamp, lerp } from '../core/pool';

export type ImpactKind = 'slap' | 'wall' | 'chain' | 'break' | 'floor';

export interface ImpactInfo {
  strength: number; // 0~1
  point: THREE.Vector3;
  dir: THREE.Vector3; // 타격 방향
  kind: ImpactKind;
  gore?: boolean; // 얼굴을 맞았을 때만 이빨·침·피
  bruise?: number; // 맞은 자리에 쌓인 멍(같은 곳을 여러 번 맞으면 피가 난다)
  mouth?: THREE.Vector3; // 침·이빨이 튀어나오는 자리(없으면 point)
  dust?: boolean; // 몸을 맞았을 때: 옷에서 먼지가 퍽
  quick?: boolean; // 그냥 싸대기(멱살 잡고 차지한 게 아님): 히트스톱 없이 경쾌하게
  mute?: boolean; // 연출만 하고 소리는 내지 않는다(사물을 칠 때: 따귀 소리 대신 부서지는 소리만)
  broke?: WallSound; // 뚫은 벽 재질(아주 세면 폭발음까지)
  source?: number; // 피를 흘린 인형들(비트: 1 << 인형 id). 제 몸에는 피가 안 묻는다
}

// 타격 세기 값 하나를 받아 연출 전부를 순서대로 실행한다.
export class Impact {
  private screen = new THREE.Vector2();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(
    private loop: Loop,
    private gfx: Graphics,
    private cam: CameraFX,
    private particles: Particles,
    private sfx: Sfx,
  ) {}

  hit(info: ImpactInfo) {
    const fx = tuning.fx;
    const s = clamp(info.strength, 0, 1);
    const { kind, point } = info;
    const isSlap = kind === 'slap';

    // 1. 히트스톱
    if (fx.hitstop && !(info.quick && !fx.quickHitstop)) {
      // 멱살 잡고 차지한 싸대기(강공격)는 조금 더 길게 멈춘다
      const scale = isSlap ? (info.quick ? 1 : fx.chargeHitstopMul) : kind === 'break' ? 0.15 : 0.55;
      const dur = lerp(fx.hitstopMin, fx.hitstopMax, s) * scale;
      if (dur > 0.012) this.loop.hitstop(dur);
    }

    // 2. 임팩트 프레임
    if (fx.impactFrame && isSlap && s >= fx.impactFrameThreshold) {
      this.gfx.post.flash(fx.impactFrameTime);
    }

    // 3. 충격파 + 집중선
    const onScreen = this.gfx.toScreen(point, this.screen);
    if (fx.shockwave && onScreen && s > 0.35 && kind !== 'break') {
      this.gfx.post.shock(this.screen, isSlap ? s : s * 0.6);
    }
    if (fx.speedLines && isSlap && s > 0.55) this.gfx.post.speedLines(s);

    // 4. 카메라
    const trauma = isSlap ? 0.12 + s * s * 0.75 : kind === 'break' ? 0.06 + s * 0.12 : 0.1 + s * s * 0.45;
    this.cam.addTrauma(trauma);
    if (isSlap) this.cam.kick(s * fx.fovKickMax);

    // 5. 슬로모션
    if (fx.slowmo && isSlap && s >= fx.slowmoThreshold) {
      this.loop.slowmo(fx.slowmoScale, fx.slowmoTime);
    }

    // 6. 파티클
    if (fx.particles) this.spawnParticles(info, s);

    // 10. 사운드
    if (info.mute) return;
    if (kind === 'slap') this.sfx.slap(s, point);
    else if (kind === 'wall' || kind === 'floor') this.sfx.thud(s, point, info.broke);
    else if (kind === 'chain') {
      this.sfx.slap(s * 0.7, point);
      this.sfx.thud(s, point);
    } else if (kind === 'break') this.sfx.crash(s, point);
  }

  private spawnParticles(info: ImpactInfo, s: number) {
    const p = this.particles;
    const { point, dir, kind } = info;
    if (info.gore) {
      const m = info.mouth ?? point;
      const n = Math.floor(s * 4.5);
      if (n > 0 && s > 0.3) p.burst('tooth', m, dir, n, [3, 7], 0.6, [1.2, 2]);
      // 침: 굵은 방울 몇 개 + 잔 방울 여럿이 한 줄기로 뿜어져 나간다
      p.burst('spit', m, dir, 2 + Math.floor(s * 4), [3, 5 + s * 5], 0.22, [0.45, 0.8], [1.1, 1.7]);
      p.burst('spit', m, dir, 4 + Math.floor(s * 12), [2.5, 7 + s * 6], 0.38, [0.35, 0.7], [0.45, 0.9]);
      // 피: 잔 방울 여럿 + 세게 맞으면 굵은 방울 몇 개(바닥에 크게 퍼진다)
      // 그냥 싸대기 한 대로는 안 난다: 세게 맞았거나, 같은 자리를 여러 번 맞아 멍이 쌓였을 때만
      const F = tuning.fx;
      const bleed = Math.max(
        THREE.MathUtils.clamp((s - F.bloodFrom) / Math.max(0.01, 1 - F.bloodFrom), 0, 1),
        THREE.MathUtils.clamp(((info.bruise ?? 0) - F.bloodBruise) / Math.max(0.01, F.bloodBruiseFull - F.bloodBruise), 0, 1),
      );
      if (bleed > 0 && settings.blood !== 'off') {
        const B = F.bloodAmount;
        p.setTag('blood', info.source ?? 0);
        p.burst('blood', m, dir, Math.round((2 + bleed * 14) * B), [2, 5 + s * 4], 0.45, [0.5, 1.0], [0.6, 1.3]);
        if (bleed > 0.35) p.burst('blood', m, dir, Math.round((1 + bleed * 3) * B), [1.5, 3.5 + s * 2], 0.5, [0.6, 1.1], [1.6, 2.4]);
        p.setTag('blood', 0);
      }
    }
    if (info.dust) p.burst('smoke', point, dir.clone().negate().lerp(this.up, 0.3).normalize(), 2 + Math.floor(s * 4), [0.8, 2.5], 0.7, [0.3, 0.5], [0.25, 0.45]);
    if (kind === 'slap' && s > 0.5) p.burst('star', point, this.up, 4 + Math.floor(s * 6), [2, 5], 1, [0.3, 0.5], [1, 1.6]);
    // 벽꿍 중·강 연기는 SmokeFx가 따로 낸다(단계별 고리·도넛·제트)
    if ((kind === 'wall' && s < tuning.walls.chipFrom) || kind === 'chain' || kind === 'floor') {
      const back = dir.clone().negate();
      p.burst('smoke', point, back, 4 + Math.floor(s * 10), [1, 4], 0.9, [0.4, 0.7], [0.5, 1.2]);
      if (s > 0.4 && kind !== 'wall') p.smokeRing(new THREE.Vector3(point.x, 0.1, point.z), 10, 3 + s * 4);
    }
    if (kind === 'break') {
      p.burst('chip', point, this.up, 8 + Math.floor(s * 10), [2, 6], 1, [0.8, 1.4]);
      p.burst('smoke', point, this.up, 5, [0.5, 2], 1, [0.3, 0.6], [0.5, 1]);
    }
  }
}
