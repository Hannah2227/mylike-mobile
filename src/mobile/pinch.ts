export type PinchOrigin = { scale: number; x: number; y: number; focalX: number; focalY: number };

// 双指捏放的行话：向外张开（scale 变大）进入清屏，向内捏合（scale 变小）退出。
// 阈值留一点余量，避免手指轻微抖动误触发。返回 1 进入、-1 退出、0 不动。
export function pinchClearIntent(scale: number, clearActive: boolean): -1 | 0 | 1 {
  'worklet';
  if (!Number.isFinite(scale) || scale <= 0) return 0;
  if (clearActive) return scale <= 0.86 ? -1 : 0;
  return scale >= 1.16 ? 1 : 0;
}
export function pinchTransform(relativeScale: number, focalX: number, focalY: number, origin: PinchOrigin, width: number, height: number) {
  'worklet';
  if (![relativeScale, focalX, focalY, origin.scale, origin.x, origin.y, origin.focalX, origin.focalY, width, height].every(Number.isFinite) || width <= 0 || height <= 0 || origin.scale <= 0) return { scale: 1, x: 0, y: 0 };
  const scale = Math.max(0.7, Math.min(3, origin.scale * relativeScale)); const factor = scale / origin.scale;
  const x = focalX - origin.focalX + (1 - factor) * (origin.focalX - width / 2) + factor * origin.x;
  const y = focalY - origin.focalY + (1 - factor) * (origin.focalY - height / 2) + factor * origin.y;
  const limitX = Math.abs(scale - 1) * width / 2; const limitY = Math.abs(scale - 1) * height / 2;
  return { scale, x: Math.max(-limitX, Math.min(limitX, x)), y: Math.max(-limitY, Math.min(limitY, y)) };
}

// 放大之后单指拖动：在“看得见画面边缘”的范围内跟手移动，拖到边界就停住。
export function panClamp(x: number, y: number, dx: number, dy: number, scale: number, width: number, height: number) {
  'worklet';
  if (![x, y, dx, dy, scale, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return { x: 0, y: 0 };
  const limitX = Math.max(0, (scale - 1) * width / 2); const limitY = Math.max(0, (scale - 1) * height / 2);
  return { x: Math.max(-limitX, Math.min(limitX, x + dx)), y: Math.max(-limitY, Math.min(limitY, y + dy)) };
}
