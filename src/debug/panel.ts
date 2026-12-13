import GUI from 'lil-gui';
import { PASTEL, setPalette } from '../render/palette';
import { tuning } from './tuning';

export interface Stats {
  fps: number;
  drawCalls: number;
  triangles: number;
  bodies: number;
  pixelRatio: number;
}

// 튜닝용 패널. 기본은 숨김, ` 키로 연다.
export function createPanel(stats: Stats, onReset: () => void, onJuice: () => void) {
  const gui = new GUI({ title: 'tuning', width: 300 });
  gui.hide();

  const st = gui.addFolder('stats');
  st.add(stats, 'fps').listen().disable();
  st.add(stats, 'drawCalls').listen().disable();
  st.add(stats, 'triangles').listen().disable();
  st.add(stats, 'bodies').listen().disable();
  st.add(stats, 'pixelRatio').listen().disable();

  const lk = gui.addFolder('look');
  const L = tuning.look;
  lk.add({ pastel: PASTEL }, 'pastel').name('pastel (새로고침)').onChange((v: boolean) => setPalette(v));
  lk.add(L, 'colored');
  lk.addColor(L, 'skyColor');
  lk.addColor(L, 'shadeColor');
  lk.add(L, 'ambient', 0, 4, 0.05);
  lk.addColor(L, 'sunColor');
  lk.add(L, 'sun', 0, 4, 0.05);
  lk.add(L, 'rampDark', 0, 255, 1);
  lk.add(L, 'rampMid', 0, 255, 1);
  lk.close();

  const fx = gui.addFolder('fx');
  const f = tuning.fx;
  fx.add(f, 'hitstop');
  fx.add(f, 'bloodAmount', 0, 3, 0.05);
  fx.add(f, 'bloodFrom', 0, 1, 0.01);
  fx.add(f, 'bloodBruise', 0, 2.5, 0.05);
  fx.add(f, 'bloodBruiseFull', 0.1, 2.5, 0.05);
  fx.add(f, 'bloodSize', 0.3, 3, 0.05);
  fx.add(f, 'bloodGrow', 0.03, 0.6, 0.01);
  fx.add(f, 'bloodRim', 0, 0.1, 0.005);
  fx.add(f, 'quickHitstop');
  fx.add(f, 'chargeHitstopMul', 0.5, 3, 0.05);
  fx.add(f, 'hitstopMin', 0, 0.1, 0.005);
  fx.add(f, 'hitstopMax', 0, 0.4, 0.005);
  fx.add(f, 'impactFrame');
  fx.add(f, 'impactFrameThreshold', 0, 1, 0.05);
  fx.add(f, 'impactFrameTime', 0.016, 0.2, 0.004);
  fx.add(f, 'shockwave');
  fx.add(f, 'speedLines');
  fx.add(f, 'shake');
  fx.add(f, 'shakeMax', 0, 2, 0.05);
  fx.add(f, 'fovKick');
  fx.add(f, 'fovKickMax', 0, 30, 1);
  fx.add(f, 'slowmo');
  fx.add(f, 'slowmoThreshold', 0, 1, 0.05);
  fx.add(f, 'slowmoScale', 0.05, 1, 0.05);
  fx.add(f, 'slowmoTime', 0, 1.5, 0.05);
  fx.add(f, 'reaction');
  fx.add(f, 'particles');
  fx.add(f, 'outlines');
  fx.add(f, 'decals');
  fx.add(f, 'sound');
  fx.add(f, 'volume', 0, 1, 0.05);
  fx.add(f, 'dashVolume', 0, 2, 0.05);
  fx.add(f, 'room', 0, 1, 0.05);
  fx.add(f, 'chargeAir', 0, 1, 0.05);
  fx.add(f, 'chargeClick', 0, 1, 0.05);
  fx.add(f, 'wallSlamFrom', 0, 1, 0.05);
  fx.add(f, 'wallBoomFrom', 0, 1, 0.05);
  fx.add(f, 'soundSpread', 0, 1, 0.05);

  const hd = gui.addFolder('hands');
  const h = tuning.hands;
  hd.add(h, 'jiggle', 0, 3, 0.05);
  hd.add(h, 'stiffness', 30, 400, 5);
  hd.add(h, 'damping', 0, 20, 0.5);
  hd.add(h, 'elbowLag', 0, 4, 0.1);
  hd.add(h, 'sideJiggle', 0, 1.5, 0.05);
  hd.add(h, 'fingerFlex', 0, 3, 0.05);
  hd.add(h, 'fingerDrag', 0, 1, 0.05);
  hd.add(h, 'wristFlex', 0, 3, 0.05);
  hd.add(h, 'lookSway', 0, 3, 0.05);
  hd.add(h, 'lookWrist', 0, 3, 0.05);
  hd.add(h, 'lookSwayY', 0, 1.5, 0.05);
  hd.add(h, 'lookSpring', 10, 400, 1);
  hd.add(h, 'lookDamping', 0.5, 30, 0.1);
  hd.add(h, 'lookElbow', 0, 3, 0.05);

  const sl = gui.addFolder('slap');
  const s = tuning.slap;
  sl.add(s, 'reach', 1, 3.5, 0.05);
  sl.add(s, 'swingTime', 0.08, 0.5, 0.01);
  sl.add(s, 'hitDelay', 0, 0.2, 0.005);
  sl.add(s, 'comboWindow', 0.1, 1.5, 0.05);
  sl.add(s, 'quickStrength', 0, 1, 0.01);
  sl.add(s, 'quickKnockback', 0, 10, 0.1);
  sl.add(s, 'level1Time', 0.05, 1, 0.01);
  sl.add(s, 'fullTime', 0.2, 2, 0.01);
  sl.add(s, 'perfectWindow', 0.03, 0.5, 0.01);
  sl.add(s, 'level1Strength', 0, 1, 0.01);
  sl.add(s, 'level2Strength', 0, 1, 0.01);
  sl.add(s, 'perfectStrength', 0, 1, 0.01);
  sl.add(s, 'throwStrength', 0, 1, 0.01);
  sl.add(s, 'launchSpeedMin', 0, 30, 0.5);
  sl.add(s, 'launchSpeedMax', 5, 70, 0.5);
  sl.add(s, 'launchLift', -0.2, 0.8, 0.01);

  const dm = gui.addFolder('dummy');
  const d = tuning.dummy;
  dm.add(d, 'stunTime', 0.5, 8, 0.1);
  dm.add(d, 'flightGravityScale', 0, 2, 0.05);
  dm.add(d, 'flightDamping', 0, 3, 0.05);
  dm.add(d, 'ragdollSpeed', 0.5, 10, 0.1);
  dm.add(d, 'ragdollTime', 0.5, 6, 0.1);
  dm.add(d, 'recoverTime', 0.2, 1.5, 0.01);
  dm.add(d, 'getUpCrouch', 0, 0.5, 0.01);
  dm.add(d, 'getUpHop', 0, 1.5, 0.05);
  dm.add(d, 'shakeTime', 0.1, 1.5, 0.01);
  dm.add(d, 'shakeSwings', 1, 8, 0.5);
  dm.add(d, 'eyeRange', 10, 120, 1);
  dm.add(d, 'eyeAmount', 0, 1.5, 0.05);
  dm.add(d, 'eyeSpeed', 1, 30, 0.5);
  dm.add(d, 'shakeAmp', 0, 1.5, 0.05);
  dm.add(d, 'maxRagdolls', 1, 12, 1);
  dm.add(d, 'grabHoldFresh', 0.2, 5, 0.1);
  dm.add(d, 'grabHoldDazed', 0.5, 10, 0.1);
  dm.add(d, 'grabHitExtend', 0, 2, 0.05);

  const fl = gui.addFolder('flight');
  const ft = tuning.flight;
  fl.add(ft, 'flail', 0, 3, 0.1);
  fl.add(ft, 'bullet', 0, 3, 0.1);
  fl.add(ft, 'tumble', 0, 3, 0.1);
  fl.add(ft, 'bulletMinSpeed', 0, 40, 0.5);
  fl.add(ft, 'bulletGravity', 0, 1.5, 0.05);
  fl.add(ft, 'bulletSpinSlow', 0, 15, 0.5);
  fl.add(ft, 'bulletSpinFast', 5, 50, 0.5);
  fl.add(ft, 'bulletStretch', 0, 0.4, 0.01);
  fl.add(ft, 'tumbleSpin', 2, 25, 0.5);

  const co = gui.addFolder('collide');
  const c = tuning.collide;
  co.add(c, 'breakSpeed', 0, 20, 0.5);
  co.add(c, 'breakKeep', 0, 1, 0.02);
  co.add(c, 'wallSpeed', 0, 20, 0.5);
  co.add(c, 'chainTransfer', 0, 1.5, 0.05);
  co.add(c, 'chainKeep', 0, 1, 0.05);
  co.add(c, 'propRespawn', 1, 30, 0.5);

  const wa = gui.addFolder('walls');
  const w = tuning.walls;
  wa.add(w, 'chipFrom', 0, 1, 0.05);
  wa.add(w, 'breakFrom', 0, 1, 0.05);
  wa.add(w, 'breakRadius', 0.3, 3, 0.05);
  wa.add(w, 'holeJag', 0, 0.8, 0.05);
  wa.add(w, 'archHold', 0, 4, 1);
  wa.add(w, 'collapseMin', 0, 6, 0.1);
  wa.add(w, 'collapseDelay', 0, 0.3, 0.01);
  wa.add(w, 'collapseKick', 0, 10, 0.1);
  wa.add(w, 'breakKeep', 0, 1, 0.05);
  wa.add(w, 'pieceSpeed', 0, 2, 0.05);
  wa.add(w, 'restoreTime', 1, 15, 0.5);
  wa.add(w, 'respawnDelay', 0, 5, 0.1);

  const sm = gui.addFolder('smoke');
  const smk = tuning.smoke;
  sm.add(smk, 'popTime', 0.02, 0.6, 0.01);
  sm.add(smk, 'dissolveStart', 0, 0.95, 0.05);
  sm.add(smk, 'dissolveCurve', 0.3, 3, 0.05);
  sm.add(smk, 'dissolveShrink', 0, 1, 0.05);
  sm.add(smk, 'noiseScale', 1, 25, 0.5);
  sm.add(smk, 'edge', 0, 0.3, 0.01);
  sm.add(smk, 'edgeShade', 0.3, 1, 0.02);
  sm.add(smk, 'compress', 0, 2, 0.05);
  sm.add(smk, 'compressBright', 0.8, 2, 0.05);
  sm.add(smk, 'ringSize', 1, 8, 0.1);
  sm.add(smk, 'ringAmount', 0.3, 2, 0.05);
  sm.add(smk, 'ringBrake', 3, 30, 0.5);
  sm.add(smk, 'curl', 0, 40, 0.5);
  sm.add(smk, 'breachSize', 2, 14, 0.25);
  sm.add(smk, 'breachLinger', 1, 4, 0.05);
  sm.add(smk, 'spreadOut', 0, 2, 0.05);
  sm.add(smk, 'awayFromWall', 0, 1.5, 0.05);
  sm.add(smk, 'slamSize', 0.2, 1.5, 0.05);
  sm.add(smk, 'slamCurve', 0.5, 4, 0.1);
  sm.add(smk, 'shadeCut', -1, 0.8, 0.05);
  sm.add(smk, 'shadeDark', 0.4, 1, 0.01);
  sm.add(smk, 'litBright', 0.6, 1.4, 0.01);
  sm.add(smk, 'jetLength', 0, 12, 0.1);
  sm.add(smk, 'punchDelay', 0, 0.5, 0.01);
  sm.add(smk, 'punchRadius', 0, 3, 0.05);
  sm.add(smk, 'punchLen', 0.5, 8, 0.1);
  sm.add(smk, 'punchPush', 0, 3, 0.05);
  sm.add(smk, 'punchFade', 0.05, 1, 0.01);
  sm.add(smk, 'punchRing', 0, 2, 0.05);
  sm.add(smk, 'trailSize', 0, 2, 0.05);
  sm.add(smk, 'trailEvery', 0.01, 0.15, 0.005);
  sm.add(smk, 'trailSpeed', 0, 15, 0.5);

  const mk = gui.addFolder('marks');
  const mm = tuning.marks;
  mk.add(mm, 'size', 0.08, 0.4, 0.01);
  mk.add(mm, 'sizeStrength', 0, 0.2, 0.01);
  mk.add(mm, 'roll', 0, 3.14, 0.05);
  mk.add(mm, 'handTime', 0, 20, 0.5);
  mk.add(mm, 'handFade', 0.1, 6, 0.1);
  mk.add(mm, 'bruisePerHit', 0, 3, 0.05);
  mk.add(mm, 'bruiseFrom', 0, 2, 0.05);
  mk.add(mm, 'bruiseMax', 0.5, 5, 0.1);
  mk.add(mm, 'bruiseTime', 1, 60, 1);
  mk.add(mm, 'bruiseFade', 0.1, 10, 0.1);
  mk.add(mm, 'mergeDist', 0, 1.5, 0.05);
  mk.add(mm, 'swell', 0, 0.2, 0.005);

  const su = gui.addFolder('super (필살)');
  su.add({ drink: onJuice }, 'drink').name('쥬스 마시기 (J)');
  const SU = tuning.super;
  su.add(SU, 'freeze', 0.05, 0.8, 0.01);
  su.add(SU, 'speed', 30, 150, 1);
  su.add(SU, 'fovMul', 0, 4, 0.1);
  su.add(SU, 'ringSize', 1, 20, 0.5);
  su.add(SU, 'blastRadius', 0, 15, 0.5);
  su.add(SU, 'coneLength', 0, 40, 0.5);
  su.add(SU, 'coneRadius', 0, 15, 0.25);
  su.add(SU, 'sonicCount', 0, 12, 1);
  su.add(SU, 'sonicGap', 0.01, 0.1, 0.005);
  su.add(SU, 'sonicSize', 0.5, 6, 0.1);
  su.add(SU, 'trailWidth', 0.05, 1.5, 0.05);
  su.add(SU, 'trailLife', 0.1, 1.5, 0.05);
  su.add(SU, 'flyTime', 0.2, 2.2, 0.05);
  su.add(SU, 'cloudHole', 0.5, 10, 0.25);
  su.add(SU, 'cloudHoleTime', 0.5, 10, 0.25);
  su.add(SU, 'sunBlast', 0.3, 3, 0.05);
  su.add(SU, 'sunLean', 0, 3, 0.05);
  su.add(SU, 'sunPause', 0, 1.5, 0.05);
  su.add(SU, 'sunExplode');
  su.add(SU, 'starSize', 1, 15, 0.5);
  su.add(SU, 'respawn', 0.5, 6, 0.1);
  su.add(SU, 'aura', 0, 2, 0.05);
  su.close();

  const pl = gui.addFolder('player');
  const p = tuning.player;
  pl.add(p, 'speed', 1, 15, 0.1);
  pl.add(p, 'dashSpeed', 5, 40, 0.5);
  pl.add(p, 'chargeMoveScale', 0, 1, 0.05);
  pl.add(p, 'mouseSensitivity', 0.0005, 0.006, 0.0001);

  gui.add({ reset: onReset }, 'reset');
  for (const folder of [sl, dm, co, wa, sm, mk, pl]) folder.close();

  return {
    toggle() {
      if (gui._hidden) {
        gui.show();
        document.exitPointerLock();
      } else gui.hide();
    },
  };
}
