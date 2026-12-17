import { tuning } from '../debug/tuning';

// 설정 메뉴에서 고르는 값. localStorage에 저장하고, 바뀔 때마다 실제로 쓰는 곳에 넣는다
export type Res = 'low' | 'mid' | 'high' | 'auto';
export const RES: Res[] = ['low', 'mid', 'high', 'auto'];
/** 피 묘사: 끄기(핏방울·묻는 피만. 멍·이빨·침은 남는다) / 약하게(카툰식 둥근 자국, 양도 적게) / 강하게(사실적인 자국) */
export type Blood = 'off' | 'weak' | 'strong';
export const BLOOD: Blood[] = ['off', 'weak', 'strong'];

const KEY = 'settings';
const baseSens = tuning.player.mouseSensitivity; // 감도 5

export const settings = {
  sound: 8, // 0~10
  sens: 5, // 1~10
  res: 'high' as Res,
  blood: 'off' as Blood,
};

const int = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v))) : d);

try {
  const o = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
  settings.sound = int(o.sound, 0, 10, settings.sound);
  settings.sens = int(o.sens, 1, 10, settings.sens);
  if (RES.includes(o.res)) settings.res = o.res;
  if (BLOOD.includes(o.blood)) settings.blood = o.blood;
} catch {
  // 저장소를 못 쓰거나 깨졌으면 기본값 그대로
}

/** 소리·감도를 실제 값에 넣는다(해상도는 Graphics.setResolution) */
export function applySettings() {
  tuning.fx.volume = settings.sound / 10;
  // 한 칸에 약 1.2배: 1이면 절반 아래, 10이면 2.7배
  tuning.player.mouseSensitivity = baseSens * Math.pow(1.22, settings.sens - 5);
}

export function saveSettings() {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // 저장은 못 해도 이번 판에는 적용된다
  }
}
