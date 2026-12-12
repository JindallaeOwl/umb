import * as THREE from 'three';
import type { Loop } from '../core/loop';
import type { Graphics } from '../render/renderer';
import type { CameraFX } from './shake';
import type { Particles } from './particles';
import type { Sfx } from './audio';
import { tuning } from '../debug/tuning';
import { clamp, lerp } from '../core/pool';

export type ImpactKind = 'slap' | 'wall' | 'chain' | 'break' | 'floor';

export interface ImpactInfo {
  strength: number; // 0~1
  point: THREE.Vector3;
  dir: THREE.Vector3; // 타격 방향
  kind: ImpactKind;
  gore?: boolean; // 얼굴을 맞았을 때만 이빨·침·피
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
    if (fx.hitstop) {
      const scale = isSlap ? 1 : kind === 'break' ? 0.15 : 0.55;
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
    if (kind === 'slap') this.sfx.slap(s, point);
    else if (kind === 'wall' || kind === 'floor') this.sfx.thud(s, point);
    else if (kind === 'chain') {
      this.sfx.slap(s * 0.7, point);
      this.sfx.thud(s, point);
    } else if (kind === 'break') this.sfx.crash(s, point);
  }

  private spawnParticles(info: ImpactInfo, s: number) {
    const p = this.particles;
    const { point, dir, kind } = info;
    if (info.gore) {
      const n = Math.floor(s * 4.5);
      if (n > 0 && s > 0.3) p.burst('tooth', point, dir, n, [3, 7], 0.6, [1.2, 2]);
      p.burst('spit', point, dir, 4 + Math.floor(s * 14), [2, 6 + s * 4], 0.45, [0.4, 0.8]);
      if (s > 0.3) p.burst('blood', point, dir, Math.floor(s * 12), [2, 5 + s * 3], 0.5, [0.6, 1.1], [0.7, 1.3]);
    }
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
