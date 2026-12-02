// A skip changes the pager's three-page window, not the persisted queue.
export function buildPlaybackWindow(ids: string[], skipped: ReadonlySet<string>) {
  if (!skipped.size) return { ids, toQueue: null, fromId: null };
  const available: string[] = [];
  const toQueue: number[] = [];
  const fromId = new Map<string, number>();
  ids.forEach((id, position) => {
    if (skipped.has(id)) return;
    fromId.set(id, available.length);
    available.push(id);
    toQueue.push(position);
  });
  return { ids: available, toQueue, fromId };
}

export function windowPages(index: number, count: number) {
  return [index - 1, index, index + 1].filter(value => value >= 0 && value < count);
}
export function windowStep(distance: number, velocity: number, height: number, cancelled = false): -1 | 0 | 1 {
  'worklet';
  if (cancelled || !(height > 0) || !Number.isFinite(distance) || !Number.isFinite(velocity)) return 0;
  const fast = Math.abs(velocity) >= 520;
  if (fast && distance * velocity < 0) return 0;
  if (Math.abs(distance) < height * 0.15 && !(fast && Math.abs(distance) >= 14)) return 0;
  return distance < 0 ? 1 : -1;
}
export function windowDrag(index: number, translation: number, height: number, count: number) {
  'worklet';
  const delta = Math.max(-height, Math.min(height, -translation));
  const edge = index === 0 && delta < 0 || index === count - 1 && delta > 0;
  return index * height + (edge ? Math.sign(delta) * Math.min(64, Math.abs(delta) * 0.18) : delta);
}
export function windowDuration(remaining: number, height: number, changingPage: boolean) {
  'worklet';
  if (Math.abs(remaining) < 0.5) return 0;
  const maxDuration = changingPage ? 40 : 64;
  const distanceRatio = Math.abs(remaining) / Math.max(1, height);
  return Math.max(16, Math.min(maxDuration, distanceRatio * maxDuration));
}
